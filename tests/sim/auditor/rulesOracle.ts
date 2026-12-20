/**
 * Commander Tabletop Simulator — Independent Board-State Rules Oracle
 *
 * Unified per-event shadow evaluator (`evaluateStep`) that parses card
 * `oracleText` into typed clauses once per card ID and audits every `seq`
 * across Priority/Turn Structure, Rule 613 Layers/Static Locks, Replacement
 * Effects, Triggered Abilities, Spell/Ability Resolution, and SBAs (CR 704).
 */

import {
  CardType,
  EventType,
  PendingChoiceKind,
  Supertype,
  TurnStep,
  Zone,
  type GameState,
  type PlayerId,
} from '../../../src/engine/types';
import { assertSbaQuiescence } from '../invariants';
import type { AuditViolation } from './checks';
import { computeCompactStateDiff, type LedgerEntry, type RulesAuditLedger } from './ledger';
import { getComprehensiveRule, getOracleCard, getRulings } from './mtgDataLookup';
import {
  createOracleWatcherState,
  onLedgerEvent,
  parseOracleTriggerTemplates,
  type OracleWatcherState,
  type ParsedOracleTrigger,
} from './oracleTriggerCheck';
import {
  isZeroDelta,
  judgeEventTriggers,
  judgeResolution,
  normalizeAbilityOrFaceKey,
  type ResolutionDeltaSummary,
  type SemanticClauseJudge,
  type SemanticJudgeOptions,
  type SemanticJudgeVerdict,
  type VisibleBattlefieldCard,
} from './semanticJudge';

export interface ParsedCardClauses {
  readonly cantGainLife: boolean;
  readonly bloodMoonNonbasicToMountain: boolean;
  readonly replaceDieWithExile: boolean;
  readonly triggers: readonly ParsedOracleTrigger[];
  readonly requiresTarget: boolean;
  readonly hasOptionalPayment: boolean;
  readonly grantsEnergy: boolean;
  readonly dealsVariableDamage: boolean;
  readonly expectsLifeGain: boolean;
  readonly expectsBounceOwnPermanent: boolean;
  readonly requiresOptionalOrPaymentPrompt: boolean;
  readonly expectsEnergyGain: boolean;
  readonly expectsTokenCreation: boolean;
  readonly expectsDraw: boolean;
  readonly expectsDamage: boolean;
  readonly requiresPayEnergyOnResolve: boolean;
  readonly requiresAnyAmountPayEnergy: boolean;
  readonly minPayEnergyAmount: number;
  readonly dealsDamageOnResolve: boolean;
}

export interface RulesOracleViolation extends AuditViolation {
  readonly category: 'priority' | 'layers' | 'replacement' | 'triggers' | 'resolution' | 'sba' | 'contract';
  readonly oracleClause: string;
}

export interface RulesOracleState {
  eventsAudited: number;
  clausesEvaluated: number;
  passedPriorityInStep: Set<PlayerId>;
  passedPriorityForStackItem: Set<PlayerId>;
  pushedTargetedStackItems: Map<string, { readonly sourceName: string; readonly targetIds: readonly string[] }>;
  triggerWatcher: OracleWatcherState;
  violations: RulesOracleViolation[];
}

const clauseCache = new Map<string, ParsedCardClauses>();

export function parseCardClauses(cardDefId: string, oracleText: string): ParsedCardClauses {
  const key = `${cardDefId}::${oracleText}`;
  const cached = clauseCache.get(key);
  if (cached) return cached;

  const lower = oracleText.toLowerCase();
  const hasTarget = /\btarget\b/i.test(lower);
  const hasUpToTarget = /\bup to\b[^.]*\btarget\b/i.test(lower);
  const parsed: ParsedCardClauses = {
    cantGainLife: /players can't gain life|opponents can't gain life/i.test(lower),
    bloodMoonNonbasicToMountain: /nonbasic lands are mountains/i.test(lower),
    replaceDieWithExile: /if a creature would die,\s*exile it instead/i.test(lower),
    triggers: parseOracleTriggerTemplates(cardDefId, oracleText),
    requiresTarget: hasTarget && !hasUpToTarget,
    hasOptionalPayment: /\byou may pay\b|\bpay any amount\b/i.test(lower),
    grantsEnergy: /\byou get\s+(?:\{e\})+/i.test(lower),
    dealsVariableDamage: /\bdeals?\s+(?:that much|x)\s+damage\b/i.test(lower),
    expectsLifeGain: /\byou\s+gain\s+(?:\d+|a|an|one|two|three)\s+life\b/i.test(lower),
    expectsBounceOwnPermanent:
      /\breturn\s+(?:a|another|an)\s+(?:land|creature|artifact|enchantment|permanent)\s+you\s+control\s+to\s+its\s+owner'?s\s+hand\b/i.test(
        lower,
      ),
    requiresOptionalOrPaymentPrompt: /\byou may pay\b|\bpay any amount\b|\bchoose one\b/i.test(lower),
    expectsEnergyGain: /\byou get\s+(?:\{e\})+/i.test(lower),
    expectsTokenCreation: /\bcreate\s+(?:a|an|two|three|\d+)\b[^.]*\btoken/i.test(lower),
    expectsDraw: /\bdraw\s+(?:a|two|three|\d+)\s+cards?\b/i.test(lower),
    expectsDamage: /\bdeals?\s+(?:that much|\d+)\s+damage/i.test(lower),
    requiresPayEnergyOnResolve: /you may pay (?:any amount of )?\{e\}/i.test(lower),
    requiresAnyAmountPayEnergy: /you may pay any amount of \{e\}/i.test(lower),
    minPayEnergyAmount: (() => {
      if (/you may pay any amount of \{e\}/i.test(lower)) return 1;
      const m = lower.match(/you may pay\s+((?:\{e\})+)/i);
      return m ? (m[1]!.match(/\{e\}/gi)?.length ?? 1) : 1;
    })(),
    dealsDamageOnResolve: /deals (?:that much|\d+) damage/i.test(lower),
  };

  clauseCache.set(key, parsed);
  return parsed;
}

export function createRulesOracleState(): RulesOracleState {
  return {
    eventsAudited: 0,
    clausesEvaluated: 0,
    passedPriorityInStep: new Set<PlayerId>(),
    passedPriorityForStackItem: new Set<PlayerId>(),
    pushedTargetedStackItems: new Map(),
    triggerWatcher: createOracleWatcherState(),
    violations: [],
  };
}

function playerHasInstantSpeedInHand(state: GameState, playerId: PlayerId): boolean {
  const p = state.players[playerId];
  if (!p || p.hasLost) return false;
  return p.hand.some((id) => {
    const obj = state.objects[id];
    if (!obj) return false;
    const eff = obj.computed?.effective ?? obj.base;
    return eff.cardTypes.includes(CardType.Instant) || eff.keywords.includes('FLASH' as never);
  });
}

export interface RulesOracleOptions {
  readonly enableSemanticJudge?: boolean;
  readonly semanticJudge?: SemanticClauseJudge;
  readonly semanticJudgeOptions?: SemanticJudgeOptions;
  readonly judgeCache?: Map<string, SemanticJudgeVerdict>;
  /** When true, skips legacy per-clause regex checks in favor of zero-delta + Semantic Oracle Judge. */
  readonly semanticPrimary?: boolean;
}

const SEMANTIC_TRIGGER_EVENT_TYPES: ReadonlySet<EventType> = new Set([
  EventType.EntersBattlefield,
  EventType.LeavesBattlefield,
  EventType.Died,
  EventType.AttackersDeclared,
  EventType.StepChanged,
  EventType.SpellCast,
  EventType.CounterAdded,
  EventType.LifeChanged,
  EventType.DamageDealt,
]);

function extractVisibleBattlefieldCards(state: GameState): readonly VisibleBattlefieldCard[] {
  const cards: VisibleBattlefieldCard[] = [];
  for (const id of state.battlefield) {
    const obj = state.objects[id];
    if (!obj || obj.phasedOut) continue;
    const activeBase = obj.isTransformed && obj.backFace ? obj.backFace : obj.base;
    const eff = obj.computed?.effective ?? activeBase;
    cards.push({
      objectId: obj.id,
      cardDefId: obj.cardDefId,
      cardName: obj.base.name,
      activeFaceName: eff.name,
      faceKey: obj.isTransformed ? 'BACK' : 'FRONT',
      controllerId: obj.computed?.controllerId ?? obj.controllerId,
      oracleText: eff.oracleText,
      subtypes: eff.subtypes,
      isTransformed: obj.isTransformed,
      hasBackFace: obj.backFace !== undefined,
    });
  }
  return cards;
}

export function evaluateStep(
  oracle: RulesOracleState,
  prevState: GameState | undefined,
  entry: LedgerEntry,
  nextState: GameState | undefined,
  entries: readonly LedgerEntry[],
  entryIndex: number,
  seed: number,
  options?: RulesOracleOptions,
): void {
  oracle.eventsAudited += 1;
  const state = nextState ?? prevState;

  // 1. Triggered Abilities (via independent OracleTriggerWatcher)
  onLedgerEvent(oracle.triggerWatcher, prevState, entry, nextState, seed);

  if (!state) return;

  // Track PriorityPassed in current step & for current top-of-stack item (CR 117.3 / 608.1)
  if (entry.kind === 'EVENT' && entry.event?.type === EventType.PriorityPassed && entry.event.playerId) {
    oracle.passedPriorityInStep.add(entry.event.playerId);
    oracle.passedPriorityForStackItem.add(entry.event.playerId);
  }

  // 2a. Targeted Stack Item Priority Gate (CR 117.3 / 608.1):
  // When any spell, activated ability, or triggered/reflexive ability targets something and goes on
  // the stack, every active player must receive and pass priority before it resolves.
  if (entry.kind === 'STACK_PUSH') {
    oracle.passedPriorityForStackItem.clear();
    const stkId =
      entry.targetSelection?.stackItemId ??
      entry.event?.stackItemId ??
      (typeof entry.payload.stackItemId === 'string' ? entry.payload.stackItemId : undefined);
    const rawTargetIds =
      entry.targetSelection?.targetIds ??
      (Array.isArray(entry.event?.details?.targetIds)
        ? (entry.event.details.targetIds as string[])
        : Array.isArray(entry.payload.targetIds)
          ? (entry.payload.targetIds as string[])
          : []);
    if (stkId && rawTargetIds.length > 0) {
      const srcName =
        entry.targetSelection?.sourceName ??
        (typeof entry.event?.details?.sourceName === 'string'
          ? entry.event.details.sourceName
          : typeof entry.payload.sourceName === 'string'
            ? entry.payload.sourceName
            : entry.event?.sourceId && state.objects[entry.event.sourceId]
              ? state.objects[entry.event.sourceId]!.base.name
              : stkId);
      oracle.pushedTargetedStackItems.set(stkId, {
        sourceName: srcName,
        targetIds: [...rawTargetIds],
      });
    }
  } else if (entry.kind === 'STACK_RESOLVE') {
    const stkId =
      entry.targetSelection?.stackItemId ??
      entry.event?.stackItemId ??
      (typeof entry.payload.stackItemId === 'string' ? entry.payload.stackItemId : undefined);
    const pushedInfo = stkId ? oracle.pushedTargetedStackItems.get(stkId) : undefined;
    if (stkId && pushedInfo) {
      const missingPlayers = state.turnOrder.filter((pid) => {
        const p = state.players[pid];
        return p && !p.hasLost && !oracle.passedPriorityForStackItem.has(pid);
      });
      if (missingPlayers.length > 0) {
        oracle.violations.push({
          category: 'priority',
          checkName: 'apnap',
          cardNameOrRule: `CR 117.3 / 608.1 (Priority Before Targeted Resolution :: ${pushedInfo.sourceName})`,
          oracleClause: `Targeted stack item (${pushedInfo.sourceName} -> ${pushedInfo.targetIds.join(', ')})`,
          summary: `Targeted item "${pushedInfo.sourceName}" resolved before priority was passed by: ${missingPlayers.join(', ')}`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: `PriorityPassed by all active players (${state.turnOrder.join(', ')}) before resolution`,
          actual: `missing PriorityPassed from ${missingPlayers.join(', ')}`,
        });
      }
      oracle.pushedTargetedStackItems.delete(stkId);
    }
    oracle.passedPriorityForStackItem.clear();
  }

  // 2. Priority & Turn Structure (CR 500.2 / 117.3):
  // Moving out of MAIN_1 -> combat must not skip a non-active player holding an Instant/Flash spell
  if (
    entry.kind === 'EVENT' &&
    entry.event?.type === EventType.StepChanged &&
    prevState &&
    prevState.step === TurnStep.Main1 &&
    (state.step === TurnStep.BeginningOfCombat || state.step === TurnStep.DeclareAttackers)
  ) {
    for (const pid of state.turnOrder) {
      if (pid === prevState.activePlayerId) continue;
      if (playerHasInstantSpeedInHand(prevState, pid) && !oracle.passedPriorityInStep.has(pid)) {
        oracle.violations.push({
          category: 'priority',
          checkName: 'apnap',
          cardNameOrRule: 'CR 500.2 / 117.3 (Priority Before Combat)',
          oracleClause: 'Step transition MAIN_1 -> Combat',
          summary: `Step advanced from MAIN_1 to ${state.step} without passing priority to ${pid} (holds Instant/Flash)`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: `PriorityPassed for ${pid} before ${state.step}`,
          actual: 'skipped priority',
        });
      }
    }
    oracle.passedPriorityInStep.clear();
  } else if (entry.kind === 'EVENT' && entry.event?.type === EventType.StepChanged) {
    oracle.passedPriorityInStep.clear();
  }

  // Scan active battlefield permanents for Static, Replacement, and Layer 613 locks
  let cantGainLifeActive = false;
  let bloodMoonActive = false;
  let replaceDieWithExileActive = false;

  for (const id of state.battlefield) {
    const obj = state.objects[id];
    if (!obj || obj.phasedOut) continue;
    const eff = obj.computed?.effective ?? obj.base;
    const clauses = parseCardClauses(obj.cardDefId, eff.oracleText);
    oracle.clausesEvaluated += 1;
    if (clauses.cantGainLife) cantGainLifeActive = true;
    if (clauses.bloodMoonNonbasicToMountain) bloodMoonActive = true;
    if (clauses.replaceDieWithExile) replaceDieWithExileActive = true;
  }

  // 3. Static / Rule-613 Checks
  if (cantGainLifeActive && entry.kind === 'EVENT' && entry.event?.type === EventType.LifeChanged && (entry.event.amount ?? 0) > 0) {
    oracle.violations.push({
      category: 'layers',
      checkName: 'layers',
      cardNameOrRule: 'Static Lock (Can\'t Gain Life)',
      oracleClause: "Players can't gain life",
      summary: `Life gained (+${entry.event.amount}) while "can't gain life" lock is active`,
      seed,
      seq: entry.seq,
      turn: entry.turn,
      step: entry.step,
      expected: 0,
      actual: entry.event.amount,
    });
  }

  if (bloodMoonActive) {
    for (const id of state.battlefield) {
      const obj = state.objects[id];
      if (!obj || obj.phasedOut) continue;
      const eff = obj.computed?.effective ?? obj.base;
      if (
        eff.cardTypes.includes(CardType.Land) &&
        !eff.supertypes.includes(Supertype.Basic) &&
        !eff.subtypes.includes('Mountain')
      ) {
        oracle.violations.push({
          category: 'layers',
          checkName: 'layers',
          cardNameOrRule: `Rule 613 / 305.7 (${eff.name})`,
          oracleClause: 'Nonbasic lands are Mountains',
          summary: `Layer 4 drift: nonbasic land "${eff.name}" lacks Mountain subtype under Blood Moon`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: 'Mountain',
          actual: eff.subtypes,
        });
      }
    }
  }

  // 4. Replacement Effect Bypass Check
  if (
    replaceDieWithExileActive &&
    entry.kind === 'EVENT' &&
    entry.event?.type === EventType.ZoneChanged &&
    entry.event.fromZone === Zone.Battlefield &&
    entry.event.toZone === Zone.Graveyard
  ) {
    const deadObj = entry.event.objectId ? state.objects[entry.event.objectId] : undefined;
    const isCreature = deadObj ? (deadObj.computed?.effective ?? deadObj.base).cardTypes.includes(CardType.Creature) : true;
    if (isCreature) {
      oracle.violations.push({
        category: 'replacement',
        checkName: 'sba',
        cardNameOrRule: 'Rule 614 (Bypassed Replacement Effect)',
        oracleClause: 'If a creature would die, exile it instead',
        summary: 'Creature moved to Graveyard instead of Exile while die-replacement effect was active',
        seed,
        seq: entry.seq,
        turn: entry.turn,
        step: entry.step,
        expected: Zone.Exile,
        actual: Zone.Graveyard,
      });
    }
  }

  // 5. Generalized Cast Target & Resolution Contract Check (ALL cards)
  if (entry.kind === 'STACK_PUSH') {
    const sel = entry.targetSelection;
    const srcId = String(sel?.sourceId ?? entry.event?.sourceId ?? entry.payload.sourceId ?? '');
    const srcObj = srcId ? state.objects[srcId] : undefined;
    const eff = srcObj ? (srcObj.computed?.effective ?? srcObj.base) : undefined;
    const targetIds =
      sel?.targetIds ??
      (Array.isArray(entry.event?.details?.targetIds)
        ? (entry.event.details.targetIds as string[])
        : Array.isArray(entry.payload.targetIds)
          ? (entry.payload.targetIds as string[])
          : undefined);
    if (
      targetIds !== undefined &&
      eff &&
      (eff.cardTypes.includes(CardType.Instant) || eff.cardTypes.includes(CardType.Sorcery))
    ) {
      const clauses = parseCardClauses(srcObj!.cardDefId, eff.oracleText);
      if (clauses.requiresTarget && targetIds.length === 0) {
        const lowerText = eff.oracleText.toLowerCase();
        const needsCreatureOrPw = /target\s+creature(?:\s+or\s+planeswalker)?\b/.test(lowerText);
        const hasCreatureOrPw = state.battlefield.some((id) => {
          const o = state.objects[id];
          const oe = o ? (o.computed?.effective ?? o.base) : undefined;
          return oe && (oe.cardTypes.includes(CardType.Creature) || oe.cardTypes.includes(CardType.Planeswalker));
        });
        const hadLegalTargets = !needsCreatureOrPw || hasCreatureOrPw;
        if (hadLegalTargets) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${eff.name} (missing-prompt :: Missing Cast Target)`,
            oracleClause: eff.oracleText.slice(0, 120),
            summary: `${eff.name} was cast/pushed without any target despite legal targets existing (hadLegalTargets=true, promptedForTarget=false)`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: '>= 1 target',
            actual: 0,
          });
        }
      }
    }
  }

  if (entry.kind === 'STACK_RESOLVE' && entry.event?.type !== EventType.StackItemFizzled) {
    const srcId = String(entry.payload.sourceId ?? entry.event?.sourceId ?? '');
    const srcObj = srcId ? state.objects[srcId] : undefined;
    const eff = srcObj ? (srcObj.computed?.effective ?? srcObj.base) : undefined;
    const isInstantOrSorcery = eff
      ? eff.cardTypes.includes(CardType.Instant) || eff.cardTypes.includes(CardType.Sorcery)
      : true;
    const isTriggeredOrActivated =
      String(entry.payload.kind ?? '').includes('TRIGGER') ||
      String(entry.payload.kind ?? '').includes('ACTIVATED') ||
      Boolean(entry.event?.details?.triggerId) ||
      entry.payload.stackItemKind === 'TRIGGERED_ABILITY' ||
      entry.payload.stackItemKind === 'ACTIVATED_ABILITY';
    const explicitOracle =
      typeof entry.payload.oracleText === 'string' ? entry.payload.oracleText : undefined;
    const matchedAbText =
      typeof entry.payload.abilityId === 'string' && eff
        ? eff.abilities.find((a) => a.id === entry.payload.abilityId)?.text
        : undefined;
    const oracleText = explicitOracle ?? matchedAbText ?? (isInstantOrSorcery ? (eff?.oracleText ?? '') : '');
    const sourceName = String(entry.payload.sourceName ?? entry.payload.name ?? eff?.name ?? 'Spell');

    // 5a. Flag PARTIAL DSL coverage or unparsed clauses on execution
    const payloadCoverage = entry.payload.compileCoverage;
    const payloadUnparsed = Array.isArray(entry.payload.unparsedClauses)
      ? (entry.payload.unparsedClauses as string[])
      : [];
    const baseAny = srcObj?.base as unknown as
      | { compileCoverage?: string; unparsedClauses?: string[] }
      | undefined;
    const baseCoverage = baseAny?.compileCoverage;
    const baseUnparsed = Array.isArray(baseAny?.unparsedClauses) ? baseAny.unparsedClauses : [];
    const unparsedList = payloadUnparsed.length > 0 ? payloadUnparsed : baseUnparsed;
    const isPartialCoverage =
      payloadCoverage === 'PARTIAL' || baseCoverage === 'PARTIAL' || unparsedList.length > 0;
    if (isPartialCoverage) {
      oracle.violations.push({
        category: 'contract',
        checkName: 'clause-contract',
        cardNameOrRule: `${sourceName} (unhandled-clause)`,
        oracleClause: (unparsedList[0] ?? oracleText).slice(0, 120),
        summary: `${sourceName} resolved with PARTIAL DSL coverage (${unparsedList.length} unparsed clause(s))`,
        seed,
        seq: entry.seq,
        turn: entry.turn,
        step: entry.step,
        expected: 'compileCoverage=FULL',
        actual: `compileCoverage=${String(payloadCoverage ?? baseCoverage ?? 'PARTIAL')}, unparsed=${unparsedList.join(' | ').slice(0, 100)}`,
      });
    }

    if (oracleText) {
      const clauses = parseCardClauses(sourceName, oracleText);
      const controllerId = String(entry.payload.controllerId ?? entry.event?.playerId ?? state.activePlayerId);
      const prevSnapshot = entryIndex > 0 ? entries[entryIndex - 1]?.stateSnapshot : undefined;
      const controllerEnergy = state.players[controllerId]?.energyCounters ?? 0;
      const snapLifeDelta =
        prevSnapshot?.players[controllerId] && state.players[controllerId]
          ? state.players[controllerId]!.life - prevSnapshot.players[controllerId]!.life
          : 0;
      const snapEnergyDelta =
        prevSnapshot?.players[controllerId] && state.players[controllerId]
          ? state.players[controllerId]!.energyCounters - prevSnapshot.players[controllerId]!.energyCounters
          : 0;
      let lifeDelta = 0;
      let energyDelta = 0;
      let zoneChanges = 0;
      let countersDelta = 0;
      let tokensCreated = 0;
      let cardsDrawn = 0;
      let continuousEffectsAdded = 0;
      let triggersQueuedCount = 0;
      let librarySearchesCount = 0;
      let tapChangesCount = 0;
      let attachmentsChangedCount = 0;
      let sawShuffle = false;
      let manaPaidCount = 0;
      let sawEnergyGain = snapEnergyDelta > 0;
      let promptedForPayment = state.pendingChoice?.kind === PendingChoiceKind.OptionalPayment;
      let promptedForBounce = state.pendingChoice?.kind === PendingChoiceKind.ChoosePermanentToBounce;
      let sawEnergyPayOrChoice = state.pendingChoice !== null;
      let damageDealt = 0;
      let sawDamage = false;
      let sawToken = false;
      let sawDraw = false;
      let fizzled = false;

      const recordResolutionWindowEntry = (rel: LedgerEntry) => {
        if (rel.event?.type === EventType.StackItemFizzled) {
          fizzled = true;
          return;
        }
        if (rel.event?.type === EventType.LifeChanged) {
          lifeDelta += rel.event.amount ?? 0;
        }
        if (rel.event?.type === EventType.ZoneChanged) {
          if (rel.event.fromZone === Zone.Battlefield && rel.event.toZone === Zone.Hand) {
            promptedForBounce = true;
          }
          if (rel.event.fromZone !== Zone.Stack) {
            zoneChanges += 1;
          }
        }
        if (rel.event?.type === EventType.CounterAdded) {
          countersDelta += rel.event.amount ?? 1;
          if (rel.event.details?.counterType === 'ENERGY') {
            sawEnergyGain = true;
            energyDelta += rel.event.amount ?? 0;
          }
        }
        if (rel.event?.type === EventType.CounterRemoved) {
          countersDelta -= rel.event.amount ?? 1;
          if (rel.event.details?.counterType === 'ENERGY') {
            sawEnergyPayOrChoice = true;
            promptedForPayment = true;
            energyDelta -= rel.event.amount ?? 0;
          }
        }
        if (rel.event?.type === EventType.ContinuousEffectAdded) {
          continuousEffectsAdded += 1;
        }
        if (rel.event?.type === EventType.DamageDealt) {
          sawDamage = true;
          damageDealt += rel.event.amount ?? 0;
        }
        if (rel.event?.type === EventType.TokenCreated) {
          sawToken = true;
          tokensCreated += 1;
        }
        if (rel.event?.type === EventType.CardDrawn) {
          sawDraw = true;
          cardsDrawn += rel.event.amount ?? 1;
        }
        if (rel.event?.type === EventType.TriggerQueued) {
          triggersQueuedCount += 1;
        }
        if (rel.event?.type === EventType.SearchExecuted) {
          librarySearchesCount += 1;
        }
        if (
          rel.event?.type === EventType.PermanentTapped ||
          rel.event?.type === EventType.PermanentUntapped
        ) {
          tapChangesCount += 1;
        }
        if (rel.event?.type === EventType.Attached) {
          attachmentsChangedCount += 1;
        }
        if (rel.event?.type === EventType.Shuffled) {
          sawShuffle = true;
        }
        if (rel.event?.type === EventType.ManaSpent) {
          manaPaidCount += 1;
        }
      };

      // Real engine emits resolution effects before StackItemResolved
      for (let j = entryIndex - 1; j >= Math.max(0, entryIndex - 12); j -= 1) {
        const prev = entries[j]!;
        if (prev.kind === 'ACTION' || prev.kind === 'STACK_RESOLVE' || prev.kind === 'STACK_PUSH') break;
        recordResolutionWindowEntry(prev);
      }
      // Synthetic ledgers or post-resolution hooks may emit right after StackItemResolved
      for (let j = entryIndex + 1; j < Math.min(entries.length, entryIndex + 12); j += 1) {
        const next = entries[j]!;
        if (next.kind === 'ACTION' || next.kind === 'STACK_RESOLVE') break;
        recordResolutionWindowEntry(next);
        if (fizzled) break;
      }

      if (
        !fizzled &&
        ((isTriggeredOrActivated && (explicitOracle !== undefined || matchedAbText !== undefined)) ||
          (!isTriggeredOrActivated && isInstantOrSorcery))
      ) {
        const effectiveLifeDelta = Math.max(lifeDelta, snapLifeDelta);
        const effectiveEnergyDelta = energyDelta !== 0 ? energyDelta : snapEnergyDelta;
        if (!options?.semanticPrimary) {
          if (clauses.expectsLifeGain && effectiveLifeDelta <= 0) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Life Gain)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without expected life gain (gain N life dropped)`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'lifeDelta > 0',
            actual: `lifeDelta=${effectiveLifeDelta}, energyDelta=${effectiveEnergyDelta}`,
          });
        }
        if (clauses.expectsBounceOwnPermanent && !promptedForBounce) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Bounce Choice/Return)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without returning a controlled permanent or prompting ChoosePermanentToBounce`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'ZoneChanged(Battlefield->Hand) or PendingChoice(CHOOSE_PERMANENT_TO_BOUNCE)',
            actual: `zoneChanges=${zoneChanges}, pendingChoice=${state.pendingChoice?.kind ?? 'none'}`,
          });
        }
        if (clauses.expectsEnergyGain && !sawEnergyGain) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Energy Gain)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without adding expected {E} counters`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'CounterAdded(ENERGY)',
            actual: `energyDelta=${effectiveEnergyDelta}`,
          });
        }
        const hasEnoughEnergy =
          controllerEnergy >= clauses.minPayEnergyAmount || (sawEnergyGain && clauses.requiresAnyAmountPayEnergy);
        if (
          clauses.requiresPayEnergyOnResolve &&
          hasEnoughEnergy &&
          !promptedForPayment &&
          (clauses.requiresAnyAmountPayEnergy || !isTriggeredOrActivated)
        ) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (missing-prompt :: Missing Payment Prompt)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved with ${controllerEnergy} {E} available without prompting for optional energy payment (hadPaymentResources=true, promptedForPayment=false)`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'PendingChoice(OPTIONAL_PAYMENT) or CounterRemoved(ENERGY)',
            actual: `pendingChoice=${state.pendingChoice?.kind ?? 'none'}, energyDelta=${effectiveEnergyDelta}, damageDealt=${damageDealt}`,
          });
        } else if (
          clauses.requiresOptionalOrPaymentPrompt &&
          !isTriggeredOrActivated &&
          !sawEnergyPayOrChoice &&
          !sawDamage
        ) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (missing-prompt :: Resolution Contract)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without energy/payment choice, damage dealt, or pending choice`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'payment/choice prompt or effect',
            actual: 'none',
          });
        }
        if (clauses.expectsTokenCreation && !sawToken) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Token Creation)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without creating expected token`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'TokenCreated',
            actual: 'none',
          });
        }
        if (clauses.expectsDraw && !sawDraw) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Card Draw)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without drawing expected card(s)`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'CardDrawn',
            actual: 'none',
          });
        }
        if (clauses.expectsDamage && !clauses.requiresPayEnergyOnResolve && !sawDamage) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Damage)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without dealing expected damage`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'DamageDealt',
            actual: 'none',
          });
        }
        }

        // Generic zero-delta no-op check + deduplicated Semantic Oracle Judge (`judgeResolution`)
        const delayedCreatedCount = entry.stateDiff?.delayedTriggersCreated?.length ?? 0;
        const deltaSummary: ResolutionDeltaSummary = {
          lifeDelta: effectiveLifeDelta,
          energyDelta: effectiveEnergyDelta,
          zoneChanges,
          countersDelta,
          damageDealt,
          tokensCreated,
          cardsDrawn,
          continuousEffectsAdded,
          triggersQueued: Math.max(triggersQueuedCount, entry.stateDiff?.triggersQueued?.length ?? 0),
          delayedTriggersCreated: delayedCreatedCount,
          librarySearches: Math.max(librarySearchesCount, entry.stateDiff?.librarySearches?.length ?? 0),
          tapChanges: Math.max(tapChangesCount, entry.stateDiff?.tappedChanges?.length ?? 0),
          attachmentsChanged: Math.max(
            attachmentsChangedCount,
            entry.stateDiff?.attachmentsChanged?.length ?? 0,
          ),
          libraryShuffled:
            sawShuffle ||
            entry.stateDiff?.libraryShuffled === true ||
            entry.stateDiff?.eventTypes.includes('SHUFFLED') === true,
          manaPaid: Math.max(manaPaidCount, entry.stateDiff?.manaPaidCount ?? 0),
          pendingChoiceKind: state.pendingChoice?.kind ?? 'none',
        };
        const chosenZeroUpToTargets =
          /\bup to (?:one|two|three|\d+)\b/i.test(oracleText) &&
          entry.targetSelection !== undefined &&
          entry.targetSelection.targetIds.length === 0;
        // CR 701.21a: tapping an already-tapped (or untapping an already-untapped) target is legal and produces no state change
        const tapVerbMatch = oracleText.match(/(?:^|[:.\s])(tap|untap)\s+target\b/i);
        const firstTargetId = entry.targetSelection?.targetIds[0];
        const firstTargetObj = firstTargetId ? state.objects[firstTargetId] : undefined;
        const targetAlreadyInDesiredTapState =
          tapVerbMatch !== null &&
          firstTargetObj !== undefined &&
          firstTargetObj.zone === Zone.Battlefield &&
          firstTargetObj.tapped === (tapVerbMatch[1]!.toLowerCase() === 'tap');
        const isDelayedReturnMissingExile =
          String(entry.payload.abilityId ?? '').startsWith('delayed_') &&
          /\breturn\s+that\s+card\s+to\s+the\s+battlefield\b/i.test(oracleText) &&
          state.exile.length === 0;
        const isOptionalOrLookOnly =
          /\byou may\b/i.test(oracleText) ||
          /\blook at the top\b/i.test(oracleText) ||
          chosenZeroUpToTargets ||
          targetAlreadyInDesiredTapState ||
          isDelayedReturnMissingExile ||
          entry.payload.optional === true;
        if (isZeroDelta(deltaSummary) && !isOptionalOrLookOnly) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (zero-delta-noop)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved with non-empty oracleText but produced zero state delta and no pendingChoice`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'non-zero state delta or pendingChoice',
            actual: 'zero-delta',
            details: {
              oracleText,
              provenance: entry.provenance,
              ...(entry.stateDiff !== undefined ? { stateDiff: entry.stateDiff } : {}),
            },
          });
        }
        const semanticActive =
          options?.enableSemanticJudge === true ||
          options?.semanticJudge !== undefined ||
          options?.semanticJudgeOptions !== undefined ||
          process.env.AUDIT_SEMANTIC_JUDGE === 'ollama';
        if (semanticActive) {
          const cardDefId = String(entry.payload.cardDefId ?? srcObj?.cardDefId ?? sourceName);
          const faceKey = String(entry.payload.faceKey ?? (srcObj?.isTransformed ? 'BACK' : 'FRONT'));
          const abilityId =
            typeof entry.payload.abilityId === 'string'
              ? entry.payload.abilityId
              : entry.targetSelection?.abilityId;
          const kindStr = String(
            entry.payload.kind ?? entry.payload.stackItemKind ?? (isTriggeredOrActivated ? 'ABILITY' : 'SPELL'),
          );
          const abilityOrFaceKey = normalizeAbilityOrFaceKey(`${faceKey}:${abilityId ?? kindStr}`);
          const mergedOpts: SemanticJudgeOptions = {
            ...(options?.semanticJudgeOptions ?? {}),
            ...(options?.semanticJudge !== undefined ? { customJudge: options.semanticJudge } : {}),
            ...(options?.judgeCache !== undefined
              ? { cache: options.judgeCache, persistToDisk: false }
              : {}),
          };
          const minConfidence = mergedOpts.minConfidence ?? 0.6;
          const ctrlEnergyBefore = prevSnapshot?.players[controllerId]?.energyCounters ?? controllerEnergy;
          const ctrlLifeGained = state.players[controllerId]?.lifeGainedThisTurn ?? 0;
          const sourceOnBattlefield = srcObj !== undefined && srcObj.zone === Zone.Battlefield;
          const judged = judgeResolution(
            {
              cardDefId,
              cardName: sourceName,
              abilityOrFaceKey,
              ...(abilityId !== undefined ? { abilityId } : {}),
              kind: kindStr,
              oracleText,
              eventType: 'STACK_RESOLVE',
              ...(entry.targetSelection !== undefined ? { targetSelection: entry.targetSelection } : {}),
              ...(entry.stateDiff !== undefined ? { diff: entry.stateDiff } : {}),
              provenance: entry.provenance,
              controllerId,
              controllerEnergyBefore: ctrlEnergyBefore,
              controllerEnergyAfter: controllerEnergy,
              controllerLifeGainedThisTurn: ctrlLifeGained,
              optional: Boolean(entry.payload.optional === true || /\byou may\b/i.test(oracleText)),
              wasKicked: entry.payload.wasKicked === true,
              targetAlreadyInDesiredTapState,
              sourceOnBattlefield,
              exiledCardMissing: isDelayedReturnMissingExile,
              delta: deltaSummary,
              turn: entry.turn,
              step: entry.step,
              seq: entry.seq,
              seed,
            },
            mergedOpts,
          );
          if (judged.verdict.status !== 'OK' && judged.verdict.confidence >= minConfidence) {
            oracle.violations.push({
              category: 'contract',
              checkName: 'clause-contract',
              cardNameOrRule: `${sourceName} (semantic-judge :: ${judged.verdict.status})`,
              oracleClause: oracleText.slice(0, 160),
              summary:
                judged.verdict.missingEffect ||
                judged.verdict.reason ||
                `Semantic judge flagged ${judged.verdict.status} (${judged.deltaFingerprint})`,
              seed,
              seq: entry.seq,
              turn: entry.turn,
              step: entry.step,
              expected: judged.verdict.missingEffect || 'full clause execution',
              actual: `${judged.verdict.status} (confidence=${judged.verdict.confidence.toFixed(2)}, ${judged.deltaFingerprint})`,
              details: {
                status: judged.verdict.status,
                missingEffect: judged.verdict.missingEffect,
                confidence: judged.verdict.confidence,
                cacheKey: judged.cacheKey,
                abilityKey: abilityOrFaceKey,
                eventType: 'STACK_RESOLVE',
                oracleText,
                provenance: entry.provenance,
                ...(entry.stateDiff !== undefined ? { stateDiff: entry.stateDiff } : {}),
              },
            });
          }
        }
      }
    }
  }

  // 5b. Semantic Event-Trigger Hook (`judgeEventTriggers`) for visible battlefield permanents
  const semanticTriggerActive =
    options?.enableSemanticJudge === true ||
    options?.semanticJudgeOptions !== undefined ||
    process.env.AUDIT_SEMANTIC_JUDGE === 'ollama';
  if (
    semanticTriggerActive &&
    entry.kind === 'EVENT' &&
    entry.event !== undefined &&
    SEMANTIC_TRIGGER_EVENT_TYPES.has(entry.event.type)
  ) {
    const evt = entry.event;
    const diff = entry.stateDiff ?? computeCompactStateDiff(prevState, [evt], state);
    const battlefieldCards = extractVisibleBattlefieldCards(state);
    if (battlefieldCards.length > 0) {
      const evtObjId = evt.objectId ?? evt.sourceId;
      const evtObj = evtObjId ? (state.objects[evtObjId] ?? prevState?.objects[evtObjId]) : undefined;
      const evtObjEff = evtObj
        ? (evtObj.computed?.effective ?? (evtObj.isTransformed && evtObj.backFace ? evtObj.backFace : evtObj.base))
        : undefined;
      const evtObjName = evtObjEff?.name;
      const lifeGainedByPlayer: Record<string, number> = {};
      for (const pid of state.turnOrder) {
        lifeGainedByPlayer[pid] = state.players[pid]?.lifeGainedThisTurn ?? 0;
      }
      const attackers =
        evt.type === EventType.AttackersDeclared
          ? (Array.isArray(evt.details?.attackerIds)
              ? (evt.details.attackerIds as readonly string[])
              : (state.combat?.attackers.map((a) => a.attackerId) ?? [])
            ).map((attId) => {
              const attObj = state.objects[attId];
              const attEff = attObj
                ? (attObj.computed?.effective ??
                  (attObj.isTransformed && attObj.backFace ? attObj.backFace : attObj.base))
                : undefined;
              return {
                objectId: attId,
                name: attEff?.name ?? attId,
                controllerId: attObj?.computed?.controllerId ?? attObj?.controllerId ?? state.activePlayerId,
                subtypes: attEff?.subtypes ?? [],
              };
            })
          : undefined;
      const mergedOpts: SemanticJudgeOptions = {
        ...(options?.semanticJudgeOptions ?? {}),
        ...(options?.semanticJudge !== undefined ? { customJudge: options.semanticJudge } : {}),
        ...(options?.judgeCache !== undefined
          ? { cache: options.judgeCache, persistToDisk: false }
          : {}),
      };
      const findings = judgeEventTriggers(
        {
          eventType: evt.type,
          eventSummary: entry.summary,
          activePlayerId: state.activePlayerId,
          ...(evtObjId !== undefined ? { eventObjectId: evtObjId } : {}),
          ...(evtObjName !== undefined ? { eventObjectName: evtObjName } : {}),
          ...(evtObj !== undefined
            ? { eventObjectControllerId: evtObj.computed?.controllerId ?? evtObj.controllerId }
            : {}),
          ...(evtObjEff !== undefined
            ? {
                eventObjectTypes: evtObjEff.cardTypes,
                eventObjectSubtypes: evtObjEff.subtypes,
              }
            : {}),
          ...(evt.playerId !== undefined ? { eventPlayerId: evt.playerId } : {}),
          ...(attackers !== undefined
            ? { attackerCount: attackers.length, attackers }
            : {}),
          lifeGainedThisTurnByPlayer: lifeGainedByPlayer,
          turn: entry.turn,
          step: entry.step,
          seq: entry.seq,
          seed,
          diff,
          provenance: entry.provenance,
        },
        battlefieldCards,
        mergedOpts,
      );
      for (const finding of findings) {
        oracle.violations.push({
          category: 'contract',
          checkName: 'clause-contract',
          cardNameOrRule: `${finding.card.activeFaceName} (semantic-judge :: ${finding.result.verdict.status})`,
          oracleClause: finding.card.oracleText.slice(0, 160),
          summary:
            finding.result.verdict.missingEffect ||
            `Semantic judge flagged ${finding.result.verdict.status} on ${evt.type}`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: finding.result.verdict.missingEffect || 'trigger/transform pushed to stack',
          actual: `${finding.result.verdict.status} (confidence=${finding.result.verdict.confidence.toFixed(2)}, ${finding.result.deltaFingerprint})`,
          details: {
            status: finding.result.verdict.status,
            missingEffect: finding.result.verdict.missingEffect,
            confidence: finding.result.verdict.confidence,
            cacheKey: finding.result.cacheKey,
            abilityKey: `${finding.card.faceKey}:${evt.type}`,
            eventType: evt.type,
            oracleText: finding.card.oracleText,
            stateDiff: diff,
            provenance: entry.provenance,
          },
        });
      }
    }
  }

  // 6. State-Based Actions (CR 704) on PriorityGranted
  if (entry.kind === 'EVENT' && entry.event?.type === EventType.PriorityGranted) {
    const sbaIssues = assertSbaQuiescence(state);
    for (const issue of sbaIssues) {
      oracle.violations.push({
        category: 'sba',
        checkName: 'sba',
        cardNameOrRule: 'CR 704 (State-Based Actions)',
        oracleClause: 'SBA quiescence before priority',
        summary: issue.message,
        seed,
        seq: entry.seq,
        turn: entry.turn,
        step: entry.step,
        expected: '0 pending SBAs',
        actual: issue.details,
      });
    }
  }
}

export function auditWithRulesOracle(
  ledger: RulesAuditLedger,
  seed: number,
  options?: RulesOracleOptions,
): {
  readonly violations: readonly RulesOracleViolation[];
  readonly eventsAudited: number;
  readonly clausesEvaluated: number;
} {
  const oracle = createRulesOracleState();
  const entries = ledger.getEntries();
  let prevState: GameState | undefined;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const nextState = entry.stateSnapshot ?? prevState;
    evaluateStep(oracle, prevState, entry, nextState, entries, i, seed, options);
    if (entry.stateSnapshot) {
      prevState = entry.stateSnapshot;
    }
  }

  const rawCombined: RulesOracleViolation[] = [
    ...oracle.violations,
    ...oracle.triggerWatcher.violations.map((v) => ({
      ...v,
      category: 'triggers' as const,
      oracleClause: v.summary,
    })),
  ];

  // Enrich with 5W1H step provenance, local cached Comprehensive Rule snippet & official card rulings
  const entryBySeq = new Map<number, LedgerEntry>();
  for (const e of entries) {
    entryBySeq.set(e.seq, e);
  }
  const combined = rawCombined.map((v) => {
    const crMatch = /\b(\d{3}(?:\.\d+[a-z]?)?)\b/.exec(v.cardNameOrRule);
    const crSnippet = crMatch ? getComprehensiveRule(crMatch[1]!) : undefined;
    const cardName = v.cardNameOrRule.split(' (')[0]?.trim() ?? '';
    const cachedCard = cardName ? getOracleCard(cardName) : undefined;
    const rulings = cachedCard ? getRulings(cachedCard.oracle_id).slice(0, 2).map((r) => r.comment) : [];
    const matchedProvenance =
      v.details?.provenance !== undefined ? undefined : entryBySeq.get(v.seq)?.provenance;
    if (!crSnippet && rulings.length === 0 && !matchedProvenance) return v;
    return {
      ...v,
      details: {
        ...(v.details ?? {}),
        ...(matchedProvenance ? { provenance: matchedProvenance } : {}),
        ...(crSnippet ? { crSnippet: crSnippet.slice(0, 220) } : {}),
        ...(rulings.length > 0 ? { officialRulings: rulings } : {}),
      },
    };
  });

  return {
    violations: combined,
    eventsAudited: oracle.eventsAudited,
    clausesEvaluated: oracle.clausesEvaluated,
  };
}
