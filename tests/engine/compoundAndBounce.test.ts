import { describe, expect, it } from 'vitest';
import { createGuideOfSouls, createSimicGrowthChamber } from '../../src/data/cardPrimitives';
import { getLegalActions } from '../../src/engine/legalActions';
import { addManaToPool, parseManaCost } from '../../src/engine/mana';
import { dispatchAction } from '../../src/engine/priority';
import { createInitialGameState } from '../../src/engine/state';
import {
  AbilityKind,
  ActionType,
  CardType,
  Color,
  EffectPrimitiveKind,
  EventType,
  ManaType,
  PendingChoiceKind,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';
import { createAuditLedger } from '../sim/auditor/ledger';
import { auditWithRulesOracle } from '../sim/auditor/rulesOracle';

function makeBear(): CardCharacteristics {
  return {
    name: 'Grizzly Bears',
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
}

function makeBasicForest(): CardCharacteristics {
  return {
    name: 'Forest',
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [Color.Green],
    supertypes: [],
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

describe('Guide of Souls, Simic Growth Chamber, and Compound Clause-Contract Auditor', () => {
  it('Guide of Souls grants BOTH 1 life and 1 {E} when another creature you control enters', () => {
    const guide = createGuideOfSouls();
    const bear = makeBear();
    const decks: PlayerDeckInput[] = [
      {
        playerId: 'p1',
        name: 'P1',
        commanders: [],
        library: [
          { cardDefId: 'guide_1', base: guide },
          ...Array.from({ length: 9 }, (_, i) => ({ cardDefId: `bear_${i}`, base: bear })),
        ],
      },
      {
        playerId: 'p2',
        name: 'P2',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `p2_bear_${i}`, base: bear })),
      },
    ];
    let state = createInitialGameState(decks, 101).state;
    const guideLibId = [...state.players.p1!.hand, ...state.players.p1!.library].find(
      (id) => state.objects[id]?.base.name === 'Guide of Souls',
    )!;
    const guideInBf = moveObjectToZone(state, guideLibId, Zone.Battlefield, {
      controllerId: 'p1',
    });
    state = guideInBf.nextState;

    const bearLibId = [...state.players.p1!.hand, ...state.players.p1!.library].find(
      (id) => state.objects[id]?.base.name === 'Grizzly Bears',
    )!;
    const bearInHand = moveObjectToZone(state, bearLibId, Zone.Hand);
    state = bearInHand.nextState;
    const bearHandId = bearInHand.newObjectId;

    state = {
      ...state,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      players: {
        ...state.players,
        p1: {
          ...state.players.p1!,
          life: 20,
          manaPool: addManaToPool(state.players.p1!.manaPool, {
            [ManaType.Green]: 1,
            [ManaType.Colorless]: 1,
          }),
        },
      },
    };

    const castRes = dispatchAction(state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: bearHandId,
      fromZone: Zone.Hand,
    });
    expect(castRes.errors).toEqual([]);
    const p1Pass = dispatchAction(castRes.nextState, { type: ActionType.PassPriority, playerId: 'p1' });
    const p2Pass = dispatchAction(p1Pass.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    expect(p2Pass.errors).toEqual([]);
    expect(p2Pass.nextState.stack.length).toBe(1);

    // Guide of Souls ETB trigger is now on stack; pass priority to resolve it
    const p1PassTrg = dispatchAction(p2Pass.nextState, { type: ActionType.PassPriority, playerId: 'p1' });
    const p2PassTrg = dispatchAction(p1PassTrg.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    expect(p2PassTrg.errors).toEqual([]);

    expect(p2PassTrg.nextState.players.p1!.life).toBe(21);
    expect(p2PassTrg.nextState.players.p1!.energyCounters).toBe(1);
    expect(p2PassTrg.nextState.players.p1!.lifeGainedThisTurn).toBe(1);
  });

  it('Simic Growth Chamber enters tapped, bounces itself if only land ("a"), and prompts when 2+ lands exist', () => {
    const sgc = createSimicGrowthChamber();
    const forest = makeBasicForest();
    const decks: PlayerDeckInput[] = [
      {
        playerId: 'p1',
        name: 'P1',
        commanders: [],
        library: [
          { cardDefId: 'sgc_1', base: sgc },
          { cardDefId: 'forest_1', base: forest },
          ...Array.from({ length: 8 }, (_, i) => ({ cardDefId: `f_${i}`, base: forest })),
        ],
      },
      {
        playerId: 'p2',
        name: 'P2',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `p2_f_${i}`, base: forest })),
      },
    ];

    // Case A: Simic Growth Chamber is the ONLY land ("a" self-eligible fallback) -> bounces itself
    let stateA = createInitialGameState(decks, 202).state;
    const sgcLibIdA = [...stateA.players.p1!.hand, ...stateA.players.p1!.library].find(
      (id) => stateA.objects[id]?.base.name === 'Simic Growth Chamber',
    )!;
    const sgcHandA =
      stateA.objects[sgcLibIdA]?.zone === Zone.Hand
        ? { nextState: stateA, newObjectId: sgcLibIdA }
        : moveObjectToZone(stateA, sgcLibIdA, Zone.Hand);
    stateA = {
      ...sgcHandA.nextState,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
    };
    const playA = dispatchAction(stateA, {
      type: ActionType.PlayLand,
      playerId: 'p1',
      objectId: sgcHandA.newObjectId,
    });
    expect(playA.errors).toEqual([]);
    const sgcBfIdA = playA.nextState.battlefield.find(
      (id) => playA.nextState.objects[id]?.base.name === 'Simic Growth Chamber',
    );
    expect(sgcBfIdA).toBeDefined();
    expect(playA.nextState.objects[sgcBfIdA!]?.tapped).toBe(true);
    const resA1 = dispatchAction(playA.nextState, { type: ActionType.PassPriority, playerId: 'p1' });
    const resA2 = dispatchAction(resA1.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    expect(resA2.nextState.pendingChoice).toBeNull();
    expect(
      resA2.nextState.players.p1!.hand.some(
        (id) => resA2.nextState.objects[id]?.base.name === 'Simic Growth Chamber',
      ),
    ).toBe(true);

    // Case B: Forest already on battlefield -> prompts ChoosePermanentToBounce and returns Forest
    let stateB = createInitialGameState(decks, 203).state;
    const sgcLibIdB = [...stateB.players.p1!.hand, ...stateB.players.p1!.library].find(
      (id) => stateB.objects[id]?.base.name === 'Simic Growth Chamber',
    )!;
    const sgcHandB =
      stateB.objects[sgcLibIdB]?.zone === Zone.Hand
        ? { nextState: stateB, newObjectId: sgcLibIdB }
        : moveObjectToZone(stateB, sgcLibIdB, Zone.Hand);
    stateB = sgcHandB.nextState;
    const forestLibIdB = [...stateB.players.p1!.hand, ...stateB.players.p1!.library].find(
      (id) => stateB.objects[id]?.base.name === 'Forest',
    )!;
    const forestBfB = moveObjectToZone(stateB, forestLibIdB, Zone.Battlefield, {
      controllerId: 'p1',
    });
    stateB = {
      ...forestBfB.nextState,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
    };
    const playB = dispatchAction(stateB, {
      type: ActionType.PlayLand,
      playerId: 'p1',
      objectId: sgcHandB.newObjectId,
    });
    const resB1 = dispatchAction(playB.nextState, { type: ActionType.PassPriority, playerId: 'p1' });
    const resB2 = dispatchAction(resB1.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    expect(resB2.nextState.pendingChoice?.kind).toBe(PendingChoiceKind.ChoosePermanentToBounce);

    const bounceChoices = getLegalActions(resB2.nextState, 'p1').filter(
      (a) => a.action.type === ActionType.ChoosePermanentToBounce,
    );
    expect(bounceChoices.length).toBe(2);

    const pickForest = dispatchAction(resB2.nextState, {
      type: ActionType.ChoosePermanentToBounce,
      playerId: 'p1',
      objectId: forestBfB.newObjectId,
    });
    expect(pickForest.errors).toEqual([]);
    expect(pickForest.nextState.pendingChoice).toBeNull();
    expect(
      pickForest.nextState.players.p1!.hand.some(
        (id) => pickForest.nextState.objects[id]?.base.name === 'Forest',
      ),
    ).toBe(true);
    expect(
      pickForest.nextState.battlefield.some(
        (id) => pickForest.nextState.objects[id]?.base.name === 'Simic Growth Chamber',
      ),
    ).toBe(true);
  });

  it('"another" land bounce excludes source when another land is absent', () => {
    const bounceAnother: CardCharacteristics = {
      ...createSimicGrowthChamber(),
      name: 'Other Bounce Land',
      oracleText: "This land enters tapped.\nWhen this land enters, return another land you control to its owner's hand.",
      abilities: [
        {
          id: 'other_bounce',
          kind: AbilityKind.Triggered,
          text: "When this land enters, return another land you control to its owner's hand.",
          condition: { eventType: EventType.EntersBattlefield, triggerOnSelfOnly: true },
          targetSpecs: [],
          effects: [
            {
              kind: EffectPrimitiveKind.ChooseAndReturnToHand,
              sourceName: 'Other Bounce Land',
              filter: {
                zones: [Zone.Battlefield],
                cardTypes: [CardType.Land],
                controllerRelation: 'SELF',
                excludeSource: true,
              },
            },
          ],
        },
      ],
    };
    const decks: PlayerDeckInput[] = [
      {
        playerId: 'p1',
        name: 'P1',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `ob_${i}`, base: bounceAnother })),
      },
      {
        playerId: 'p2',
        name: 'P2',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `p2_ob_${i}`, base: bounceAnother })),
      },
    ];
    let state = createInitialGameState(decks, 204).state;
    const handCard = moveObjectToZone(state, state.players.p1!.library[0]!, Zone.Hand);
    state = { ...handCard.nextState, step: TurnStep.Main1, activePlayerId: 'p1', priorityPlayerId: 'p1' };
    const play = dispatchAction(state, {
      type: ActionType.PlayLand,
      playerId: 'p1',
      objectId: handCard.newObjectId,
    });
    const r1 = dispatchAction(play.nextState, { type: ActionType.PassPriority, playerId: 'p1' });
    const r2 = dispatchAction(r1.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    expect(r2.nextState.pendingChoice).toBeNull();
    expect(
      r2.nextState.battlefield.some(
        (id) => r2.nextState.objects[id]?.base.name === 'Other Bounce Land',
      ),
    ).toBe(true);
  });

  it('clause-contract auditor catches partial compound execution (energy without life, and missing bounce)', () => {
    const guide = createGuideOfSouls();
    const sgc = createSimicGrowthChamber();
    const decks: PlayerDeckInput[] = [
      {
        playerId: 'p1',
        name: 'P1',
        commanders: [],
        library: [
          { cardDefId: 'guide', base: guide },
          { cardDefId: 'sgc', base: sgc },
          ...Array.from({ length: 8 }, (_, i) => ({ cardDefId: `f_${i}`, base: makeBasicForest() })),
        ],
      },
      {
        playerId: 'p2',
        name: 'P2',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `p2_${i}`, base: makeBasicForest() })),
      },
    ];
    let state = createInitialGameState(decks, 303).state;
    const guideBf = moveObjectToZone(state, state.players.p1!.library[0]!, Zone.Battlefield, {
      controllerId: 'p1',
    });
    state = guideBf.nextState;
    const sgcBf = moveObjectToZone(state, state.players.p1!.library[0]!, Zone.Battlefield, {
      controllerId: 'p1',
    });
    state = { ...sgcBf.nextState, pendingChoice: null };

    const ledger = createAuditLedger();
    // Simulate Guide of Souls resolving with CounterAdded(ENERGY) ONLY (no LifeChanged!)
    ledger.recordEvents(state, [
      {
        id: 'ev_e1',
        type: EventType.CounterAdded,
        playerId: 'p1',
        sourceId: guideBf.newObjectId,
        amount: 1,
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 10,
        details: { counterType: 'ENERGY' },
      },
      {
        id: 'ev_res1',
        type: EventType.StackItemResolved,
        playerId: 'p1',
        sourceId: guideBf.newObjectId,
        stackItemId: 'stk_guide',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 11,
        details: {
          kind: 'TRIGGERED_ABILITY',
          sourceName: 'Guide of Souls',
          oracleText: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
        },
      },
      // Simulate Simic Growth Chamber trigger resolving with PARTIAL coverage and without bouncing or prompting
      {
        id: 'ev_res2',
        type: EventType.StackItemResolved,
        playerId: 'p1',
        sourceId: sgcBf.newObjectId,
        stackItemId: 'stk_sgc',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 12,
        details: {
          kind: 'TRIGGERED_ABILITY',
          sourceName: 'Simic Growth Chamber',
          oracleText: "When this land enters, return a land you control to its owner's hand.",
          compileCoverage: 'PARTIAL',
          unparsedClauses: ["When ~ enters, return a land you control to its owner's hand."],
        },
      },
    ]);

    const res = auditWithRulesOracle(ledger, 303);
    expect(
      res.violations.some(
        (v) =>
          v.checkName === 'clause-contract' &&
          v.cardNameOrRule.includes('partial-execution') &&
          v.cardNameOrRule.includes('Missing Life Gain'),
      ),
    ).toBe(true);
    expect(
      res.violations.some(
        (v) =>
          v.checkName === 'clause-contract' &&
          v.cardNameOrRule.includes('unhandled-clause') &&
          v.cardNameOrRule.includes('Simic Growth Chamber'),
      ),
    ).toBe(true);
    expect(
      res.violations.some(
        (v) =>
          v.checkName === 'clause-contract' &&
          v.cardNameOrRule.includes('partial-execution') &&
          v.cardNameOrRule.includes('Missing Bounce Choice/Return'),
      ),
    ).toBe(true);
  });
});
