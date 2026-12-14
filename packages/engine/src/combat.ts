// ============================================================================
// @mind-sculptor/engine — Combat Legality & Two-Step Combat Damage Engine
// Integrates with CR 614 Damage Replacement Effects & CR 704 SBA Loop!
// ============================================================================

import { runReplacementPipeline } from './pipeline/replacement.js';
import { hasProtectionFrom } from './rules/nuances.js';
import type { DerivedCardState, GameState } from './types/index.js';

export interface CombatLegalityResult {
  legal: boolean;
  warnings: string[];
}

export function checkAttackLegality(attacker: DerivedCardState | undefined): CombatLegalityResult {
  const warnings: string[] = [];
  if (!attacker) return { legal: true, warnings };
  if (attacker.keywords.includes('Defender')) {
    warnings.push(`${attacker.name} has Defender (normally cannot attack).`);
  }
  return { legal: warnings.length === 0, warnings };
}

export function checkBlockLegality(
  attacker: DerivedCardState | undefined,
  blocker: DerivedCardState | undefined,
  blockerTapped: boolean
): CombatLegalityResult {
  const warnings: string[] = [];
  if (!attacker || !blocker) return { legal: true, warnings };
  if (blockerTapped) {
    warnings.push(`${blocker.name} is tapped (normally cannot block).`);
  }
  if (attacker.cantBeBlocked || attacker.keywords.includes('Unblockable')) {
    warnings.push(`${attacker.name} cannot be blocked.`);
  }
  if (attacker.keywords.includes('Flying') && !blocker.keywords.includes('Flying') && !blocker.keywords.includes('Reach')) {
    warnings.push(`${attacker.name} has Flying — ${blocker.name} lacks Flying or Reach.`);
  }
  if (attacker.keywords.includes('Shadow') && !blocker.keywords.includes('Shadow')) {
    warnings.push(`${attacker.name} has Shadow — ${blocker.name} lacks Shadow.`);
  }
  if (attacker.keywords.includes('Horsemanship') && !blocker.keywords.includes('Horsemanship')) {
    warnings.push(`${attacker.name} has Horsemanship.`);
  }
  if (hasProtectionFrom(attacker, blocker)) {
    warnings.push(`${attacker.name} has Protection from ${blocker.name} and cannot be blocked by it (CR 702.16b).`);
  }
  return { legal: warnings.length === 0, warnings };
}

export interface CombatDamageResolutionSummary {
  logs: string[];
  warnings: string[];
  combatDamageToPlayerEvents: Array<{ sourceCardId: string; sourceSeat: number; targetSeat: number; amount: number }>;
  lifeGainSeats: Array<{ seatIdx: number; amount: number }>;
  lifeLossSeats: Array<{ seatIdx: number; amount: number }>;
}

/**
 * Executes a single combat damage step (`isFirstStrikeStep = true` for First/Double Strike,
 * or `false` for Regular/Double Strike) directly against `state`, running all damage through
 * CR 614 Replacement Effects (e.g. Gisela, Furnace of Rath)!
 */
export function applyCombatDamageStep(
  state: GameState,
  isFirstStrikeStep: boolean
): CombatDamageResolutionSummary {
  const logs: string[] = [];
  const warnings: string[] = [];
  const combatDamageToPlayerEvents: CombatDamageResolutionSummary['combatDamageToPlayerEvents'] = [];
  const lifeGainMap = new Map<number, number>();
  const lifeLossMap = new Map<number, number>();

  const attackers = Object.values(state.combat.attackers);
  if (!attackers.length) {
    return { logs, warnings, combatDamageToPlayerEvents, lifeGainSeats: [], lifeLossSeats: [] };
  }

  const canDealInStep = (d: DerivedCardState | undefined): boolean => {
    if (!d || !d.hasPT) return false;
    const fs = d.keywords.includes('First strike');
    const ds = d.keywords.includes('Double strike');
    return isFirstStrikeStep ? (fs || ds) : (!fs || ds);
  };

  const getBlockersFor = (atkId: string) =>
    Object.values(state.combat.blockers)
      .filter(b => b.attackerId === atkId && state.cards[b.blockerId]?.zone === 'battlefield')
      .sort((a, b) => a.orderIndex - b.orderIndex);

  const dealToCreature = (srcD: DerivedCardState, tgtId: string, rawAmount: number) => {
    const tgtCard = state.cards[tgtId];
    const tgtD = state.derived.byCardId[tgtId];
    if (!tgtCard || !tgtD || rawAmount <= 0) return;

    // CR 702.16e: Protection prevents all combat damage from sources with that quality (no Lifelink/Deathtouch/Infect!)
    if (hasProtectionFrom(tgtD, srcD)) {
      logs.push(`${srcD.name}'s ${rawAmount} combat damage to ${tgtD.name} was prevented by Protection (CR 702.16e).`);
      return;
    }

    const repRes = runReplacementPipeline(
      state,
      {
        kind: 'DAMAGE',
        seatIdx: tgtD.controllerSeat,
        cardId: tgtId,
        sourceSeat: srcD.controllerSeat,
        amount: rawAmount,
        appliedReplacementIds: []
      },
      { autoOrder: true }
    );
    logs.push(...repRes.logs);
    const dmg = repRes.event.prevented ? 0 : (repRes.event.amount ?? rawAmount);
    if (dmg <= 0) return;

    const kws = srcD.keywords;
    if (kws.includes('Infect') || kws.includes('Wither')) {
      tgtCard.counters['-1/-1'] = (tgtCard.counters['-1/-1'] || 0) + dmg;
    } else {
      tgtCard.damage = (tgtCard.damage || 0) + dmg;
    }
    if (kws.includes('Deathtouch')) {
      tgtCard.deathtouchDamageReceived = true;
    }
    if (kws.includes('Lifelink')) {
      const srcPlayer = state.players[srcD.controllerSeat];
      if (srcPlayer) {
        srcPlayer.life += dmg;
        lifeGainMap.set(srcD.controllerSeat, (lifeGainMap.get(srcD.controllerSeat) || 0) + dmg);
      }
    }
    logs.push(`${srcD.name} dealt ${dmg} combat damage to ${tgtD.name}${isFirstStrikeStep ? ' (First Strike)' : ''}.`);
  };

  const dealToPlayerOrPW = (srcD: DerivedCardState, atk: typeof attackers[number], rawAmount: number) => {
    if (rawAmount <= 0) return;
    const srcCard = state.cards[atk.attackerId];

    const repRes = runReplacementPipeline(
      state,
      {
        kind: 'DAMAGE',
        seatIdx: atk.targetSeat,
        cardId: atk.targetCardId,
        sourceSeat: atk.attackerSeat,
        amount: rawAmount,
        isCommander: Boolean(srcCard?.isCommander),
        appliedReplacementIds: []
      },
      { autoOrder: true }
    );
    logs.push(...repRes.logs);
    const dmg = repRes.event.prevented ? 0 : (repRes.event.amount ?? rawAmount);
    if (dmg <= 0) return;

    const kws = srcD.keywords;
    if (kws.includes('Lifelink')) {
      const srcPlayer = state.players[srcD.controllerSeat];
      if (srcPlayer) {
        srcPlayer.life += dmg;
        lifeGainMap.set(srcD.controllerSeat, (lifeGainMap.get(srcD.controllerSeat) || 0) + dmg);
      }
    }

    if (atk.targetKind === 'planeswalker' && atk.targetCardId) {
      const pw = state.cards[atk.targetCardId];
      if (pw && pw.zone === 'battlefield') {
        const curLoy = pw.counters.Loyalty ?? state.derived.byCardId[pw.id]?.loyalty ?? 0;
        pw.counters.Loyalty = Math.max(0, curLoy - dmg);
        logs.push(`${srcD.name} dealt ${dmg} combat damage to ${pw.name} (Loyalty -> ${pw.counters.Loyalty}).`);
      }
      return;
    }

    const tgtPlayer = state.players[atk.targetSeat];
    if (!tgtPlayer) return;

    if (kws.includes('Infect')) {
      tgtPlayer.counters.poison = (tgtPlayer.counters.poison || 0) + dmg;
      logs.push(`${srcD.name} (Infect) dealt ${dmg} poison to ${tgtPlayer.name}.`);
    } else {
      tgtPlayer.life -= dmg;
      lifeLossMap.set(atk.targetSeat, (lifeLossMap.get(atk.targetSeat) || 0) + dmg);
      if (srcD.toxicValue > 0) {
        tgtPlayer.counters.poison = (tgtPlayer.counters.poison || 0) + srcD.toxicValue;
      }
      if (srcCard?.isCommander) {
        tgtPlayer.commanderDamageTaken[atk.attackerSeat] =
          (tgtPlayer.commanderDamageTaken[atk.attackerSeat] || 0) + dmg;
      }
      logs.push(`${srcD.name} dealt ${dmg} combat damage to ${tgtPlayer.name}${srcCard?.isCommander ? ' (Commander)' : ''}.`);
    }
    combatDamageToPlayerEvents.push({
      sourceCardId: atk.attackerId,
      sourceSeat: atk.attackerSeat,
      targetSeat: atk.targetSeat,
      amount: dmg
    });
  };

  for (const atk of attackers) {
    const atkCard = state.cards[atk.attackerId];
    const atkD = state.derived.byCardId[atk.attackerId];
    if (!atkCard || atkCard.zone !== 'battlefield' || !atkD) continue;

    const blks = getBlockersFor(atk.attackerId);
    if (atkD.keywords.includes('Menace') && blks.length === 1) {
      warnings.push(`${atkD.name} has Menace (must be blocked by 2+ creatures).`);
    }

    const wasBlocked = Object.values(state.combat.blockers).some(b => b.attackerId === atk.attackerId);

    // Attacker deals damage
    if (canDealInStep(atkD)) {
      const atkPow = Math.max(0, atkD.power || 0);
      if (atkPow > 0) {
        if (!wasBlocked) {
          dealToPlayerOrPW(atkD, atk, atkPow);
        } else {
          let remaining = atkPow;
          const hasDT = atkD.keywords.includes('Deathtouch');
          const hasTrample = atkD.keywords.includes('Trample');

          blks.forEach((b, idx) => {
            if (remaining <= 0) return;
            const bD = state.derived.byCardId[b.blockerId];
            if (!bD) return;
            const lethalNeeded = hasDT ? 1 : Math.max(0, (bD.toughness || 0) - bD.damage);
            const isLast = idx === blks.length - 1;
            const assign = (isLast && !hasTrample)
              ? remaining
              : Math.min(remaining, Math.max(0, lethalNeeded));
            if (assign > 0) {
              dealToCreature(atkD, b.blockerId, assign);
              remaining -= assign;
            }
          });

          if (remaining > 0 && hasTrample) {
            dealToPlayerOrPW(atkD, atk, remaining);
          }
        }
      }
    }

    // Blockers deal damage back
    for (const b of blks) {
      const bD = state.derived.byCardId[b.blockerId];
      if (!bD || !canDealInStep(bD)) continue;
      const blkPow = Math.max(0, bD.power || 0);
      if (blkPow > 0) {
        dealToCreature(bD, atk.attackerId, blkPow);
      }
    }
  }

  return {
    logs,
    warnings,
    combatDamageToPlayerEvents,
    lifeGainSeats: Array.from(lifeGainMap.entries()).map(([seatIdx, amount]) => ({ seatIdx, amount })),
    lifeLossSeats: Array.from(lifeLossMap.entries()).map(([seatIdx, amount]) => ({ seatIdx, amount }))
  };
}

export function combatHasFirstOrDoubleStrike(state: GameState): boolean {
  const ids = [
    ...Object.keys(state.combat.attackers),
    ...Object.keys(state.combat.blockers)
  ];
  return ids.some(cid => {
    const d = state.derived.byCardId[cid];
    return Boolean(d && (d.keywords.includes('First strike') || d.keywords.includes('Double strike')));
  });
}
