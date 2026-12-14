import { describe, expect, it } from 'vitest';
import {
  compileCardDSL,
  createInitialGameState,
  decideNextAiAction,
  reduce,
  registerCardDSL,
  validateCardDSL
} from '../src/index.js';

describe('CardDSL Schema, Compiler Registry & Heuristic AI Simulation', () => {
  it('compiles & schema-validates a suite of iconic MTG cards (static, replacement, trigger, mana)', () => {
    const staples = [
      { name: 'Sol Ring', typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.', keywords: [] },
      { name: 'Rhystic Study', typeLine: 'Enchantment', oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.', keywords: [] },
      { name: 'Smothering Tithe', typeLine: 'Enchantment', oracleText: 'Whenever an opponent draws a card, that player may pay {2}. If the player doesn\'t, you create a Treasure token.', keywords: [] },
      { name: 'Doubling Season', typeLine: 'Enchantment', oracleText: 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.', keywords: [] },
      { name: 'Rest in Peace', typeLine: 'Enchantment', oracleText: 'If a card or token would be put into a graveyard from anywhere, exile it instead.', keywords: [] },
      { name: 'Blood Moon', typeLine: 'Enchantment', oracleText: 'Nonbasic lands are Mountains.', keywords: [] },
      { name: 'Humility', typeLine: 'Enchantment', oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.', keywords: [] },
      { name: 'Skullclamp', typeLine: 'Artifact — Equipment', oracleText: 'Equipped creature gets +1/-1.\nWhenever equipped creature dies, draw two cards.', keywords: [] },
      { name: 'Monastery Swiftspear', typeLine: 'Creature — Human Monk', oracleText: 'Haste\nProwess', keywords: ['Haste', 'Prowess'] },
      { name: 'Phyrexian Arena', typeLine: 'Enchantment', oracleText: 'At the beginning of your upkeep, you draw a card and you lose 1 life.', keywords: [] }
    ];

    for (const c of staples) {
      const dsl = compileCardDSL({ ...c, activeFaceIndex: 0 });
      const check = validateCardDSL(dsl);
      expect(check.valid, `${c.name}: ${check.errors.join(', ')}`).toBe(true);
    }

    // Registered Sol Ring produces {C}{C}
    const solDsl = compileCardDSL({ name: 'Sol Ring', typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.', keywords: [], activeFaceIndex: 0 });
    expect(solDsl.activatedAbilities[0]?.producesMana).toEqual(['C', 'C']);

    // Custom DSL registration works
    registerCardDSL('Custom Test Relic', {
      schemaVersion: 1,
      keywords: ['Indestructible'],
      toxicValue: 0,
      cantBeBlocked: false,
      continuousEffects: [],
      replacementEffects: [],
      triggers: [],
      activatedAbilities: []
    });
    const custom = compileCardDSL({ name: 'Custom Test Relic', typeLine: 'Artifact', oracleText: '', keywords: [], activeFaceIndex: 0 });
    expect(custom.keywords).toContain('Indestructible');
  });

  it('runs a full automated AI-vs-AI multi-turn game cleanly (lands, mana, casting, attacking, blocking, combat)', () => {
    let state = createInitialGameState({
      format: 'MODERN',
      seed: 2026,
      players: [
        { id: 'ai_1', name: 'Bot Alpha', isAI: true },
        { id: 'ai_2', name: 'Bot Beta', isAI: true }
      ]
    });

    const mkDeck = (color: 'G' | 'W', landName: string, creatureName: string, extraKws: string[] = []) => [
      ...Array.from({ length: 12 }, () => ({
        name: landName,
        manaCost: '',
        manaValue: 0,
        typeLine: `Basic Land — ${landName}`,
        oracleText: '',
        colors: [] as Array<'W' | 'U' | 'B' | 'R' | 'G'>,
        colorIdentity: [color],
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
      })),
      ...Array.from({ length: 12 }, () => ({
        name: creatureName,
        manaCost: `{1}{${color}}`,
        manaValue: 2,
        typeLine: 'Creature — Warrior',
        oracleText: ['Vigilance', ...extraKws].join(', '),
        colors: [color],
        colorIdentity: [color],
        basePower: '3',
        baseToughness: '2',
        baseLoyalty: '',
        keywords: ['Vigilance', ...extraKws],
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
      }))
    ];

    state = reduce(state, { type: 'LOAD_DECK', seatIdx: 0, cards: mkDeck('W', 'Plains', 'Sky Vanguard', ['Flying']), shuffle: true }).state;
    state = reduce(state, { type: 'LOAD_DECK', seatIdx: 1, cards: mkDeck('G', 'Forest', 'Grizzly Champion', []), shuffle: true }).state;
    state = reduce(state, { type: 'DRAW_CARD', seatIdx: 0, count: 7 }).state;
    state = reduce(state, { type: 'DRAW_CARD', seatIdx: 1, count: 7 }).state;

    let steps = 0;
    let spellsCast = 0;
    let landsPlayed = 0;
    let attacksDeclared = 0;

    while (steps < 220 && state.winnerSeat === null && state.turnNumber < 8) {
      // Let defender act on DECLARE_BLOCKERS, else priority holder acts
      const actingSeat =
        state.step === 'DECLARE_BLOCKERS' && Object.values(state.combat.attackers).some(a => a.targetSeat !== state.activeSeat)
          ? (state.activeSeat === 0 ? 1 : 0)
          : state.priority.holderSeat;

      const action = decideNextAiAction(state, actingSeat);
      if (!action) {
        state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat }).state;
      } else {
        if (action.type === 'PLAY_LAND') landsPlayed++;
        if (action.type === 'CAST_SPELL') spellsCast++;
        if (action.type === 'DECLARE_ATTACKER') attacksDeclared++;
        state = reduce(state, action).state;
      }
      steps++;
    }

    expect(landsPlayed).toBeGreaterThanOrEqual(4);
    expect(spellsCast).toBeGreaterThanOrEqual(2);
    expect(attacksDeclared).toBeGreaterThanOrEqual(1);
    expect(state.players[0].life + state.players[1].life).toBeLessThan(40);
  });
});
