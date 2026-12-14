import { describe, expect, it } from 'vitest';
import { createInitialGameState, reduce } from '../src/index.js';

const baseCard = {
  manaCost: '',
  manaValue: 0,
  colors: [] as Array<'W' | 'U' | 'B' | 'R' | 'G'>,
  colorIdentity: [] as Array<'W' | 'U' | 'B' | 'R' | 'G'>,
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
  counters: {},
  damage: 0,
  attachedTo: null,
  noUntap: false,
  ptMod: ''
};

describe('Pipeline 4 — Combat Steps, Mana Payment, APNAP Triggers & Smart Auto-Pass', () => {
  it('resolves two-step First Strike combat & Deathtouch + Trample + Lifelink Commander damage', () => {
    let s = createInitialGameState({ format: 'COMMANDER_1V1' });
    // Seat 0: 3/2 First Strike + 5/5 Deathtouch Trample + 4/4 Double Strike Lifelink Commander
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: { ...baseCard, name: 'White Knight', typeLine: 'Creature — Knight', basePower: '3', baseToughness: '2', keywords: ['First strike'], oracleText: 'First strike' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: { ...baseCard, name: 'Apex Beast', typeLine: 'Creature — Beast', basePower: '5', baseToughness: '5', keywords: ['Deathtouch', 'Trample', 'Vigilance'], oracleText: 'Deathtouch, trample, vigilance' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: { ...baseCard, name: 'Aurelia', typeLine: 'Legendary Creature — Angel', basePower: '4', baseToughness: '4', isCommander: true, keywords: ['Double strike', 'Lifelink'], oracleText: 'Double strike, lifelink' }
    }).state;
    // Seat 1: 2/3 blocker (blocks First Strike 3/2 -> dies in First Strike step without dealing 2 back!) & 4/4 blocker (blocks Deathtouch Trample)
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: { ...baseCard, name: 'Hill Giant', typeLine: 'Creature — Giant', basePower: '2', baseToughness: '3', oracleText: '' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: { ...baseCard, name: 'Centaur Courser', typeLine: 'Creature — Centaur', basePower: '4', baseToughness: '4', oracleText: '' }
    }).state;

    const [knightId, beastId, aureliaId] = s.players[0].zones.battlefield;
    const [giantId, centaurId] = s.players[1].zones.battlefield;

    // Advance from MAIN_1 -> BEGIN_COMBAT -> DECLARE_ATTACKERS
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state;
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state;
    expect(s.step).toBe('DECLARE_ATTACKERS');

    s = reduce(s, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: knightId, targetKind: 'player', targetSeat: 1 }).state;
    s = reduce(s, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: beastId, targetKind: 'player', targetSeat: 1 }).state;
    s = reduce(s, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: aureliaId, targetKind: 'player', targetSeat: 1 }).state;

    // Vigilance keeps Apex Beast untapped!
    expect(s.cards[beastId].tapped).toBe(false);
    expect(s.cards[knightId].tapped).toBe(true);

    // Advance to DECLARE_BLOCKERS
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state;
    expect(s.step).toBe('DECLARE_BLOCKERS');

    s = reduce(s, { type: 'DECLARE_BLOCKER', seatIdx: 1, blockerId: giantId, attackerId: knightId }).state;
    s = reduce(s, { type: 'DECLARE_BLOCKER', seatIdx: 1, blockerId: centaurId, attackerId: beastId }).state;

    s = reduce(s, { type: 'RESOLVE_COMBAT_DAMAGE', seatIdx: 0 }).state;

    // Hill Giant died in First Strike step -> White Knight survived with 0 damage!
    expect(s.cards[giantId].zone).toBe('graveyard');
    expect(s.cards[knightId].zone).toBe('battlefield');
    expect(s.cards[knightId].damage).toBe(0);

    // Centaur Courser took 1 Deathtouch -> died; 4 Trample + 8 Double Strike = 12 total damage to Seat 1 (30 -> 18)
    expect(s.cards[centaurId].zone).toBe('graveyard');
    expect(s.players[1].life).toBe(18);
    expect(s.players[1].commanderDamageTaken[0]).toBe(8);
    // Seat 0 gained 8 life from Aurelia Lifelink (30 -> 38)
    expect(s.players[0].life).toBe(38);
  });

  it('taps lands for mana, casts spells with mana validation, and supports "Always yield to this trigger" auto-pass', () => {
    let s = createInitialGameState({ format: 'MODERN' });
    // Seat 0 has a Forest on BF and Llanowar Elves ({G}) in hand
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: { ...baseCard, name: 'Forest', typeLine: 'Basic Land — Forest', oracleText: '' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: { ...baseCard, name: 'Llanowar Elves', manaCost: '{G}', manaValue: 1, typeLine: 'Creature — Elf Druid', basePower: '1', baseToughness: '1', colors: ['G'], oracleText: '{T}: Add {G}.' }
    }).state;
    // Seat 1 has Rhystic Study on battlefield
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: { ...baseCard, name: 'Rhystic Study', manaCost: '{2}{U}', manaValue: 3, typeLine: 'Enchantment', colors: ['U'], oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.' }
    }).state;

    const forestId = s.players[0].zones.battlefield[0];
    const elfId = s.players[0].zones.hand[0];

    // Trying to cast with payMana: true before tapping Forest warns and does not cast
    const failedCast = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: elfId, payMana: true });
    expect(failedCast.warnings.length).toBeGreaterThan(0);
    expect(failedCast.state.stack.length).toBe(0);

    // Tap Forest for {G}, then cast Llanowar Elves
    s = reduce(s, { type: 'ACTIVATE_MANA_ABILITY', seatIdx: 0, cardId: forestId }).state;
    expect(s.players[0].manaPool.G).toBe(1);
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: elfId, payMana: true }).state;
    expect(s.players[0].manaPool.G).toBe(0);
    expect(s.stack.length).toBe(1);
    expect(s.triggerQueue.length).toBe(1);
    const trigKey = s.triggerQueue[0].triggerKey;

    // Stack Rhystic Study trigger
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    expect(s.stack.length).toBe(2);

    // Seat 1 configures "Always yield to this trigger" on Rhystic Study
    s = reduce(s, { type: 'TOGGLE_YIELD_TRIGGER', seatIdx: 1, triggerKey: trigKey }).state;

    // Now when Seat 0 passes priority once, Seat 1 AUTO-PASSES because of Always Yield -> Rhystic Study trigger immediately resolves!
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    expect(s.stack.length).toBe(1);
    expect(s.stack[0].name).toBe('Llanowar Elves');
  });
});
