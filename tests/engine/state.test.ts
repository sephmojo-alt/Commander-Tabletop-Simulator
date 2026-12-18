import { describe, expect, it } from 'vitest';
import {
  createCardObject,
  createDefaultConfig,
  createEmptyManaPool,
  createInitialGameState,
  getActivePlayer,
  getAPNAPOrder,
  getNextLivingPlayerId,
} from '../../src/engine/state';
import {
  CardType,
  Color,
  EventType,
  Supertype,
  TurnPhase,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type PlayerDeckInput,
} from '../../src/engine/types';

function makeBasicLand(name: string): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [Color.Green],
    supertypes: [Supertype.Basic],
    cardTypes: [CardType.Land],
    subtypes: ['Forest'],
    oracleText: '{T}: Add {G}.',
    abilities: [],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function makeCommander(name: string): CardCharacteristics {
  return {
    name,
    manaCost: { generic: 2, W: 0, U: 0, B: 0, R: 0, G: 2, C: 0, xCount: 0 },
    manaValue: 4,
    colors: [Color.Green],
    colorIdentity: [Color.Green],
    supertypes: [Supertype.Legendary],
    cardTypes: [CardType.Creature],
    subtypes: ['Elf', 'Warrior'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: 4,
    toughness: 4,
    loyalty: null,
    defense: null,
  };
}

function makeDeck(playerId: string, withCommander: boolean, librarySize = 20): PlayerDeckInput {
  return {
    playerId,
    name: `Player ${playerId}`,
    commanders: withCommander
      ? [{ cardDefId: `cmd_def_${playerId}`, base: makeCommander(`Commander ${playerId}`) }]
      : [],
    library: Array.from({ length: librarySize }, (_, i) => ({
      cardDefId: `land_${playerId}_${i}`,
      base: makeBasicLand(`Forest ${i}`),
    })),
  };
}

describe('P1-03: Initial GameState Factory & APNAP Helpers', () => {
  it('initializes 4-player Commander with 40 life, commanders in Command Zone, 7-card hands, and Turn 1 draw enabled', () => {
    const decks = [
      makeDeck('p1', true, 20),
      makeDeck('p2', true, 20),
      makeDeck('p3', true, 20),
      makeDeck('p4', true, 20),
    ];

    const { state, events } = createInitialGameState(decks, 42);

    expect(state.config.format).toBe('COMMANDER_4P');
    expect(state.config.startingLife).toBe(40);
    expect(state.config.skipFirstTurnDrawForStartingPlayer).toBe(false);
    expect(state.turnNumber).toBe(1);
    expect(state.phase).toBe(TurnPhase.Beginning);
    expect(state.step).toBe(TurnStep.Untap);
    expect(state.command).toHaveLength(4);
    expect(events.map((e) => e.type)).toEqual([EventType.GameStarted, EventType.TurnStarted]);

    for (const pid of ['p1', 'p2', 'p3', 'p4']) {
      const p = state.players[pid];
      expect(p).toBeDefined();
      expect(p?.life).toBe(40);
      expect(p?.hand).toHaveLength(7);
      expect(p?.library).toHaveLength(13);
      expect(p?.commanderKeys).toHaveLength(1);
      expect(p?.manaPool).toEqual(createEmptyManaPool());
    }

    for (const cmdId of state.command) {
      expect(state.objects[cmdId]?.zone).toBe(Zone.Command);
      expect(state.objects[cmdId]?.isCommander).toBe(true);
    }
  });

  it('sets skipFirstTurnDrawForStartingPlayer = true for 2-player formats', () => {
    const cmd2p = createInitialGameState([makeDeck('p1', true), makeDeck('p2', true)], 7);
    expect(cmd2p.state.config.format).toBe('COMMANDER_2P');
    expect(cmd2p.state.config.startingLife).toBe(40);
    expect(cmd2p.state.config.skipFirstTurnDrawForStartingPlayer).toBe(true);

    const std2p = createInitialGameState([makeDeck('p1', false), makeDeck('p2', false)], 7);
    expect(std2p.state.config.format).toBe('STANDARD_2P');
    expect(std2p.state.config.startingLife).toBe(20);
    expect(std2p.state.config.skipFirstTurnDrawForStartingPlayer).toBe(true);
    expect(createDefaultConfig('STANDARD_2P').startingLife).toBe(20);
  });

  it('computes APNAP order clockwise from activePlayerIndex and excludes lost players', () => {
    const decks = [makeDeck('p1', true), makeDeck('p2', true), makeDeck('p3', true), makeDeck('p4', true)];
    const { state } = createInitialGameState(decks, 99);

    const midGame = {
      ...state,
      activePlayerIndex: 2,
      activePlayerId: 'p3',
      players: {
        ...state.players,
        p4: { ...state.players['p4']!, hasLost: true },
      },
    };

    expect(getActivePlayer(midGame).id).toBe('p3');
    expect(getAPNAPOrder(midGame)).toEqual(['p3', 'p1', 'p2']);
    expect(getNextLivingPlayerId(midGame, 'p3')).toBe('p1');
    expect(getNextLivingPlayerId(midGame, 'p2')).toBe('p3');
  });

  it('produces byte-identical JSON GameState for identical seeds', () => {
    const decks = [makeDeck('p1', true, 15), makeDeck('p2', true, 15)];
    const runA = createInitialGameState(decks, 1337);
    const runB = createInitialGameState(decks, 1337);

    expect(JSON.stringify(runA.state)).toBe(JSON.stringify(runB.state));
    expect(createCardObject({
      id: 'obj_test',
      cardInstanceKey: 'key_test',
      cardDefId: 'def_test',
      ownerId: 'p1',
      zone: Zone.Hand,
      base: makeBasicLand('Forest'),
      timestamp: 1,
    }).zone).toBe(Zone.Hand);
  });
});
