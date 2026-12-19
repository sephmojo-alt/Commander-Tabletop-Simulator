import { describe, expect, it } from 'vitest';
import { getLegalActions } from '../../src/engine/legalActions';
import { createRngState } from '../../src/engine/rng';
import { createInitialGameState } from '../../src/engine/state';
import { advanceStep } from '../../src/engine/turn';
import {
  AbilityKind,
  ActionType,
  CardType,
  Color,
  CostComponentKind,
  ManaType,
  Supertype,
  type CardCharacteristics,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { createHeuristicBot, createRandomFuzzBot } from './botPolicies';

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
        id: 'tap_g',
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

function makeMain1State() {
  const deck = (pid: string): PlayerDeckInput => ({
    playerId: pid,
    name: pid,
    commanders: [],
    library: Array.from({ length: 12 }, (_, i) => ({ cardDefId: `f_${i}`, base: makeForest() })),
  });
  let { state } = createInitialGameState([deck('p1'), deck('p2')], 101);
  state = advanceStep(state).nextState;
  state = advanceStep(state).nextState;
  state = advanceStep(state).nextState;
  return state;
}

describe('P5-01: Headless Bot Policies', () => {
  it('always returns an action strictly contained in getLegalActions (or null if none)', () => {
    const state = makeMain1State();
    const legal = getLegalActions(state, 'p1').map((l) => l.action);

    const fuzz = createRandomFuzzBot();
    const heur = createHeuristicBot();

    const r1 = fuzz.chooseAction(state, 'p1', createRngState(5));
    const r2 = heur.chooseAction(state, 'p1', createRngState(5));

    expect(legal).toContainEqual(r1.action);
    expect(legal).toContainEqual(r2.action);

    // Non-priority player gets null
    expect(fuzz.chooseAction(state, 'p2', createRngState(5)).action).toBeNull();
    expect(heur.chooseAction(state, 'p2', createRngState(5)).action).toBeNull();
  });

  it('is strictly deterministic for identical (GameState, RngState)', () => {
    const state = makeMain1State();
    const fuzz = createRandomFuzzBot();
    const a = fuzz.chooseAction(state, 'p1', createRngState(999));
    const b = fuzz.chooseAction(state, 'p1', createRngState(999));
    expect(a).toEqual(b);
  });

  it('HeuristicBot prioritizes PlayLand over PassPriority in Main 1', () => {
    const state = makeMain1State();
    const heur = createHeuristicBot();
    const choice = heur.chooseAction(state, 'p1', createRngState(1));
    expect(choice.action?.type).toBe(ActionType.PlayLand);
  });
});
