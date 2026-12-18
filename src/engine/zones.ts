/**
 * Commander Tabletop Simulator — Zone Transitions, Visibility & Rule 400.7
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 * Never mutates input GameState or nested arrays/records.
 */

import { allocateEventId, allocateObjectId, allocateTimestamp, shuffleArray } from './rng';
import {
  EventType,
  Zone,
  ZoneVisibility,
  type CardObject,
  type GameEvent,
  type GameState,
  type ObjectId,
  type PlayerId,
  type ZoneMetadata,
} from './types';

export const ZONE_METADATA: Readonly<Record<Zone, ZoneMetadata>> = {
  [Zone.Library]: { zone: Zone.Library, ordered: true, defaultVisibility: ZoneVisibility.Hidden },
  [Zone.Hand]: { zone: Zone.Hand, ordered: false, defaultVisibility: ZoneVisibility.OwnerOnly },
  [Zone.Battlefield]: { zone: Zone.Battlefield, ordered: false, defaultVisibility: ZoneVisibility.Public },
  [Zone.Graveyard]: { zone: Zone.Graveyard, ordered: true, defaultVisibility: ZoneVisibility.Public },
  [Zone.Exile]: { zone: Zone.Exile, ordered: false, defaultVisibility: ZoneVisibility.Public },
  [Zone.Command]: { zone: Zone.Command, ordered: false, defaultVisibility: ZoneVisibility.Public },
  [Zone.Stack]: { zone: Zone.Stack, ordered: true, defaultVisibility: ZoneVisibility.Public },
};

export function canPlayerSeeObject(
  state: GameState,
  objectId: ObjectId,
  viewerId: PlayerId,
): boolean {
  const obj = state.objects[objectId];
  if (!obj) {
    return false;
  }
  if (obj.revealedTo === 'ALL' || obj.revealedTo.includes(viewerId)) {
    return true;
  }
  switch (obj.zone) {
    case Zone.Library:
      return false;
    case Zone.Hand:
      return obj.ownerId === viewerId;
    case Zone.Exile:
      return !obj.faceDown;
    case Zone.Battlefield:
    case Zone.Graveyard:
    case Zone.Command:
    case Zone.Stack:
      return true;
  }
}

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

function removeFromZoneContainer(
  state: GameState,
  objectId: ObjectId,
  ownerId: PlayerId,
  zone: Zone,
): GameState {
  const owner = state.players[ownerId];
  switch (zone) {
    case Zone.Library:
      if (!owner) return state;
      return {
        ...state,
        players: {
          ...state.players,
          [ownerId]: {
            ...owner,
            library: owner.library.filter((id) => id !== objectId),
          },
        },
      };
    case Zone.Hand:
      if (!owner) return state;
      return {
        ...state,
        players: {
          ...state.players,
          [ownerId]: {
            ...owner,
            hand: owner.hand.filter((id) => id !== objectId),
          },
        },
      };
    case Zone.Graveyard:
      if (!owner) return state;
      return {
        ...state,
        players: {
          ...state.players,
          [ownerId]: {
            ...owner,
            graveyard: owner.graveyard.filter((id) => id !== objectId),
          },
        },
      };
    case Zone.Battlefield:
      return {
        ...state,
        battlefield: state.battlefield.filter((id) => id !== objectId),
      };
    case Zone.Exile:
      return {
        ...state,
        exile: state.exile.filter((id) => id !== objectId),
      };
    case Zone.Command:
      return {
        ...state,
        command: state.command.filter((id) => id !== objectId),
      };
    case Zone.Stack:
      return state;
  }
}

function insertIntoZoneContainer(
  state: GameState,
  objectId: ObjectId,
  ownerId: PlayerId,
  zone: Zone,
  position: 'TOP' | 'BOTTOM',
): GameState {
  const owner = state.players[ownerId];
  switch (zone) {
    case Zone.Library:
      if (!owner) return state;
      return {
        ...state,
        players: {
          ...state.players,
          [ownerId]: {
            ...owner,
            library: position === 'BOTTOM' ? [...owner.library, objectId] : [objectId, ...owner.library],
          },
        },
      };
    case Zone.Hand:
      if (!owner) return state;
      return {
        ...state,
        players: {
          ...state.players,
          [ownerId]: {
            ...owner,
            hand: [...owner.hand, objectId],
          },
        },
      };
    case Zone.Graveyard:
      if (!owner) return state;
      return {
        ...state,
        players: {
          ...state.players,
          [ownerId]: {
            ...owner,
            graveyard: position === 'BOTTOM' ? [...owner.graveyard, objectId] : [objectId, ...owner.graveyard],
          },
        },
      };
    case Zone.Battlefield:
      return {
        ...state,
        battlefield: [...state.battlefield, objectId],
      };
    case Zone.Exile:
      return {
        ...state,
        exile: [...state.exile, objectId],
      };
    case Zone.Command:
      return {
        ...state,
        command: [...state.command, objectId],
      };
    case Zone.Stack:
      return state;
  }
}

export function moveObjectToZone(
  state: GameState,
  objectId: ObjectId,
  destination: Zone,
  options?: {
    readonly position?: 'TOP' | 'BOTTOM';
    readonly controllerId?: PlayerId;
    readonly tapped?: boolean;
    readonly faceDown?: boolean;
  },
): {
  readonly nextState: GameState;
  readonly newObjectId: ObjectId;
  readonly events: readonly GameEvent[];
} {
  const oldObj = state.objects[objectId];
  if (!oldObj) {
    throw new Error(`Object "${objectId}" not found in GameState`);
  }

  const fromZone = oldObj.zone;
  const position = options?.position ?? 'TOP';

  let current = removeFromZoneContainer(state, objectId, oldObj.ownerId, fromZone);

  // Detach from any host permanent if leaving the battlefield
  const remainingObjects: Record<ObjectId, CardObject> = {};
  for (const [key, val] of Object.entries(current.objects)) {
    if (key === objectId) continue;
    if (val.id === oldObj.attachedTo) {
      remainingObjects[key] = {
        ...val,
        attachments: val.attachments.filter((aid) => aid !== objectId),
      };
    } else if (val.attachedTo === objectId) {
      remainingObjects[key] = {
        ...val,
        attachedTo: null,
      };
    } else {
      remainingObjects[key] = val;
    }
  }

  const objAlloc = allocateObjectId(current);
  current = objAlloc.nextState;
  const tsAlloc = allocateTimestamp(current);
  current = tsAlloc.nextState;
  const newObjectId = objAlloc.id;

  const newObj: CardObject = {
    id: newObjectId,
    cardInstanceKey: oldObj.cardInstanceKey,
    cardDefId: oldObj.cardDefId,
    ownerId: oldObj.ownerId,
    controllerId: options?.controllerId ?? oldObj.ownerId,
    zone: destination,
    base: oldObj.base,
    ...(oldObj.backFace !== undefined ? { backFace: oldObj.backFace } : {}),
    isTransformed: false,
    isToken: oldObj.isToken,
    isEmblem: oldObj.isEmblem,
    isCommander: oldObj.isCommander,
    tapped: destination === Zone.Battlefield ? (options?.tapped ?? false) : false,
    flipped: false,
    faceDown: options?.faceDown ?? false,
    phasedOut: false,
    summoningSick: destination === Zone.Battlefield,
    damageMarked: 0,
    deathtouchDamageMarked: false,
    counters: {},
    attachedTo: null,
    attachments: [],
    linkedExileIds: [],
    revealedTo: [],
    timestamp: tsAlloc.timestamp,
    enteredBattlefieldTurn: destination === Zone.Battlefield ? current.turnNumber : null,
  };

  remainingObjects[newObjectId] = newObj;
  current = {
    ...current,
    objects: remainingObjects,
  };

  current = insertIntoZoneContainer(current, newObjectId, newObj.ownerId, destination, position);

  const emitted: GameEvent[] = [];

  const zoneChanged = appendEvent(current, {
    type: EventType.ZoneChanged,
    playerId: newObj.ownerId,
    objectId: newObjectId,
    fromZone,
    toZone: destination,
    details: { previousObjectId: objectId, cardInstanceKey: newObj.cardInstanceKey },
  });
  current = zoneChanged.nextState;
  emitted.push(zoneChanged.event);

  if (fromZone === Zone.Battlefield && destination !== Zone.Battlefield) {
    const leftBf = appendEvent(current, {
      type: EventType.LeavesBattlefield,
      playerId: oldObj.controllerId,
      objectId: newObjectId,
      fromZone,
      toZone: destination,
      details: { previousObjectId: objectId },
    });
    current = leftBf.nextState;
    emitted.push(leftBf.event);
  }

  if (fromZone === Zone.Battlefield && destination === Zone.Graveyard) {
    const died = appendEvent(current, {
      type: EventType.Died,
      playerId: oldObj.controllerId,
      objectId: newObjectId,
      fromZone,
      toZone: destination,
      details: { previousObjectId: objectId },
    });
    current = died.nextState;
    emitted.push(died.event);
  }

  if (destination === Zone.Battlefield && fromZone !== Zone.Battlefield) {
    const etb = appendEvent(current, {
      type: EventType.EntersBattlefield,
      playerId: newObj.controllerId,
      objectId: newObjectId,
      fromZone,
      toZone: destination,
    });
    current = etb.nextState;
    emitted.push(etb.event);
  }

  return {
    nextState: current,
    newObjectId,
    events: emitted,
  };
}

export function drawCards(
  state: GameState,
  playerId: PlayerId,
  count: number,
): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  let current = state;
  const emitted: GameEvent[] = [];

  for (let i = 0; i < count; i += 1) {
    const player = current.players[playerId];
    if (!player) {
      break;
    }
    const topCardId = player.library[0];
    if (topCardId === undefined) {
      current = {
        ...current,
        players: {
          ...current.players,
          [playerId]: {
            ...player,
            hasDrawnFromEmptyLibrary: true,
          },
        },
      };
      break;
    }

    const moved = moveObjectToZone(current, topCardId, Zone.Hand);
    current = moved.nextState;
    emitted.push(...moved.events);

    const drawn = appendEvent(current, {
      type: EventType.CardDrawn,
      playerId,
      objectId: moved.newObjectId,
      fromZone: Zone.Library,
      toZone: Zone.Hand,
    });
    current = drawn.nextState;
    emitted.push(drawn.event);
  }

  return { nextState: current, events: emitted };
}

export function millCards(
  state: GameState,
  playerId: PlayerId,
  count: number,
): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  let current = state;
  const emitted: GameEvent[] = [];

  for (let i = 0; i < count; i += 1) {
    const player = current.players[playerId];
    const topCardId = player?.library[0];
    if (!player || topCardId === undefined) {
      break;
    }

    const moved = moveObjectToZone(current, topCardId, Zone.Graveyard, { position: 'TOP' });
    current = moved.nextState;
    emitted.push(...moved.events);

    const milled = appendEvent(current, {
      type: EventType.CardMilled,
      playerId,
      objectId: moved.newObjectId,
      fromZone: Zone.Library,
      toZone: Zone.Graveyard,
    });
    current = milled.nextState;
    emitted.push(milled.event);
  }

  return { nextState: current, events: emitted };
}

export function discardCard(
  state: GameState,
  playerId: PlayerId,
  objectId: ObjectId,
): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  const obj = state.objects[objectId];
  if (!obj || obj.zone !== Zone.Hand || obj.ownerId !== playerId) {
    throw new Error(`Card "${objectId}" is not in player "${playerId}"'s hand`);
  }

  const moved = moveObjectToZone(state, objectId, Zone.Graveyard, { position: 'TOP' });
  const discarded = appendEvent(moved.nextState, {
    type: EventType.CardDiscarded,
    playerId,
    objectId: moved.newObjectId,
    fromZone: Zone.Hand,
    toZone: Zone.Graveyard,
  });

  return {
    nextState: discarded.nextState,
    events: [...moved.events, discarded.event],
  };
}

export function shuffleLibrary(
  state: GameState,
  playerId: PlayerId,
): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  const player = state.players[playerId];
  if (!player) {
    throw new Error(`Player "${playerId}" not found`);
  }

  const shuffled = shuffleArray(player.library, state.rng);
  const updated: GameState = {
    ...state,
    rng: shuffled.nextRng,
    players: {
      ...state.players,
      [playerId]: {
        ...player,
        library: shuffled.items,
      },
    },
  };

  const evt = appendEvent(updated, {
    type: EventType.Shuffled,
    playerId,
  });

  return {
    nextState: evt.nextState,
    events: [evt.event],
  };
}
