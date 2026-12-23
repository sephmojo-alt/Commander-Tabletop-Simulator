/**
 * Commander Tabletop Simulator — Turn, Phase & Step State Machine (Section 3)
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 */

import { emptyAllManaPools } from './mana';
import { allocateChoiceId, allocateEventId, allocateTimestamp } from './rng';
import { getNextLivingPlayerId } from './state';
import {
  ActionType,
  CardType,
  CounterType,
  EffectDuration,
  EngineErrorCode,
  EventType,
  Keyword,
  PendingChoiceKind,
  TurnPhase,
  TurnStep,
  Zone,
  type Action,
  type CardObject,
  type EngineError,
  type EngineResult,
  type GameEvent,
  type GameState,
  type ObjectId,
} from './types';
import { drawCards, moveObjectToZone } from './zones';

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

export function getPhaseForStep(step: TurnStep): TurnPhase {
  switch (step) {
    case TurnStep.Untap:
    case TurnStep.Upkeep:
    case TurnStep.Draw:
      return TurnPhase.Beginning;
    case TurnStep.Main1:
      return TurnPhase.PrecombatMain;
    case TurnStep.BeginningOfCombat:
    case TurnStep.DeclareAttackers:
    case TurnStep.DeclareBlockers:
    case TurnStep.FirstStrikeDamage:
    case TurnStep.CombatDamage:
    case TurnStep.EndOfCombat:
      return TurnPhase.Combat;
    case TurnStep.Main2:
      return TurnPhase.PostcombatMain;
    case TurnStep.EndStep:
    case TurnStep.Cleanup:
      return TurnPhase.Ending;
  }
}

export function getNextStep(state: GameState): TurnStep | 'NEXT_TURN' {
  switch (state.step) {
    case TurnStep.Untap:
      return TurnStep.Upkeep;
    case TurnStep.Upkeep:
      return TurnStep.Draw;
    case TurnStep.Draw:
      return TurnStep.Main1;
    case TurnStep.Main1:
      return TurnStep.BeginningOfCombat;
    case TurnStep.BeginningOfCombat:
      return TurnStep.DeclareAttackers;
    case TurnStep.DeclareAttackers:
      // Rule 508.8: If no creatures are declared as attackers, skip Declare Blockers and Combat Damage
      if (state.combat?.attackersDeclared && state.combat.attackers.length === 0) {
        return TurnStep.EndOfCombat;
      }
      return TurnStep.DeclareBlockers;
    case TurnStep.DeclareBlockers:
      return state.combat?.firstStrikeStepNeeded
        ? TurnStep.FirstStrikeDamage
        : TurnStep.CombatDamage;
    case TurnStep.FirstStrikeDamage:
      return TurnStep.CombatDamage;
    case TurnStep.CombatDamage:
      return TurnStep.EndOfCombat;
    case TurnStep.EndOfCombat:
      return TurnStep.Main2;
    case TurnStep.Main2:
      return TurnStep.EndStep;
    case TurnStep.EndStep:
      return TurnStep.Cleanup;
    case TurnStep.Cleanup:
      return state.cleanupRetryNeeded ? TurnStep.Cleanup : 'NEXT_TURN';
  }
}

export function hasPriorityWindow(state: GameState, step: TurnStep): boolean {
  if (step === TurnStep.Untap) {
    return false;
  }
  if (step === TurnStep.Cleanup) {
    return state.cleanupRetryNeeded;
  }
  return true;
}

export function performTurnBasedActions(state: GameState): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  let current = state;
  const emitted: GameEvent[] = [];
  const activePlayerId = current.activePlayerId;

  switch (current.step) {
    case TurnStep.Untap: {
      const updatedObjects: Record<ObjectId, CardObject> = { ...current.objects };
      const untapEvents: Omit<GameEvent, 'id' | 'timestamp' | 'turnNumber' | 'step'>[] = [];

      for (const id of current.battlefield) {
        const obj = updatedObjects[id];
        if (!obj) continue;
        const controllerId = obj.computed?.controllerId ?? obj.controllerId;
        if (controllerId !== activePlayerId) continue;

        const effective = obj.computed?.effective ?? obj.base;
        let phasedOut = obj.phasedOut;
        if (phasedOut) {
          phasedOut = false;
          untapEvents.push({
            type: EventType.PermanentPhasedIn,
            playerId: activePlayerId,
            objectId: id,
          });
        } else if (effective.keywords.includes(Keyword.Phasing)) {
          phasedOut = true;
          untapEvents.push({
            type: EventType.PermanentPhasedOut,
            playerId: activePlayerId,
            objectId: id,
          });
        }

        const wasTapped = obj.tapped;
        const nextTapped = phasedOut ? obj.tapped : false;
        if (wasTapped && !nextTapped) {
          untapEvents.push({
            type: EventType.PermanentUntapped,
            playerId: activePlayerId,
            objectId: id,
          });
        }

        updatedObjects[id] = {
          ...obj,
          phasedOut,
          tapped: nextTapped,
          summoningSick: false,
        };
      }

      current = { ...current, objects: updatedObjects };
      for (const partial of untapEvents) {
        const res = appendEvent(current, partial);
        current = res.nextState;
        emitted.push(res.event);
      }
      break;
    }

    case TurnStep.Draw: {
      const skipFirstTurnDraw =
        current.turnNumber === 1 &&
        current.activePlayerIndex === 0 &&
        current.config.skipFirstTurnDrawForStartingPlayer;
      if (!skipFirstTurnDraw) {
        const drawn = drawCards(current, activePlayerId, 1);
        current = drawn.nextState;
        emitted.push(...drawn.events);
      }
      break;
    }

    case TurnStep.Main1: {
      // Advance Lore counters on active player's Sagas (Rule 714.3b)
      const updatedObjects: Record<ObjectId, CardObject> = { ...current.objects };
      const loreIds: ObjectId[] = [];

      for (const id of current.battlefield) {
        const obj = updatedObjects[id];
        if (!obj || obj.phasedOut) continue;
        const controllerId = obj.computed?.controllerId ?? obj.controllerId;
        const effective = obj.computed?.effective ?? obj.base;
        if (controllerId === activePlayerId && effective.subtypes.includes('Saga')) {
          const prevLore = obj.counters[CounterType.Lore] ?? 0;
          updatedObjects[id] = {
            ...obj,
            counters: {
              ...obj.counters,
              [CounterType.Lore]: prevLore + 1,
            },
          };
          loreIds.push(id);
        }
      }

      if (loreIds.length > 0) {
        current = { ...current, objects: updatedObjects };
        for (const id of loreIds) {
          const evt = appendEvent(current, {
            type: EventType.CounterAdded,
            playerId: activePlayerId,
            objectId: id,
            amount: 1,
            details: { counterType: CounterType.Lore },
          });
          current = evt.nextState;
          emitted.push(evt.event);
        }
      }
      break;
    }

    case TurnStep.DeclareAttackers: {
      if (current.combat === null) {
        const activeLost = current.players[activePlayerId]?.hasLost === true;
        current = {
          ...current,
          combat: {
            attackersDeclared: activeLost,
            blockersDeclaredBy: [],
            defendersPendingBlockDeclaration: [],
            attackers: [],
            blockers: [],
            firstStrikeStepNeeded: false,
            damageAssignments: [],
          },
        };
      }
      break;
    }

    case TurnStep.Main2: {
      if (current.combat !== null) {
        current = { ...current, combat: null };
      }
      break;
    }

    case TurnStep.Cleanup: {
      // 1) Active player discards down to max hand size (if applicable)
      const activePlayer = current.players[activePlayerId];
      if (
        activePlayer &&
        activePlayer.maxHandSize !== null &&
        activePlayer.hand.length > activePlayer.maxHandSize
      ) {
        const countToDiscard = activePlayer.hand.length - activePlayer.maxHandSize;
        const chc = allocateChoiceId(current);
        current = {
          ...chc.nextState,
          pendingChoice: {
            id: chc.id,
            kind: PendingChoiceKind.DiscardToHandSize,
            playerId: activePlayerId,
            countToDiscard,
          },
        };
      }

      // 2) Simultaneously remove all marked damage and expire "until end of turn" effects
      const updatedObjects: Record<ObjectId, CardObject> = { ...current.objects };
      let damageCleared = false;
      for (const id of current.battlefield) {
        const obj = updatedObjects[id];
        if (!obj) continue;
        if (obj.damageMarked > 0 || obj.deathtouchDamageMarked || obj.exertedTurn !== undefined) {
          updatedObjects[id] = {
            ...obj,
            damageMarked: 0,
            deathtouchDamageMarked: false,
            exertedTurn: undefined,
          };
          damageCleared = true;
        }
      }

      const expiredContinuous = current.continuousEffects.filter(
        (e) => e.duration === EffectDuration.UntilEndOfTurn,
      );
      const remainingContinuous = current.continuousEffects.filter(
        (e) => e.duration !== EffectDuration.UntilEndOfTurn,
      );
      const remainingReplacements = current.replacementEffects.filter(
        (e) => e.duration !== EffectDuration.UntilEndOfTurn,
      );

      current = {
        ...current,
        ...(damageCleared ? { objects: updatedObjects } : {}),
        continuousEffects: remainingContinuous,
        replacementEffects: remainingReplacements,
      };

      for (const expired of expiredContinuous) {
        const evt = appendEvent(current, {
          type: EventType.ContinuousEffectExpired,
          sourceId: expired.sourceId,
          details: { effectId: expired.id },
        });
        current = evt.nextState;
        emitted.push(evt.event);
      }
      break;
    }

    default:
      break;
  }

  return { nextState: current, events: emitted };
}

export function advanceTurn(state: GameState): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  let current = state;
  const emitted: GameEvent[] = [];

  const emptied = emptyAllManaPools(current);
  current = emptied.nextState;
  emitted.push(...emptied.events);

  const turnEnded = appendEvent(current, {
    type: EventType.TurnEnded,
    playerId: current.activePlayerId,
  });
  current = turnEnded.nextState;
  emitted.push(turnEnded.event);

  const nextPlayerId = getNextLivingPlayerId(current, current.activePlayerId);
  if (nextPlayerId === null) {
    const activeAlive = current.players[current.activePlayerId]?.hasLost === false;
    const endedState: GameState = {
      ...current,
      gameOver: true,
      winnerId: activeAlive ? current.activePlayerId : null,
      isDraw: !activeAlive,
      priorityPlayerId: null,
    };
    const gameEnded = appendEvent(endedState, {
      type: EventType.GameEnded,
      ...(endedState.winnerId !== null ? { playerId: endedState.winnerId } : {}),
    });
    emitted.push(gameEnded.event);
    return { nextState: gameEnded.nextState, events: emitted };
  }

  const nextActiveIndex = current.turnOrder.indexOf(nextPlayerId);
  const resetPlayers: Record<string, (typeof current.players)[string]> = {};
  for (const [pid, player] of Object.entries(current.players)) {
    resetPlayers[pid] = {
      ...player,
      lifeGainedThisTurn: 0,
      ...(pid === nextPlayerId ? { landsPlayedThisTurn: 0 } : {}),
    };
  }

  current = {
    ...current,
    turnNumber: current.turnNumber + 1,
    activePlayerIndex: nextActiveIndex,
    activePlayerId: nextPlayerId,
    phase: TurnPhase.Beginning,
    step: TurnStep.Untap,
    priorityPlayerId: null,
    passedPriorityPlayerIds: [],
    cleanupRetryNeeded: false,
    actionsTakenThisStep: 0,
    combat: null,
    players: resetPlayers,
  };

  const turnStarted = appendEvent(current, {
    type: EventType.TurnStarted,
    playerId: nextPlayerId,
  });
  current = turnStarted.nextState;
  emitted.push(turnStarted.event);

  const untapRes = performTurnBasedActions(current);
  current = untapRes.nextState;
  emitted.push(...untapRes.events);

  // Untap has no priority window -> advance immediately into Upkeep
  const upkeepRes = advanceStep(current);
  return {
    nextState: upkeepRes.nextState,
    events: [...emitted, ...upkeepRes.events],
  };
}

export function advanceStep(state: GameState): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  let current = state;
  const emitted: GameEvent[] = [];

  const emptied = emptyAllManaPools(current);
  current = emptied.nextState;
  emitted.push(...emptied.events);

  const prevStep = current.step;
  const prevPhase = current.phase;
  const nextStep = getNextStep(current);

  if (nextStep === 'NEXT_TURN') {
    const nextTurn = advanceTurn(current);
    return {
      nextState: nextTurn.nextState,
      events: [...emitted, ...nextTurn.events],
    };
  }

  const nextPhase = getPhaseForStep(nextStep);
  const leavingCombat = prevPhase === TurnPhase.Combat && nextPhase !== TurnPhase.Combat;

  // Clear cleanupRetryNeeded when starting the retry Cleanup step
  const resetCleanupFlag = prevStep === TurnStep.Cleanup && nextStep === TurnStep.Cleanup;

  current = {
    ...current,
    phase: nextPhase,
    step: nextStep,
    passedPriorityPlayerIds: [],
    actionsTakenThisStep: 0,
    ...(leavingCombat ? { combat: null } : {}),
    ...(resetCleanupFlag ? { cleanupRetryNeeded: false } : {}),
  };

  if (nextPhase !== prevPhase) {
    const phaseEvt = appendEvent(current, {
      type: EventType.PhaseChanged,
      playerId: current.activePlayerId,
      details: { from: prevPhase, to: nextPhase },
    });
    current = phaseEvt.nextState;
    emitted.push(phaseEvt.event);
  }

  const stepEvt = appendEvent(current, {
    type: EventType.StepChanged,
    playerId: current.activePlayerId,
    details: { from: prevStep, to: nextStep },
  });
  current = stepEvt.nextState;
  emitted.push(stepEvt.event);

  const tba = performTurnBasedActions(current);
  current = tba.nextState;
  emitted.push(...tba.events);

  if (current.pendingChoice !== null || current.gameOver) {
    return {
      nextState: { ...current, priorityPlayerId: null },
      events: emitted,
    };
  }

  if (!hasPriorityWindow(current, nextStep)) {
    const continued = advanceStep(current);
    return {
      nextState: continued.nextState,
      events: [...emitted, ...continued.events],
    };
  }

  return {
    nextState: {
      ...current,
      priorityPlayerId: current.activePlayerId,
    },
    events: emitted,
  };
}

export function playLand(
  state: GameState,
  action: Extract<Action, { type: ActionType.PlayLand }>,
): EngineResult {
  if (state.gameOver) {
    return errorResult(state, EngineErrorCode.GameAlreadyOver, 'Game is already over');
  }
  if (state.pendingChoice !== null) {
    return errorResult(
      state,
      EngineErrorCode.PendingChoiceRequired,
      'Must resolve pending choice before playing a land',
    );
  }
  if (state.priorityPlayerId !== action.playerId || state.activePlayerId !== action.playerId) {
    return errorResult(
      state,
      EngineErrorCode.NotYourPriority,
      'Only the active player with priority may play a land',
    );
  }
  if (state.step !== TurnStep.Main1 && state.step !== TurnStep.Main2) {
    return errorResult(
      state,
      EngineErrorCode.IllegalTiming,
      'Lands may only be played during a main phase',
    );
  }
  if (state.stack.length > 0) {
    return errorResult(
      state,
      EngineErrorCode.IllegalTiming,
      'Lands may only be played while the stack is empty',
    );
  }

  const player = state.players[action.playerId];
  if (!player) {
    return errorResult(state, EngineErrorCode.PlayerNotFound, 'Player not found');
  }
  if (player.landsPlayedThisTurn >= player.maxLandsPerTurn) {
    return errorResult(
      state,
      EngineErrorCode.LandLimitReached,
      'Maximum number of lands already played this turn',
    );
  }

  const card = state.objects[action.objectId];
  if (!card || card.zone !== Zone.Hand || card.ownerId !== action.playerId) {
    return errorResult(
      state,
      EngineErrorCode.InvalidZone,
      'Land must be in your hand to play it',
    );
  }

  const effective = card.computed?.effective ?? card.base;
  if (!effective.cardTypes.includes(CardType.Land)) {
    return errorResult(state, EngineErrorCode.InvalidAction, 'Selected card is not a land');
  }

  const moved = moveObjectToZone(state, action.objectId, Zone.Battlefield, {
    controllerId: action.playerId,
  });

  const updatedPlayer = moved.nextState.players[action.playerId]!;
  let current: GameState = {
    ...moved.nextState,
    passedPriorityPlayerIds: [],
    players: {
      ...moved.nextState.players,
      [action.playerId]: {
        ...updatedPlayer,
        landsPlayedThisTurn: updatedPlayer.landsPlayedThisTurn + 1,
      },
    },
  };

  const evt = appendEvent(current, {
    type: EventType.LandPlayed,
    playerId: action.playerId,
    objectId: moved.newObjectId,
    fromZone: Zone.Hand,
    toZone: Zone.Battlefield,
  });
  current = evt.nextState;

  return {
    nextState: current,
    events: [...moved.events, evt.event],
    errors: [],
  };
}
