/**
 * Commander Tabletop Simulator — AI Sideboarding Planner (60-Card Bo3)
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 * Supports explicit matchup plans and deterministic role/tag scoring from
 * Game 1 observed opponent cards, while strictly preserving card-pool
 * conservation (mainDeck >= 60, sideboard <= 15).
 */

import { applySideboardSwaps, type SideboardSession } from '../sideboard';
import { CardType, Keyword, Supertype, type CardCharacteristics, type DeckCardEntry } from '../types';

export type SideboardCardTag =
  | 'graveyardHate'
  | 'artifactHate'
  | 'enchantmentHate'
  | 'boardWipe'
  | 'spotRemoval'
  | 'counterspell'
  | 'lifegain'
  | 'landHate'
  | 'highCmc'
  | 'antiCombo';

export interface MatchupSideboardPlan {
  readonly opponentArchetype: string;
  readonly inCards: readonly string[];
  readonly outCards: readonly string[];
  readonly reason?: string;
}

export interface SideboardPlanResult {
  readonly inCards: readonly DeckCardEntry[];
  readonly outCards: readonly DeckCardEntry[];
  readonly newMainDeck: readonly DeckCardEntry[];
  readonly newSideboard: readonly DeckCardEntry[];
  readonly reasonSummary: string;
}

export interface OpponentObservedProfile {
  readonly creatureCount: number;
  readonly aggroCreatureCount: number;
  readonly artifactCount: number;
  readonly enchantmentCount: number;
  readonly nonbasicLandCount: number;
  readonly graveyardRelianceCount: number;
  readonly spellCount: number;
  readonly burnCount: number;
}

export function classifyCardTags(card: CardCharacteristics): readonly SideboardCardTag[] {
  const text = card.oracleText.toLowerCase();
  const tags: SideboardCardTag[] = [];

  if (
    (text.includes('graveyard') && (text.includes('exile') || text.includes("can't"))) ||
    text.includes('rest in peace') ||
    text.includes('leyline of the void')
  ) {
    tags.push('graveyardHate');
  }
  if ((text.includes('destroy') || text.includes('exile')) && text.includes('artifact')) {
    tags.push('artifactHate');
  }
  if ((text.includes('destroy') || text.includes('exile')) && text.includes('enchantment')) {
    tags.push('enchantmentHate');
  }
  if (
    text.includes('destroy all') ||
    text.includes('exile all') ||
    text.includes('all creatures get -') ||
    text.includes('damage to each creature')
  ) {
    tags.push('boardWipe');
  } else if (
    text.includes('destroy target') ||
    text.includes('exile target') ||
    text.includes('damage to target creature') ||
    text.includes('damage to any target')
  ) {
    tags.push('spotRemoval');
  }
  if (text.includes('counter target spell')) {
    tags.push('counterspell');
  }
  if (
    (text.includes('gain') && text.includes('life')) ||
    card.keywords.includes(Keyword.Lifelink)
  ) {
    tags.push('lifegain');
  }
  if (text.includes('nonbasic land') || text.includes('destroy target land')) {
    tags.push('landHate');
  }
  if (!card.cardTypes.includes(CardType.Land) && card.manaValue >= 4) {
    tags.push('highCmc');
  }
  if (
    text.includes("can't cast more than") ||
    text.includes("activated abilities") ||
    text.includes("players can't")
  ) {
    tags.push('antiCombo');
  }

  return tags;
}

export function inferOpponentProfile(
  opponentObservedCards: readonly CardCharacteristics[],
): OpponentObservedProfile {
  let creatureCount = 0;
  let aggroCreatureCount = 0;
  let artifactCount = 0;
  let enchantmentCount = 0;
  let nonbasicLandCount = 0;
  let graveyardRelianceCount = 0;
  let spellCount = 0;
  let burnCount = 0;

  for (const card of opponentObservedCards) {
    const text = card.oracleText.toLowerCase();
    if (card.cardTypes.includes(CardType.Creature)) {
      creatureCount += 1;
      if (card.manaValue <= 2) aggroCreatureCount += 1;
    }
    if (card.cardTypes.includes(CardType.Artifact)) artifactCount += 1;
    if (card.cardTypes.includes(CardType.Enchantment)) enchantmentCount += 1;
    if (card.cardTypes.includes(CardType.Land) && !card.supertypes.includes(Supertype.Basic)) {
      nonbasicLandCount += 1;
    }
    if (
      text.includes('graveyard') ||
      text.includes('flashback') ||
      text.includes('escape') ||
      text.includes('delve') ||
      card.keywords.includes(Keyword.Flashback) ||
      card.keywords.includes(Keyword.Escape)
    ) {
      graveyardRelianceCount += 1;
    }
    if (
      card.cardTypes.includes(CardType.Instant) ||
      card.cardTypes.includes(CardType.Sorcery)
    ) {
      spellCount += 1;
      if (text.includes('damage to any target') || text.includes('damage to target player')) {
        burnCount += 1;
      }
    }
  }

  return {
    creatureCount,
    aggroCreatureCount,
    artifactCount,
    enchantmentCount,
    nonbasicLandCount,
    graveyardRelianceCount,
    spellCount,
    burnCount,
  };
}

function scoreCardForMatchup(
  card: CardCharacteristics,
  profile: OpponentObservedProfile,
  isOnPlay: boolean,
): number {
  if (card.cardTypes.includes(CardType.Land)) {
    return 100; // Never cut lands in heuristic 1-for-1 swaps
  }

  const tags = classifyCardTags(card);
  let score = 0;

  const isAggro = profile.aggroCreatureCount >= 2 || profile.burnCount >= 1;
  const isCreaturelessControl = profile.creatureCount === 0 && profile.spellCount >= 2;

  for (const tag of tags) {
    switch (tag) {
      case 'graveyardHate':
        score += profile.graveyardRelianceCount >= 1 ? 5 + profile.graveyardRelianceCount : -2;
        break;
      case 'artifactHate':
        score += profile.artifactCount >= 1 ? 4 + profile.artifactCount : -2;
        break;
      case 'enchantmentHate':
        score += profile.enchantmentCount >= 1 ? 4 + profile.enchantmentCount : -2;
        break;
      case 'boardWipe':
        score += profile.creatureCount >= 3 ? 5 : isCreaturelessControl ? -3 : 0;
        break;
      case 'spotRemoval':
        score += isCreaturelessControl ? -4 : profile.creatureCount >= 1 ? 2 : 0;
        break;
      case 'counterspell':
        score += profile.spellCount >= 2 ? 4 : isAggro ? -1 : 1;
        break;
      case 'lifegain':
        score += isAggro ? 4 : 0;
        break;
      case 'landHate':
        score += profile.nonbasicLandCount >= 1 ? 4 : -2;
        break;
      case 'highCmc':
        score += !isOnPlay && isAggro ? -3 : isCreaturelessControl ? 2 : 0;
        break;
      case 'antiCombo':
        score += profile.spellCount >= 3 ? 3 : -1;
        break;
    }
  }

  return score;
}

export function computeSideboardPlan(
  mainDeck: readonly DeckCardEntry[],
  sideboard: readonly DeckCardEntry[],
  opponentObservedCards: readonly CardCharacteristics[],
  isOnPlay: boolean,
  options?: {
    readonly explicitPlans?: readonly MatchupSideboardPlan[];
    readonly opponentArchetype?: string;
  },
): SideboardPlanResult {
  const workingMain = [...mainDeck];
  const workingSb = [...sideboard];
  const inCards: DeckCardEntry[] = [];
  const outCards: DeckCardEntry[] = [];

  // 1. Apply explicit matchup plan if one matches opponentArchetype
  if (options?.explicitPlans && options.opponentArchetype) {
    const needle = options.opponentArchetype.trim().toLowerCase();
    const matchedPlan = options.explicitPlans.find(
      (p) => p.opponentArchetype.trim().toLowerCase() === needle,
    );
    if (matchedPlan) {
      const swapCount = Math.min(matchedPlan.inCards.length, matchedPlan.outCards.length);
      for (let i = 0; i < swapCount; i += 1) {
        const inName = matchedPlan.inCards[i]!.trim().toLowerCase();
        const outName = matchedPlan.outCards[i]!.trim().toLowerCase();
        const inIdx = workingSb.findIndex(
          (c) => c.base.name.toLowerCase() === inName || c.cardDefId.toLowerCase() === inName,
        );
        const outIdx = workingMain.findIndex(
          (c) => c.base.name.toLowerCase() === outName || c.cardDefId.toLowerCase() === outName,
        );
        if (inIdx !== -1 && outIdx !== -1) {
          const [broughtIn] = workingSb.splice(inIdx, 1);
          const [takenOut] = workingMain.splice(outIdx, 1);
          if (broughtIn && takenOut) {
            workingMain.push(broughtIn);
            workingSb.push(takenOut);
            inCards.push(broughtIn);
            outCards.push(takenOut);
          }
        }
      }
      return {
        inCards,
        outCards,
        newMainDeck: workingMain,
        newSideboard: workingSb,
        reasonSummary:
          matchedPlan.reason ??
          `Applied explicit matchup plan for "${options.opponentArchetype}" (${inCards.length} swap(s)).`,
      };
    }
  }

  // 2. Deterministic role/tag scoring from Game 1 observed opponent cards
  const profile = inferOpponentProfile(opponentObservedCards);
  if (workingMain.length < 60 || workingSb.length === 0) {
    return {
      inCards: [],
      outCards: [],
      newMainDeck: workingMain,
      newSideboard: workingSb,
      reasonSummary: 'No swaps made (empty sideboard or sub-60 maindeck).',
    };
  }

  const maxSwaps = Math.min(workingSb.length, 15);
  for (let s = 0; s < maxSwaps; s += 1) {
    let bestInIdx = -1;
    let bestInScore = -Infinity;
    for (let i = 0; i < workingSb.length; i += 1) {
      const candidate = workingSb[i]!;
      const sc = scoreCardForMatchup(candidate.base, profile, isOnPlay);
      if (sc > bestInScore) {
        bestInScore = sc;
        bestInIdx = i;
      }
    }

    let bestOutIdx = -1;
    let bestOutScore = Infinity;
    for (let i = 0; i < workingMain.length; i += 1) {
      const candidate = workingMain[i]!;
      const sc = scoreCardForMatchup(candidate.base, profile, isOnPlay);
      if (sc < bestOutScore) {
        bestOutScore = sc;
        bestOutIdx = i;
      }
    }

    if (
      bestInIdx === -1 ||
      bestOutIdx === -1 ||
      bestInScore <= 0 ||
      bestInScore <= bestOutScore + 0.5
    ) {
      break;
    }

    const [broughtIn] = workingSb.splice(bestInIdx, 1);
    const [takenOut] = workingMain.splice(bestOutIdx, 1);
    if (!broughtIn || !takenOut) break;
    workingMain.push(broughtIn);
    workingSb.push(takenOut);
    inCards.push(broughtIn);
    outCards.push(takenOut);
  }

  const reasonSummary =
    inCards.length === 0
      ? `No positive sideboard upgrades found (${isOnPlay ? 'on play' : 'on draw'}).`
      : `Swapped ${inCards.length} card(s) (${isOnPlay ? 'on play' : 'on draw'}): +[${inCards.map((c) => c.base.name).join(', ')}] / -[${outCards.map((c) => c.base.name).join(', ')}]`;

  return {
    inCards,
    outCards,
    newMainDeck: workingMain,
    newSideboard: workingSb,
    reasonSummary,
  };
}

export function applyAiSideboardToSession(
  session: SideboardSession,
  opponentObservedCards: readonly CardCharacteristics[],
  isOnPlay: boolean,
  options?: {
    readonly explicitPlans?: readonly MatchupSideboardPlan[];
    readonly opponentArchetype?: string;
  },
): {
  readonly session: SideboardSession;
  readonly plan: SideboardPlanResult;
} {
  const plan = computeSideboardPlan(
    session.maindeck,
    session.sideboard,
    opponentObservedCards,
    isOnPlay,
    options,
  );
  if (plan.inCards.length === 0) {
    return { session, plan };
  }

  const countByName = (entries: readonly DeckCardEntry[]) => {
    const map = new Map<string, number>();
    for (const e of entries) {
      map.set(e.base.name, (map.get(e.base.name) ?? 0) + 1);
    }
    return [...map.entries()].map(([card, count]) => ({ card, count }));
  };

  const swapped = applySideboardSwaps(session, {
    moveOut: countByName(plan.outCards),
    bringIn: countByName(plan.inCards),
  });
  return { session: swapped.session, plan };
}
