/**
 * Commander Tabletop Simulator — Headless QA Bot Policies
 *
 * Strictly consumes `getLegalActions(state, playerId)` so bots never
 * synthesize illegal actions. Deterministic for any (state, rng) input.
 */

import { getLegalActions } from '../../src/engine/legalActions';
import { nextRandomInt } from '../../src/engine/rng';
import {
  AbilityKind,
  ActionType,
  CardType,
  EffectPrimitiveKind,
  TurnStep,
  type Action,
  type GameState,
  type LegalAction,
  type PlayerId,
  type RngState,
} from '../../src/engine/types';

export interface BotPolicy {
  readonly name: string;
  chooseAction(
    state: GameState,
    playerId: PlayerId,
    rng: RngState,
  ): {
    readonly action: Action | null;
    readonly nextRng: RngState;
  };
}

export function createRandomFuzzBot(): BotPolicy {
  return {
    name: 'RandomFuzzBot',
    chooseAction(state: GameState, playerId: PlayerId, rng: RngState) {
      const legal = getLegalActions(state, playerId);
      if (legal.length === 0) {
        return { action: null, nextRng: rng };
      }
      const pick = nextRandomInt(rng, legal.length);
      const chosen = legal[pick.value] ?? legal[0]!;
      return {
        action: chosen.action,
        nextRng: pick.nextRng,
      };
    },
  };
}

function hasAffordableOrPlayableSpellSoon(state: GameState, playerId: PlayerId): boolean {
  const player = state.players[playerId];
  if (!player) return false;
  // Tap lands/mana sources only during Main phases when player has non-land spells in hand or commander in command zone
  if (state.step !== TurnStep.Main1 && state.step !== TurnStep.Main2) {
    return false;
  }
  const hasHandSpell = player.hand.some((id) => {
    const obj = state.objects[id];
    const eff = obj?.computed?.effective ?? obj?.base;
    return eff !== undefined && !eff.cardTypes.includes(CardType.Land);
  });
  if (hasHandSpell) return true;
  return state.command.some((id) => {
    const obj = state.objects[id];
    return obj !== undefined && obj.ownerId === playerId && obj.isCommander;
  });
}

function scoreHeuristicAction(state: GameState, playerId: PlayerId, item: LegalAction): number {
  const { action, category } = item;

  if (category === 'CHOICE') {
    // Prefer redirecting commander to command zone over declining
    if (action.type === ActionType.ChooseReplacement && action.chosenEffectId !== null) {
      return 1000;
    }
    if (action.type === ActionType.ResolveOptionalPayment) {
      return action.amount > 0 ? 960 + Math.min(action.amount, 10) : 940;
    }
    if (action.type === ActionType.OrderTriggers) {
      const targetCount = action.orderedChoices.reduce(
        (sum, c) => sum + (c.targets?.length ?? 0),
        0,
      );
      return 950 + Math.min(targetCount, 4) * 5;
    }
    return 950;
  }

  if (category === 'LAND') {
    return 900;
  }

  if (category === 'SPELL' && action.type === ActionType.CastSpell) {
    const obj = state.objects[action.objectId];
    const eff = obj?.computed?.effective ?? obj?.base;
    const mv = eff?.manaValue ?? 0;
    // Prefer targeting opponents over self on targeted spells
    const targetsSelf =
      action.targets?.some((t) => t.kind === 'PLAYER' && t.id === playerId) ?? false;
    if (targetsSelf) {
      return 10;
    }
    return 800 + mv * 10;
  }

  if (category === 'MANA') {
    return hasAffordableOrPlayableSpellSoon(state, playerId) ? 700 : 5;
  }

  if (category === 'COMBAT') {
    if (action.type === ActionType.DeclareAttackers) {
      // Prefer attacking with the most legal attackers
      return 600 + action.declarations.length * 25;
    }
    if (action.type === ActionType.DeclareBlockers) {
      // Prefer blocking incoming attackers
      return 600 + action.declarations.length * 25;
    }
    return 600;
  }

  if (category === 'ABILITY') {
    if (action.type === ActionType.ActivateAbility) {
      const srcObj = state.objects[action.sourceId];
      const eff = srcObj?.computed?.effective ?? srcObj?.base;
      const ab = eff?.abilities.find(
        (a) => a.id === action.abilityId && a.kind === AbilityKind.Activated,
      );
      if (ab && ab.kind === AbilityKind.Activated && action.targets?.[0]?.kind === 'OBJECT') {
        const tgtObj = state.objects[action.targets[0].id];
        if (tgtObj) {
          const tgtCtrl = tgtObj.computed?.controllerId ?? tgtObj.controllerId;
          const isTapOnly =
            ab.effects.length > 0 &&
            ab.effects.every((e) => e.kind === EffectPrimitiveKind.Tap);
          if (isTapOnly) {
            if (tgtObj.tapped || tgtCtrl === playerId) {
              return 20;
            }
            return 450;
          }
          const isUntapOnly =
            ab.effects.length > 0 &&
            ab.effects.every((e) => e.kind === EffectPrimitiveKind.Untap);
          if (isUntapOnly) {
            if (!tgtObj.tapped || tgtCtrl !== playerId) {
              return 20;
            }
            return 450;
          }
        }
      }
    }
    return 400;
  }

  if (category === 'PRIORITY') {
    return 100;
  }

  return 50;
}

export function createHeuristicBot(): BotPolicy {
  return {
    name: 'HeuristicBot',
    chooseAction(state: GameState, playerId: PlayerId, rng: RngState) {
      const legal = getLegalActions(state, playerId);
      if (legal.length === 0) {
        return { action: null, nextRng: rng };
      }

      let best = legal[0]!;
      let bestScore = scoreHeuristicAction(state, playerId, best);

      for (let i = 1; i < legal.length; i += 1) {
        const candidate = legal[i]!;
        const score = scoreHeuristicAction(state, playerId, candidate);
        if (score > bestScore) {
          best = candidate;
          bestScore = score;
        }
      }

      return {
        action: best.action,
        nextRng: rng,
      };
    },
  };
}
