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
  readonly triggersPushed: readonly { readonly sourceName: string; readonly abilityId?: string }[];
  readonly continuousEffectsAdded: number;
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
  }[] = [];
  const counterDeltas: { readonly target: string; readonly counterType: string; readonly delta: number }[] = [];
  const damageDealt: { readonly target: string; readonly amount: number }[] = [];
  const tokensCreated: string[] = [];
  const triggersPushed: { readonly sourceName: string; readonly abilityId?: string }[] = [];
  let continuousEffectsAdded = 0;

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
      tokensCreated.push(obj ? (obj.computed?.effective ?? obj.base).name : String(evt.details?.name ?? 'Token'));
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
    } else if (evt.type === EventType.ContinuousEffectAdded) {
      continuousEffectsAdded += 1;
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
    }
  }

  return {
    players,
    zoneTransitions,
    battlefieldAdded,
    battlefieldRemoved,
    transformedObjects,
    counterDeltas,
    damageDealt,
    tokensCreated,
    triggersPushed,
    continuousEffectsAdded,
    pendingChoiceBefore: stateBefore?.pendingChoice?.kind ?? 'none',
    pendingChoiceAfter: stateAfter.pendingChoice?.kind ?? 'none',
    eventTypes: events.map((e) => e.type),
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
  /** Read-only GameState reference at the moment of recording (omitted when serialized to failure JSON). */
  readonly stateSnapshot?: GameState;
}

export interface SerializableLedgerEntry extends Omit<LedgerEntry, 'stateSnapshot'> {}

export class RulesAuditLedger {
  private seq = 0;
  private readonly entries: LedgerEntry[] = [];
  private lastSnapshot: GameState | undefined;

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
    const entry: LedgerEntry = {
      seq: this.seq,
      turn: state.turnNumber,
      phase: state.phase,
      step: state.step,
      activePlayerId: state.activePlayerId,
      priorityPlayerId: state.priorityPlayerId,
      timestamp: extra?.event?.timestamp ?? state.globalTimestamp,
      kind,
      summary,
      payload: extra?.payload ?? {},
      ...(extra?.action !== undefined ? { action: extra.action } : {}),
      ...(extra?.event !== undefined ? { event: extra.event } : {}),
      ...(extra?.zoneChange !== undefined ? { zoneChange: extra.zoneChange } : {}),
      ...(extra?.combatDeclaration !== undefined
        ? { combatDeclaration: extra.combatDeclaration }
        : {}),
      ...(extra?.targetSelection !== undefined
        ? { targetSelection: extra.targetSelection }
        : {}),
      ...(extra?.continuousEffect !== undefined
        ? { continuousEffect: extra.continuousEffect }
        : {}),
      ...(extra?.stateDiff !== undefined ? { stateDiff: extra.stateDiff } : {}),
      ...(extra?.includeSnapshot !== false ? { stateSnapshot: state } : {}),
    };
    this.entries.push(entry);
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
                sourceName: activeSourceChars?.name ?? stackItem.name,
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
