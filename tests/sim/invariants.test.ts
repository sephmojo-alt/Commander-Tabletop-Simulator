import { describe, expect, it } from 'vitest';
import { createInitialGameState } from '../../src/engine/state';
import { advanceStep } from '../../src/engine/turn';
import {
  CardType,
  Color,
  EventType,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type GameEvent,
  type GameState,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';
import {
  assertAllInvariants,
  assertNoInfiniteLoop,
  assertNoMissedTriggers,
  assertNoNaNValues,
  assertSbaQuiescence,
  assertZoneUniqueness,
} from './invariants';

function makeBear(toughness = 2): CardCharacteristics {
  return {
    name: 'Bear',
    manaCost: null,
    manaValue: 2,
    colors: [Color.Green],
    colorIdentity: [Color.Green],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Bear'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: 2,
    toughness,
    loyalty: null,
    defense: null,
  };
}

function makeDeck(pid: string, toughness = 2): PlayerDeckInput {
  return {
    playerId: pid,
    name: pid,
    commanders: [],
    library: Array.from({ length: 10 }, (_, i) => ({
      cardDefId: `bear_${i}`,
      base: makeBear(toughness),
    })),
  };
}

describe('P5-02: Simulation Invariants & Watchdogs', () => {
  it('passes all invariants on a clean initial game state', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 200);
    const up = advanceStep(state).nextState;
    const violations = assertAllInvariants(up, [], {
      stepActionCount: 1,
      repeatedStateHashes: {},
    });
    expect(violations).toEqual([]);
  });

  it('detects ZONE_UNIQUENESS when an ObjectId appears in two zones', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 201);
    const dupId = state.players['p1']!.hand[0]!;
    const broken: GameState = { ...state, battlefield: [dupId] };
    const v = assertZoneUniqueness(broken);
    expect(v.some((item) => item.code === 'ZONE_UNIQUENESS')).toBe(true);
  });

  it('detects SBA_UNRESOLVED when a 0-toughness creature sits on battlefield while player holds priority', () => {
    const { state } = createInitialGameState([makeDeck('p1', 0), makeDeck('p2', 2)], 202);
    const up = advanceStep(state).nextState;
    const onBf = moveObjectToZone(up, up.players['p1']!.hand[0]!, Zone.Battlefield, {
      controllerId: 'p1',
    }).nextState;
    const v = assertSbaQuiescence(onBf);
    expect(v.some((item) => item.code === 'SBA_UNRESOLVED')).toBe(true);
  });

  it('detects NAN_VALUE for NaN life or negative mana pool', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 203);
    const broken: GameState = {
      ...state,
      players: {
        ...state.players,
        p1: {
          ...state.players['p1']!,
          life: Number.NaN,
          manaPool: { ...state.players['p1']!.manaPool, G: -1 },
        },
      },
    };
    const v = assertNoNaNValues(broken);
    expect(v.filter((item) => item.code === 'NAN_VALUE')).toHaveLength(2);
  });

  it('detects INFINITE_LOOP and MISSED_TRIGGER violations', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 204);
    const loopV = assertNoInfiniteLoop(state, {
      stepActionCount: 999,
      repeatedStateHashes: { abc: 10 },
      maxRepeatedStates: 5,
      maxStepActions: 500,
    });
    expect(loopV.filter((i) => i.code === 'INFINITE_LOOP')).toHaveLength(2);

    const missedEvt: GameEvent = {
      id: 'evt_missed',
      type: EventType.MissedTrigger,
      timestamp: 5,
      turnNumber: 1,
      step: TurnStep.Upkeep,
    };
    const trigV = assertNoMissedTriggers([missedEvt]);
    expect(trigV).toHaveLength(1);
    expect(trigV[0]?.code).toBe('MISSED_TRIGGER');
  });
});
