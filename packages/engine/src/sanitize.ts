// ============================================================================
// @mind-sculptor/engine — Hidden-Information State Sanitizer (Anti-Cheat Projection)
// ============================================================================
// Used by the Authoritative WebSocket Server (and spectator mode) to strip
// private card data (opponents' hands, libraries, sideboards, face-down cards)
// before sending a GameState snapshot to a specific viewer seat.

import { cloneGameState } from './state.js';
import type { CardObject, GameState } from './types/index.js';

function createHiddenCardStub(card: CardObject, label: string): CardObject {
  return {
    id: card.id,
    name: label,
    manaCost: '',
    manaValue: 0,
    typeLine: card.faceDown && card.faceDownKind === 'morph' ? 'Creature' : 'Hidden Card',
    oracleText: '',
    colors: [],
    colorIdentity: [],
    basePower: card.faceDown && card.faceDownKind === 'morph' ? '2' : '',
    baseToughness: card.faceDown && card.faceDownKind === 'morph' ? '2' : '',
    baseLoyalty: '',
    keywords: [],
    img: '',
    activeFaceIndex: 0,
    isToken: false,
    isCommander: false,
    ownerSeat: card.ownerSeat,
    controllerSeat: card.controllerSeat,
    zone: card.zone,
    timestamp: card.timestamp,
    tapped: card.tapped,
    summoningSick: card.summoningSick,
    faceDown: true,
    faceDownKind: card.faceDownKind,
    counters: { ...card.counters },
    damage: card.damage,
    attachedTo: card.attachedTo,
    noUntap: card.noUntap,
    ptMod: card.ptMod
  };
}

/**
 * Projects a canonical server GameState into a safe view for `viewerSeat`.
 * Pass `viewerSeat = null` for spectators (cannot see ANY hidden zones).
 */
export function sanitizeStateForViewer(state: GameState, viewerSeat: number | null): GameState {
  const view = cloneGameState(state);

  // Never leak RNG seed to clients so players cannot predict draws or shuffles!
  view.rngSeed = 0;

  for (const player of view.players) {
    const isSelf = viewerSeat !== null && player.seatIdx === viewerSeat;

    // 1. Hand: hidden unless self OR handRevealedToAll
    if (!isSelf && !player.handRevealedToAll) {
      for (const cid of player.zones.hand) {
        const card = view.cards[cid];
        if (card) view.cards[cid] = createHiddenCardStub(card, 'Hidden Hand Card');
      }
    }

    // 2. Library: always hidden (even to self, except top card if playWithTopRevealed!)
    const libIds = player.zones.library;
    for (let i = 0; i < libIds.length; i++) {
      const isTop = i === libIds.length - 1;
      if (isTop && player.playWithTopRevealed) continue;
      const cid = libIds[i];
      const card = view.cards[cid];
      if (card) view.cards[cid] = createHiddenCardStub(card, 'Hidden Library Card');
    }

    // 3. Sideboard: hidden to opponents & spectators
    if (!isSelf) {
      for (const cid of player.zones.sideboard) {
        const card = view.cards[cid];
        if (card) view.cards[cid] = createHiddenCardStub(card, 'Hidden Sideboard Card');
      }
    }

    // 4. Face-down cards on battlefield / exile: hidden to non-controllers
    for (const z of ['battlefield', 'exile'] as const) {
      for (const cid of player.zones[z]) {
        const card = view.cards[cid];
        if (card && card.faceDown && !isSelf) {
          const label = card.faceDownKind === 'foretell'
            ? 'Foretold Card'
            : (card.faceDownKind === 'morph' ? 'Face-Down 2/2' : 'Face-Down Card');
          view.cards[cid] = createHiddenCardStub(card, label);
        }
      }
    }
  }

  return view;
}
