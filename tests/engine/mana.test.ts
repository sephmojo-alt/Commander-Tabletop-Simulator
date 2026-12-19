import { describe, expect, it } from 'vitest';
import {
  activateManaAbility,
  addManaToPool,
  calculateTotalCost,
  canPayManaCost,
  emptyAllManaPools,
  getManaValue,
  parseManaCost,
  payManaCost,
} from '../../src/engine/mana';
import { createEmptyManaPool, createInitialGameState } from '../../src/engine/state';
import {
  AbilityKind,
  ActionType,
  CardType,
  Color,
  CostComponentKind,
  CostModifierKind,
  EventType,
  ManaType,
  Supertype,
  Zone,
  type CardCharacteristics,
  type GameState,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';

function makeForest(): CardCharacteristics {
  return {
    name: 'Forest',
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [Color.Green],
    supertypes: [Supertype.Basic],
    cardTypes: [CardType.Land],
    subtypes: ['Forest'],
    oracleText: '{T}: Add {G}.',
    abilities: [
      {
        id: 'tap_for_g',
        kind: AbilityKind.Mana,
        text: '{T}: Add {G}.',
        costs: [{ kind: CostComponentKind.TapSource }],
        produces: { [ManaType.Green]: 1 },
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function makeCommander(): CardCharacteristics {
  return {
    name: 'Test Commander',
    manaCost: parseManaCost('{1}{G}'),
    manaValue: 2,
    colors: [Color.Green],
    colorIdentity: [Color.Green],
    supertypes: [Supertype.Legendary],
    cardTypes: [CardType.Creature],
    subtypes: ['Elf'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: 2,
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

function makeDeck(playerId: string): PlayerDeckInput {
  return {
    playerId,
    name: `Player ${playerId}`,
    commanders: [{ cardDefId: `cmd_${playerId}`, base: makeCommander() }],
    library: Array.from({ length: 10 }, (_, i) => ({
      cardDefId: `forest_${i}`,
      base: makeForest(),
    })),
  };
}

describe('P1-06: Mana Pool, Cost Calculation & Payment', () => {
  it('parses mana costs accurately including {C} and {X}', () => {
    const parsed = parseManaCost('{2}{W}{U}');
    expect(parsed).toEqual({
      generic: 2,
      W: 1,
      U: 1,
      B: 0,
      R: 0,
      G: 0,
      C: 0,
      xCount: 0,
      raw: '{2}{W}{U}',
    });
    expect(getManaValue(parsed)).toBe(4);

    const xCost = parseManaCost('{X}{X}{R}{C}');
    expect(getManaValue(xCost, 3)).toBe(8);
  });

  it('adds +0, +2, and +4 generic Commander Tax on 1st, 2nd, and 3rd cast from Command Zone', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 30);
    const cmdId = state.command.find((id) => state.objects[id]?.ownerId === 'p1')!;
    const cmdObj = state.objects[cmdId]!;

    const first = calculateTotalCost(state, { object: cmdObj, casterId: 'p1', fromZone: Zone.Command });
    expect(first.commanderTaxGeneric).toBe(0);
    expect(first.totalManaValue).toBe(2);

    const state2: GameState = {
      ...state,
      players: {
        ...state.players,
        p1: {
          ...state.players['p1']!,
          commanderCastsFromCommandZone: { [cmdObj.cardInstanceKey]: 1 },
        },
      },
    };
    const second = calculateTotalCost(state2, { object: cmdObj, casterId: 'p1', fromZone: Zone.Command });
    expect(second.commanderTaxGeneric).toBe(2);
    expect(second.totalManaValue).toBe(4);

    const state3: GameState = {
      ...state,
      players: {
        ...state.players,
        p1: {
          ...state.players['p1']!,
          commanderCastsFromCommandZone: { [cmdObj.cardInstanceKey]: 2 },
        },
      },
    };
    const third = calculateTotalCost(state3, { object: cmdObj, casterId: 'p1', fromZone: Zone.Command });
    expect(third.commanderTaxGeneric).toBe(4);
    expect(third.totalManaValue).toBe(6);
  });

  it('applies cost reductions before Trinisphere-style MinimumTotal floor (Rule 601.2f)', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 31);
    const cardId = state.players['p1']!.hand[0]!;
    const spellObj = {
      ...state.objects[cardId]!,
      base: {
        ...state.objects[cardId]!.base,
        manaCost: parseManaCost('{1}'),
        manaValue: 1,
      },
    };

    const calc = calculateTotalCost(state, {
      object: spellObj,
      casterId: 'p1',
      fromZone: Zone.Hand,
      costModifiers: [
        {
          id: 'eff_red',
          sourceId: 'src_1',
          kind: CostModifierKind.Reduction,
          manaDelta: { generic: 1 },
        },
        {
          id: 'eff_trini',
          sourceId: 'src_2',
          kind: CostModifierKind.MinimumTotal,
          minimumManaValue: 3,
        },
      ],
    });

    expect(calc.mana.generic).toBe(3);
    expect(calc.totalManaValue).toBe(3);
  });

  it('pays colored/colorless pips first and remaining generic deterministically', () => {
    const pool = addManaToPool(createEmptyManaPool(), {
      [ManaType.Colorless]: 1,
      [ManaType.White]: 2,
      [ManaType.Blue]: 1,
    });
    const cost = parseManaCost('{2}{W}{U}');

    expect(canPayManaCost(pool, cost)).toBe(true);
    const after = payManaCost(pool, cost);
    expect(after).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 });
    expect(canPayManaCost(pool, parseManaCost('{2}{W}{G}'))).toBe(false);
  });

  it('activates a basic land mana ability without using the stack and empties pools on phase change', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 32);
    const landHandId = state.players['p1']!.hand[0]!;
    const onBf = moveObjectToZone(state, landHandId, Zone.Battlefield);

    const res = activateManaAbility(onBf.nextState, {
      type: ActionType.ActivateManaAbility,
      playerId: 'p1',
      sourceId: onBf.newObjectId,
      abilityId: 'tap_for_g',
    });

    expect(res.errors).toHaveLength(0);
    expect(res.nextState.stack).toHaveLength(0);
    expect(res.nextState.objects[onBf.newObjectId]?.tapped).toBe(true);
    expect(res.nextState.players['p1']!.manaPool.G).toBe(1);
    expect(res.events.map((e) => e.type)).toEqual([
      EventType.PermanentTapped,
      EventType.ManaAbilityActivated,
      EventType.ManaAdded,
    ]);

    const emptied = emptyAllManaPools(res.nextState);
    expect(emptied.nextState.players['p1']!.manaPool.G).toBe(0);
    expect(emptied.events.map((e) => e.type)).toEqual([EventType.ManaEmptied]);
  });
});
