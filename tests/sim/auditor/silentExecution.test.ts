import { describe, expect, it } from 'vitest';
import { addManaToPool, parseManaCost } from '../../../src/engine/mana';
import { dispatchAction } from '../../../src/engine/priority';
import { pushStackItem, resolveTopOfStack } from '../../../src/engine/stack';
import { createInitialGameState } from '../../../src/engine/state';
import {
  AbilityKind,
  ActionType,
  ActivationTiming,
  CardType,
  Color,
  EffectPrimitiveKind,
  EventType,
  ManaType,
  StackItemKind,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type GameState,
  type PlayerDeckInput,
} from '../../../src/engine/types';
import { moveObjectToZone } from '../../../src/engine/zones';
import { createAuditLedger } from './ledger';
import { auditWithRulesOracle } from './rulesOracle';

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

function makeBrokenSimicGrowthChamber(): CardCharacteristics {
  return {
    name: 'Simic Growth Chamber',
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [Color.Green, Color.Blue],
    supertypes: [],
    cardTypes: [CardType.Land],
    subtypes: [],
    oracleText:
      "This land enters tapped.\nWhen this land enters, return a land you control to its owner's hand.\n{T}: Add {G}{U}.",
    abilities: [
      {
        id: 'sgc_etb_broken',
        kind: AbilityKind.Triggered,
        text: "When this land enters, return a land you control to its owner's hand.",
        condition: { eventType: EventType.EntersBattlefield, triggerOnSelfOnly: true },
        targetSpecs: [],
        effects: [{ kind: EffectPrimitiveKind.NoOp }],
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function makeBrokenGuideOfSouls(): CardCharacteristics {
  return {
    name: 'Guide of Souls',
    manaCost: parseManaCost('{W}'),
    manaValue: 1,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Human', 'Cleric'],
    oracleText: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
    abilities: [
      {
        id: 'guide_etb_broken',
        kind: AbilityKind.Triggered,
        text: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
        condition: {
          eventType: EventType.EntersBattlefield,
          controllerRelation: 'SELF',
          sourceFilter: {
            zones: [Zone.Battlefield],
            cardTypes: [CardType.Creature],
            controllerRelation: 'SELF',
            excludeSource: true,
          },
        },
        targetSpecs: [],
        // Drops GainLife(1) and only grants {E}
        effects: [{ kind: EffectPrimitiveKind.GainEnergy, recipient: { kind: 'CONTROLLER' }, amount: 1 }],
      },
    ],
    keywords: [],
    power: 1,
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

function makeBrokenGalvanicDischarge(): CardCharacteristics {
  return {
    name: 'Galvanic Discharge',
    manaCost: parseManaCost('{R}'),
    manaValue: 1,
    colors: [Color.Red],
    colorIdentity: [Color.Red],
    supertypes: [],
    cardTypes: [CardType.Instant],
    subtypes: [],
    oracleText:
      'Choose target creature or planeswalker. You get {E}{E}{E}, then you may pay any amount of {E}. Galvanic Discharge deals that much damage to that permanent.',
    abilities: [
      {
        id: 'galvanic_broken',
        kind: AbilityKind.Spell,
        text: 'Choose target creature or planeswalker. You get {E}{E}{E}, then you may pay any amount of {E}. Galvanic Discharge deals that much damage to that permanent.',
        // Drops targetSpecs and OptionalPayEnergy, only adds {E}{E}{E}
        targetSpecs: [],
        effects: [{ kind: EffectPrimitiveKind.GainEnergy, recipient: { kind: 'CONTROLLER' }, amount: 3 }],
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function runAndRecord(
  ledger: ReturnType<typeof createAuditLedger>,
  state: GameState,
  action: Parameters<typeof dispatchAction>[1],
): GameState {
  ledger.recordAction(state, action);
  const res = dispatchAction(state, action);
  expect(res.errors).toEqual([]);
  ledger.recordEvents(res.nextState, res.events);
  return res.nextState;
}

describe('Silent Partial Execution via Real Engine + Ledger + RulesOracle', () => {
  it('1. Simic Growth Chamber (mandatory ETB bounce resolves as NoOp without bounce/prompt)', () => {
    const sgc = makeBrokenSimicGrowthChamber();
    const decks: PlayerDeckInput[] = [
      {
        playerId: 'p1',
        name: 'P1',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `sgc_${i}`, base: sgc })),
      },
      {
        playerId: 'p2',
        name: 'P2',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `p2_${i}`, base: sgc })),
      },
    ];
    let state = createInitialGameState(decks, 1).state;
    const sgcId = [...state.players.p1!.hand, ...state.players.p1!.library].find(
      (id) => state.objects[id]?.base.name === 'Simic Growth Chamber',
    )!;
    const moved =
      state.objects[sgcId]?.zone === Zone.Hand
        ? { nextState: state, newObjectId: sgcId }
        : moveObjectToZone(state, sgcId, Zone.Hand);
    state = { ...moved.nextState, step: TurnStep.Main1, activePlayerId: 'p1', priorityPlayerId: 'p1' };

    const ledger = createAuditLedger();
    state = runAndRecord(ledger, state, {
      type: ActionType.PlayLand,
      playerId: 'p1',
      objectId: moved.newObjectId,
    });
    state = runAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p1' });
    state = runAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p2' });

    const res = auditWithRulesOracle(ledger, 1);
    expect(res.violations.some((v) => v.checkName === 'clause-contract')).toBe(true);
  });

  it('2. Guide of Souls (compound trigger grants {E} without +1 life)', () => {
    const guide = makeBrokenGuideOfSouls();
    const bear = makeBear();
    const decks: PlayerDeckInput[] = [
      {
        playerId: 'p1',
        name: 'P1',
        commanders: [],
        library: [
          { cardDefId: 'guide_0', base: guide },
          ...Array.from({ length: 9 }, (_, i) => ({ cardDefId: `bear_${i}`, base: bear })),
        ],
      },
      {
        playerId: 'p2',
        name: 'P2',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `p2_${i}`, base: bear })),
      },
    ];
    let state = createInitialGameState(decks, 2).state;
    const guideId = [...state.players.p1!.hand, ...state.players.p1!.library].find(
      (id) => state.objects[id]?.base.name === 'Guide of Souls',
    )!;
    state = moveObjectToZone(state, guideId, Zone.Battlefield, { controllerId: 'p1' }).nextState;
    const bearId = [...state.players.p1!.hand, ...state.players.p1!.library].find(
      (id) => state.objects[id]?.base.name === 'Grizzly Bears',
    )!;
    const bearHand =
      state.objects[bearId]?.zone === Zone.Hand
        ? { nextState: state, newObjectId: bearId }
        : moveObjectToZone(state, bearId, Zone.Hand);
    state = {
      ...bearHand.nextState,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      players: {
        ...bearHand.nextState.players,
        p1: {
          ...bearHand.nextState.players.p1!,
          manaPool: addManaToPool(bearHand.nextState.players.p1!.manaPool, {
            [ManaType.Green]: 1,
            [ManaType.Colorless]: 1,
          }),
        },
      },
    };

    const ledger = createAuditLedger();
    state = runAndRecord(ledger, state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: bearHand.newObjectId,
      fromZone: Zone.Hand,
    });
    state = runAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p1' });
    state = runAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p2' });
    state = runAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p1' });
    state = runAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p2' });

    const res = auditWithRulesOracle(ledger, 2);
    expect(res.violations.some((v) => v.checkName === 'clause-contract')).toBe(true);
  });

  it('3. Galvanic Discharge (legal target present, adds {E}{E}{E} without target or payment prompt)', () => {
    const galvanic = makeBrokenGalvanicDischarge();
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
    let state = createInitialGameState(decks, 3).state;
    const gId = [...state.players.p1!.hand, ...state.players.p1!.library].find(
      (id) => state.objects[id]?.base.name === 'Galvanic Discharge',
    )!;
    const gHand =
      state.objects[gId]?.zone === Zone.Hand
        ? { nextState: state, newObjectId: gId }
        : moveObjectToZone(state, gId, Zone.Hand);
    state = gHand.nextState;
    const bId = [...state.players.p2!.hand, ...state.players.p2!.library].find(
      (id) => state.objects[id]?.base.name === 'Grizzly Bears',
    )!;
    state = moveObjectToZone(state, bId, Zone.Battlefield, { controllerId: 'p2' }).nextState;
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

    const ledger = createAuditLedger();
    state = runAndRecord(ledger, state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: gHand.newObjectId,
      fromZone: Zone.Hand,
    });
    state = runAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p1' });
    state = runAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p2' });

    const res = auditWithRulesOracle(ledger, 3);
    expect(res.violations.some((v) => v.checkName === 'clause-contract')).toBe(true);
  });

  it('4. Saga & active DFC backFace retain oracleText/abilityId/targetSelection and deduplicate semanticJudge by hash+delta', () => {
    const saga: CardCharacteristics = {
      name: 'Fable of the Mirror-Breaker',
      manaCost: parseManaCost('{2}{R}'),
      manaValue: 3,
      colors: [Color.Red],
      colorIdentity: [Color.Red],
      supertypes: [],
      cardTypes: [CardType.Enchantment],
      subtypes: ['Saga'],
      oracleText: 'I — Create a 2/2 red Goblin Shaman creature token.',
      abilities: [
        {
          id: 'saga_ch1',
          kind: AbilityKind.Triggered,
          text: 'I — Create a 2/2 red Goblin Shaman creature token.',
          condition: { eventType: EventType.CounterAdded },
          targetSpecs: [{ id: 't_p', allowedKinds: ['PLAYER'], minTargets: 1, maxTargets: 1 }],
          effects: [{ kind: EffectPrimitiveKind.NoOp }],
        },
      ],
      keywords: [],
      power: null,
      toughness: null,
      loyalty: null,
      defense: null,
    };
    const dfcFront: CardCharacteristics = {
      name: 'Ajani, Nacatl Pariah',
      manaCost: parseManaCost('{1}{W}'),
      manaValue: 2,
      colors: [Color.White],
      colorIdentity: [Color.White, Color.Red],
      supertypes: [],
      cardTypes: [CardType.Creature],
      subtypes: ['Cat'],
      oracleText: 'Front face text.',
      abilities: [],
      keywords: [],
      power: 1,
      toughness: 2,
      loyalty: null,
      defense: null,
    };
    const dfcBack: CardCharacteristics = {
      name: 'Ajani, Nacatl Avenger',
      manaCost: null,
      manaValue: 2,
      colors: [Color.Red, Color.White],
      colorIdentity: [Color.White, Color.Red],
      supertypes: [],
      cardTypes: [CardType.Planeswalker],
      subtypes: ['Ajani'],
      oracleText: '0: Create a 2/1 white Cat Warrior creature token.',
      abilities: [
        {
          id: 'ajani_back_0',
          kind: AbilityKind.Activated,
          text: '0: Create a 2/1 white Cat Warrior creature token.',
          costs: [],
          timing: ActivationTiming.SorcerySpeed,
          targetSpecs: [],
          effects: [{ kind: EffectPrimitiveKind.NoOp }],
        },
      ],
      keywords: [],
      power: null,
      toughness: null,
      loyalty: 3,
      defense: null,
    };

    const decks: PlayerDeckInput[] = [
      {
        playerId: 'p1',
        name: 'P1',
        commanders: [],
        library: [
          { cardDefId: 'saga_1', base: saga },
          { cardDefId: 'dfc_1', base: dfcFront, backFace: dfcBack },
          ...Array.from({ length: 8 }, (_, i) => ({ cardDefId: `b_${i}`, base: makeBear() })),
        ],
      },
      {
        playerId: 'p2',
        name: 'P2',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `p2_${i}`, base: makeBear() })),
      },
    ];

    let state = createInitialGameState(decks, 4).state;
    const sagaLib = [...state.players.p1!.hand, ...state.players.p1!.library].find(
      (id) => state.objects[id]?.base.name === 'Fable of the Mirror-Breaker',
    )!;
    const sagaBf = moveObjectToZone(state, sagaLib, Zone.Battlefield, { controllerId: 'p1' });
    state = sagaBf.nextState;

    const dfcLib = [...state.players.p1!.hand, ...state.players.p1!.library].find(
      (id) => state.objects[id]?.base.name === 'Ajani, Nacatl Pariah',
    )!;
    const dfcBf = moveObjectToZone(state, dfcLib, Zone.Battlefield, { controllerId: 'p1' });
    state = {
      ...dfcBf.nextState,
      objects: {
        ...dfcBf.nextState.objects,
        [dfcBf.newObjectId]: {
          ...dfcBf.nextState.objects[dfcBf.newObjectId]!,
          isTransformed: true,
        },
      },
    };

    const ledger = createAuditLedger();
    // Push & resolve Saga chapter trigger twice (same oracleText + zero-delta -> judge called once)
    for (let k = 0; k < 2; k += 1) {
      const pushed = pushStackItem(state, {
        id: `stk_saga_${k}`,
        kind: StackItemKind.TriggeredAbility,
        sourceId: sagaBf.newObjectId,
        abilityId: 'saga_ch1',
        controllerId: 'p1',
        ownerId: 'p1',
        name: 'Fable of the Mirror-Breaker chapter I',
        chosenModes: [],
        xValue: 0,
        targets: [{ kind: 'PLAYER', id: 'p2' }],
        targetSpecs: [{ id: 't_p', allowedKinds: ['PLAYER'], minTargets: 1, maxTargets: 1 }],
        effects: [{ kind: EffectPrimitiveKind.NoOp }],
        isCopy: false,
        timestamp: 100 + k,
      });
      state = pushed.nextState;
      ledger.recordEvents(state, pushed.events);

      const resolved = resolveTopOfStack(state);
      state = resolved.nextState;
      ledger.recordEvents(state, resolved.events);
    }

    // Push & resolve transformed DFC back-face loyalty ability
    const pushedDfc = pushStackItem(state, {
      id: 'stk_dfc_back',
      kind: StackItemKind.ActivatedAbility,
      sourceId: dfcBf.newObjectId,
      abilityId: 'ajani_back_0',
      controllerId: 'p1',
      ownerId: 'p1',
      name: 'Ajani, Nacatl Avenger +0',
      chosenModes: [],
      xValue: 0,
      targets: [],
      targetSpecs: [],
      effects: [{ kind: EffectPrimitiveKind.NoOp }],
      isCopy: false,
      timestamp: 200,
    });
    state = pushedDfc.nextState;
    ledger.recordEvents(state, pushedDfc.events);
    const resolvedDfc = resolveTopOfStack(state);
    state = resolvedDfc.nextState;
    ledger.recordEvents(state, resolvedDfc.events);

    const resolveEntries = ledger.getEntries().filter((e) => e.kind === 'STACK_RESOLVE');
    expect(resolveEntries[0]?.payload.abilityId).toBe('saga_ch1');
    expect(resolveEntries[0]?.targetSelection?.targetIds).toEqual(['p2']);
    expect(resolveEntries[2]?.payload.abilityId).toBe('ajani_back_0');
    expect(resolveEntries[2]?.payload.oracleText).toBe('0: Create a 2/1 white Cat Warrior creature token.');

    let judgeCalls = 0;
    const judgeCache = new Map();
    const res = auditWithRulesOracle(ledger, 4, {
      judgeCache,
      semanticJudge: (input) => {
        judgeCalls += 1;
        return {
          ok: false,
          droppedClause: input.oracleText,
          reason: `Judge caught ${input.cardName}`,
        };
      },
    });
    // 3 resolutions, but Saga resolved twice with identical oracleTextHash + deltaSignature -> only 2 judge calls
    expect(judgeCalls).toBe(2);
    expect(res.violations.some((v) => v.cardNameOrRule.includes('zero-delta-noop'))).toBe(true);
    expect(res.violations.some((v) => v.cardNameOrRule.includes('semantic-judge'))).toBe(true);
  });
});
