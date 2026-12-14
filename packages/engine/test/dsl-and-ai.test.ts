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

  it('completes a full autonomous STRICT-mode AI-vs-AI game to a winner (mulligans, fetchlands, duals, ETB triggers, removal, Ward, blocking) with 0 warnings', () => {
    const base = {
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
    const mk = (o: Partial<typeof base> & { name: string; typeLine: string; manaCost?: string; manaValue?: number; oracleText?: string; colors?: Array<'W' | 'U' | 'B' | 'R' | 'G'> }) => ({
      ...base,
      manaCost: '',
      manaValue: 0,
      oracleText: '',
      colors: [] as Array<'W' | 'U' | 'B' | 'R' | 'G'>,
      ...o
    });

    const borosDeck = [
      ...Array.from({ length: 4 }, () => mk({ name: 'Arid Mesa', typeLine: 'Land', oracleText: '{T}, Pay 1 life, Sacrifice this land: Search your library for a Mountain or Plains card, put it onto the battlefield, then shuffle.' })),
      ...Array.from({ length: 6 }, () => mk({ name: 'Inspiring Vantage', typeLine: 'Land', oracleText: '{T}: Add {R} or {W}.' })),
      ...Array.from({ length: 6 }, () => mk({ name: 'Mountain', typeLine: 'Basic Land — Mountain' })),
      ...Array.from({ length: 6 }, () => mk({ name: 'Plains', typeLine: 'Basic Land — Plains' })),
      ...Array.from({ length: 8 }, () => mk({ name: 'Ajani, Nacatl Pariah', manaCost: '{1}{W}', manaValue: 2, colors: ['W'], typeLine: 'Creature — Cat Warrior', basePower: '1', baseToughness: '2', oracleText: 'When Ajani enters, create a 2/1 white Cat Warrior creature token.' })),
      ...Array.from({ length: 10 }, () => mk({ name: 'Guide of Souls', manaCost: '{W}', manaValue: 1, colors: ['W'], typeLine: 'Creature — Human Cleric', basePower: '1', baseToughness: '2', oracleText: 'Whenever another creature you control enters, you gain 1 life and you get {E}.' })),
      ...Array.from({ length: 10 }, () => mk({ name: 'Goblin Guide', manaCost: '{R}', manaValue: 1, colors: ['R'], typeLine: 'Creature — Goblin Scout', basePower: '2', baseToughness: '2', keywords: ['Haste'], oracleText: 'Haste' })),
      ...Array.from({ length: 10 }, () => mk({ name: 'Lightning Bolt', manaCost: '{R}', manaValue: 1, colors: ['R'], typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' }))
    ];

    const dimirDeck = [
      ...Array.from({ length: 4 }, () => mk({ name: 'Polluted Delta', typeLine: 'Land', oracleText: '{T}, Pay 1 life, Sacrifice this land: Search your library for an Island or Swamp card, put it onto the battlefield, then shuffle.' })),
      ...Array.from({ length: 8 }, () => mk({ name: 'Island', typeLine: 'Basic Land — Island' })),
      ...Array.from({ length: 10 }, () => mk({ name: 'Swamp', typeLine: 'Basic Land — Swamp' })),
      ...Array.from({ length: 10 }, () => mk({ name: 'Graveyard Trespasser', manaCost: '{2}{B}', manaValue: 3, colors: ['B'], typeLine: 'Creature — Human Werewolf', basePower: '3', baseToughness: '3', oracleText: 'Ward {2}' })),
      ...Array.from({ length: 10 }, () => mk({ name: 'Psychic Frog', manaCost: '{U}{B}', manaValue: 2, colors: ['U', 'B'], typeLine: 'Creature — Frog', basePower: '2', baseToughness: '3', oracleText: '' })),
      ...Array.from({ length: 10 }, () => mk({ name: 'Murder', manaCost: '{1}{B}{B}', manaValue: 3, colors: ['B'], typeLine: 'Instant', oracleText: 'Destroy target creature.' })),
      ...Array.from({ length: 8 }, () => mk({ name: 'Counterspell', manaCost: '{U}{U}', manaValue: 2, colors: ['U'], typeLine: 'Instant', oracleText: 'Counter target spell.' }))
    ];

    let s = createInitialGameState({
      format: 'MODERN',
      bestOf: 1,
      rulesMode: 'STRICT',
      seed: 202604,
      players: [
        { name: 'AI Boros', isAI: true },
        { name: 'AI Dimir', isAI: true }
      ]
    });

    s = reduce(s, { type: 'LOAD_DECK', seatIdx: 0, cards: borosDeck, shuffle: true }).state;
    s = reduce(s, { type: 'LOAD_DECK', seatIdx: 1, cards: dimirDeck, shuffle: true }).state;
    s = reduce(s, { type: 'START_MATCH', seatIdx: 0 }).state;

    let steps = 0;
    let warningsTotal = 0;
    let spellsCast = 0;
    let triggersStacked = 0;
    let fetchesCracked = 0;
    let blocksDeclared = 0;

    while (s.winnerSeat === null && !s.gameIsDraw && steps < 900) {
      steps++;
      let actingSeat = s.priority.holderSeat;
      if (s.prompts.length > 0) {
        const p = s.prompts[0];
        actingSeat = p.kind === 'ROLLBACK_VOTE' ? p.requesterSeat : p.seatIdx;
      } else if (s.triggerQueue.length > 0) {
        actingSeat = s.triggerQueue[0].controllerSeat;
      } else if (s.step === 'DECLARE_BLOCKERS') {
        const defSeat = Object.values(s.combat.attackers)[0]?.targetSeat;
        if (defSeat !== undefined && decideNextAiAction(s, defSeat)?.type === 'DECLARE_BLOCKER') {
          actingSeat = defSeat;
        }
      }

      const action = decideNextAiAction(s, actingSeat);
      expect(action).not.toBeNull();
      if (!action) break;

      if (action.type === 'CAST_SPELL') spellsCast++;
      if (action.type === 'STACK_ALL_TRIGGERS' || action.type === 'STACK_TRIGGER') triggersStacked++;
      if (action.type === 'ACTIVATE_ABILITY') fetchesCracked++;
      if (action.type === 'DECLARE_BLOCKER') blocksDeclared++;

      const res = reduce(s, action);
      warningsTotal += res.warnings.length;
      expect(res.state.seq).toBeGreaterThan(s.seq);
      s = res.state;
    }

    expect(s.winnerSeat !== null || s.gameIsDraw).toBe(true);
    expect(warningsTotal).toBe(0);
    expect(spellsCast).toBeGreaterThanOrEqual(4);
    expect(triggersStacked).toBeGreaterThanOrEqual(1);
    expect(fetchesCracked + blocksDeclared).toBeGreaterThanOrEqual(1);
  });
});
