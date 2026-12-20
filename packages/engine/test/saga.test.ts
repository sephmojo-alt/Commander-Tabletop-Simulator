import { describe, expect, it } from 'vitest';
import { createInitialGameState, reduce } from '../src/index.js';
import type { GameState } from '../src/types/index.js';

function makeFableCard() {
  return {
    name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
    manaCost: '{2}{R}',
    manaValue: 3,
    typeLine: 'Enchantment — Saga // Enchantment Creature — Goblin Shaman',
    oracleText:
      '(As this Saga enters and after your draw step, add a lore counter.)\nI — Create a 2/2 red Goblin Shaman creature token with "Whenever this token attacks, create a Treasure token."\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed under your control.',
    colors: ['R' as const],
    colorIdentity: ['R' as const],
    keywords: [],
    faces: [
      {
        name: 'Fable of the Mirror-Breaker',
        manaCost: '{2}{R}',
        typeLine: 'Enchantment — Saga',
        oracleText:
          '(As this Saga enters and after your draw step, add a lore counter.)\nI — Create a 2/2 red Goblin Shaman creature token with "Whenever this token attacks, create a Treasure token."\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed under your control.',
        colors: ['R' as const],
        img: 'https://cards.scryfall.io/normal/front/fable.jpg'
      },
      {
        name: 'Reflection of Kiki-Jiki',
        manaCost: '',
        typeLine: 'Enchantment Creature — Goblin Shaman',
        oracleText: '{1}, {T}: Create a token that\'s a copy of another target nonlegendary creature you control, except it has haste. Sacrifice it at the beginning of the next end step.',
        colors: ['R' as const],
        power: '2',
        toughness: '2',
        img: 'https://cards.scryfall.io/normal/back/reflection.jpg'
      }
    ]
  };
}

function makeElderDragonWarCard() {
  return {
    name: 'The Elder Dragon War',
    manaCost: '{2}{R}{R}',
    manaValue: 4,
    typeLine: 'Enchantment — Saga',
    oracleText:
      'Read ahead (Choose a chapter and start with that many lore counters. Add one after your draw step. Skipped chapters don\'t trigger.)\nI — The Elder Dragon War deals 2 damage to each creature and each opponent.\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Create a 4/4 red Dragon creature token with flying.',
    colors: ['R' as const],
    colorIdentity: ['R' as const],
    keywords: ['Read ahead']
  };
}

function makeNoLoreSagaCard() {
  return {
    name: 'Dormant Chronicle',
    manaCost: '{1}{W}',
    manaValue: 2,
    typeLine: 'Enchantment — Saga',
    oracleText:
      'Dormant Chronicle enters with no lore counters on it.\nI — Create a 1/1 white Soldier creature token.\nII — Draw a card.',
    colors: ['W' as const],
    colorIdentity: ['W' as const],
    keywords: []
  };
}

function initTwoPlayerState(): GameState {
  const state = createInitialGameState({
    format: 'MODERN',
    rulesMode: 'STRICT',
    rngSeed: 714
  });
  state.match.status = 'IN_GAME';
  state.step = 'MAIN_1';
  state.activeSeat = 0;
  state.priority.holderSeat = 0;
  state.priority.passedSeats = [];
  return state;
}

function injectCardIntoHand(state: GameState, seatIdx: number, id: string, raw: ReturnType<typeof makeFableCard> | ReturnType<typeof makeElderDragonWarCard> | ReturnType<typeof makeNoLoreSagaCard>): GameState {
  const next = structuredClone(state);
  next.cards[id] = {
    id,
    name: raw.name,
    manaCost: raw.manaCost,
    manaValue: raw.manaValue,
    typeLine: raw.typeLine,
    oracleText: raw.oracleText,
    colors: [...raw.colors],
    colorIdentity: [...raw.colorIdentity],
    basePower: '',
    baseToughness: '',
    baseLoyalty: '',
    keywords: [...raw.keywords],
    img: '',
    faces: 'faces' in raw ? raw.faces : undefined,
    activeFaceIndex: 0,
    isToken: false,
    isCommander: false,
    ownerSeat: seatIdx,
    controllerSeat: seatIdx,
    zone: 'hand',
    timestamp: next.nextTimestamp++,
    tapped: false,
    summoningSick: false,
    faceDown: false,
    faceDownKind: '',
    counters: {},
    damage: 0,
    attachedTo: null,
    ptMod: '',
    noUntap: false,
    notes: ''
  };
  next.players[seatIdx].zones.hand.push(id);
  return next;
}

describe('CR 714 Sagas & CR 702.155 Read Ahead in @mind-sculptor/engine', () => {
  it('Fable of the Mirror-Breaker enters with 1 Lore counter, triggers Chapter I, creates Goblin Shaman token, rummages on Chapter II, and transforms on Chapter III', () => {
    let state = initTwoPlayerState();
    state = injectCardIntoHand(state, 0, 'fable_1', makeFableCard());
    // Add 3 cards in hand + library for rummage test
    for (let i = 0; i < 4; i++) {
      state = injectCardIntoHand(state, 0, `filler_${i}`, {
        name: `Mountain ${i}`,
        manaCost: '',
        manaValue: 0,
        typeLine: 'Basic Land — Mountain',
        oracleText: '{T}: Add {R}.',
        colors: [],
        colorIdentity: ['R'],
        keywords: []
      });
    }
    state.players[0].zones.library.push('filler_2', 'filler_3');
    state.players[0].zones.hand = state.players[0].zones.hand.filter(id => id !== 'filler_2' && id !== 'filler_3');
    state.cards['filler_2'].zone = 'library';
    state.cards['filler_3'].zone = 'library';
    state.players[0].manaPool.R = 3;

    // Cast Fable
    let res = reduce(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: 'fable_1' });
    state = res.state;
    // Resolve Fable onto battlefield (both pass priority)
    res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
    state = res.state;
    if (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }

    // CR 714.3a: Entered battlefield with 1 Lore counter and Chapter I queued!
    expect(state.cards['fable_1'].zone).toBe('battlefield');
    expect(state.cards['fable_1'].counters.Lore).toBe(1);
    expect(state.triggerQueue.some(t => t.sourceCardId === 'fable_1' && t.eventType === 'SAGA_CHAPTER')).toBe(true);

    // Stack & resolve Chapter I -> creates 2/2 Goblin Shaman token with attack Treasure trigger
    res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }
    const goblin = state.players[0].zones.battlefield
      .map(id => state.cards[id])
      .find(c => c.isToken && /goblin/i.test(c.typeLine));
    expect(goblin).toBeDefined();
    expect(goblin?.basePower).toBe('2');
    expect(goblin?.oracleText).toContain('Treasure');

    // Advance to next Main 1 (CR 714.3b) -> Lore becomes 2, Chapter II rummage triggers!
    state.step = 'DRAW';
    res = reduce(state, { type: 'ADVANCE_STEP', seatIdx: 0 });
    state = res.state;
    expect(state.cards['fable_1'].counters.Lore).toBe(2);
    expect(state.triggerQueue.some(t => t.sourceCardId === 'fable_1' && t.triggerKey.endsWith('::2'))).toBe(true);

    res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }
    const handPrompt = state.prompts.find(p => p.kind === 'HAND_CHOICE');
    expect(handPrompt).toBeDefined();
    if (handPrompt && handPrompt.kind === 'HAND_CHOICE') {
      expect(handPrompt.upTo).toBe(true);
      const handBefore = state.players[0].zones.hand.length;
      res = reduce(state, {
        type: 'RESOLVE_HAND_CHOICE',
        seatIdx: 0,
        promptId: handPrompt.id,
        cardIds: [state.players[0].zones.hand[0]]
      });
      state = res.state;
      // Discarded 1 and drew 1 -> hand size preserved!
      expect(state.players[0].zones.hand.length).toBe(handBefore);
    }

    // Advance to 3rd Main 1 -> Lore becomes 3, Chapter III transforms into Reflection of Kiki-Jiki!
    state.step = 'DRAW';
    res = reduce(state, { type: 'ADVANCE_STEP', seatIdx: 0 });
    state = res.state;
    expect(state.cards['fable_1'].counters.Lore).toBe(3);
    expect(state.triggerQueue.some(t => t.sourceCardId === 'fable_1' && t.triggerKey.endsWith('::3'))).toBe(true);

    res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }
    expect(state.cards['fable_1'].zone).toBe('battlefield');
    expect(state.cards['fable_1'].activeFaceIndex).toBe(1);
    expect(state.cards['fable_1'].img).toBe('https://cards.scryfall.io/normal/back/reflection.jpg');
    expect(state.cards['fable_1'].counters.Lore || 0).toBe(0);
  });

  it('Read ahead Saga prompts to choose starting chapter, skips lower chapters (CR 702.155b), and sacrifices on final chapter SBA (CR 714.4)', () => {
    let state = initTwoPlayerState();
    state = injectCardIntoHand(state, 0, 'edw_1', makeElderDragonWarCard());
    state.players[0].manaPool.R = 4;
    const oppLifeBefore = state.players[1].life;

    let res = reduce(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: 'edw_1' });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }

    // Should prompt READ_AHEAD_CHOICE with 0 lore counters until chosen!
    const raPrompt = state.prompts.find(p => p.kind === 'READ_AHEAD_CHOICE');
    expect(raPrompt).toBeDefined();
    expect(state.cards['edw_1'].counters.Lore || 0).toBe(0);

    // Choose Chapter III!
    res = reduce(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: raPrompt!.id, choice: '3' });
    state = res.state;
    expect(state.cards['edw_1'].counters.Lore).toBe(3);
    // ONLY Chapter III should be queued — Chapters I & II skipped!
    expect(state.triggerQueue).toHaveLength(1);
    expect(state.triggerQueue[0].triggerKey.endsWith('::3')).toBe(true);

    // Stack & resolve Chapter III -> creates 4/4 Dragon token, opponent took ZERO Chapter I damage,
    // and CR 714.4 SBA sacrifices The Elder Dragon War to graveyard!
    res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }
    expect(state.players[1].life).toBe(oppLifeBefore);
    expect(state.players[0].zones.battlefield.some(id => /dragon/i.test(state.cards[id].typeLine))).toBe(true);
    expect(state.cards['edw_1'].zone).toBe('graveyard');
  });

  it('respects "enters with no lore counters" override on a Saga (0 lore counters, no Chapter I trigger)', () => {
    let state = initTwoPlayerState();
    state = injectCardIntoHand(state, 0, 'dormant_1', makeNoLoreSagaCard());
    state.players[0].manaPool.W = 2;

    let res = reduce(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: 'dormant_1' });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }

    expect(state.cards['dormant_1'].zone).toBe('battlefield');
    expect(state.cards['dormant_1'].counters.Lore || 0).toBe(0);
    expect(state.triggerQueue).toHaveLength(0);
    expect(state.prompts).toHaveLength(0);
  });
});
