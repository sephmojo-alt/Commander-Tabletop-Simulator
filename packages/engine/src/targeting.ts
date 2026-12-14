// ============================================================================
// @mind-sculptor/engine — Auto-Tapper, Legal Targets & Playable Cards Query
// Single source of truth used by BOTH the React UI and the Heuristic AI Bot!
// ============================================================================

import { checkAttackLegality, checkBlockLegality } from './combat.js';
import { compileCardDSL } from './dsl/compiler.js';
import { hasProtectionFrom } from './rules/nuances.js';
import { canPayManaCost, createEmptyManaPool, parseManaCost } from './state.js';
import type {
  ActivatedAbilitySpec,
  CardObject,
  GameState,
  ManaPool,
  ManaType,
  ParsedManaCost,
  TargetRef,
  TargetRequirementKind
} from './types/index.js';

export interface ManaSourceCandidate {
  cardId: string;
  produces: ManaType[];
  isBasicLand: boolean;
}

export function getUntappedManaSources(state: GameState, seatIdx: number): ManaSourceCandidate[] {
  const player = state.players[seatIdx];
  if (!player) return [];
  const out: ManaSourceCandidate[] = [];

  for (const cid of player.zones.battlefield) {
    const card = state.cards[cid];
    if (!card || card.tapped) continue;
    const d = state.derived.byCardId[cid];
    if (d?.isCreature && card.summoningSick && !d.keywords.includes('Haste')) continue;

    if (d?.abilitiesRemoved) {
      const tl = d.typeLine;
      const basic: ManaType | null =
        /\bMountain\b/i.test(tl) ? 'R' :
        /\bSwamp\b/i.test(tl) ? 'B' :
        /\bIsland\b/i.test(tl) ? 'U' :
        /\bPlains\b/i.test(tl) ? 'W' :
        /\bForest\b/i.test(tl) ? 'G' : null;
      if (basic) out.push({ cardId: cid, produces: [basic], isBasicLand: true });
      continue;
    }

    const dsl = compileCardDSL(card);
    const manaAb = dsl.activatedAbilities.find(a => a.isManaAbility && a.producesMana?.length);
    if (manaAb && manaAb.producesMana) {
      out.push({
        cardId: cid,
        produces: manaAb.producesMana,
        isBasicLand: Boolean(d?.isBasicLand)
      });
    }
  }

  // Prefer tapping basic lands first, then single-mana sources, then multi-mana rocks (like Sol Ring)
  return out.sort((a, b) => {
    if (a.isBasicLand !== b.isBasicLand) return a.isBasicLand ? -1 : 1;
    return a.produces.length - b.produces.length;
  });
}

/**
 * Computes the minimal list of untapped mana sources to tap to pay `cost`
 * given `seatIdx`'s current floating `manaPool`. Returns `null` if unpayable!
 */
export function computeAutoTapPlan(
  state: GameState,
  seatIdx: number,
  cost: ParsedManaCost
): string[] | null {
  const player = state.players[seatIdx];
  if (!player) return null;

  const pool: ManaPool = { ...player.manaPool };
  if (canPayManaCost(pool, cost)) return [];

  const sources = getUntappedManaSources(state, seatIdx);
  const used: string[] = [];
  const usedSet = new Set<string>();

  // Step 1: Satisfy colored & explicit colorless pips first
  for (const col of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
    while (pool[col] < cost[col]) {
      const src = sources.find(s => !usedSet.has(s.cardId) && s.produces.includes(col));
      if (!src) return null;
      usedSet.add(src.cardId);
      used.push(src.cardId);
      for (const m of src.produces) pool[m] += 1;
    }
  }

  // Step 2: Satisfy remaining generic mana
  while (!canPayManaCost(pool, cost)) {
    const src = sources.find(s => !usedSet.has(s.cardId));
    if (!src) return null;
    usedSet.add(src.cardId);
    used.push(src.cardId);
    for (const m of src.produces) pool[m] += 1;
  }

  return used;
}

export function getLegalTargetsForRequirement(
  state: GameState,
  casterSeat: number,
  req: TargetRequirementKind,
  sourceCard?: Pick<CardObject, 'colors' | 'typeLine'>
): TargetRef[] {
  const out: TargetRef[] = [];

  if (req === 'spell' || req === 'noncreature_spell') {
    for (const st of state.stack) {
      if (st.kind !== 'spell') continue;
      if (req === 'noncreature_spell' && st.cardId) {
        const c = state.cards[st.cardId];
        if (c && /\bcreature\b/i.test(c.typeLine)) continue;
      }
      out.push({ kind: 'stack', id: st.id, seatIdx: st.controllerSeat, label: st.name });
    }
    return out;
  }

  // Players (for any_target or player)
  if (req === 'any_target' || req === 'player') {
    for (const p of state.players) {
      if (p.lost) continue;
      out.push({ kind: 'player', seatIdx: p.seatIdx, label: p.name });
    }
  }

  // Battlefield permanents (respecting Hexproof & Shroud!)
  if (req !== 'player') {
    for (const p of state.players) {
      for (const cid of p.zones.battlefield) {
        const d = state.derived.byCardId[cid];
        if (!d) continue;
        if (d.keywords.includes('Shroud')) continue;
        if (d.keywords.includes('Hexproof') && d.controllerSeat !== casterSeat) continue;
        if (sourceCard && hasProtectionFrom(d, sourceCard)) continue;

        const matches =
          req === 'permanent' ||
          (req === 'nonland_permanent' && !d.isLand) ||
          (req === 'creature' && d.isCreature) ||
          (req === 'creature_or_pw' && (d.isCreature || d.isPlaneswalker)) ||
          (req === 'any_target' && (d.isCreature || d.isPlaneswalker)) ||
          (req === 'artifact_or_enchantment' && (d.isArtifact || d.isEnchantment));

        if (matches) {
          out.push({ kind: 'card', id: cid, seatIdx: d.controllerSeat, label: d.name });
        }
      }
    }
  }

  return out;
}

export function getLegalTargetsForCard(
  state: GameState,
  casterSeat: number,
  cardId: string,
  chosenModeIdx?: number
): { requiresTarget: boolean; requirement?: TargetRequirementKind; targets: TargetRef[] } {
  const card = state.cards[cardId];
  if (!card) return { requiresTarget: false, targets: [] };
  const dsl = compileCardDSL(card);
  const req =
    chosenModeIdx !== undefined && dsl.modalOptions?.[chosenModeIdx]
      ? dsl.modalOptions[chosenModeIdx].targetRequirement
      : dsl.targetRequirement;
  if (!req) return { requiresTarget: false, targets: [] };
  return {
    requiresTarget: true,
    requirement: req,
    targets: getLegalTargetsForRequirement(state, casterSeat, req, card)
  };
}

/**
 * Returns IDs of all playable cards in `seatIdx`'s hand (and command zone) right now!
 */
export function getPlayableHandCardIds(state: GameState, seatIdx: number): string[] {
  const player = state.players[seatIdx];
  if (!player || player.lost || state.winnerSeat !== null || state.gameIsDraw || state.match.status !== 'IN_GAME') return [];
  if (state.priority.holderSeat !== seatIdx) return [];

  const isOwnTurn = state.activeSeat === seatIdx;
  const isMain = state.step === 'MAIN_1' || state.step === 'MAIN_2';
  const stackEmpty = state.stack.length === 0;
  const canSorcery = isOwnTurn && isMain && stackEmpty;

  const playable: string[] = [];
  const candidates = [...player.zones.hand, ...player.zones.command];

  for (const cid of candidates) {
    const card = state.cards[cid];
    if (!card) continue;

    if (/\bland\b/i.test(card.typeLine)) {
      if (card.zone === 'hand' && canSorcery && player.landsPlayedThisTurn < player.maxLandsPerTurn) {
        playable.push(cid);
      }
      continue;
    }

    const dsl = compileCardDSL(card);
    const isInstantSpeed = /\binstant\b/i.test(card.typeLine) || dsl.keywords.includes('Flash');
    if (!isInstantSpeed && !canSorcery) continue;

    // Check mana affordability via current pool + untapped sources
    const cost = parseManaCost(card.manaCost);
    if (card.zone === 'command' && card.isCommander) cost.generic += player.commanderTax;
    const plan = computeAutoTapPlan(state, seatIdx, cost);
    if (plan === null) continue;

    // If modal spell, at least one mode must be legally castable; otherwise check single targetRequirement
    if (dsl.modalOptions && dsl.modalOptions.length > 0) {
      const anyLegalMode = dsl.modalOptions.some(m => {
        if (!m.targetRequirement) return true;
        return getLegalTargetsForRequirement(state, seatIdx, m.targetRequirement).length > 0;
      });
      if (!anyLegalMode) continue;
    } else if (dsl.targetRequirement) {
      const legalTargets = getLegalTargetsForRequirement(state, seatIdx, dsl.targetRequirement);
      if (legalTargets.length === 0) continue;
    }

    playable.push(cid);
  }

  return playable;
}

export interface ActivatableAbilityStatus {
  ability: ActivatedAbilitySpec;
  canActivate: boolean;
  reason?: string;
  legalTargets: TargetRef[];
}

/**
 * Lists non-mana activated abilities on a battlefield permanent owned/controlled by `seatIdx`
 * (Equip, Planeswalker Loyalty, Fetchlands, Treasure/Clue/Food, Generic) along with activation readiness!
 */
export function getActivatableAbilities(
  state: GameState,
  seatIdx: number,
  cardId: string
): ActivatableAbilityStatus[] {
  const card = state.cards[cardId];
  const player = state.players[seatIdx];
  if (!card || !player || card.zone !== 'battlefield' || card.controllerSeat !== seatIdx) return [];
  const d = state.derived.byCardId[cardId];
  if (d?.abilitiesRemoved) return [];

  const isOwnTurn = state.activeSeat === seatIdx;
  const isMain = state.step === 'MAIN_1' || state.step === 'MAIN_2';
  const stackEmpty = state.stack.length === 0;
  const canSorcery = isOwnTurn && isMain && stackEmpty;
  const hasPriority = state.priority.holderSeat === seatIdx;

  const dsl = compileCardDSL(card);
  const results: ActivatableAbilityStatus[] = [];

  for (const ab of dsl.activatedAbilities) {
    if (ab.isManaAbility && ab.kind !== 'SAC_MANA') continue;

    let canActivate = true;
    let reason: string | undefined;

    if (!hasPriority && ab.kind !== 'SAC_MANA') {
      canActivate = false;
      reason = 'Need priority';
    }
    if (canActivate && ab.tapCost && card.tapped) {
      canActivate = false;
      reason = 'Already tapped';
    }
    if (canActivate && (ab.kind === 'EQUIP' || ab.kind === 'LOYALTY') && !canSorcery) {
      canActivate = false;
      reason = 'Sorcery speed only';
    }
    if (canActivate && ab.kind === 'LOYALTY') {
      if (card.loyaltyUsedThisTurn) {
        canActivate = false;
        reason = 'Already activated this turn';
      } else {
        const curLoy = card.counters.Loyalty ?? d?.loyalty ?? 0;
        if (curLoy + (ab.loyaltyDelta || 0) < 0) {
          canActivate = false;
          reason = `Need ${Math.abs(ab.loyaltyDelta || 0)} loyalty`;
        }
      }
    }
    if (canActivate && ab.manaCost) {
      const plan = computeAutoTapPlan(state, seatIdx, parseManaCost(ab.manaCost));
      if (plan === null) {
        canActivate = false;
        reason = `Need ${ab.manaCost}`;
      }
    }

    let legalTargets: TargetRef[] = [];
    if (ab.kind === 'EQUIP') {
      // Equip only targets creatures you control!
      legalTargets = getLegalTargetsForRequirement(state, seatIdx, 'creature').filter(
        t => t.seatIdx === seatIdx && t.id !== cardId
      );
      if (canActivate && legalTargets.length === 0) {
        canActivate = false;
        reason = 'No creature to equip';
      }
    } else if (ab.requiresTarget) {
      legalTargets = getLegalTargetsForRequirement(state, seatIdx, ab.requiresTarget);
      if (canActivate && legalTargets.length === 0) {
        canActivate = false;
        reason = 'No legal targets';
      }
    }

    results.push({ ability: ab, canActivate, reason, legalTargets });
  }

  return results;
}

export function getLegalAttackerIds(state: GameState, seatIdx: number): string[] {
  if (state.activeSeat !== seatIdx || state.step !== 'DECLARE_ATTACKERS') return [];
  const player = state.players[seatIdx];
  if (!player || player.lost) return [];
  return player.zones.battlefield.filter(cid => {
    const c = state.cards[cid];
    const d = state.derived.byCardId[cid];
    if (!c || !d || !d.isCreature || !d.hasPT) return false;
    if (c.tapped && !state.combat.attackers[cid]) return false;
    if (c.summoningSick && !d.keywords.includes('Haste')) return false;
    return checkAttackLegality(d).legal;
  });
}

export function getLegalBlockerIds(state: GameState, seatIdx: number): string[] {
  if (state.step !== 'DECLARE_BLOCKERS') return [];
  const incoming = Object.values(state.combat.attackers).filter(a => a.targetSeat === seatIdx);
  if (!incoming.length) return [];
  const player = state.players[seatIdx];
  if (!player || player.lost) return [];
  return player.zones.battlefield.filter(cid => {
    const c = state.cards[cid];
    const d = state.derived.byCardId[cid];
    if (!c || c.tapped || !d || !d.isCreature || !d.hasPT) return false;
    return incoming.some(a => checkBlockLegality(state.derived.byCardId[a.attackerId], d, false).legal);
  });
}
