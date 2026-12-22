/**
 * Commander Tabletop Simulator — Triggered Abilities & APNAP Stack Placement (Rule 603 & 101.4)
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 * Enforces:
 * - Single-fire deduplication per event ID (`processedTriggerEventIds`)
 * - Distinct batch (`AttackersDeclared`, once per combat with >=1 attacker) vs.
 *   per-creature (`CreatureAttacked`, once per attacking creature) attack triggers
 * - Strict APNAP ordering & target validation on `ORDER_TRIGGERS`
 */

import {
  allocateChoiceId,
  allocateEventId,
  allocateStackItemId,
  allocateTimestamp,
  allocateTriggerId,
} from './rng';
import { matchesObjectFilter } from './search';
import { buildStackItemDetails, getActiveCardCharacteristics, getAPNAPOrder } from './state';
import { getLegalTargets, validateTargetDivisions, validateTargetSelection } from './targeting';
import {
  AbilityKind,
  ActionType,
  EngineErrorCode,
  EventType,
  PendingChoiceKind,
  StackItemKind,
  TurnStep,
  Zone,
  type Action,
  type EngineError,
  type EngineResult,
  type GameEvent,
  type GameState,
  type InterveningIfCondition,
  type ObjectId,
  type PlayerId,
  type StackItem,
  type Trigger,
  type TriggeredAbility,
} from './types';

function appendEvent(
  state: GameState,
  partial: Omit<GameEvent, 'id' | 'timestamp' | 'turnNumber' | 'step'>,
): { readonly nextState: GameState; readonly event: GameEvent } {
  const evtAlloc = allocateEventId(state);
  const tsAlloc = allocateTimestamp(evtAlloc.nextState);
  const event: GameEvent = {
    id: evtAlloc.id,
    timestamp: tsAlloc.timestamp,
    turnNumber: state.turnNumber,
    step: state.step,
    ...partial,
  };
  return {
    nextState: {
      ...tsAlloc.nextState,
      eventLog: [...tsAlloc.nextState.eventLog, event],
    },
    event,
  };
}

function errorResult(state: GameState, error: EngineError): EngineResult {
  return { nextState: state, events: [], errors: [error] };
}

export function checkInterveningIf(
  state: GameState,
  condition: InterveningIfCondition,
  controllerId: PlayerId,
  sourceId: ObjectId,
  event?: GameEvent,
): boolean {
  switch (condition.kind) {
    case 'IS_ACTIVE_PLAYER':
      return state.activePlayerId === controllerId;
    case 'CONTROLLER_GAINED_LIFE_THIS_TURN':
      return (state.players[controllerId]?.lifeGainedThisTurn ?? 0) > 0;
    case 'CONTROLLER_LIFE_AT_LEAST':
      return (state.players[controllerId]?.life ?? 0) >= condition.amount;
    case 'OBJECT_HAS_COUNTER': {
      const obj = state.objects[sourceId];
      return (obj?.counters[condition.counterType] ?? 0) >= condition.minCount;
    }
    case 'CONTROLLER_CONTROLS_MIN_OBJECTS': {
      let count = 0;
      for (const id of state.battlefield) {
        const obj = state.objects[id];
        if (!obj || obj.phasedOut) continue;
        if (matchesObjectFilter(state, obj, condition.filter, controllerId, sourceId)) {
          count += 1;
        }
      }
      return count >= condition.count;
    }
    case 'CONTROLLER_CONTROLS_MIN_DISTINCT_NAMES': {
      const distinctNames = new Set<string>();
      for (const id of state.battlefield) {
        const obj = state.objects[id];
        if (!obj || obj.phasedOut) continue;
        if (matchesObjectFilter(state, obj, condition.filter, controllerId, sourceId)) {
          const eff = obj.computed?.effective ?? (obj.isTransformed && obj.backFace ? obj.backFace : obj.base);
          if (eff.name) distinctNames.add(eff.name);
        }
      }
      return distinctNames.size >= condition.count;
    }
    case 'TRIGGERING_OBJECT_HAS_SUBTYPE': {
      const evObjId = event?.objectId ?? event?.sourceId;
      if (!evObjId) return false;
      const evObj = state.objects[evObjId];
      if (!evObj) return false;
      const eff = evObj.computed?.effective ?? (evObj.isTransformed && evObj.backFace ? evObj.backFace : evObj.base);
      const want = condition.subtype.toLowerCase();
      return eff.subtypes.some((s) => s.toLowerCase() === want);
    }
    case 'TRIGGERING_OBJECT_FROM_ZONE': {
      const fromZ = event?.fromZone ?? (event?.details?.fromZone as Zone | undefined);
      return fromZ === condition.fromZone;
    }
  }
}

function matchesTriggerEvent(
  state: GameState,
  ability: TriggeredAbility,
  sourceObjId: ObjectId,
  sourceControllerId: PlayerId,
  event: GameEvent,
): boolean {
  const cond = ability.condition;
  if (event.type !== cond.eventType) {
    return false;
  }

  if (cond.step !== undefined && event.step !== cond.step) {
    return false;
  }

  // CR 714.2b: CounterAdded filtering (counter type + Saga chapter threshold crossing)
  if (event.type === EventType.CounterAdded) {
    if (cond.counterType !== undefined && event.details?.counterType !== cond.counterType) {
      return false;
    }
    if (cond.sagaChapter !== undefined) {
      const targetObj = event.objectId ? state.objects[event.objectId] : undefined;
      const newCount =
        typeof event.details?.newCount === 'number'
          ? event.details.newCount
          : (targetObj?.counters['LORE'] ?? 0);
      const prevCount =
        typeof event.details?.previousCount === 'number'
          ? event.details.previousCount
          : Math.max(0, newCount - (event.amount ?? 1));
      if (!(prevCount < cond.sagaChapter && newCount >= cond.sagaChapter)) {
        return false;
      }
      // CR 702.155b: On the turn a Saga entered with Read ahead, chapter abilities whose
      // chapter number is strictly less than the chosen Read ahead chapter do not trigger.
      if (
        targetObj &&
        targetObj.readAheadEnteredTurn === state.turnNumber &&
        targetObj.readAheadChapterChosen !== undefined &&
        cond.sagaChapter < targetObj.readAheadChapterChosen
      ) {
        return false;
      }
    }
  }

  // Rule 508.3d: "Whenever you attack" fires ONLY when at least one creature is declared attacking
  if (event.type === EventType.AttackersDeclared) {
    const count = typeof event.details?.count === 'number' ? event.details.count : 0;
    if (count < 1) {
      return false;
    }
    if (cond.attackerFilter !== undefined) {
      const attackerIds = Array.isArray(event.details?.attackerIds)
        ? (event.details.attackerIds as readonly ObjectId[])
        : [];
      const hasMatchingAttacker = attackerIds.some((attId) => {
        const attObj = state.objects[attId];
        return (
          attObj !== undefined &&
          matchesObjectFilter(state, attObj, cond.attackerFilter, sourceControllerId, sourceObjId)
        );
      });
      if (!hasMatchingAttacker) {
        return false;
      }
    }
  }

  if (cond.triggerOnSelfOnly === true) {
    const eventObjId = event.objectId ?? event.sourceId;
    if (eventObjId !== sourceObjId) {
      return false;
    }
  }

  if (cond.controllerRelation !== undefined && cond.controllerRelation !== 'ANY') {
    const eventPlayerId =
      event.playerId ??
      (event.objectId ? state.objects[event.objectId]?.controllerId : undefined);
    if (cond.controllerRelation === 'SELF' && eventPlayerId !== sourceControllerId) {
      return false;
    }
    if (cond.controllerRelation === 'OPPONENT' && eventPlayerId === sourceControllerId) {
      return false;
    }
  }

  if (cond.sourceFilter !== undefined) {
    const eventObjId = event.objectId ?? event.sourceId;
    if (!eventObjId) {
      return false;
    }
    const rawEventObj = state.objects[eventObjId];
    if (!rawEventObj) {
      return false;
    }
    // CR 603.10a / CR 601: For Died / LeavesBattlefield / SpellCast events, the triggering object
    // has already moved out of Battlefield (to Graveyard / Exile / Stack), so evaluate filter
    // characteristics without requiring `Zone.Battlefield` and preserve its last controller from `event.playerId`.
    const isPostZoneMove =
      event.type === EventType.Died ||
      event.type === EventType.LeavesBattlefield ||
      event.type === EventType.SpellCast;
    const effectiveFilter = isPostZoneMove
      ? (() => {
          const { zones: _omitZones, ...rest } = cond.sourceFilter;
          return rest;
        })()
      : cond.sourceFilter;
    const eventObj =
      isPostZoneMove && event.playerId && rawEventObj.controllerId !== event.playerId
        ? { ...rawEventObj, controllerId: event.playerId }
        : rawEventObj;
    if (
      !matchesObjectFilter(state, eventObj, effectiveFilter, sourceControllerId, sourceObjId)
    ) {
      return false;
    }
  }

  if (cond.interveningIf !== undefined) {
    if (!checkInterveningIf(state, cond.interveningIf, sourceControllerId, sourceObjId, event)) {
      return false;
    }
  }

  return true;
}

/**
 * Collects triggered abilities from newly emitted events without ever
 * double-collecting an already-processed `event.id`.
 */
export function collectTriggersForEvents(
  state: GameState,
  events: readonly GameEvent[],
): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  if (events.length === 0) {
    return { nextState: state, events: [] };
  }

  const processed = new Set<string>(state.processedTriggerEventIds ?? []);
  const newlyProcessed: string[] = [];
  let current = state;
  const emitted: GameEvent[] = [];
  const newTriggers: Trigger[] = [];
  const firedDelayedIds = new Set<string>();

  for (const evt of events) {
    if (processed.has(evt.id)) {
      continue;
    }
    processed.add(evt.id);
    newlyProcessed.push(evt.id);

    // Fire one-shot delayed triggers (CR 603.7) matching StepChanged
    if (evt.type === EventType.StepChanged && (current.delayedTriggers?.length ?? 0) > 0) {
      for (const dt of current.delayedTriggers ?? []) {
        if (firedDelayedIds.has(dt.id)) continue;
        if (dt.triggerStep !== evt.step) continue;
        if (dt.controllerRelation === 'SELF' && evt.playerId !== dt.controllerId) continue;
        if (dt.controllerRelation === 'OPPONENT' && evt.playerId === dt.controllerId) continue;

        firedDelayedIds.add(dt.id);
        const trgAlloc = allocateTriggerId(current);
        current = trgAlloc.nextState;
        const tsAlloc = allocateTimestamp(current);
        current = tsAlloc.nextState;

        const delayedTrigger: Trigger = {
          id: trgAlloc.id,
          abilityId: `delayed_${dt.id}`,
          sourceId: dt.sourceId,
          sourceName: dt.sourceName,
          sourceZone: current.objects[dt.sourceId]?.zone ?? Zone.Battlefield,
          controllerId: dt.controllerId,
          triggerEventId: evt.id,
          condition: { eventType: EventType.StepChanged, step: dt.triggerStep },
          targetSpecs: [],
          effects: dt.effects,
          ...(dt.oracleText !== undefined ? { oracleText: dt.oracleText } : {}),
          createdAtTimestamp: tsAlloc.timestamp,
        };

        newTriggers.push(delayedTrigger);
        const qEvt = appendEvent(current, {
          type: EventType.TriggerQueued,
          playerId: dt.controllerId,
          sourceId: dt.sourceId,
          details: {
            triggerId: delayedTrigger.id,
            abilityId: delayedTrigger.abilityId,
            triggerEventId: evt.id,
            delayed: true,
          },
        });
        current = qEvt.nextState;
        emitted.push(qEvt.event);
      }
    }

    // Scan permanents on the battlefield in deterministic order
    for (const permId of current.battlefield) {
      const perm = current.objects[permId];
      if (!perm || perm.phasedOut) continue;
      const effective = getActiveCardCharacteristics(perm);
      const ctrlId = perm.computed?.controllerId ?? perm.controllerId;

      for (const ab of effective.abilities) {
        if (ab.kind !== AbilityKind.Triggered) continue;
        const allowedZones = ab.activeZones ?? [Zone.Battlefield];
        if (!allowedZones.includes(perm.zone)) continue;

        if (!matchesTriggerEvent(current, ab, perm.id, ctrlId, evt)) {
          continue;
        }

        // Extra guard: never enqueue duplicate (triggerEventId, sourceId, abilityId)
        const alreadyQueued =
          current.pendingTriggers.some(
            (t) =>
              t.triggerEventId === evt.id &&
              t.sourceId === perm.id &&
              t.abilityId === ab.id,
          ) ||
          newTriggers.some(
            (t) =>
              t.triggerEventId === evt.id &&
              t.sourceId === perm.id &&
              t.abilityId === ab.id,
          );
        if (alreadyQueued) {
          continue;
        }

        const trgAlloc = allocateTriggerId(current);
        current = trgAlloc.nextState;
        const tsAlloc = allocateTimestamp(current);
        current = tsAlloc.nextState;

        const trigger: Trigger = {
          id: trgAlloc.id,
          abilityId: ab.id,
          sourceId: perm.id,
          sourceName: effective.name,
          sourceZone: perm.zone,
          controllerId: ctrlId,
          triggerEventId: evt.id,
          condition: ab.condition,
          targetSpecs: ab.targetSpecs,
          ...(ab.modes !== undefined ? { modes: ab.modes } : {}),
          ...(ab.minModes !== undefined ? { minModes: ab.minModes } : {}),
          ...(ab.maxModes !== undefined ? { maxModes: ab.maxModes } : {}),
          effects: ab.effects,
          ...(ab.optional !== undefined ? { optional: ab.optional } : {}),
          ...(current.step === TurnStep.Untap ? { delayedUntilUpkeep: true } : {}),
          createdAtTimestamp: tsAlloc.timestamp,
        };

        newTriggers.push(trigger);
        const qEvt = appendEvent(current, {
          type: EventType.TriggerQueued,
          playerId: ctrlId,
          sourceId: perm.id,
          details: { triggerId: trigger.id, abilityId: ab.id, triggerEventId: evt.id },
        });
        current = qEvt.nextState;
        emitted.push(qEvt.event);
      }
    }
  }

  if (newlyProcessed.length === 0 && newTriggers.length === 0) {
    return { nextState: state, events: [] };
  }

  const remainingDelayed =
    firedDelayedIds.size > 0
      ? (current.delayedTriggers ?? []).filter((dt) => !firedDelayedIds.has(dt.id))
      : current.delayedTriggers;

  const nextState: GameState = {
    ...current,
    pendingTriggers: [...current.pendingTriggers, ...newTriggers],
    ...(remainingDelayed !== undefined ? { delayedTriggers: remainingDelayed } : {}),
    processedTriggerEventIds: [...(current.processedTriggerEventIds ?? []), ...newlyProcessed],
    cleanupRetryNeeded:
      current.cleanupRetryNeeded || (current.step === TurnStep.Cleanup && newTriggers.length > 0),
  };

  return { nextState, events: emitted };
}

function triggerNeedsPlayerChoice(trigger: Trigger): boolean {
  return (
    trigger.targetSpecs.length > 0 ||
    (trigger.modes !== undefined && trigger.modes.length > 0)
  );
}

/**
 * Flushes pending triggers onto the Stack in APNAP order (Rule 603.3b & 101.4).
 * - If a player has 1 trigger with no target/mode choices, pushes it automatically.
 * - If a player has 2+ triggers or any trigger requiring target/mode selection,
 *   suspends with `PendingChoiceKind.OrderTriggers`.
 */
export function flushTriggersToStack(state: GameState): {
  readonly nextState: GameState;
  readonly triggersAdded: number;
  readonly events: readonly GameEvent[];
} {
  if (state.pendingTriggers.length === 0 || state.step === TurnStep.Untap) {
    return { nextState: state, triggersAdded: 0, events: [] };
  }

  const readyTriggers = state.pendingTriggers.filter(
    (t) => !t.delayedUntilUpkeep || state.step !== TurnStep.Untap,
  );
  if (readyTriggers.length === 0) {
    return { nextState: state, triggersAdded: 0, events: [] };
  }

  let current = state;
  const emitted: GameEvent[] = [];
  let triggersAdded = 0;

  const apnap = getAPNAPOrder(current);
  for (const pid of apnap) {
    const playerTriggers = current.pendingTriggers.filter((t) => {
      if (t.controllerId !== pid) return false;
      // Rule 603.3d: drop triggers whose mandatory target specs have zero legal targets
      const hasLegalTargets = t.targetSpecs.every(
        (spec) =>
          spec.minTargets === 0 ||
          getLegalTargets(current, spec, t.sourceId, t.controllerId).length >= spec.minTargets,
      );
      return hasLegalTargets;
    });
    // Prune any un-targetable triggers for this player
    const validIds = new Set(playerTriggers.map((t) => t.id));
    const dropped = current.pendingTriggers.filter(
      (t) => t.controllerId === pid && !validIds.has(t.id),
    );
    if (dropped.length > 0) {
      const droppedIds = new Set(dropped.map((t) => t.id));
      current = {
        ...current,
        pendingTriggers: current.pendingTriggers.filter((t) => !droppedIds.has(t.id)),
      };
    }
    if (playerTriggers.length === 0) {
      continue;
    }

    if (playerTriggers.length > 1 || playerTriggers.some(triggerNeedsPlayerChoice)) {
      const chc = allocateChoiceId(current);
      current = {
        ...chc.nextState,
        pendingChoice: {
          id: chc.id,
          kind: PendingChoiceKind.OrderTriggers,
          playerId: pid,
          triggerIds: playerTriggers.map((t) => t.id),
        },
        priorityPlayerId: null,
      };
      return { nextState: current, triggersAdded, events: emitted };
    }

    // Single choice-free trigger: push automatically
    const trg = playerTriggers[0]!;
    const stkAlloc = allocateStackItemId(current);
    current = stkAlloc.nextState;
    const tsAlloc = allocateTimestamp(current);
    current = tsAlloc.nextState;

    const stackItem: StackItem = {
      id: stkAlloc.id,
      kind: StackItemKind.TriggeredAbility,
      sourceId: trg.sourceId,
      abilityId: trg.abilityId,
      controllerId: trg.controllerId,
      ownerId: current.objects[trg.sourceId]?.ownerId ?? trg.controllerId,
      name: `${trg.sourceName} trigger`,
      chosenModes: [],
      xValue: 0,
      targets: [],
      targetSpecs: trg.targetSpecs,
      effects: trg.effects,
      ...(trg.oracleText !== undefined ? { oracleText: trg.oracleText } : {}),
      isCopy: false,
      ...(trg.condition.interveningIf !== undefined
        ? { interveningIf: trg.condition.interveningIf }
        : {}),
      timestamp: tsAlloc.timestamp,
    };

    current = {
      ...current,
      pendingTriggers: current.pendingTriggers.filter((t) => t.id !== trg.id),
      stack: [...current.stack, stackItem],
      passedPriorityPlayerIds: [],
    };
    triggersAdded += 1;

    const putEvt = appendEvent(current, {
      type: EventType.TriggerPutOnStack,
      playerId: trg.controllerId,
      sourceId: trg.sourceId,
      stackItemId: stackItem.id,
      details: {
        ...buildStackItemDetails(current, stackItem),
        triggerId: trg.id,
        abilityId: trg.abilityId,
      },
    });
    current = putEvt.nextState;
    emitted.push(putEvt.event);
  }

  return { nextState: current, triggersAdded, events: emitted };
}

export function resolveTriggerOrderChoice(
  state: GameState,
  action: Extract<Action, { type: ActionType.OrderTriggers }>,
): EngineResult {
  const choice = state.pendingChoice;
  if (!choice || choice.kind !== PendingChoiceKind.OrderTriggers) {
    return errorResult(state, {
      code: EngineErrorCode.NoPendingChoice,
      message: 'No pending OrderTriggers choice',
    });
  }
  if (choice.playerId !== action.playerId) {
    return errorResult(state, {
      code: EngineErrorCode.NotYourPriority,
      message: `Trigger order choice belongs to "${choice.playerId}"`,
    });
  }

  const expectedIds = new Set(choice.triggerIds);
  const suppliedIds = action.orderedChoices.map((c) => c.triggerId);
  if (
    suppliedIds.length !== choice.triggerIds.length ||
    new Set(suppliedIds).size !== expectedIds.size ||
    !suppliedIds.every((id) => expectedIds.has(id))
  ) {
    return errorResult(state, {
      code: EngineErrorCode.InvalidAction,
      message: 'orderedChoices must include each pending trigger ID exactly once',
    });
  }

  // Validate all targets and divisions BEFORE mutating/pushing anything
  for (const placement of action.orderedChoices) {
    const trg = state.pendingTriggers.find((t) => t.id === placement.triggerId);
    if (!trg) {
      return errorResult(state, {
        code: EngineErrorCode.InvalidAction,
        message: `Pending trigger "${placement.triggerId}" not found`,
      });
    }
    const targets = placement.targets ?? [];
    const targetErr = validateTargetSelection(
      state,
      targets,
      trg.targetSpecs,
      trg.sourceId,
      trg.controllerId,
    );
    if (targetErr) {
      return errorResult(state, targetErr);
    }
    const divErr = validateTargetDivisions(targets, placement.divisions);
    if (divErr) {
      return errorResult(state, divErr);
    }
  }

  let current: GameState = {
    ...state,
    pendingChoice: null,
  };
  const emitted: GameEvent[] = [];

  for (const placement of action.orderedChoices) {
    const trg = current.pendingTriggers.find((t) => t.id === placement.triggerId)!;
    const stkAlloc = allocateStackItemId(current);
    current = stkAlloc.nextState;
    const tsAlloc = allocateTimestamp(current);
    current = tsAlloc.nextState;

    const stackItem: StackItem = {
      id: stkAlloc.id,
      kind: StackItemKind.TriggeredAbility,
      sourceId: trg.sourceId,
      abilityId: trg.abilityId,
      controllerId: trg.controllerId,
      ownerId: current.objects[trg.sourceId]?.ownerId ?? trg.controllerId,
      name: `${trg.sourceName} trigger`,
      chosenModes: placement.chosenModes ?? [],
      xValue: 0,
      targets: placement.targets ?? [],
      targetSpecs: trg.targetSpecs,
      ...(placement.divisions !== undefined ? { divisions: placement.divisions } : {}),
      effects: trg.effects,
      ...(trg.oracleText !== undefined ? { oracleText: trg.oracleText } : {}),
      isCopy: false,
      ...(trg.condition.interveningIf !== undefined
        ? { interveningIf: trg.condition.interveningIf }
        : {}),
      timestamp: tsAlloc.timestamp,
    };

    current = {
      ...current,
      pendingTriggers: current.pendingTriggers.filter((t) => t.id !== trg.id),
      stack: [...current.stack, stackItem],
      passedPriorityPlayerIds: [],
    };

    const putEvt = appendEvent(current, {
      type: EventType.TriggerPutOnStack,
      playerId: trg.controllerId,
      sourceId: trg.sourceId,
      stackItemId: stackItem.id,
      details: {
        ...buildStackItemDetails(current, stackItem),
        triggerId: trg.id,
        abilityId: trg.abilityId,
      },
    });
    current = putEvt.nextState;
    emitted.push(putEvt.event);
  }

  return {
    nextState: current,
    events: emitted,
    errors: [],
  };
}
