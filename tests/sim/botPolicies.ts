/**
 * Commander Tabletop Simulator — Headless QA Bot Policies
 *
 * Strictly consumes `getLegalActions(state, playerId)` so bots never
 * synthesize illegal actions. Deterministic for any (state, rng) input.
 */

import { getLegalActions } from '../../src/engine/legalActions';
import { dispatchAction } from '../../src/engine/priority';
import { nextRandomInt } from '../../src/engine/rng';
import { getActiveCardCharacteristics } from '../../src/engine/state';
import {
  AbilityKind,
  ActionType,
  CardType,
  CostComponentKind,
  EffectPrimitiveKind,
  TurnStep,
  Zone,
  type Action,
  type EngineResult,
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
    excludedActionKeys?: ReadonlySet<string>,
  ): {
    readonly action: Action | null;
    readonly nextRng: RngState;
  };
}

/** Deterministic structural key used to track rejected actions within a single priority window. */
export function getBotActionKey(action: Action): string {
  switch (action.type) {
    case ActionType.CastSpell:
      return `CAST_SPELL:${action.playerId}:${action.fromZone}:${action.objectId}:${action.kicked ? 'K' : ''}:${(action.targets ?? []).map((t) => t.id).join(',')}`;
    case ActionType.ActivateAbility:
      return `ACTIVATE_ABILITY:${action.playerId}:${action.sourceId}:${action.abilityId}:${(action.targets ?? []).map((t) => t.id).join(',')}`;
    case ActionType.ActivateManaAbility:
      return `ACTIVATE_MANA:${action.playerId}:${action.sourceId}:${action.abilityId}:${action.chosenManaType ?? ''}`;
    case ActionType.PlayLand:
      return `PLAY_LAND:${action.playerId}:${action.objectId}`;
    case ActionType.PassPriority:
      return `PASS_PRIORITY:${action.playerId}`;
    default:
      return JSON.stringify(action);
  }
}

export function getPriorityWindowKey(state: GameState, playerId: PlayerId): string {
  return `${state.turnNumber}:${state.step}:${playerId}:${state.stack.length}:${state.pendingChoice?.id ?? ''}`;
}

/**
 * Safely chooses and dispatches a bot action on a single priority window.
 * If a candidate action (such as a blocked `CAST_SPELL`) is rejected by the engine,
 * it is recorded in `rejectedKeys` so the bot NEVER retries the same rejected action
 * on the same priority step—falling back cleanly to another legal action or `PASS_PRIORITY`.
 */
export function chooseAndDispatchSafeBotAction(
  policy: BotPolicy,
  state: GameState,
  playerId: PlayerId,
  rng: RngState,
  rejectedKeys: Set<string>,
  maxFallbacks = 8,
): {
  readonly action: Action | null;
  readonly result: EngineResult | null;
  readonly nextRng: RngState;
  readonly rejectedCount: number;
} {
  let currentRng = rng;
  let rejectedCount = 0;

  for (let attempt = 0; attempt < maxFallbacks; attempt += 1) {
    const chosen = policy.chooseAction(state, playerId, currentRng, rejectedKeys);
    currentRng = chosen.nextRng;
    if (chosen.action === null) {
      return { action: null, result: null, nextRng: currentRng, rejectedCount };
    }

    const res = dispatchAction(state, chosen.action);
    if (res.errors.length === 0) {
      return { action: chosen.action, result: res, nextRng: currentRng, rejectedCount };
    }

    // Never retry a rejected CAST_SPELL or other non-pass action in the same priority step
    rejectedCount += 1;
    rejectedKeys.add(getBotActionKey(chosen.action));
    if (chosen.action.type === ActionType.PassPriority) {
      return { action: chosen.action, result: res, nextRng: currentRng, rejectedCount };
    }
  }

  // Final deterministic fallback: PASS_PRIORITY if legal
  const passAction: Action = { type: ActionType.PassPriority, playerId };
  const passRes = dispatchAction(state, passAction);
  return {
    action: passAction,
    result: passRes,
    nextRng: currentRng,
    rejectedCount,
  };
}

function filterAllowedActions(
  legal: readonly LegalAction[],
  excludedActionKeys?: ReadonlySet<string>,
): readonly LegalAction[] {
  if (!excludedActionKeys || excludedActionKeys.size === 0) {
    return legal;
  }
  const filtered = legal.filter((item) => !excludedActionKeys.has(getBotActionKey(item.action)));
  if (filtered.length > 0) {
    return filtered;
  }
  const passFallback = legal.find((item) => item.action.type === ActionType.PassPriority);
  return passFallback ? [passFallback] : [];
}

export function createRandomFuzzBot(): BotPolicy {
  return {
    name: 'RandomFuzzBot',
    chooseAction(state: GameState, playerId: PlayerId, rng: RngState, excludedActionKeys?: ReadonlySet<string>) {
      const legal = filterAllowedActions(getLegalActions(state, playerId), excludedActionKeys);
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
  // Also allow tapping mana when the player has a hand-activated (Channel) or battlefield non-mana ability needing mana
  const hasHandManaAbility = player.hand.some((id) => {
    const obj = state.objects[id];
    if (!obj) return false;
    const eff = getActiveCardCharacteristics(obj);
    return eff.abilities.some(
      (a) =>
        a.kind === AbilityKind.Activated &&
        a.activeZones?.includes(Zone.Hand) &&
        a.costs.some((c) => c.kind === CostComponentKind.Mana),
    );
  });
  if (hasHandManaAbility) return true;

  const hasBfManaAbility = state.battlefield.some((id) => {
    const obj = state.objects[id];
    if (!obj || obj.phasedOut || obj.tapped) return false;
    const ctrl = obj.computed?.controllerId ?? obj.controllerId;
    if (ctrl !== playerId) return false;
    const eff = getActiveCardCharacteristics(obj);
    return eff.abilities.some(
      (a) =>
        a.kind === AbilityKind.Activated &&
        (a.activeZones === undefined || a.activeZones.includes(Zone.Battlefield)) &&
        a.costs.some((c) => c.kind === CostComponentKind.Mana),
    );
  });
  if (hasBfManaAbility) return true;

  // Tap lands/mana sources during Main phases when player has non-land spells in hand or commander in command zone
  if (state.step !== TurnStep.Main1 && state.step !== TurnStep.Main2) {
    return false;
  }
  const hasHandSpell = player.hand.some((id) => {
    const obj = state.objects[id];
    const eff = obj ? getActiveCardCharacteristics(obj) : undefined;
    return eff !== undefined && !eff.cardTypes.includes(CardType.Land);
  });
  if (hasHandSpell) return true;
  return state.command.some((id) => {
    const obj = state.objects[id];
    return obj !== undefined && obj.ownerId === playerId && obj.isCommander;
  });
}

function scoreTargetLeverageBonus(state: GameState, playerId: PlayerId, action: Action): number {
  const targeted = action as { readonly targets?: readonly { readonly kind?: string; readonly id: string }[] };
  const firstObjTarget = targeted.targets?.find((t) => t.kind === 'OBJECT');
  if (!firstObjTarget) return 0;
  const tgtObj = state.objects[firstObjTarget.id];
  if (!tgtObj || tgtObj.controllerId === playerId) return 0;
  const nameLower = String((tgtObj as { name?: string }).name ?? '').toLowerCase();
  const textLower = String((tgtObj as { oracleText?: string }).oracleText ?? '').toLowerCase();
  const eff = (tgtObj as { computed?: { effective?: { toughness?: number }; toughness?: number }; base?: { toughness?: number } }).computed?.effective;
  const toughness = Number(eff?.toughness ?? (tgtObj as { toughness?: number }).toughness ?? (tgtObj as { base?: { toughness?: number } }).base?.toughness ?? 99);
  const isEngine = nameLower.includes('ocelot pride') || /whenever .*(token|create|draw|copy|counter)/i.test(textLower);
  if (isEngine && toughness <= 2) return 180;
  if (toughness <= 1) return 65;
  return 0;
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
    return 800 + mv * 10 + scoreTargetLeverageBonus(state, playerId, action);
  }

  if (category === 'MANA') {
    if (!hasAffordableOrPlayableSpellSoon(state, playerId)) return 5;
    if (action.type === ActionType.ActivateManaAbility && action.chosenManaType) {
      const player = state.players[playerId];
      if (player) {
        const chosen = action.chosenManaType;
        const neededByHand = player.hand.some((cid) => {
          const obj = state.objects[cid];
          const mc = obj ? getActiveCardCharacteristics(obj).manaCost : null;
          return mc !== null && mc[chosen] > player.manaPool[chosen];
        });
        if (neededByHand) return 715;
      }
    }
    return 700;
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
            return 450 + scoreTargetLeverageBonus(state, playerId, action);
          }
          const isUntapOnly =
            ab.effects.length > 0 &&
            ab.effects.every((e) => e.kind === EffectPrimitiveKind.Untap);
          if (isUntapOnly) {
            if (!tgtObj.tapped || tgtCtrl !== playerId) {
              return 20;
            }
            return 450 + scoreTargetLeverageBonus(state, playerId, action);
          }
        }
      }
    }
    return 400 + scoreTargetLeverageBonus(state, playerId, action);
  }

  if (category === 'PRIORITY') {
    return 100;
  }

  return 50;
}

export function createHeuristicBot(): BotPolicy {
  return {
    name: 'HeuristicBot',
    chooseAction(state: GameState, playerId: PlayerId, rng: RngState, excludedActionKeys?: ReadonlySet<string>) {
      const legal = filterAllowedActions(getLegalActions(state, playerId), excludedActionKeys);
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

export interface BranchProbeFinding {
  readonly bucket: string;
  readonly actionKey: string;
  readonly actionType: ActionType;
  readonly errors: readonly { readonly code: string; readonly message: string }[];
}

function classifyTargetType(state: GameState, targetId: string | undefined): string {
  if (!targetId) return 'NONE';
  if (state.players[targetId]) return 'PLAYER';
  const obj = state.objects[targetId];
  if (!obj) return 'UNKNOWN';
  const eff = getActiveCardCharacteristics(obj);
  return eff.cardTypes[0] ?? 'OBJECT';
}

/**
 * Collapses legal actions into distinct (sourceId, abilityId/objectId, mode, targetType)
 * branch buckets so the probe bot exercises each mechanic branch once per priority window.
 */
export function getActionBranchBucket(state: GameState, action: Action): string {
  switch (action.type) {
    case ActionType.CastSpell: {
      const mode = action.kicked ? 'KICKED' : 'BASE';
      const tType = classifyTargetType(state, action.targets?.[0]?.id);
      return `CAST:${action.objectId}:${mode}:${tType}`;
    }
    case ActionType.ActivateAbility: {
      const tType = classifyTargetType(state, action.targets?.[0]?.id);
      return `ACTIVATE:${action.sourceId}:${action.abilityId}:BASE:${tType}`;
    }
    case ActionType.ActivateManaAbility:
      return `MANA:${action.sourceId}:${action.abilityId}:${action.chosenManaType ?? 'DEFAULT'}:NONE`;
    case ActionType.PlayLand:
      return `LAND:${action.objectId}:BASE:NONE`;
    default:
      return `${action.type}:BASE:NONE`;
  }
}

/**
 * Snapshot-and-rollback probe across distinct action buckets in a single priority window.
 * Does not mutate `state` — returns any dispatch errors surfaced by branch exploration.
 */
export function probePriorityWindowBranches(
  state: GameState,
  playerId: PlayerId,
  maxBranches = 24,
): readonly BranchProbeFinding[] {
  const legal = getLegalActions(state, playerId);
  const seenBuckets = new Set<string>();
  const findings: BranchProbeFinding[] = [];

  for (const item of legal) {
    if (item.action.type === ActionType.PassPriority) continue;
    const bucket = getActionBranchBucket(state, item.action);
    if (seenBuckets.has(bucket)) continue;
    seenBuckets.add(bucket);

    const res: EngineResult = dispatchAction(state, item.action);
    if (res.errors.length > 0) {
      findings.push({
        bucket,
        actionKey: getBotActionKey(item.action),
        actionType: item.action.type,
        errors: res.errors.map((e) => ({ code: String(e.code), message: e.message })),
      });
    }

    if (seenBuckets.size >= maxBranches) break;
  }

  return findings;
}
