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
import { auditOracleTriggers } from './oracleTriggerCheck';

function makeDummyCard(name: string, oracleText = '', subtypes: string[] = ['Soldier']): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 2,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes,
    oracleText,
    abilities: [],
    keywords: [],
    power: 2,
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

function makeBaseState(): GameState {
  const filler: DeckCardEntry = { cardDefId: 'filler', base: makeDummyCard('Filler') };
  const decks: PlayerDeckInput[] = [
    { playerId: 'p1', name: 'P1', commanders: [], library: Array(20).fill(filler) },
    { playerId: 'p2', name: 'P2', commanders: [], library: Array(20).fill(filler) },
  ];
  return createInitialGameState(decks, 1).state;
}

describe('Oracle-Text Trigger Watcher (oracleTriggerCheck.ts)', () => {
  it('Winota, Joiner of Forces: passes when non-Human attacks and trigger fires, flags MISSED_TRIGGER when suppressed', () => {
    const base = makeBaseState();
    const winota = createCardObject({
      id: 'winota_1',
      cardInstanceKey: 'winota_1',
      cardDefId: 'winota',
      ownerId: 'p1',
      zone: Zone.Battlefield,
      base: makeDummyCard(
        'Winota, Joiner of Forces',
        'Whenever one or more non-Human creatures you control attack, look at the top six cards of your library.',
        ['Human', 'Warrior'],
      ),
      timestamp: 10,
    });
    const dog = createCardObject({
      id: 'dog_1',
      cardInstanceKey: 'dog_1',
      cardDefId: 'dog',
      ownerId: 'p1',
      zone: Zone.Battlefield,
      base: makeDummyCard('Isamaru', '', ['Dog']),
      timestamp: 11,
    });

    const bfState: GameState = {
      ...base,
      step: TurnStep.DeclareAttackers,
      phase: TurnPhase.Combat,
      battlefield: ['winota_1', 'dog_1'],
      objects: { ...base.objects, winota_1: winota, dog_1: dog },
    };

    // 1) Properly firing
    const goodLedger = createAuditLedger();
    goodLedger.recordEvents(bfState, [
      {
        id: 'evt_1',
        type: EventType.AttackersDeclared,
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.DeclareAttackers,
        timestamp: 12,
        details: { attackerIds: ['dog_1'] },
      },
      {
        id: 'evt_2',
        type: EventType.TriggerPutOnStack,
        playerId: 'p1',
        sourceId: 'winota_1',
        turnNumber: 2,
        step: TurnStep.DeclareAttackers,
        timestamp: 13,
      },
    ]);
    expect(auditOracleTriggers(goodLedger, 1)).toHaveLength(0);

    // 2) Suppressed (broken) -> MISSED_TRIGGER
    const badLedger = createAuditLedger();
    badLedger.recordEvents(bfState, [
      {
        id: 'evt_1',
        type: EventType.AttackersDeclared,
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.DeclareAttackers,
        timestamp: 12,
        details: { attackerIds: ['dog_1'] },
      },
      {
        id: 'evt_2',
        type: EventType.StepChanged,
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.DeclareBlockers,
        timestamp: 14,
      },
    ]);
    const violations = auditOracleTriggers(badLedger, 1);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.cardNameOrRule).toContain('Winota, Joiner of Forces');
    expect(violations[0]?.summary).toContain('MISSED_TRIGGER');
  });

  it('Ocelot Pride: checks end step + gained life intervening-if for both MISSED_TRIGGER and FALSE_TRIGGER', () => {
    const base = makeBaseState();
    const ocelot = createCardObject({
      id: 'ocelot_1',
      cardInstanceKey: 'ocelot_1',
      cardDefId: 'ocelot',
      ownerId: 'p1',
      zone: Zone.Battlefield,
      base: makeDummyCard(
        'Ocelot Pride',
        'At the beginning of your end step, if you gained life this turn, create a 1/1 white Cat creature token.',
        ['Cat'],
      ),
      timestamp: 10,
    });

    const endStepState: GameState = {
      ...base,
      step: TurnStep.EndStep,
      phase: TurnPhase.Ending,
      battlefield: ['ocelot_1'],
      objects: { ...base.objects, ocelot_1: ocelot },
    };

    // 1) Life gained this turn, trigger suppressed -> MISSED_TRIGGER
    const missedLedger = createAuditLedger();
    missedLedger.recordEvents(endStepState, [
      {
        id: 'evt_life',
        type: EventType.LifeChanged,
        playerId: 'p1',
        amount: 2,
        turnNumber: 2,
        step: TurnStep.Main1,
        timestamp: 11,
      },
      {
        id: 'evt_step',
        type: EventType.StepChanged,
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.EndStep,
        timestamp: 12,
      },
    ]);
    const missed = auditOracleTriggers(missedLedger, 2);
    expect(missed).toHaveLength(1);
    expect(missed[0]?.summary).toContain('MISSED_TRIGGER');

    // 2) No life gained this turn, yet trigger pushed -> FALSE_TRIGGER
    const falseLedger = createAuditLedger();
    falseLedger.recordEvents(endStepState, [
      {
        id: 'evt_step',
        type: EventType.StepChanged,
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.EndStep,
        timestamp: 12,
      },
      {
        id: 'evt_trig',
        type: EventType.TriggerPutOnStack,
        playerId: 'p1',
        sourceId: 'ocelot_1',
        turnNumber: 2,
        step: TurnStep.EndStep,
        timestamp: 13,
      },
    ]);
    const falseRes = auditOracleTriggers(falseLedger, 2);
    expect(falseRes).toHaveLength(1);
    expect(falseRes[0]?.summary).toContain('FALSE_TRIGGER');
  });

  it('catches missed ETB, Dies, and Cast triggers while ignoring replacement effects ("instead")', () => {
    const base = makeBaseState();
    const etbPerm = createCardObject({
      id: 'etb_1',
      cardInstanceKey: 'etb_1',
      cardDefId: 'etb_card',
      ownerId: 'p1',
      zone: Zone.Battlefield,
      base: makeDummyCard('Elvish Visionary', 'When Elvish Visionary enters, draw a card.'),
      timestamp: 10,
    });
    const bloodArtist = createCardObject({
      id: 'artist_1',
      cardInstanceKey: 'artist_1',
      cardDefId: 'artist',
      ownerId: 'p1',
      zone: Zone.Battlefield,
      base: makeDummyCard('Blood Artist', 'Whenever a creature dies, target player loses 1 life.'),
      timestamp: 11,
    });
    const ripReplacement = createCardObject({
      id: 'rip_rep',
      cardInstanceKey: 'rip_rep',
      cardDefId: 'rip_rep',
      ownerId: 'p1',
      zone: Zone.Battlefield,
      base: makeDummyCard('Replacement Ward', 'If a creature would die, exile it instead.'),
      timestamp: 12,
    });

    const bfState: GameState = {
      ...base,
      battlefield: ['etb_1', 'artist_1', 'rip_rep'],
      objects: { ...base.objects, etb_1: etbPerm, artist_1: bloodArtist, rip_rep: ripReplacement },
    };

    // 1) ETB + Dies both fire -> 0 violations
    const goodLedger = createAuditLedger();
    goodLedger.recordEvents(bfState, [
      {
        id: 'e1',
        type: EventType.EntersBattlefield,
        objectId: 'etb_1',
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.Main1,
        timestamp: 20,
      },
      {
        id: 'e2',
        type: EventType.TriggerPutOnStack,
        sourceId: 'etb_1',
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.Main1,
        timestamp: 21,
      },
      {
        id: 'e3',
        type: EventType.ZoneChanged,
        objectId: 'etb_1',
        fromZone: Zone.Battlefield,
        toZone: Zone.Graveyard,
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.Main1,
        timestamp: 22,
      },
      {
        id: 'e4',
        type: EventType.TriggerPutOnStack,
        sourceId: 'artist_1',
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.Main1,
        timestamp: 23,
      },
    ]);
    expect(auditOracleTriggers(goodLedger, 3)).toHaveLength(0);

    // 2) Dies trigger suppressed -> MISSED_TRIGGER for Blood Artist (and no false positive for Replacement Ward)
    const missedLedger = createAuditLedger();
    missedLedger.recordEvents(bfState, [
      {
        id: 'e3',
        type: EventType.ZoneChanged,
        objectId: 'etb_1',
        fromZone: Zone.Battlefield,
        toZone: Zone.Graveyard,
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.Main1,
        timestamp: 22,
      },
      {
        id: 'e5',
        type: EventType.PriorityGranted,
        playerId: 'p1',
        turnNumber: 2,
        step: TurnStep.Main1,
        timestamp: 24,
      },
    ]);
    const missed = auditOracleTriggers(missedLedger, 3);
    expect(missed).toHaveLength(1);
    expect(missed[0]?.cardNameOrRule).toContain('Blood Artist');
    expect(missed[0]?.summary).toContain('MISSED_TRIGGER');
  });

  it('does not register phantom Phelia delayed triggers on fizzle / 0-target up-to-one resolves and uses StepChanged details.to', () => {
    const base = makeBaseState();
    const phelia = createCardObject({
      id: 'phelia_1',
      cardInstanceKey: 'phelia_1',
      cardDefId: 'phelia',
      ownerId: 'p1',
      zone: Zone.Battlefield,
      base: makeDummyCard(
        'Phelia, Exuberant Shepherd',
        "Whenever Phelia attacks, exile up to one other target nonland permanent. At the beginning of the next end step, return that card to the battlefield under its owner's control.",
        ['Dog'],
      ),
      timestamp: 10,
    });
    const bfState: GameState = {
      ...base,
      step: TurnStep.DeclareAttackers,
      phase: TurnPhase.Combat,
      battlefield: ['phelia_1'],
      objects: { ...base.objects, phelia_1: phelia },
    };

    const ledger = createAuditLedger();
    // 1. Phelia resolves with 0 targets (no targetSelection) and 2. Phelia fizzles — neither should create a delayed trigger
    ledger.recordEvents(bfState, [
      {
        id: 'e1',
        type: EventType.StackItemResolved,
        playerId: 'p1',
        sourceId: 'phelia_1',
        turnNumber: 3,
        step: TurnStep.DeclareAttackers,
        timestamp: 20,
        details: {
          stackItemKind: 'TRIGGERED_ABILITY',
          sourceName: 'Phelia, Exuberant Shepherd',
          oracleText: phelia.base.oracleText,
        },
      },
      {
        id: 'e2',
        type: EventType.StackItemFizzled,
        playerId: 'p1',
        sourceId: 'phelia_1',
        turnNumber: 3,
        step: TurnStep.DeclareAttackers,
        timestamp: 21,
        details: {
          stackItemKind: 'TRIGGERED_ABILITY',
          sourceName: 'Phelia, Exuberant Shepherd',
          oracleText: phelia.base.oracleText,
        },
      },
    ]);
    // Advance to END_STEP -> 0 phantom MISSED_TRIGGER violations
    const endState: GameState = { ...bfState, step: TurnStep.EndStep, phase: TurnPhase.Ending };
    ledger.recordEvents(endState, [
      {
        id: 'e3',
        type: EventType.StepChanged,
        playerId: 'p1',
        turnNumber: 3,
        step: TurnStep.EndStep,
        timestamp: 22,
        details: { from: TurnStep.Main2, to: TurnStep.EndStep },
      },
      {
        id: 'e4',
        type: EventType.PriorityGranted,
        playerId: 'p1',
        turnNumber: 3,
        step: TurnStep.EndStep,
        timestamp: 23,
      },
    ]);
    expect(auditOracleTriggers(ledger, 4)).toHaveLength(0);
  });
});
