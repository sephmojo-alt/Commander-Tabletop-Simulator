/**
 * Commander Tabletop Simulator — Casting Spells & Activating Abilities (Rule 601 & 602)
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 */

import { calculateTotalCost, payManaCostForContext } from './mana';
import { allocateEventId, allocateStackItemId, allocateTimestamp } from './rng';
import { buildStackItemDetails } from './stack';
import { getActiveCardCharacteristics } from './state';
import { hasKeyword, validateTargetDivisions, validateTargetSelection } from './targeting';
import {
  AbilityKind,
  ActionType,
  ActivationTiming,
  CardType,
  CastRestrictionKind,
  CostComponentKind,
  CounterType,
  EngineErrorCode,
  EventType,
  Keyword,
  StackItemKind,
  TurnPhase,
  TurnStep,
  Zone,
  type AbilityId,
  type Action,
  type ActivatedAbility,
  type AlternativeCost,
  type CardObject,
  type CostComponent,
  type EffectPrimitive,
  type EngineError,
  type EngineResult,
  type GameEvent,
  type GameState,
  type ObjectId,
  type PlayerId,
  type SpellAbility,
  type StackItem,
  type TargetSpec,
} from './types';
import { discardCard, moveObjectToZone } from './zones';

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

function isSorceryWindow(state: GameState, playerId: PlayerId): boolean {
  return (
    state.activePlayerId === playerId &&
    (state.step === TurnStep.Main1 || state.step === TurnStep.Main2) &&
    state.stack.length === 0
  );
}

/**
 * Evaluates active battlefield static cast restrictions (CR 101.2 — "can't" beats "can").
 * Scans effective characteristics so Layer 6 ability removal and DFC active faces are respected.
 */
export function getActiveCastRestrictionError(
  state: GameState,
  playerId: PlayerId,
): EngineError | null {
  for (const id of state.battlefield) {
    const perm = state.objects[id];
    if (!perm || perm.phasedOut) continue;
    const eff = getActiveCardCharacteristics(perm);
    const ctrlId = perm.computed?.controllerId ?? perm.controllerId;

    for (const ab of eff.abilities) {
      if (ab.kind !== AbilityKind.Static || !ab.castRestrictions?.length) continue;
      for (const restriction of ab.castRestrictions) {
        switch (restriction.kind) {
          case CastRestrictionKind.OpponentsCantCastDuringYourTurn:
            if (playerId !== ctrlId && state.activePlayerId === ctrlId) {
              return {
                code: EngineErrorCode.IllegalTiming,
                message: `${eff.name} prevents opponents from casting spells during ${ctrlId}'s turn`,
              };
            }
            break;
          case CastRestrictionKind.OpponentsOnlySorcerySpeed:
            if (playerId !== ctrlId && !isSorceryWindow(state, playerId)) {
              return {
                code: EngineErrorCode.IllegalTiming,
                message: `${eff.name} restricts opponents to casting spells only at sorcery speed`,
              };
            }
            break;
          case CastRestrictionKind.PlayersCantCastDuringCombat:
            if (state.phase === TurnPhase.Combat) {
              return {
                code: EngineErrorCode.IllegalTiming,
                message: `${eff.name} prevents players from casting spells during combat`,
              };
            }
            break;
          case CastRestrictionKind.PlayersCantCastSpells:
            return {
              code: EngineErrorCode.IllegalTiming,
              message: `${eff.name} prevents players from casting spells`,
            };
        }
      }
    }
  }
  return null;
}

function findSpellAbility(obj: CardObject): SpellAbility | undefined {
  const effective = obj.computed?.effective ?? obj.base;
  return effective.abilities.find((ab): ab is SpellAbility => ab.kind === AbilityKind.Spell);
}

function resolveModes(
  modes: SpellAbility['modes'],
  minModes: number | undefined,
  maxModes: number | undefined,
  chosenModes: readonly number[],
  fallbackSpecs: readonly TargetSpec[],
  fallbackEffects: readonly EffectPrimitive[],
):
  | { readonly ok: true; readonly targetSpecs: readonly TargetSpec[]; readonly effects: readonly EffectPrimitive[] }
  | { readonly ok: false; readonly error: EngineError } {
  if (!modes || modes.length === 0) {
    return { ok: true, targetSpecs: fallbackSpecs, effects: fallbackEffects };
  }

  const min = minModes ?? 1;
  const max = maxModes ?? 1;
  if (chosenModes.length < min || chosenModes.length > max) {
    return {
      ok: false,
      error: {
        code: EngineErrorCode.InvalidAction,
        message: `Expected between ${min} and ${max} mode(s), received ${chosenModes.length}`,
      },
    };
  }

  const targetSpecs: TargetSpec[] = [];
  const effects: EffectPrimitive[] = [];
  for (const modeIdx of chosenModes) {
    const mode = modes.find((m) => m.index === modeIdx);
    if (!mode) {
      return {
        ok: false,
        error: {
          code: EngineErrorCode.InvalidAction,
          message: `Invalid mode index ${modeIdx}`,
        },
      };
    }
    targetSpecs.push(...mode.targetSpecs);
    effects.push(...mode.effects);
  }

  return { ok: true, targetSpecs, effects };
}

function payNonManaCosts(
  state: GameState,
  playerId: PlayerId,
  sourceId: ObjectId,
  costs: readonly CostComponent[],
  sacrificeIds: readonly ObjectId[],
  discardIds: readonly ObjectId[],
):
  | { readonly ok: true; readonly nextState: GameState; readonly events: readonly GameEvent[] }
  | { readonly ok: false; readonly error: EngineError } {
  let current = state;
  const emitted: GameEvent[] = [];
  let sacCursor = 0;
  let discCursor = 0;

  for (const cost of costs) {
    switch (cost.kind) {
      case CostComponentKind.Mana:
        break;

      case CostComponentKind.TapSource: {
        const src = current.objects[sourceId];
        if (!src || src.zone !== Zone.Battlefield) {
          return {
            ok: false,
            error: { code: EngineErrorCode.ObjectNotFound, message: 'Source not on battlefield' },
          };
        }
        if (src.tapped) {
          return {
            ok: false,
            error: { code: EngineErrorCode.InvalidAction, message: 'Source is already tapped' },
          };
        }
        const effective = src.computed?.effective ?? src.base;
        if (
          effective.cardTypes.includes(CardType.Creature) &&
          src.summoningSick &&
          !hasKeyword(src, Keyword.Haste)
        ) {
          return {
            ok: false,
            error: {
              code: EngineErrorCode.IllegalTiming,
              message: 'Creature with summoning sickness cannot pay {T} cost',
            },
          };
        }
        current = {
          ...current,
          objects: {
            ...current.objects,
            [sourceId]: { ...src, tapped: true },
          },
        };
        const tappedEvt = appendEvent(current, {
          type: EventType.PermanentTapped,
          playerId,
          objectId: sourceId,
        });
        current = tappedEvt.nextState;
        emitted.push(tappedEvt.event);
        break;
      }

      case CostComponentKind.UntapSource: {
        const src = current.objects[sourceId];
        if (!src || src.zone !== Zone.Battlefield || !src.tapped) {
          return {
            ok: false,
            error: { code: EngineErrorCode.InvalidAction, message: 'Source must be tapped to untap' },
          };
        }
        current = {
          ...current,
          objects: {
            ...current.objects,
            [sourceId]: { ...src, tapped: false },
          },
        };
        const untapEvt = appendEvent(current, {
          type: EventType.PermanentUntapped,
          playerId,
          objectId: sourceId,
        });
        current = untapEvt.nextState;
        emitted.push(untapEvt.event);
        break;
      }

      case CostComponentKind.PayLife: {
        const amt = cost.amount ?? 0;
        const player = current.players[playerId];
        if (!player || player.life < amt) {
          return {
            ok: false,
            error: { code: EngineErrorCode.InvalidAction, message: 'Insufficient life to pay cost' },
          };
        }
        current = {
          ...current,
          players: {
            ...current.players,
            [playerId]: { ...player, life: player.life - amt },
          },
        };
        const lifeEvt = appendEvent(current, {
          type: EventType.LifeChanged,
          playerId,
          amount: -amt,
        });
        current = lifeEvt.nextState;
        emitted.push(lifeEvt.event);
        break;
      }

      case CostComponentKind.Exert: {
        const src = current.objects[sourceId];
        if (!src || src.zone !== Zone.Battlefield || src.exertedTurn === current.turnNumber) {
          return { ok: false, error: { code: EngineErrorCode.InvalidAction, message: 'Source is already exerted this turn' } };
        }
        current = {
          ...current,
          objects: {
            ...current.objects,
            [sourceId]: { ...src, exertedTurn: current.turnNumber },
          },
        };
        break;
      }
      case CostComponentKind.Sacrifice: {
        if (cost.selfOnly) {
          const explicitId = sacrificeIds[sacCursor];
          const targetId = explicitId === sourceId ? explicitId : sourceId;
          if (explicitId === sourceId) {
            sacCursor += 1;
          }
          const sacObj = current.objects[targetId];
          if (
            !sacObj ||
            sacObj.zone !== Zone.Battlefield ||
            (sacObj.computed?.controllerId ?? sacObj.controllerId) !== playerId
          ) {
            return {
              ok: false,
              error: {
                code: EngineErrorCode.InvalidAction,
                message: `Cannot sacrifice source "${targetId}"`,
              },
            };
          }
          const moved = moveObjectToZone(current, targetId, Zone.Graveyard, { position: 'TOP' });
          current = moved.nextState;
          emitted.push(...moved.events);
          break;
        }
        const count = cost.amount ?? 1;
        for (let i = 0; i < count; i += 1) {
          const targetId = sacrificeIds[sacCursor];
          sacCursor += 1;
          if (!targetId) {
            return {
              ok: false,
              error: { code: EngineErrorCode.InvalidAction, message: 'Missing sacrifice target' },
            };
          }
          const sacObj = current.objects[targetId];
          if (
            !sacObj ||
            sacObj.zone !== Zone.Battlefield ||
            (sacObj.computed?.controllerId ?? sacObj.controllerId) !== playerId
          ) {
            return {
              ok: false,
              error: {
                code: EngineErrorCode.InvalidAction,
                message: `Cannot sacrifice "${targetId}"`,
              },
            };
          }
          const moved = moveObjectToZone(current, targetId, Zone.Graveyard, { position: 'TOP' });
          current = moved.nextState;
          emitted.push(...moved.events);
        }
        break;
      }

      case CostComponentKind.Discard: {
        if (cost.selfOnly) {
          const explicitId = discardIds[discCursor];
          const targetId = explicitId === sourceId ? explicitId : sourceId;
          if (explicitId === sourceId) {
            discCursor += 1;
          }
          const discObj = current.objects[targetId];
          if (!discObj || discObj.zone !== Zone.Hand || discObj.ownerId !== playerId) {
            return {
              ok: false,
              error: {
                code: EngineErrorCode.InvalidAction,
                message: `Cannot discard source "${targetId}" from hand`,
              },
            };
          }
          const discarded = discardCard(current, playerId, targetId);
          current = discarded.nextState;
          emitted.push(...discarded.events);
          break;
        }
        const count = cost.amount ?? 1;
        for (let i = 0; i < count; i += 1) {
          const targetId = discardIds[discCursor];
          discCursor += 1;
          if (!targetId) {
            return {
              ok: false,
              error: { code: EngineErrorCode.InvalidAction, message: 'Missing discard target' },
            };
          }
          const discObj = current.objects[targetId];
          if (!discObj || discObj.zone !== Zone.Hand || discObj.ownerId !== playerId) {
            return {
              ok: false,
              error: {
                code: EngineErrorCode.InvalidAction,
                message: `Cannot discard "${targetId}"`,
              },
            };
          }
          const discarded = discardCard(current, playerId, targetId);
          current = discarded.nextState;
          emitted.push(...discarded.events);
        }
        break;
      }

      case CostComponentKind.Loyalty:
      case CostComponentKind.RemoveCounter: {
        const src = current.objects[sourceId];
        if (!src) {
          return {
            ok: false,
            error: { code: EngineErrorCode.ObjectNotFound, message: 'Source not found' },
          };
        }
        const counterKey =
          cost.kind === CostComponentKind.Loyalty
            ? CounterType.Loyalty
            : (cost.counterType ?? CounterType.Charge);
        const delta = cost.amount ?? 0;
        const currentCount = src.counters[counterKey] ?? 0;
        const nextCount =
          cost.kind === CostComponentKind.Loyalty ? currentCount + delta : currentCount - delta;
        if (nextCount < 0) {
          return {
            ok: false,
            error: {
              code: EngineErrorCode.InvalidAction,
              message: `Insufficient ${counterKey} counters on source`,
            },
          };
        }
        current = {
          ...current,
          objects: {
            ...current.objects,
            [sourceId]: {
              ...src,
              counters: {
                ...src.counters,
                [counterKey]: nextCount,
              },
            },
          },
        };
        break;
      }

      case CostComponentKind.ExileCard:
        break;
    }
  }

  return { ok: true, nextState: current, events: emitted };
}

export function canCastSpell(
  state: GameState,
  playerId: PlayerId,
  objectId: ObjectId,
  fromZone: Zone,
): EngineError | null {
  if (state.gameOver) {
    return { code: EngineErrorCode.GameAlreadyOver, message: 'Game is already over' };
  }
  if (state.pendingChoice !== null) {
    return {
      code: EngineErrorCode.PendingChoiceRequired,
      message: 'Resolve pending choice before casting a spell',
    };
  }
  if (state.priorityPlayerId !== playerId) {
    return {
      code: EngineErrorCode.NotYourPriority,
      message: `Player "${playerId}" does not have priority`,
    };
  }

  const obj = state.objects[objectId];
  if (!obj) {
    return { code: EngineErrorCode.ObjectNotFound, message: `Object "${objectId}" not found` };
  }
  if (obj.zone !== fromZone) {
    return {
      code: EngineErrorCode.InvalidZone,
      message: `Object "${objectId}" is in ${obj.zone}, not ${fromZone}`,
    };
  }

  // Zone permission checks
  if (fromZone === Zone.Hand) {
    if (obj.ownerId !== playerId) {
      return { code: EngineErrorCode.InvalidZone, message: 'Cannot cast from another player hand' };
    }
  } else if (fromZone === Zone.Command) {
    if (!obj.isCommander || obj.ownerId !== playerId) {
      return {
        code: EngineErrorCode.InvalidZone,
        message: 'Only your commander may be cast from the Command Zone',
      };
    }
  } else if (fromZone === Zone.Exile) {
    if (obj.playableFromExile?.controllerId !== playerId) {
      return {
        code: EngineErrorCode.InvalidZone,
        message: 'Card is not playable from Exile by this player',
      };
    }
  } else if (fromZone === Zone.Graveyard) {
    const spellAb = findSpellAbility(obj);
    const hasAlt = (spellAb?.alternativeCosts?.length ?? 0) > 0;
    if (
      obj.ownerId !== playerId ||
      (!hasKeyword(obj, Keyword.Flashback) && !hasKeyword(obj, Keyword.Escape) && !hasAlt)
    ) {
      return {
        code: EngineErrorCode.InvalidZone,
        message: 'Card cannot be cast from Graveyard',
      };
    }
  } else {
    return {
      code: EngineErrorCode.InvalidZone,
      message: `Cannot cast spells from ${fromZone}`,
    };
  }

  const effective = getActiveCardCharacteristics(obj);
  if (effective.cardTypes.includes(CardType.Land)) {
    return {
      code: EngineErrorCode.InvalidAction,
      message: 'Lands cannot be cast as spells; use PLAY_LAND',
    };
  }

  // Enforce active static cast restrictions (CR 101.2: "can't" beats "can")
  const castRestrictionErr = getActiveCastRestrictionError(state, playerId);
  if (castRestrictionErr) {
    return castRestrictionErr;
  }

  const isInstantSpeed =
    effective.cardTypes.includes(CardType.Instant) || hasKeyword(obj, Keyword.Flash);
  if (!isInstantSpeed && !isSorceryWindow(state, playerId)) {
    return {
      code: EngineErrorCode.IllegalTiming,
      message: 'Sorcery-speed spells may only be cast during your main phase with an empty stack',
    };
  }

  return null;
}

export function castSpell(
  state: GameState,
  action: Extract<Action, { type: ActionType.CastSpell }>,
): EngineResult {
  const err = canCastSpell(state, action.playerId, action.objectId, action.fromZone);
  if (err) {
    return errorResult(state, err);
  }

  const player = state.players[action.playerId];
  const obj = state.objects[action.objectId];
  if (!player || !obj) {
    return errorResult(state, {
      code: EngineErrorCode.ObjectNotFound,
      message: 'Player or spell object not found',
    });
  }

  const effective = obj.computed?.effective ?? obj.base;
  const spellAbility = findSpellAbility(obj);
  const chosenModes = action.chosenModes ?? [];
  const xValue = Math.max(0, action.xValue ?? 0);

  const modeResult = resolveModes(
    spellAbility?.modes,
    spellAbility?.minModes,
    spellAbility?.maxModes,
    chosenModes,
    spellAbility?.targetSpecs ?? [],
    spellAbility?.effects ?? [],
  );
  if (!modeResult.ok) {
    return errorResult(state, modeResult.error);
  }

  const targets = action.targets ?? [];
  const targetErr = validateTargetSelection(
    state,
    targets,
    modeResult.targetSpecs,
    obj.id,
    action.playerId,
  );
  if (targetErr) {
    return errorResult(state, targetErr);
  }

  const divisionErr = validateTargetDivisions(targets, action.divisions);
  if (divisionErr) {
    return errorResult(state, divisionErr);
  }

  // Resolve alternative cost if requested
  let altCost: AlternativeCost | undefined;
  if (action.alternativeCost !== undefined) {
    altCost =
      spellAbility?.alternativeCosts?.find((a) => a.kind === action.alternativeCost) ??
      (obj.playableFromExile?.alternativeCost?.kind === action.alternativeCost
        ? obj.playableFromExile.alternativeCost
        : undefined);
    if (!altCost) {
      return errorResult(state, {
        code: EngineErrorCode.InvalidAction,
        message: `Alternative cost "${action.alternativeCost}" is not available on "${effective.name}"`,
      });
    }
  }

  const wasKicked = Boolean(action.kicked);
  if (wasKicked && (!spellAbility?.kickerCost || spellAbility.kickerCost.length === 0)) {
    return errorResult(state, {
      code: EngineErrorCode.InvalidAction,
      message: `"${effective.name}" does not have a kicker cost`,
    });
  }

  const combinedAdditionalCosts: CostComponent[] = [
    ...(spellAbility?.additionalCosts ?? []),
    ...(wasKicked && spellAbility?.kickerCost ? spellAbility.kickerCost : []),
  ];

  const calculated = calculateTotalCost(state, {
    object: obj,
    casterId: action.playerId,
    fromZone: action.fromZone,
    xValue,
    ...(altCost !== undefined ? { alternativeCost: altCost } : {}),
    ...(combinedAdditionalCosts.length > 0 ? { additionalCosts: combinedAdditionalCosts } : {}),
  });

  const spellSpendCtx = {
    kind: 'CAST_SPELL' as const,
    cardTypes: effective.cardTypes,
    supertypes: effective.supertypes,
    subtypes: effective.subtypes,
    colors: effective.colors,
    isCommander: obj.isCommander,
  };
  const paidMana = payManaCostForContext(
    player.manaPool,
    player.restrictedMana,
    calculated.mana,
    spellSpendCtx,
  );
  if (!paidMana) {
    return errorResult(state, {
      code: EngineErrorCode.InsufficientMana,
      message: `Insufficient mana to cast "${effective.name}"`,
    });
  }

  // Pay mana cost
  let current: GameState = {
    ...state,
    players: {
      ...state.players,
      [action.playerId]: {
        ...player,
        manaPool: paidMana.nextPool,
        ...(paidMana.nextRestrictedMana.length > 0 || player.restrictedMana !== undefined
          ? { restrictedMana: paidMana.nextRestrictedMana }
          : {}),
      },
    },
  };
  const emitted: GameEvent[] = [];

  if (calculated.totalManaValue > 0) {
    const manaSpentEvt = appendEvent(current, {
      type: EventType.ManaSpent,
      playerId: action.playerId,
      sourceId: obj.id,
      amount: calculated.totalManaValue,
    });
    current = manaSpentEvt.nextState;
    emitted.push(manaSpentEvt.event);
  }

  // Pay additional non-mana costs
  const nonManaPaid = payNonManaCosts(
    current,
    action.playerId,
    obj.id,
    calculated.additionalCosts,
    action.sacrificeIds ?? [],
    action.discardIds ?? [],
  );
  if (!nonManaPaid.ok) {
    return errorResult(state, nonManaPaid.error);
  }
  current = nonManaPaid.nextState;
  emitted.push(...nonManaPaid.events);

  // Move spell card to Zone.Stack (Rule 601.2a)
  const moved = moveObjectToZone(current, obj.id, Zone.Stack, {
    controllerId: action.playerId,
  });
  current = moved.nextState;
  emitted.push(...moved.events);

  // Increment commander cast counter if cast from Command Zone
  if (obj.isCommander && action.fromZone === Zone.Command) {
    const caster = current.players[action.playerId]!;
    const prevCount = caster.commanderCastsFromCommandZone[obj.cardInstanceKey] ?? 0;
    current = {
      ...current,
      players: {
        ...current.players,
        [action.playerId]: {
          ...caster,
          commanderCastsFromCommandZone: {
            ...caster.commanderCastsFromCommandZone,
            [obj.cardInstanceKey]: prevCount + 1,
          },
        },
      },
    };
  }

  const stkAlloc = allocateStackItemId(current);
  current = stkAlloc.nextState;
  const tsAlloc = allocateTimestamp(current);
  current = tsAlloc.nextState;

  const resolvedEffects =
    wasKicked && spellAbility?.kickedEffects && spellAbility.kickedEffects.length > 0
      ? spellAbility.kickedReplacesBase
        ? spellAbility.kickedEffects
        : [...modeResult.effects, ...spellAbility.kickedEffects]
      : modeResult.effects;

  const stackItem: StackItem = {
    id: stkAlloc.id,
    kind: StackItemKind.Spell,
    sourceId: moved.newObjectId,
    ...(spellAbility !== undefined ? { abilityId: spellAbility.id } : {}),
    controllerId: action.playerId,
    ownerId: obj.ownerId,
    name: effective.name,
    chosenModes,
    xValue,
    targets,
    targetSpecs: modeResult.targetSpecs,
    ...(action.divisions !== undefined ? { divisions: action.divisions } : {}),
    effects: resolvedEffects,
    paidCost: calculated,
    ...(wasKicked ? { wasKicked: true } : {}),
    ...(paidMana.spentCantBeCountered ? { cantBeCountered: true } : {}),
    ...(action.readAheadChapter !== undefined ? { readAheadChapter: action.readAheadChapter } : {}),
    isCopy: false,
    castFromZone: action.fromZone,
    timestamp: tsAlloc.timestamp,
  };

  current = {
    ...current,
    stack: [...current.stack, stackItem],
    passedPriorityPlayerIds: [],
    priorityPlayerId: action.playerId,
  };

  const castEvt = appendEvent(current, {
    type: EventType.SpellCast,
    playerId: action.playerId,
    objectId: moved.newObjectId,
    stackItemId: stackItem.id,
    fromZone: action.fromZone,
    toZone: Zone.Stack,
  });
  current = castEvt.nextState;
  emitted.push(castEvt.event);

  const pushedEvt = appendEvent(current, {
    type: EventType.StackItemPushed,
    playerId: action.playerId,
    objectId: moved.newObjectId,
    sourceId: moved.newObjectId,
    stackItemId: stackItem.id,
    details: buildStackItemDetails(current, stackItem),
  });
  current = pushedEvt.nextState;
  emitted.push(pushedEvt.event);

  return {
    nextState: current,
    events: emitted,
    errors: [],
  };
}

export function canActivateAbility(
  state: GameState,
  playerId: PlayerId,
  sourceId: ObjectId,
  abilityId: AbilityId,
): EngineError | null {
  if (state.gameOver) {
    return { code: EngineErrorCode.GameAlreadyOver, message: 'Game is already over' };
  }
  if (state.pendingChoice !== null) {
    return {
      code: EngineErrorCode.PendingChoiceRequired,
      message: 'Resolve pending choice before activating an ability',
    };
  }
  if (state.priorityPlayerId !== playerId) {
    return {
      code: EngineErrorCode.NotYourPriority,
      message: `Player "${playerId}" does not have priority`,
    };
  }

  const source = state.objects[sourceId];
  if (!source) {
    return { code: EngineErrorCode.ObjectNotFound, message: `Source "${sourceId}" not found` };
  }

  const controllerId =
    source.zone === Zone.Hand
      ? source.ownerId
      : (source.computed?.controllerId ?? source.controllerId);
  if (controllerId !== playerId) {
    return {
      code: EngineErrorCode.NotYourPriority,
      message: 'You do not control the source of this ability',
    };
  }

  const effective = getActiveCardCharacteristics(source);
  const ability = effective.abilities.find(
    (ab): ab is ActivatedAbility => ab.id === abilityId && ab.kind === AbilityKind.Activated,
  );
  if (!ability) {
    return {
      code: EngineErrorCode.AbilityNotFound,
      message: `Activated ability "${abilityId}" not found on "${sourceId}"`,
    };
  }

  const allowedZones = ability.activeZones ?? [Zone.Battlefield];
  if (!allowedZones.includes(source.zone)) {
    return {
      code: EngineErrorCode.InvalidZone,
      message: `Ability "${abilityId}" is not active in ${source.zone}`,
    };
  }

  if (ability.timing === ActivationTiming.SorcerySpeed && !isSorceryWindow(state, playerId)) {
    return {
      code: EngineErrorCode.IllegalTiming,
      message: 'Sorcery-speed abilities may only be activated during your main phase with an empty stack',
    };
  }

  // CR 606.3: Only one loyalty ability of a permanent may be activated per turn, at sorcery speed, with enough loyalty.
  if (ability.isLoyaltyAbility) {
    if (!isSorceryWindow(state, playerId)) {
      return {
        code: EngineErrorCode.IllegalTiming,
        message: 'Loyalty abilities may only be activated during your main phase with an empty stack',
      };
    }
    if (source.loyaltyActivatedTurn === state.turnNumber) {
      return {
        code: EngineErrorCode.IllegalTiming,
        message: 'A loyalty ability of this permanent has already been activated this turn',
      };
    }
    for (const cost of ability.costs) {
      if (cost.kind === CostComponentKind.Loyalty) {
        const curLoy = source.counters[CounterType.Loyalty] ?? 0;
        if (curLoy + (cost.amount ?? 0) < 0) {
          return {
            code: EngineErrorCode.InvalidAction,
            message: 'Insufficient loyalty counters to activate this loyalty ability',
          };
        }
      }
    }
  }

  if (ability.costs.some((c) => c.kind === CostComponentKind.TapSource)) {
    if (source.tapped) {
      return { code: EngineErrorCode.InvalidAction, message: 'Permanent is already tapped' };
    }
    if (
      effective.cardTypes.includes(CardType.Creature) &&
      source.summoningSick &&
      !hasKeyword(source, Keyword.Haste)
    ) {
      return {
        code: EngineErrorCode.IllegalTiming,
        message: 'Creature with summoning sickness cannot pay {T} cost',
      };
    }
  }

  const player = state.players[playerId];
  if (player) {
    for (const cost of ability.costs) {
      if (cost.kind === CostComponentKind.PayLife && player.life < (cost.amount ?? 0)) {
        return {
          code: EngineErrorCode.InvalidAction,
          message: 'Insufficient life to pay ability cost',
        };
      }
      if (cost.kind === CostComponentKind.Exert) {
        if (source.zone !== Zone.Battlefield || source.exertedTurn === state.turnNumber) {
          return {
            code: EngineErrorCode.InvalidAction,
            message: 'Source cannot be exerted right now',
          };
        }
      }
      if (cost.kind === CostComponentKind.Sacrifice && cost.selfOnly) {
        if (source.zone !== Zone.Battlefield) {
          return {
            code: EngineErrorCode.InvalidZone,
            message: 'Source must be on the battlefield to sacrifice it',
          };
        }
      }
      if (cost.kind === CostComponentKind.Discard && cost.selfOnly) {
        if (source.zone !== Zone.Hand || source.ownerId !== playerId) {
          return {
            code: EngineErrorCode.InvalidZone,
            message: 'Source must be in your hand to discard it',
          };
        }
      }
    }
  }

  return null;
}

export function activateAbility(
  state: GameState,
  action: Extract<Action, { type: ActionType.ActivateAbility }>,
): EngineResult {
  const err = canActivateAbility(state, action.playerId, action.sourceId, action.abilityId);
  if (err) {
    return errorResult(state, err);
  }

  const player = state.players[action.playerId];
  const source = state.objects[action.sourceId];
  if (!player || !source) {
    return errorResult(state, {
      code: EngineErrorCode.ObjectNotFound,
      message: 'Player or source not found',
    });
  }

  const effective = getActiveCardCharacteristics(source);
  const ability = effective.abilities.find(
    (ab): ab is ActivatedAbility => ab.id === action.abilityId && ab.kind === AbilityKind.Activated,
  );
  if (!ability) {
    return errorResult(state, {
      code: EngineErrorCode.AbilityNotFound,
      message: 'Activated ability not found',
    });
  }

  const chosenModes = action.chosenModes ?? [];
  const xValue = Math.max(0, action.xValue ?? 0);

  const modeResult = resolveModes(
    ability.modes,
    ability.minModes,
    ability.maxModes,
    chosenModes,
    ability.targetSpecs,
    ability.effects,
  );
  if (!modeResult.ok) {
    return errorResult(state, modeResult.error);
  }

  const targets = action.targets ?? [];
  const targetErr = validateTargetSelection(
    state,
    targets,
    modeResult.targetSpecs,
    source.id,
    action.playerId,
  );
  if (targetErr) {
    return errorResult(state, targetErr);
  }

  const divisionErr = validateTargetDivisions(targets, action.divisions);
  if (divisionErr) {
    return errorResult(state, divisionErr);
  }

  // Sum any mana components in ability costs (respecting CR 106.6 restricted mana!)
  let updatedPool = player.manaPool;
  let updatedRestricted = player.restrictedMana ?? [];
  let totalManaPaid = 0;
  const abilitySpendCtx = {
    kind: 'ACTIVATE_ABILITY' as const,
    sourceCardTypes: effective.cardTypes,
    sourceSubtypes: effective.subtypes,
    sourceColors: effective.colors,
  };
  for (const cost of ability.costs) {
    if (cost.kind === CostComponentKind.Mana && cost.mana) {
      const resolvedMana = {
        ...cost.mana,
        generic: cost.mana.generic + cost.mana.xCount * xValue,
        xCount: 0,
      };
      const paid = payManaCostForContext(
        updatedPool,
        updatedRestricted,
        resolvedMana,
        abilitySpendCtx,
      );
      if (!paid) {
        return errorResult(state, {
          code: EngineErrorCode.InsufficientMana,
          message: 'Insufficient mana to activate ability',
        });
      }
      updatedPool = paid.nextPool;
      updatedRestricted = paid.nextRestrictedMana;
      totalManaPaid +=
        resolvedMana.generic +
        resolvedMana.W +
        resolvedMana.U +
        resolvedMana.B +
        resolvedMana.R +
        resolvedMana.G +
        resolvedMana.C;
    }
  }

  let current: GameState = {
    ...state,
    players: {
      ...state.players,
      [action.playerId]: {
        ...player,
        manaPool: updatedPool,
        ...(updatedRestricted.length > 0 || player.restrictedMana !== undefined
          ? { restrictedMana: updatedRestricted }
          : {}),
      },
    },
  };
  const emitted: GameEvent[] = [];

  if (totalManaPaid > 0) {
    const manaEvt = appendEvent(current, {
      type: EventType.ManaSpent,
      playerId: action.playerId,
      sourceId: source.id,
      amount: totalManaPaid,
    });
    current = manaEvt.nextState;
    emitted.push(manaEvt.event);
  }

  const nonManaPaid = payNonManaCosts(
    current,
    action.playerId,
    source.id,
    ability.costs,
    action.sacrificeIds ?? [],
    action.discardIds ?? [],
  );
  if (!nonManaPaid.ok) {
    return errorResult(state, nonManaPaid.error);
  }
  current = nonManaPaid.nextState;
  emitted.push(...nonManaPaid.events);

  if (ability.isLoyaltyAbility && current.objects[source.id]) {
    const updatedSrc = current.objects[source.id]!;
    current = {
      ...current,
      objects: {
        ...current.objects,
        [source.id]: {
          ...updatedSrc,
          loyaltyActivatedTurn: current.turnNumber,
        },
      },
    };
  }

  const stkAlloc = allocateStackItemId(current);
  current = stkAlloc.nextState;
  const tsAlloc = allocateTimestamp(current);
  current = tsAlloc.nextState;

  const stackItem: StackItem = {
    id: stkAlloc.id,
    kind: StackItemKind.ActivatedAbility,
    sourceId: source.id,
    sourceName: effective.name,
    sourceCardDefId: source.cardDefId,
    activatedFromZone: source.zone,
    abilityId: ability.id,
    controllerId: action.playerId,
    ownerId: source.ownerId,
    name: `${effective.name}: ${ability.text}`,
    oracleText: ability.text,
    chosenModes,
    xValue,
    targets,
    targetSpecs: modeResult.targetSpecs,
    ...(action.divisions !== undefined ? { divisions: action.divisions } : {}),
    effects: modeResult.effects,
    isCopy: false,
    timestamp: tsAlloc.timestamp,
  };

  current = {
    ...current,
    stack: [...current.stack, stackItem],
    passedPriorityPlayerIds: [],
    priorityPlayerId: action.playerId,
  };

  const actEvt = appendEvent(current, {
    type: EventType.AbilityActivated,
    playerId: action.playerId,
    sourceId: source.id,
    stackItemId: stackItem.id,
    details: { abilityId: ability.id, fromZone: source.zone, sourceName: effective.name },
  });
  current = actEvt.nextState;
  emitted.push(actEvt.event);

  const pushEvt = appendEvent(current, {
    type: EventType.StackItemPushed,
    playerId: action.playerId,
    sourceId: source.id,
    stackItemId: stackItem.id,
    details: buildStackItemDetails(current, stackItem, source),
  });
  current = pushEvt.nextState;
  emitted.push(pushEvt.event);

  return {
    nextState: current,
    events: emitted,
    errors: [],
  };
}
