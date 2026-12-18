import { describe, expect, it } from 'vitest';
import { addManaToPool, parseManaCost } from '../../src/engine/mana';
import {
  applySandboxOverride,
  dispatchAction,
  passPriority,
  runPriorityLoop,
  type PriorityLoopHooks,
} from '../../src/engine/priority';
import { createEmptyManaPool, createInitialGameState } from '../../src/engine/state';
import { advanceStep } from '../../src/engine/turn';
import {
  AbilityKind,
  ActionType,
  CardType,
  Color,
  EffectPrimitiveKind,
  EngineErrorCode,
  EventType,
  ManaType,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type GameState,
  type PlayerDeckInput,
} from '../../src/engine/types';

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
        text: 'Deal 3 damage to target player.',
        targetSpecs: [
          {
            id: 'target_player',
            allowedKinds: ['PLAYER'],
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

function makeDeck(playerId: string): PlayerDeckInput {
  return {
    playerId,
    name: `Player ${playerId}`,
    commanders: [],
    library: Array.from({ length: 10 }, (_, i) => ({
      cardDefId: `bolt_${playerId}_${i}`,
      base: makeBolt(),
    })),
  };
}

function makeUpkeepState(playerCount: 2 | 3, sandboxModeEnabled = false): GameState {
  const decks =
    playerCount === 3
      ? [makeDeck('p1'), makeDeck('p2'), makeDeck('p3')]
      : [makeDeck('p1'), makeDeck('p2')];
  let { state } = createInitialGameState(decks, 80, { sandboxModeEnabled });
  state = advanceStep(state).nextState; // Upkeep with priority on p1
  return {
    ...state,
    players: {
      ...state.players,
      p1: {
        ...state.players['p1']!,
        manaPool: addManaToPool(createEmptyManaPool(), { [ManaType.Red]: 3 }),
      },
    },
  };
}

describe('P2-04: Core Priority Loop, APNAP Passing & Dispatcher (Rule 117)', () => {
  it('cycles priority through all living players in APNAP order and advances step when stack is empty', () => {
    const s0 = makeUpkeepState(3);
    expect(s0.step).toBe(TurnStep.Upkeep);
    expect(s0.priorityPlayerId).toBe('p1');

    const p1Pass = passPriority(s0, 'p1');
    expect(p1Pass.errors).toHaveLength(0);
    expect(p1Pass.nextState.priorityPlayerId).toBe('p2');

    const p2Pass = passPriority(p1Pass.nextState, 'p2');
    expect(p2Pass.nextState.priorityPlayerId).toBe('p3');

    const p3Pass = passPriority(p2Pass.nextState, 'p3');
    expect(p3Pass.nextState.step).toBe(TurnStep.Draw);
    expect(p3Pass.nextState.priorityPlayerId).toBe('p1');
  });

  it('resolves ONLY the top stack item when all players pass, then returns priority to Active Player', () => {
    const s0 = makeUpkeepState(2);
    const bolt1 = s0.players['p1']!.hand[0]!;
    const bolt2 = s0.players['p1']!.hand[1]!;

    const c1 = dispatchAction(s0, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: bolt1,
      fromZone: Zone.Hand,
      targets: [{ kind: 'PLAYER', id: 'p2' }],
    });
    const c2 = dispatchAction(c1.nextState, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: bolt2,
      fromZone: Zone.Hand,
      targets: [{ kind: 'PLAYER', id: 'p2' }],
    });
    expect(c2.nextState.stack).toHaveLength(2);

    const p1Pass = dispatchAction(c2.nextState, { type: ActionType.PassPriority, playerId: 'p1' });
    const p2Pass = dispatchAction(p1Pass.nextState, { type: ActionType.PassPriority, playerId: 'p2' });

    // Only top item resolved; 1 Bolt still remains on stack and AP (p1) regains priority
    expect(p2Pass.nextState.stack).toHaveLength(1);
    expect(p2Pass.nextState.players['p2']!.life).toBe(17);
    expect(p2Pass.nextState.priorityPlayerId).toBe('p1');
    expect(p2Pass.nextState.step).toBe(TurnStep.Upkeep);
  });

  it('loops back to Step 1 (SBAs) whenever triggers are added in runPriorityLoop', () => {
    const s0 = makeUpkeepState(2);
    let sbaCalls = 0;
    let triggerFlushes = 0;

    const hooks: PriorityLoopHooks = {
      runSbaLoop: (st) => {
        sbaCalls += 1;
        return { nextState: st, sbasApplied: 0, events: [] };
      },
      flushTriggers: (st) => {
        triggerFlushes += 1;
        return { nextState: st, triggersAdded: triggerFlushes === 1 ? 1 : 0, events: [] };
      },
    };

    const res = runPriorityLoop(s0, 'p1', hooks);
    expect(sbaCalls).toBe(2);
    expect(triggerFlushes).toBe(2);
    expect(res.nextState.priorityPlayerId).toBe('p1');
    expect(res.events.some((e) => e.type === EventType.PriorityGranted)).toBe(true);
  });

  it('enforces SANDBOX_OVERRIDE guard when disabled and applies + logs when enabled', () => {
    const disabled = makeUpkeepState(2, false);
    const denied = applySandboxOverride(disabled, {
      type: ActionType.SandboxOverride,
      playerId: 'p1',
      operation: { op: 'ADJUST_LIFE', targetPlayerId: 'p2', delta: -5 },
    });
    expect(denied.errors[0]?.code).toBe(EngineErrorCode.SandboxDisabled);

    const enabled = makeUpkeepState(2, true);
    const allowed = dispatchAction(enabled, {
      type: ActionType.SandboxOverride,
      playerId: 'p1',
      operation: { op: 'ADJUST_LIFE', targetPlayerId: 'p2', delta: -5 },
      reason: 'Table correction',
    });
    expect(allowed.errors).toHaveLength(0);
    expect(allowed.nextState.players['p2']!.life).toBe(15);
    expect(allowed.events.some((e) => e.type === EventType.SandboxOverrideApplied)).toBe(true);
  });
});
