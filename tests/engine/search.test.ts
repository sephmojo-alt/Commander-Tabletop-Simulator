import { describe, expect, it } from 'vitest';
import {
  executeSearch,
  getMatchingLibraryCards,
  matchesObjectFilter,
  resolveScryOrSurveil,
} from '../../src/engine/search';
import { createInitialGameState } from '../../src/engine/state';
import {
  ActionType,
  CardType,
  Color,
  EngineErrorCode,
  EventType,
  PendingChoiceKind,
  Supertype,
  Zone,
  type CardCharacteristics,
  type GameState,
  type PlayerDeckInput,
} from '../../src/engine/types';

function makeBasicForest(): CardCharacteristics {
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
    abilities: [],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function makeBear(): CardCharacteristics {
  return {
    name: 'Grizzly Bears',
    manaCost: { generic: 1, W: 0, U: 0, B: 0, R: 0, G: 1, C: 0, xCount: 0 },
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
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

function makeMixedDeck(playerId: string): PlayerDeckInput {
  return {
    playerId,
    name: `Player ${playerId}`,
    commanders: [],
    library: [
      ...Array.from({ length: 10 }, (_, i) => ({ cardDefId: `forest_${i}`, base: makeBasicForest() })),
      ...Array.from({ length: 10 }, (_, i) => ({ cardDefId: `bear_${i}`, base: makeBear() })),
    ],
  };
}

describe('P1-05: Library Search (EXECUTE_SEARCH), Scry & Surveil', () => {
  it('searches for a basic land, reveals it, moves it to destination, and emits SHUFFLED', () => {
    const { state } = createInitialGameState([makeMixedDeck('p1'), makeMixedDeck('p2')], 20);
    const basicLandFilter = { supertypes: [Supertype.Basic], cardTypes: [CardType.Land] };
    const matches = getMatchingLibraryCards(state, 'p1', basicLandFilter);
    expect(matches.length).toBeGreaterThan(0);

    const searchState: GameState = {
      ...state,
      pendingChoice: {
        id: 'chc_1',
        kind: PendingChoiceKind.SearchLibrary,
        playerId: 'p1',
        targetLibraryOwnerId: 'p1',
        filter: basicLandFilter,
        maxSelect: 1,
        destination: Zone.Battlefield,
        tapped: true,
        revealIfFiltered: true,
      },
    };

    const targetId = matches[0]!;
    const res = executeSearch(searchState, {
      type: ActionType.ExecuteSearch,
      playerId: 'p1',
      selectedObjectIds: [targetId],
    });

    expect(res.errors).toHaveLength(0);
    expect(res.nextState.pendingChoice).toBeNull();
    expect(res.nextState.battlefield).toHaveLength(1);
    const movedId = res.nextState.battlefield[0]!;
    expect(res.nextState.objects[movedId]?.tapped).toBe(true);
    expect(res.events.some((e) => e.type === EventType.CardRevealed)).toBe(true);
    expect(res.events.some((e) => e.type === EventType.Shuffled)).toBe(true);
    expect(res.events.some((e) => e.type === EventType.SearchExecuted)).toBe(true);
  });

  it('allows Fail to Find ([]) on a filtered search and still shuffles the library', () => {
    const { state } = createInitialGameState([makeMixedDeck('p1'), makeMixedDeck('p2')], 21);
    const searchState: GameState = {
      ...state,
      pendingChoice: {
        id: 'chc_2',
        kind: PendingChoiceKind.SearchLibrary,
        playerId: 'p1',
        targetLibraryOwnerId: 'p1',
        filter: { supertypes: [Supertype.Basic], cardTypes: [CardType.Land] },
        maxSelect: 1,
        destination: Zone.Hand,
        revealIfFiltered: true,
      },
    };

    const res = executeSearch(searchState, {
      type: ActionType.ExecuteSearch,
      playerId: 'p1',
      selectedObjectIds: [],
    });

    expect(res.errors).toHaveLength(0);
    expect(res.nextState.pendingChoice).toBeNull();
    expect(res.events.some((e) => e.type === EventType.Shuffled)).toBe(true);
    expect(res.events.some((e) => e.type === EventType.CardRevealed)).toBe(false);
  });

  it('rejects selecting a non-matching card without mutating state', () => {
    const { state } = createInitialGameState([makeMixedDeck('p1'), makeMixedDeck('p2')], 22);
    const creatureIds = getMatchingLibraryCards(state, 'p1', { cardTypes: [CardType.Creature] });
    expect(creatureIds.length).toBeGreaterThan(0);

    const searchState: GameState = {
      ...state,
      pendingChoice: {
        id: 'chc_3',
        kind: PendingChoiceKind.SearchLibrary,
        playerId: 'p1',
        targetLibraryOwnerId: 'p1',
        filter: { supertypes: [Supertype.Basic], cardTypes: [CardType.Land] },
        maxSelect: 1,
        destination: Zone.Hand,
        revealIfFiltered: true,
      },
    };

    const res = executeSearch(searchState, {
      type: ActionType.ExecuteSearch,
      playerId: 'p1',
      selectedObjectIds: [creatureIds[0]!],
    });

    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]?.code).toBe(EngineErrorCode.InvalidAction);
    expect(res.nextState).toBe(searchState);
    expect(matchesObjectFilter(state, state.objects[creatureIds[0]!]!, { minPower: 2, maxPower: 2 })).toBe(true);
  });

  it('resolves Scry (bottom of library) and Surveil (graveyard) cleanly', () => {
    const { state } = createInitialGameState([makeMixedDeck('p1'), makeMixedDeck('p2')], 23);
    const top2 = state.players['p1']!.library.slice(0, 2);

    const scryState: GameState = {
      ...state,
      pendingChoice: {
        id: 'chc_scry',
        kind: PendingChoiceKind.ScryOrSurveil,
        playerId: 'p1',
        mode: 'SCRY',
        objectIds: top2,
      },
    };

    const scryRes = resolveScryOrSurveil(scryState, {
      type: ActionType.ResolveScryOrSurveil,
      playerId: 'p1',
      keepOnTopIds: [top2[1]!],
      moveAwayIds: [top2[0]!],
    });
    expect(scryRes.errors).toHaveLength(0);
    const libAfterScry = scryRes.nextState.players['p1']!.library;
    expect(libAfterScry[0]).toBe(top2[1]);
    expect(libAfterScry[libAfterScry.length - 1]).toBe(top2[0]);

    const nextTop2 = libAfterScry.slice(0, 2);
    const surveilState: GameState = {
      ...scryRes.nextState,
      pendingChoice: {
        id: 'chc_surveil',
        kind: PendingChoiceKind.ScryOrSurveil,
        playerId: 'p1',
        mode: 'SURVEIL',
        objectIds: nextTop2,
      },
    };

    const surveilRes = resolveScryOrSurveil(surveilState, {
      type: ActionType.ResolveScryOrSurveil,
      playerId: 'p1',
      keepOnTopIds: [nextTop2[0]!],
      moveAwayIds: [nextTop2[1]!],
    });
    expect(surveilRes.errors).toHaveLength(0);
    expect(surveilRes.nextState.players['p1']!.library[0]).toBe(nextTop2[0]);
    expect(surveilRes.nextState.players['p1']!.graveyard).toHaveLength(1);
  });
});
