import { describe, expect, it } from 'vitest';
import { mapScryfallCardToDeckEntry } from '../../src/data/scryfallMapper';
import { getLegalActions } from '../../src/engine/legalActions';
import {
  activateManaAbility,
  addManaToPool,
  calculateTotalCost,
  canPayManaCost,
  emptyAllManaPools,
  getManaValue,
  parseManaCost,
  payManaCost,
  payManaCostForContext,
} from '../../src/engine/mana';
import { dispatchAction } from '../../src/engine/priority';
import { counterStackItem } from '../../src/engine/stack';
import { createEmptyManaPool, createInitialGameState } from '../../src/engine/state';
import {
  AbilityKind,
  ActionType,
  CardType,
  Color,
  CostComponentKind,
  CostModifierKind,
  EngineErrorCode,
  EventType,
  ManaType,
  Supertype,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type GameState,
  type ManaAbility,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';
import { createAuditLedger } from '../sim/auditor/ledger';
import { auditWithRulesOracle } from '../sim/auditor/rulesOracle';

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

  it('requires an explicit color choice (W/U/B/R/G) for Treasure, Gold, and any-color mana abilities and rejects Colorless (CR 106.1a/b)', () => {
    const treasureMapped = mapScryfallCardToDeckEntry({
      name: 'Treasure',
      mana_cost: '',
      cmc: 0,
      type_line: 'Artifact — Treasure',
      oracle_text: '{T}, Sacrifice this artifact: Add one mana of any color.',
      colors: [],
      color_identity: [],
    });
    const goldMapped = mapScryfallCardToDeckEntry({
      name: 'Gold',
      mana_cost: '',
      cmc: 0,
      type_line: 'Artifact — Gold',
      oracle_text: 'Sacrifice this artifact: Add one mana of any color.',
      colors: [],
      color_identity: [],
    });
    const lotusMapped = mapScryfallCardToDeckEntry({
      name: 'Black Lotus',
      mana_cost: '{0}',
      cmc: 0,
      type_line: 'Artifact',
      oracle_text: '{T}, Sacrifice Black Lotus: Add three mana of any one color.',
      colors: [],
      color_identity: [],
    });
    const solRingMapped = mapScryfallCardToDeckEntry({
      name: 'Sol Ring',
      mana_cost: '{1}',
      cmc: 1,
      type_line: 'Artifact',
      oracle_text: '{T}: Add {C}{C}.',
      colors: [],
      color_identity: [],
    });

    const p1Deck: PlayerDeckInput = {
      playerId: 'p1',
      name: 'P1',
      commanders: [],
      library: [
        { cardDefId: 'treasure', ...treasureMapped },
        { cardDefId: 'gold', ...goldMapped },
        { cardDefId: 'lotus', ...lotusMapped },
        { cardDefId: 'sol_ring', ...solRingMapped },
        ...makeDeck('p1').library,
      ],
    };
    let state = createInitialGameState([p1Deck, makeDeck('p2')], 99).state;
    const findByName = (name: string) =>
      [...state.players['p1']!.hand, ...state.players['p1']!.library].find(
        (id) => state.objects[id]?.base.name === name,
      )!;

    const placedTreasure = moveObjectToZone(state, findByName('Treasure'), Zone.Battlefield);
    state = placedTreasure.nextState;
    const placedGold = moveObjectToZone(state, findByName('Gold'), Zone.Battlefield);
    state = placedGold.nextState;
    const placedLotus = moveObjectToZone(state, findByName('Black Lotus'), Zone.Battlefield);
    state = placedLotus.nextState;
    const placedSol = moveObjectToZone(state, findByName('Sol Ring'), Zone.Battlefield);
    state = placedSol.nextState;

    const treasureAb = state.objects[placedTreasure.newObjectId]!.base.abilities.find(
      (a): a is ManaAbility => a.kind === AbilityKind.Mana,
    )!;
    const goldAb = state.objects[placedGold.newObjectId]!.base.abilities.find(
      (a): a is ManaAbility => a.kind === AbilityKind.Mana,
    )!;
    const lotusAb = state.objects[placedLotus.newObjectId]!.base.abilities.find(
      (a): a is ManaAbility => a.kind === AbilityKind.Mana,
    )!;
    const solAb = state.objects[placedSol.newObjectId]!.base.abilities.find(
      (a): a is ManaAbility => a.kind === AbilityKind.Mana,
    )!;

    // 1. Legal actions for Treasure enumerate strictly W/U/B/R/G — NEVER Colorless (C) and NEVER undefined
    const legal = getLegalActions({ ...state, priorityPlayerId: 'p1' }, 'p1');
    const treasureLegal = legal
      .map((l) => l.action)
      .filter(
        (a): a is Extract<typeof a, { type: ActionType.ActivateManaAbility }> =>
          a.type === ActionType.ActivateManaAbility && a.sourceId === placedTreasure.newObjectId,
      );
    expect(treasureLegal.map((a) => a.chosenManaType)).toEqual([
      ManaType.White,
      ManaType.Blue,
      ManaType.Black,
      ManaType.Red,
      ManaType.Green,
    ]);

    // 2. Omitting chosenManaType on Treasure is REJECTED (no silent fallback to Colorless!)
    const missingChoice = activateManaAbility(state, {
      type: ActionType.ActivateManaAbility,
      playerId: 'p1',
      sourceId: placedTreasure.newObjectId,
      abilityId: treasureAb.id,
    });
    expect(missingChoice.errors[0]?.code).toBe(EngineErrorCode.InvalidAction);

    // 3. Explicitly requesting Colorless (C) on Treasure is REJECTED
    const colorlessTreasure = activateManaAbility(state, {
      type: ActionType.ActivateManaAbility,
      playerId: 'p1',
      sourceId: placedTreasure.newObjectId,
      abilityId: treasureAb.id,
      chosenManaType: ManaType.Colorless,
    });
    expect(colorlessTreasure.errors[0]?.code).toBe(EngineErrorCode.InvalidAction);

    // 4. Choosing Red on Treasure succeeds: taps, sacrifices Treasure to graveyard, adds {R}
    const redTreasure = activateManaAbility(state, {
      type: ActionType.ActivateManaAbility,
      playerId: 'p1',
      sourceId: placedTreasure.newObjectId,
      abilityId: treasureAb.id,
      chosenManaType: ManaType.Red,
    });
    expect(redTreasure.errors).toEqual([]);
    expect(redTreasure.nextState.players['p1']!.manaPool.R).toBe(1);
    expect(redTreasure.nextState.players['p1']!.manaPool.C).toBe(0);
    expect(redTreasure.nextState.battlefield.includes(placedTreasure.newObjectId)).toBe(false);
    state = redTreasure.nextState;

    // 5. Gold token works even while tapped (CR 111.10b: no {T} cost), rejects Colorless, adds chosen Blue
    const tappedGoldState = {
      ...state,
      objects: {
        ...state.objects,
        [placedGold.newObjectId]: { ...state.objects[placedGold.newObjectId]!, tapped: true },
      },
    };
    const colorlessGold = activateManaAbility(tappedGoldState, {
      type: ActionType.ActivateManaAbility,
      playerId: 'p1',
      sourceId: placedGold.newObjectId,
      abilityId: goldAb.id,
      chosenManaType: ManaType.Colorless,
    });
    expect(colorlessGold.errors[0]?.code).toBe(EngineErrorCode.InvalidAction);

    const blueGold = activateManaAbility(tappedGoldState, {
      type: ActionType.ActivateManaAbility,
      playerId: 'p1',
      sourceId: placedGold.newObjectId,
      abilityId: goldAb.id,
      chosenManaType: ManaType.Blue,
    });
    expect(blueGold.errors).toEqual([]);
    expect(blueGold.nextState.players['p1']!.manaPool.U).toBe(1);
    expect(blueGold.nextState.battlefield.includes(placedGold.newObjectId)).toBe(false);
    state = blueGold.nextState;

    // 6. Black Lotus adds 3 mana of chosen color (and rejects Colorless)
    const greenLotus = activateManaAbility(state, {
      type: ActionType.ActivateManaAbility,
      playerId: 'p1',
      sourceId: placedLotus.newObjectId,
      abilityId: lotusAb.id,
      chosenManaType: ManaType.Green,
    });
    expect(greenLotus.errors).toEqual([]);
    expect(greenLotus.nextState.players['p1']!.manaPool.G).toBe(3);
    state = greenLotus.nextState;

    // 7. Sol Ring explicitly says "Add {C}{C}." -> STILL legally produces {C}{C} without a color choice
    const solRes = activateManaAbility(state, {
      type: ActionType.ActivateManaAbility,
      playerId: 'p1',
      sourceId: placedSol.newObjectId,
      abilityId: solAb.id,
    });
    expect(solRes.errors).toEqual([]);
    expect(solRes.nextState.players['p1']!.manaPool.C).toBe(2);

    // 8. Auditor catches any synthetic ManaAdded({ C: 1 }) emitted by an any-color source
    const ledger = createAuditLedger();
    ledger.recordEvents(state, [
      {
        id: 'evt_bad_treasure_c',
        type: EventType.ManaAdded,
        playerId: 'p1',
        sourceId: placedTreasure.newObjectId,
        timestamp: state.globalTimestamp + 1,
        turnNumber: state.turnNumber,
        step: state.step,
        details: {
          mana: { C: 1 },
          sourceName: 'Treasure',
          oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.',
          abilityText: '{T}, Sacrifice ~: Add one mana of any color.',
        },
      },
    ]);
    const report = auditWithRulesOracle(ledger, 501);
    expect(
      report.violations.some((v) => v.cardNameOrRule.includes('Illegal Colorless From Any-Color Mana')),
    ).toBe(true);
  });

  it('enforces CR 106.6 restricted mana from Oracle text (Powerstone, Mishra Workshop, Jeweled Lotus, Jegantha, Delighted Halfling) and catches dropped restrictions in auditor', () => {
    const powerstone = mapScryfallCardToDeckEntry({
      name: 'Powerstone',
      mana_cost: '',
      cmc: 0,
      type_line: 'Artifact — Powerstone',
      oracle_text: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.",
      colors: [],
      color_identity: [],
    });
    const workshop = mapScryfallCardToDeckEntry({
      name: "Mishra's Workshop",
      mana_cost: '',
      cmc: 0,
      type_line: 'Land',
      oracle_text: '{T}: Add {C}{C}{C}. Spend this mana only to cast artifact spells.',
      colors: [],
      color_identity: [],
    });
    const jeweledLotus = mapScryfallCardToDeckEntry({
      name: 'Jeweled Lotus',
      mana_cost: '{0}',
      cmc: 0,
      type_line: 'Artifact',
      oracle_text:
        '{T}, Sacrifice Jeweled Lotus: Add three mana of any one color. Spend this mana only to cast your commander.',
      colors: [],
      color_identity: [],
    });
    const jegantha = mapScryfallCardToDeckEntry({
      name: 'Jegantha, the Wellspring',
      mana_cost: '{4}{R/G}',
      cmc: 5,
      type_line: 'Legendary Creature — Elemental Elk',
      oracle_text:
        "{T}: Add {W}{U}{B}{R}{G}. This mana can't be spent to pay generic mana costs.",
      power: '5',
      toughness: '5',
      colors: ['R', 'G'],
      color_identity: ['W', 'U', 'B', 'R', 'G'],
    });
    const halfling = mapScryfallCardToDeckEntry({
      name: 'Delighted Halfling',
      mana_cost: '{G}',
      cmc: 1,
      type_line: 'Creature — Halfling Citizen',
      oracle_text:
        "{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a legendary spell, and that spell can't be countered.",
      power: '1',
      toughness: '2',
      colors: ['G'],
      color_identity: ['G'],
    });
    const solRing = mapScryfallCardToDeckEntry({
      name: 'Sol Ring',
      mana_cost: '{1}',
      cmc: 1,
      type_line: 'Artifact',
      oracle_text: '{T}: Add {C}{C}.',
      colors: [],
      color_identity: [],
    });
    const canyon = mapScryfallCardToDeckEntry({
      name: 'Sunbaked Canyon',
      mana_cost: '',
      cmc: 0,
      type_line: 'Land',
      oracle_text: '{T}, Pay 1 life: Add {R} or {W}.\n{1}, {T}, Sacrifice Sunbaked Canyon: Draw a card.',
      colors: [],
      color_identity: ['R', 'W'],
    });
    const colorlessCreature = mapScryfallCardToDeckEntry({
      name: 'Matter Reshaper',
      mana_cost: '{1}',
      cmc: 1,
      type_line: 'Creature — Eldrazi',
      oracle_text: '',
      power: '1',
      toughness: '1',
      colors: [],
      color_identity: [],
    });
    const legendaryCreature = mapScryfallCardToDeckEntry({
      name: 'Isamaru, Hound of Konda',
      mana_cost: '{W}',
      cmc: 1,
      type_line: 'Legendary Creature — Dog',
      oracle_text: '',
      power: '2',
      toughness: '2',
      colors: ['W'],
      color_identity: ['W'],
    });
    const commanderCard = mapScryfallCardToDeckEntry({
      name: 'Commander Dragon',
      mana_cost: '{R}{R}{R}',
      cmc: 3,
      type_line: 'Legendary Creature — Dragon',
      oracle_text: '',
      power: '4',
      toughness: '4',
      colors: ['R'],
      color_identity: ['R'],
    });
    const fiveColorSpell = mapScryfallCardToDeckEntry({
      name: 'WUBRG Avatar',
      mana_cost: '{W}{U}{B}{R}{G}',
      cmc: 5,
      type_line: 'Creature — Avatar',
      oracle_text: '',
      power: '5',
      toughness: '5',
      colors: ['W', 'U', 'B', 'R', 'G'],
      color_identity: ['W', 'U', 'B', 'R', 'G'],
    });

    const p1Deck: PlayerDeckInput = {
      playerId: 'p1',
      name: 'P1',
      commanders: [{ cardDefId: 'cmd_dragon', ...commanderCard }],
      library: [
        { cardDefId: 'powerstone', ...powerstone },
        { cardDefId: 'workshop', ...workshop },
        { cardDefId: 'jeweled_lotus', ...jeweledLotus },
        { cardDefId: 'jegantha', ...jegantha },
        { cardDefId: 'halfling', ...halfling },
        { cardDefId: 'sol_ring', ...solRing },
        { cardDefId: 'canyon', ...canyon },
        { cardDefId: 'nonartifact_1', ...colorlessCreature },
        { cardDefId: 'isamaru', ...legendaryCreature },
        { cardDefId: 'wubrg_avatar', ...fiveColorSpell },
        ...makeDeck('p1').library,
      ],
    };

    let baseState = createInitialGameState([p1Deck, makeDeck('p2')], 106).state;
    baseState = { ...baseState, step: TurnStep.Main1, activePlayerId: 'p1', priorityPlayerId: 'p1' };

    const findObj = (s: GameState, name: string) =>
      Object.values(s.objects).find((o) => o.ownerId === 'p1' && o.base.name === name)!.id;

    // 1. Powerstone: {C} CANNOT cast nonartifact creature, CAN cast Sol Ring (artifact), CAN activate Sunbaked Canyon!
    {
      let s = baseState;
      const ps = moveObjectToZone(s, findObj(s, 'Powerstone'), Zone.Battlefield);
      s = ps.nextState;
      const cn = moveObjectToZone(s, findObj(s, 'Sunbaked Canyon'), Zone.Battlefield);
      s = cn.nextState;
      const sol = moveObjectToZone(s, findObj(s, 'Sol Ring'), Zone.Hand);
      s = sol.nextState;
      const cre = moveObjectToZone(s, findObj(s, 'Matter Reshaper'), Zone.Hand);
      s = cre.nextState;

      const psAb = s.objects[ps.newObjectId]!.base.abilities.find((a): a is ManaAbility => a.kind === AbilityKind.Mana)!;
      s = activateManaAbility(s, {
        type: ActionType.ActivateManaAbility,
        playerId: 'p1',
        sourceId: ps.newObjectId,
        abilityId: psAb.id,
      }).nextState;

      expect(s.players['p1']!.manaPool.C).toBe(0);
      expect(s.players['p1']!.restrictedMana?.length).toBe(1);

      const legal = getLegalActions(s, 'p1');
      // Cannot cast nonartifact creature with Powerstone mana!
      expect(legal.some((l) => l.action.type === ActionType.CastSpell && l.action.objectId === cre.newObjectId)).toBe(false);
      const badCast = dispatchAction(s, {
        type: ActionType.CastSpell,
        playerId: 'p1',
        objectId: cre.newObjectId,
        fromZone: Zone.Hand,
      });
      expect(badCast.errors[0]?.code).toBe(EngineErrorCode.InsufficientMana);

      // CAN cast Artifact spell (Sol Ring)!
      expect(legal.some((l) => l.action.type === ActionType.CastSpell && l.action.objectId === sol.newObjectId)).toBe(true);
      const goodArtifactCast = dispatchAction(s, {
        type: ActionType.CastSpell,
        playerId: 'p1',
        objectId: sol.newObjectId,
        fromZone: Zone.Hand,
      });
      expect(goodArtifactCast.errors).toEqual([]);
      expect(goodArtifactCast.nextState.players['p1']!.restrictedMana).toEqual([]);

      // CAN activate non-artifact permanent ability (Sunbaked Canyon {1}, {T}, Sac: Draw)!
      expect(legal.some((l) => l.action.type === ActionType.ActivateAbility && l.action.sourceId === cn.newObjectId)).toBe(true);
      // CAN pay COST_PAYMENT (e.g. Rupture Spire {1})!
      expect(
        payManaCostForContext(s.players['p1']!.manaPool, s.players['p1']!.restrictedMana, parseManaCost('{1}'), {
          kind: 'COST_PAYMENT',
        }),
      ).not.toBeNull();
    }

    // 2. Mishra's Workshop: {C}{C}{C} CAN cast Artifact spells, CANNOT activate abilities or pay COST_PAYMENT!
    {
      let s = baseState;
      const ws = moveObjectToZone(s, findObj(s, "Mishra's Workshop"), Zone.Battlefield);
      s = ws.nextState;
      const cn = moveObjectToZone(s, findObj(s, 'Sunbaked Canyon'), Zone.Battlefield);
      s = cn.nextState;
      const sol = moveObjectToZone(s, findObj(s, 'Sol Ring'), Zone.Hand);
      s = sol.nextState;
      const wsAb = s.objects[ws.newObjectId]!.base.abilities.find((a): a is ManaAbility => a.kind === AbilityKind.Mana)!;
      s = activateManaAbility(s, {
        type: ActionType.ActivateManaAbility,
        playerId: 'p1',
        sourceId: ws.newObjectId,
        abilityId: wsAb.id,
      }).nextState;
      expect(s.players['p1']!.restrictedMana?.length).toBe(3);

      const legal = getLegalActions(s, 'p1');
      expect(legal.some((l) => l.action.type === ActionType.CastSpell && l.action.objectId === sol.newObjectId)).toBe(true);
      expect(legal.some((l) => l.action.type === ActionType.ActivateAbility && l.action.sourceId === cn.newObjectId)).toBe(false);
      expect(
        payManaCostForContext(s.players['p1']!.manaPool, s.players['p1']!.restrictedMana, parseManaCost('{1}'), {
          kind: 'COST_PAYMENT',
        }),
      ).toBeNull();

      // Emptying mana pools clears restrictedMana as well
      const emptied = emptyAllManaPools(s);
      expect(emptied.nextState.players['p1']!.restrictedMana).toEqual([]);
    }

    // 3. Jeweled Lotus: requires color choice (no Colorless), CAN cast Commander, CANNOT cast non-commander
    {
      let s = baseState;
      const jl = moveObjectToZone(s, findObj(s, 'Jeweled Lotus'), Zone.Battlefield);
      s = jl.nextState;
      const cre = moveObjectToZone(s, findObj(s, 'Matter Reshaper'), Zone.Hand);
      s = cre.nextState;
      const jlAb = s.objects[jl.newObjectId]!.base.abilities.find((a): a is ManaAbility => a.kind === AbilityKind.Mana)!;
      expect(
        activateManaAbility(s, {
          type: ActionType.ActivateManaAbility,
          playerId: 'p1',
          sourceId: jl.newObjectId,
          abilityId: jlAb.id,
          chosenManaType: ManaType.Colorless,
        }).errors[0]?.code,
      ).toBe(EngineErrorCode.InvalidAction);

      s = activateManaAbility(s, {
        type: ActionType.ActivateManaAbility,
        playerId: 'p1',
        sourceId: jl.newObjectId,
        abilityId: jlAb.id,
        chosenManaType: ManaType.Red,
      }).nextState;
      expect(s.players['p1']!.restrictedMana?.length).toBe(3);

      const cmdId = s.command[0]!;
      const legal = getLegalActions(s, 'p1');
      expect(legal.some((l) => l.action.type === ActionType.CastSpell && l.action.objectId === cre.newObjectId)).toBe(false);
      expect(legal.some((l) => l.action.type === ActionType.CastSpell && l.action.objectId === cmdId)).toBe(true);
    }

    // 4. Jegantha: {W}{U}{B}{R}{G} CAN pay exact colored pips ({W}{U}{B}{R}{G}), CANNOT pay generic {1}!
    {
      let s = baseState;
      const jeg = moveObjectToZone(s, findObj(s, 'Jegantha, the Wellspring'), Zone.Battlefield);
      s = {
        ...jeg.nextState,
        objects: {
          ...jeg.nextState.objects,
          [jeg.newObjectId]: { ...jeg.nextState.objects[jeg.newObjectId]!, summoningSick: false },
        },
      };
      const wubrg = moveObjectToZone(s, findObj(s, 'WUBRG Avatar'), Zone.Hand);
      s = wubrg.nextState;
      const sol = moveObjectToZone(s, findObj(s, 'Sol Ring'), Zone.Hand);
      s = sol.nextState;
      const jegAb = s.objects[jeg.newObjectId]!.base.abilities.find((a): a is ManaAbility => a.kind === AbilityKind.Mana)!;
      s = activateManaAbility(s, {
        type: ActionType.ActivateManaAbility,
        playerId: 'p1',
        sourceId: jeg.newObjectId,
        abilityId: jegAb.id,
      }).nextState;

      const legal = getLegalActions(s, 'p1');
      expect(legal.some((l) => l.action.type === ActionType.CastSpell && l.action.objectId === wubrg.newObjectId)).toBe(true);
      expect(legal.some((l) => l.action.type === ActionType.CastSpell && l.action.objectId === sol.newObjectId)).toBe(false);
    }

    // 5. Delighted Halfling: legendary-only colored mana casts Isamaru uncounterable (blocks counterStackItem!), rejects non-legendary
    {
      let s = baseState;
      const hf = moveObjectToZone(s, findObj(s, 'Delighted Halfling'), Zone.Battlefield);
      s = {
        ...hf.nextState,
        objects: {
          ...hf.nextState.objects,
          [hf.newObjectId]: { ...hf.nextState.objects[hf.newObjectId]!, summoningSick: false },
        },
      };
      const isa = moveObjectToZone(s, findObj(s, 'Isamaru, Hound of Konda'), Zone.Hand);
      s = isa.nextState;
      const nonLeg = moveObjectToZone(s, findObj(s, 'Matter Reshaper'), Zone.Hand);
      s = nonLeg.nextState;
      const hfAnyAb = s.objects[hf.newObjectId]!.base.abilities.find(
        (a): a is ManaAbility => a.kind === AbilityKind.Mana && Boolean(a.canProduceAnyColor),
      )!;
      s = activateManaAbility(s, {
        type: ActionType.ActivateManaAbility,
        playerId: 'p1',
        sourceId: hf.newObjectId,
        abilityId: hfAnyAb.id,
        chosenManaType: ManaType.White,
      }).nextState;

      const legal = getLegalActions(s, 'p1');
      expect(legal.some((l) => l.action.type === ActionType.CastSpell && l.action.objectId === nonLeg.newObjectId)).toBe(false);
      expect(legal.some((l) => l.action.type === ActionType.CastSpell && l.action.objectId === isa.newObjectId)).toBe(true);

      const castIsa = dispatchAction(s, {
        type: ActionType.CastSpell,
        playerId: 'p1',
        objectId: isa.newObjectId,
        fromZone: Zone.Hand,
      });
      expect(castIsa.errors).toEqual([]);
      expect(castIsa.nextState.stack[0]?.cantBeCountered).toBe(true);
      const afterCounter = counterStackItem(castIsa.nextState, castIsa.nextState.stack[0]!.id);
      expect(afterCounter.nextState.stack.length).toBe(1); // Cannot be countered!
    }

    // 6. Auditor catches dropped mana spending restriction
    {
      const ledger = createAuditLedger();
      ledger.recordEvents(baseState, [
        {
          id: 'evt_dropped_restriction',
          type: EventType.ManaAdded,
          playerId: 'p1',
          sourceId: 'fake_ps',
          timestamp: baseState.globalTimestamp + 1,
          turnNumber: baseState.turnNumber,
          step: baseState.step,
          details: {
            mana: { C: 1 },
            sourceName: 'Powerstone',
            oracleText: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.",
            abilityText: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.",
          },
        },
      ]);
      const report = auditWithRulesOracle(ledger, 502);
      expect(
        report.violations.some((v) => v.cardNameOrRule.includes('Dropped Mana Spending Restriction')),
      ).toBe(true);
    }
  });
});
