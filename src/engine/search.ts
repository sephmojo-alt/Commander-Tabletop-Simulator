/**
 * Commander Tabletop Simulator — Library Search (EXECUTE_SEARCH), Scry & Surveil
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 */

import { allocateEventId, allocateTimestamp } from './rng';
import {
  ActionType,
  EngineErrorCode,
  EventType,
  PendingChoiceKind,
  Zone,
  type Action,
  type CardObject,
  type EngineError,
  type EngineResult,
  type GameEvent,
  type GameState,
  type ObjectFilter,
  type ObjectId,
  type PlayerId,
} from './types';
import { moveObjectToZone, shuffleLibrary } from './zones';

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

function errorResult(state: GameState, code: EngineErrorCode, message: string): EngineResult {
  const err: EngineError = { code, message };
  return { nextState: state, events: [], errors: [err] };
}

export function matchesObjectFilter(
  state: GameState,
  object: CardObject,
  filter?: ObjectFilter,
  contextControllerId?: PlayerId,
  sourceId?: ObjectId,
): boolean {
  if (!filter) {
    return true;
  }

  const effective =
    object.computed?.effective ??
    (object.isTransformed && object.backFace ? object.backFace : object.base);
  const controllerId = object.computed?.controllerId ?? object.controllerId;

  if (filter.objectIds !== undefined && !filter.objectIds.includes(object.id)) {
    return false;
  }
  if (filter.zones !== undefined && !filter.zones.includes(object.zone)) {
    return false;
  }
  if (
    filter.cardTypes !== undefined &&
    !filter.cardTypes.some((t) => effective.cardTypes.includes(t))
  ) {
    return false;
  }
  if (
    filter.excludeCardTypes !== undefined &&
    filter.excludeCardTypes.some((t) => effective.cardTypes.includes(t))
  ) {
    return false;
  }
  if (
    filter.supertypes !== undefined &&
    !filter.supertypes.every((st) => effective.supertypes.includes(st))
  ) {
    return false;
  }
  if (
    filter.excludeSupertypes !== undefined &&
    filter.excludeSupertypes.some((st) => effective.supertypes.includes(st))
  ) {
    return false;
  }
  if (
    filter.subtypes !== undefined &&
    !filter.subtypes.some((st) => effective.subtypes.includes(st))
  ) {
    return false;
  }
  if (
    filter.excludeSubtypes !== undefined &&
    filter.excludeSubtypes.some((st) => effective.subtypes.includes(st))
  ) {
    return false;
  }
  if (
    filter.colors !== undefined &&
    !filter.colors.some((c) => effective.colors.includes(c))
  ) {
    return false;
  }
  if (filter.controllerRelation === 'SELF' && contextControllerId !== undefined) {
    if (controllerId !== contextControllerId) return false;
  }
  if (filter.controllerRelation === 'OPPONENT' && contextControllerId !== undefined) {
    if (controllerId === contextControllerId) return false;
  }
  if (filter.controllerId !== undefined && controllerId !== filter.controllerId) {
    return false;
  }
  if (filter.ownerId !== undefined && object.ownerId !== filter.ownerId) {
    return false;
  }
  if (filter.isToken !== undefined && object.isToken !== filter.isToken) {
    return false;
  }
  if (filter.isCommander !== undefined && object.isCommander !== filter.isCommander) {
    return false;
  }
  if (filter.tapped !== undefined && object.tapped !== filter.tapped) {
    return false;
  }
  if (filter.maxManaValue !== undefined && effective.manaValue > filter.maxManaValue) {
    return false;
  }
  if (filter.minPower !== undefined) {
    if (effective.power === null || effective.power < filter.minPower) return false;
  }
  if (filter.maxPower !== undefined) {
    if (effective.power === null || effective.power > filter.maxPower) return false;
  }
  if (filter.excludeSource === true && sourceId !== undefined && object.id === sourceId) {
    return false;
  }
  if (filter.onlySource === true && (sourceId === undefined || object.id !== sourceId)) {
    return false;
  }
  if (filter.controllerMinLife !== undefined && contextControllerId !== undefined) {
    const ctrlPlayer = state.players[contextControllerId];
    if (!ctrlPlayer || ctrlPlayer.life < filter.controllerMinLife) {
      return false;
    }
  }
  if (filter.attachedToSource === true && sourceId !== undefined) {
    const sourceObj = state.objects[sourceId];
    if (!sourceObj || sourceObj.attachedTo !== object.id) {
      return false;
    }
  }
  if (filter.isAttacking !== undefined) {
    const isAttacking =
      state.combat?.attackers.some((a) => a.attackerId === object.id) ?? false;
    if (isAttacking !== filter.isAttacking) return false;
  }
  if (filter.isBlocking !== undefined) {
    const isBlocking =
      state.combat?.blockers.some((b) => b.blockerId === object.id) ?? false;
    if (isBlocking !== filter.isBlocking) return false;
  }
  if (filter.nameEquals !== undefined && effective.name !== filter.nameEquals) {
    return false;
  }

  return true;
}

export function getMatchingLibraryCards(
  state: GameState,
  libraryOwnerId: PlayerId,
  filter?: ObjectFilter,
): readonly ObjectId[] {
  const player = state.players[libraryOwnerId];
  if (!player) {
    return [];
  }
  return player.library.filter((id) => {
    const obj = state.objects[id];
    return obj !== undefined && matchesObjectFilter(state, obj, filter, libraryOwnerId);
  });
}

export function executeSearch(
  state: GameState,
  action: Extract<Action, { type: ActionType.ExecuteSearch }>,
): EngineResult {
  const choice = state.pendingChoice;
  if (!choice || choice.kind !== PendingChoiceKind.SearchLibrary) {
    return errorResult(state, EngineErrorCode.NoPendingChoice, 'No pending library search choice');
  }
  if (choice.playerId !== action.playerId) {
    return errorResult(
      state,
      EngineErrorCode.NotYourPriority,
      `Search choice belongs to player "${choice.playerId}"`,
    );
  }

  const targetOwner = state.players[choice.targetLibraryOwnerId];
  if (!targetOwner) {
    return errorResult(
      state,
      EngineErrorCode.PlayerNotFound,
      `Library owner "${choice.targetLibraryOwnerId}" not found`,
    );
  }

  const selected = action.selectedObjectIds;
  if (selected.length > choice.maxSelect) {
    return errorResult(
      state,
      EngineErrorCode.InvalidAction,
      `Cannot select more than ${choice.maxSelect} card(s)`,
    );
  }
  if (new Set(selected).size !== selected.length) {
    return errorResult(
      state,
      EngineErrorCode.InvalidAction,
      'Duplicate card IDs in library search selection',
    );
  }

  for (const id of selected) {
    if (!targetOwner.library.includes(id)) {
      return errorResult(
        state,
        EngineErrorCode.InvalidZone,
        `Card "${id}" is not in "${choice.targetLibraryOwnerId}"'s library`,
      );
    }
    const obj = state.objects[id];
    if (!obj || !matchesObjectFilter(state, obj, choice.filter, action.playerId)) {
      return errorResult(
        state,
        EngineErrorCode.InvalidAction,
        `Selected card "${id}" does not match search criteria`,
      );
    }
  }

  let current: GameState = { ...state, pendingChoice: null };
  const emitted: GameEvent[] = [];

  if (choice.revealIfFiltered && choice.filter !== undefined) {
    for (const id of selected) {
      const revealed = appendEvent(current, {
        type: EventType.CardRevealed,
        playerId: action.playerId,
        objectId: id,
        fromZone: Zone.Library,
      });
      current = revealed.nextState;
      emitted.push(revealed.event);
    }
  }

  const movedIds: ObjectId[] = [];
  for (const id of selected) {
    const moved = moveObjectToZone(current, id, choice.destination, {
      ...(choice.destinationPosition !== undefined ? { position: choice.destinationPosition } : {}),
      controllerId: action.playerId,
      ...(choice.tapped !== undefined ? { tapped: choice.tapped } : {}),
    });
    current = moved.nextState;
    movedIds.push(moved.newObjectId);
    emitted.push(...moved.events);
  }

  const shuffled = shuffleLibrary(current, choice.targetLibraryOwnerId);
  current = shuffled.nextState;
  emitted.push(...shuffled.events);

  const searchDone = appendEvent(current, {
    type: EventType.SearchExecuted,
    playerId: action.playerId,
    toZone: choice.destination,
    details: {
      targetLibraryOwnerId: choice.targetLibraryOwnerId,
      selectedCount: movedIds.length,
      failedToFind: movedIds.length === 0,
    },
  });
  current = searchDone.nextState;
  emitted.push(searchDone.event);

  return {
    nextState: current,
    events: emitted,
    errors: [],
  };
}

export function resolveScryOrSurveil(
  state: GameState,
  action: Extract<Action, { type: ActionType.ResolveScryOrSurveil }>,
): EngineResult {
  const choice = state.pendingChoice;
  if (!choice || choice.kind !== PendingChoiceKind.ScryOrSurveil) {
    return errorResult(state, EngineErrorCode.NoPendingChoice, 'No pending Scry/Surveil choice');
  }
  if (choice.playerId !== action.playerId) {
    return errorResult(
      state,
      EngineErrorCode.NotYourPriority,
      `Scry/Surveil choice belongs to player "${choice.playerId}"`,
    );
  }

  const player = state.players[action.playerId];
  if (!player) {
    return errorResult(state, EngineErrorCode.PlayerNotFound, 'Player not found');
  }

  const combined = [...action.keepOnTopIds, ...action.moveAwayIds];
  const expectedSet = new Set(choice.objectIds);
  const combinedSet = new Set(combined);

  if (
    combined.length !== choice.objectIds.length ||
    combinedSet.size !== expectedSet.size ||
    !combined.every((id) => expectedSet.has(id))
  ) {
    return errorResult(
      state,
      EngineErrorCode.InvalidAction,
      'keepOnTopIds and moveAwayIds must form an exact partition of the looked-at cards',
    );
  }

  let current: GameState = { ...state, pendingChoice: null };
  const emitted: GameEvent[] = [];

  // Remaining library cards excluding the looked-at cards
  const restOfLibrary = player.library.filter((id) => !expectedSet.has(id));

  if (choice.mode === 'SCRY') {
    const updatedLibrary = [...action.keepOnTopIds, ...restOfLibrary, ...action.moveAwayIds];
    current = {
      ...current,
      players: {
        ...current.players,
        [action.playerId]: {
          ...player,
          library: updatedLibrary,
        },
      },
    };
  } else {
    // SURVEIL: keepOnTopIds stay on top, moveAwayIds go to Graveyard
    const updatedLibrary = [...action.keepOnTopIds, ...restOfLibrary];
    current = {
      ...current,
      players: {
        ...current.players,
        [action.playerId]: {
          ...player,
          library: updatedLibrary,
        },
      },
    };

    // Restore moveAwayIds briefly or move them directly via moveObjectToZone:
    // Re-attach them at library end before moving so moveObjectToZone removes cleanly
    current = {
      ...current,
      players: {
        ...current.players,
        [action.playerId]: {
          ...current.players[action.playerId]!,
          library: [...current.players[action.playerId]!.library, ...action.moveAwayIds],
        },
      },
    };

    for (const id of action.moveAwayIds) {
      const moved = moveObjectToZone(current, id, Zone.Graveyard, { position: 'TOP' });
      current = moved.nextState;
      emitted.push(...moved.events);
    }
  }

  return {
    nextState: current,
    events: emitted,
    errors: [],
  };
}
