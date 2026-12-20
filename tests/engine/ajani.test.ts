import { describe, expect, it } from 'vitest';
import { mapScryfallCardToDeckEntry } from '../../src/data/scryfallMapper';
import { addManaToPool, parseManaCost } from '../../src/engine/mana';
import { dispatchAction } from '../../src/engine/priority';
import { createInitialGameState } from '../../src/engine/state';
import { collectTriggersForEvents, flushTriggersToStack } from '../../src/engine/triggers';
import {
  ActionType,
  CardType,
  Color,
  CounterType,
  ManaType,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type DeckCardEntry,
  type GameState,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';

function makeAjaniEntry(): DeckCardEntry {
  const mapped = mapScryfallCardToDeckEntry({
    name: 'Ajani, Nacatl Pariah // Ajani, Nacatl Avenger',
    cmc: 2,
    color_identity: ['R', 'W'],
    keywords: ['Transform'],
    card_faces: [
      {
        name: 'Ajani, Nacatl Pariah',
        mana_cost: '{1}{W}',
        type_line: 'Legendary Creature — Cat Warrior',
        oracle_text:
          'When Ajani enters, create a 2/1 white Cat Warrior creature token.\nWhenever one or more other Cats you control die, you may exile Ajani, then return him to the battlefield transformed under his owner\'s control.',
        colors: ['W'],
        power: '1',
        toughness: '2',
      },
      {
        name: 'Ajani, Nacatl Avenger',
        mana_cost: '',
        type_line: 'Legendary Planeswalker — Ajani',
        oracle_text:
          '+2: Put a +1/+1 counter on each Cat you control.\n0: Create a 2/1 white Cat Warrior creature token. When you do, if you control a red permanent other than Ajani, he deals damage equal to the number of creatures you control to any target.\n−4: Each opponent chooses an artifact, a creature, an enchantment, and a planeswalker from among the nonland permanents they control, then sacrifices the rest.',
        colors: ['R', 'W'],
        color_indicator: ['R', 'W'],
        loyalty: '3',
      },
    ],
  });
  return {
    cardDefId: 'ajani_nacatl_pariah',
    base: mapped.base,
    ...(mapped.backFace ? { backFace: mapped.backFace } : {}),
  };
}

function makeSimpleCard(
  name: string,
  cardTypes: readonly CardType[],
  opts?: {
    subtypes?: readonly string[];
    colors?: readonly Color[];
    power?: number | null;
    toughness?: number | null;
    manaValue?: number;
  },
): CardCharacteristics {
  return {
    name,
    manaCost: opts?.manaValue ? parseManaCost(`{${opts.manaValue}}`) : null,
    manaValue: opts?.manaValue ?? 1,
    colors: opts?.colors ?? [],
    colorIdentity: opts?.colors ?? [],
    supertypes: [],
    cardTypes,
    subtypes: opts?.subtypes ?? [],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: opts?.power ?? (cardTypes.includes(CardType.Creature) ? 1 : null),
    toughness: opts?.toughness ?? (cardTypes.includes(CardType.Creature) ? 1 : null),
    loyalty: null,
    defense: null,
  };
}

function makeDecks(p1Cards: readonly DeckCardEntry[], p2Cards: readonly DeckCardEntry[] = []): PlayerDeckInput[] {
  const pad = (prefix: string, n: number): DeckCardEntry[] =>
    Array.from({ length: n }, (_, i) => ({
      cardDefId: `${prefix}_pad_${i}`,
      base: makeSimpleCard(`${prefix} Filler ${i}`, [CardType.Creature], { subtypes: ['Soldier'], power: 2, toughness: 2 }),
    }));
  return [
    {
      playerId: 'p1',
      name: 'P1',
      commanders: [],
      library: [...p1Cards, ...pad('p1', Math.max(0, 14 - p1Cards.length))],
    },
    {
      playerId: 'p2',
      name: 'P2',
      commanders: [],
      library: [...p2Cards, ...pad('p2', Math.max(0, 14 - p2Cards.length))],
    },
  ];
}

function findCard(state: GameState, playerId: string, name: string): string {
  const p = state.players[playerId]!;
  return [...p.hand, ...p.library].find((id) => state.objects[id]?.base.name === name)!;
}

function passUntilEmpty(state: GameState): GameState {
  let cur = state;
  for (let i = 0; i < 20 && cur.stack.length > 0 && cur.pendingChoice === null; i += 1) {
    const prio = cur.priorityPlayerId ?? cur.activePlayerId;
    const res = dispatchAction(cur, { type: ActionType.PassPriority, playerId: prio });
    expect(res.errors).toEqual([]);
    cur = res.nextState;
  }
  return cur;
}

describe('Ajani, Nacatl Pariah // Ajani, Nacatl Avenger — Main Engine & Compiler', () => {
  it('compiles BOTH front and back faces to FULL coverage with loyalty abilities', () => {
    const entry = makeAjaniEntry();
    expect(entry.base.compileCoverage).toBe('FULL');
    expect(entry.base.unparsedClauses ?? []).toEqual([]);
    expect(entry.base.abilities).toHaveLength(2);

    expect(entry.backFace).toBeDefined();
    expect(entry.backFace!.compileCoverage).toBe('FULL');
    expect(entry.backFace!.unparsedClauses ?? []).toEqual([]);
    expect(entry.backFace!.abilities).toHaveLength(3);
    expect(entry.backFace!.loyalty).toBe(3);
    expect(entry.backFace!.colors).toEqual([Color.Red, Color.White]);
  });

  it('transforms on Cat death with 3 Loyalty (CR 306.5b), executes +2 (CR 606.3 once/turn), 0 reflexive damage (CR 603.12 / 608.2h), and −4 keep-one-per-type', () => {
    const ajaniEntry = makeAjaniEntry();
    const ragavan: DeckCardEntry = {
      cardDefId: 'ragavan',
      base: makeSimpleCard('Ragavan', [CardType.Creature], { subtypes: ['Monkey', 'Pirate'], colors: [Color.Red], power: 2, toughness: 1 }),
    };
    const nonCat: DeckCardEntry = {
      cardDefId: 'guide',
      base: makeSimpleCard('Guide of Souls', [CardType.Creature], { subtypes: ['Human', 'Cleric'], colors: [Color.White], power: 1, toughness: 2 }),
    };
    const p2Cards: DeckCardEntry[] = [
      { cardDefId: 'p2_plains', base: makeSimpleCard('Plains', [CardType.Land], { subtypes: ['Plains'] }) },
      { cardDefId: 'p2_dryad', base: makeSimpleCard('Dryad Arbor', [CardType.Land, CardType.Creature], { subtypes: ['Forest', 'Dryad'], colors: [Color.Green], power: 1, toughness: 1 }) },
      { cardDefId: 'p2_artcre', base: makeSimpleCard('Esper Sentinel', [CardType.Artifact, CardType.Creature], { subtypes: ['Human', 'Soldier'], colors: [Color.White], manaValue: 1 }) },
      { cardDefId: 'p2_art', base: makeSimpleCard('Sol Ring', [CardType.Artifact], { manaValue: 1 }) },
      { cardDefId: 'p2_cre2', base: makeSimpleCard('Grizzly Bears', [CardType.Creature], { subtypes: ['Bear'], colors: [Color.Green], power: 2, toughness: 2, manaValue: 2 }) },
      { cardDefId: 'p2_ench1', base: makeSimpleCard('Blood Moon', [CardType.Enchantment], { colors: [Color.Red], manaValue: 3 }) },
      { cardDefId: 'p2_ench2', base: makeSimpleCard('Impact Tremors', [CardType.Enchantment], { colors: [Color.Red], manaValue: 2 }) },
    ];

    let state = createInitialGameState(
      makeDecks([ajaniEntry, ragavan, nonCat], p2Cards),
      4242,
      { startingLife: 20 },
    ).state;
    state = {
      ...state,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
    };

    // Put Ajani into hand, give {1}{W}, cast and resolve
    const ajaniLibId = findCard(state, 'p1', 'Ajani, Nacatl Pariah');
    if (state.objects[ajaniLibId]!.zone !== Zone.Hand) {
      state = moveObjectToZone(state, ajaniLibId, Zone.Hand).nextState;
    }
    const ajaniHandId = findCard(state, 'p1', 'Ajani, Nacatl Pariah');
    state = {
      ...state,
      players: {
        ...state.players,
        p1: {
          ...state.players.p1!,
          manaPool: addManaToPool(state.players.p1!.manaPool, { [ManaType.White]: 1, [ManaType.Colorless]: 1 }),
        },
      },
    };
    const castRes = dispatchAction(state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: ajaniHandId,
      fromZone: Zone.Hand,
    });
    expect(castRes.errors).toEqual([]);
    state = passUntilEmpty(castRes.nextState);

    // ETB trigger should be on stack or pending -> order & resolve -> creates 2/1 Cat Warrior token
    if (state.pendingChoice !== null && state.pendingTriggers.length > 0) {
      const ord = dispatchAction(state, {
        type: ActionType.OrderTriggers,
        playerId: 'p1',
        orderedChoices: state.pendingTriggers.map((t) => ({ triggerId: t.id, targets: [] })),
      });
      expect(ord.errors).toEqual([]);
      state = passUntilEmpty(ord.nextState);
    }

    const catTokenId = state.battlefield.find((id) => state.objects[id]?.isToken && state.objects[id]?.base.subtypes.includes('Cat'));
    expect(catTokenId).toBeDefined();

    // Kill the Cat Warrior token -> Ajani triggers -> exiles & returns transformed with 3 Loyalty!
    const died = moveObjectToZone(state, catTokenId!, Zone.Graveyard);
    state = collectTriggersForEvents(died.nextState, died.events).nextState;
    expect(state.pendingTriggers.length).toBe(1);
    state = flushTriggersToStack(state).nextState;
    if (state.pendingChoice !== null && state.pendingTriggers.length > 0) {
      const ordTransform = dispatchAction(state, {
        type: ActionType.OrderTriggers,
        playerId: 'p1',
        orderedChoices: state.pendingTriggers.map((t) => ({ triggerId: t.id, targets: [] })),
      });
      expect(ordTransform.errors).toEqual([]);
      state = passUntilEmpty(ordTransform.nextState);
    } else {
      state = passUntilEmpty(state);
    }

    const pwId = state.battlefield.find(
      (id) => state.objects[id]?.isTransformed && state.objects[id]?.backFace?.name === 'Ajani, Nacatl Avenger',
    );
    expect(pwId).toBeDefined();
    const pw = state.objects[pwId!]!;
    expect(pw.counters[CounterType.Loyalty]).toBe(3);
    expect(pw.computed?.effective.cardTypes).toEqual([CardType.Planeswalker]);
    expect(pw.computed?.effective.power).toBeNull();
    expect(pw.computed?.effective.colors).toEqual([Color.Red, Color.White]);

    // Put Ragavan (red creature), Guide of Souls (non-Cat), and a Cat token on battlefield
    const ragId = findCard(state, 'p1', 'Ragavan');
    state = moveObjectToZone(state, ragId, Zone.Battlefield, { controllerId: 'p1' }).nextState;
    const guideId = findCard(state, 'p1', 'Guide of Souls');
    state = moveObjectToZone(state, guideId, Zone.Battlefield, { controllerId: 'p1' }).nextState;
    state = { ...state, priorityPlayerId: 'p1', passedPriorityPlayerIds: [] };

    // Activate 0: Create 2/1 Cat Warrior + reflexive damage (Ragavan is another red permanent!)
    const zeroAb = pw.computed!.effective.abilities.find((a) => a.text.startsWith('0:'))!;
    expect(zeroAb).toBeDefined();
    const actZero = dispatchAction(state, {
      type: ActionType.ActivateAbility,
      playerId: 'p1',
      sourceId: pwId!,
      abilityId: zeroAb.id,
    });
    expect(actZero.errors).toEqual([]);
    state = passUntilEmpty(actZero.nextState);

    // CR 606.3: Attempting a second loyalty ability on the SAME turn MUST fail!
    const plusTwoAb = pw.computed!.effective.abilities.find((a) => a.text.startsWith('+2:'))!;
    const secondTry = dispatchAction(
      { ...state, pendingChoice: null },
      { type: ActionType.ActivateAbility, playerId: 'p1', sourceId: pwId!, abilityId: plusTwoAb.id },
    );
    expect(secondTry.errors.length).toBeGreaterThan(0);

    // Order the reflexive damage trigger targeting P2 -> deals 3 damage (Ragavan + Guide + new Cat Warrior!)
    expect(state.pendingTriggers.length).toBe(1);
    const reflTrig = state.pendingTriggers[0]!;
    const ordRefl = dispatchAction(state, {
      type: ActionType.OrderTriggers,
      playerId: 'p1',
      orderedChoices: [
        {
          triggerId: reflTrig.id,
          targets: [{ kind: 'PLAYER', id: 'p2' }],
        },
      ],
    });
    expect(ordRefl.errors).toEqual([]);
    state = passUntilEmpty(ordRefl.nextState);
    const p1CreNames = state.battlefield
      .map((id) => state.objects[id]!)
      .filter((o) => (o.computed?.effective ?? o.base).cardTypes.includes(CardType.Creature))
      .map((o) => `${o.controllerId}:${(o.computed?.effective ?? o.base).name}`);
    expect(p1CreNames).toEqual(['p1:Ragavan', 'p1:Guide of Souls', 'p1:Cat Warrior']);
    expect(state.players.p2!.life).toBe(17); // 20 - 3 creatures controlled!

    // Advance turnNumber so we can activate +2 on next turn!
    state = { ...state, turnNumber: state.turnNumber + 1, priorityPlayerId: 'p1', passedPriorityPlayerIds: [] };
    const actPlusTwo = dispatchAction(state, {
      type: ActionType.ActivateAbility,
      playerId: 'p1',
      sourceId: pwId!,
      abilityId: plusTwoAb.id,
    });
    expect(actPlusTwo.errors).toEqual([]);
    state = passUntilEmpty(actPlusTwo.nextState);

    expect(state.objects[pwId!]!.counters[CounterType.Loyalty]).toBe(5);
    const newCatId = state.battlefield.find(
      (id) => state.objects[id]?.isToken && state.objects[id]?.base.subtypes.includes('Cat'),
    )!;
    expect(state.objects[newCatId]!.counters[CounterType.PlusOnePlusOne]).toBe(1);
    const liveGuideId = state.battlefield.find((id) => state.objects[id]?.base.name === 'Guide of Souls')!;
    expect(state.objects[liveGuideId]!.counters[CounterType.PlusOnePlusOne]).toBeUndefined();

    // Put P2's permanents onto battlefield and activate -4 on next turn!
    for (const nm of ['Plains', 'Dryad Arbor', 'Esper Sentinel', 'Sol Ring', 'Grizzly Bears', 'Blood Moon', 'Impact Tremors']) {
      const cid = findCard(state, 'p2', nm);
      state = moveObjectToZone(state, cid, Zone.Battlefield, { controllerId: 'p2' }).nextState;
    }
    state = { ...state, turnNumber: state.turnNumber + 1, priorityPlayerId: 'p1', passedPriorityPlayerIds: [] };

    const ultAb = pw.computed!.effective.abilities.find((a) => a.text.startsWith('−4:'))!;
    const actUlt = dispatchAction(state, {
      type: ActionType.ActivateAbility,
      playerId: 'p1',
      sourceId: pwId!,
      abilityId: ultAb.id,
    });
    expect(actUlt.errors).toEqual([]);
    state = passUntilEmpty(actUlt.nextState);

    expect(state.objects[pwId!]!.counters[CounterType.Loyalty]).toBe(1);
    const p2BfNames = state.battlefield
      .filter((id) => state.objects[id]?.controllerId === 'p2')
      .map((id) => state.objects[id]!.base.name);
    // Lands (Plains + Dryad Arbor) MUST survive!
    expect(p2BfNames).toContain('Plains');
    expect(p2BfNames).toContain('Dryad Arbor');
    // At most 1 Enchantment survives (Blood Moon kept over Impact Tremors)
    expect(p2BfNames).toContain('Blood Moon');
    expect(p2BfNames).not.toContain('Impact Tremors');
    // Artifact + Creature kept cleanly (2 nonland permanents across Artifact & Creature slots)
    expect(p2BfNames.filter((n) => n === 'Esper Sentinel' || n === 'Sol Ring' || n === 'Grizzly Bears')).toHaveLength(2);
  });
});
