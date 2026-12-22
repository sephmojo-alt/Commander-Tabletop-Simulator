/**
 * Commander Tabletop Simulator — Independent Oracle-Text Trigger Watcher
 *
 * Scans raw `oracleText` of permanents on the battlefield (plus active delayed
 * triggers) on every committed event in the ledger, independently of the
 * engine's internal trigger registry:
 *  - Pre-parses & caches oracleText trigger templates per cardDefId
 *  - Ignores replacement effects ("If ..., instead") and static abilities
 *  - Verifies expected triggers hit the stack before priority/step advances
 *  - Flags both MISSED_TRIGGER and FALSE_TRIGGER (CR 603.4 intervening-if)
 */

import {
  CardType,
  EventType,
  TurnStep,
  Zone,
  type CardObject,
  type GameEvent,
  type GameState,
  type ObjectId,
  type PlayerId,
} from '../../../src/engine/types';
import type { AuditViolation } from './checks';
import type { LedgerEntry, RulesAuditLedger } from './ledger';

export type OracleTriggerKind =
  | 'ATTACKS'
  | 'BLOCKS'
  | 'COMBAT_DAMAGE'
  | 'ETB'
  | 'DIES'
  | 'LTB'
  | 'CAST'
  | 'GAIN_LIFE'
  | 'DRAW_CARD'
  | 'SACRIFICE'
  | 'COUNTER_ADDED'
  | 'STEP';

export interface ParsedOracleTrigger {
  readonly kind: OracleTriggerKind;
  readonly clause: string;
  readonly controllerOnly: boolean;
  readonly selfOnly?: boolean;
  readonly excludedSubtype?: string;
  readonly spellTypeFilter?: 'NONCREATURE' | 'INSTANT_OR_SORCERY';
  readonly stepScope?: 'YOUR' | 'EACH';
  readonly targetStep?: TurnStep;
  readonly interveningIf?: string;
}

interface PendingExpectedTrigger {
  readonly sourceId: ObjectId;
  readonly sourceName: string;
  readonly clause: string;
  readonly seq: number;
  readonly turn: number;
  readonly step: TurnStep;
}

interface ActiveDelayedTrigger {
  readonly sourceId: ObjectId;
  readonly sourceName: string;
  readonly controllerId: PlayerId;
  readonly targetStep?: TurnStep;
  readonly onDiesThisTurn?: boolean;
  readonly clause: string;
}

const ATTACK_BATCH_RE =
  /whenever\s+(?:a|an|one or more)\s+(?:(non-[a-z]+)\s+)?creatures?\s+(?:(you control)\s+)?attack/i;
const STEP_TRIGGER_RE =
  /at the beginning of (your|each) (upkeep|draw step|combat|end step)(?:,\s*if ([^,.]+))?/i;
const DELAYED_STEP_RE =
  /at the beginning of (?:the next|your next) (end step|upkeep)/i;

const oracleTemplateCache = new Map<string, readonly ParsedOracleTrigger[]>();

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

export function parseOracleTriggerTemplates(
  cardDefId: string,
  oracleText: string,
): readonly ParsedOracleTrigger[] {
  const cacheKey = `${cardDefId}::${oracleText}`;
  const cached = oracleTemplateCache.get(cacheKey);
  if (cached) return cached;

  const parsed: ParsedOracleTrigger[] = [];
  // Strip parenthetical reminder text (e.g. Suspend's "(... At the beginning of your upkeep, remove a time counter.)")
  // so reminder text on Lotus Bloom / Vanishing / Echo cards is never mistaken for an active battlefield trigger.
  const strippedOracle = oracleText.replace(/\([^()]*\)/g, ' ');
  const clauses = strippedOracle.split(/\r?\n|(?<=\.)\s+/);

  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (!clause) continue;
    const lower = clause.toLowerCase();

    // Ignore replacement effects and non-triggered static abilities
    if (lower.includes('instead')) continue;
    if (!/^(when|whenever|at)\b/i.test(clause)) continue;

    const stepMatch = STEP_TRIGGER_RE.exec(clause);
    if (stepMatch) {
      const targetStep = mapStepName(stepMatch[2]!);
      if (targetStep) {
        parsed.push({
          kind: 'STEP',
          clause: stepMatch[0],
          controllerOnly: stepMatch[1]!.toLowerCase() === 'your',
          stepScope: stepMatch[1]!.toLowerCase() === 'your' ? 'YOUR' : 'EACH',
          targetStep,
          ...(stepMatch[3] ? { interveningIf: stepMatch[3].trim() } : {}),
        });
        continue;
      }
    }

    const atkBatch = ATTACK_BATCH_RE.exec(clause);
    if (atkBatch) {
      const nonPrefix = atkBatch[1]?.trim();
      const excludedSubtype = nonPrefix
        ? nonPrefix.replace(/^non-/i, '').replace(/^\w/, (c) => c.toUpperCase())
        : undefined;
      parsed.push({
        kind: 'ATTACKS',
        clause: atkBatch[0],
        controllerOnly: Boolean(atkBatch[2]),
        ...(excludedSubtype !== undefined ? { excludedSubtype } : {}),
      });
      continue;
    }

    if (/whenever\s+[^,]+?\s+attacks\b/i.test(clause)) {
      parsed.push({ kind: 'ATTACKS', clause, controllerOnly: true, selfOnly: true });
    } else if (/whenever\s+[^,]+?\s+blocks\b/i.test(clause)) {
      parsed.push({ kind: 'BLOCKS', clause, controllerOnly: true });
    } else if (/whenever\s+[^,]+?\s+deals combat damage\b/i.test(clause)) {
      parsed.push({ kind: 'COMBAT_DAMAGE', clause, controllerOnly: true });
    } else if (/when\s+[^,]+?\s+enters\b/i.test(clause)) {
      parsed.push({ kind: 'ETB', clause, controllerOnly: false, selfOnly: true });
    } else if (/whenever\s+(?:a|another)\s+creature\s+enters\b/i.test(clause)) {
      parsed.push({ kind: 'ETB', clause, controllerOnly: lower.includes('you control'), selfOnly: false });
    } else if (/whenever\s+(?:a|another)\s+creature\s+dies\b/i.test(clause)) {
      parsed.push({ kind: 'DIES', clause, controllerOnly: lower.includes('you control'), selfOnly: false });
    } else if (/when\s+[^,]+?\s+dies\b/i.test(clause)) {
      parsed.push({ kind: 'DIES', clause, controllerOnly: false, selfOnly: true });
    } else if (/whenever\s+[^,]+?\s+leaves the battlefield\b/i.test(clause)) {
      parsed.push({ kind: 'LTB', clause, controllerOnly: false, selfOnly: true });
    } else if (/whenever\s+you\s+cast\s+a\s+(noncreature|instant or sorcery)?\s*spell\b/i.test(clause)) {
      const m = /whenever\s+you\s+cast\s+a\s+(noncreature|instant or sorcery)?\s*spell\b/i.exec(clause);
      const q = m?.[1]?.toLowerCase();
      parsed.push({
        kind: 'CAST',
        clause,
        controllerOnly: true,
        ...(q === 'noncreature'
          ? { spellTypeFilter: 'NONCREATURE' }
          : q === 'instant or sorcery'
            ? { spellTypeFilter: 'INSTANT_OR_SORCERY' }
            : {}),
      });
    } else if (/whenever\s+you\s+gain\s+life\b/i.test(clause)) {
      parsed.push({ kind: 'GAIN_LIFE', clause, controllerOnly: true });
    } else if (/whenever\s+you\s+draw\s+a\s+card\b/i.test(clause)) {
      parsed.push({ kind: 'DRAW_CARD', clause, controllerOnly: true });
    } else if (/whenever\s+you\s+sacrifice\b/i.test(clause)) {
      parsed.push({ kind: 'SACRIFICE', clause, controllerOnly: true });
    } else if (/whenever\s+a\s+counter\s+is\s+put\s+on\b/i.test(clause)) {
      parsed.push({ kind: 'COUNTER_ADDED', clause, controllerOnly: false });
    }
  }

  oracleTemplateCache.set(cacheKey, parsed);
  return parsed;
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

export interface OracleWatcherState {
  lifeGainedThisTurn: Record<PlayerId, number>;
  delayedTriggers: ActiveDelayedTrigger[];
  pendingExpected: PendingExpectedTrigger[];
  violations: AuditViolation[];
}

export function createOracleWatcherState(): OracleWatcherState {
  return {
    lifeGainedThisTurn: {},
    delayedTriggers: [],
    pendingExpected: [],
    violations: [],
  };
}

function flushPendingAsMissed(
  watcher: OracleWatcherState,
  seed: number,
  filterFn?: (p: PendingExpectedTrigger) => boolean,
): void {
  const remaining: PendingExpectedTrigger[] = [];
  for (const p of watcher.pendingExpected) {
    if (!filterFn || filterFn(p)) {
      watcher.violations.push({
        checkName: 'triggers',
        cardNameOrRule: `${p.sourceName} (MISSED_TRIGGER)`,
        summary: `MISSED_TRIGGER: "${p.clause}" did not hit stack`,
        seed,
        seq: p.seq,
        turn: p.turn,
        step: p.step,
        expected: 'trigger on stack',
        actual: 'MISSED_TRIGGER',
      });
    } else {
      remaining.push(p);
    }
  }
  watcher.pendingExpected = remaining;
}

export function onLedgerEvent(
  watcher: OracleWatcherState,
  prevState: GameState | undefined,
  entry: LedgerEntry,
  nextState: GameState | undefined,
  seed: number,
): void {
  const event: GameEvent | undefined = entry.event;
  const state = nextState ?? prevState;

  // Satisfy pending expected triggers when a matching STACK_PUSH or TRIGGER_QUEUE occurs
  if (entry.kind === 'STACK_PUSH' || entry.kind === 'TRIGGER_QUEUE') {
    const srcId = String(event?.sourceId ?? entry.payload.sourceId ?? '');
    const abId = String(entry.payload.abilityId ?? event?.details?.abilityId ?? '');
    const srcName = String(entry.payload.sourceName ?? event?.details?.sourceName ?? '').replace(
      /\s+trigger$/i,
      '',
    );
    let idx = srcId ? watcher.pendingExpected.findIndex((p) => p.sourceId === srcId) : -1;
    if (idx === -1 && abId.startsWith('delayed_') && srcName) {
      idx = watcher.pendingExpected.findIndex((p) => p.sourceName === srcName);
    }
    if (idx !== -1) {
      watcher.pendingExpected.splice(idx, 1);
    }
  }

  // Track delayed triggers created on STACK_RESOLVE (skip fizzled items, permanent spells,
  // delayed triggers resolving themselves, 0-target "up to one" resolutions, and no-exile flickers)
  if (entry.kind === 'STACK_RESOLVE' && entry.event?.type !== EventType.StackItemFizzled) {
    const srcObj = event?.sourceId ? state?.objects[event.sourceId] : undefined;
    const rawCandidateText = String(entry.payload.oracleText ?? entry.payload.delayedText ?? '');
    const isPermanentSpell =
      entry.payload.stackItemKind === 'SPELL' &&
      ((srcObj !== undefined &&
        !(srcObj.computed?.effective ?? srcObj.base).cardTypes.some(
          (t) => t === CardType.Instant || t === CardType.Sorcery,
        )) ||
        /^(?:when|whenever)\b/i.test(rawCandidateText.trim()));
    const isDelayedSelf = String(entry.payload.abilityId ?? '').startsWith('delayed_');
    const rawDelayedText = isPermanentSpell || isDelayedSelf ? '' : rawCandidateText;
    const zeroUpToTargets =
      /\bup to (?:one|two|three|\d+)\b/i.test(rawDelayedText) &&
      (entry.targetSelection === undefined || entry.targetSelection.targetIds.length === 0);
    const flickerWithoutExile =
      /\bexile\b[\s\S]*\breturn\s+that\s+card\b/i.test(rawDelayedText) &&
      entry.stateDiff !== undefined &&
      !entry.stateDiff.zoneTransitions.some((z) => z.toZone === 'EXILE') &&
      (entry.stateDiff.delayedTriggersCreated?.length ?? 0) === 0;
    const delayedText = zeroUpToTargets || flickerWithoutExile ? '' : rawDelayedText;
    const m = DELAYED_STEP_RE.exec(delayedText);
    const sourceId = String(entry.payload.sourceId ?? event?.sourceId ?? '');
    const controllerId = String(entry.payload.controllerId ?? event?.playerId ?? '');
    if (m && sourceId && controllerId) {
      const targetStep = mapStepName(m[1]!);
      if (targetStep) {
        watcher.delayedTriggers.push({
          sourceId,
          sourceName: String(entry.payload.sourceName ?? sourceId).replace(/\s+trigger$/i, ''),
          controllerId,
          targetStep,
          clause: m[0],
        });
      }
    } else if (/when that creature dies this turn/i.test(delayedText) && sourceId && controllerId) {
      watcher.delayedTriggers.push({
        sourceId,
        sourceName: String(entry.payload.sourceName ?? sourceId).replace(/\s+trigger$/i, ''),
        controllerId,
        onDiesThisTurn: true,
        clause: 'when that creature dies this turn',
      });
    }
  }

  if (!event || !state) return;

  // Window boundary: flush any unsatisfied triggers before priority/step/turn advances
  if (
    event.type === EventType.PriorityGranted ||
    event.type === EventType.StepChanged ||
    event.type === EventType.TurnEnded
  ) {
    flushPendingAsMissed(watcher, seed);
  }

  if (event.type === EventType.TurnStarted) {
    watcher.lifeGainedThisTurn = {};
    watcher.delayedTriggers = watcher.delayedTriggers.filter((d) => !d.onDiesThisTurn);
  }

  if (event.type === EventType.LifeChanged && event.playerId && (event.amount ?? 0) > 0) {
    watcher.lifeGainedThisTurn[event.playerId] =
      (watcher.lifeGainedThisTurn[event.playerId] ?? 0) + (event.amount ?? 0);
  }

  const scanBattlefield = (fn: (perm: CardObject, trig: ParsedOracleTrigger) => void): void => {
    for (const permId of state.battlefield) {
      const perm = state.objects[permId];
      if (!perm || perm.phasedOut) continue;
      const eff = perm.computed?.effective ?? perm.base;
      const templates = parseOracleTriggerTemplates(perm.cardDefId, eff.oracleText);
      for (const trig of templates) {
        fn(perm, trig);
      }
    }
  };

  if (event.type === EventType.AttackersDeclared) {
    const attackerIds = entry.combatDeclaration?.attackerIds ?? [];
    const attackingPlayerId =
      entry.combatDeclaration?.attackingPlayerId ?? event.playerId ?? state.activePlayerId;

    scanBattlefield((perm, trig) => {
      if (trig.kind !== 'ATTACKS') return;
      const permCtrl = perm.computed?.controllerId ?? perm.controllerId;
      if (trig.controllerOnly && permCtrl !== attackingPlayerId) return;
      if (trig.selfOnly && !attackerIds.includes(perm.id)) return;

      const matches = attackerIds.some((attId) => {
        const attObj = state.objects[attId];
        if (!attObj) return false;
        const attEff = attObj.computed?.effective ?? attObj.base;
        if (trig.excludedSubtype && attEff.subtypes.includes(trig.excludedSubtype)) return false;
        return true;
      });
      if (matches) {
        watcher.pendingExpected.push({
          sourceId: perm.id,
          sourceName: (perm.computed?.effective ?? perm.base).name,
          clause: trig.clause,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
        });
      }
    });
  } else if (event.type === EventType.EntersBattlefield && event.objectId) {
    const entered = state.objects[event.objectId];
    if (entered) {
      const enteredEff = entered.computed?.effective ?? entered.base;
      scanBattlefield((perm, trig) => {
        if (trig.kind !== 'ETB') return;
        if (trig.selfOnly && perm.id !== entered.id) return;
        if (!trig.selfOnly && (!enteredEff.cardTypes.includes(CardType.Creature) || perm.id === entered.id)) return;
        const permCtrl = perm.computed?.controllerId ?? perm.controllerId;
        const enteredCtrl = entered.computed?.controllerId ?? entered.controllerId;
        if (trig.controllerOnly && permCtrl !== enteredCtrl) return;

        watcher.pendingExpected.push({
          sourceId: perm.id,
          sourceName: (perm.computed?.effective ?? perm.base).name,
          clause: trig.clause,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
        });
      });
    }
  } else if (
    event.type === EventType.ZoneChanged &&
    event.fromZone === Zone.Battlefield &&
    event.toZone === Zone.Graveyard
  ) {
    const deadObj = event.objectId ? state.objects[event.objectId] : undefined;
    const isCreature = deadObj ? (deadObj.computed?.effective ?? deadObj.base).cardTypes.includes(CardType.Creature) : true;
    scanBattlefield((perm, trig) => {
      if (trig.kind !== 'DIES') return;
      if (!trig.selfOnly && !isCreature) return;
      if (trig.selfOnly && perm.id !== event.objectId) return;
      watcher.pendingExpected.push({
        sourceId: perm.id,
        sourceName: (perm.computed?.effective ?? perm.base).name,
        clause: trig.clause,
        seq: entry.seq,
        turn: entry.turn,
        step: entry.step,
      });
    });
    const remainingDelayed: ActiveDelayedTrigger[] = [];
    for (const dt of watcher.delayedTriggers) {
      if (dt.onDiesThisTurn) {
        watcher.pendingExpected.push({
          sourceId: dt.sourceId,
          sourceName: dt.sourceName,
          clause: dt.clause,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
        });
      } else {
        remainingDelayed.push(dt);
      }
    }
    watcher.delayedTriggers = remainingDelayed;
  } else if (event.type === EventType.SpellCast && event.objectId) {
    const castObj = state.objects[event.objectId];
    const castEff = castObj ? (castObj.computed?.effective ?? castObj.base) : undefined;
    scanBattlefield((perm, trig) => {
      if (trig.kind !== 'CAST') return;
      const permCtrl = perm.computed?.controllerId ?? perm.controllerId;
      if (trig.controllerOnly && permCtrl !== event.playerId) return;
      if (trig.spellTypeFilter === 'NONCREATURE' && castEff?.cardTypes.includes(CardType.Creature)) return;
      if (
        trig.spellTypeFilter === 'INSTANT_OR_SORCERY' &&
        !castEff?.cardTypes.includes(CardType.Instant) &&
        !castEff?.cardTypes.includes(CardType.Sorcery)
      ) {
        return;
      }
      watcher.pendingExpected.push({
        sourceId: perm.id,
        sourceName: (perm.computed?.effective ?? perm.base).name,
        clause: trig.clause,
        seq: entry.seq,
        turn: entry.turn,
        step: entry.step,
      });
    });
  } else if (event.type === EventType.StepChanged) {
    const enteredStep = (event.details?.to as TurnStep | undefined) ?? event.step ?? state.step;
    scanBattlefield((perm, trig) => {
      if (trig.kind !== 'STEP' || trig.targetStep !== enteredStep) return;
      const permCtrl = perm.computed?.controllerId ?? perm.controllerId;
      if (trig.stepScope === 'YOUR' && permCtrl !== state.activePlayerId) return;

      const cond = trig.interveningIf
        ? evaluateInterveningIf(trig.interveningIf, state, permCtrl, watcher.lifeGainedThisTurn)
        : true;
      if (cond === null) return;

      if (cond) {
        watcher.pendingExpected.push({
          sourceId: perm.id,
          sourceName: (perm.computed?.effective ?? perm.base).name,
          clause: trig.clause,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
        });
      }
    });

    const remaining: ActiveDelayedTrigger[] = [];
    for (const dt of watcher.delayedTriggers) {
      if (dt.targetStep === enteredStep) {
        watcher.pendingExpected.push({
          sourceId: dt.sourceId,
          sourceName: dt.sourceName,
          clause: dt.clause,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
        });
      } else {
        remaining.push(dt);
      }
    }
    watcher.delayedTriggers = remaining;
  }
}

export function auditOracleTriggers(
  ledger: RulesAuditLedger,
  seed: number,
): readonly AuditViolation[] {
  const watcher = createOracleWatcherState();
  const entries = ledger.getEntries();
  let prevState: GameState | undefined;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const nextState = entry.stateSnapshot ?? prevState;

    // Detect FALSE_TRIGGER when an intervening-if trigger fires while condition is false
    if (
      (entry.kind === 'TRIGGER_QUEUE' ||
        (entry.kind === 'STACK_PUSH' && entry.payload.stackItemKind === 'TRIGGERED_ABILITY')) &&
      nextState
    ) {
      const srcId = String(entry.event?.sourceId ?? entry.payload.sourceId ?? '');
      const srcObj = srcId ? nextState.objects[srcId] : undefined;
      if (srcObj) {
        const eff = srcObj.computed?.effective ?? srcObj.base;
        const templates = parseOracleTriggerTemplates(srcObj.cardDefId, eff.oracleText);
        const stepTrig = templates.find((t) => t.kind === 'STEP' && t.interveningIf);
        if (stepTrig?.interveningIf) {
          const ctrl = srcObj.computed?.controllerId ?? srcObj.controllerId;
          const cond = evaluateInterveningIf(
            stepTrig.interveningIf,
            nextState,
            ctrl,
            watcher.lifeGainedThisTurn,
          );
          if (cond === false) {
            watcher.violations.push({
              checkName: 'triggers',
              cardNameOrRule: `${eff.name} (FALSE_TRIGGER)`,
              summary: `FALSE_TRIGGER: "${stepTrig.clause}" condition false yet trigger fired`,
              seed,
              seq: entry.seq,
              turn: entry.turn,
              step: entry.step,
              expected: 'no trigger (CR 603.4)',
              actual: 'FALSE_TRIGGER',
            });
          }
        }
      }
    }

    onLedgerEvent(watcher, prevState, entry, nextState, seed);
    if (entry.stateSnapshot) {
      prevState = entry.stateSnapshot;
    }
  }

  flushPendingAsMissed(watcher, seed);
  return watcher.violations;
}
