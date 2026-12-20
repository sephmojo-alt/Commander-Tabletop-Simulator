/**
 * Commander Tabletop Simulator — Zone Transitions, Visibility & Rule 400.7
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 * Never mutates input GameState or nested arrays/records.
 */

import {
  resolveEnteringBattlefieldReplacement,
  resolveZoneChangeReplacement,
} from './replacements';
import {
  allocateEffectId,
  allocateEventId,
  allocateObjectId,
  allocateTimestamp,
  shuffleArray,
} from './rng';
import {
  AbilityKind,
  EffectDuration,
  EventType,
  Zone,
  ZoneVisibility,
  type CardObject,
  type ContinuousEffect,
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
    readonly isTransformed?: boolean;
    readonly readAheadChapter?: number;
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

  // CR 614: Apply active zone-change replacement effects before moving the object
  const repl = resolveZoneChangeReplacement(state, oldObj, fromZone, destination);
  const finalDestination = repl.destination;

  let current = removeFromZoneContainer(state, objectId, oldObj.ownerId, fromZone);

  // Clean up WhileOnBattlefield continuous & replacement effects if leaving the battlefield
  if (fromZone === Zone.Battlefield && finalDestination !== Zone.Battlefield) {
    const nextContinuous = current.continuousEffects.filter(
      (e) => !(e.sourceId === objectId && e.duration === EffectDuration.WhileOnBattlefield),
    );
    const nextReplacements = current.replacementEffects.filter(
      (e) => !(e.sourceId === objectId && e.duration === EffectDuration.WhileOnBattlefield),
    );
    if (
      nextContinuous.length !== current.continuousEffects.length ||
      nextReplacements.length !== current.replacementEffects.length
    ) {
      current = {
        ...current,
        continuousEffects: nextContinuous,
        replacementEffects: nextReplacements,
      };
    }
  }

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

  const baseEnteringObj: CardObject = {
    id: newObjectId,
    cardInstanceKey: oldObj.cardInstanceKey,
    cardDefId: oldObj.cardDefId,
    ownerId: oldObj.ownerId,
    controllerId: options?.controllerId ?? oldObj.ownerId,
    zone: finalDestination,
    base: oldObj.base,
    ...(oldObj.backFace !== undefined ? { backFace: oldObj.backFace } : {}),
    isTransformed: Boolean(options?.isTransformed && oldObj.backFace !== undefined),
    isToken: oldObj.isToken,
    isEmblem: oldObj.isEmblem,
    isCommander: oldObj.isCommander,
    tapped: false,
    flipped: false,
    faceDown: options?.faceDown ?? false,
    phasedOut: false,
    summoningSick: finalDestination === Zone.Battlefield,
    damageMarked: 0,
    deathtouchDamageMarked: false,
    counters: {},
    attachedTo: null,
    attachments: [],
    linkedExileIds: [],
    revealedTo: [],
    timestamp: tsAlloc.timestamp,
    enteredBattlefieldTurn: finalDestination === Zone.Battlefield ? current.turnNumber : null,
  };

  const etbRepl =
    finalDestination === Zone.Battlefield
      ? resolveEnteringBattlefieldReplacement(current, baseEnteringObj, {
          ...(options?.readAheadChapter !== undefined
            ? { readAheadChapter: options.readAheadChapter }
            : {}),
        })
      : undefined;

  const activeFaceForEtb =
    baseEnteringObj.isTransformed && baseEnteringObj.backFace
      ? baseEnteringObj.backFace
      : baseEnteringObj.base;

  const newObj: CardObject = {
    ...baseEnteringObj,
    tapped:
      finalDestination === Zone.Battlefield
        ? (options?.tapped ??
          (Boolean(etbRepl?.entersTapped) ||
            (/\benters\s+tapped\b/i.test(activeFaceForEtb.oracleText) &&
              !/\bunless\b/i.test(activeFaceForEtb.oracleText))))
        : false,
    counters: etbRepl ? etbRepl.initialCounters : {},
    ...(etbRepl?.readAheadChapterChosen !== undefined
      ? {
          readAheadEnteredTurn: current.turnNumber,
          readAheadChapterChosen: etbRepl.readAheadChapterChosen,
        }
      : {}),
  };

  remainingObjects[newObjectId] = newObj;
  current = {
    ...current,
    objects: remainingObjects,
  };

  current = insertIntoZoneContainer(current, newObjectId, newObj.ownerId, finalDestination, position);

  const emitted: GameEvent[] = [];

  for (const effectId of [...repl.appliedEffectIds, ...(etbRepl?.appliedEffectIds ?? [])]) {
    const replEvt = appendEvent(current, {
      type: EventType.ReplacementApplied,
      playerId: newObj.ownerId,
      objectId: newObjectId,
      fromZone,
      toZone: finalDestination,
      details: {
        effectId,
        originalDestination: destination,
        replacedDestination: finalDestination,
      },
    });
    current = replEvt.nextState;
    emitted.push(replEvt.event);
  }

  const zoneChanged = appendEvent(current, {
    type: EventType.ZoneChanged,
    playerId: newObj.ownerId,
    objectId: newObjectId,
    fromZone,
    toZone: finalDestination,
    details: { previousObjectId: objectId, cardInstanceKey: newObj.cardInstanceKey },
  });
  current = zoneChanged.nextState;
  emitted.push(zoneChanged.event);

  if (fromZone === Zone.Battlefield && finalDestination !== Zone.Battlefield) {
    const leftBf = appendEvent(current, {
      type: EventType.LeavesBattlefield,
      playerId: oldObj.controllerId,
      objectId: newObjectId,
      fromZone,
      toZone: finalDestination,
      details: { previousObjectId: objectId },
    });
    current = leftBf.nextState;
    emitted.push(leftBf.event);
  }

  if (fromZone === Zone.Battlefield && finalDestination === Zone.Graveyard) {
    const died = appendEvent(current, {
      type: EventType.Died,
      playerId: oldObj.controllerId,
      objectId: newObjectId,
      fromZone,
      toZone: finalDestination,
      details: { previousObjectId: objectId },
    });
    current = died.nextState;
    emitted.push(died.event);
  }

  if (finalDestination === Zone.Battlefield && fromZone !== Zone.Battlefield) {
    // Materialize WhileOnBattlefield static continuous effects (e.g., Blood Moon, Anthems)
    const addedEffects: ContinuousEffect[] = [];
    for (const ab of activeFaceForEtb.abilities) {
      if (ab.kind !== AbilityKind.Static || !ab.continuousEffects?.length) continue;
      for (const tmpl of ab.continuousEffects) {
        const effAlloc = allocateEffectId(current);
        current = effAlloc.nextState;
        addedEffects.push({
          ...tmpl,
          id: effAlloc.id,
          sourceId: newObjectId,
          controllerId: newObj.controllerId,
          sourceAbilityId: ab.id,
          timestamp: newObj.timestamp,
        });
      }
    }
    if (addedEffects.length > 0) {
      current = {
        ...current,
        continuousEffects: [...current.continuousEffects, ...addedEffects],
      };
      for (const eff of addedEffects) {
        const effEvt = appendEvent(current, {
          type: EventType.ContinuousEffectAdded,
          playerId: newObj.controllerId,
          sourceId: newObjectId,
          details: { effectId: eff.id, layer: eff.layer },
        });
        current = effEvt.nextState;
        emitted.push(effEvt.event);
      }
    }

    const etb = appendEvent(current, {
      type: EventType.EntersBattlefield,
      playerId: newObj.controllerId,
      objectId: newObjectId,
      fromZone,
      toZone: finalDestination,
    });
    current = etb.nextState;
    emitted.push(etb.event);

    if (etbRepl) {
      for (const [counterType, amt] of Object.entries(etbRepl.initialCounters)) {
        if (amt <= 0) continue;
        const ctrEvt = appendEvent(current, {
          type: EventType.CounterAdded,
          playerId: newObj.controllerId,
          objectId: newObjectId,
          amount: amt,
          details: {
            counterType,
            previousCount: 0,
            newCount: amt,
            ...(etbRepl.readAheadChapterChosen !== undefined && counterType === 'LORE'
              ? { readAhead: true, readAheadChapter: etbRepl.readAheadChapterChosen }
              : {}),
          },
        });
        current = ctrEvt.nextState;
        emitted.push(ctrEvt.event);
      }
    }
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

    if (!current.objects[topCardId]) {
      current = {
        ...current,
        players: {
          ...current.players,
          [playerId]: {
            ...player,
            library: player.library.filter((id) => id !== topCardId),
          },
        },
      };
      continue;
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

    if (!current.objects[topCardId]) {
      current = {
        ...current,
        players: {
          ...current.players,
          [playerId]: {
            ...player,
            library: player.library.filter((id) => id !== topCardId),
          },
        },
      };
      continue;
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
