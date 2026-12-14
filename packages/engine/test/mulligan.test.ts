import { describe, expect, it } from 'vitest';
import {
  createInitialGameState,
  decideNextAiAction,
  reduce,
  type Color
} from '../src/index.js';

const baseCard = {
  manaCost: '',
  manaValue: 0,
  oracleText: '',
  colors: [] as Color[],
  colorIdentity: [] as Color[],
  basePower: '',
  baseToughness: '',
  baseLoyalty: '',
  keywords: [] as string[],
  img: '',
  activeFaceIndex: 0,
  isToken: false,
  isCommander: false,
  tapped: false,
  summoningSick: false,
  faceDown: false,
  faceDownKind: '' as const,
  counters: {} as Record<string, number>,
  damage: 0,
  attachedTo: null,
  noUntap: false,
  ptMod: ''
};

function makeTestDeck(size: number) {
  return Array.from({ length: size }, (_, i) => ({
    ...baseCard,
    name: i % 3 === 0 ? `Island ${i}` : `Spell ${i}`,
    typeLine: i % 3 === 0 ? 'Basic Land — Island' : 'Instant',
    manaCost: i % 3 === 0 ? '' : '{1}{U}',
    manaValue: i % 3 === 0 ? 0 : 2
  }));
}

describe('Format-Aware London Mulligan & Opening Hand Automation (CR 103.5)', () => {
  it('Modern (1v1, 0 free mulligans): enforces bottoming exact N cards after N mulligans', () => {
    let state = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 1001
    });

    // Load 60-card deck with startOpeningHand: true
    state = reduce(state, {
      type: 'LOAD_DECK',
      seatIdx: 0,
      cards: makeTestDeck(60),
      shuffle: true,
      startOpeningHand: true
    }).state;

    expect(state.players[0].zones.hand.length).toBe(7);
    expect(state.players[0].zones.library.length).toBe(53);
    const p0 = state.prompts.find(p => p.kind === 'MULLIGAN_DECISION');
    expect(p0).toBeDefined();
    if (p0?.kind !== 'MULLIGAN_DECISION') throw new Error('expected mulligan prompt');
    expect(p0.freeMulligans).toBe(0);
    expect(p0.cardsToBottom).toBe(0);

    // 1st Mulligan -> draws 7, requires bottoming 1!
    state = reduce(state, { type: 'TAKE_MULLIGAN', seatIdx: 0, promptId: p0.id }).state;
    expect(state.players[0].zones.hand.length).toBe(7);
    expect(state.players[0].mulligansTaken).toBe(1);
    const p1 = state.prompts.find(p => p.kind === 'MULLIGAN_DECISION');
    expect(p1?.kind === 'MULLIGAN_DECISION' ? p1.cardsToBottom : -1).toBe(1);

    // Trying to keep with 0 bottom cards is strictly rejected!
    const badKeep = reduce(state, { type: 'KEEP_OPENING_HAND', seatIdx: 0, promptId: p0.id, bottomCardIds: [] });
    expect(badKeep.warnings.length).toBeGreaterThan(0);
    expect(badKeep.state.prompts.some(p => p.kind === 'MULLIGAN_DECISION')).toBe(true);
    expect(badKeep.state.players[0].openingHandKept).toBe(false);

    // 2nd Mulligan -> draws 7, requires bottoming 2!
    state = reduce(state, { type: 'TAKE_MULLIGAN', seatIdx: 0, promptId: p0.id }).state;
    const p2 = state.prompts.find(p => p.kind === 'MULLIGAN_DECISION');
    expect(p2?.kind === 'MULLIGAN_DECISION' ? p2.cardsToBottom : -1).toBe(2);

    // Keep by selecting exact 2 cards to put on bottom of library
    const [b1, b2] = state.players[0].zones.hand;
    state = reduce(state, {
      type: 'KEEP_OPENING_HAND',
      seatIdx: 0,
      promptId: p0.id,
      bottomCardIds: [b1, b2]
    }).state;

    expect(state.prompts.length).toBe(0);
    expect(state.players[0].openingHandKept).toBe(true);
    expect(state.players[0].zones.hand.length).toBe(5);
    expect(state.players[0].zones.library.length).toBe(55);
    // Chosen cards are at the very bottom of the library (indices 0 & 1)!
    expect(state.players[0].zones.library.slice(0, 2)).toEqual(expect.arrayContaining([b1, b2]));
  });

  it('Commander 4-Pod (CR 103.5c, 1 free mulligan): 1st mulligan keeps 7 with 0 bottom; 2nd mulligan bottoms 1', () => {
    let state = createInitialGameState({
      format: 'COMMANDER_4',
      players: [{ name: 'P1' }, { name: 'P2' }, { name: 'P3' }, { name: 'P4' }],
      seed: 2002
    });

    state = reduce(state, {
      type: 'LOAD_DECK',
      seatIdx: 0,
      cards: makeTestDeck(99),
      shuffle: true,
      startOpeningHand: true
    }).state;

    const p0 = state.prompts.find(p => p.kind === 'MULLIGAN_DECISION')!;
    expect(p0.kind === 'MULLIGAN_DECISION' && p0.freeMulligans).toBe(1);

    // 1st Mulligan in 4-Pod Commander -> FREE! 0 cards to bottom!
    state = reduce(state, { type: 'TAKE_MULLIGAN', seatIdx: 0, promptId: p0.id }).state;
    const p1 = state.prompts.find(p => p.kind === 'MULLIGAN_DECISION')!;
    expect(p1.kind === 'MULLIGAN_DECISION' ? p1.cardsToBottom : -1).toBe(0);

    // Keeping after free mulligan keeps all 7 cards!
    const keptFree = reduce(state, { type: 'KEEP_OPENING_HAND', seatIdx: 0, promptId: p0.id, bottomCardIds: [] }).state;
    expect(keptFree.players[0].zones.hand.length).toBe(7);
    expect(keptFree.players[0].openingHandKept).toBe(true);

    // Take a 2nd mulligan instead -> now requires bottoming 1 card (leaving 6)!
    state = reduce(state, { type: 'TAKE_MULLIGAN', seatIdx: 0, promptId: p0.id }).state;
    const p2 = state.prompts.find(p => p.kind === 'MULLIGAN_DECISION')!;
    expect(p2.kind === 'MULLIGAN_DECISION' ? p2.cardsToBottom : -1).toBe(1);

    const toBottom = state.players[0].zones.hand[0];
    state = reduce(state, { type: 'KEEP_OPENING_HAND', seatIdx: 0, promptId: p0.id, bottomCardIds: [toBottom] }).state;
    expect(state.players[0].zones.hand.length).toBe(6);
    expect(state.players[0].zones.library[0]).toBe(toBottom);
  });

  it('Commander 1v1 enforces 0 free mulligans & AI bot resolves mulligan prompts automatically', () => {
    let state = createInitialGameState({
      format: 'COMMANDER_1V1',
      players: [{ name: 'Human' }, { name: 'Bot', isAI: true }],
      seed: 3003
    });

    state = reduce(state, {
      type: 'LOAD_DECK',
      seatIdx: 1,
      cards: makeTestDeck(99),
      shuffle: true,
      startOpeningHand: true
    }).state;

    const p0 = state.prompts.find(p => p.kind === 'MULLIGAN_DECISION')!;
    expect(p0.kind === 'MULLIGAN_DECISION' ? p0.freeMulligans : -1).toBe(0);

    // Drive AI until it keeps its opening hand
    let guard = 0;
    while (state.prompts.some(p => p.kind === 'MULLIGAN_DECISION') && guard++ < 5) {
      const act = decideNextAiAction(state, 1);
      expect(act).not.toBeNull();
      state = reduce(state, act!).state;
    }

    expect(state.players[1].openingHandKept).toBe(true);
    expect(state.prompts.length).toBe(0);
  });
});
