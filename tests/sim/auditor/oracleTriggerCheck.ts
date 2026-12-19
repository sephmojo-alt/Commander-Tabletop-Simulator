/**
 * Commander Tabletop Simulator — Independent Oracle-Text Trigger Watcher
 *
 * Scans raw `oracleText` of permanents on the battlefield (plus active delayed
 * triggers) independently of the engine's internal trigger registry, catching:
 *  - MISSED_TRIGGER (expected trigger never hit the stack)
 *  - FALSE_TRIGGER  (intervening-if false, yet trigger pushed onto stack)
 */

import {
  EventType,
  TurnStep,
  type GameState,
  type ObjectId,
  type PlayerId,
} from '../../../src/engine/types';
import type { AuditViolation } from './checks';
import type { LedgerEntry, RulesAuditLedger } from './ledger';

export type OracleTriggerFailureKind = 'MISSED_TRIGGER' | 'FALSE_TRIGGER';

interface ParsedAttackTrigger {
  readonly clause: string;
  readonly controllerOnly: boolean;
  readonly excludedSubtype?: string;
}

interface ParsedStepTrigger {
  readonly clause: string;
  readonly scope: 'YOUR' | 'EACH';
  readonly targetStep: TurnStep;
  readonly interveningIf?: string;
}

interface ActiveDelayedTrigger {
  readonly sourceId: ObjectId;
  readonly sourceName: string;
  readonly controllerId: PlayerId;
  readonly targetStep: TurnStep;
  readonly clause: string;
  readonly createdSeq: number;
}

const ATTACK_TRIGGER_RE =
  /whenever\s+(?:a|an|one or more)\s+(?:(non-[a-z]+)\s+)?creatures?\s+(?:(you control)\s+)?attack/i;

const STEP_TRIGGER_RE =
  /at the beginning of (your|each) (upkeep|draw step|combat|end step)(?:,\s*if ([^,.]+))?/i;

const DELAYED_STEP_RE =
  /at the beginning of (?:the next|your next) (end step|upkeep)/i;

function mapStepName(raw: string): TurnStep | null {
  switch (raw.toLowerCase()) {
    case 'upkeep':
      return TurnStep.Upkeep;
    case 'draw step':
      return TurnStep.Draw;
    case 'combat':
      return TurnStep.BeginningOfCombat;
    case 'end step':
      return TurnStep.EndStep;
    default:
      return null;
  }
}

export function parseAttackTriggerClause(oracleText: string): ParsedAttackTrigger | null {
  const m = ATTACK_TRIGGER_RE.exec(oracleText);
  if (!m) return null;
  const nonPrefix = m[1]?.trim();
  const excludedSubtype = nonPrefix
    ? nonPrefix.replace(/^non-/i, '').replace(/^\w/, (c) => c.toUpperCase())
    : undefined;
  return {
    clause: m[0],
    controllerOnly: Boolean(m[2]),
    ...(excludedSubtype !== undefined ? { excludedSubtype } : {}),
  };
}

export function parseStepTriggerClause(oracleText: string): ParsedStepTrigger | null {
  const m = STEP_TRIGGER_RE.exec(oracleText);
  if (!m) return null;
  const scope = m[1]!.toLowerCase() === 'your' ? 'YOUR' : 'EACH';
  const targetStep = mapStepName(m[2]!);
  if (!targetStep) return null;
  const interveningIf = m[3]?.trim();
  return {
    clause: m[0],
    scope,
    targetStep,
    ...(interveningIf !== undefined ? { interveningIf } : {}),
  };
}

function evaluateInterveningIf(
  clause: string,
  state: GameState,
  controllerId: PlayerId,
  lifeGainedThisTurn: Readonly<Record<PlayerId, number>>,
): boolean | null {
  const lower = clause.toLowerCase();
  if (lower.includes('you gained life this turn')) {
    return (lifeGainedThisTurn[controllerId] ?? 0) > 0;
  }
  if (lower.includes("city's blessing")) {
    let controlled = 0;
    for (const id of state.battlefield) {
      const obj = state.objects[id];
      if (!obj || obj.phasedOut) continue;
      const ctrl = obj.computed?.controllerId ?? obj.controllerId;
      if (ctrl === controllerId) controlled += 1;
    }
    return controlled >= 10;
  }
  return null;
}

function findMatchingStackOrQueueInWindow(
  entries: readonly LedgerEntry[],
  startIndex: number,
  sourceId: ObjectId,
  stopAtNextStepOrBlockers: boolean,
): boolean {
  for (let j = startIndex + 1; j < entries.length; j += 1) {
    const next = entries[j]!;
    if (
      stopAtNextStepOrBlockers &&
      next.kind === 'EVENT' &&
      (next.event?.type === EventType.StepChanged || next.event?.type === EventType.TurnEnded)
    ) {
      break;
    }
    if (
      !stopAtNextStepOrBlockers &&
      next.kind === 'EVENT' &&
      next.event?.type === EventType.StepChanged &&
      next.step === TurnStep.DeclareBlockers
    ) {
      break;
    }
    if (
      (next.kind === 'STACK_PUSH' || next.kind === 'TRIGGER_QUEUE') &&
      (next.event?.sourceId === sourceId || next.payload.sourceId === sourceId)
    ) {
      return true;
    }
  }
  return false;
}

export function auditOracleTriggers(
  ledger: RulesAuditLedger,
  seed: number,
): readonly AuditViolation[] {
  const violations: AuditViolation[] = [];
  const entries = ledger.getEntries();
  let lifeGainedThisTurn: Record<PlayerId, number> = {};
  let delayedTriggers: ActiveDelayedTrigger[] = [];

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;

    // Reset per-turn life gained tracker on TurnStarted
    if (entry.kind === 'EVENT' && entry.event?.type === EventType.TurnStarted) {
      lifeGainedThisTurn = {};
    }

    // Track life gained independently from LifeChanged events
    if (
      entry.kind === 'EVENT' &&
      entry.event?.type === EventType.LifeChanged &&
      entry.event.playerId &&
      (entry.event.amount ?? 0) > 0
    ) {
      const pid = entry.event.playerId;
      lifeGainedThisTurn[pid] = (lifeGainedThisTurn[pid] ?? 0) + (entry.event.amount ?? 0);
    }

    // Track delayed triggers created by resolving spells/abilities
    if (entry.kind === 'STACK_RESOLVE') {
      const delayedText = String(entry.payload.oracleText ?? entry.payload.delayedText ?? '');
      const m = DELAYED_STEP_RE.exec(delayedText);
      if (m) {
        const targetStep = mapStepName(m[1]!);
        const sourceId = String(entry.payload.sourceId ?? entry.event?.sourceId ?? '');
        const controllerId = String(entry.payload.controllerId ?? entry.event?.playerId ?? '');
        if (targetStep && sourceId && controllerId) {
          delayedTriggers.push({
            sourceId,
            sourceName: String(entry.payload.sourceName ?? sourceId),
            controllerId,
            targetStep,
            clause: m[0],
            createdSeq: entry.seq,
          });
        }
      }
    }

    // 1. Declared Attackers check
    if (
      entry.kind === 'EVENT' &&
      entry.event?.type === EventType.AttackersDeclared &&
      entry.stateSnapshot
    ) {
      const state = entry.stateSnapshot;
      const attackerIds = entry.combatDeclaration?.attackerIds ?? [];
      const attackingPlayerId =
        entry.combatDeclaration?.attackingPlayerId ?? entry.event.playerId ?? state.activePlayerId;

      for (const permId of state.battlefield) {
        const perm = state.objects[permId];
        if (!perm || perm.phasedOut) continue;
        const eff = perm.computed?.effective ?? perm.base;
        const parsed = parseAttackTriggerClause(eff.oracleText);
        if (!parsed) continue;

        const permCtrl = perm.computed?.controllerId ?? perm.controllerId;
        if (parsed.controllerOnly && permCtrl !== attackingPlayerId) continue;

        const hasMatchingAttacker = attackerIds.some((attId) => {
          const attObj = state.objects[attId];
          if (!attObj) return false;
          const attEff = attObj.computed?.effective ?? attObj.base;
          if (parsed.excludedSubtype && attEff.subtypes.includes(parsed.excludedSubtype)) {
            return false;
          }
          return true;
        });

        if (!hasMatchingAttacker) continue;

        const fired = findMatchingStackOrQueueInWindow(entries, i, perm.id, false);
        if (!fired) {
          violations.push({
            checkName: 'triggers',
            cardNameOrRule: `${eff.name} (MISSED_TRIGGER)`,
            summary: `MISSED_TRIGGER: "${parsed.clause}" did not hit stack after AttackersDeclared`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'MISSED_TRIGGER=false (trigger on stack)',
            actual: 'MISSED_TRIGGER (missing)',
          });
        }
      }
    }

    // 2. Beginning-of-Step & Intervening-If + Delayed Triggers check
    if (
      entry.kind === 'EVENT' &&
      entry.event?.type === EventType.StepChanged &&
      entry.stateSnapshot
    ) {
      const state = entry.stateSnapshot;
      const enteredStep = state.step;

      // Check battlefield permanents
      for (const permId of state.battlefield) {
        const perm = state.objects[permId];
        if (!perm || perm.phasedOut) continue;
        const eff = perm.computed?.effective ?? perm.base;
        const parsed = parseStepTriggerClause(eff.oracleText);
        if (!parsed || parsed.targetStep !== enteredStep) continue;

        const permCtrl = perm.computed?.controllerId ?? perm.controllerId;
        if (parsed.scope === 'YOUR' && permCtrl !== state.activePlayerId) continue;

        const condResult = parsed.interveningIf
          ? evaluateInterveningIf(parsed.interveningIf, state, permCtrl, lifeGainedThisTurn)
          : true;

        if (condResult === null) continue;

        const fired = findMatchingStackOrQueueInWindow(entries, i, perm.id, true);
        if (condResult && !fired) {
          violations.push({
            checkName: 'triggers',
            cardNameOrRule: `${eff.name} (MISSED_TRIGGER)`,
            summary: `MISSED_TRIGGER: "${parsed.clause}" condition true at ${enteredStep} but did not fire`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'trigger on stack',
            actual: 'MISSED_TRIGGER',
          });
        } else if (!condResult && fired) {
          violations.push({
            checkName: 'triggers',
            cardNameOrRule: `${eff.name} (FALSE_TRIGGER)`,
            summary: `FALSE_TRIGGER: "${parsed.clause}" condition false at ${enteredStep} yet trigger fired`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'no trigger (CR 603.4)',
            actual: 'FALSE_TRIGGER',
          });
        }
      }

      // Check & expire active delayed triggers for this step
      const remaining: ActiveDelayedTrigger[] = [];
      for (const dt of delayedTriggers) {
        if (dt.targetStep === enteredStep) {
          const fired = findMatchingStackOrQueueInWindow(entries, i, dt.sourceId, true);
          if (!fired) {
            violations.push({
              checkName: 'triggers',
              cardNameOrRule: `${dt.sourceName} (MISSED_TRIGGER)`,
              summary: `MISSED_TRIGGER: Delayed trigger "${dt.clause}" did not fire at ${enteredStep}`,
              seed,
              seq: entry.seq,
              turn: entry.turn,
              step: entry.step,
              expected: 'delayed trigger on stack',
              actual: 'MISSED_TRIGGER',
            });
          }
        } else {
          remaining.push(dt);
        }
      }
      delayedTriggers = remaining;
    }
  }

  return violations;
}
