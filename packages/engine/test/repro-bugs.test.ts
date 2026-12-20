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

  it('Ajani, Nacatl Pariah // Avenger transforms with back-face image & Loyalty 3 and executes +2, 0 (with/without red permanent), and -4', () => {
    const FRONT_IMG = 'https://cards.scryfall.io/normal/front/0/d/ajani-front.jpg';
    const BACK_IMG = 'https://cards.scryfall.io/normal/back/0/d/ajani-back.jpg';

    const makeAjani = (id: string, seat: number) =>
      makeCard(id, 'Ajani, Nacatl Pariah // Ajani, Nacatl Avenger', seat, {
        manaCost: '{1}{W}',
        manaValue: 2,
        colors: ['W'],
        colorIdentity: ['R', 'W'],
        typeLine: 'Legendary Creature — Cat Warrior // Legendary Planeswalker — Ajani',
        oracleText:
          "When Ajani enters, create a 2/1 white Cat Warrior creature token.\nWhenever one or more other Cats you control die, you may exile Ajani, then return him to the battlefield transformed under his owner's control.",
        basePower: '1',
        baseToughness: '2',
        img: FRONT_IMG,
        activeFaceIndex: 0,
        faces: [
          {
            name: 'Ajani, Nacatl Pariah',
            manaCost: '{1}{W}',
            typeLine: 'Legendary Creature — Cat Warrior',
            oracleText:
              "When Ajani enters, create a 2/1 white Cat Warrior creature token.\nWhenever one or more other Cats you control die, you may exile Ajani, then return him to the battlefield transformed under his owner's control.",
            power: '1',
            toughness: '2',
            colors: ['W'],
            img: FRONT_IMG,
          },
          {
            name: 'Ajani, Nacatl Avenger',
            manaCost: '',
            typeLine: 'Legendary Planeswalker — Ajani',
            oracleText:
              '+2: Put a +1/+1 counter on each Cat you control.\n0: Create a 2/1 white Cat Warrior creature token. When you do, if you control a red permanent other than Ajani, he deals damage equal to the number of creatures you control to any target.\n−4: Each opponent chooses an artifact, a creature, an enchantment, and a planeswalker from among the nonland permanents they control, then sacrifices the rest.',
            loyalty: '3',
            colors: ['R', 'W'],
            img: BACK_IMG,
          },
        ],
        zone: 'battlefield',
      });

    const resolveTop = (s: ReturnType<typeof createInitialGameState>) => {
      let cur = s;
      for (let i = 0; i < 6 && cur.stack.length > 0; i++) {
        cur = reduce(cur, { type: 'PASS_PRIORITY', seatIdx: cur.priority.holderSeat }).state;
      }
      return cur;
    };

    const ajani = makeAjani('ajani_0', 0);
    const catToken = makeCard('cat_0', 'Cat Warrior', 0, {
      typeLine: 'Token Creature — Cat Warrior',
      basePower: '2',
      baseToughness: '1',
      colors: ['W'],
      isToken: true,
      zone: 'battlefield',
    });
    const ocelot = makeCard('ocelot_0', 'Ocelot Pride', 0, {
      typeLine: 'Creature — Cat',
      basePower: '1',
      baseToughness: '1',
      colors: ['W'],
      zone: 'battlefield',
    });
    const guide = makeCard('guide_0', 'Guide of Souls', 0, {
      typeLine: 'Creature — Human Cleric',
      basePower: '1',
      baseToughness: '2',
      colors: ['W'],
      zone: 'battlefield',
    });
    const oppCat = makeCard('opp_cat', 'Savannah Lions', 1, {
      typeLine: 'Creature — Cat',
      basePower: '2',
      baseToughness: '1',
      colors: ['W'],
      zone: 'battlefield',
    });
    const oppBear = makeCard('opp_bear', 'Grizzly Bears', 1, {
      typeLine: 'Creature — Bear',
      basePower: '2',
      baseToughness: '2',
      colors: ['G'],
      zone: 'battlefield',
    });
    const oppArt1 = makeCard('opp_art1', 'Sol Ring', 1, {
      manaCost: '{1}',
      manaValue: 1,
      typeLine: 'Artifact',
      zone: 'battlefield',
    });
    const oppArt2 = makeCard('opp_art2', 'Mox Amber', 1, {
      manaCost: '{0}',
      manaValue: 0,
      typeLine: 'Legendary Artifact',
      zone: 'battlefield',
    });
    const oppLand = makeCard('opp_land', 'Forest', 1, {
      typeLine: 'Basic Land — Forest',
      zone: 'battlefield',
    });

    let state = createInitialGameState({
      format: 'MODERN',
      rulesMode: 'STRICT',
      seed: 77,
      players: [
        { name: 'Human', isAI: false },
        { name: 'AI Bot', isAI: true },
      ],
    });
    state.match.status = 'IN_GAME';
    state.step = 'MAIN_1';
    state.activeSeat = 0;
    state.priority.holderSeat = 0;
    state.cards = {
      ajani_0: ajani,
      cat_0: catToken,
      ocelot_0: ocelot,
      guide_0: guide,
      opp_cat: oppCat,
      opp_bear: oppBear,
      opp_art1: oppArt1,
      opp_art2: oppArt2,
      opp_land: oppLand,
    };
    state.players[0]!.zones.battlefield = ['ajani_0', 'cat_0', 'ocelot_0', 'guide_0'];
    state.players[1]!.zones.battlefield = ['opp_cat', 'opp_bear', 'opp_art1', 'opp_art2', 'opp_land'];
    state.derived = evaluateLayers(state);

    // 1. A non-Cat creature dying must NOT trigger Ajani's Cat-death transform trigger!
    state = reduce(state, { type: 'MOVE_CARD', seatIdx: 0, cardId: 'guide_0', toZone: 'graveyard' }).state;
    expect(state.triggerQueue.some((t) => t.sourceCardId === 'ajani_0')).toBe(false);

    // Restore guide_0 to battlefield so we can verify +2 doesn't buff non-Cats later
    state = reduce(state, { type: 'MOVE_CARD', seatIdx: 0, cardId: 'guide_0', toZone: 'battlefield' }).state;

    // 2. Another Cat dying triggers Ajani -> MAY_TRIGGER -> exile & return transformed with back-face art + Loyalty 3!
    state = reduce(state, { type: 'MOVE_CARD', seatIdx: 0, cardId: 'cat_0', toZone: 'graveyard' }).state;
    const ajaniTrig = state.triggerQueue.find((t) => t.sourceCardId === 'ajani_0');
    expect(ajaniTrig).toBeDefined();
    state = reduce(state, { type: 'STACK_TRIGGER', seatIdx: 0, triggerId: ajaniTrig!.id }).state;
    state = resolveTop(state);

    const mayPrompt = state.prompts.find((p) => p.kind === 'MAY_TRIGGER');
    expect(mayPrompt).toBeDefined();
    state = reduce(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: mayPrompt!.id, choice: 'YES' }).state;

    const flipped = state.cards['ajani_0']!;
    const flippedD = state.derived.byCardId['ajani_0']!;
    expect(flipped.activeFaceIndex).toBe(1);
    expect(flipped.img).toBe(BACK_IMG);
    expect(flipped.counters.Loyalty).toBe(3);
    expect(flippedD.name).toBe('Ajani, Nacatl Avenger');
    expect(flippedD.isPlaneswalker).toBe(true);
    expect(flippedD.colors).toEqual(['R', 'W']);

    const backDsl = compileCardDSL(flipped);
    expect(backDsl.compileCoverage).toBe('FULL');
    expect(backDsl.activatedAbilities.map((a) => a.loyaltyDelta)).toEqual([2, 0, -4]);

    // 3. Activate +2: Put a +1/+1 counter on each Cat you control (Ocelot Pride gets +1/+1, Guide & opp Cat do NOT!)
    const plus2 = backDsl.activatedAbilities.find((a) => a.loyaltyDelta === 2)!;
    const actPlus2 = reduce(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: 'ajani_0',
      abilityIdx: plus2.actIdx,
    });
    expect(actPlus2.warnings).toEqual([]);
    expect(actPlus2.state.stack[0]?.img).toBe(BACK_IMG);
    expect(actPlus2.state.stack[0]?.name).toContain('Ajani, Nacatl Avenger');
    state = resolveTop(actPlus2.state);

    expect(state.cards['ajani_0']!.counters.Loyalty).toBe(5);
    expect(state.cards['ocelot_0']!.counters['+1/+1']).toBe(1);
    expect(state.cards['guide_0']!.counters['+1/+1']).toBeUndefined();
    expect(state.cards['opp_cat']!.counters['+1/+1']).toBeUndefined();

    // 4. Activate 0 WITHOUT another red permanent (Ajani himself is red, must NOT count!):
    //    Creates 2/1 white Cat Warrior token, NO damage prompt!
    state.cards['ajani_0']!.loyaltyUsedThisTurn = false;
    const zeroAb = backDsl.activatedAbilities.find((a) => a.loyaltyDelta === 0)!;
    const actZeroNoRed = reduce(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: 'ajani_0',
      abilityIdx: zeroAb.actIdx,
    });
    expect(actZeroNoRed.warnings).toEqual([]);
    state = resolveTop(actZeroNoRed.state);
    const catTokensAfterFirstZero = state.players[0]!.zones.battlefield
      .map((id) => state.cards[id]!)
      .filter((c) => c.isToken && /Cat Warrior/i.test(c.name));
    expect(catTokensAfterFirstZero).toHaveLength(1);
    expect(catTokensAfterFirstZero[0]!.colors).toEqual(['W']);
    expect(state.prompts.some((p) => p.kind === 'CHOOSE_TARGET_DAMAGE')).toBe(false);

    // 5. Add another red permanent (Goblin Bombardment) and activate 0 again:
    //    Creates 2nd Cat Warrior token (now 4 creatures controlled: Ocelot, Guide, 2 Cat Warriors),
    //    and prompts CHOOSE_TARGET_DAMAGE for 4 damage!
    const bombardment = makeCard('bomb_0', 'Goblin Bombardment', 0, {
      manaCost: '{1}{R}',
      manaValue: 2,
      colors: ['R'],
      typeLine: 'Enchantment',
      zone: 'battlefield',
    });
    state.cards['bomb_0'] = bombardment;
    state.players[0]!.zones.battlefield.push('bomb_0');
    state.cards['ajani_0']!.loyaltyUsedThisTurn = false;
    state.derived = evaluateLayers(state);

    const actZeroWithRed = reduce(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: 'ajani_0',
      abilityIdx: zeroAb.actIdx,
    });
    expect(actZeroWithRed.warnings).toEqual([]);
    state = resolveTop(actZeroWithRed.state);

    const dmgPrompt = state.prompts.find((p) => p.kind === 'CHOOSE_TARGET_DAMAGE');
    expect(dmgPrompt).toBeDefined();
    if (dmgPrompt && dmgPrompt.kind === 'CHOOSE_TARGET_DAMAGE') {
      expect(dmgPrompt.amount).toBe(4);
      const oppLifeBefore = state.players[1]!.life;
      state = reduce(state, {
        type: 'RESOLVE_PROMPT',
        seatIdx: 0,
        promptId: dmgPrompt.id,
        choice: 'player:1',
      }).state;
      // CR 603.12 / 117.3: Reflexive trigger MUST go on The Stack and pass priority to opponent BEFORE dealing damage!
      expect(state.stack).toHaveLength(1);
      expect(state.stack[0]!.targets[0]).toMatchObject({ kind: 'player', seatIdx: 1 });
      expect(state.priority.holderSeat).toBe(1);
      expect(state.players[1]!.life).toBe(oppLifeBefore);
      // Only after opponent passes priority does the 4 damage resolve!
      state = resolveTop(state);
      expect(state.players[1]!.life).toBe(oppLifeBefore - 4);
    }

    // 6. Activate -4: AI opponent has 2 creatures (opp_cat, opp_bear), 2 artifacts (Sol Ring, Mox Amber), 1 land (Forest)
    //    Must keep 1 creature, 1 artifact, and Forest (land untouched), sacrificing the other creature & artifact!
    state.cards['ajani_0']!.loyaltyUsedThisTurn = false;
    const minus4 = backDsl.activatedAbilities.find((a) => a.loyaltyDelta === -4)!;
    const actMinus4 = reduce(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: 'ajani_0',
      abilityIdx: minus4.actIdx,
    });
    expect(actMinus4.warnings).toEqual([]);
    state = resolveTop(actMinus4.state);

    expect(state.cards['ajani_0']!.counters.Loyalty).toBe(1);
    const oppBf = state.players[1]!.zones.battlefield;
    expect(oppBf).toContain('opp_land'); // land untouched
    expect(oppBf.filter((id) => state.derived.byCardId[id]?.isCreature)).toHaveLength(1);
    expect(oppBf.filter((id) => state.derived.byCardId[id]?.isArtifact)).toHaveLength(1);
    expect(state.players[1]!.zones.graveyard).toHaveLength(2);

    // 7. CR 712.8a: When Ajani leaves the battlefield, he resets to front face & front art!
    state = reduce(state, { type: 'MOVE_CARD', seatIdx: 0, cardId: 'ajani_0', toZone: 'graveyard' }).state;
    expect(state.cards['ajani_0']!.activeFaceIndex).toBe(0);
    expect(state.cards['ajani_0']!.img).toBe(FRONT_IMG);
  });

  it('CR 117.3 / 603.12: passes priority to targeted human player (even after F6) before spells or reflexive triggers resolve, and fizzles if target leaves in response', () => {
    let state = createInitialGameState({
      format: 'MODERN',
      rulesMode: 'STRICT',
      seed: 91,
      players: [
        { name: 'Human', isAI: false },
        { name: 'AI Bot', isAI: true },
      ],
    });
    state.match.status = 'IN_GAME';
    state.step = 'MAIN_1';
    state.activeSeat = 1;
    state.priority.holderSeat = 1;
    // Human had previously pressed F6 Yield Turn
    state.priority.yieldedUntilEotSeats = [0];

    const humanBear = makeCard('h_bear', 'Grizzly Bears', 0, {
      typeLine: 'Creature — Bear',
      basePower: '2',
      baseToughness: '2',
      colors: ['G'],
      zone: 'battlefield',
    });
    const aiBolt = makeCard('ai_bolt', 'Lightning Bolt', 1, {
      manaCost: '{R}',
      manaValue: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
      zone: 'hand',
    });
    const aiMtn = makeCard('ai_mtn', 'Mountain', 1, {
      typeLine: 'Basic Land — Mountain',
      oracleText: '{T}: Add {R}.',
      zone: 'battlefield',
    });
    const aiAjani = makeCard('ai_ajani', 'Ajani, Nacatl Avenger', 1, {
      typeLine: 'Legendary Planeswalker — Ajani',
      oracleText:
        '+2: Put a +1/+1 counter on each Cat you control.\n0: Create a 2/1 white Cat Warrior creature token. When you do, if you control a red permanent other than Ajani, he deals damage equal to the number of creatures you control to any target.',
      baseLoyalty: '3',
      colors: ['R', 'W'],
      counters: { Loyalty: 3 },
      zone: 'battlefield',
    });
    const aiRedPerm = makeCard('ai_red', 'Goblin Bombardment', 1, {
      manaCost: '{1}{R}',
      manaValue: 2,
      typeLine: 'Enchantment',
      colors: ['R'],
      zone: 'battlefield',
    });
    const humanUnsummon = makeCard('h_unsummon', 'Unsummon', 0, {
      manaCost: '{U}',
      manaValue: 1,
      typeLine: 'Instant',
      oracleText: "Return target creature to its owner's hand.",
      colors: ['U'],
      zone: 'hand',
    });
    const humanIsland = makeCard('h_isl', 'Island', 0, {
      typeLine: 'Basic Land — Island',
      oracleText: '{T}: Add {U}.',
      zone: 'battlefield',
    });

    state.cards = {
      h_bear: humanBear,
      h_unsummon: humanUnsummon,
      h_isl: humanIsland,
      ai_bolt: aiBolt,
      ai_mtn: aiMtn,
      ai_ajani: aiAjani,
      ai_red: aiRedPerm,
    };
    state.players[0]!.zones.battlefield = ['h_bear', 'h_isl'];
    state.players[0]!.zones.hand = ['h_unsummon'];
    state.players[1]!.zones.battlefield = ['ai_mtn', 'ai_ajani', 'ai_red'];
    state.players[1]!.zones.hand = ['ai_bolt'];
    state.derived = evaluateLayers(state);

    // 1. AI casts Lightning Bolt targeting Human's Grizzly Bears -> MUST pause for Human priority even though F6 was set!
    state = reduce(state, {
      type: 'CAST_SPELL',
      seatIdx: 1,
      cardId: 'ai_bolt',
      targets: [{ kind: 'card', id: 'h_bear', seatIdx: 0, label: 'Grizzly Bears' }],
      autoTap: true,
    }).state;
    expect(state.stack).toHaveLength(1);
    expect(state.priority.holderSeat).toBe(0);
    expect(state.cards['h_bear']!.zone).toBe('battlefield');

    // Human responds with Unsummon on their own Grizzly Bears -> Bolt fizzles on resolution!
    state = reduce(state, {
      type: 'CAST_SPELL',
      seatIdx: 0,
      cardId: 'h_unsummon',
      targets: [{ kind: 'card', id: 'h_bear', seatIdx: 0, label: 'Grizzly Bears' }],
      autoTap: true,
    }).state;
    // AI passes -> Unsummon resolves -> Grizzly Bears returns to hand
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(state.cards['h_bear']!.zone).toBe('hand');
    // Both pass -> Bolt fizzles cleanly (Bear stays in hand, NOT graveyard!)
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    if (state.stack.length > 0) {
      state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat }).state;
    }
    expect(state.stack).toHaveLength(0);
    expect(state.cards['h_bear']!.zone).toBe('hand');

    // 2. AI activates Ajani 0: -> creates Cat Warrior token -> reflexive trigger targets Human (or permanent)
    //    MUST go on The Stack and pass priority to Human BEFORE dealing damage!
    const humanLifeBefore = state.players[0]!.life;
    const ajaniDsl = compileCardDSL(state.cards['ai_ajani']!);
    const zeroAb = ajaniDsl.activatedAbilities.find((a) => a.loyaltyDelta === 0)!;
    state = reduce(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 1,
      cardId: 'ai_ajani',
      abilityIdx: zeroAb.actIdx,
    }).state;
    // Both pass to resolve Ajani's 0: ability -> creates token & pushes reflexive trigger targeting Human!
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    expect(state.stack).toHaveLength(1);
    expect(state.stack[0]!.kind).toBe('trigger');
    expect(state.stack[0]!.targets[0]).toMatchObject({ kind: 'player', seatIdx: 0 });
    expect(state.players[0]!.life).toBe(humanLifeBefore); // Damage NOT dealt yet!

    // Active player (AI, seat 1) passes priority -> MUST pause on Human (seat 0) even with F6!
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(state.priority.holderSeat).toBe(0);
    expect(state.players[0]!.life).toBe(humanLifeBefore);

    // Human passes -> reflexive trigger resolves and deals 1 damage (from 1 Cat Warrior token)
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    expect(state.stack).toHaveLength(0);
    expect(state.players[0]!.life).toBe(humanLifeBefore - 1);
  });
});
