// ============================================================================
// @mind-sculptor/engine — Plug-In Heuristic AI Opponent (Forge-Style Decision Engine)
// Runs cleanly offline (Solo vs AI) or server-side (fill empty seats / drop-in).
// ============================================================================

import { compileCardDSL } from '../dsl/compiler.js';
import { checkAttackLegality, checkBlockLegality } from '../combat.js';
import {
  buildSpellSpendContext,
  canPayManaCost,
  canPayManaCostForContext,
  createEmptyManaPool,
  getActiveFaceTypeLine,
  parseManaCost
} from '../state.js';
import {
  computeAutoTapChoices,
  getLegalTargetsForCard,
  getLegalTargetsForRequirement,
  getPlayableHandCardIds
} from '../targeting.js';
import type { GameAction, GameState, ManaPool, TargetRef } from '../types/index.js';

function getPotentialManaPool(state: GameState, seatIdx: number): { pool: ManaPool; untappedSources: Array<{ cardId: string; produces: Array<'W' | 'U' | 'B' | 'R' | 'G' | 'C'> }> } {
  const player = state.players[seatIdx];
  const pool: ManaPool = player ? { ...player.manaPool } : createEmptyManaPool();
  const untappedSources: Array<{ cardId: string; produces: Array<'W' | 'U' | 'B' | 'R' | 'G' | 'C'> }> = [];
  if (!player) return { pool, untappedSources };

  for (const cid of player.zones.battlefield) {
    const card = state.cards[cid];
    if (!card || card.tapped) continue;
    const d = state.derived.byCardId[cid];
    if (d?.isCreature && card.summoningSick && !d.keywords.includes('Haste')) continue;

    if (d?.abilitiesRemoved) {
      const tl = d.typeLine;
      const basic =
        /\bMountain\b/i.test(tl) ? 'R' :
        /\bSwamp\b/i.test(tl) ? 'B' :
        /\bIsland\b/i.test(tl) ? 'U' :
        /\bPlains\b/i.test(tl) ? 'W' :
        /\bForest\b/i.test(tl) ? 'G' : null;
      if (basic) {
        pool[basic] += 1;
        untappedSources.push({ cardId: cid, produces: [basic] });
      }
      continue;
    }

    const dsl = compileCardDSL(card);
    const manaAbs = dsl.activatedAbilities.filter(a => a.isManaAbility && !a.sacSelf);
    const anyAb = manaAbs.find(a => a.anyColor || a.producesCommanderIdentity || a.allowedManaTypes?.length);
    if (anyAb) {
      const cols: import('../types/index.js').ManaType[] = anyAb.allowedManaTypes?.length
        ? anyAb.allowedManaTypes
        : ['W', 'U', 'B', 'R', 'G'];
      const amt = anyAb.manaAmount || 1;
      // Count 1 (or amt) generic/colored contribution using the first legal color (never 'C' unless explicitly allowed)
      for (let k = 0; k < amt; k++) pool[cols[0]] += 1;
      untappedSources.push({ cardId: cid, produces: cols });
      continue;
    }
    const manaAb = manaAbs.find(a => a.producesMana?.length);
    if (manaAb && manaAb.producesMana) {
      for (const m of manaAb.producesMana) pool[m] += 1;
      untappedSources.push({ cardId: cid, produces: manaAb.producesMana });
    }
  }

  return { pool, untappedSources };
}

/**
 * Pure heuristic AI step: inspects `state` and returns the next best legal `GameAction`
 * for `seatIdx`, or `null` if it is not `seatIdx`'s turn/priority to act.
 */
export function decideNextAiAction(state: GameState, seatIdx: number): GameAction | null {
  const player = state.players[seatIdx];
  if (!player || state.match.status === 'COMPLETE' || state.match.status === 'PRE_GAME') return null;

  // 0a. Respond to pending intentional draw offer
  if (state.match.drawOffer && !state.match.drawOffer.acceptedSeats.includes(seatIdx)) {
    const opp = state.players.find(p => p.seatIdx !== seatIdx);
    const accept = !opp || player.life <= opp.life + 3;
    return { type: 'RESPOND_DRAW', seatIdx, accept };
  }

  // 0b. Choose Play / Draw between games of a Bo3/Bo5 match (MTR 2.2)
  if (state.match.status === 'BETWEEN_GAMES') {
    if (state.match.playDrawChooserSeat === seatIdx) {
      return { type: 'CHOOSE_PLAY_DRAW', seatIdx, play: true };
    }
    return null;
  }

  if (player.lost || state.winnerSeat !== null || state.gameIsDraw) return null;

  // 1. Always resolve any pending prompt addressed to this seat first!
  const myPrompt = state.prompts.find(p =>
    (p.kind === 'MULLIGAN_DECISION' && p.seatIdx === seatIdx) ||
    (p.kind === 'HAND_CHOICE' && p.seatIdx === seatIdx) ||
    (p.kind === 'SCRY_SURVEIL' && p.seatIdx === seatIdx) ||
    (p.kind === 'TUTOR_LIBRARY' && p.seatIdx === seatIdx) ||
    (p.kind === 'MAY_TRIGGER' && p.seatIdx === seatIdx) ||
    (p.kind === 'COMMANDER_ZONE_CHOICE' && p.seatIdx === seatIdx) ||
    (p.kind === 'SHOCKLAND_CHOICE' && p.seatIdx === seatIdx) ||
    (p.kind === 'READ_AHEAD_CHOICE' && p.seatIdx === seatIdx) ||
    (p.kind === 'CHOOSE_MANA_COLOR' && p.seatIdx === seatIdx) ||
    (p.kind === 'WARD_PAYMENT' && p.seatIdx === seatIdx) ||
    (p.kind === 'PAY_OR_SACRIFICE' && p.seatIdx === seatIdx) ||
    (p.kind === 'PAY_ENERGY_CHOICE' && p.seatIdx === seatIdx) ||
    (p.kind === 'BOUNCE_OWN_CHOICE' && p.seatIdx === seatIdx) ||
    (p.kind === 'CHOOSE_TARGET_DAMAGE' && p.seatIdx === seatIdx) ||
    (p.kind === 'KEEP_PER_TYPE_CHOICE' && p.seatIdx === seatIdx) ||
    (p.kind === 'LEGEND_RULE' && p.seatIdx === seatIdx) ||
    (p.kind === 'REPLACEMENT_CHOICE' && p.seatIdx === seatIdx) ||
    (p.kind === 'ROLLBACK_VOTE' && p.requiredSeats.includes(seatIdx) && !p.approvals.includes(seatIdx))
  );
  if (myPrompt) {
    if (myPrompt.kind === 'MAY_TRIGGER') {
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice: 'YES' };
    }
    if (myPrompt.kind === 'COMMANDER_ZONE_CHOICE') {
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice: 'COMMAND' };
    }
    if (myPrompt.kind === 'SHOCKLAND_CHOICE') {
      const choice = player.life > 10 ? 'PAY_2' : 'TAPPED';
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice };
    }
    if (myPrompt.kind === 'READ_AHEAD_CHOICE') {
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice: '1' };
    }
    if (myPrompt.kind === 'CHOOSE_MANA_COLOR') {
      // Pick the first legal color in allowedColors needed by a spell in hand (never 'C' unless explicitly allowed!)
      let bestColor = myPrompt.allowedColors[0] || 'W';
      for (const cid of player.zones.hand) {
        const c = state.cards[cid];
        if (!c?.manaCost) continue;
        const parsed = parseManaCost(c.manaCost);
        const needed = myPrompt.allowedColors.find(col => player.manaPool[col] < parsed[col]);
        if (needed) {
          bestColor = needed;
          break;
        }
      }
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice: bestColor };
    }
    if (myPrompt.kind === 'WARD_PAYMENT') {
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice: 'PAY' };
    }
    if (myPrompt.kind === 'PAY_OR_SACRIFICE') {
      const needE = myPrompt.cost.energyCost || 0;
      const needL = myPrompt.cost.lifeCost || 0;
      const canE = (player.counters.energy || 0) >= needE;
      const canL = needL === 0 || player.life > needL + 3;
      const canM = !myPrompt.cost.manaCost || canPayManaCost(getPotentialManaPool(state, seatIdx).pool, parseManaCost(myPrompt.cost.manaCost));
      const choice = canE && canL && canM ? 'PAY' : 'SACRIFICE';
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice };
    }
    if (myPrompt.kind === 'TUTOR_LIBRARY') {
      const choice = myPrompt.cardIds[0] || 'DECLINE';
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice };
    }
    if (myPrompt.kind === 'BOUNCE_OWN_CHOICE') {
      const choice = myPrompt.cardIds[0] || '';
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice };
    }
    if (myPrompt.kind === 'PAY_ENERGY_CHOICE') {
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice: String(myPrompt.maxEnergy) };
    }
    if (myPrompt.kind === 'CHOOSE_TARGET_DAMAGE') {
      const legal = getLegalTargetsForRequirement(state, seatIdx, myPrompt.targetRequirement);
      const oppTargets = legal.filter(t => t.seatIdx !== seatIdx);
      const pick =
        oppTargets.find(t => t.kind === 'card' && t.id && state.derived.byCardId[t.id]?.isPlaneswalker) ||
        oppTargets.find(t => t.kind === 'card' && t.id && state.derived.byCardId[t.id]?.isCreature) ||
        oppTargets.find(t => t.kind === 'player') ||
        oppTargets[0] ||
        legal[0];
      const choice = pick
        ? (pick.kind === 'player' ? `player:${pick.seatIdx}` : `card:${pick.id}`)
        : '';
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice };
    }
    if (myPrompt.kind === 'KEEP_PER_TYPE_CHOICE') {
      const chosen: string[] = [];
      for (const bucket of [myPrompt.planeswalkerIds, myPrompt.creatureIds, myPrompt.artifactIds, myPrompt.enchantmentIds]) {
        const pick = bucket.find(cid => !chosen.includes(cid));
        if (pick) chosen.push(pick);
      }
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice: chosen.join(',') };
    }
    if (myPrompt.kind === 'HAND_CHOICE') {
      const handCards = player.zones.hand.map(id => state.cards[id]).filter(Boolean);
      const ranked = [...handCards].sort((a, b) => b.manaValue - a.manaValue);
      const need = Math.min(ranked.length, myPrompt.count);
      return {
        type: 'RESOLVE_HAND_CHOICE',
        seatIdx,
        promptId: myPrompt.id,
        cardIds: ranked.slice(0, need).map(c => c.id)
      };
    }
    if (myPrompt.kind === 'SCRY_SURVEIL') {
      return {
        type: 'RESOLVE_SCRY_SURVEIL',
        seatIdx,
        promptId: myPrompt.id,
        topIds: [...myPrompt.cardIds],
        bottomIds: [],
        graveyardIds: []
      };
    }
    if (myPrompt.kind === 'MULLIGAN_DECISION') {
      const handCards = player.zones.hand.map(id => state.cards[id]).filter(Boolean);
      const lands = handCards.filter(c => /\bland\b/i.test(getActiveFaceTypeLine(c)));
      const nonLands = handCards.filter(c => !/\bland\b/i.test(getActiveFaceTypeLine(c)));
      // Keep if 2-5 lands OR already mulliganed 2+ times
      const shouldKeep = (lands.length >= 2 && lands.length <= 5) || myPrompt.mulligansTaken >= 2 || handCards.length === 0;
      if (!shouldKeep) {
        return { type: 'TAKE_MULLIGAN', seatIdx, promptId: myPrompt.id };
      }
      const needBottom = Math.min(handCards.length, myPrompt.cardsToBottom);
      const bottomCardIds: string[] = [];
      if (needBottom > 0) {
        const ranked = [...nonLands].sort((a, b) => b.manaValue - a.manaValue).concat(lands);
        for (let i = 0; i < needBottom && i < ranked.length; i++) {
          bottomCardIds.push(ranked[i].id);
        }
      }
      return { type: 'KEEP_OPENING_HAND', seatIdx, promptId: myPrompt.id, bottomCardIds };
    }
    if (myPrompt.kind === 'LEGEND_RULE') {
      // Keep the legendary copy with the highest power+toughness or fewest damage
      const bestId = [...myPrompt.cardIds].sort((a, b) => {
        const da = state.derived.byCardId[a];
        const db = state.derived.byCardId[b];
        const scoreA = ((da?.power || 0) + (da?.toughness || 0)) - (da?.damage || 0);
        const scoreB = ((db?.power || 0) + (db?.toughness || 0)) - (db?.damage || 0);
        return scoreB - scoreA;
      })[0];
      return { type: 'RESOLVE_PROMPT', seatIdx, promptId: myPrompt.id, choice: bestId };
    }
    if (myPrompt.kind === 'REPLACEMENT_CHOICE') {
      // Prefer ADD_ONE before DOUBLE (maximizes counters/damage!)
      const addOne = myPrompt.candidateEffectIds.find(id => id.includes('scales'));
      return {
        type: 'RESOLVE_PROMPT',
        seatIdx,
        promptId: myPrompt.id,
        choice: addOne || myPrompt.candidateEffectIds[0]
      };
    }
    if (myPrompt.kind === 'ROLLBACK_VOTE') {
      return { type: 'VOTE_ROLLBACK', seatIdx, promptId: myPrompt.id, approve: true };
    }
  }

  // 2. Stack pending APNAP triggers if active player or owning triggers
  if (state.triggerQueue.length > 0 && state.triggerQueue.some(t => t.controllerSeat === seatIdx)) {
    return { type: 'STACK_ALL_TRIGGERS', seatIdx };
  }

  // 3. Only act when holding priority (or declaring blockers as defender!)
  const isMyTurn = state.activeSeat === seatIdx;
  const incomingAttackers = Object.values(state.combat.attackers).filter(a => a.targetSeat === seatIdx);

  // Declare Blockers heuristic (when defending!)
  if (state.step === 'DECLARE_BLOCKERS' && incomingAttackers.length > 0) {
    const alreadyBlocking = new Set(Object.keys(state.combat.blockers));
    const availableBlockers = player.zones.battlefield
      .filter(cid => !alreadyBlocking.has(cid))
      .map(cid => ({ card: state.cards[cid], derived: state.derived.byCardId[cid] }))
      .filter(x => x.card && !x.card.tapped && x.derived?.isCreature && x.derived.hasPT);

    if (availableBlockers.length > 0) {
      // First: complete any half-blocked Menace attacker (CR 702.110 requires 2+ blockers!)
      for (const atk of incomingAttackers) {
        const atkD = state.derived.byCardId[atk.attackerId];
        if (!atkD || !atkD.keywords.includes('Menace')) continue;
        const currentBlks = Object.values(state.combat.blockers).filter(b => b.attackerId === atk.attackerId);
        if (currentBlks.length === 1) {
          const second = availableBlockers.find(b => checkBlockLegality(atkD, b.derived, false).legal);
          if (second) {
            return { type: 'DECLARE_BLOCKER', seatIdx, blockerId: second.card.id, attackerId: atk.attackerId };
          }
        }
      }

      // Compute total unblocked incoming power to know if we're facing lethal!
      const unblockedThreats = incomingAttackers
        .filter(a => !Object.values(state.combat.blockers).some(b => b.attackerId === a.attackerId))
        .sort((a, b) => (state.derived.byCardId[b.attackerId]?.power || 0) - (state.derived.byCardId[a.attackerId]?.power || 0));
      const totalUnblockedDmg = unblockedThreats.reduce(
        (sum, a) => sum + Math.max(0, state.derived.byCardId[a.attackerId]?.power || 0),
        0
      );
      const facingLethal = totalUnblockedDmg >= player.life;

      for (const atk of unblockedThreats) {
        const atkD = state.derived.byCardId[atk.attackerId];
        if (!atkD || (atkD.power || 0) <= 0) continue;
        const legalBlks = availableBlockers.filter(b => checkBlockLegality(atkD, b.derived, false).legal);
        // CR 702.110: Menace requires 2+ blockers — only start blocking if we have at least 2 legal blockers!
        if (atkD.keywords.includes('Menace') && legalBlks.length < 2) continue;

        const chosen = legalBlks.find(b => {
          const killsAtk = (b.derived.power || 0) >= (atkD.toughness || 0) || b.derived.keywords.includes('Deathtouch');
          const survives = (atkD.power || 0) < (b.derived.toughness || 0) && !atkD.keywords.includes('Deathtouch');
          const goodTrade = killsAtk && (atkD.power || 0) >= (b.derived.power || 0);
          return survives || goodTrade || facingLethal || player.life <= 6;
        });
        if (chosen) {
          return {
            type: 'DECLARE_BLOCKER',
            seatIdx,
            blockerId: chosen.card.id,
            attackerId: atk.attackerId
          };
        }
      }
    }
  }

  // Must hold priority for everything else
  if (state.priority.holderSeat !== seatIdx) return null;

  // 3b. Instant-speed interaction (Counterspells on stack, instant removal during combat, EOT draw/Flash!)
  const playableNow = getPlayableHandCardIds(state, seatIdx);
  if (state.stack.length > 0) {
    const topSpell = state.stack[state.stack.length - 1];
    if (topSpell.kind === 'spell' && topSpell.controllerSeat !== seatIdx) {
      for (const cid of playableNow) {
        const c = state.cards[cid];
        const dsl = c ? compileCardDSL(c) : null;
        if (dsl?.spellEffects?.some(e => e.kind === 'COUNTER_SPELL')) {
          const { targets } = getLegalTargetsForCard(state, seatIdx, cid);
          const hit = targets.find(t => t.kind === 'stack' && t.id === topSpell.id);
          if (hit) {
            return { type: 'CAST_SPELL', seatIdx, cardId: cid, targets: [hit], autoTap: true };
          }
        }
      }
    }
  } else if (!isMyTurn && (state.step === 'DECLARE_ATTACKERS' || state.step === 'DECLARE_BLOCKERS' || state.step === 'END_STEP')) {
    // Instant-speed removal during opponent's combat, or Flash creatures / instant draw at opponent's End Step!
    for (const cid of playableNow) {
      const c = state.cards[cid];
      if (!c || /\bland\b/i.test(getActiveFaceTypeLine(c))) continue;
      const dsl = compileCardDSL(c);
      const isInstant = /\binstant\b/i.test(getActiveFaceTypeLine(c));
      const isFlash = dsl.keywords.includes('Flash');
      if (!isInstant && !isFlash) continue;

      if (isInstant && dsl.spellEffects?.some(e => e.kind === 'DEAL_DAMAGE' || e.kind === 'PAY_ENERGY_DAMAGE' || e.kind === 'DESTROY' || e.kind === 'EXILE' || e.kind === 'BOUNCE') && dsl.targetRequirement) {
        const { targets } = getLegalTargetsForCard(state, seatIdx, cid);
        const atkTarget = targets.find(t => t.kind === 'card' && t.id && Boolean(state.combat.attackers[t.id]));
        const oppCreature = targets.find(t => t.kind === 'card' && t.seatIdx !== seatIdx);
        const chosenTgt = atkTarget || (state.step === 'END_STEP' ? oppCreature : undefined);
        if (chosenTgt) {
          return { type: 'CAST_SPELL', seatIdx, cardId: cid, targets: [chosenTgt], autoTap: true };
        }
      } else if (state.step === 'END_STEP' && !dsl.targetRequirement) {
        if (isFlash || dsl.spellEffects?.some(e => e.kind === 'DRAW' || e.kind === 'SCRY_SURVEIL' || e.kind === 'CREATE_TOKEN')) {
          return { type: 'CAST_SPELL', seatIdx, cardId: cid, autoTap: true };
        }
      }
    }
  }

  // 4. Sorcery-speed Main Phase plays & targeted removal/burn (Empty stack, own turn)
  if (isMyTurn && (state.step === 'MAIN_1' || state.step === 'MAIN_2') && state.stack.length === 0) {
    // 4a. Play a land if available
    if (player.landsPlayedThisTurn < player.maxLandsPerTurn) {
      const landInHand = player.zones.hand.find(cid => /\bland\b/i.test(getActiveFaceTypeLine(state.cards[cid])));
      if (landInHand) {
        return { type: 'PLAY_LAND', seatIdx, cardId: landInHand };
      }
    }

    // 4a2. Crack untapped Fetchlands (Arid Mesa, Flooded Strand, Scalding Tarn, etc.) when life > 2
    if (player.life > 2) {
      for (const cid of player.zones.battlefield) {
        const c = state.cards[cid];
        if (!c || c.tapped) continue;
        const dsl = compileCardDSL(c);
        const fetchAb = dsl.activatedAbilities.find(a => a.kind === 'FETCH_LAND');
        if (fetchAb && (!fetchAb.lifeCost || player.life > fetchAb.lifeCost + 1)) {
          const subs = fetchAb.fetchSubtypes || [];
          const hasMatch = player.zones.library.some(lid => {
            const lc = state.cards[lid];
            return Boolean(lc && subs.some(sub => new RegExp(`\\b${sub}\\b`, 'i').test(getActiveFaceTypeLine(lc))));
          });
          if (hasMatch) {
            return { type: 'ACTIVATE_ABILITY', seatIdx, cardId: c.id, abilityIdx: fetchAb.actIdx };
          }
        }
      }
    }

    // 4a3. Activate Planeswalker loyalty abilities once per turn (CR 606.3)
    for (const cid of player.zones.battlefield) {
      const c = state.cards[cid];
      const d = state.derived.byCardId[cid];
      if (!c || !d?.isPlaneswalker || c.loyaltyUsedThisTurn || d.abilitiesRemoved) continue;
      const curLoy = c.counters.Loyalty ?? d.loyalty ?? 0;
      const dsl = compileCardDSL(c);
      const legalLoyAbs = dsl.activatedAbilities.filter(
        a => a.kind === 'LOYALTY' && curLoy + (a.loyaltyDelta || 0) >= 0
      );
      const scoreLoyaltyAbility = (ab: (typeof legalLoyAbs)[number]): number => {
        const delta = ab.loyaltyDelta || 0;
        const effs = ab.spellEffects || [];
        // Prefer Cataclysm-style ultimate when opponent has 3+ nonland permanents
        if (effs.some(e => e.kind === 'SACRIFICE_KEEP_ONE_PER_TYPE')) {
          const oppNonlands = state.players
            .filter(op => op.seatIdx !== seatIdx && !op.lost)
            .reduce((sum, op) => sum + op.zones.battlefield.filter(id => !state.derived.byCardId[id]?.isLand).length, 0);
          return oppNonlands >= 3 ? 100 : -10;
        }
        // Prefer 0: token + reflexive damage when controlling another red permanent or lacking board presence
        if (effs.some(e => e.kind === 'CREATE_TOKEN') && effs.some(e => e.kind === 'DEAL_DAMAGE' && e.conditionOtherColorPermanent)) {
          const reqCol = effs.find(e => e.conditionOtherColorPermanent)?.conditionOtherColorPermanent;
          const hasOtherColor = Boolean(
            reqCol &&
            player.zones.battlefield.some(id => id !== c.id && state.derived.byCardId[id]?.colors.includes(reqCol))
          );
          return hasOtherColor ? 80 : 35;
        }
        // Prefer +2 Cat buff when controlling 2+ Cats
        const catBuff = effs.find(e => e.kind === 'ADD_COUNTERS' && e.subtypeFilter);
        if (catBuff && catBuff.subtypeFilter) {
          const re = new RegExp(`\\b${catBuff.subtypeFilter}\\b`, 'i');
          const matches = player.zones.battlefield.filter(id => re.test(state.derived.byCardId[id]?.typeLine || '')).length;
          return matches >= 2 ? 75 : 20 + delta * 5;
        }
        return 30 + delta * 10;
      };
      const loyAbs = [...legalLoyAbs].sort((a, b) => scoreLoyaltyAbility(b) - scoreLoyaltyAbility(a));
      for (const ab of loyAbs) {
        if (ab.requiresTarget) {
          const { targets } = getLegalTargetsForCard(state, seatIdx, c.id);
          const oppTgt = targets.find(t => t.seatIdx !== seatIdx);
          if (!oppTgt) continue;
          return { type: 'ACTIVATE_ABILITY', seatIdx, cardId: c.id, abilityIdx: ab.actIdx, targets: [oppTgt] };
        }
        return { type: 'ACTIVATE_ABILITY', seatIdx, cardId: c.id, abilityIdx: ab.actIdx };
      }
    }

    // 4b. Cast targeted removal or burn on opponent's strongest threat (or opponent's face!)
    for (const cid of playableNow) {
      const c = state.cards[cid];
      if (!c || /\bland\b/i.test(getActiveFaceTypeLine(c))) continue;
      const dsl = compileCardDSL(c);

      // Modal spells (e.g. Abrade, Boros Charm): pick first mode with a valid opponent target (or untargeted mode)
      if (dsl.modalOptions?.length) {
        for (const mode of dsl.modalOptions) {
          if (mode.targetRequirement) {
            const { targets } = getLegalTargetsForCard(state, seatIdx, cid, mode.idx);
            const oppTgt = targets.find(t => t.seatIdx !== seatIdx);
            if (oppTgt) {
              return { type: 'CAST_SPELL', seatIdx, cardId: cid, chosenModeIdx: mode.idx, targets: [oppTgt], autoTap: true };
            }
          } else {
            return { type: 'CAST_SPELL', seatIdx, cardId: cid, chosenModeIdx: mode.idx, autoTap: true };
          }
        }
        continue;
      }

      if (!dsl.spellEffects?.length) continue;

      const isRemovalOrBurn = dsl.spellEffects.some(e => e.kind === 'DEAL_DAMAGE' || e.kind === 'PAY_ENERGY_DAMAGE' || e.kind === 'DESTROY' || e.kind === 'EXILE' || e.kind === 'BOUNCE');
      if (isRemovalOrBurn && dsl.targetRequirement) {
        const { targets } = getLegalTargetsForCard(state, seatIdx, cid);
        // Prefer opponent's highest-power creature first, then lowest-life opponent
        const oppCreatures = targets
          .filter(t => t.kind === 'card' && t.seatIdx !== seatIdx)
          .sort((a, b) => (state.derived.byCardId[b.id || '']?.power || 0) - (state.derived.byCardId[a.id || '']?.power || 0));
        const oppPlayers = targets
          .filter(t => t.kind === 'player' && t.seatIdx !== seatIdx)
          .sort((a, b) => (state.players[a.seatIdx ?? 0]?.life || 99) - (state.players[b.seatIdx ?? 0]?.life || 99));
        const chosenTarget: TargetRef | undefined = oppCreatures[0] || oppPlayers[0];
        if (chosenTarget) {
          return { type: 'CAST_SPELL', seatIdx, cardId: cid, targets: [chosenTarget], autoTap: true };
        }
      } else if (!dsl.targetRequirement && dsl.spellEffects.some(e => e.kind === 'DRAW' || e.kind === 'RAMP_BASIC_LAND' || e.kind === 'CREATE_TOKEN')) {
        return { type: 'CAST_SPELL', seatIdx, cardId: cid, autoTap: true };
      }
    }

    // 4c. Cast highest mana-value playable permanent on curve (respecting CR 106.6 restricted mana!)
    const castableIds = [...player.zones.hand, ...player.zones.command]
      .filter(cid => {
        const c = state.cards[cid];
        if (!c || /\bland\b/i.test(getActiveFaceTypeLine(c))) return false;
        if (/\binstant\b/i.test(getActiveFaceTypeLine(c)) && !/\bcreature\b/i.test(getActiveFaceTypeLine(c))) return false;
        const dsl = compileCardDSL(c);
        if (dsl.targetRequirement) return false;
        const cost = parseManaCost(c.manaCost);
        if (c.zone === 'command' && c.isCommander) cost.generic += player.commanderTax;
        return computeAutoTapChoices(state, seatIdx, cost, buildSpellSpendContext(c, state.derived.byCardId[cid])) !== null;
      })
      .sort((a, b) => (state.cards[b]?.manaValue || 0) - (state.cards[a]?.manaValue || 0));

    if (castableIds.length > 0) {
      const targetSpellId = castableIds[0];
      const spell = state.cards[targetSpellId];
      const cost = parseManaCost(spell.manaCost);
      if (spell.zone === 'command' && spell.isCommander) cost.generic += player.commanderTax;
      const spellCtx = buildSpellSpendContext(spell, state.derived.byCardId[targetSpellId]);

      if (canPayManaCostForContext(player.manaPool, player.restrictedMana, cost, spellCtx)) {
        return { type: 'CAST_SPELL', seatIdx, cardId: targetSpellId, payMana: true };
      }
      const plan = computeAutoTapChoices(state, seatIdx, cost, spellCtx);
      if (plan && plan.length > 0) {
        const firstTap = plan[0];
        return {
          type: 'ACTIVATE_MANA_ABILITY',
          seatIdx,
          cardId: firstTap.cardId,
          manaType: firstTap.produced[0]
        };
      }
    }
  }

  // 5. Declare Attackers heuristic (own turn, DECLARE_ATTACKERS)
  if (isMyTurn && state.step === 'DECLARE_ATTACKERS' && state.stack.length === 0) {
    // Pick weakest living opponent
    const opponents = state.players
      .filter(p => p.seatIdx !== seatIdx && !p.lost)
      .sort((a, b) => a.life - b.life);

    if (opponents.length > 0) {
      const targetOpp = opponents[0];
      const oppBlockers = targetOpp.zones.battlefield
        .map(cid => ({ card: state.cards[cid], d: state.derived.byCardId[cid] }))
        .filter(x => x.card && !x.card.tapped && x.d?.isCreature && x.d.hasPT);
      const maxOppPower = oppBlockers.reduce((m, b) => Math.max(m, b.d.power || 0), 0);
      const maxOppToughness = oppBlockers.reduce((m, b) => Math.max(m, b.d.toughness || 0), 0);

      const myReadyAttackers = player.zones.battlefield.filter(cid => {
        const c = state.cards[cid];
        const d = state.derived.byCardId[cid];
        return Boolean(c && !c.tapped && d?.isCreature && d.hasPT && (!c.summoningSick || d.keywords.includes('Haste')) && (d.power || 0) > 0 && checkAttackLegality(d).legal);
      });

      for (const cid of player.zones.battlefield) {
        if (state.combat.attackers[cid]) continue;
        const card = state.cards[cid];
        const d = state.derived.byCardId[cid];
        if (!card || card.tapped || !d || !d.isCreature || !d.hasPT) continue;
        if (card.summoningSick && !d.keywords.includes('Haste')) continue;
        if (!checkAttackLegality(d).legal) continue;
        if ((d.power || 0) <= 0) continue;

        const hasEvasion =
          d.cantBeBlocked ||
          (d.keywords.includes('Flying') && !oppBlockers.some(b => b.d.keywords.includes('Flying') || b.d.keywords.includes('Reach')));
        const survivesBestBlocker = oppBlockers.length === 0 || (d.toughness || 0) > maxOppPower || d.keywords.includes('Indestructible') || d.keywords.includes('First strike');
        const outnumbersBlockers = myReadyAttackers.length > oppBlockers.length;
        const goodVigilanceOrTrade = (d.keywords.includes('Vigilance') || myReadyAttackers.length >= oppBlockers.length) && (d.power || 0) >= maxOppToughness;

        if (hasEvasion || survivesBestBlocker || outnumbersBlockers || goodVigilanceOrTrade) {
          return {
            type: 'DECLARE_ATTACKER',
            seatIdx,
            cardId: cid,
            targetKind: 'player',
            targetSeat: targetOpp.seatIdx
          };
        }
      }
    }
  }

  // 6. Default: Pass Priority cleanly!
  return { type: 'PASS_PRIORITY', seatIdx };
}
