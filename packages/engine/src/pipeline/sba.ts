// ============================================================================
// @mind-sculptor/engine — Pipeline 3: CR 704 Iterative State-Based Actions (SBA) Loop
// ============================================================================

import { compileCardDSL } from '../dsl/compiler.js';
import { evaluateLayers } from './layers.js';
import { runReplacementPipeline } from './replacement.js';
import { hasProtectionFrom } from '../rules/nuances.js';
import type { CardObject, GameState } from '../types/index.js';

export interface SbaEventRecord {
  kind: 'PLAYER_LOST' | 'GAME_DRAW' | 'CREATURE_DIED' | 'PLANESWALKER_DIED' | 'AURA_UNATTACHED' | 'SAGA_SACRIFICED' | 'COUNTERS_ANNIHILATED' | 'TOKEN_CEASED' | 'LEGEND_RULE_PROMPT' | 'CITYS_BLESSING';
  seatIdx: number;
  cardId?: string;
  cardSnapshot?: CardObject;
  attachedCardIds?: string[];
  destination?: 'graveyard' | 'exile';
  message: string;
}

export interface SbaLoopResult {
  sbaEvents: SbaEventRecord[];
  iterations: number;
  pausedForPrompt: boolean;
}

/**
 * Runs CR 704 State-Based Actions repeatedly until a fixed point is reached
 * (re-evaluating CR 613 Layers before every iteration!).
 * Mutates `state` in place (called on an already-cloned state inside `reduce`).
 */
export function runSbaLoop(state: GameState): SbaLoopResult {
  const sbaEvents: SbaEventRecord[] = [];
  let iterations = 0;

  while (iterations < 16) {
    iterations++;
    state.derived = evaluateLayers(state);
    let anySbaOccurred = false;

    // 1. CR 704.5d: Tokens not on the battlefield cease to exist
    for (const player of state.players) {
      for (const z of ['graveyard', 'exile', 'hand', 'library', 'command'] as const) {
        const kept: string[] = [];
        for (const cid of player.zones[z]) {
          const c = state.cards[cid];
          if (c && c.isToken) {
            delete state.cards[cid];
            anySbaOccurred = true;
            sbaEvents.push({
              kind: 'TOKEN_CEASED',
              seatIdx: player.seatIdx,
              cardId: cid,
              message: `Token ${c.name} ceased to exist in ${z}.`
            });
          } else {
            kept.push(cid);
          }
        }
        player.zones[z] = kept;
      }
    }

    // 1b. CR 702.131b: Ascend / City's Blessing (continuous check whenever a player controls 10+ permanents and a permanent with Ascend)
    for (const player of state.players) {
      if (player.lost || player.hasCitysBlessing) continue;
      if (player.zones.battlefield.length >= 10) {
        const hasAscendPerm = player.zones.battlefield.some(cid => {
          const c = state.cards[cid];
          const d = state.derived.byCardId[cid];
          return Boolean(
            d?.keywords.includes('Ascend') ||
            c?.keywords.some(k => /^ascend$/i.test(k)) ||
            /\bascend\b/i.test(c?.oracleText || '')
          );
        });
        if (hasAscendPerm) {
          player.hasCitysBlessing = true;
          sbaEvents.push({
            kind: 'CITYS_BLESSING',
            seatIdx: player.seatIdx,
            message: `🏛️ ${player.name} gained the City's Blessing (Ascend — ${player.zones.battlefield.length} permanents)!`
          });
        }
      }
    }

    // 2. CR 704.5a / 704.5c / Commander 21: Player loss checks
    for (const player of state.players) {
      if (player.lost) continue;
      if (player.life <= 0) {
        player.lost = true;
        player.lostReason = '0 or less life';
        anySbaOccurred = true;
        sbaEvents.push({ kind: 'PLAYER_LOST', seatIdx: player.seatIdx, message: `${player.name} lost the game (0 or less life).` });
      } else if ((player.counters.poison || 0) >= 10) {
        player.lost = true;
        player.lostReason = '10 or more poison counters';
        anySbaOccurred = true;
        sbaEvents.push({ kind: 'PLAYER_LOST', seatIdx: player.seatIdx, message: `${player.name} lost the game (10+ poison counters).` });
      } else {
        for (const [srcSeatStr, dmg] of Object.entries(player.commanderDamageTaken)) {
          if (dmg >= 21) {
            player.lost = true;
            player.lostReason = `21+ commander damage from Seat ${Number(srcSeatStr) + 1}`;
            anySbaOccurred = true;
            sbaEvents.push({ kind: 'PLAYER_LOST', seatIdx: player.seatIdx, message: `${player.name} lost the game (${player.lostReason}).` });
            break;
          }
        }
      }
    }

    // Check winner or simultaneous draw (CR 104.4a) in multi-player game
    if (state.players.length > 1 && state.winnerSeat === null && !state.gameIsDraw) {
      const alive = state.players.filter(p => !p.lost);
      if (alive.length === 1) {
        state.winnerSeat = alive[0].seatIdx;
      } else if (alive.length === 0) {
        state.gameIsDraw = true;
        sbaEvents.push({
          kind: 'GAME_DRAW',
          seatIdx: state.activeSeat,
          message: 'All remaining players lost simultaneously — game is a draw (CR 104.4a).'
        });
      }
    }

    // 3. CR 704.5q: +1/+1 and -1/-1 counter annihilation
    for (const player of state.players) {
      for (const cid of player.zones.battlefield) {
        const card = state.cards[cid];
        if (!card) continue;
        const plus = card.counters['+1/+1'] || 0;
        const minus = card.counters['-1/-1'] || 0;
        if (plus > 0 && minus > 0) {
          const cancel = Math.min(plus, minus);
          card.counters['+1/+1'] = plus - cancel;
          card.counters['-1/-1'] = minus - cancel;
          if (card.counters['+1/+1'] <= 0) delete card.counters['+1/+1'];
          if (card.counters['-1/-1'] <= 0) delete card.counters['-1/-1'];
          anySbaOccurred = true;
          sbaEvents.push({
            kind: 'COUNTERS_ANNIHILATED',
            seatIdx: player.seatIdx,
            cardId: cid,
            message: `${cancel} pair(s) of +1/+1 and -1/-1 counters annihilated on ${card.name}.`
          });
        }
      }
    }

    // 4. CR 704.5f / 704.5g / 704.5h / 704.5i / 704.5m: Dying creatures, planeswalkers & unattached Auras
    const toMoveToGy: Array<{ seatIdx: number; cardId: string; reason: string; kind: 'CREATURE_DIED' | 'PLANESWALKER_DIED' | 'AURA_UNATTACHED' | 'SAGA_SACRIFICED' }> = [];

    for (const player of state.players) {
      for (const cid of player.zones.battlefield) {
        const card = state.cards[cid];
        const d = state.derived.byCardId[cid];
        if (!card || !d) continue;

        if (d.isCreature && d.hasPT) {
          const indest = d.keywords.includes('Indestructible');
          if ((d.toughness || 0) <= 0) {
            toMoveToGy.push({ seatIdx: player.seatIdx, cardId: cid, reason: '0 or less toughness', kind: 'CREATURE_DIED' });
          } else if (!indest && card.deathtouchDamageReceived) {
            toMoveToGy.push({ seatIdx: player.seatIdx, cardId: cid, reason: 'Deathtouch damage', kind: 'CREATURE_DIED' });
          } else if (!indest && d.damage > 0 && d.damage >= (d.toughness || 0)) {
            toMoveToGy.push({ seatIdx: player.seatIdx, cardId: cid, reason: `Lethal damage (${d.damage}/${d.toughness})`, kind: 'CREATURE_DIED' });
          }
        } else if (d.isPlaneswalker && d.loyalty <= 0) {
          toMoveToGy.push({ seatIdx: player.seatIdx, cardId: cid, reason: '0 loyalty', kind: 'PLANESWALKER_DIED' });
        } else if (d.isAura) {
          const host = card.attachedTo ? state.cards[card.attachedTo] : null;
          const hostD = host ? state.derived.byCardId[host.id] : undefined;
          if (!host || host.zone !== 'battlefield') {
            toMoveToGy.push({ seatIdx: player.seatIdx, cardId: cid, reason: 'Unattached Aura', kind: 'AURA_UNATTACHED' });
          } else if (hasProtectionFrom(hostD, d)) {
            toMoveToGy.push({ seatIdx: player.seatIdx, cardId: cid, reason: `Host has Protection from ${d.name} (CR 702.16c)`, kind: 'AURA_UNATTACHED' });
          }
        } else if (card.attachedTo) {
          // Equipment attached to missing permanent or host with Protection becomes unattached (CR 704.5n / 702.16d)
          const host = state.cards[card.attachedTo];
          const hostD = host ? state.derived.byCardId[host.id] : undefined;
          if (!host || host.zone !== 'battlefield' || hasProtectionFrom(hostD, d)) {
            card.attachedTo = null;
          }
        }

        // CR 714.4: Sacrifice Saga once Lore counters >= final chapter and no chapter ability of it is on stack/queue/prompt
        if (/\bsaga\b/i.test(d.typeLine)) {
          const dsl = compileCardDSL(card);
          const finalCh = dsl.sagaFinalChapter || 0;
          if (finalCh > 0 && (card.counters.Lore || 0) >= finalCh) {
            const onStack = state.stack.some(s => s.sourceCardId === cid);
            const inQueue = state.triggerQueue.some(t => t.sourceCardId === cid);
            const hasPrompt = state.prompts.some(
              p =>
                ('cardId' in p && p.cardId === cid) ||
                ('sourceCardId' in p && p.sourceCardId === cid) ||
                (p.kind === 'MAY_TRIGGER' && p.stackItem.sourceCardId === cid) ||
                (p.kind === 'HAND_CHOICE' && p.sourceName === d.name)
            );
            if (!onStack && !inQueue && !hasPrompt) {
              toMoveToGy.push({
                seatIdx: player.seatIdx,
                cardId: cid,
                reason: `Final chapter (${finalCh}) reached — CR 714.4`,
                kind: 'SAGA_SACRIFICED'
              });
            }
          }
        }
      }
    }

    for (const item of toMoveToGy) {
      const card = state.cards[item.cardId];
      if (!card || card.zone !== 'battlefield') continue;
      const snapshot = structuredClone(card);
      // CR 603.10a: Capture Equipment/Auras attached to this permanent right before it leaves the battlefield!
      const attachedCardIds: string[] = [];
      for (const p of state.players) {
        for (const bcid of p.zones.battlefield) {
          if (state.cards[bcid]?.attachedTo === item.cardId) attachedCardIds.push(bcid);
        }
      }

      // Run CR 614 replacement pipeline (e.g. Rest in Peace exiles instead of graveyard!)
      const repRes = runReplacementPipeline(
        state,
        {
          kind: 'ZONE_CHANGE',
          seatIdx: card.ownerSeat,
          cardId: card.id,
          fromZone: 'battlefield',
          toZone: 'graveyard',
          appliedReplacementIds: []
        },
        { autoOrder: true }
      );
      const finalDest = repRes.event.toZone === 'exile' ? 'exile' : 'graveyard';

      // Remove from controller's battlefield
      const ctrlPlayer = state.players[item.seatIdx];
      if (ctrlPlayer) {
        ctrlPlayer.zones.battlefield = ctrlPlayer.zones.battlefield.filter(id => id !== item.cardId);
      }
      // Clear combat declarations for removed card
      delete state.combat.attackers[item.cardId];
      delete state.combat.blockers[item.cardId];

      // Move to owner's destination zone (tokens will cease to exist on next SBA pass!)
      card.zone = finalDest;
      card.controllerSeat = card.ownerSeat;
      card.tapped = false;
      card.damage = 0;
      card.deathtouchDamageReceived = false;
      card.counters = {};
      card.attachedTo = null;
      card.ptMod = '';
      card.noUntap = false;
      // CR 712.8a: In any zone other than the battlefield, a transforming DFC has only its front-face characteristics
      if (card.faces && card.faces.length > 0) {
        card.activeFaceIndex = 0;
        if (card.faces[0].img) card.img = card.faces[0].img;
      }
      card.dsl = undefined;
      const ownerPlayer = state.players[card.ownerSeat];
      if (ownerPlayer) {
        ownerPlayer.zones[finalDest].push(card.id);
      }

      anySbaOccurred = true;
      sbaEvents.push({
        kind: item.kind,
        seatIdx: item.seatIdx,
        cardId: item.cardId,
        cardSnapshot: snapshot,
        attachedCardIds,
        destination: finalDest,
        message: `${snapshot.name} (${item.reason}) -> ${finalDest}${finalDest === 'exile' ? ' (replaced)' : ''}.`
      });
    }

    // 5. CR 704.5j: Legend Rule — if a player controls 2+ legendary permanents with the same name
    let legendPromptAdded = false;
    const alreadyHasLegendPrompt = state.prompts.some(p => p.kind === 'LEGEND_RULE');
    if (!alreadyHasLegendPrompt) {
      for (const player of state.players) {
        const byLegendName = new Map<string, string[]>();
        for (const cid of player.zones.battlefield) {
          const d = state.derived.byCardId[cid];
          if (!d || !d.isLegendary) continue;
          const key = d.name.trim().toLowerCase();
          const list = byLegendName.get(key) || [];
          list.push(cid);
          byLegendName.set(key, list);
        }
        for (const [, ids] of byLegendName) {
          if (ids.length >= 2) {
            const legendName = state.derived.byCardId[ids[0]]?.name || 'Legendary';
            state.prompts.push({
              id: `legend_${state.seq}_${player.seatIdx}_${ids[0]}`,
              kind: 'LEGEND_RULE',
              seatIdx: player.seatIdx,
              legendName,
              cardIds: ids
            });
            sbaEvents.push({
              kind: 'LEGEND_RULE_PROMPT',
              seatIdx: player.seatIdx,
              message: `Legend Rule: ${player.name} controls ${ids.length} copies of ${legendName} — choose 1 to keep.`
            });
            legendPromptAdded = true;
            break;
          }
        }
        if (legendPromptAdded) break;
      }
    }

    if (legendPromptAdded) {
      state.derived = evaluateLayers(state);
      return { sbaEvents, iterations, pausedForPrompt: true };
    }

    if (!anySbaOccurred) break;
  }

  state.derived = evaluateLayers(state);
  return { sbaEvents, iterations, pausedForPrompt: false };
}
