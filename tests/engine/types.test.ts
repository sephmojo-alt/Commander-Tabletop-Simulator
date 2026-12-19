import { describe, expect, it } from 'vitest';
import {
  ActionType,
  Color,
  EventType,
  Layer,
  ManaType,
  SbaType,
  TurnPhase,
  TurnStep,
  Zone,
  type GameState,
} from '../../src/engine/types';

const getStringEnumValues = (enumObj: Record<string, string>): string[] =>
  Object.values(enumObj);

describe('P1-01: Rules Engine Types & Enum Verification', () => {
  const requiredEnums: ReadonlyArray<readonly [string, Record<string, string>]> = [
    ['Zone', Zone],
    ['TurnPhase', TurnPhase],
    ['TurnStep', TurnStep],
    ['Layer', Layer],
    ['SbaType', SbaType],
    ['ActionType', ActionType],
    ['EventType', EventType],
    ['Color', Color],
    ['ManaType', ManaType],
  ];

  it.each(requiredEnums)('%s enum is non-empty and JSON-roundtrips cleanly', (_name, enumObj) => {
    const values = getStringEnumValues(enumObj);
    expect(values.length).toBeGreaterThan(0);

    const roundtripped: unknown = JSON.parse(JSON.stringify(values));
    expect(roundtripped).toEqual(values);
  });

  it('defines all 13 MTG turn steps and 11 continuous effect layers/sublayers', () => {
    expect(getStringEnumValues(TurnStep)).toHaveLength(13);
    expect(getStringEnumValues(Layer)).toEqual([
      '1a',
      '1b',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7a',
      '7b',
      '7c',
      '7d',
    ]);
  });

  it('roundtrips a strict GameState snapshot via JSON without loss', () => {
    const sampleState: GameState = {
      config: {
        format: 'COMMANDER_4P',
        startingLife: 40,
        startingHandSize: 7,
        defaultMaxHandSize: 7,
        commanderDamageThreshold: 21,
        poisonLossThreshold: 10,
        skipFirstTurnDrawForStartingPlayer: false,
        sandboxModeEnabled: false,
        maxSbaIterations: 100,
        maxActionsPerStep: 500,
      },
      rng: { seed: 42, state: 42, calls: 0 },
      globalTimestamp: 1,
      turnNumber: 1,
      turnOrder: ['p1', 'p2', 'p3', 'p4'],
      activePlayerIndex: 0,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      passedPriorityPlayerIds: [],
      phase: TurnPhase.Beginning,
      step: TurnStep.Upkeep,
      cleanupRetryNeeded: false,
      actionsTakenThisStep: 0,
      players: {
        p1: {
          id: 'p1',
          name: 'Player 1',
          life: 40,
          poisonCounters: 0,
          energyCounters: 0,
          commanderDamageReceived: {},
          commanderCastsFromCommandZone: {},
          commanderKeys: [],
          manaPool: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 },
          landsPlayedThisTurn: 0,
          maxLandsPerTurn: 1,
          maxHandSize: 7,
          hasDrawnFromEmptyLibrary: false,
          hasLost: false,
          autoPassPriority: false,
          library: [],
          hand: [],
          graveyard: [],
        },
      },
      objects: {},
      battlefield: [],
      exile: [],
      command: [],
      stack: [],
      pendingTriggers: [],
      continuousEffects: [],
      replacementEffects: [],
      combat: null,
      pendingChoice: null,
      pendingCast: null,
      nextObjectSeq: 1,
      nextEventSeq: 1,
      nextEffectSeq: 1,
      nextStackSeq: 1,
      nextTriggerSeq: 1,
      nextChoiceSeq: 1,
      eventLog: [],
      winnerId: null,
      isDraw: false,
      gameOver: false,
    };

    const roundtripped = JSON.parse(JSON.stringify(sampleState)) as GameState;
    expect(roundtripped).toEqual(sampleState);
  });
});
