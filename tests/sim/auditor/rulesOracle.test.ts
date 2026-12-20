import { describe, expect, it } from 'vitest';
import { createCardObject, createInitialGameState } from '../../../src/engine/state';
import {
  CardType,
  Color,
  EventType,
  TurnPhase,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type DeckCardEntry,
  type GameState,
  type PlayerDeckInput,
} from '../../../src/engine/types';
import { createAuditLedger } from './ledger';
import { auditWithRulesOracle } from './rulesOracle';

function makeCard(name: string, opts?: Partial<CardCharacteristics>): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 2,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Soldier'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: 2,
    toughness: 2,
    loyalty: null,
    defense: null,
    ...opts,
  };
}

function makeBaseState(): GameState {
  const filler: DeckCardEntry = { cardDefId: 'filler', base: makeCard('Filler') };
  const decks: PlayerDeckInput[] = [
    { playerId: 'p1', name: 'P1', commanders: [], library: Array(20).fill(filler) },
    { playerId: 'p2', name: 'P2', commanders: [], library: Array(20).fill(filler) },
  ];
  return createInitialGameState(decks, 1).state;
}

describe('Independent Board-State Rules Oracle (rulesOracle.ts)', () => {
  it('catches skipped priority before combat when non-active player holds an Instant', () => {
    const base = makeBaseState();
    const bolt = createCardObject({
      id: 'bolt_1',
      cardInstanceKey: 'bolt_1',
      cardDefId: 'bolt',
      ownerId: 'p2',
      zone: Zone.Hand,
      base: makeCard('Lightning Bolt', { cardTypes: [CardType.Instant], power: null, toughness: null }),
      timestamp: 5,
    });
    const main1State: GameState = {
      ...base,
      activePlayerId: 'p1',
      step: TurnStep.Main1,
      phase: TurnPhase.PrecombatMain,
      objects: { ...base.objects, bolt_1: bolt },
      players: {
        ...base.players,
        p2: { ...base.players.p2!, hand: ['bolt_1'] },
      },
    };
    const combatState: GameState = {
      ...main1State,
      step: TurnStep.BeginningOfCombat,
      phase: TurnPhase.Combat,
    };

    const ledger = createAuditLedger();
    ledger.recordEvents(main1State, [
      { id: 'e1', type: EventType.PriorityPassed, playerId: 'p1', turnNumber: 1, step: TurnStep.Main1, timestamp: 10 },
    ]);
    ledger.recordEvents(combatState, [
      { id: 'e2', type: EventType.StepChanged, playerId: 'p1', turnNumber: 1, step: TurnStep.BeginningOfCombat, timestamp: 11 },
    ]);

    const res = auditWithRulesOracle(ledger, 1);
    expect(res.violations.some((v) => v.category === 'priority' && v.summary.includes('p2'))).toBe(true);
  });

  it('catches Galvanic Discharge resolving without pay-energy or damage dealt', () => {
    const base = makeBaseState();
    const ledger = createAuditLedger();
    ledger.recordEvents(base, [
      {
        id: 'e0',
        type: EventType.StackItemResolved,
        playerId: 'p1',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 9,
        details: {
          sourceName: 'Galvanic Discharge',
          oracleText: 'Choose target creature or planeswalker. You get {E}{E}{E}, then you may pay any amount of {E}. Galvanic Discharge deals that much damage to that permanent.',
        },
      },
      { id: 'e1', type: EventType.PriorityGranted, playerId: 'p1', turnNumber: 1, step: TurnStep.Main1, timestamp: 10 },
    ]);

    const res = auditWithRulesOracle(ledger, 2);
    expect(
      res.violations.some(
        (v) =>
          (v.category === 'resolution' || v.category === 'contract') &&
          v.cardNameOrRule.includes('Galvanic Discharge'),
      ),
    ).toBe(true);
  });

  it('catches bypassed replacement effect ("If a creature would die, exile it instead")', () => {
    const base = makeBaseState();
    const rip = createCardObject({
      id: 'rip_1',
      cardInstanceKey: 'rip_1',
      cardDefId: 'rip',
      ownerId: 'p1',
      zone: Zone.Battlefield,
      base: makeCard('Rest in Peace', {
        cardTypes: [CardType.Enchantment],
        oracleText: 'If a creature would die, exile it instead.',
        power: null,
        toughness: null,
      }),
      timestamp: 10,
    });
    const bear = createCardObject({
      id: 'bear_1',
      cardInstanceKey: 'bear_1',
      cardDefId: 'bear',
      ownerId: 'p2',
      zone: Zone.Graveyard,
      base: makeCard('Grizzly Bear'),
      timestamp: 11,
    });
    const state: GameState = {
      ...base,
      battlefield: ['rip_1'],
      objects: { ...base.objects, rip_1: rip, bear_1: bear },
    };

    const ledger = createAuditLedger();
    ledger.recordEvents(state, [
      {
        id: 'e1',
        type: EventType.ZoneChanged,
        objectId: 'bear_1',
        fromZone: Zone.Battlefield,
        toZone: Zone.Graveyard,
        playerId: 'p2',
        turnNumber: 2,
        step: TurnStep.Main1,
        timestamp: 12,
      },
    ]);

    const res = auditWithRulesOracle(ledger, 3);
    expect(res.violations.some((v) => v.category === 'replacement')).toBe(true);
  });

  it('catches Rule 613 Layer 4 drift when Blood Moon is active and nonbasic land lacks Mountain subtype', () => {
    const base = makeBaseState();
    const bloodMoon = createCardObject({
      id: 'bm_1',
      cardInstanceKey: 'bm_1',
      cardDefId: 'bm',
      ownerId: 'p1',
      zone: Zone.Battlefield,
      base: makeCard('Blood Moon', {
        cardTypes: [CardType.Enchantment],
        oracleText: 'Nonbasic lands are Mountains.',
        power: null,
        toughness: null,
      }),
      timestamp: 10,
    });
    const foundry = createCardObject({
      id: 'sf_1',
      cardInstanceKey: 'sf_1',
      cardDefId: 'sf',
      ownerId: 'p2',
      zone: Zone.Battlefield,
      base: makeCard('Sacred Foundry', {
        cardTypes: [CardType.Land],
        subtypes: ['Plains'], // Missing Mountain!
        power: null,
        toughness: null,
      }),
      timestamp: 11,
    });
    const state: GameState = {
      ...base,
      battlefield: ['bm_1', 'sf_1'],
      objects: { ...base.objects, bm_1: bloodMoon, sf_1: foundry },
    };

    const ledger = createAuditLedger();
    ledger.recordEvents(state, [
      { id: 'e1', type: EventType.PriorityGranted, playerId: 'p1', turnNumber: 2, step: TurnStep.Main1, timestamp: 12 },
    ]);

    const res = auditWithRulesOracle(ledger, 4);
    expect(res.violations.some((v) => v.category === 'layers' && v.summary.includes('Sacred Foundry'))).toBe(true);
  });

  it('catches any spell pushed without required target or resolving without expected draw/token effects', () => {
    const base = makeBaseState();
    const divination = createCardObject({
      id: 'div_1',
      cardInstanceKey: 'div_1',
      cardDefId: 'div',
      ownerId: 'p1',
      zone: Zone.Stack,
      base: makeCard('Divination', {
        cardTypes: [CardType.Sorcery],
        oracleText: 'Draw two cards.',
        power: null,
        toughness: null,
      }),
      timestamp: 10,
    });
    const bolt = createCardObject({
      id: 'bolt_2',
      cardInstanceKey: 'bolt_2',
      cardDefId: 'bolt',
      ownerId: 'p1',
      zone: Zone.Stack,
      base: makeCard('Lightning Bolt', {
        cardTypes: [CardType.Instant],
        oracleText: 'Lightning Bolt deals 3 damage to any target.',
        power: null,
        toughness: null,
      }),
      timestamp: 11,
    });
    const state: GameState = {
      ...base,
      objects: { ...base.objects, div_1: divination, bolt_2: bolt },
    };

    const ledger = createAuditLedger();
    ledger.recordEvents(state, [
      {
        id: 'e1',
        type: EventType.StackItemPushed,
        playerId: 'p1',
        sourceId: 'bolt_2',
        stackItemId: 'stk_1',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 12,
        details: { targetIds: [], targetKinds: [] },
      },
      {
        id: 'e2',
        type: EventType.StackItemResolved,
        playerId: 'p1',
        sourceId: 'div_1',
        stackItemId: 'stk_2',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 13,
        details: { sourceName: 'Divination' },
      },
      {
        id: 'e3',
        type: EventType.PriorityGranted,
        playerId: 'p1',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 14,
      },
    ]);

    const res = auditWithRulesOracle(ledger, 5);
    expect(res.violations.some((v) => v.cardNameOrRule.includes('Missing Cast Target'))).toBe(true);
    expect(res.violations.some((v) => v.cardNameOrRule.includes('Missing Card Draw'))).toBe(true);
  });

  it('enforces CR 117.3 / 608.1 priority pass before a targeted spell/ability resolves', () => {
    const base = makeBaseState();
    const bolt = createCardObject({
      id: 'bolt_3',
      cardInstanceKey: 'bolt_3',
      cardDefId: 'bolt',
      ownerId: 'p1',
      zone: Zone.Stack,
      base: makeCard('Lightning Bolt', {
        cardTypes: [CardType.Instant],
        oracleText: 'Lightning Bolt deals 3 damage to any target.',
        power: null,
        toughness: null,
      }),
      timestamp: 10,
    });
    const state: GameState = {
      ...base,
      objects: { ...base.objects, bolt_3: bolt },
    };

    // Case 1: Targeted spell resolves without p2 ever receiving/passing priority -> VIOLATION!
    const badLedger = createAuditLedger();
    badLedger.recordEvents(state, [
      {
        id: 'e1',
        type: EventType.StackItemPushed,
        playerId: 'p1',
        sourceId: 'bolt_3',
        stackItemId: 'stk_bad',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 11,
        details: { sourceName: 'Lightning Bolt', targetIds: ['p2'], targetKinds: ['PLAYER'] },
      },
      {
        id: 'e2',
        type: EventType.PriorityPassed,
        playerId: 'p1',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 12,
      },
      {
        id: 'e3',
        type: EventType.StackItemResolved,
        playerId: 'p1',
        sourceId: 'bolt_3',
        stackItemId: 'stk_bad',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 13,
        details: { sourceName: 'Lightning Bolt' },
      },
    ]);
    const badRes = auditWithRulesOracle(badLedger, 6);
    expect(
      badRes.violations.some(
        (v) =>
          v.category === 'priority' &&
          v.cardNameOrRule.includes('CR 117.3 / 608.1') &&
          v.summary.includes('p2'),
      ),
    ).toBe(true);

    // Case 2: Both p1 and p2 pass priority after targeted push -> ZERO CR 117.3/608.1 priority violations!
    const goodLedger = createAuditLedger();
    goodLedger.recordEvents(state, [
      {
        id: 'e1',
        type: EventType.StackItemPushed,
        playerId: 'p1',
        sourceId: 'bolt_3',
        stackItemId: 'stk_good',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 11,
        details: { sourceName: 'Lightning Bolt', targetIds: ['p2'], targetKinds: ['PLAYER'] },
      },
      {
        id: 'e2',
        type: EventType.PriorityPassed,
        playerId: 'p1',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 12,
      },
      {
        id: 'e3',
        type: EventType.PriorityPassed,
        playerId: 'p2',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 13,
      },
      {
        id: 'e4',
        type: EventType.DamageDealt,
        sourceId: 'bolt_3',
        playerId: 'p2',
        amount: 3,
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 14,
      },
      {
        id: 'e5',
        type: EventType.StackItemResolved,
        playerId: 'p1',
        sourceId: 'bolt_3',
        stackItemId: 'stk_good',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 15,
        details: { sourceName: 'Lightning Bolt' },
      },
    ]);
    const goodRes = auditWithRulesOracle(goodLedger, 7);
    expect(
      goodRes.violations.some((v) => v.cardNameOrRule.includes('CR 117.3 / 608.1')),
    ).toBe(false);
  });
});
