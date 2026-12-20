import { describe, expect, it } from 'vitest';
import {
  compileCardDSL,
  createInitialGameState,
  getActivatableAbilities,
  reduce
} from '../src/index.js';
import type { CardObject, GameState } from '../src/types/index.js';

const FRONT_IMG = 'https://cards.scryfall.io/normal/front/0/d/0d16e8e0-31b2-4389-afd6-783c501f6fa0.jpg';
const BACK_IMG = 'https://cards.scryfall.io/normal/back/0/d/0d16e8e0-31b2-4389-afd6-783c501f6fa0.jpg';

function makeAjaniTemplate(): Omit<CardObject, 'id' | 'ownerSeat' | 'controllerSeat' | 'zone' | 'timestamp'> {
  return {
    name: 'Ajani, Nacatl Pariah // Ajani, Nacatl Avenger',
    manaCost: '{1}{W}',
    manaValue: 2,
    typeLine: 'Legendary Creature — Cat Warrior // Legendary Planeswalker — Ajani',
    oracleText:
      'When Ajani enters, create a 2/1 white Cat Warrior creature token.\nWhenever one or more other Cats you control die, you may exile Ajani, then return him to the battlefield transformed under his owner\'s control.\n//\n+2: Put a +1/+1 counter on each Cat you control.\n0: Create a 2/1 white Cat Warrior creature token. When you do, if you control a red permanent other than Ajani, he deals damage equal to the number of creatures you control to any target.\n−4: Each opponent chooses an artifact, a creature, an enchantment, and a planeswalker from among the nonland permanents they control, then sacrifices the rest.',
    colors: ['W'],
    colorIdentity: ['R', 'W'],
    basePower: '1',
    baseToughness: '2',
    baseLoyalty: '',
    keywords: ['Transform'],
    img: FRONT_IMG,
    faces: [
      {
        name: 'Ajani, Nacatl Pariah',
        manaCost: '{1}{W}',
        typeLine: 'Legendary Creature — Cat Warrior',
        oracleText:
          'When Ajani enters, create a 2/1 white Cat Warrior creature token.\nWhenever one or more other Cats you control die, you may exile Ajani, then return him to the battlefield transformed under his owner\'s control.',
        power: '1',
        toughness: '2',
        colors: ['W'],
        img: FRONT_IMG
      },
      {
        name: 'Ajani, Nacatl Avenger',
        manaCost: '',
        typeLine: 'Legendary Planeswalker — Ajani',
        oracleText:
          '+2: Put a +1/+1 counter on each Cat you control.\n0: Create a 2/1 white Cat Warrior creature token. When you do, if you control a red permanent other than Ajani, he deals damage equal to the number of creatures you control to any target.\n−4: Each opponent chooses an artifact, a creature, an enchantment, and a planeswalker from among the nonland permanents they control, then sacrifices the rest.',
        loyalty: '3',
        colors: ['R', 'W'],
        img: BACK_IMG
      }
    ],
    activeFaceIndex: 0,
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
    ptMod: ''
  };
}

function initState(): GameState {
  const state = createInitialGameState({
    format: 'MODERN',
    rulesMode: 'STRICT',
    seed: 202604,
    players: [
      { id: 'p0', name: 'Pilot 1', isAI: false },
      { id: 'p1', name: 'Opponent', isAI: false }
    ]
  });
  state.match.status = 'IN_GAME';
  state.step = 'MAIN_1';
  state.activeSeat = 0;
  state.priority.holderSeat = 0;
  state.priority.passedSeats = [];
  return state;
}

function putCard(
  state: GameState,
  id: string,
  seatIdx: number,
  zone: CardObject['zone'],
  overrides: Partial<CardObject>
): GameState {
  const next = structuredClone(state);
  next.cards[id] = {
    id,
    name: overrides.name || id,
    manaCost: overrides.manaCost || '',
    manaValue: overrides.manaValue ?? 1,
    typeLine: overrides.typeLine || 'Creature',
    oracleText: overrides.oracleText || '',
    colors: overrides.colors || [],
    colorIdentity: overrides.colorIdentity || overrides.colors || [],
    basePower: overrides.basePower ?? '',
    baseToughness: overrides.baseToughness ?? '',
    baseLoyalty: overrides.baseLoyalty ?? '',
    keywords: overrides.keywords || [],
    img: overrides.img || '',
    faces: overrides.faces,
    activeFaceIndex: overrides.activeFaceIndex ?? 0,
    isToken: overrides.isToken ?? false,
    isCommander: false,
    ownerSeat: seatIdx,
    controllerSeat: seatIdx,
    zone,
    timestamp: next.nextTimestamp++,
    tapped: false,
    summoningSick: false,
    faceDown: false,
    faceDownKind: '',
    counters: overrides.counters ? { ...overrides.counters } : {},
    damage: overrides.damage ?? 0,
    attachedTo: overrides.attachedTo ?? null,
    noUntap: false,
    ptMod: ''
  };
  if (zone !== 'stack') {
    next.players[seatIdx].zones[zone].push(id);
  }
  return next;
}

function passBoth(state: GameState): GameState {
  let s = state;
  const first = s.priority.holderSeat;
  s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: first }).state;
  if (s.stack.length > 0 && s.prompts.length === 0) {
    const second = s.priority.holderSeat;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: second }).state;
  }
  return s;
}

describe('Ajani, Nacatl Pariah // Ajani, Nacatl Avenger (CR 712 / 306 / 603.2c / 603.12 / 603.4 / 608.2h)', () => {
  it('compiles front and back faces to FULL coverage and exposes all 3 loyalty abilities when transformed', () => {
    const front = { ...makeAjaniTemplate(), activeFaceIndex: 0 };
    const frontDsl = compileCardDSL(front);
    expect(frontDsl.compileCoverage).toBe('FULL');
    expect(frontDsl.triggers).toHaveLength(2);
    expect(frontDsl.triggers[1].batchOnce).toBe(true);
    expect(frontDsl.triggers[1].scope).toBe('other_your_subtype:cat');

    const back = { ...makeAjaniTemplate(), activeFaceIndex: 1 };
    const backDsl = compileCardDSL(back);
    expect(backDsl.compileCoverage).toBe('FULL');
    expect(backDsl.activatedAbilities).toHaveLength(3);
    expect(backDsl.activatedAbilities.map(a => a.loyaltyDelta)).toEqual([2, 0, -4]);
  });

  it('batches simultaneous Cat deaths into ONE trigger, exiles & returns transformed with back art, no front P/T, Loyalty 3, and detached Auras', () => {
    let state = initState();
    state = putCard(state, 'ajani', 0, 'battlefield', makeAjaniTemplate());
    state = putCard(state, 'cat1', 0, 'battlefield', {
      name: 'Cat Warrior',
      typeLine: 'Token Creature — Cat Warrior',
      basePower: '2',
      baseToughness: '1',
      colors: ['W'],
      isToken: true,
      damage: 1 // Lethal on next SBA pass!
    });
    state = putCard(state, 'cat2', 0, 'battlefield', {
      name: 'Ocelot Pride',
      typeLine: 'Creature — Cat',
      basePower: '1',
      baseToughness: '1',
      colors: ['W'],
      damage: 1 // Also lethal simultaneously!
    });
    state = putCard(state, 'aura1', 0, 'battlefield', {
      name: 'Ethereal Armor',
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature',
      colors: ['W'],
      attachedTo: 'ajani'
    });

    // Trigger SBA pass via a no-op priority/rules refresh action so both Cats die simultaneously
    state = reduce(state, { type: 'ADD_MANA', seatIdx: 0, manaType: 'W', amount: 0 }).state;

    // CR 603.2c: "Whenever one or more other Cats you control die" MUST queue exactly ONE trigger!
    const ajaniTrigs = state.triggerQueue.filter(t => t.sourceCardId === 'ajani');
    expect(ajaniTrigs).toHaveLength(1);

    // Stack & resolve the optional transform trigger
    state = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    state = passBoth(state);

    const mayPrompt = state.prompts.find(p => p.kind === 'MAY_TRIGGER');
    expect(mayPrompt).toBeDefined();
    state = reduce(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: mayPrompt!.id, choice: 'YES' }).state;

    const ajani = state.cards['ajani'];
    const d = state.derived.byCardId['ajani'];

    // CR 712.8 & CR 306.5b: Back face image, name, types, colors, loyalty 3, and NO inherited front P/T!
    expect(ajani.activeFaceIndex).toBe(1);
    expect(ajani.img).toBe(BACK_IMG);
    expect(ajani.counters.Loyalty).toBe(3);
    expect(d.name).toBe('Ajani, Nacatl Avenger');
    expect(d.isPlaneswalker).toBe(true);
    expect(d.isCreature).toBe(false);
    expect(d.hasPT).toBe(false);
    expect(d.power).toBeNull();
    expect(d.toughness).toBeNull();
    expect(d.loyalty).toBe(3);
    expect(d.colors).toEqual(['R', 'W']);

    // CR 400.7: Leaving battlefield detached Ethereal Armor, which then went to graveyard via SBA!
    expect(state.cards['aura1'].zone).toBe('graveyard');

    // All 3 loyalty abilities are immediately exposed (with -4 disabled because loyalty is 3 < 4)
    const abilities = getActivatableAbilities(state, 0, 'ajani');
    expect(abilities).toHaveLength(3);
    expect(abilities[0].canActivate).toBe(true); // +2
    expect(abilities[1].canActivate).toBe(true); // 0
    expect(abilities[2].canActivate).toBe(false); // -4 needs 4 loyalty
  });

  it('+2 puts a +1/+1 counter on every Cat permanent you control (and NOT non-Cats)', () => {
    let state = initState();
    state = putCard(state, 'ajani', 0, 'battlefield', {
      ...makeAjaniTemplate(),
      activeFaceIndex: 1,
      img: BACK_IMG,
      counters: { Loyalty: 3 }
    });
    state = putCard(state, 'ocelot', 0, 'battlefield', {
      name: 'Ocelot Pride',
      typeLine: 'Creature — Cat',
      basePower: '1',
      baseToughness: '1',
      colors: ['W']
    });
    state = putCard(state, 'cat_tok', 0, 'battlefield', {
      name: 'Cat Warrior',
      typeLine: 'Token Creature — Cat Warrior',
      basePower: '2',
      baseToughness: '1',
      colors: ['W'],
      isToken: true
    });
    state = putCard(state, 'cat_kindred', 0, 'battlefield', {
      name: 'Pride Banner',
      typeLine: 'Kindred Enchantment — Cat',
      colors: ['W']
    });
    state = putCard(state, 'guide', 0, 'battlefield', {
      name: 'Guide of Souls',
      typeLine: 'Creature — Human Cleric',
      basePower: '1',
      baseToughness: '2',
      colors: ['W']
    });

    // Refresh derived layers first
    state = reduce(state, { type: 'ADD_MANA', seatIdx: 0, manaType: 'W', amount: 0 }).state;
    const plusTwo = getActivatableAbilities(state, 0, 'ajani').find(a => a.ability.loyaltyDelta === 2)!;
    state = reduce(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: 'ajani', abilityIdx: plusTwo.ability.actIdx }).state;
    expect(state.cards['ajani'].counters.Loyalty).toBe(5);
    expect(state.cards['ajani'].loyaltyUsedThisTurn).toBe(true);

    // Opponent passes priority -> +2 resolves
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    expect(state.cards['ocelot'].counters['+1/+1']).toBe(1);
    expect(state.derived.byCardId['ocelot'].power).toBe(2);
    expect(state.derived.byCardId['ocelot'].toughness).toBe(2);
    expect(state.cards['cat_tok'].counters['+1/+1']).toBe(1);
    expect(state.cards['cat_kindred'].counters['+1/+1']).toBe(1);
    expect(state.cards['guide'].counters['+1/+1']).toBeUndefined();
  });

  it('0: creates a 2/1 Cat Warrior and skips reflexive damage when only Ajani + a colorless Mountain are controlled', () => {
    let state = initState();
    state = putCard(state, 'ajani', 0, 'battlefield', {
      ...makeAjaniTemplate(),
      activeFaceIndex: 1,
      img: BACK_IMG,
      counters: { Loyalty: 3 }
    });
    state = putCard(state, 'mtn', 0, 'battlefield', {
      name: 'Mountain',
      typeLine: 'Basic Land — Mountain',
      colors: [] // Lands are colorless!
    });
    state = reduce(state, { type: 'ADD_MANA', seatIdx: 0, manaType: 'W', amount: 0 }).state;

    const zeroAb = getActivatableAbilities(state, 0, 'ajani').find(a => a.ability.loyaltyDelta === 0)!;
    state = reduce(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: 'ajani', abilityIdx: zeroAb.ability.actIdx }).state;
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    const cats = state.players[0].zones.battlefield
      .map(id => state.cards[id])
      .filter(c => c.isToken && /Cat Warrior/i.test(c.typeLine));
    expect(cats).toHaveLength(1);
    expect(state.prompts.find(p => p.kind === 'CHOOSE_TARGET_DAMAGE')).toBeUndefined();
    expect(state.stack).toHaveLength(0);
    expect(state.players[1].life).toBe(20);
  });

  it('0: with another red permanent, prompts target, puts reflexive trigger on stack, and re-evaluates creature count on resolution (CR 603.12 / 608.2h)', () => {
    let state = initState();
    state = putCard(state, 'ajani', 0, 'battlefield', {
      ...makeAjaniTemplate(),
      activeFaceIndex: 1,
      img: BACK_IMG,
      counters: { Loyalty: 3 }
    });
    state = putCard(state, 'ragavan', 0, 'battlefield', {
      name: 'Ragavan, Nimble Pilferer',
      typeLine: 'Legendary Creature — Monkey Pirate',
      basePower: '2',
      baseToughness: '1',
      colors: ['R']
    });
    state = putCard(state, 'guide', 0, 'battlefield', {
      name: 'Guide of Souls',
      typeLine: 'Creature — Human Cleric',
      basePower: '1',
      baseToughness: '2',
      colors: ['W']
    });
    state = putCard(state, 'opp_bolt', 1, 'hand', {
      name: 'Lightning Bolt',
      manaCost: '{R}',
      manaValue: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R']
    });
    state = putCard(state, 'opp_mtn', 1, 'battlefield', {
      name: 'Mountain',
      typeLine: 'Basic Land — Mountain',
      colors: []
    });
    state = reduce(state, { type: 'ADD_MANA', seatIdx: 0, manaType: 'W', amount: 0 }).state;

    const zeroAb = getActivatableAbilities(state, 0, 'ajani').find(a => a.ability.loyaltyDelta === 0)!;
    state = reduce(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: 'ajani', abilityIdx: zeroAb.ability.actIdx }).state;
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    // 3 creatures now controlled: Ragavan + Guide + newly created 2/1 Cat Warrior!
    const dmgPrompt = state.prompts.find(p => p.kind === 'CHOOSE_TARGET_DAMAGE');
    expect(dmgPrompt).toBeDefined();
    if (dmgPrompt?.kind === 'CHOOSE_TARGET_DAMAGE') {
      expect(dmgPrompt.amount).toBe(3);
      expect(dmgPrompt.amountExpr).toBe('creatures_you_control');
      expect(dmgPrompt.conditionOtherColorPermanent).toBe('R');
    }

    // Pilot 1 targets Opponent (seat 1) -> reflexive trigger goes on The Stack, opponent gets priority!
    state = reduce(state, {
      type: 'RESOLVE_PROMPT',
      seatIdx: 0,
      promptId: dmgPrompt!.id,
      choice: 'player:1'
    }).state;
    expect(state.stack).toHaveLength(1);
    expect(state.priority.holderSeat).toBe(1);

    // Opponent responds with Lightning Bolt targeting Guide of Souls (drops creatures controlled from 3 -> 2!)
    state = reduce(state, {
      type: 'CAST_SPELL',
      seatIdx: 1,
      cardId: 'opp_bolt',
      targets: [{ kind: 'card', id: 'guide', seatIdx: 0, label: 'Guide of Souls' }],
      autoTap: true
    }).state;
    // Resolve Lightning Bolt (Guide dies!)
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    expect(state.cards['guide'].zone).toBe('graveyard');
    expect(state.stack).toHaveLength(1); // Reflexive trigger still waiting!

    // Now both players pass -> reflexive trigger resolves and MUST deal 2 damage (NOT stale 3)!
    state = passBoth(state);
    expect(state.players[1].life).toBe(18);
  });

  it('0: CR 603.4 intervening-if recheck deals 0 damage if your only other red permanent is removed before reflexive trigger resolves', () => {
    let state = initState();
    state = putCard(state, 'ajani', 0, 'battlefield', {
      ...makeAjaniTemplate(),
      activeFaceIndex: 1,
      img: BACK_IMG,
      counters: { Loyalty: 3 }
    });
    state = putCard(state, 'ragavan', 0, 'battlefield', {
      name: 'Ragavan, Nimble Pilferer',
      typeLine: 'Legendary Creature — Monkey Pirate',
      basePower: '2',
      baseToughness: '1',
      colors: ['R']
    });
    state = putCard(state, 'opp_bolt', 1, 'hand', {
      name: 'Lightning Bolt',
      manaCost: '{R}',
      manaValue: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R']
    });
    state = putCard(state, 'opp_mtn', 1, 'battlefield', {
      name: 'Mountain',
      typeLine: 'Basic Land — Mountain',
      colors: []
    });
    state = reduce(state, { type: 'ADD_MANA', seatIdx: 0, manaType: 'W', amount: 0 }).state;

    const zeroAb = getActivatableAbilities(state, 0, 'ajani').find(a => a.ability.loyaltyDelta === 0)!;
    state = reduce(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: 'ajani', abilityIdx: zeroAb.ability.actIdx }).state;
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    const dmgPrompt = state.prompts.find(p => p.kind === 'CHOOSE_TARGET_DAMAGE')!;
    state = reduce(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: dmgPrompt.id, choice: 'player:1' }).state;

    // Opponent Bolts Ragavan (the ONLY other red permanent!) in response
    state = reduce(state, {
      type: 'CAST_SPELL',
      seatIdx: 1,
      cardId: 'opp_bolt',
      targets: [{ kind: 'card', id: 'ragavan', seatIdx: 0, label: 'Ragavan, Nimble Pilferer' }],
      autoTap: true
    }).state;
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    expect(state.cards['ragavan'].zone).toBe('graveyard');

    // Now reflexive trigger resolves: intervening-if "red permanent other than Ajani" is FALSE -> 0 damage!
    state = passBoth(state);
    expect(state.players[1].life).toBe(20);
  });

  it('−4 preserves lands (even creature-lands), supports optimal multi-type selection (Artifact Creature + Artifact), and resets Ajani to front face if he hits 0 loyalty', () => {
    let state = initState();
    state = putCard(state, 'ajani', 0, 'battlefield', {
      ...makeAjaniTemplate(),
      activeFaceIndex: 1,
      img: BACK_IMG,
      counters: { Loyalty: 4 }
    });
    // Opponent permanents:
    state = putCard(state, 'plains', 1, 'battlefield', {
      name: 'Plains',
      typeLine: 'Basic Land — Plains',
      colors: []
    });
    state = putCard(state, 'dryad_arbor', 1, 'battlefield', {
      name: 'Dryad Arbor',
      typeLine: 'Land Creature — Forest Dryad',
      basePower: '1',
      baseToughness: '1',
      colors: ['G']
    });
    state = putCard(state, 'esper_sentinel', 1, 'battlefield', {
      name: 'Esper Sentinel',
      typeLine: 'Artifact Creature — Human Soldier',
      basePower: '1',
      baseToughness: '1',
      colors: ['W']
    });
    state = putCard(state, 'sol_ring', 1, 'battlefield', {
      name: 'Sol Ring',
      typeLine: 'Artifact',
      colors: []
    });
    state = putCard(state, 'ragavan', 1, 'battlefield', {
      name: 'Ragavan, Nimble Pilferer',
      typeLine: 'Legendary Creature — Monkey Pirate',
      basePower: '2',
      baseToughness: '1',
      colors: ['R']
    });
    state = putCard(state, 'blood_moon', 1, 'battlefield', {
      name: 'Blood Moon',
      typeLine: 'Enchantment',
      colors: ['R']
    });
    state = putCard(state, 'bombardment', 1, 'battlefield', {
      name: 'Goblin Bombardment',
      typeLine: 'Enchantment',
      colors: ['R']
    });
    state = reduce(state, { type: 'ADD_MANA', seatIdx: 0, manaType: 'W', amount: 0 }).state;

    const ultAb = getActivatableAbilities(state, 0, 'ajani').find(a => a.ability.loyaltyDelta === -4)!;
    state = reduce(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: 'ajani', abilityIdx: ultAb.ability.actIdx }).state;

    // Paying -4 puts Ajani to 0 loyalty -> dies as SBA -> resets to front face in graveyard (CR 712.8a)!
    expect(state.cards['ajani'].zone).toBe('graveyard');
    expect(state.cards['ajani'].activeFaceIndex).toBe(0);
    expect(state.cards['ajani'].img).toBe(FRONT_IMG);

    // Resolve -4 from stack
    state = reduce(state, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    const keepPrompt = state.prompts.find(p => p.kind === 'KEEP_PER_TYPE_CHOICE');
    expect(keepPrompt).toBeDefined();
    if (keepPrompt?.kind === 'KEEP_PER_TYPE_CHOICE') {
      // Lands (including Land Creature Dryad Arbor!) must NEVER be in allNonlandIds!
      expect(keepPrompt.allNonlandIds).not.toContain('plains');
      expect(keepPrompt.allNonlandIds).not.toContain('dryad_arbor');
    }

    // Choose Esper Sentinel (as Creature) BEFORE Sol Ring (as Artifact) + Blood Moon (as Enchantment)
    state = reduce(state, {
      type: 'RESOLVE_PROMPT',
      seatIdx: 1,
      promptId: keepPrompt!.id,
      choice: 'esper_sentinel,sol_ring,blood_moon'
    }).state;

    expect(state.cards['plains'].zone).toBe('battlefield');
    expect(state.cards['dryad_arbor'].zone).toBe('battlefield');
    expect(state.cards['esper_sentinel'].zone).toBe('battlefield');
    expect(state.cards['sol_ring'].zone).toBe('battlefield');
    expect(state.cards['blood_moon'].zone).toBe('battlefield');
    expect(state.cards['ragavan'].zone).toBe('graveyard');
    expect(state.cards['bombardment'].zone).toBe('graveyard');
  });
});
