import { describe, expect, it } from 'vitest';
import { getLegalActions } from '../../src/engine/legalActions';
import { addManaToPool, parseManaCost } from '../../src/engine/mana';
import { dispatchAction } from '../../src/engine/priority';
import { createEmptyManaPool, createInitialGameState } from '../../src/engine/state';
import { advanceStep } from '../../src/engine/turn';
import {
  AbilityKind,
  ActionType,
  CardType,
  Color,
  CostComponentKind,
  EffectPrimitiveKind,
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

function makeBolt(): CardCharacteristics {
  return {
    name: 'Lightning Bolt',
    manaCost: parseManaCost('{R}'),
    manaValue: 1,
    colors: [Color.Red],
    colorIdentity: [Color.Red],
    supertypes: [],
    cardTypes: [CardType.Instant],
    subtypes: [],
    oracleText: 'Deal 3 damage to target player.',
    abilities: [
      {
        id: 'bolt_spell',
        kind: AbilityKind.Spell,
        text: 'Deal 3 damage.',
        targetSpecs: [{ id: 'p', allowedKinds: ['PLAYER'], minTargets: 1, maxTargets: 1 }],
        effects: [
          {
            kind: EffectPrimitiveKind.DealDamage,
            recipient: { kind: 'TARGET', targetIndex: 0 },
            amount: 3,
          },
        ],
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function makeMain1State(): GameState {
  const d1: PlayerDeckInput = {
    playerId: 'p1',
    name: 'P1',
    commanders: [],
    library: [
      { cardDefId: 'f1', base: makeForest() },
      { cardDefId: 'f2', base: makeForest() },
      { cardDefId: 'b1', base: makeBolt() },
    ],
  };
  const d2: PlayerDeckInput = {
    playerId: 'p2',
    name: 'P2',
    commanders: [],
    library: [{ cardDefId: 'f3', base: makeForest() }],
  };
  let { state } = createInitialGameState([d1, d2], 90, { startingHandSize: 3 });
  state = advanceStep(state).nextState; // Upkeep
  state = advanceStep(state).nextState; // Draw
  state = advanceStep(state).nextState; // Main1
  return {
    ...state,
    players: {
      ...state.players,
      p1: {
        ...state.players['p1']!,
        manaPool: addManaToPool(createEmptyManaPool(), { [ManaType.Red]: 2 }),
      },
    },
  };
}

describe('P2-05: Legal Action Enumerator (getLegalActions)', () => {
  it('returns [] when gameOver is true or player lacks priority and pendingChoice', () => {
    const state = makeMain1State();
    expect(getLegalActions(state, 'p2')).toEqual([]);
    expect(getLegalActions({ ...state, gameOver: true }, 'p1')).toEqual([]);
  });

  it('includes PlayLand only during active player Main phase with empty stack and land drops left', () => {
    const main1 = makeMain1State();
    const mainActions = getLegalActions(main1, 'p1');
    expect(mainActions.some((a) => a.action.type === ActionType.PlayLand)).toBe(true);
    expect(mainActions.some((a) => a.action.type === ActionType.PassPriority)).toBe(true);

    const playedLand = dispatchAction(
      main1,
      mainActions.find((a) => a.action.type === ActionType.PlayLand)!.action,
    );
    expect(playedLand.errors).toHaveLength(0);
    const afterLandActions = getLegalActions(playedLand.nextState, 'p1');
    expect(afterLandActions.some((a) => a.action.type === ActionType.PlayLand)).toBe(false);
    expect(afterLandActions.some((a) => a.action.type === ActionType.ActivateManaAbility)).toBe(true);
  });

  it('guarantees EVERY returned LegalAction dispatches with zero errors', () => {
    const main1 = makeMain1State();
    // Put a forest on battlefield too so MANA, LAND, SPELL, and PRIORITY actions are all present
    const forestId = main1.players['p1']!.hand.find((id) => main1.objects[id]?.base.name === 'Forest')!;
    const s = moveObjectToZone(main1, forestId, Zone.Battlefield, { controllerId: 'p1' }).nextState;

    const legal = getLegalActions(s, 'p1');
    expect(legal.length).toBeGreaterThanOrEqual(4);

    for (const item of legal) {
      const res = dispatchAction(s, item.action);
      expect(res.errors, `Action failed: ${item.label}`).toEqual([]);
    }
  });
});
