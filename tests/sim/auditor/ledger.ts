/**
 * Commander Tabletop Simulator — Event-Sourced Rules Audit Ledger
 *
 * Records a monotonic, step-by-step, timing-by-timing, trigger-by-trigger,
 * and timestamp-by-timestamp audit trail of every game action and engine event.
 */

import {
  EventType,
  StackItemKind,
  type AbilityId,
  type Action,
  type EffectId,
  type GameEvent,
  type GameState,
  type Layer,
  type ObjectId,
  type PlayerId,
  type StackItemId,
  type Timestamp,
  type TurnPhase,
  type TurnStep,
  type Zone,
} from '../../../src/engine/types';

export type LedgerEntryKind =
  | 'ACTION'
  | 'EVENT'
  | 'TRIGGER_CHECK'
  | 'TRIGGER_QUEUE'
  | 'STACK_PUSH'
  | 'STACK_RESOLVE'
  | 'SBA_CHECK'
  | 'SBA_APPLY'
  | 'LAYER_EVAL';

export interface ZoneChangeRecord {
  readonly objectId: ObjectId;
  readonly previousObjectId?: ObjectId;
  readonly fromZone?: Zone;
  readonly toZone?: Zone;
  readonly ownerId?: PlayerId;
}

export interface CombatDeclarationRecord {
  readonly attackingPlayerId: PlayerId;
  readonly attackerIds: readonly ObjectId[];
  readonly defenderId?: string;
  readonly defendersByAttacker: Readonly<Record<ObjectId, string>>;
}

export interface TargetSelectionRecord {
  readonly sourceId: ObjectId;
  readonly sourceName?: string;
  readonly abilityId?: AbilityId;
  readonly stackItemId?: StackItemId;
  readonly controllerId: PlayerId;
  readonly targetIds: readonly string[];
  readonly targetKinds: readonly string[];
}

export interface ContinuousEffectTimestampRecord {
  readonly effectId: EffectId;
  readonly sourceId: ObjectId;
  readonly layer: Layer;
  readonly timestamp: Timestamp;
}

export interface CompactStateDiff {
  readonly players: Readonly<
    Record<
      PlayerId,
      {
        readonly lifeDelta: number;
        readonly energyDelta: number;
        readonly poisonDelta: number;
        readonly handSizeDelta: number;
        readonly graveyardSizeDelta: number;
        readonly librarySizeDelta: number;
      }
    >
  >;
  readonly zoneTransitions: readonly {
    readonly cardName: string;
    readonly cardDefId?: string;
    readonly fromZone: string;
    readonly toZone: string;
    readonly ownerId?: string;
    readonly controllerId?: string;
  }[];
  readonly battlefieldAdded: readonly string[];
  readonly battlefieldRemoved: readonly string[];
  readonly transformedObjects: readonly {
    readonly name: string;
    readonly activeFaceName: string;
    readonly isTransformed: boolean;
  }[];
  readonly counterDeltas: readonly {
    readonly target: string;
    readonly counterType: string;
    readonly delta: number;
  }[];
  readonly damageDealt: readonly { readonly target: string; readonly amount: number }[];
  readonly tokensCreated: readonly string[];
  readonly triggersQueued: readonly {
    readonly sourceName: string;
    readonly abilityId?: string;
    readonly reflexive?: boolean;
    readonly delayed?: boolean;
  }[];
  readonly triggersPushed: readonly { readonly sourceName: string; readonly abilityId?: string }[];
  readonly delayedTriggersCreated: readonly string[];
  readonly librarySearches: readonly {
    readonly lookedAtCount?: number;
    readonly foundCardName?: string;
    readonly putOntoBattlefield?: boolean;
    readonly movedToBottomCount?: number;
  }[];
  readonly continuousEffectsAdded: number;
  readonly continuousEffectSummaries?: readonly string[];
  readonly tappedChanges?: readonly { readonly cardName: string; readonly tapped: boolean }[];
  readonly attachmentsChanged?: readonly {
    readonly attachmentName: string;
    readonly targetName: string;
  }[];
  readonly libraryShuffled?: boolean;
  readonly manaPaidCount?: number;
  readonly pendingChoiceBefore: string;
  readonly pendingChoiceAfter: string;
  readonly eventTypes: readonly string[];
}

export function computeCompactStateDiff(
  stateBefore: GameState | undefined,
  events: readonly GameEvent[],
  stateAfter: GameState,
): CompactStateDiff {
  const players: Record<
    PlayerId,
    {
      readonly lifeDelta: number;
      readonly energyDelta: number;
      readonly poisonDelta: number;
      readonly handSizeDelta: number;
      readonly graveyardSizeDelta: number;
      readonly librarySizeDelta: number;
    }
  > = {};

  for (const pid of stateAfter.turnOrder) {
    const afterP = stateAfter.players[pid];
    if (!afterP) continue;
    const beforeP = stateBefore?.players[pid];
    players[pid] = {
      lifeDelta: beforeP ? afterP.life - beforeP.life : 0,
      energyDelta: beforeP ? afterP.energyCounters - beforeP.energyCounters : 0,
      poisonDelta: beforeP ? afterP.poisonCounters - beforeP.poisonCounters : 0,
      handSizeDelta: beforeP ? afterP.hand.length - beforeP.hand.length : 0,
      graveyardSizeDelta: beforeP ? afterP.graveyard.length - beforeP.graveyard.length : 0,
      librarySizeDelta: beforeP ? afterP.library.length - beforeP.library.length : 0,
    };
  }

  const bfBefore = new Set(stateBefore?.battlefield ?? []);
  const bfAfter = new Set(stateAfter.battlefield);
  const battlefieldAdded: string[] = [];
  const battlefieldRemoved: string[] = [];
  const transformedObjects: {
    readonly name: string;
    readonly activeFaceName: string;
    readonly isTransformed: boolean;
  }[] = [];

  for (const id of stateAfter.battlefield) {
    const obj = stateAfter.objects[id];
    if (!obj) continue;
    const activeChars =
      obj.computed?.effective ?? (obj.isTransformed && obj.backFace ? obj.backFace : obj.base);
    if (!bfBefore.has(id)) {
      battlefieldAdded.push(activeChars.name);
    } else if (stateBefore?.objects[id] && stateBefore.objects[id]!.isTransformed !== obj.isTransformed) {
      transformedObjects.push({
        name: obj.base.name,
        activeFaceName: activeChars.name,
        isTransformed: obj.isTransformed,
      });
    }
  }
  if (stateBefore) {
    for (const id of stateBefore.battlefield) {
      if (!bfAfter.has(id)) {
        const obj = stateBefore.objects[id];
        if (obj) battlefieldRemoved.push((obj.computed?.effective ?? obj.base).name);
      }
    }
  }

  const zoneTransitions: {
    readonly cardName: string;
    readonly cardDefId?: string;
    readonly fromZone: string;
    readonly toZone: string;
    readonly ownerId?: string;
    readonly controllerId?: string;
  }[] = [];
  const counterDeltas: { readonly target: string; readonly counterType: string; readonly delta: number }[] = [];
  const damageDealt: { readonly target: string; readonly amount: number }[] = [];
  const tokensCreated: string[] = [];
  const triggersQueued: {
    readonly sourceName: string;
    readonly abilityId?: string;
    readonly reflexive?: boolean;
    readonly delayed?: boolean;
  }[] = [];
  const triggersPushed: { readonly sourceName: string; readonly abilityId?: string }[] = [];
  const librarySearches: {
    readonly lookedAtCount?: number;
    readonly foundCardName?: string;
    readonly putOntoBattlefield?: boolean;
    readonly movedToBottomCount?: number;
  }[] = [];
  let continuousEffectsAdded = 0;
  const continuousEffectSummaries: string[] = [];
  const tappedChanges: { readonly cardName: string; readonly tapped: boolean }[] = [];
  const attachmentsChanged: { readonly attachmentName: string; readonly targetName: string }[] = [];
  let libraryShuffled = false;
  let manaPaidCount = 0;

  for (const evt of events) {
    if (evt.type === EventType.ZoneChanged) {
      const obj =
        (evt.objectId ? stateAfter.objects[evt.objectId] : undefined) ??
        (typeof evt.details?.previousObjectId === 'string'
          ? stateBefore?.objects[evt.details.previousObjectId]
          : undefined);
      zoneTransitions.push({
        cardName: obj ? (obj.computed?.effective ?? obj.base).name : (evt.objectId ?? '?'),
        ...(obj?.cardDefId ? { cardDefId: obj.cardDefId } : {}),
        fromZone: String(evt.fromZone ?? '?'),
        toZone: String(evt.toZone ?? '?'),
        ...(obj?.ownerId ? { ownerId: obj.ownerId } : {}),
        ...(obj?.controllerId ? { controllerId: obj.controllerId } : {}),
      });
    } else if (evt.type === EventType.CounterAdded || evt.type === EventType.CounterRemoved) {
      const sign = evt.type === EventType.CounterAdded ? 1 : -1;
      const obj = evt.objectId ? stateAfter.objects[evt.objectId] : undefined;
      counterDeltas.push({
        target: obj ? (obj.computed?.effective ?? obj.base).name : (evt.playerId ?? evt.objectId ?? '?'),
        counterType: String(evt.details?.counterType ?? 'COUNTER'),
        delta: sign * (evt.amount ?? 1),
      });
    } else if (evt.type === EventType.DamageDealt) {
      const obj = evt.objectId ? stateAfter.objects[evt.objectId] : undefined;
      damageDealt.push({
        target: obj ? (obj.computed?.effective ?? obj.base).name : (evt.playerId ?? evt.objectId ?? '?'),
        amount: evt.amount ?? 0,
      });
    } else if (evt.type === EventType.TokenCreated) {
      const obj = evt.objectId ? stateAfter.objects[evt.objectId] : undefined;
      if (obj) {
        const eff = obj.computed?.effective ?? obj.base;
        const pt =
          eff.power !== null && eff.toughness !== null ? `${eff.power}/${eff.toughness} ` : '';
        const colors = eff.colors.length > 0 ? `${eff.colors.join('/')} ` : '';
        const types = eff.cardTypes.join(' ');
        const subs = eff.subtypes.length > 0 ? ` — ${eff.subtypes.join(' ')}` : '';
        tokensCreated.push(`${pt}${colors}${types}${subs} (${eff.name})`.trim());
      } else {
        tokensCreated.push(String(evt.details?.name ?? 'Token'));
      }
    } else if (evt.type === EventType.TriggerQueued) {
      const obj = evt.sourceId ? stateAfter.objects[evt.sourceId] : undefined;
      const abId = typeof evt.details?.abilityId === 'string' ? evt.details.abilityId : undefined;
      triggersQueued.push({
        sourceName: obj ? (obj.computed?.effective ?? obj.base).name : (evt.sourceId ?? '?'),
        ...(abId !== undefined ? { abilityId: abId } : {}),
        ...(evt.details?.reflexive === true ? { reflexive: true } : {}),
        ...(evt.details?.delayed === true ? { delayed: true } : {}),
      });
    } else if (evt.type === EventType.TriggerPutOnStack) {
      const obj = evt.sourceId ? stateAfter.objects[evt.sourceId] : undefined;
      const abId = typeof evt.details?.abilityId === 'string' ? evt.details.abilityId : undefined;
      triggersPushed.push({
        sourceName:
          typeof evt.details?.sourceName === 'string'
            ? evt.details.sourceName
            : obj
              ? (obj.computed?.effective ?? obj.base).name
              : (evt.sourceId ?? '?'),
        ...(abId !== undefined ? { abilityId: abId } : {}),
      });
    } else if (evt.type === EventType.SearchExecuted) {
      librarySearches.push({
        ...(typeof evt.details?.lookedAtCount === 'number'
          ? { lookedAtCount: evt.details.lookedAtCount }
          : {}),
        ...(typeof evt.details?.foundCardName === 'string'
          ? { foundCardName: evt.details.foundCardName }
          : {}),
        ...(typeof evt.details?.putOntoBattlefield === 'boolean'
          ? { putOntoBattlefield: evt.details.putOntoBattlefield }
          : {}),
        ...(typeof evt.details?.movedToBottomCount === 'number'
          ? { movedToBottomCount: evt.details.movedToBottomCount }
          : {}),
      });
    } else if (evt.type === EventType.ContinuousEffectAdded) {
      continuousEffectsAdded += 1;
      const effId = typeof evt.details?.effectId === 'string' ? evt.details.effectId : undefined;
      const ce = effId ? stateAfter.continuousEffects.find((e) => e.id === effId) : undefined;
      if (ce) {
        const op = ce.operation;
        let desc = `Layer ${ce.layer}`;
        if (op.layer === '7c') {
          desc += `: ${op.powerDelta >= 0 ? '+' : ''}${op.powerDelta}/${op.toughnessDelta >= 0 ? '+' : ''}${op.toughnessDelta}`;
        } else if (op.layer === '7b') {
          desc += `: set P/T ${op.power ?? '*'}/${op.toughness ?? '*'}`;
        } else if (op.layer === '6') {
          const added = op.addKeywords?.length ? `+${op.addKeywords.join(',')}` : '';
          const removed = op.removeKeywords?.length ? `-${op.removeKeywords.join(',')}` : '';
          desc += `: ${[added, removed].filter(Boolean).join(' ') || 'abilities'}`;
        } else if (op.layer === '4') {
          const subs = op.setSubtypes?.length
            ? `setSubtypes=[${op.setSubtypes.join(',')}]`
            : op.addSubtypes?.length
              ? `addSubtypes=[${op.addSubtypes.join(',')}]`
              : 'type change';
          desc += `: ${subs}`;
        }
        continuousEffectSummaries.push(`${desc} (${ce.duration})`);
      }
    } else if (evt.type === EventType.PermanentTransformed && evt.objectId) {
      const obj = stateAfter.objects[evt.objectId];
      if (obj) {
        const activeChars =
          obj.computed?.effective ?? (obj.isTransformed && obj.backFace ? obj.backFace : obj.base);
        if (!transformedObjects.some((t) => t.name === obj.base.name && t.isTransformed === obj.isTransformed)) {
          transformedObjects.push({
            name: obj.base.name,
            activeFaceName: activeChars.name,
            isTransformed: obj.isTransformed,
          });
        }
      }
    } else if (
      (evt.type === EventType.PermanentTapped || evt.type === EventType.PermanentUntapped) &&
      evt.objectId
    ) {
      const obj = stateAfter.objects[evt.objectId] ?? stateBefore?.objects[evt.objectId];
      tappedChanges.push({
        cardName: obj ? (obj.computed?.effective ?? obj.base).name : evt.objectId,
        tapped: evt.type === EventType.PermanentTapped,
      });
    } else if (evt.type === EventType.Attached && evt.objectId) {
      const attObj = stateAfter.objects[evt.objectId] ?? stateBefore?.objects[evt.objectId];
      const tgtId = typeof evt.details?.attachedTo === 'string' ? evt.details.attachedTo : undefined;
      const tgtObj = tgtId ? (stateAfter.objects[tgtId] ?? stateBefore?.objects[tgtId]) : undefined;
      attachmentsChanged.push({
        attachmentName: attObj ? (attObj.computed?.effective ?? attObj.base).name : evt.objectId,
        targetName: tgtObj ? (tgtObj.computed?.effective ?? tgtObj.base).name : (tgtId ?? '?'),
      });
    } else if (evt.type === EventType.Shuffled) {
      libraryShuffled = true;
    } else if (evt.type === EventType.ManaSpent) {
      manaPaidCount += 1;
    }
  }

  const prevDelayedIds = new Set((stateBefore?.delayedTriggers ?? []).map((dt) => dt.id));
  const delayedTriggersCreated = (stateAfter.delayedTriggers ?? [])
    .filter((dt) => !prevDelayedIds.has(dt.id))
    .map((dt) => dt.oracleText ?? `${dt.sourceName}@${dt.triggerStep}`);

  return {
    players,
    zoneTransitions,
    battlefieldAdded,
    battlefieldRemoved,
    transformedObjects,
    counterDeltas,
    damageDealt,
    tokensCreated,
    triggersQueued,
    triggersPushed,
    delayedTriggersCreated,
    librarySearches,
    continuousEffectsAdded,
    ...(continuousEffectSummaries.length > 0 ? { continuousEffectSummaries } : {}),
    ...(tappedChanges.length > 0 ? { tappedChanges } : {}),
    ...(attachmentsChanged.length > 0 ? { attachmentsChanged } : {}),
    ...(libraryShuffled ? { libraryShuffled: true } : {}),
    ...(manaPaidCount > 0 ? { manaPaidCount } : {}),
    pendingChoiceBefore: stateBefore?.pendingChoice?.kind ?? 'none',
    pendingChoiceAfter: stateAfter.pendingChoice?.kind ?? 'none',
    eventTypes: events.map((e) => e.type),
  };
}

export interface StepProvenance {
  readonly who: {
    readonly actorId: string;
    readonly ownerId?: string;
    readonly targetIds: readonly string[];
  };
  readonly what: {
    readonly kind: LedgerEntryKind;
    readonly actionOrEvent: string;
    readonly cardName?: string;
    readonly abilityId?: string;
    readonly summary: string;
  };
  readonly when: {
    readonly seq: number;
    readonly turn: number;
    readonly phase: TurnPhase;
    readonly step: TurnStep;
    readonly timestamp: Timestamp;
    readonly activePlayerId: PlayerId;
    readonly priorityPlayerId: PlayerId | null;
    readonly stackDepth: number;
  };
  readonly where: {
    readonly sourceZone?: string;
    readonly fromZone?: string;
    readonly toZone?: string;
    readonly activeFace?: 'FRONT' | 'BACK';
  };
  readonly how: {
    readonly mechanism: string;
    readonly pendingChoice?: string;
    readonly targetKinds?: readonly string[];
  };
  readonly why: {
    readonly causedBySeq?: number;
    readonly ruleRef: string;
    readonly oracleText?: string;
    readonly reason: string;
  };
}

export interface LedgerEntry {
  readonly seq: number;
  readonly turn: number;
  readonly phase: TurnPhase;
  readonly step: TurnStep;
  readonly activePlayerId: PlayerId;
  readonly priorityPlayerId: PlayerId | null;
  readonly timestamp: Timestamp;
  readonly kind: LedgerEntryKind;
  readonly summary: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly action?: Action;
  readonly event?: GameEvent;
  readonly zoneChange?: ZoneChangeRecord;
  readonly combatDeclaration?: CombatDeclarationRecord;
  readonly targetSelection?: TargetSelectionRecord;
  readonly continuousEffect?: ContinuousEffectTimestampRecord;
  readonly stateDiff?: CompactStateDiff;
  readonly provenance: StepProvenance;
  /** Read-only GameState reference at the moment of recording (omitted when serialized to failure JSON). */
  readonly stateSnapshot?: GameState;
}

export function formatProvenance(p: StepProvenance): string {
  const whoStr =
    p.who.targetIds.length > 0
      ? `${p.who.actorId} -> [${p.who.targetIds.join(', ')}]`
      : p.who.actorId;
  const whereParts = [
    p.where.fromZone && p.where.toZone
      ? `${p.where.fromZone}->${p.where.toZone}`
      : p.where.sourceZone,
    p.where.activeFace ? `face=${p.where.activeFace}` : undefined,
  ].filter(Boolean);
  const whereStr = whereParts.length > 0 ? whereParts.join(' ') : 'GAME';
  const causeStr = p.why.causedBySeq !== undefined ? ` (causedBy=seq#${p.why.causedBySeq})` : '';
  return [
    `[seq=${p.when.seq} T${p.when.turn} ${p.when.step} stack=${p.when.stackDepth}]`,
    `WHO=${whoStr}`,
    `WHAT=${p.what.actionOrEvent}${p.what.cardName ? `(${p.what.cardName})` : ''}`,
    `WHERE=${whereStr}`,
    `HOW=${p.how.mechanism}${p.how.pendingChoice ? `[choice=${p.how.pendingChoice}]` : ''}`,
    `WHY=${p.why.ruleRef}${causeStr}: ${p.why.reason}`,
  ].join(' | ');
}

export function formatStepProvenance(entry: LedgerEntry): string {
  return formatProvenance(entry.provenance);
}

export function explainLedgerWindow(entries: readonly LedgerEntry[]): string {
  return entries.map((e) => formatStepProvenance(e)).join('\n');
}

function inferRuleRefAndMechanism(
  kind: LedgerEntryKind,
  action?: Action,
  event?: GameEvent,
  payload?: Readonly<Record<string, unknown>>,
): { readonly ruleRef: string; readonly mechanism: string } {
  if (kind === 'ACTION' && action) {
    switch (action.type) {
      case 'CAST_SPELL':
        return { ruleRef: 'CR 601', mechanism: 'ACTION:CAST_SPELL' };
      case 'PLAY_LAND':
        return { ruleRef: 'CR 305.1', mechanism: 'SPECIAL_ACTION:PLAY_LAND' };
      case 'ACTIVATE_ABILITY':
        return { ruleRef: 'CR 602', mechanism: 'ACTION:ACTIVATE_ABILITY' };
      case 'ACTIVATE_MANA_ABILITY':
        return { ruleRef: 'CR 605', mechanism: 'MANA_ABILITY' };
      case 'PASS_PRIORITY':
        return { ruleRef: 'CR 117', mechanism: 'PRIORITY_PASS' };
      case 'DECLARE_ATTACKERS':
        return { ruleRef: 'CR 508', mechanism: 'COMBAT:DECLARE_ATTACKERS' };
      case 'DECLARE_BLOCKERS':
        return { ruleRef: 'CR 509', mechanism: 'COMBAT:DECLARE_BLOCKERS' };
      case 'ASSIGN_COMBAT_DAMAGE':
        return { ruleRef: 'CR 510', mechanism: 'COMBAT:ASSIGN_DAMAGE' };
      case 'ORDER_TRIGGERS':
        return { ruleRef: 'CR 603.3b', mechanism: 'APNAP:ORDER_TRIGGERS' };
      case 'CHOOSE_REPLACEMENT':
        return { ruleRef: 'CR 616', mechanism: 'REPLACEMENT:CHOOSE_ORDER' };
      case 'RESOLVE_OPTIONAL_PAYMENT':
      case 'CHOOSE_PERMANENT_TO_BOUNCE':
      case 'CHOOSE_LEGEND_TO_KEEP':
      case 'DISCARD_CARDS':
      case 'EXECUTE_SEARCH':
      case 'RESOLVE_SCRY_OR_SURVEIL':
        return { ruleRef: 'CR 608.2d', mechanism: `CHOICE:${action.type}` };
      default:
        return { ruleRef: 'CR 117', mechanism: `ACTION:${action.type}` };
    }
  }
  if (kind === 'TRIGGER_CHECK' || kind === 'TRIGGER_QUEUE') {
    return { ruleRef: 'CR 603', mechanism: `TRIGGER:${kind}` };
  }
  if (kind === 'STACK_PUSH') {
    const sk = String(payload?.stackItemKind ?? payload?.kind ?? 'ITEM');
    const ruleRef = sk.includes('TRIGGER') ? 'CR 603.3' : sk.includes('ACTIVATED') ? 'CR 602.2' : 'CR 601.2';
    return { ruleRef, mechanism: `STACK_PUSH:${sk}` };
  }
  if (kind === 'STACK_RESOLVE') {
    const isFizzled = event?.type === EventType.StackItemFizzled;
    return {
      ruleRef: isFizzled ? 'CR 608.2b' : 'CR 608',
      mechanism: isFizzled ? 'STACK_FIZZLED' : 'STACK_RESOLUTION',
    };
  }
  if (kind === 'SBA_CHECK' || kind === 'SBA_APPLY') {
    return { ruleRef: 'CR 704', mechanism: `SBA:${kind}` };
  }
  if (kind === 'LAYER_EVAL') {
    return { ruleRef: 'CR 613', mechanism: 'LAYER_EVALUATION' };
  }
  if (event) {
    switch (event.type) {
      case EventType.PriorityGranted:
      case EventType.PriorityPassed:
        return { ruleRef: 'CR 117', mechanism: `PRIORITY:${event.type}` };
      case EventType.StepChanged:
      case EventType.PhaseChanged:
      case EventType.TurnStarted:
      case EventType.TurnEnded:
        return { ruleRef: 'CR 500', mechanism: `TURN_STRUCTURE:${event.type}` };
      case EventType.ZoneChanged:
      case EventType.EntersBattlefield:
      case EventType.LeavesBattlefield:
      case EventType.Died:
        return { ruleRef: 'CR 400', mechanism: `ZONE:${event.type}` };
      case EventType.AttackersDeclared:
        return { ruleRef: 'CR 508', mechanism: 'COMBAT:ATTACKERS_DECLARED' };
      case EventType.BlockersDeclared:
        return { ruleRef: 'CR 509', mechanism: 'COMBAT:BLOCKERS_DECLARED' };
      case EventType.DamageDealt:
        return { ruleRef: 'CR 120', mechanism: 'DAMAGE_DEALT' };
      case EventType.LifeChanged:
        return { ruleRef: 'CR 119', mechanism: 'LIFE_CHANGE' };
      case EventType.CounterAdded:
      case EventType.CounterRemoved:
        return { ruleRef: 'CR 122', mechanism: `COUNTERS:${event.type}` };
      case EventType.ReplacementApplied:
        return { ruleRef: 'CR 614', mechanism: 'REPLACEMENT_EFFECT' };
      case EventType.PermanentTransformed:
        return { ruleRef: 'CR 712', mechanism: 'DFC_TRANSFORM' };
      case EventType.TokenCreated:
        return { ruleRef: 'CR 111', mechanism: 'TOKEN_CREATION' };
      case EventType.CardDrawn:
        return { ruleRef: 'CR 121', mechanism: 'CARD_DRAW' };
      default:
        return { ruleRef: 'CR 100', mechanism: `EVENT:${event.type}` };
    }
  }
  return { ruleRef: 'CR 100', mechanism: kind };
}

export interface SerializableLedgerEntry extends Omit<LedgerEntry, 'stateSnapshot'> {}

export class RulesAuditLedger {
  private seq = 0;
  private readonly entries: LedgerEntry[] = [];
  private lastSnapshot: GameState | undefined;
  private lastActionSeq: number | undefined;
  private readonly eventIdToSeq = new Map<string, number>();
  private readonly stackItemIdToPushSeq = new Map<string, number>();

  private push(
    state: GameState,
    kind: LedgerEntryKind,
    summary: string,
    extra?: {
      readonly payload?: Readonly<Record<string, unknown>>;
      readonly action?: Action;
      readonly event?: GameEvent;
      readonly zoneChange?: ZoneChangeRecord;
      readonly combatDeclaration?: CombatDeclarationRecord;
      readonly targetSelection?: TargetSelectionRecord;
      readonly continuousEffect?: ContinuousEffectTimestampRecord;
      readonly stateDiff?: CompactStateDiff;
      readonly includeSnapshot?: boolean;
    },
  ): LedgerEntry {
    this.seq += 1;
    const payload = extra?.payload ?? {};
    const action = extra?.action;
    const event = extra?.event;
    const zoneChange = extra?.zoneChange;
    const targetSelection = extra?.targetSelection;
    const combatDeclaration = extra?.combatDeclaration;

    const actionObjId =
      action && 'objectId' in action && typeof action.objectId === 'string'
        ? action.objectId
        : action && 'sourceId' in action && typeof action.sourceId === 'string'
          ? action.sourceId
          : undefined;
    const refObjId =
      targetSelection?.sourceId ??
      (typeof payload.sourceId === 'string' ? payload.sourceId : undefined) ??
      event?.sourceId ??
      event?.objectId ??
      zoneChange?.objectId ??
      actionObjId;
    const refObj = refObjId ? state.objects[refObjId] : undefined;
    const activeChars = refObj
      ? (refObj.computed?.effective ?? (refObj.isTransformed && refObj.backFace ? refObj.backFace : refObj.base))
      : undefined;

    const actorId =
      action?.playerId ??
      targetSelection?.controllerId ??
      (typeof payload.controllerId === 'string' ? payload.controllerId : undefined) ??
      event?.playerId ??
      refObj?.controllerId ??
      state.activePlayerId;
    const ownerId = zoneChange?.ownerId ?? refObj?.ownerId;
    const actionTargets =
      action && 'targets' in action && Array.isArray(action.targets)
        ? action.targets.map((t) => t.id)
        : [];
    const targetIds: readonly string[] =
      targetSelection?.targetIds ??
      (actionTargets.length > 0
        ? actionTargets
        : combatDeclaration
          ? combatDeclaration.attackerIds
          : []);

    const cardName =
      targetSelection?.sourceName ??
      (typeof payload.sourceName === 'string' ? payload.sourceName : undefined) ??
      activeChars?.name;
    const abilityId =
      (typeof payload.abilityId === 'string' ? payload.abilityId : undefined) ??
      targetSelection?.abilityId ??
      (action && 'abilityId' in action && typeof action.abilityId === 'string'
        ? action.abilityId
        : undefined);
    const actionOrEvent = action?.type ?? event?.type ?? kind;
    const { ruleRef, mechanism } = inferRuleRefAndMechanism(kind, action, event, payload);

    let causedBySeq: number | undefined;
    if (kind === 'STACK_RESOLVE' && event?.stackItemId) {
      causedBySeq = this.stackItemIdToPushSeq.get(event.stackItemId) ?? this.lastActionSeq;
    } else if (kind === 'TRIGGER_QUEUE' && typeof payload.triggerEventId === 'string') {
      causedBySeq = this.eventIdToSeq.get(payload.triggerEventId) ?? this.lastActionSeq;
    } else if (kind !== 'ACTION') {
      causedBySeq = this.lastActionSeq;
    } else if (this.entries.length > 0) {
      causedBySeq = this.entries[this.entries.length - 1]!.seq;
    }

    const oracleText =
      typeof payload.oracleText === 'string' && payload.oracleText.trim().length > 0
        ? payload.oracleText
        : activeChars?.oracleText && activeChars.oracleText.trim().length > 0
          ? activeChars.oracleText
          : undefined;

    const fromZone =
      zoneChange?.fromZone ??
      event?.fromZone ??
      (action && 'fromZone' in action && typeof action.fromZone === 'string' ? action.fromZone : undefined);
    const toZone = zoneChange?.toZone ?? event?.toZone;
    const sourceZone = refObj?.zone ?? fromZone;
    const activeFace: 'FRONT' | 'BACK' | undefined =
      payload.faceKey === 'BACK' || refObj?.isTransformed
        ? 'BACK'
        : payload.faceKey === 'FRONT' || refObj !== undefined
          ? 'FRONT'
          : undefined;

    let reason: string;
    if (kind === 'ACTION' && action) {
      reason = `Player ${action.playerId} chose ${action.type}${cardName ? ` on ${cardName}` : ''} during T${state.turnNumber} ${state.step}`;
    } else if (kind === 'STACK_RESOLVE') {
      reason =
        event?.type === EventType.StackItemFizzled
          ? `${cardName ?? 'Stack item'} fizzled because all targets became illegal`
          : `All players passed priority; top of stack (${cardName ?? summary}) resolved${causedBySeq !== undefined ? ` (pushed at seq #${causedBySeq})` : ''}`;
    } else if (kind === 'STACK_PUSH') {
      reason = `${cardName ?? 'Item'} placed on stack via ${mechanism}`;
    } else if (kind === 'TRIGGER_QUEUE') {
      reason = `${cardName ?? 'Source'} triggered ability queued in response to event${causedBySeq !== undefined ? ` at seq #${causedBySeq}` : ''}`;
    } else if (kind === 'SBA_APPLY') {
      reason = `State-based action ${String(payload.sbaType ?? 'CHECK')} enforced before granting priority`;
    } else if (kind === 'LAYER_EVAL') {
      reason = `Continuous effect evaluated in Layer 1-7 timestamp order`;
    } else {
      reason = summary;
    }

    const provenance: StepProvenance = {
      who: {
        actorId,
        ...(ownerId !== undefined ? { ownerId } : {}),
        targetIds,
      },
      what: {
        kind,
        actionOrEvent,
        ...(cardName !== undefined ? { cardName } : {}),
        ...(abilityId !== undefined ? { abilityId } : {}),
        summary,
      },
      when: {
        seq: this.seq,
        turn: state.turnNumber,
        phase: state.phase,
        step: state.step,
        timestamp: event?.timestamp ?? state.globalTimestamp,
        activePlayerId: state.activePlayerId,
        priorityPlayerId: state.priorityPlayerId,
        stackDepth: state.stack.length,
      },
      where: {
        ...(sourceZone !== undefined ? { sourceZone } : {}),
        ...(fromZone !== undefined ? { fromZone } : {}),
        ...(toZone !== undefined ? { toZone } : {}),
        ...(activeFace !== undefined ? { activeFace } : {}),
      },
      how: {
        mechanism,
        ...(state.pendingChoice !== null ? { pendingChoice: state.pendingChoice.kind } : {}),
        ...(targetSelection?.targetKinds && targetSelection.targetKinds.length > 0
          ? { targetKinds: targetSelection.targetKinds }
          : {}),
      },
      why: {
        ...(causedBySeq !== undefined ? { causedBySeq } : {}),
        ruleRef,
        ...(oracleText !== undefined ? { oracleText } : {}),
        reason,
      },
    };

    const entry: LedgerEntry = {
      seq: this.seq,
      turn: state.turnNumber,
      phase: state.phase,
      step: state.step,
      activePlayerId: state.activePlayerId,
      priorityPlayerId: state.priorityPlayerId,
      timestamp: event?.timestamp ?? state.globalTimestamp,
      kind,
      summary,
      payload,
      ...(action !== undefined ? { action } : {}),
      ...(event !== undefined ? { event } : {}),
      ...(zoneChange !== undefined ? { zoneChange } : {}),
      ...(combatDeclaration !== undefined ? { combatDeclaration } : {}),
      ...(targetSelection !== undefined ? { targetSelection } : {}),
      ...(extra?.continuousEffect !== undefined
        ? { continuousEffect: extra.continuousEffect }
        : {}),
      ...(extra?.stateDiff !== undefined ? { stateDiff: extra.stateDiff } : {}),
      provenance,
      ...(extra?.includeSnapshot !== false ? { stateSnapshot: state } : {}),
    };
    this.entries.push(entry);
    if (kind === 'ACTION') {
      this.lastActionSeq = entry.seq;
    }
    if (event?.id) {
      this.eventIdToSeq.set(event.id, entry.seq);
    }
    if (kind === 'STACK_PUSH' && (targetSelection?.stackItemId ?? event?.stackItemId)) {
      this.stackItemIdToPushSeq.set((targetSelection?.stackItemId ?? event?.stackItemId)!, entry.seq);
    }
    if (extra?.includeSnapshot !== false) {
      this.lastSnapshot = state;
    }
    return entry;
  }

  public recordAction(stateBefore: GameState, action: Action): LedgerEntry {
    let combatDeclaration: CombatDeclarationRecord | undefined;
    if (action.type === 'DECLARE_ATTACKERS') {
      const defendersByAttacker: Record<ObjectId, string> = {};
      for (const d of action.declarations) {
        defendersByAttacker[d.attackerId] = `${d.defender.kind}:${d.defender.id}`;
      }
      const firstDef = action.declarations[0]?.defender;
      combatDeclaration = {
        attackingPlayerId: action.playerId,
        attackerIds: action.declarations.map((d) => d.attackerId),
        ...(firstDef !== undefined ? { defenderId: firstDef.id } : {}),
        defendersByAttacker,
      };
    }

    return this.push(stateBefore, 'ACTION', `${action.playerId} -> ${action.type}`, {
      action,
      payload: { playerId: action.playerId, actionType: action.type },
      ...(combatDeclaration !== undefined ? { combatDeclaration } : {}),
    });
  }

  public recordTriggerCheck(
    state: GameState,
    details: Readonly<Record<string, unknown>>,
  ): LedgerEntry {
    return this.push(state, 'TRIGGER_CHECK', 'Evaluate triggered abilities', {
      payload: details,
    });
  }

  public recordSbaCheck(
    state: GameState,
    pendingCount: number,
    details?: Readonly<Record<string, unknown>>,
  ): LedgerEntry {
    return this.push(state, 'SBA_CHECK', `SBA check (pending=${pendingCount})`, {
      payload: { pendingCount, ...(details ?? {}) },
    });
  }

  public recordLayerEval(
    state: GameState,
    details?: Readonly<Record<string, unknown>>,
  ): LedgerEntry {
    return this.push(
      state,
      'LAYER_EVAL',
      `Layer 1-7 evaluation (effects=${state.continuousEffects.length})`,
      {
        payload: {
          activeContinuousEffects: state.continuousEffects.length,
          ...(details ?? {}),
        },
      },
    );
  }

  public recordTargetSelection(
    state: GameState,
    selection: TargetSelectionRecord,
  ): LedgerEntry {
    return this.push(
      state,
      'STACK_PUSH',
      `Targets for ${selection.sourceName ?? selection.sourceId}: [${selection.targetIds.join(', ')}]`,
      {
        targetSelection: selection,
        payload: {
          sourceId: selection.sourceId,
          abilityId: selection.abilityId ?? null,
          targetIds: selection.targetIds,
        },
      },
    );
  }

  /**
   * Classifies and records a batch of emitted engine events into typed ledger entries
   * (zone changes, combat declarations, trigger queues, stack pushes/resolutions, SBAs, layers).
   */
  public recordEvents(stateAfter: GameState, events: readonly GameEvent[]): readonly LedgerEntry[] {
    const added: LedgerEntry[] = [];
    const stateBefore = this.lastSnapshot;
    const batchDiff = events.length > 0 ? computeCompactStateDiff(stateBefore, events, stateAfter) : undefined;

    for (const evt of events) {
      switch (evt.type) {
        case EventType.ZoneChanged: {
          const prevId =
            typeof evt.details?.previousObjectId === 'string'
              ? evt.details.previousObjectId
              : undefined;
          const zoneChange: ZoneChangeRecord = {
            objectId: evt.objectId ?? '',
            ...(prevId !== undefined ? { previousObjectId: prevId } : {}),
            ...(evt.fromZone !== undefined ? { fromZone: evt.fromZone } : {}),
            ...(evt.toZone !== undefined ? { toZone: evt.toZone } : {}),
            ...(evt.playerId !== undefined ? { ownerId: evt.playerId } : {}),
          };
          added.push(
            this.push(
              stateAfter,
              'EVENT',
              `ZONE_CHANGED ${zoneChange.objectId}: ${zoneChange.fromZone ?? '?'} -> ${zoneChange.toZone ?? '?'}`,
              {
                event: evt,
                zoneChange,
                ...(batchDiff !== undefined ? { stateDiff: batchDiff } : {}),
                payload: evt.details ?? {},
              },
            ),
          );
          break;
        }

        case EventType.AttackersDeclared: {
          const attackerIds = Array.isArray(evt.details?.attackerIds)
            ? (evt.details.attackerIds as ObjectId[])
            : (stateAfter.combat?.attackers.map((a) => a.attackerId) ?? []);
          const defendersByAttacker: Record<ObjectId, string> = {};
          for (const a of stateAfter.combat?.attackers ?? []) {
            defendersByAttacker[a.attackerId] = `${a.defender.kind}:${a.defender.id}`;
          }
          const firstDef = stateAfter.combat?.attackers[0]?.defender;
          const combatDeclaration: CombatDeclarationRecord = {
            attackingPlayerId: evt.playerId ?? stateAfter.activePlayerId,
            attackerIds,
            ...(firstDef !== undefined ? { defenderId: firstDef.id } : {}),
            defendersByAttacker,
          };
          added.push(
            this.push(
              stateAfter,
              'EVENT',
              `ATTACKERS_DECLARED (${attackerIds.length} attacker(s))`,
              {
                event: evt,
                combatDeclaration,
                ...(batchDiff !== undefined ? { stateDiff: batchDiff } : {}),
                payload: evt.details ?? {},
              },
            ),
          );
          break;
        }

        case EventType.TriggerQueued: {
          added.push(
            this.push(
              stateAfter,
              'TRIGGER_QUEUE',
              `TRIGGER_QUEUED source=${evt.sourceId ?? '?'} ability=${String(evt.details?.abilityId ?? '?')}`,
              { event: evt, payload: evt.details ?? {} },
            ),
          );
          break;
        }

        case EventType.StackItemPushed:
        case EventType.TriggerPutOnStack: {
          const stackItem = stateAfter.stack.find((s) => s.id === evt.stackItemId);
          const sourceId = stackItem?.sourceId ?? String(evt.details?.sourceId ?? evt.sourceId ?? evt.objectId ?? '');
          const sourceObj = sourceId ? stateAfter.objects[sourceId] : undefined;
          const activeSourceChars = sourceObj
            ? sourceObj.computed?.effective ??
              (sourceObj.isTransformed && sourceObj.backFace ? sourceObj.backFace : sourceObj.base)
            : undefined;
          const detailTargetIds = Array.isArray(evt.details?.targetIds)
            ? (evt.details.targetIds as string[])
            : [];
          const detailTargetKinds = Array.isArray(evt.details?.targetKinds)
            ? (evt.details.targetKinds as ('OBJECT' | 'PLAYER' | 'STACK_ITEM')[])
            : detailTargetIds.map(() => 'OBJECT' as const);
          const targetSelection: TargetSelectionRecord | undefined = stackItem
            ? {
                sourceId: stackItem.sourceId,
                sourceName: activeSourceChars?.name ?? stackItem.sourceName ?? stackItem.name,
                ...(stackItem.abilityId !== undefined ? { abilityId: stackItem.abilityId } : {}),
                stackItemId: stackItem.id,
                controllerId: stackItem.controllerId,
                targetIds: stackItem.targets.map((t) => t.id),
                targetKinds: stackItem.targets.map((t) => t.kind),
              }
            : sourceId
              ? {
                  sourceId,
                  sourceName:
                    typeof evt.details?.sourceName === 'string'
                      ? evt.details.sourceName
                      : activeSourceChars?.name ?? sourceId,
                  ...(typeof evt.details?.abilityId === 'string' ? { abilityId: evt.details.abilityId } : {}),
                  ...(evt.stackItemId !== undefined ? { stackItemId: evt.stackItemId } : {}),
                  controllerId: String(evt.details?.controllerId ?? evt.playerId ?? ''),
                  targetIds: detailTargetIds,
                  targetKinds: detailTargetKinds,
                }
              : undefined;
          added.push(
            this.push(
              stateAfter,
              'STACK_PUSH',
              `${evt.type} ${stackItem?.name ?? evt.stackItemId ?? '?'}`,
              {
                event: evt,
                ...(targetSelection !== undefined ? { targetSelection } : {}),
                payload: {
                  ...(evt.details ?? {}),
                  ...(stackItem?.sourceName !== undefined ? { sourceName: stackItem.sourceName } : {}),
                  ...(stackItem?.activatedFromZone !== undefined
                    ? { activatedFromZone: stackItem.activatedFromZone }
                    : {}),
                  stackItemKind:
                    stackItem?.kind ??
                    (typeof evt.details?.kind === 'string'
                      ? evt.details.kind
                      : evt.type === EventType.TriggerPutOnStack
                        ? StackItemKind.TriggeredAbility
                        : StackItemKind.Spell),
                  controllerId: stackItem?.controllerId ?? evt.playerId ?? null,
                },
              },
            ),
          );
          break;
        }

        case EventType.StackItemResolved:
        case EventType.StackItemFizzled: {
          let matchedPush: LedgerEntry | undefined;
          if (evt.stackItemId) {
            for (let idx = this.entries.length - 1; idx >= 0; idx -= 1) {
              const cand = this.entries[idx]!;
              if (
                cand.kind === 'STACK_PUSH' &&
                (cand.targetSelection?.stackItemId === evt.stackItemId ||
                  cand.event?.stackItemId === evt.stackItemId)
              ) {
                matchedPush = cand;
                break;
              }
            }
          }
          const pushSel = matchedPush?.targetSelection;
          const pushPayload = matchedPush?.payload ?? {};
          const detailTargetIds = Array.isArray(evt.details?.targetIds)
            ? (evt.details.targetIds as string[])
            : undefined;
          const detailTargetKinds = Array.isArray(evt.details?.targetKinds)
            ? (evt.details.targetKinds as ('OBJECT' | 'PLAYER' | 'STACK_ITEM')[])
            : detailTargetIds?.map(() => 'OBJECT' as const);
          const resolvedSel: TargetSelectionRecord | undefined =
            pushSel ??
            (detailTargetIds !== undefined && (evt.sourceId || typeof evt.details?.sourceId === 'string')
              ? {
                  sourceId: String(evt.details?.sourceId ?? evt.sourceId ?? ''),
                  ...(typeof evt.details?.sourceName === 'string' ? { sourceName: evt.details.sourceName } : {}),
                  ...(typeof evt.details?.abilityId === 'string' ? { abilityId: evt.details.abilityId } : {}),
                  ...(evt.stackItemId !== undefined ? { stackItemId: evt.stackItemId } : {}),
                  controllerId: String(evt.details?.controllerId ?? evt.playerId ?? ''),
                  targetIds: detailTargetIds,
                  targetKinds: detailTargetKinds ?? [],
                }
              : undefined);
          const mergedPayload: Record<string, unknown> = {
            ...(pushPayload.cardDefId !== undefined ? { cardDefId: pushPayload.cardDefId } : {}),
            ...(pushPayload.faceKey !== undefined ? { faceKey: pushPayload.faceKey } : {}),
            ...(pushPayload.abilityId !== undefined || pushSel?.abilityId !== undefined
              ? { abilityId: pushPayload.abilityId ?? pushSel?.abilityId }
              : {}),
            ...(pushPayload.stackItemKind !== undefined
              ? { stackItemKind: pushPayload.stackItemKind }
              : {}),
            ...(pushPayload.kind !== undefined ? { kind: pushPayload.kind } : {}),
            ...(pushPayload.sourceName !== undefined || pushSel?.sourceName !== undefined
              ? { sourceName: pushPayload.sourceName ?? pushSel?.sourceName }
              : {}),
            ...(pushPayload.oracleText !== undefined ? { oracleText: pushPayload.oracleText } : {}),
            ...(pushPayload.optional !== undefined ? { optional: pushPayload.optional } : {}),
            ...(pushPayload.activatedFromZone !== undefined
              ? { activatedFromZone: pushPayload.activatedFromZone }
              : {}),
            ...(evt.details ?? {}),
          };
          added.push(
            this.push(
              stateAfter,
              'STACK_RESOLVE',
              `${evt.type} stackItem=${evt.stackItemId ?? '?'}`,
              {
                event: evt,
                ...(resolvedSel !== undefined ? { targetSelection: resolvedSel } : {}),
                ...(batchDiff !== undefined ? { stateDiff: batchDiff } : {}),
                payload: mergedPayload,
              },
            ),
          );
          break;
        }

        case EventType.SbaApplied: {
          added.push(
            this.push(
              stateAfter,
              'SBA_APPLY',
              `SBA_APPLIED ${String(evt.details?.sbaType ?? 'UNKNOWN')}`,
              { event: evt, payload: evt.details ?? {} },
            ),
          );
          break;
        }

        case EventType.ContinuousEffectAdded: {
          const effectId = String(evt.details?.effectId ?? '');
          const eff = stateAfter.continuousEffects.find((e) => e.id === effectId);
          const continuousEffect: ContinuousEffectTimestampRecord | undefined = eff
            ? {
                effectId: eff.id,
                sourceId: eff.sourceId,
                layer: eff.layer,
                timestamp: eff.timestamp,
              }
            : undefined;
          added.push(
            this.push(
              stateAfter,
              'LAYER_EVAL',
              `CONTINUOUS_EFFECT_ADDED ${effectId} (layer=${eff?.layer ?? '?'})`,
              {
                event: evt,
                ...(continuousEffect !== undefined ? { continuousEffect } : {}),
                payload: evt.details ?? {},
              },
            ),
          );
          break;
        }

        default: {
          const isTransitionEvent =
            evt.type === EventType.EntersBattlefield ||
            evt.type === EventType.LeavesBattlefield ||
            evt.type === EventType.Died ||
            evt.type === EventType.StepChanged ||
            evt.type === EventType.SpellCast ||
            evt.type === EventType.AbilityActivated ||
            evt.type === EventType.CardDiscarded ||
            evt.type === EventType.CounterAdded ||
            evt.type === EventType.LifeChanged ||
            evt.type === EventType.DamageDealt ||
            evt.type === EventType.PermanentTransformed;
          added.push(
            this.push(stateAfter, 'EVENT', `${evt.type}`, {
              event: evt,
              ...(isTransitionEvent && batchDiff !== undefined ? { stateDiff: batchDiff } : {}),
              payload: evt.details ?? {},
            }),
          );
          break;
        }
      }
    }

    return added;
  }

  public getEntries(): readonly LedgerEntry[] {
    return this.entries;
  }

  public toSerializableEntries(maxTail?: number): readonly SerializableLedgerEntry[] {
    const slice = maxTail !== undefined ? this.entries.slice(-maxTail) : this.entries;
    return slice.map(({ stateSnapshot: _omit, ...rest }) => rest);
  }
}

export function createAuditLedger(): RulesAuditLedger {
  return new RulesAuditLedger();
}
