import { describe, expect, it } from 'vitest';
import { createGalvanicDischarge } from '../../src/data/cardPrimitives';
import { getLegalActions } from '../../src/engine/legalActions';
import { addManaToPool } from '../../src/engine/mana';
import { dispatchAction } from '../../src/engine/priority';
import { createInitialGameState } from '../../src/engine/state';
import {
  ActionType,
  CardType,
  Color,
  EventType,
  ManaType,
  PendingChoiceKind,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type GameState,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';
import { createAuditLedger } from '../sim/auditor/ledger';
import { auditWithRulesOracle } from '../sim/auditor/rulesOracle';

function makeBear(): CardCharacteristics {
  return {
    name: 'Grizzly Bears',
    manaCost: null,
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

function setupMain1WithGalvanicAndBear(): {
  state: GameState;
  galvanicId: string;
  bearId: string;
} {
  const galvanic = createGalvanicDischarge();
  const bear = makeBear();
  const decks: PlayerDeckInput[] = [
    {
      playerId: 'p1',
      name: 'P1',
      commanders: [],
      library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `g_${i}`, base: galvanic })),
    },
    {
      playerId: 'p2',
      name: 'P2',
      commanders: [],
      library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `b_${i}`, base: bear })),
    },
  ];
  let state = createInitialGameState(decks, 42).state;
  const rawGalvanicId = state.players.p1!.library[0]!;
  const rawBearId = state.players.p2!.library[0]!;

  const movedGalvanic = moveObjectToZone(state, rawGalvanicId, Zone.Hand);
  state = movedGalvanic.nextState;
  const galvanicId = movedGalvanic.newObjectId;

  const movedBear = moveObjectToZone(state, rawBearId, Zone.Battlefield, { controllerId: 'p2' });
  state = movedBear.nextState;
  const bearId = movedBear.newObjectId;

  state = {
    ...state,
    step: TurnStep.Main1,
    activePlayerId: 'p1',
    priorityPlayerId: 'p1',
    players: {
      ...state.players,
      p1: {
        ...state.players.p1!,
        manaPool: addManaToPool(state.players.p1!.manaPool, { [ManaType.Red]: 1 }),
      },
    },
  };
  return { state, galvanicId, bearId };
}

describe('Galvanic Discharge & Optional Variable Energy Payment', () => {
  it('requires a legal target on cast, adds {E}{E}{E}, prompts to pay 0..available {E}, and deals that much damage', () => {
    const { state, galvanicId, bearId } = setupMain1WithGalvanicAndBear();

    // 1. Legal actions include CastSpell targeting the opponent's bear (never targetless)
    const castActions = getLegalActions(state, 'p1').filter(
      (a) => a.action.type === ActionType.CastSpell && a.action.objectId === galvanicId,
    );
    expect(castActions.length).toBe(1);
    const castAction = castActions[0]!.action;
    if (castAction.type !== ActionType.CastSpell) throw new Error('Expected CastSpell');
    expect(castAction.targets).toEqual([{ kind: 'OBJECT', id: bearId }]);

    // 2. Casting without targets is rejected
    const missingTargetRes = dispatchAction(state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: galvanicId,
      fromZone: Zone.Hand,
      targets: [],
    });
    expect(missingTargetRes.errors.length).toBeGreaterThan(0);

    // 3. Cast with target, then both players pass priority so Galvanic Discharge resolves
    const castRes = dispatchAction(state, castAction);
    expect(castRes.errors).toEqual([]);
    const p1Pass = dispatchAction(castRes.nextState, { type: ActionType.PassPriority, playerId: 'p1' });
    const p2Pass = dispatchAction(p1Pass.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    expect(p2Pass.errors).toEqual([]);

    const resolvedState = p2Pass.nextState;
    expect(resolvedState.players.p1!.energyCounters).toBe(3);
    expect(resolvedState.pendingChoice?.kind).toBe(PendingChoiceKind.OptionalPayment);
    if (resolvedState.pendingChoice?.kind === PendingChoiceKind.OptionalPayment) {
      expect(resolvedState.pendingChoice.minAmount).toBe(0);
      expect(resolvedState.pendingChoice.maxAmount).toBe(3);
    }

    // 4. Legal actions enumerate 0..3 {E} payment options
    const paymentChoices = getLegalActions(resolvedState, 'p1').filter(
      (a) => a.action.type === ActionType.ResolveOptionalPayment,
    );
    expect(paymentChoices.map((c) => (c.action as { amount: number }).amount)).toEqual([0, 1, 2, 3]);

    // 5. Pay 2 {E} -> deals 2 damage to the Bear (lethal -> SBA moves Bear to graveyard) and leaves 1 {E}
    const payRes = dispatchAction(resolvedState, {
      type: ActionType.ResolveOptionalPayment,
      playerId: 'p1',
      amount: 2,
    });
    expect(payRes.errors).toEqual([]);
    expect(payRes.nextState.pendingChoice).toBeNull();
    expect(payRes.nextState.players.p1!.energyCounters).toBe(1);
    expect(payRes.events.some((e) => e.type === EventType.DamageDealt && e.amount === 2)).toBe(true);
    expect(payRes.nextState.battlefield.includes(bearId)).toBe(false);
    expect(
      payRes.nextState.players.p2!.graveyard.some(
        (id) => payRes.nextState.objects[id]?.base.name === 'Grizzly Bears',
      ),
    ).toBe(true);
  });

  it('clause-contract auditor flags missing cast target and missing optional payment prompt', () => {
    const { state, galvanicId } = setupMain1WithGalvanicAndBear();
    const stateWithEnergy: GameState = {
      ...state,
      players: {
        ...state.players,
        p1: { ...state.players.p1!, energyCounters: 3 },
      },
      pendingChoice: null,
    };

    const ledger = createAuditLedger();
    ledger.recordEvents(stateWithEnergy, [
      {
        id: 'e1',
        type: EventType.StackItemPushed,
        playerId: 'p1',
        sourceId: galvanicId,
        stackItemId: 'stk_1',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 10,
        details: { targetIds: [], targetKinds: [] },
      },
      {
        id: 'e2',
        type: EventType.CounterAdded,
        playerId: 'p1',
        sourceId: galvanicId,
        amount: 3,
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 11,
        details: { counterType: 'ENERGY' },
      },
      {
        id: 'e3',
        type: EventType.DamageDealt,
        playerId: 'p1',
        sourceId: galvanicId,
        amount: 3,
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 12,
      },
      {
        id: 'e4',
        type: EventType.StackItemResolved,
        playerId: 'p1',
        sourceId: galvanicId,
        stackItemId: 'stk_1',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 13,
        details: { sourceName: 'Galvanic Discharge', controllerId: 'p1' },
      },
    ]);

    const res = auditWithRulesOracle(ledger, 99);
    expect(
      res.violations.some(
        (v) => v.checkName === 'clause-contract' && v.cardNameOrRule.includes('Missing Cast Target'),
      ),
    ).toBe(true);
    expect(
      res.violations.some(
        (v) => v.checkName === 'clause-contract' && v.cardNameOrRule.includes('Missing Payment Prompt'),
      ),
    ).toBe(true);
  });
});
