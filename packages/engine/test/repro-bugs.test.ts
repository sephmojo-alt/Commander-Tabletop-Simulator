import { describe, expect, it } from 'vitest';
import { createInitialGameState, reduce } from '../src';
import type { CardInstance } from '../src/types';

function makeCard(id: string, name: string, seat: number, overrides: Partial<CardInstance> = {}): CardInstance {
  return {
    id,
    oracleId: id,
    name,
    manaCost: '{W}',
    manaValue: 1,
    typeLine: 'Creature — Human Cleric',
    oracleText: '',
    colors: ['W'],
    colorIdentity: ['W'],
    basePower: '1',
    baseToughness: '2',
    baseLoyalty: '',
    keywords: [],
    img: '',
    activeFaceIndex: 0,
    ownerSeat: seat,
    controllerSeat: seat,
    zone: 'hand',
    isToken: false,
    isCommander: false,
    tapped: false,
    summoningSick: false,
    faceDown: false,
    faceDownKind: '',
    counters: {},
    damage: 0,
    attachedTo: null,
    noUntap: false,
    ptMod: '',
    timestamp: 1,
    enteredZoneSeq: 1,
    ...overrides,
  };
}

describe('Reported gameplay bugs (feat/mind-sculptor)', () => {
  it('casting a second Guide of Souls after the first is destroyed puts it on the stack/battlefield', () => {
    let state = createInitialGameState({ format: 'MODERN', rulesMode: 'STRICT', rngSeed: 42 });
    state.match.status = 'IN_GAME';
    state.step = 'MAIN_1';
    state.activeSeat = 0;
    state.priority.holderSeat = 0;

    const plains = makeCard('plains_1', 'Plains', 0, {
      manaCost: '',
      manaValue: 0,
      typeLine: 'Basic Land — Plains',
      oracleText: '({T}: Add {W}.)',
      zone: 'battlefield',
    });
    const guide1 = makeCard('guide_1', 'Guide of Souls', 0, {
      zone: 'graveyard',
      oracleText: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
    });
    const guide2 = makeCard('guide_2', 'Guide of Souls', 0, {
      zone: 'hand',
      oracleText: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
    });

    state.cards = { plains_1: plains, guide_1: guide1, guide_2: guide2 };
    state.players[0]!.zones.battlefield = ['plains_1'];
    state.players[0]!.zones.graveyard = ['guide_1'];
    state.players[0]!.zones.hand = ['guide_2'];

    const tapRes = reduce(state, { type: 'TAP_FOR_MANA', seatIdx: 0, cardId: 'plains_1', color: 'W' });
    state = tapRes.state;
    const castRes = reduce(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: 'guide_2' });
    expect(castRes.warnings).toHaveLength(0);
    expect(castRes.state.stack.length).toBe(1);
    expect(castRes.state.cards['guide_2']?.zone).toBe('stack');
  });

  it('does not auto-pass priority for human player with an instant in hand when moving from MAIN_1 to combat', () => {
    let state = createInitialGameState({ format: 'MODERN', rulesMode: 'STRICT', rngSeed: 42 });
    state.match.status = 'IN_GAME';
    state.step = 'MAIN_1';
    state.activeSeat = 1; // AI's turn
    state.priority.holderSeat = 1;
    state.players[0]!.isAI = false;
    state.players[1]!.isAI = true;

    const mountain = makeCard('m_0', 'Mountain', 0, {
      manaCost: '',
      manaValue: 0,
      typeLine: 'Basic Land — Mountain',
      oracleText: '({T}: Add {R}.)',
      zone: 'battlefield',
    });
    const bolt = makeCard('bolt_0', 'Lightning Bolt', 0, {
      manaCost: '{R}',
      manaValue: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
      zone: 'hand',
    });
    state.cards = { m_0: mountain, bolt_0: bolt };
    state.players[0]!.zones.battlefield = ['m_0'];
    state.players[0]!.zones.hand = ['bolt_0'];

    const passRes = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 });
    // Human player (seat 0) has Lightning Bolt + Mountain -> must receive priority in MAIN_1 before advancing to combat!
    expect(passRes.state.step).toBe('MAIN_1');
    expect(passRes.state.priority.holderSeat).toBe(0);
  });
});
