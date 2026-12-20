// ============================================================================
// @mind-sculptor/engine — Pipeline 4: APNAP Trigger Detection, Stack & Smart Auto-Pass
// ============================================================================

import { compileCardDSL } from '../dsl/compiler.js';
import { evaluateInterveningIf } from '../rules/nuances.js';
import { getActiveFaceOracleText, getActiveFaceTypeLine } from '../state.js';
import type {
  CardObject,
  GameState,
  QueuedTrigger,
  StepId,
  TriggerEventType
} from '../types/index.js';

export interface GameTriggerEvent {
  type: TriggerEventType;
  seatIdx: number;
  card?: CardObject;
  amount?: number;
  previouslyAttachedIds?: string[];
  affectedSeat?: number;
  previousLoreCount?: number;
  newLoreCount?: number;
  batchDedup?: Set<string>;
}

/**
 * Detects triggered abilities across all battlefield permanents in strict APNAP order
 * (Active Player first, then clockwise non-active players).
 * Skips Layer-6-silenced permanents (CR 613.6).
 */
export function detectApnapTriggers(state: GameState, event: GameTriggerEvent): QueuedTrigger[] {
  const numPlayers = state.players.length;
  if (!numPlayers) return [];

  const apnapSeats: number[] = [];
  for (let i = 0; i < numPlayers; i++) {
    const s = (state.activeSeat + i) % numPlayers;
    if (!state.players[s]?.lost) apnapSeats.push(s);
  }

  const matched: QueuedTrigger[] = [];

  const checkCard = (card: CardObject, controllerSeat: number, skipLayer6 = false) => {
    if (!card || card.faceDown) return;
    const derived = state.derived.byCardId[card.id];
    if (!skipLayer6 && derived && derived.abilitiesRemoved) return;

    const dsl = compileCardDSL(card);
    if (!dsl.triggers.length) return;

    const evCard = event.card;
    const evActiveFace = evCard?.faces?.[evCard.activeFaceIndex || 0];
    const evType = String(evActiveFace?.typeLine || evCard?.typeLine || '').toLowerCase();
    const evIsCreature = /\bcreature\b/.test(evType);
    const evIsLand = /\bland\b/.test(evType);
    const evIsArtifact = /\bartifact\b/.test(evType);
    const evIsEnchantment = /\benchantment\b/.test(evType);
    const evIsInstSorc = /\b(instant|sorcery)\b/.test(evType);
    const evIsToken = Boolean(evCard?.isToken);

    for (const trig of dsl.triggers) {
      if (trig.event !== event.type) continue;
      let fires = false;
      switch (event.type) {
        case 'PHASE_UPKEEP':
        case 'PHASE_DRAW':
        case 'PHASE_MAIN_1':
        case 'PHASE_BEGIN_COMBAT':
        case 'PHASE_MAIN_2':
        case 'PHASE_END_STEP':
          if (trig.scope === 'any_turn') fires = true;
          else if (trig.scope === 'self_turn') fires = event.seatIdx === controllerSeat;
          else if (trig.scope === 'opponent_turn') fires = event.seatIdx !== controllerSeat;
          break;
        case 'LANDFALL':
          if (evIsLand || event.type === 'LANDFALL') {
            if (trig.scope === 'any_land') fires = true;
            else if (trig.scope === 'your_land') fires = event.seatIdx === controllerSeat;
          }
          break;
        case 'ENTERS_BATTLEFIELD':
          if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
          else if (trig.scope === 'your_permanent_tapped') fires = Boolean(evCard && evCard.tapped && event.seatIdx === controllerSeat);
          else if (trig.scope === 'your_permanent') fires = Boolean(evCard && event.seatIdx === controllerSeat);
          else if (trig.scope === 'opponent_creature') fires = evIsCreature && event.seatIdx !== controllerSeat;
          else if (trig.scope === 'your_creature') fires = evIsCreature && event.seatIdx === controllerSeat;
          else if (trig.scope === 'other_your_creature') fires = evIsCreature && event.seatIdx === controllerSeat && evCard?.id !== card.id;
          else if (trig.scope.startsWith('other_your_subtype:')) {
            const sub = trig.scope.slice('other_your_subtype:'.length);
            fires = Boolean(
              event.seatIdx === controllerSeat &&
              evCard?.id !== card.id &&
              new RegExp(`\\b${sub}\\b`, 'i').test(evType)
            );
          }
          else if (trig.scope === 'any_creature') fires = evIsCreature;
          else if (trig.scope === 'other_any_creature') fires = evIsCreature && evCard?.id !== card.id;
          else if (trig.scope === 'your_artifact') fires = evIsArtifact && event.seatIdx === controllerSeat;
          else if (trig.scope === 'your_enchantment') fires = evIsEnchantment && event.seatIdx === controllerSeat;
          break;
        case 'DIES':
          if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
          else if (trig.scope === 'attached_host') {
            fires = Boolean(evCard && (card.attachedTo === evCard.id || event.previouslyAttachedIds?.includes(card.id)));
          }
          else if (trig.scope === 'your_creature') fires = evIsCreature && event.seatIdx === controllerSeat;
          else if (trig.scope === 'other_your_creature') fires = evIsCreature && event.seatIdx === controllerSeat && evCard?.id !== card.id;
          else if (trig.scope.startsWith('other_your_subtype:')) {
            const sub = trig.scope.slice('other_your_subtype:'.length);
            fires = Boolean(
              event.seatIdx === controllerSeat &&
              evCard?.id !== card.id &&
              new RegExp(`\\b${sub}\\b`, 'i').test(evType)
            );
          }
          else if (trig.scope === 'opponent_creature') fires = evIsCreature && event.seatIdx !== controllerSeat;
          else if (trig.scope === 'any_nontoken_creature') fires = evIsCreature && !evIsToken;
          else if (trig.scope === 'any_creature') fires = evIsCreature;
          break;
        case 'LEAVES_BATTLEFIELD':
          if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
          break;
        case 'SPELL_CAST':
          if (trig.scope === 'opponent_any') fires = event.seatIdx !== controllerSeat;
          else if (trig.scope === 'opponent_noncreature') fires = event.seatIdx !== controllerSeat && !evIsCreature;
          else if (trig.scope === 'you_any') fires = event.seatIdx === controllerSeat;
          else if (trig.scope === 'you_noncreature') fires = event.seatIdx === controllerSeat && !evIsCreature;
          else if (trig.scope === 'you_instant_sorcery') fires = event.seatIdx === controllerSeat && evIsInstSorc;
          else if (trig.scope === 'you_creature') fires = event.seatIdx === controllerSeat && evIsCreature;
          else if (trig.scope === 'you_artifact') fires = event.seatIdx === controllerSeat && evIsArtifact;
          else if (trig.scope === 'you_enchantment') fires = event.seatIdx === controllerSeat && evIsEnchantment;
          else if (trig.scope === 'any_noncreature') fires = !evIsCreature;
          else if (trig.scope === 'any_any') fires = true;
          break;
        case 'CARD_DRAWN':
          if (trig.scope === 'opponent') fires = event.seatIdx !== controllerSeat;
          else if (trig.scope === 'you') fires = event.seatIdx === controllerSeat;
          else if (trig.scope === 'any') fires = true;
          break;
        case 'ATTACKS':
          if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
          else if (trig.scope === 'attached_host') fires = Boolean(evCard && card.attachedTo === evCard.id);
          else if (trig.scope === 'your_creature') fires = event.seatIdx === controllerSeat;
          else if (trig.scope.startsWith('non_subtype:')) {
            const sub = trig.scope.slice('non_subtype:'.length);
            fires = Boolean(evIsCreature && event.seatIdx === controllerSeat && !new RegExp(`\\b${sub}\\b`, 'i').test(evType));
          } else if (trig.scope.startsWith('subtype:')) {
            const sub = trig.scope.slice('subtype:'.length);
            fires = Boolean(evIsCreature && event.seatIdx === controllerSeat && new RegExp(`\\b${sub}\\b`, 'i').test(evType));
          }
          break;
        case 'BLOCKS':
          if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
          break;
        case 'COMBAT_DAMAGE_PLAYER':
          if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
          else if (trig.scope === 'attached_host') fires = Boolean(evCard && card.attachedTo === evCard.id);
          else if (trig.scope === 'your_creature') fires = event.seatIdx === controllerSeat;
          else if (trig.scope.startsWith('non_subtype:')) {
            const sub = trig.scope.slice('non_subtype:'.length);
            fires = Boolean(evIsCreature && event.seatIdx === controllerSeat && !new RegExp(`\\b${sub}\\b`, 'i').test(evType));
          } else if (trig.scope.startsWith('subtype:')) {
            const sub = trig.scope.slice('subtype:'.length);
            fires = Boolean(evIsCreature && event.seatIdx === controllerSeat && new RegExp(`\\b${sub}\\b`, 'i').test(evType));
          }
          break;
        case 'LIFE_GAINED':
          if (trig.scope === 'you') fires = event.seatIdx === controllerSeat;
          break;
        case 'LIFE_LOST':
          if (trig.scope === 'opponent') fires = event.seatIdx !== controllerSeat;
          break;
        case 'TOKEN_CREATED':
          if (trig.scope === 'you') fires = event.seatIdx === controllerSeat;
          break;
        case 'SAGA_CHAPTER':
          if (evCard && evCard.id === card.id && trig.sagaChapter !== undefined) {
            const newLore = event.newLoreCount ?? (card.counters.Lore || 0);
            const prevLore = event.previousLoreCount ?? Math.max(0, newLore - (event.amount || 1));
            const crossed = prevLore < trig.sagaChapter && newLore >= trig.sagaChapter;
            // CR 702.155b: On the turn a Saga entered with Read ahead, chapters < chosen chapter do not trigger
            const skippedByReadAhead =
              card.readAheadEnteredTurn === state.turnNumber &&
              card.readAheadChapterChosen !== undefined &&
              trig.sagaChapter < card.readAheadChapterChosen;
            fires = crossed && !skippedByReadAhead;
          }
          break;
      }

      if (fires && evaluateInterveningIf(state, controllerSeat, trig.interveningIf, card.id)) {
        if (trig.batchOnce && event.batchDedup) {
          const batchKey = `${card.id}::${trig.triggerKey}`;
          if (event.batchDedup.has(batchKey)) continue;
          event.batchDedup.add(batchKey);
        }
        const activeFace = card.faces && card.faces[card.activeFaceIndex || 0];
        matched.push({
          id: `tr_${state.seq}_${card.id}_${trig.trigIdx}_${matched.length}`,
          sourceCardId: card.id,
          sourceName: derived ? derived.name : (activeFace?.name || card.name),
          sourceImg: activeFace?.img || card.img,
          controllerSeat,
          triggerKey: trig.triggerKey,
          eventType: event.type,
          optional: trig.optional,
          fullText: trig.fullText,
          effectText: trig.effectText,
          quickEffects: trig.quickEffects,
          spellEffects: trig.spellEffects,
          targetRequirement: trig.targetRequirement,
          affectedSeat: event.affectedSeat,
          triggeringCardId: event.card?.id,
          interveningIf: trig.interveningIf
        });
      }
    }
  };

  for (const sIdx of apnapSeats) {
    const player = state.players[sIdx];
    for (const cid of player.zones.battlefield) {
      const card = state.cards[cid];
      if (card) checkCard(card, sIdx, false);
    }
    // Self-dies / self-LTB check when card already left battlefield
    if ((event.type === 'DIES' || event.type === 'LEAVES_BATTLEFIELD') && event.card && event.seatIdx === sIdx) {
      if (!player.zones.battlefield.includes(event.card.id)) {
        checkCard(event.card, sIdx, true);
      }
    }
  }

  return matched;
}

/**
 * Smart Auto-Pass Check: returns true if `seatIdx` should automatically pass priority
 * right now based on:
 *   1. F6 Yield Until End of Turn (`yieldedUntilEotSeats`)
 *   2. "Always yield to this trigger" when top of stack matches `yieldedTriggerKeys[seatIdx]`
 *   3. Empty stack & seat has NO stop configured for the current step!
 */
export function shouldAutoPassPriority(state: GameState, seatIdx: number): boolean {
  const player = state.players[seatIdx];
  if (!player || player.lost) return true;

  // 1. Hold Priority
  if (state.priority.holdPrioritySeats.includes(seatIdx)) {
    return false;
  }

  // 1b. Never auto-pass a human player when the top item on The Stack targets them or a permanent they control
  // (CR 117.3: players always receive priority to respond before a targeted spell/ability completes!)
  if (state.stack.length > 0 && !player.isAI) {
    const top = state.stack[state.stack.length - 1];
    const yieldedKeys = state.priority.yieldedTriggerKeys[seatIdx] || [];
    const explicitlyYieldedThisTrigger = Boolean(top.triggerKey && yieldedKeys.includes(top.triggerKey));
    if (!explicitlyYieldedThisTrigger && top.targets.length > 0) {
      const targetsThisSeat = top.targets.some(t =>
        (t.kind === 'player' && t.seatIdx === seatIdx) ||
        (t.kind === 'card' && t.id && state.cards[t.id]?.controllerSeat === seatIdx) ||
        (t.kind === 'stack' && t.id && state.stack.some(s => s.id === t.id && s.controllerSeat === seatIdx))
      );
      if (targetsThisSeat) {
        return false;
      }
    }
  }

  // 1c. F6 Yield Until End of Turn
  if (state.priority.yieldedUntilEotSeats.includes(seatIdx)) {
    return true;
  }

  // 2. "Always yield to this trigger" (top of stack matches a yielded triggerKey)
  if (state.stack.length > 0) {
    const top = state.stack[state.stack.length - 1];
    const yieldedKeys = state.priority.yieldedTriggerKeys[seatIdx] || [];
    if (top.triggerKey && yieldedKeys.includes(top.triggerKey)) {
      return true;
    }
    return false;
  }

  // 3. Empty stack: never auto-pass a defending player who has incoming attackers in DECLARE_BLOCKERS (CR 509.1)
  if (
    state.step === 'DECLARE_BLOCKERS' &&
    Object.values(state.combat.attackers).some(a => a.targetSeat === seatIdx)
  ) {
    return false;
  }

  // 4. For human players, never auto-pass if they hold an Instant or Flash spell in hand
  if (!player.isAI) {
    const hasInstantSpeedInHand = player.zones.hand.some(cid => {
      const c = state.cards[cid];
      if (!c) return false;
      return /\binstant\b/i.test(getActiveFaceTypeLine(c)) || c.keywords.includes('Flash') || /\bflash\b/i.test(getActiveFaceOracleText(c));
    });
    if (hasInstantSpeedInHand) {
      return false;
    }
  }

  // 4. Empty stack: check configured step stops!
  const stepStop = state.priority.stops[seatIdx]?.[state.step as StepId];
  const isOwnTurn = seatIdx === state.activeSeat;
  if (!stepStop) return true; // No stop configured -> auto-pass!
  return isOwnTurn ? !stepStop.ownTurn : !stepStop.oppTurn;
}

export function getNextAliveSeat(state: GameState, fromSeat: number): number {
  const n = state.players.length;
  for (let offset = 1; offset <= n; offset++) {
    const idx = (fromSeat + offset) % n;
    if (!state.players[idx]?.lost) return idx;
  }
  return fromSeat;
}

export function getAliveSeats(state: GameState): number[] {
  return state.players.filter(p => !p.lost).map(p => p.seatIdx);
}
