/**
 * Commander Tabletop Simulator — Event-Sourced Rules Auditors (6 Checks)
 *
 * 1. triggers — Trigger Cardinality & Scope (double triggers, missed triggers, reflexive conflation)
 * 2. targets  — Target Legality at stack-push & resolution (excludeSelf, nonland/animated-land, status)
 * 3. apnap    — APNAP & Stack Ordering (Active -> Non-Active Player ordering)
 * 4. sba      — SBA & Priority Timing (no priority or resolution while SBAs are pending)
 * 5. layers   — Timestamp & Layer 1–7 recomputation diff against engine state
 * 6. format   — Format & Zone Conservation (Commander 1+99 / 2+98, 60-card sideboard exclusion & Bo3 conservation)
 */

import {
  applySideboardSwaps,
  createSideboardSession,
  validateSideboardSession,
} from '../../../src/engine/sideboard';
import { matchesObjectFilter } from '../../../src/engine/search';
import { getAPNAPOrder } from '../../../src/engine/state';
import { hasKeyword, isProtectedFrom } from '../../../src/engine/targeting';
import {
  CardType,
  CounterType,
  EventType,
  Keyword,
  Layer,
  Zone,
  type CardCharacteristics,
  type CardObject,
  type ContinuousEffect,
  type GameState,
  type ObjectId,
  type PlayerDeckInput,
  type TurnStep,
} from '../../../src/engine/types';
import { assertNoNaNValues, assertSbaQuiescence, assertZoneUniqueness } from '../invariants';
import {
  findContractForCard,
  type CardContractsCache,
  type ContractTargetFilter,
} from './cardContracts';
import type { LedgerEntry, RulesAuditLedger } from './ledger';
import { auditOracleTriggers } from './oracleTriggerCheck';
import { auditWithRulesOracle } from './rulesOracle';
import type { SemanticJudgeOptions } from './semanticJudge';

export type AuditCheckName =
  | 'triggers'
  | 'targets'
  | 'apnap'
  | 'sba'
  | 'layers'
  | 'format'
  | 'clause-contract';
export type AuditCheckSelection = 'all' | AuditCheckName | readonly AuditCheckName[];
export type AuditFormatMode = 'commander' | '60card' | 'standard' | 'modern' | 'pioneer' | 'legacy';

const ALL_AUDIT_CHECKS: readonly AuditCheckName[] = [
  'triggers',
  'targets',
  'apnap',
  'sba',
  'layers',
  'format',
  'clause-contract',
];

export function parseAuditCheckSelection(raw: string): AuditCheckSelection {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'all' || trimmed === '') {
    return 'all';
  }
  const parts = trimmed
    .split(',')
    .map((p) => p.trim())
    .filter((p): p is AuditCheckName =>
      (ALL_AUDIT_CHECKS as readonly string[]).includes(p),
    );
  if (parts.length === 0) return 'all';
  if (parts.length === 1) return parts[0]!;
  return [...new Set(parts)];
}

export function formatAuditCheckSelection(selection: AuditCheckSelection): string {
  return Array.isArray(selection) ? selection.join(',') : String(selection);
}

export interface AuditViolation {
  readonly checkName: AuditCheckName;
  readonly cardNameOrRule: string;
  readonly summary: string;
  readonly seed: number;
  readonly seq: number;
  readonly turn: number;
  readonly step: TurnStep;
  readonly expected: unknown;
  readonly actual: unknown;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface AuditContext {
  readonly seed: number;
  readonly format: AuditFormatMode;
  readonly ledger: RulesAuditLedger;
  readonly contracts: CardContractsCache;
  readonly initialDecks: readonly PlayerDeckInput[];
  readonly initialState: GameState;
  readonly finalState: GameState;
  readonly semanticJudge?: boolean;
  readonly semanticJudgeOptions?: SemanticJudgeOptions;
}

// ---------------------------------------------------------------------------
// 1. Trigger Cardinality & Scope Auditor
// ---------------------------------------------------------------------------

export function auditTriggers(
  ledger: RulesAuditLedger,
  contracts: CardContractsCache,
  seed: number,
): readonly AuditViolation[] {
  const violations: AuditViolation[] = [];
  const entries = ledger.getEntries();

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;

    // Inspect each DECLARE_ATTACKERS event window up to the next ACTION
    if (entry.kind === 'EVENT' && entry.event?.type === EventType.AttackersDeclared && entry.stateSnapshot) {
      const state = entry.stateSnapshot;
      const decl = entry.combatDeclaration;
      const attackingPlayerId = decl?.attackingPlayerId ?? entry.event.playerId ?? state.activePlayerId;
      const attackerIds = decl?.attackerIds ?? [];

      // Gather all TRIGGER_QUEUE entries emitted in this action window (until next ACTION)
      const windowQueues: LedgerEntry[] = [];
      for (let j = i + 1; j < entries.length; j += 1) {
        const next = entries[j]!;
        if (next.kind === 'ACTION') break;
        if (next.kind === 'TRIGGER_QUEUE') {
          windowQueues.push(next);
        }
      }

      // Check for reflexive trigger conflation during attack declaration
      const prematureReflexive = windowQueues.filter((q) => q.payload.reflexive === true);
      if (prematureReflexive.length > 0) {
        violations.push({
          checkName: 'triggers',
          cardNameOrRule: 'Rule 603.12 (Reflexive Trigger)',
          summary: 'Reflexive trigger queued during attack declaration before cost payment',
          seed,
          seq: prematureReflexive[0]!.seq,
          turn: entry.turn,
          step: entry.step,
          expected: 0,
          actual: prematureReflexive.length,
        });
      }

      // Compare expected vs actual TRIGGER_QUEUE count for every contracted permanent on battlefield
      for (const permId of state.battlefield) {
        const perm = state.objects[permId];
        if (!perm || perm.phasedOut) continue;
        const contract = findContractForCard(contracts, perm.base.name);
        if (!contract) continue;
        const ctrlId = perm.computed?.controllerId ?? perm.controllerId;

        for (const trig of contract.triggers) {
          if (trig.scope !== 'PER_COMBAT_DECLARATION' && trig.scope !== 'PER_SOURCE_ATTACK') {
            continue;
          }

          let expectedCount = 0;
          if (trig.scope === 'PER_COMBAT_DECLARATION') {
            const matchesController = !trig.controllerOnly || ctrlId === attackingPlayerId;
            expectedCount = matchesController && attackerIds.length >= 1 ? 1 : 0;
          } else if (trig.scope === 'PER_SOURCE_ATTACK') {
            expectedCount = attackerIds.includes(perm.id) ? 1 : 0;
          }

          const matchingQueued = windowQueues.filter(
            (q) =>
              q.event?.sourceId === perm.id &&
              String(q.payload.abilityId ?? '') === trig.abilityId,
          );

          if (matchingQueued.length !== expectedCount) {
            const label =
              matchingQueued.length > expectedCount
                ? `Double/excess attack trigger (${matchingQueued.length}x instead of ${expectedCount}x)`
                : `Missed attack trigger (${matchingQueued.length}x instead of ${expectedCount}x)`;
            violations.push({
              checkName: 'triggers',
              cardNameOrRule: `${contract.cardName} (${trig.abilityId})`,
              summary: label,
              seed,
              seq: entry.seq,
              turn: entry.turn,
              step: entry.step,
              expected: expectedCount,
              actual: matchingQueued.length,
              details: {
                sourceId: perm.id,
                attackerCount: attackerIds.length,
                scope: trig.scope,
              },
            });
          }
        }
      }
    }

    // Also inspect ENTERS_BATTLEFIELD for PER_OTHER_CREATURE_ETB contracts (e.g., Guide of Souls)
    if (entry.kind === 'EVENT' && entry.event?.type === EventType.EntersBattlefield && entry.stateSnapshot) {
      const state = entry.stateSnapshot;
      const enteredId = entry.event.objectId;
      const enteredObj = enteredId ? state.objects[enteredId] : undefined;
      if (!enteredObj) continue;
      const enteredEff = enteredObj.computed?.effective ?? enteredObj.base;
      if (!enteredEff.cardTypes.includes(CardType.Creature)) continue;
      const enteredCtrl = enteredObj.computed?.controllerId ?? enteredObj.controllerId;

      const windowQueues: LedgerEntry[] = [];
      for (let j = i + 1; j < entries.length; j += 1) {
        const next = entries[j]!;
        if (next.kind === 'ACTION') break;
        if (next.kind === 'TRIGGER_QUEUE' && next.payload.triggerEventId === entry.event.id) {
          windowQueues.push(next);
        }
      }

      for (const permId of state.battlefield) {
        if (permId === enteredObj.id) continue;
        const perm = state.objects[permId];
        if (!perm || perm.phasedOut) continue;
        const contract = findContractForCard(contracts, perm.base.name);
        if (!contract) continue;
        const ctrlId = perm.computed?.controllerId ?? perm.controllerId;

        for (const trig of contract.triggers) {
          if (trig.scope !== 'PER_OTHER_CREATURE_ETB') continue;
          const expectedCount = !trig.controllerOnly || ctrlId === enteredCtrl ? 1 : 0;
          const actualCount = windowQueues.filter(
            (q) =>
              q.event?.sourceId === perm.id &&
              String(q.payload.abilityId ?? '') === trig.abilityId,
          ).length;

          if (actualCount !== expectedCount) {
            violations.push({
              checkName: 'triggers',
              cardNameOrRule: `${contract.cardName} (${trig.abilityId})`,
              summary: `ETB trigger cardinality mismatch (${actualCount}x vs expected ${expectedCount}x)`,
              seed,
              seq: entry.seq,
              turn: entry.turn,
              step: entry.step,
              expected: expectedCount,
              actual: actualCount,
              details: { enteredObjectId: enteredObj.id, sourceId: perm.id },
            });
          }
        }
      }
    }
  }

  return [...violations, ...auditOracleTriggers(ledger, seed)];
}

// ---------------------------------------------------------------------------
// 2. Target Legality Auditor
// ---------------------------------------------------------------------------

function validateTargetAgainstContract(
  state: GameState,
  sourceId: ObjectId,
  controllerId: string,
  targetIds: readonly string[],
  targetKinds: readonly string[],
  filter: ContractTargetFilter,
): readonly string[] {
  const issues: string[] = [];

  if (targetIds.length < filter.min || targetIds.length > filter.max) {
    issues.push(
      `Target count ${targetIds.length} outside allowed [${filter.min}, ${filter.max}]`,
    );
  }

  const sourceObj = state.objects[sourceId];

  for (let i = 0; i < targetIds.length; i += 1) {
    const tid = targetIds[i]!;
    const kind = targetKinds[i] ?? 'OBJECT';

    if (filter.allowedKinds && !filter.allowedKinds.includes(kind as 'OBJECT' | 'PLAYER' | 'STACK_ITEM')) {
      issues.push(`Target "${tid}" has disallowed kind ${kind}`);
      continue;
    }

    if (kind === 'OBJECT') {
      if (filter.excludeSelf && tid === sourceId) {
        issues.push(`Target "${tid}" violates excludeSelf (cannot target itself)`);
      }

      const targetObj = state.objects[tid];
      if (!targetObj) {
        issues.push(`Target object "${tid}" does not exist in GameState`);
        continue;
      }

      if (filter.zone !== undefined && targetObj.zone !== filter.zone) {
        issues.push(`Target "${tid}" is in ${targetObj.zone}, expected ${filter.zone}`);
      }

      const eff = targetObj.computed?.effective ?? targetObj.base;
      const targetCtrl = targetObj.computed?.controllerId ?? targetObj.controllerId;

      if (filter.types && !filter.types.some((t) => eff.cardTypes.includes(t))) {
        issues.push(
          `Target "${eff.name}" lacks required type(s) [${filter.types.join(', ')}] (has [${eff.cardTypes.join(', ')}])`,
        );
      }

      if (filter.excludeTypes && filter.excludeTypes.some((t) => eff.cardTypes.includes(t))) {
        issues.push(
          `Target "${eff.name}" has forbidden type(s) [${filter.excludeTypes.join(', ')}] (has [${eff.cardTypes.join(', ')}])`,
        );
      }

      if (filter.status) {
        for (const st of filter.status) {
          if (st === 'ATTACKING') {
            const isAtt = state.combat?.attackers.some((a) => a.attackerId === tid) ?? false;
            if (!isAtt) issues.push(`Target "${eff.name}" is not attacking`);
          } else if (st === 'BLOCKING') {
            const isBlk = state.combat?.blockers.some((b) => b.blockerId === tid) ?? false;
            if (!isBlk) issues.push(`Target "${eff.name}" is not blocking`);
          } else if (st === 'TAPPED' && !targetObj.tapped) {
            issues.push(`Target "${eff.name}" is not tapped`);
          } else if (st === 'UNTAPPED' && targetObj.tapped) {
            issues.push(`Target "${eff.name}" is tapped`);
          }
        }
      }

      if (targetObj.zone === Zone.Battlefield) {
        if (hasKeyword(targetObj, Keyword.Shroud)) {
          issues.push(`Target "${eff.name}" has Shroud`);
        }
        if (hasKeyword(targetObj, Keyword.Hexproof) && targetCtrl !== controllerId) {
          issues.push(`Target "${eff.name}" has Hexproof against opponent ${controllerId}`);
        }
        if (sourceObj && isProtectedFrom(targetObj, sourceObj)) {
          issues.push(`Target "${eff.name}" has Protection from ${sourceObj.base.name}`);
        }
      }
    }
  }

  return issues;
}

export function auditTargets(
  ledger: RulesAuditLedger,
  contracts: CardContractsCache,
  seed: number,
): readonly AuditViolation[] {
  const violations: AuditViolation[] = [];
  const entries = ledger.getEntries();

  for (const entry of entries) {
    if (entry.kind !== 'STACK_PUSH' || !entry.targetSelection || !entry.stateSnapshot) {
      continue;
    }

    const sel = entry.targetSelection;
    const state = entry.stateSnapshot;
    const sourceName =
      sel.sourceName ?? state.objects[sel.sourceId]?.base.name ?? sel.sourceId;
    const contract = findContractForCard(contracts, sourceName);
    if (!contract) continue;

    let filter: ContractTargetFilter | undefined;
    if (sel.abilityId !== undefined) {
      const trigContract = contract.triggers.find((t) => t.abilityId === sel.abilityId);
      if (trigContract?.targetFilter) {
        filter = trigContract.targetFilter;
      } else if (sel.abilityId.startsWith('reflexive_')) {
        filter = contract.triggers.find((t) => t.reflexive?.targetFilter)?.reflexive?.targetFilter;
      }
    } else if (contract.spellTargetFilter) {
      filter = contract.spellTargetFilter;
    }

    if (!filter) continue;

    const issues = validateTargetAgainstContract(
      state,
      sel.sourceId,
      sel.controllerId,
      sel.targetIds,
      sel.targetKinds,
      filter,
    );

    for (const issue of issues) {
      violations.push({
        checkName: 'targets',
        cardNameOrRule: `${contract.cardName} (${sel.abilityId ?? 'spell'})`,
        summary: issue,
        seed,
        seq: entry.seq,
        turn: entry.turn,
        step: entry.step,
        expected: filter,
        actual: sel.targetIds,
        details: { sourceId: sel.sourceId, stackItemId: sel.stackItemId ?? null },
      });
    }
  }

  return [...violations, ...auditOracleTriggers(ledger, seed)];
}

// ---------------------------------------------------------------------------
// 3. APNAP & Stack Ordering Auditor
// ---------------------------------------------------------------------------

export function auditApnap(
  ledger: RulesAuditLedger,
  seed: number,
): readonly AuditViolation[] {
  const violations: AuditViolation[] = [];
  const entries = ledger.getEntries();

  // Group contiguous TriggerPutOnStack entries between non-trigger ACTION boundaries
  let batch: LedgerEntry[] = [];

  const checkBatch = (group: readonly LedgerEntry[]): void => {
    if (group.length < 2) return;
    const first = group[0]!;
    if (!first.stateSnapshot) return;
    const apnapOrder = getAPNAPOrder(first.stateSnapshot);
    let maxSeenRank = -1;

    for (const entry of group) {
      const ctrl = String(entry.payload.controllerId ?? entry.event?.playerId ?? '');
      const rank = apnapOrder.indexOf(ctrl);
      if (rank === -1) continue;
      if (rank < maxSeenRank) {
        violations.push({
          checkName: 'apnap',
          cardNameOrRule: 'Rule 101.4 / 603.3b (APNAP)',
          summary: `Trigger for ${ctrl} pushed after later-APNAP player (AP must push first/bottom)`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: apnapOrder,
          actual: group.map((g) => g.payload.controllerId ?? g.event?.playerId),
        });
        break;
      }
      maxSeenRank = rank;
    }
  };

  for (const entry of entries) {
    if (entry.kind === 'STACK_PUSH' && entry.event?.type === EventType.TriggerPutOnStack) {
      batch.push(entry);
    } else if (entry.kind === 'ACTION' || entry.kind === 'STACK_RESOLVE') {
      checkBatch(batch);
      batch = [];
    }
  }
  checkBatch(batch);

  return [...violations, ...auditOracleTriggers(ledger, seed)];
}

// ---------------------------------------------------------------------------
// 4. SBA & Priority Timing Auditor
// ---------------------------------------------------------------------------

export function auditSbaAndPriority(
  ledger: RulesAuditLedger,
  seed: number,
): readonly AuditViolation[] {
  const violations: AuditViolation[] = [];
  const entries = ledger.getEntries();

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (!entry.stateSnapshot) continue;

    // Rule 117.5: No player may receive priority while SBAs are pending
    if (entry.kind === 'EVENT' && entry.event?.type === EventType.PriorityGranted) {
      const sbaIssues = assertSbaQuiescence(entry.stateSnapshot);
      for (const issue of sbaIssues) {
        violations.push({
          checkName: 'sba',
          cardNameOrRule: 'Rule 117.5 / 704 (Priority SBA Gate)',
          summary: `Priority granted while SBA pending: ${issue.message}`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: '0 pending SBAs',
          actual: issue.details,
        });
      }
    }

    // Verify no stack item resolved while SBA_CHECK immediately prior reported pending SBAs
    if (entry.kind === 'STACK_RESOLVE' && i > 0) {
      const prev = entries[i - 1]!;
      if (prev.kind === 'SBA_CHECK' && Number(prev.payload.pendingCount ?? 0) > 0) {
        violations.push({
          checkName: 'sba',
          cardNameOrRule: 'Rule 704.3 (Pre-Resolution SBA Check)',
          summary: 'Stack item resolved while SBAs were still pending',
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: 0,
          actual: prev.payload.pendingCount,
        });
      }
    }
  }

  return [...violations, ...auditOracleTriggers(ledger, seed)];
}

// ---------------------------------------------------------------------------
// 5. Timestamp & Layer 1–7 Auditor
// ---------------------------------------------------------------------------

const LAYER_ORDER: readonly Layer[] = [
  Layer.L1a_Copy,
  Layer.L1b_FaceDown,
  Layer.L2_Control,
  Layer.L3_Text,
  Layer.L4_Type,
  Layer.L5_Color,
  Layer.L6_Ability,
  Layer.L7a_CDA,
  Layer.L7b_SetPT,
  Layer.L7c_ModifyPT,
  Layer.L7d_SwitchPT,
];

function recomputeReferenceCharacteristics(
  state: GameState,
  obj: CardObject,
): { readonly effective: CardCharacteristics; readonly controllerId: string } {
  let effective: CardCharacteristics =
    obj.isTransformed && obj.backFace ? { ...obj.backFace } : { ...obj.base };
  let controllerId = obj.controllerId;

  for (const layer of LAYER_ORDER) {
    const layerEffects: ContinuousEffect[] = state.continuousEffects
      .filter((e) => e.layer === layer)
      .sort((a, b) => a.timestamp - b.timestamp);

    for (const eff of layerEffects) {
      if (!matchesObjectFilter(state, obj, eff.filter, eff.controllerId, eff.sourceId)) {
        continue;
      }
      const op = eff.operation;
      switch (op.layer) {
        case Layer.L1a_Copy: {
          const src = state.objects[op.copySourceId];
          if (src) {
            effective = { ...(src.computed?.copiable ?? src.base), ...(op.copyOverrides ?? {}) };
          }
          break;
        }
        case Layer.L1b_FaceDown:
          effective = {
            ...effective,
            name: '',
            colors: [],
            cardTypes: [CardType.Creature],
            subtypes: [],
            keywords: [],
            abilities: [],
            power: op.power,
            toughness: op.toughness,
          };
          break;
        case Layer.L2_Control:
          controllerId = op.newControllerId;
          break;
        case Layer.L3_Text:
          effective = {
            ...effective,
            oracleText: effective.oracleText.replaceAll(op.replaceFrom, op.replaceTo),
          };
          break;
        case Layer.L4_Type: {
          let cardTypes = op.setCardTypes ? [...op.setCardTypes] : [...effective.cardTypes];
          if (op.addCardTypes) {
            for (const t of op.addCardTypes) if (!cardTypes.includes(t)) cardTypes.push(t);
          }
          if (op.removeCardTypes) {
            cardTypes = cardTypes.filter((t) => !op.removeCardTypes!.includes(t));
          }
          let subtypes = op.setSubtypes ? [...op.setSubtypes] : [...effective.subtypes];
          if (op.addSubtypes) {
            for (const st of op.addSubtypes) if (!subtypes.includes(st)) subtypes.push(st);
          }
          if (op.removeSubtypes) {
            subtypes = subtypes.filter((st) => !op.removeSubtypes!.includes(st));
          }
          effective = { ...effective, cardTypes, subtypes };
          break;
        }
        case Layer.L5_Color: {
          let colors = op.setColors ? [...op.setColors] : [...effective.colors];
          if (op.addColors) {
            for (const c of op.addColors) if (!colors.includes(c)) colors.push(c);
          }
          if (op.removeColors) {
            colors = colors.filter((c) => !op.removeColors!.includes(c));
          }
          effective = { ...effective, colors };
          break;
        }
        case Layer.L6_Ability: {
          let keywords = op.removeAllAbilities ? [] : [...effective.keywords];
          let abilities = op.removeAllAbilities ? [] : [...effective.abilities];
          if (op.addKeywords) {
            for (const kw of op.addKeywords) if (!keywords.includes(kw)) keywords.push(kw);
          }
          if (op.removeKeywords) {
            keywords = keywords.filter((kw) => !op.removeKeywords!.includes(kw));
          }
          if (op.addAbilities) {
            abilities = [...abilities, ...op.addAbilities];
          }
          effective = { ...effective, keywords, abilities };
          break;
        }
        case Layer.L7b_SetPT:
          if (effective.power !== null && effective.toughness !== null) {
            effective = { ...effective, power: op.power, toughness: op.toughness };
          }
          break;
        case Layer.L7c_ModifyPT:
          if (effective.power !== null && effective.toughness !== null) {
            effective = {
              ...effective,
              power: effective.power + op.powerDelta,
              toughness: effective.toughness + op.toughnessDelta,
            };
          }
          break;
        case Layer.L7d_SwitchPT:
          if (effective.power !== null && effective.toughness !== null) {
            effective = { ...effective, power: effective.toughness, toughness: effective.power };
          }
          break;
        case Layer.L7a_CDA:
          break;
      }
    }

    // Rule 613.4c: Apply +1/+1 and -1/-1 counters in sublayer 7c
    if (layer === Layer.L7c_ModifyPT && effective.power !== null && effective.toughness !== null) {
      const plus = obj.counters[CounterType.PlusOnePlusOne] ?? 0;
      const minus = obj.counters[CounterType.MinusOneMinusOne] ?? 0;
      const delta = plus - minus;
      if (delta !== 0) {
        effective = {
          ...effective,
          power: effective.power + delta,
          toughness: effective.toughness + delta,
        };
      }
    }
  }

  return { effective, controllerId };
}

export function auditLayersAndTimestamps(
  ledger: RulesAuditLedger,
  finalState: GameState,
  seed: number,
): readonly AuditViolation[] {
  const violations: AuditViolation[] = [];

  // 1. Verify monotonic timestamps on ledger continuous effects
  let lastEffectTs = -1;
  for (const entry of ledger.getEntries()) {
    if (entry.continuousEffect) {
      if (entry.continuousEffect.timestamp < lastEffectTs) {
        violations.push({
          checkName: 'layers',
          cardNameOrRule: 'Rule 613.7 (Timestamp Monotonicity)',
          summary: `Continuous effect timestamp regressed (${entry.continuousEffect.timestamp} < ${lastEffectTs})`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: `>= ${lastEffectTs}`,
          actual: entry.continuousEffect.timestamp,
        });
      }
      lastEffectTs = entry.continuousEffect.timestamp;
    }
  }

  // 2. Diff reference Layer 1–7 evaluation against engine effective characteristics on battlefield
  const lastSeq = ledger.getEntries().length;
  for (const id of finalState.battlefield) {
    const obj = finalState.objects[id];
    if (!obj || obj.phasedOut) continue;

    const ref = recomputeReferenceCharacteristics(finalState, obj);
    const engineEff = obj.computed?.effective ?? obj.base;
    const engineCtrl = obj.computed?.controllerId ?? obj.controllerId;

    const diffs: string[] = [];
    if (ref.controllerId !== engineCtrl) {
      diffs.push(`controller ${engineCtrl} != ${ref.controllerId}`);
    }
    if (ref.effective.power !== engineEff.power || ref.effective.toughness !== engineEff.toughness) {
      diffs.push(
        `P/T ${String(engineEff.power)}/${String(engineEff.toughness)} != ${String(ref.effective.power)}/${String(ref.effective.toughness)}`,
      );
    }
    const refSubtypes = [...ref.effective.subtypes].sort().join(',');
    const engSubtypes = [...engineEff.subtypes].sort().join(',');
    if (refSubtypes !== engSubtypes) {
      diffs.push(`subtypes [${engSubtypes}] != [${refSubtypes}]`);
    }
    const refKeywords = [...ref.effective.keywords].sort().join(',');
    const engKeywords = [...engineEff.keywords].sort().join(',');
    if (refKeywords !== engKeywords) {
      diffs.push(`keywords [${engKeywords}] != [${refKeywords}]`);
    }

    if (diffs.length > 0) {
      violations.push({
        checkName: 'layers',
        cardNameOrRule: `Rule 613 Layers (${obj.base.name})`,
        summary: `Layer 1-7 characteristic drift: ${diffs.join('; ')}`,
        seed,
        seq: lastSeq,
        turn: finalState.turnNumber,
        step: finalState.step,
        expected: {
          controllerId: ref.controllerId,
          power: ref.effective.power,
          toughness: ref.effective.toughness,
          subtypes: ref.effective.subtypes,
          keywords: ref.effective.keywords,
        },
        actual: {
          controllerId: engineCtrl,
          power: engineEff.power,
          toughness: engineEff.toughness,
          subtypes: engineEff.subtypes,
          keywords: engineEff.keywords,
        },
        details: {
          objectId: id,
          hasComputedSnapshot: obj.computed !== undefined,
          activeContinuousEffects: finalState.continuousEffects.length,
        },
      });
    }
  }

  return [...violations, ...auditOracleTriggers(ledger, seed)];
}

// ---------------------------------------------------------------------------
// 6. Format & Zone Conservation Auditor
// ---------------------------------------------------------------------------

export function auditFormatAndZones(
  initialDecks: readonly PlayerDeckInput[],
  initialState: GameState,
  finalState: GameState,
  format: AuditFormatMode,
  seed: number,
): readonly AuditViolation[] {
  const violations: AuditViolation[] = [];

  for (const deck of initialDecks) {
    const pInit = initialState.players[deck.playerId];
    if (!pInit) continue;

    const initialCmdIds = initialState.command.filter(
      (id) => initialState.objects[id]?.ownerId === deck.playerId,
    );
    const initialInLibAndHand = [...pInit.library, ...pInit.hand];
    const libAndHandNames = initialInLibAndHand.map(
      (id) => initialState.objects[id]?.base.name ?? '',
    );

    if (format === 'commander') {
      const cmdCount = deck.commanders.length;
      const libCount = deck.library.length;
      if (cmdCount < 1 || cmdCount > 2) {
        violations.push({
          checkName: 'format',
          cardNameOrRule: 'Commander Deck Construction',
          summary: `Player ${deck.playerId} must have 1-2 commanders (found ${cmdCount})`,
          seed,
          seq: 0,
          turn: 1,
          step: initialState.step,
          expected: '1-2 commanders',
          actual: cmdCount,
        });
      }
      if (cmdCount + libCount !== 100) {
        violations.push({
          checkName: 'format',
          cardNameOrRule: 'Commander Deck Construction',
          summary: `Player ${deck.playerId} deck total is ${cmdCount + libCount}, expected exact 100 (${cmdCount} cmd + ${100 - cmdCount} lib)`,
          seed,
          seq: 0,
          turn: 1,
          step: initialState.step,
          expected: 100,
          actual: cmdCount + libCount,
        });
      }
      if (initialCmdIds.length !== cmdCount) {
        violations.push({
          checkName: 'format',
          cardNameOrRule: 'Command Zone Separation',
          summary: `Expected ${cmdCount} commander(s) in Command Zone, found ${initialCmdIds.length}`,
          seed,
          seq: 0,
          turn: 1,
          step: initialState.step,
          expected: cmdCount,
          actual: initialCmdIds.length,
        });
      }
      const cmdNames = new Set(deck.commanders.map((c) => c.base.name));
      for (const n of libAndHandNames) {
        if (cmdNames.has(n)) {
          violations.push({
            checkName: 'format',
            cardNameOrRule: 'Command Zone Separation',
            summary: `Commander "${n}" leaked into starting library/hand`,
            seed,
            seq: 0,
            turn: 1,
            step: initialState.step,
            expected: 'Command Zone only',
            actual: 'Library/Hand',
          });
        }
      }
    } else {
      // 60-card format checks
      const mainCount = deck.library.length;
      const sbCount = deck.sideboard?.length ?? 0;

      if (mainCount < 60) {
        violations.push({
          checkName: 'format',
          cardNameOrRule: '60-Card Deck Construction',
          summary: `Player ${deck.playerId} maindeck has ${mainCount} cards (minimum 60)`,
          seed,
          seq: 0,
          turn: 1,
          step: initialState.step,
          expected: '>= 60',
          actual: mainCount,
        });
      }
      if (sbCount > 15) {
        violations.push({
          checkName: 'format',
          cardNameOrRule: '60-Card Sideboard Limit',
          summary: `Player ${deck.playerId} sideboard has ${sbCount} cards (maximum 15)`,
          seed,
          seq: 0,
          turn: 1,
          step: initialState.step,
          expected: '0-15',
          actual: sbCount,
        });
      }
      if (initialInLibAndHand.length !== mainCount) {
        violations.push({
          checkName: 'format',
          cardNameOrRule: '60-Card Sideboard Exclusion',
          summary: `Starting library+hand count (${initialInLibAndHand.length}) != maindeck count (${mainCount}); sideboard may have leaked`,
          seed,
          seq: 0,
          turn: 1,
          step: initialState.step,
          expected: mainCount,
          actual: initialInLibAndHand.length,
        });
      }

      // Verify Bo3 between-game sideboarding conservation (maindeck U sideboard conserved & maindeck >= 60)
      if (sbCount > 0 && mainCount >= 60) {
        const session = createSideboardSession(deck, { format: 'STANDARD_2P' });
        const outCard = deck.library[0]!.base.name;
        const inCard = deck.sideboard![0]!.base.name;
        const swapped = applySideboardSwaps(session, {
          moveOut: [{ card: outCard, count: 1 }],
          bringIn: [{ card: inCard, count: 1 }],
        });
        const val = validateSideboardSession(swapped.session);
        if (swapped.errors.length > 0 || !val.valid || val.totalPoolCount !== mainCount + sbCount) {
          violations.push({
            checkName: 'format',
            cardNameOrRule: 'Bo3 Sideboarding Conservation',
            summary: `Sideboarding swap failed conservation check: ${[...swapped.errors, ...val.errors].join('; ')}`,
            seed,
            seq: 0,
            turn: finalState.turnNumber,
            step: finalState.step,
            expected: { valid: true, total: mainCount + sbCount },
            actual: { valid: val.valid, total: val.totalPoolCount },
          });
        }
      }
    }
  }

  for (const zv of assertZoneUniqueness(finalState)) {
    violations.push({
      checkName: 'format',
      cardNameOrRule: 'Rule 400 (Zone Uniqueness)',
      summary: zv.message,
      seed,
      seq: 0,
      turn: finalState.turnNumber,
      step: finalState.step,
      expected: 'Unique object per zone',
      actual: zv.details,
    });
  }

  for (const nv of assertNoNaNValues(finalState)) {
    violations.push({
      checkName: 'format',
      cardNameOrRule: 'Numeric Integrity',
      summary: nv.message,
      seed,
      seq: 0,
      turn: finalState.turnNumber,
      step: finalState.step,
      expected: 'Finite non-negative number',
      actual: nv.details,
    });
  }

  return violations;
}

export function runAuditChecks(
  context: AuditContext,
  selected: AuditCheckSelection,
): readonly AuditViolation[] {
  const shouldRun = (name: AuditCheckName) =>
    selected === 'all' ||
    selected === name ||
    (Array.isArray(selected) && selected.includes(name));
  const all: AuditViolation[] = [];

  if (shouldRun('triggers')) {
    all.push(...auditTriggers(context.ledger, context.contracts, context.seed));
  }
  if (shouldRun('targets')) {
    all.push(...auditTargets(context.ledger, context.contracts, context.seed));
  }
  if (shouldRun('apnap')) {
    all.push(...auditApnap(context.ledger, context.seed));
  }
  if (shouldRun('sba')) {
    all.push(...auditSbaAndPriority(context.ledger, context.seed));
  }
  if (shouldRun('layers')) {
    all.push(...auditLayersAndTimestamps(context.ledger, context.finalState, context.seed));
  }
  if (shouldRun('format')) {
    all.push(
      ...auditFormatAndZones(
        context.initialDecks,
        context.initialState,
        context.finalState,
        context.format,
        context.seed,
      ),
    );
  }

  if (selected === 'all' || shouldRun('clause-contract')) {
    const oracleRes = auditWithRulesOracle(
      context.ledger,
      context.seed,
      context.semanticJudge || context.semanticJudgeOptions
        ? {
            enableSemanticJudge: true,
            semanticPrimary: true,
            ...(context.semanticJudgeOptions !== undefined
              ? { semanticJudgeOptions: context.semanticJudgeOptions }
              : {}),
          }
        : undefined,
    );
    const seen = new Set(all.map((v) => `${v.checkName}::${v.seq}::${v.summary}`));
    for (const ov of oracleRes.violations) {
      if (selected !== 'all' && ov.checkName !== 'clause-contract') continue;
      const key = `${ov.checkName}::${ov.seq}::${ov.summary}`;
      if (!seen.has(key)) {
        seen.add(key);
        all.push(ov);
      }
    }
  }

  return all;
}
