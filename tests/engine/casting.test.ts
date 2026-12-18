import { describe, expect, it } from 'vitest';
import {
  activateAbility,
  canActivateAbility,
  canCastSpell,
  castSpell,
} from '../../src/engine/casting';
import { addManaToPool, parseManaCost } from '../../src/engine/mana';
import { createEmptyManaPool, createInitialGameState } from '../../src/engine/state';
import { advanceStep } from '../../src/engine/turn';
import {
  AbilityKind,
  ActionType,
  ActivationTiming,
  CardType,
  Color,
  CostComponentKind,
  EffectPrimitiveKind,
  EngineErrorCode,
  EventType,
  Keyword,
  ManaType,
  Supertype,
  Zone,
  type CardCharacteristics,
  type GameState,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';

function makeSorcery(): CardCharacteristics {
  return {
    name: 'Divination',
    manaCost: parseManaCost('{2}{U}'),
    manaValue: 3,
    colors: [Color.Blue],
    colorIdentity: [Color.Blue],
    supertypes: [],
    cardTypes: [CardType.Sorcery],
    subtypes: [],
    oracleText: 'Draw two cards.',
    abilities: [
      {
        id: 'div_spell',
        kind: AbilityKind.Spell,
        text: 'Draw two cards.',
        targetSpecs: [],
        effects: [{ kind: EffectPrimitiveKind.Draw, recipient: { kind: 'CONTROLLER' }, count: 2 }],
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
    oracleText: 'Deal 3 damage to any target.',
    abilities: [
      {
        id: 'bolt_spell',
        kind: AbilityKind.Spell,
        text: 'Deal 3 damage to any target.',
        targetSpecs: [
          {
            id: 'any_target',
            allowedKinds: ['PLAYER', 'OBJECT'],
            objectFilter: { zones: [Zone.Battlefield], cardTypes: [CardType.Creature] },
            minTargets: 1,
            maxTargets: 1,
          },
        ],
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

function makeFlashCreature(): CardCharacteristics {
  return {
    name: 'Ambush Viper',
    manaCost: parseManaCost('{1}{G}'),
    manaValue: 2,
    colors: [Color.Green],
    colorIdentity: [Color.Green],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Snake'],
    oracleText: 'Flash',
    abilities: [],
    keywords: [Keyword.Flash],
    power: 2,
    toughness: 1,
    loyalty: null,
    defense: null,
  };
}

function makeCommander(): CardCharacteristics {
  return {
    name: 'Commander Bear',
    manaCost: parseManaCost('{1}{G}'),
    manaValue: 2,
    colors: [Color.Green],
    colorIdentity: [Color.Green],
    supertypes: [Supertype.Legendary],
    cardTypes: [CardType.Creature],
    subtypes: ['Bear'],
    oracleText: '',
    abilities: [
      {
        id: 'ping_ab',
        kind: AbilityKind.Activated,
        text: '{1}: Gain 1 life.',
        costs: [{ kind: CostComponentKind.Mana, mana: parseManaCost('{1}') }],
        timing: ActivationTiming.Anytime,
        targetSpecs: [],
        effects: [{ kind: EffectPrimitiveKind.GainLife, recipient: { kind: 'CONTROLLER' }, amount: 1 }],
      },
    ],
    keywords: [],
    power: 2,
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

function makeMain1State(): GameState {
  const deck1: PlayerDeckInput = {
    playerId: 'p1',
    name: 'P1',
    commanders: [{ cardDefId: 'cmd_1', base: makeCommander() }],
    library: [
      { cardDefId: 'div', base: makeSorcery() },
      { cardDefId: 'bolt', base: makeBolt() },
      { cardDefId: 'viper', base: makeFlashCreature() },
    ],
  };
  const deck2: PlayerDeckInput = {
    playerId: 'p2',
    name: 'P2',
    commanders: [],
    library: [{ cardDefId: 'bolt2', base: makeBolt() }],
  };

  let { state } = createInitialGameState([deck1, deck2], 60, { startingHandSize: 3 });
  state = advanceStep(state).nextState; // Upkeep
  state = advanceStep(state).nextState; // Draw
  state = advanceStep(state).nextState; // Main1
  return {
    ...state,
    players: {
      ...state.players,
      p1: {
        ...state.players['p1']!,
        manaPool: addManaToPool(createEmptyManaPool(), {
          [ManaType.Blue]: 2,
          [ManaType.Red]: 2,
          [ManaType.Green]: 4,
          [ManaType.Colorless]: 4,
        }),
      },
    },
  };
}

describe('P2-02: Casting Spells & Activating Abilities (Rule 601 & 602)', () => {
  it('enforces sorcery vs instant/flash timing and retains priority for caster', () => {
    const state = makeMain1State();
    const sorcId = state.players['p1']!.hand.find((id) => state.objects[id]?.base.name === 'Divination')!;
    const boltId = state.players['p1']!.hand.find((id) => state.objects[id]?.base.name === 'Lightning Bolt')!;
    const viperId = state.players['p1']!.hand.find((id) => state.objects[id]?.base.name === 'Ambush Viper')!;

    // Cast sorcery in Main 1 with empty stack
    const res1 = castSpell(state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: sorcId,
      fromZone: Zone.Hand,
    });
    expect(res1.errors).toHaveLength(0);
    expect(res1.nextState.stack).toHaveLength(1);
    expect(res1.nextState.priorityPlayerId).toBe('p1');
    expect(res1.events.some((e) => e.type === EventType.SpellCast)).toBe(true);

    // While stack is non-empty, Instant and Flash creature are legal
    expect(canCastSpell(res1.nextState, 'p1', boltId, Zone.Hand)).toBeNull();
    expect(canCastSpell(res1.nextState, 'p1', viperId, Zone.Hand)).toBeNull();

    // During opponent's turn, sorcery is illegal
    const oppTurnState: GameState = { ...state, activePlayerId: 'p2', priorityPlayerId: 'p1' };
    expect(canCastSpell(oppTurnState, 'p1', sorcId, Zone.Hand)?.code).toBe(
      EngineErrorCode.IllegalTiming,
    );
  });

  it('tracks Commander casts from Command Zone and applies +2 Commander Tax on recast', () => {
    const state = makeMain1State();
    const cmdId = state.command[0]!;
    const cmdKey = state.objects[cmdId]!.cardInstanceKey;

    const firstCast = castSpell(state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: cmdId,
      fromZone: Zone.Command,
    });
    expect(firstCast.errors).toHaveLength(0);
    expect(firstCast.nextState.players['p1']!.commanderCastsFromCommandZone[cmdKey]).toBe(1);
    expect(firstCast.nextState.stack[0]?.paidCost?.commanderTaxGeneric).toBe(0);
    expect(firstCast.nextState.stack[0]?.paidCost?.totalManaValue).toBe(2);

    // Return commander to Command Zone and clear stack, then recast -> +2 tax
    const stackObjId = firstCast.nextState.stack[0]!.sourceId;
    const returned = moveObjectToZone(firstCast.nextState, stackObjId, Zone.Command);
    const readyForRecast: GameState = { ...returned.nextState, stack: [] };

    const secondCast = castSpell(readyForRecast, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: returned.newObjectId,
      fromZone: Zone.Command,
    });
    expect(secondCast.errors).toHaveLength(0);
    expect(secondCast.nextState.players['p1']!.commanderCastsFromCommandZone[cmdKey]).toBe(2);
    expect(secondCast.nextState.stack[0]?.paidCost?.commanderTaxGeneric).toBe(2);
    expect(secondCast.nextState.stack[0]?.paidCost?.totalManaValue).toBe(4);
  });

  it('rejects insufficient mana or illegal targets without mutating state and activates abilities cleanly', () => {
    const state = makeMain1State();
    const boltId = state.players['p1']!.hand.find((id) => state.objects[id]?.base.name === 'Lightning Bolt')!;

    // Illegal target (missing required target)
    const badTarget = castSpell(state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: boltId,
      fromZone: Zone.Hand,
      targets: [],
    });
    expect(badTarget.errors[0]?.code).toBe(EngineErrorCode.IllegalTarget);
    expect(badTarget.nextState).toBe(state);

    // Insufficient mana
    const brokeState: GameState = {
      ...state,
      players: {
        ...state.players,
        p1: { ...state.players['p1']!, manaPool: createEmptyManaPool() },
      },
    };
    const noMana = castSpell(brokeState, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: boltId,
      fromZone: Zone.Hand,
      targets: [{ kind: 'PLAYER', id: 'p2' }],
    });
    expect(noMana.errors[0]?.code).toBe(EngineErrorCode.InsufficientMana);

    // Activate ability on battlefield commander
    const cmdOnBf = moveObjectToZone(state, state.command[0]!, Zone.Battlefield, {
      controllerId: 'p1',
    });
    expect(canActivateAbility(cmdOnBf.nextState, 'p1', cmdOnBf.newObjectId, 'ping_ab')).toBeNull();
    const actRes = activateAbility(cmdOnBf.nextState, {
      type: ActionType.ActivateAbility,
      playerId: 'p1',
      sourceId: cmdOnBf.newObjectId,
      abilityId: 'ping_ab',
    });
    expect(actRes.errors).toHaveLength(0);
    expect(actRes.nextState.stack).toHaveLength(1);
    expect(actRes.events.some((e) => e.type === EventType.AbilityActivated)).toBe(true);
  });
});
