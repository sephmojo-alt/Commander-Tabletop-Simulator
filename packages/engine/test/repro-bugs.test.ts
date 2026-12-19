import { describe, expect, it } from 'vitest';
import { compileCardDSL, createInitialGameState, evaluateLayers, getLegalTargetsForCard, reduce } from '../src';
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

  it('Galvanic Discharge with Scryfall reminder text requires a target and prompts human player to choose energy to pay', () => {
    const galvanic = makeCard('galv_0', 'Galvanic Discharge', 0, {
      manaCost: '{R}',
      manaValue: 1,
      typeLine: 'Instant',
      oracleText:
        'Choose target creature or planeswalker. You get {E}{E}{E} (three energy counters), then you may pay any amount of {E}. Galvanic Discharge deals that much damage to that permanent.',
      colors: ['R'],
      zone: 'hand',
    });
    const dsl = compileCardDSL(galvanic);
    expect(dsl.targetRequirement).toBe('creature_or_pw');

    let state = createInitialGameState({ format: 'MODERN', rulesMode: 'STRICT', rngSeed: 42 });
    state.match.status = 'IN_GAME';
    state.step = 'MAIN_1';
    state.activeSeat = 0;
    state.priority.holderSeat = 0;
    state.players[0]!.isAI = false;
    state.players[1]!.isAI = true;

    const mountain = makeCard('m_0', 'Mountain', 0, {
      manaCost: '',
      manaValue: 0,
      typeLine: 'Basic Land — Mountain',
      oracleText: '({T}: Add {R}.)',
      zone: 'battlefield',
    });
    const bear = makeCard('bear_1', 'Grizzly Bears', 1, {
      manaCost: '{1}{G}',
      manaValue: 2,
      typeLine: 'Creature — Bear',
      basePower: '2',
      baseToughness: '2',
      zone: 'battlefield',
    });

    state.cards = { m_0: mountain, galv_0: galvanic, bear_1: bear };
    state.players[0]!.zones.battlefield = ['m_0'];
    state.players[0]!.zones.hand = ['galv_0'];
    state.players[1]!.zones.battlefield = ['bear_1'];
    state.derived = evaluateLayers(state);

    const tgtCheck = getLegalTargetsForCard(state, 0, 'galv_0');
    expect(tgtCheck.requiresTarget).toBe(true);
    expect(tgtCheck.targets.some((t) => t.kind === 'card' && t.id === 'bear_1')).toBe(true);

    const castRes = reduce(state, {
      type: 'CAST_SPELL',
      seatIdx: 0,
      cardId: 'galv_0',
      targets: [{ kind: 'card', id: 'bear_1' }],
      autoTap: true,
    });
    expect(castRes.warnings).toHaveLength(0);
    state = castRes.state;

    // Both players pass priority to resolve Galvanic Discharge
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    if (state.priority.holderSeat === 1 && state.stack.length > 0) {
      state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    }

    expect(state.players[0]!.counters.energy).toBe(3);
    const prompt = state.prompts.find((p) => p.kind === 'PAY_ENERGY_CHOICE');
    expect(prompt).toBeDefined();

    if (prompt) {
      const resolved = reduce(state, {
        type: 'RESOLVE_PROMPT',
        seatIdx: 0,
        promptId: prompt.id,
        choice: '2',
      });
      expect(resolved.state.players[0]!.counters.energy).toBe(1);
      expect(resolved.state.cards['bear_1']?.zone).toBe('graveyard');
    }
  });

  it('Simic Growth Chamber enters tapped, compiles FULL, and prompts to return a land you control', () => {
    const sgc = makeCard('sgc_1', 'Simic Growth Chamber', 0, {
      manaCost: '',
      manaValue: 0,
      colors: [],
      colorIdentity: ['G', 'U'],
      typeLine: 'Land',
      oracleText:
        "This land enters tapped.\nWhen this land enters, return a land you control to its owner's hand.\n{T}: Add {G}{U}.",
      basePower: '',
      baseToughness: '',
    });
    const forest = makeCard('forest_1', 'Forest', 0, {
      manaCost: '',
      manaValue: 0,
      colors: [],
      colorIdentity: ['G'],
      typeLine: 'Basic Land — Forest',
      oracleText: '{T}: Add {G}.',
      basePower: '',
      baseToughness: '',
    });

    const dsl = compileCardDSL(sgc);
    expect(dsl.compileCoverage).toBe('FULL');
    expect(dsl.unparsedClauses).toBeUndefined();
    expect(dsl.triggers[0]?.spellEffects).toEqual([{ kind: 'BOUNCE', target: 'your_land' }]);

    let state = createInitialGameState({ format: 'MODERN', rulesMode: 'STRICT', rngSeed: 42 });
    state.match.status = 'IN_GAME';
    state.step = 'MAIN_1';
    state.activeSeat = 0;
    state.priority.holderSeat = 0;

    state.cards[sgc.id] = sgc;
    state.cards[forest.id] = forest;
    sgc.zone = 'hand';
    state.players[0]!.zones.hand.push(sgc.id);
    forest.zone = 'battlefield';
    state.players[0]!.zones.battlefield.push(forest.id);

    state = reduce(state, { type: 'PLAY_LAND', seatIdx: 0, cardId: sgc.id }).state;
    expect(state.cards[sgc.id]?.tapped).toBe(true);
    expect(state.triggerQueue.length).toBe(1);

    // Stack the ETB trigger and pass priority to resolve it
    state = reduce(state, {
      type: 'STACK_TRIGGER',
      seatIdx: 0,
      triggerId: state.triggerQueue[0]!.id,
    }).state;
    if (state.stack.length > 0) {
      state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
      if (state.priority.holderSeat === 1 && state.stack.length > 0) {
        state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
      }
    }

    const prompt = state.prompts.find((p) => p.kind === 'BOUNCE_OWN_CHOICE');
    expect(prompt).toBeDefined();
    if (prompt && prompt.kind === 'BOUNCE_OWN_CHOICE') {
      expect(prompt.cardIds).toContain(forest.id);
      expect(prompt.cardIds).toContain(sgc.id);
      state = reduce(state, {
        type: 'RESOLVE_PROMPT',
        seatIdx: 0,
        promptId: prompt.id,
        choice: forest.id,
      }).state;
      expect(state.cards[forest.id]?.zone).toBe('hand');
      expect(state.cards[sgc.id]?.zone).toBe('battlefield');
    }
  });

  it('Guide of Souls grants BOTH 1 life and 1 {E} when another creature you control enters', () => {
    const guide = makeCard('guide_1', 'Guide of Souls', 0, {
      manaCost: '{W}',
      manaValue: 1,
      typeLine: 'Creature — Human Cleric',
      oracleText:
        'Whenever another creature you control enters, you gain 1 life and get {E} (an energy counter).\nWhenever you attack, you may pay {E}{E}{E}. When you do, put two +1/+1 counters and a flying counter on target attacking creature. It becomes an Angel in addition to its other types.',
      zone: 'battlefield',
    });
    const bear = makeCard('bear_1', 'Grizzly Bears', 0, {
      manaCost: '{1}{G}',
      manaValue: 2,
      typeLine: 'Creature — Bear',
      basePower: '2',
      baseToughness: '2',
      zone: 'hand',
    });
    const forest = makeCard('f_1', 'Forest', 0, { manaCost: '', manaValue: 0, typeLine: 'Basic Land — Forest', oracleText: '{T}: Add {G}.', zone: 'battlefield' });
    const forest2 = makeCard('f_2', 'Forest', 0, { manaCost: '', manaValue: 0, typeLine: 'Basic Land — Forest', oracleText: '{T}: Add {G}.', zone: 'battlefield' });

    const dsl = compileCardDSL(guide);
    expect(dsl.triggers[0]?.spellEffects).toEqual([
      { kind: 'ADD_ENERGY', target: 'self', count: 1 },
      { kind: 'GAIN_LIFE', target: 'self', amount: 1 },
    ]);

    let state = createInitialGameState({ format: 'MODERN', rulesMode: 'STRICT', rngSeed: 42 });
    state.match.status = 'IN_GAME';
    state.step = 'MAIN_1';
    state.activeSeat = 0;
    state.priority.holderSeat = 0;
    state.cards = { guide_1: guide, bear_1: bear, f_1: forest, f_2: forest2 };
    state.players[0]!.zones.battlefield = ['guide_1', 'f_1', 'f_2'];
    state.players[0]!.zones.hand = ['bear_1'];
    state.derived = evaluateLayers(state);

    const startLife = state.players[0]!.life;
    state = reduce(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: 'bear_1', autoTap: true }).state;
    // Resolve bear_1
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    if (state.priority.holderSeat === 1 && state.stack.length > 0) {
      state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    }
    // Stack & resolve Guide of Souls trigger
    if (state.triggerQueue.length > 0) {
      state = reduce(state, { type: 'STACK_TRIGGER', seatIdx: 0, triggerId: state.triggerQueue[0]!.id }).state;
    }
    if (state.stack.length > 0) {
      state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
      if (state.priority.holderSeat === 1 && state.stack.length > 0) {
        state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
      }
    }

    expect(state.players[0]!.counters.energy).toBe(1);
    expect(state.players[0]!.life).toBe(startLife + 1);
  });
});
