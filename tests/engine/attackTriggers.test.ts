import { describe, expect, it } from 'vitest';
import {
  createGuideOfSouls,
  createPheliaExuberantShepherd,
} from '../../src/data/cardPrimitives';
import { getLegalActions } from '../../src/engine/legalActions';
import { dispatchAction } from '../../src/engine/priority';
import { createInitialGameState } from '../../src/engine/state';
import { getLegalTargets, validateTargetSelection } from '../../src/engine/targeting';
import { advanceStep } from '../../src/engine/turn';
import {
  AbilityKind,
  ActionType,
  CardType,
  Color,
  CounterType,
  EngineErrorCode,
  EventType,
  Keyword,
  PendingChoiceKind,
  Supertype,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type GameState,
  type ObjectId,
  type PlayerDeckInput,
  type TriggeredAbility,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';

function makeVanillaCreature(name: string, power = 2, toughness = 2): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 2,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Cat'],
    oracleText: '',
    abilities: [],
    keywords: [Keyword.Haste],
    power,
    toughness,
    loyalty: null,
    defense: null,
  };
}

function makeArtifact(name: string): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 2,
    colors: [],
    colorIdentity: [],
    supertypes: [],
    cardTypes: [CardType.Artifact],
    subtypes: [],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function makeLand(name: string, basic: boolean, animatedCreature = false): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [],
    supertypes: basic ? [Supertype.Basic] : [],
    cardTypes: animatedCreature ? [CardType.Land, CardType.Creature] : [CardType.Land],
    subtypes: basic ? ['Plains'] : animatedCreature ? ['Forest', 'Dryad'] : ['Plains', 'Mountain'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: animatedCreature ? 2 : null,
    toughness: animatedCreature ? 2 : null,
    loyalty: null,
    defense: null,
  };
}

function setupDeclareAttackersState(
  p1BattlefieldCards: readonly CardCharacteristics[],
  p2BattlefieldCards: readonly CardCharacteristics[],
  p1Energy = 0,
): {
  readonly state: GameState;
  readonly p1Ids: Record<string, ObjectId>;
  readonly p2Ids: Record<string, ObjectId>;
} {
  const d1: PlayerDeckInput = {
    playerId: 'p1',
    name: 'P1',
    commanders: [],
    library: [
      ...p1BattlefieldCards.map((base, i) => ({ cardDefId: `p1_c_${i}`, base })),
      ...Array.from({ length: 10 }, (_, i) => ({
        cardDefId: `p1_pad_${i}`,
        base: makeLand(`Plains Pad ${i}`, true),
      })),
    ],
  };
  const d2: PlayerDeckInput = {
    playerId: 'p2',
    name: 'P2',
    commanders: [],
    library: [
      ...p2BattlefieldCards.map((base, i) => ({ cardDefId: `p2_c_${i}`, base })),
      ...Array.from({ length: 10 }, (_, i) => ({
        cardDefId: `p2_pad_${i}`,
        base: makeLand(`Mountain Pad ${i}`, true),
      })),
    ],
  };

  let { state } = createInitialGameState([d1, d2], 303, { startingHandSize: 0 });
  const p1Ids: Record<string, ObjectId> = {};
  const p2Ids: Record<string, ObjectId> = {};

  for (const card of p1BattlefieldCards) {
    const libId = state.players['p1']!.library.find(
      (id) => state.objects[id]?.base.name === card.name,
    )!;
    const moved = moveObjectToZone(state, libId, Zone.Battlefield, { controllerId: 'p1' });
    state = {
      ...moved.nextState,
      objects: {
        ...moved.nextState.objects,
        [moved.newObjectId]: {
          ...moved.nextState.objects[moved.newObjectId]!,
          summoningSick: false,
        },
      },
    };
    p1Ids[card.name] = moved.newObjectId;
  }

  for (const card of p2BattlefieldCards) {
    const libId = state.players['p2']!.library.find(
      (id) => state.objects[id]?.base.name === card.name,
    )!;
    const moved = moveObjectToZone(state, libId, Zone.Battlefield, { controllerId: 'p2' });
    state = {
      ...moved.nextState,
      objects: {
        ...moved.nextState.objects,
        [moved.newObjectId]: {
          ...moved.nextState.objects[moved.newObjectId]!,
          summoningSick: false,
        },
      },
    };
    p2Ids[card.name] = moved.newObjectId;
  }

  // Advance to DeclareAttackers
  while (state.step !== TurnStep.DeclareAttackers) {
    state = advanceStep(state).nextState;
  }

  state = {
    ...state,
    players: {
      ...state.players,
      p1: { ...state.players['p1']!, energyCounters: p1Energy },
    },
  };

  return { state, p1Ids, p2Ids };
}

describe('Attack Triggers & Targeting Regression Suite (Guide of Souls & Phelia)', () => {
  it('Guide of Souls triggers EXACTLY ONCE when attacking with multiple creatures and 0 times with 0 attackers', () => {
    const { state, p1Ids } = setupDeclareAttackersState(
      [
        createGuideOfSouls(),
        makeVanillaCreature('Ocelot Pride', 1, 1),
        makeVanillaCreature('Ajani', 1, 2),
      ],
      [],
      3,
    );

    // 0 attackers -> 0 Guide of Souls triggers
    const zeroAttack = dispatchAction(state, {
      type: ActionType.DeclareAttackers,
      playerId: 'p1',
      declarations: [],
    });
    expect(zeroAttack.errors).toEqual([]);
    expect(zeroAttack.nextState.stack).toHaveLength(0);
    expect(zeroAttack.nextState.pendingTriggers).toHaveLength(0);
    expect(zeroAttack.events.filter((e) => e.type === EventType.TriggerQueued)).toHaveLength(0);

    // 3 attackers -> Guide of Souls "Whenever you attack" MUST trigger EXACTLY ONCE (not 3x!)
    const multiAttack = dispatchAction(state, {
      type: ActionType.DeclareAttackers,
      playerId: 'p1',
      declarations: [
        { attackerId: p1Ids['Guide of Souls']!, defender: { kind: 'PLAYER', id: 'p2' } },
        { attackerId: p1Ids['Ocelot Pride']!, defender: { kind: 'PLAYER', id: 'p2' } },
        { attackerId: p1Ids['Ajani']!, defender: { kind: 'PLAYER', id: 'p2' } },
      ],
    });
    expect(multiAttack.errors).toEqual([]);
    expect(multiAttack.events.filter((e) => e.type === EventType.AttackersDeclared)).toHaveLength(1);
    expect(multiAttack.events.filter((e) => e.type === EventType.CreatureAttacked)).toHaveLength(3);
    expect(multiAttack.events.filter((e) => e.type === EventType.TriggerQueued)).toHaveLength(1);
    expect(multiAttack.nextState.stack).toHaveLength(1);
    expect(multiAttack.nextState.stack[0]?.abilityId).toBe('guide_attack_trigger');

    // Reject duplicate DECLARE_ATTACKERS in the same combat (cannot double-fire!)
    const duplicateAttack = dispatchAction(multiAttack.nextState, {
      type: ActionType.DeclareAttackers,
      playerId: 'p1',
      declarations: [
        { attackerId: p1Ids['Ocelot Pride']!, defender: { kind: 'PLAYER', id: 'p2' } },
      ],
    });
    expect(duplicateAttack.errors[0]?.code).toBe(EngineErrorCode.IllegalTiming);

    // Both players pass -> Guide's attack trigger resolves, pays {E}{E}{E} once, and creates EXACTLY ONE reflexive trigger
    const p1Pass = dispatchAction(multiAttack.nextState, {
      type: ActionType.PassPriority,
      playerId: 'p1',
    });
    const p2Pass = dispatchAction(p1Pass.nextState, {
      type: ActionType.PassPriority,
      playerId: 'p2',
    });
    expect(p2Pass.errors).toEqual([]);
    expect(p2Pass.nextState.players['p1']!.energyCounters).toBe(0);
    expect(p2Pass.nextState.pendingChoice?.kind).toBe(PendingChoiceKind.OrderTriggers);
    if (p2Pass.nextState.pendingChoice?.kind === PendingChoiceKind.OrderTriggers) {
      expect(p2Pass.nextState.pendingChoice.triggerIds).toHaveLength(1);
      const reflexiveId = p2Pass.nextState.pendingChoice.triggerIds[0]!;
      const chooseTarget = dispatchAction(p2Pass.nextState, {
        type: ActionType.OrderTriggers,
        playerId: 'p1',
        orderedChoices: [
          {
            triggerId: reflexiveId,
            targets: [{ kind: 'OBJECT', id: p1Ids['Ocelot Pride']! }],
          },
        ],
      });
      expect(chooseTarget.errors).toEqual([]);
      expect(chooseTarget.nextState.stack).toHaveLength(1);

      // Resolve reflexive trigger -> Ocelot Pride gets +2/+2 counters (exactly 2, NOT 4!) and 1 flying counter
      const r1 = dispatchAction(chooseTarget.nextState, {
        type: ActionType.PassPriority,
        playerId: 'p1',
      });
      const r2 = dispatchAction(r1.nextState, {
        type: ActionType.PassPriority,
        playerId: 'p2',
      });
      expect(r2.errors).toEqual([]);
      expect(r2.nextState.stack).toHaveLength(0);
      expect(r2.nextState.pendingTriggers).toHaveLength(0);
      expect(r2.nextState.objects[p1Ids['Ocelot Pride']!]?.counters[CounterType.PlusOnePlusOne]).toBe(2);
      expect(r2.nextState.objects[p1Ids['Ocelot Pride']!]?.counters['FLYING']).toBe(1);
    }
  });

  it('Phelia triggers EXACTLY ONCE when Phelia attacks and 0 times when only other creatures attack', () => {
    const { state, p1Ids, p2Ids } = setupDeclareAttackersState(
      [
        createPheliaExuberantShepherd(),
        createGuideOfSouls(),
        makeVanillaCreature('Ragavan', 2, 1),
      ],
      [makeArtifact('The One Ring')],
      0,
    );

    // Attack with Ragavan ONLY (not Phelia) -> Guide triggers 1x, Phelia triggers 0x
    const withoutPhelia = dispatchAction(state, {
      type: ActionType.DeclareAttackers,
      playerId: 'p1',
      declarations: [{ attackerId: p1Ids['Ragavan']!, defender: { kind: 'PLAYER', id: 'p2' } }],
    });
    expect(withoutPhelia.errors).toEqual([]);
    expect(withoutPhelia.nextState.stack).toHaveLength(1);
    expect(withoutPhelia.nextState.stack[0]?.abilityId).toBe('guide_attack_trigger');

    // Attack with Phelia + Ragavan -> Guide triggers 1x + Phelia triggers 1x = 2 total (NOT 3 or 4!)
    const withPhelia = dispatchAction(state, {
      type: ActionType.DeclareAttackers,
      playerId: 'p1',
      declarations: [
        { attackerId: p1Ids['Phelia, Exuberant Shepherd']!, defender: { kind: 'PLAYER', id: 'p2' } },
        { attackerId: p1Ids['Ragavan']!, defender: { kind: 'PLAYER', id: 'p2' } },
      ],
    });
    expect(withPhelia.errors).toEqual([]);
    expect(withPhelia.events.filter((e) => e.type === EventType.TriggerQueued)).toHaveLength(2);
    expect(withPhelia.nextState.pendingChoice?.kind).toBe(PendingChoiceKind.OrderTriggers);
    if (withPhelia.nextState.pendingChoice?.kind === PendingChoiceKind.OrderTriggers) {
      expect(withPhelia.nextState.pendingChoice.triggerIds).toHaveLength(2);
      const pheliaTrg = withPhelia.nextState.pendingTriggers.find(
        (t) => t.abilityId === 'phelia_attack_trigger',
      )!;
      const guideTrg = withPhelia.nextState.pendingTriggers.find(
        (t) => t.abilityId === 'guide_attack_trigger',
      )!;
      expect(pheliaTrg).toBeDefined();
      expect(guideTrg).toBeDefined();

      // Target opponent's nonland artifact cleanly
      const ordered = dispatchAction(withPhelia.nextState, {
        type: ActionType.OrderTriggers,
        playerId: 'p1',
        orderedChoices: [
          { triggerId: guideTrg.id },
          {
            triggerId: pheliaTrg.id,
            targets: [{ kind: 'OBJECT', id: p2Ids['The One Ring']! }],
          },
        ],
      });
      expect(ordered.errors).toEqual([]);
      expect(ordered.nextState.stack).toHaveLength(2);
    }
  });

  it('enforces Phelia target legality: rejects self, rejects lands & creature-lands, allows 0 targets ("up to one")', () => {
    const { state, p1Ids, p2Ids } = setupDeclareAttackersState(
      [
        createPheliaExuberantShepherd(),
        makeLand('Plains', true, false),
        makeLand('Dryad Arbor', false, true),
      ],
      [
        makeLand('Sacred Foundry', false, false),
        makeLand('Animated Mutavault', false, true),
        makeArtifact('Sol Ring'),
        makeVanillaCreature('Opponent Bear', 2, 2),
      ],
      0,
    );

    const pheliaId = p1Ids['Phelia, Exuberant Shepherd']!;
    const pheliaObj = state.objects[pheliaId]!;
    const pheliaAbility = pheliaObj.base.abilities.find(
      (a): a is TriggeredAbility => a.kind === AbilityKind.Triggered && a.id === 'phelia_attack_trigger',
    )!;
    const spec = pheliaAbility.targetSpecs[0]!;

    // Direct target enumeration MUST exclude Phelia, Plains, Dryad Arbor, Sacred Foundry, and Animated Mutavault
    const legalTargets = getLegalTargets(state, spec, pheliaId, 'p1').map((t) => t.id);
    expect(legalTargets).not.toContain(pheliaId);
    expect(legalTargets).not.toContain(p1Ids['Plains']);
    expect(legalTargets).not.toContain(p1Ids['Dryad Arbor']);
    expect(legalTargets).not.toContain(p2Ids['Sacred Foundry']);
    expect(legalTargets).not.toContain(p2Ids['Animated Mutavault']);
    expect(legalTargets).toContain(p2Ids['Sol Ring']);
    expect(legalTargets).toContain(p2Ids['Opponent Bear']);

    // Direct validateTargetSelection checks
    expect(
      validateTargetSelection(state, [{ kind: 'OBJECT', id: pheliaId }], [spec], pheliaId, 'p1')?.code,
    ).toBe(EngineErrorCode.IllegalTarget);
    expect(
      validateTargetSelection(state, [{ kind: 'OBJECT', id: p1Ids['Plains']! }], [spec], pheliaId, 'p1')?.code,
    ).toBe(EngineErrorCode.IllegalTarget);
    expect(
      validateTargetSelection(state, [{ kind: 'OBJECT', id: p2Ids['Sacred Foundry']! }], [spec], pheliaId, 'p1')?.code,
    ).toBe(EngineErrorCode.IllegalTarget);
    expect(
      validateTargetSelection(state, [{ kind: 'OBJECT', id: p2Ids['Animated Mutavault']! }], [spec], pheliaId, 'p1')?.code,
    ).toBe(EngineErrorCode.IllegalTarget);
    expect(
      validateTargetSelection(state, [{ kind: 'OBJECT', id: p1Ids['Dryad Arbor']! }], [spec], pheliaId, 'p1')?.code,
    ).toBe(EngineErrorCode.IllegalTarget);

    // 0 targets ("up to one") MUST be legal
    expect(validateTargetSelection(state, [], [spec], pheliaId, 'p1')).toBeNull();

    // End-to-end attack with Phelia -> PendingChoiceKind.OrderTriggers
    const attacked = dispatchAction(state, {
      type: ActionType.DeclareAttackers,
      playerId: 'p1',
      declarations: [{ attackerId: pheliaId, defender: { kind: 'PLAYER', id: 'p2' } }],
    });
    expect(attacked.errors).toEqual([]);
    expect(attacked.nextState.pendingChoice?.kind).toBe(PendingChoiceKind.OrderTriggers);
    const triggerId =
      attacked.nextState.pendingChoice?.kind === PendingChoiceKind.OrderTriggers
        ? attacked.nextState.pendingChoice.triggerIds[0]!
        : '';

    // getLegalActions MUST offer 0 targets AND legal nonland targets, NEVER self or lands/creature-lands
    const legalActions = getLegalActions(attacked.nextState, 'p1');
    const chosenTargetLists = legalActions
      .map((la) => la.action)
      .filter((a) => a.type === ActionType.OrderTriggers)
      .map((a) => a.orderedChoices[0]?.targets ?? []);

    expect(chosenTargetLists).toContainEqual([]); // 0 targets offered!
    const allOfferedIds = chosenTargetLists.flat().map((t) => t.id);
    expect(allOfferedIds).not.toContain(pheliaId);
    expect(allOfferedIds).not.toContain(p1Ids['Plains']);
    expect(allOfferedIds).not.toContain(p1Ids['Dryad Arbor']);
    expect(allOfferedIds).not.toContain(p2Ids['Sacred Foundry']);
    expect(allOfferedIds).not.toContain(p2Ids['Animated Mutavault']);
    expect(allOfferedIds).toContain(p2Ids['Sol Ring']);
    expect(allOfferedIds).toContain(p2Ids['Opponent Bear']);

    // Submitting Phelia itself or Animated Mutavault via OrderTriggers MUST return IllegalTarget
    expect(
      dispatchAction(attacked.nextState, {
        type: ActionType.OrderTriggers,
        playerId: 'p1',
        orderedChoices: [{ triggerId, targets: [{ kind: 'OBJECT', id: pheliaId }] }],
      }).errors[0]?.code,
    ).toBe(EngineErrorCode.IllegalTarget);

    expect(
      dispatchAction(attacked.nextState, {
        type: ActionType.OrderTriggers,
        playerId: 'p1',
        orderedChoices: [{ triggerId, targets: [{ kind: 'OBJECT', id: p2Ids['Animated Mutavault']! }] }],
      }).errors[0]?.code,
    ).toBe(EngineErrorCode.IllegalTarget);

    // Submitting 0 targets ("up to one") MUST succeed and resolve cleanly with nothing exiled
    const zeroTargetRes = dispatchAction(attacked.nextState, {
      type: ActionType.OrderTriggers,
      playerId: 'p1',
      orderedChoices: [{ triggerId, targets: [] }],
    });
    expect(zeroTargetRes.errors).toEqual([]);
    expect(zeroTargetRes.nextState.stack).toHaveLength(1);
    const p1Pass = dispatchAction(zeroTargetRes.nextState, {
      type: ActionType.PassPriority,
      playerId: 'p1',
    });
    const p2Pass = dispatchAction(p1Pass.nextState, {
      type: ActionType.PassPriority,
      playerId: 'p2',
    });
    expect(p2Pass.errors).toEqual([]);
    expect(p2Pass.nextState.exile).toHaveLength(0);
  });

  it('Phelia exiles target permanent, creates a one-shot delayed end-step trigger, returns it under owner control, and puts +1/+1 counter on Phelia if returned under your control', () => {
    const { state, p1Ids } = setupDeclareAttackersState(
      [createPheliaExuberantShepherd(), makeVanillaCreature('Own Bear', 2, 2)],
      [],
    );
    const pheliaId = p1Ids['Phelia, Exuberant Shepherd']!;
    const bearId = p1Ids['Own Bear']!;

    const attacked = dispatchAction(state, {
      type: ActionType.DeclareAttackers,
      playerId: 'p1',
      declarations: [{ attackerId: pheliaId, defender: { kind: 'PLAYER', id: 'p2' } }],
    });
    expect(attacked.errors).toEqual([]);
    expect(attacked.nextState.pendingChoice?.kind).toBe(PendingChoiceKind.OrderTriggers);
    const triggerId =
      attacked.nextState.pendingChoice?.kind === PendingChoiceKind.OrderTriggers
        ? attacked.nextState.pendingChoice.triggerIds[0]!
        : '';

    const targeted = dispatchAction(attacked.nextState, {
      type: ActionType.OrderTriggers,
      playerId: 'p1',
      orderedChoices: [{ triggerId, targets: [{ kind: 'OBJECT', id: bearId }] }],
    });
    expect(targeted.errors).toEqual([]);

    // Resolve Phelia's attack trigger -> Own Bear moves to Exile and 1 delayed trigger is registered
    let cur = dispatchAction(targeted.nextState, { type: ActionType.PassPriority, playerId: 'p1' }).nextState;
    cur = dispatchAction(cur, { type: ActionType.PassPriority, playerId: 'p2' }).nextState;
    expect(cur.exile).toHaveLength(1);
    expect(cur.delayedTriggers?.length).toBe(1);
    expect(cur.delayedTriggers?.[0]?.triggerStep).toBe(TurnStep.EndStep);

    // Advance cleanly to EndStep -> delayed trigger fires ONCE and expires from delayedTriggers
    while (cur.step !== TurnStep.EndStep) {
      if (cur.step === TurnStep.DeclareBlockers) {
        cur = dispatchAction(cur, { type: ActionType.DeclareBlockers, playerId: 'p2', declarations: [] }).nextState;
      }
      const actor = cur.priorityPlayerId;
      if (actor) {
        cur = dispatchAction(cur, { type: ActionType.PassPriority, playerId: actor }).nextState;
      } else {
        cur = advanceStep(cur).nextState;
      }
    }
    expect(cur.delayedTriggers?.length ?? 0).toBe(0);
    expect(cur.stack.length).toBe(1);

    // Resolve delayed return trigger -> Own Bear returns to battlefield under p1 and Phelia gets +1/+1 counter
    cur = dispatchAction(cur, { type: ActionType.PassPriority, playerId: 'p1' }).nextState;
    cur = dispatchAction(cur, { type: ActionType.PassPriority, playerId: 'p2' }).nextState;
    expect(cur.exile).toHaveLength(0);
    expect(
      cur.battlefield.some((id) => cur.objects[id]?.base.name === 'Own Bear' && cur.objects[id]?.controllerId === 'p1'),
    ).toBe(true);
    expect(cur.objects[pheliaId]?.counters['+1/+1']).toBe(1);
  });
});
