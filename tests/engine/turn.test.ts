import { describe, expect, it } from 'vitest';
import { createInitialGameState } from '../../src/engine/state';
import {
  advanceStep,
  advanceTurn,
  getNextStep,
  getPhaseForStep,
  hasPriorityWindow,
  performTurnBasedActions,
  playLand,
} from '../../src/engine/turn';
import {
  ActionType,
  CardType,
  Color,
  EffectDuration,
  EngineErrorCode,
  EventType,
  Layer,
  PendingChoiceKind,
  Supertype,
  TurnPhase,
  TurnStep,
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
    abilities: [],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function makeDeck(playerId: string, withCommander = false): PlayerDeckInput {
  return {
    playerId,
    name: `Player ${playerId}`,
    commanders: withCommander
      ? [
          {
            cardDefId: `cmd_${playerId}`,
            base: {
              ...makeForest(),
              name: `Cmd ${playerId}`,
              supertypes: [Supertype.Legendary],
              cardTypes: [CardType.Creature],
              subtypes: ['Elf'],
              power: 3,
              toughness: 3,
            },
          },
        ]
      : [],
    library: Array.from({ length: 15 }, (_, i) => ({
      cardDefId: `forest_${playerId}_${i}`,
      base: makeForest(),
    })),
  };
}

describe('P1-07: Turn, Phase & Step State Machine', () => {
  it('cycles through all steps from Untap to Cleanup and advances turn & active player', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 40);
    expect(getPhaseForStep(TurnStep.Untap)).toBe(TurnPhase.Beginning);
    expect(getPhaseForStep(TurnStep.Main1)).toBe(TurnPhase.PrecombatMain);
    expect(getPhaseForStep(TurnStep.DeclareAttackers)).toBe(TurnPhase.Combat);
    expect(getPhaseForStep(TurnStep.Main2)).toBe(TurnPhase.PostcombatMain);
    expect(getPhaseForStep(TurnStep.Cleanup)).toBe(TurnPhase.Ending);
    expect(hasPriorityWindow(state, TurnStep.Untap)).toBe(false);
    expect(hasPriorityWindow(state, TurnStep.Upkeep)).toBe(true);

    const visited: TurnStep[] = [];
    let current = state;
    while (current.turnNumber === 1) {
      const res = advanceStep(current);
      current = res.nextState;
      visited.push(current.step);
    }

    expect(visited).toEqual([
      TurnStep.Upkeep,
      TurnStep.Draw,
      TurnStep.Main1,
      TurnStep.BeginningOfCombat,
      TurnStep.DeclareAttackers,
      TurnStep.DeclareBlockers,
      TurnStep.CombatDamage,
      TurnStep.EndOfCombat,
      TurnStep.Main2,
      TurnStep.EndStep,
      TurnStep.Upkeep, // Cleanup auto-advanced into Turn 2 Untap -> Upkeep
    ]);
    expect(current.turnNumber).toBe(2);
    expect(current.activePlayerId).toBe('p2');
  });

  it('skips Turn 1 draw in 2-player config and draws normally in 4-player Commander', () => {
    const std2p = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 41);
    const up2p = advanceStep(std2p.state).nextState;
    const draw2p = advanceStep(up2p).nextState;
    expect(draw2p.step).toBe(TurnStep.Draw);
    expect(draw2p.players['p1']!.hand).toHaveLength(7);

    const cmd4p = createInitialGameState(
      [makeDeck('p1', true), makeDeck('p2', true), makeDeck('p3', true), makeDeck('p4', true)],
      41,
    );
    const up4p = advanceStep(cmd4p.state).nextState;
    const draw4p = advanceStep(up4p).nextState;
    expect(draw4p.step).toBe(TurnStep.Draw);
    expect(draw4p.players['p1']!.hand).toHaveLength(8);
  });

  it('untaps active player permanents, clears summoning sickness, and skips Untap priority', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 42);
    const handId = state.players['p2']!.hand[0]!;
    const onBf = moveObjectToZone(state, handId, Zone.Battlefield, {
      controllerId: 'p2',
      tapped: true,
    });
    expect(onBf.nextState.objects[onBf.newObjectId]?.tapped).toBe(true);
    expect(onBf.nextState.objects[onBf.newObjectId]?.summoningSick).toBe(true);

    const turn2 = advanceTurn(onBf.nextState);
    expect(turn2.nextState.activePlayerId).toBe('p2');
    expect(turn2.nextState.step).toBe(TurnStep.Upkeep);
    expect(turn2.nextState.objects[onBf.newObjectId]?.tapped).toBe(false);
    expect(turn2.nextState.objects[onBf.newObjectId]?.summoningSick).toBe(false);
  });

  it('clears marked damage, expires UntilEndOfTurn effects, and prompts discard when hand > 7 in Cleanup', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 43);
    const handCard = state.players['p1']!.hand[0]!;
    const onBf = moveObjectToZone(state, handCard, Zone.Battlefield, { controllerId: 'p1' });
    const permId = onBf.newObjectId;

    // Give p1 8 cards in hand (move 2 from library to hand) and mark damage + UOT effect
    const lib0 = onBf.nextState.players['p1']!.library[0]!;
    const lib1 = onBf.nextState.players['p1']!.library[1]!;
    const m1 = moveObjectToZone(onBf.nextState, lib0, Zone.Hand);
    const m2 = moveObjectToZone(m1.nextState, lib1, Zone.Hand);

    const beforeCleanup: GameState = {
      ...m2.nextState,
      step: TurnStep.Cleanup,
      phase: TurnPhase.Ending,
      objects: {
        ...m2.nextState.objects,
        [permId]: {
          ...m2.nextState.objects[permId]!,
          damageMarked: 3,
          deathtouchDamageMarked: true,
        },
      },
      continuousEffects: [
        {
          id: 'eff_pump',
          sourceId: permId,
          controllerId: 'p1',
          layer: Layer.L7c_ModifyPT,
          timestamp: 50,
          duration: EffectDuration.UntilEndOfTurn,
          filter: { objectIds: [permId] },
          operation: { layer: Layer.L7c_ModifyPT, powerDelta: 3, toughnessDelta: 3 },
        },
      ],
    };

    const res = performTurnBasedActions(beforeCleanup);
    expect(res.nextState.objects[permId]?.damageMarked).toBe(0);
    expect(res.nextState.objects[permId]?.deathtouchDamageMarked).toBe(false);
    expect(res.nextState.continuousEffects).toHaveLength(0);
    expect(res.events.some((e) => e.type === EventType.ContinuousEffectExpired)).toBe(true);
    expect(res.nextState.pendingChoice?.kind).toBe(PendingChoiceKind.DiscardToHandSize);
    if (res.nextState.pendingChoice?.kind === PendingChoiceKind.DiscardToHandSize) {
      expect(res.nextState.pendingChoice.countToDiscard).toBe(1);
    }

    // Cleanup retry check
    expect(getNextStep({ ...res.nextState, cleanupRetryNeeded: true })).toBe(TurnStep.Cleanup);
  });

  it('allows playing 1 land in Main 1 and rejects a second land with LandLimitReached', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 44);
    let current = advanceStep(state).nextState; // Upkeep
    current = advanceStep(current).nextState; // Draw
    current = advanceStep(current).nextState; // Main1
    expect(current.step).toBe(TurnStep.Main1);

    const land1 = current.players['p1']!.hand[0]!;
    const land2 = current.players['p1']!.hand[1]!;

    const first = playLand(current, {
      type: ActionType.PlayLand,
      playerId: 'p1',
      objectId: land1,
    });
    expect(first.errors).toHaveLength(0);
    expect(first.nextState.battlefield).toHaveLength(1);
    expect(first.nextState.players['p1']!.landsPlayedThisTurn).toBe(1);
    expect(first.events.some((e) => e.type === EventType.LandPlayed)).toBe(true);

    const second = playLand(first.nextState, {
      type: ActionType.PlayLand,
      playerId: 'p1',
      objectId: land2,
    });
    expect(second.errors).toHaveLength(1);
    expect(second.errors[0]?.code).toBe(EngineErrorCode.LandLimitReached);
  });
});
