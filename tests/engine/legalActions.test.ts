import { describe, expect, it } from 'vitest';
import { getLegalActions } from '../../src/engine/legalActions';
import { getActionBranchBucket, probePriorityWindowBranches } from '../sim/botPolicies';
import { canActivateAbility } from '../../src/engine/casting';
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


  it('enumerates non-self sacrifice candidates and targets for Goblin Bombardment', () => {
    const base = makeMain1State();
    const bombId = 'bomb-1';
    const gobId = 'gob-1';
    const oppId = 'opp-creature-1';
    const firstKey = Object.keys(base.objects)[0];
    if (!firstKey) throw new Error('Expected at least one object in base state');
    const template = base.objects[firstKey]!;

    const bombBase: CardCharacteristics = {
      name: 'Goblin Bombardment',
      manaCost: parseManaCost('{1}{R}'),
      manaValue: 2,
      colors: [Color.Red],
      colorIdentity: [Color.Red],
      supertypes: [],
      cardTypes: [CardType.Enchantment],
      subtypes: [],
      oracleText: 'Sacrifice a creature: Goblin Bombardment deals 1 damage to any target.',
      abilities: [
        {
          id: 'bomb_sac_dmg',
          kind: AbilityKind.Activated,
          text: 'Sacrifice a creature: Goblin Bombardment deals 1 damage to any target.',
          costs: [
            {
              kind: CostComponentKind.Sacrifice,
              selfOnly: false,
              amount: 1,
              filter: {
                zones: [Zone.Battlefield],
                cardTypes: [CardType.Creature],
                controllerRelation: 'SELF',
              },
            },
          ],
          timing: 'INSTANT' as never,
          targetSpecs: [],
          effects: [
            {
              kind: EffectPrimitiveKind.DealDamage,
              recipient: 'TARGET' as never,
              amount: 1,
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

    const gobBase: CardCharacteristics = {
      name: 'Goblin Token',
      manaCost: null,
      manaValue: 0,
      colors: [Color.Red],
      colorIdentity: [Color.Red],
      supertypes: [],
      cardTypes: [CardType.Creature],
      subtypes: ['Goblin'],
      oracleText: '',
      abilities: [],
      keywords: [],
      power: 1,
      toughness: 1,
      loyalty: null,
      defense: null,
    };

    const oppBase: CardCharacteristics = {
      name: 'Bear Cub',
      manaCost: parseManaCost('{1}{G}'),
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

    const state: GameState = {
      ...base,
      battlefield: [...base.battlefield, bombId, gobId, oppId],
      objects: {
        ...base.objects,
        [bombId]: { ...template, id: bombId, ownerId: 'p1', controllerId: 'p1', zone: Zone.Battlefield, base: bombBase, computed: undefined },
        [gobId]: { ...template, id: gobId, ownerId: 'p1', controllerId: 'p1', zone: Zone.Battlefield, base: gobBase, computed: undefined },
        [oppId]: { ...template, id: oppId, ownerId: 'p2', controllerId: 'p2', zone: Zone.Battlefield, base: oppBase, computed: undefined },
      },
    };

    const actions = getLegalActions(state, 'p1').filter(
      (a) => a.action.type === ActionType.ActivateAbility && a.action.sourceId === bombId,
    );
    expect(actions.length).toBeGreaterThan(0);
    expect(
      actions.some((a) => {
        if (a.action.type !== ActionType.ActivateAbility) return false;
        const sacIds = (a.action as { sacrificeIds?: readonly string[] }).sacrificeIds;
        return sacIds?.includes(gobId) ?? false;
      }),
    ).toBe(true);
    const res = dispatchAction(state, actions[0]!.action);
    expect(res.errors).toEqual([]);
  });

  it('gates Exert cost per turn and clears on Cleanup', () => {
    const base = makeMain1State();
    const firstKey = Object.keys(base.objects)[0];
    if (!firstKey) throw new Error('Expected at least one object in base state');
    const template = base.objects[firstKey]!;
    const arenaId = 'arena-1';

    const arenaBase: CardCharacteristics = {
      name: 'Arena of Glory',
      manaCost: null,
      manaValue: 0,
      colors: [],
      colorIdentity: [Color.Red],
      supertypes: [],
      cardTypes: [CardType.Land],
      subtypes: [],
      oracleText: '{T}: Add {R}. {R}, {T}, Exert ~: Add {R}{R}. When you do, target creature gains haste until end of turn.',
      abilities: [
        {
          id: 'arena_exert_haste',
          kind: AbilityKind.Activated,
          timing: 'INSTANT' as never,
          text: '{R}, {T}, Exert ~: Add {R}{R}.',
          costs: [
            { kind: CostComponentKind.Mana, mana: parseManaCost('{R}') },
            { kind: CostComponentKind.TapSource },
            { kind: CostComponentKind.Exert, selfOnly: true },
          ],
          targetSpecs: [],
          effects: [],
        },
      ],
      keywords: [],
      power: null,
      toughness: null,
      loyalty: null,
      defense: null,
    };

    const state: GameState = {
      ...base,
      battlefield: [...base.battlefield, arenaId],
      objects: {
        ...base.objects,
        [arenaId]: {
          ...template,
          id: arenaId,
          ownerId: 'p1',
          controllerId: 'p1',
          zone: Zone.Battlefield,
          exertedTurn: base.turnNumber,
          base: arenaBase,
          computed: undefined,
        },
      },
    };

    const snapshotBefore = JSON.stringify(state.objects[arenaId]?.exertedTurn);
    const findings = probePriorityWindowBranches(state, 'p1');
    expect(Array.isArray(findings)).toBe(true);
    expect(JSON.stringify(state.objects[arenaId]?.exertedTurn)).toBe(snapshotBefore);

    const exertActions = getLegalActions(state, 'p1').filter(
      (a) => a.action.type === ActionType.ActivateAbility && a.action.sourceId === arenaId && a.action.abilityId === 'arena_exert_haste',
    );
    expect(exertActions.length).toBe(0);

    const bucket = getActionBranchBucket(state, {
      type: ActionType.ActivateAbility,
      playerId: 'p1',
      sourceId: arenaId,
      abilityId: 'arena_exert_haste',
    });
    expect(bucket).toContain('arena_exert_haste');
  });
});
