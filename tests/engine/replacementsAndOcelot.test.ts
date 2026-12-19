import { describe, expect, it } from 'vitest';
import {
  createBloodMoon,
  createOcelotPride,
  createRestInPeace,
  createWinotaJoinerOfForces,
} from '../../src/data/cardPrimitives';
import { evaluateAllCharacteristics } from '../../src/engine/layers';
import { dispatchAction, passPriority } from '../../src/engine/priority';
import { createCardObject, createInitialGameState } from '../../src/engine/state';
import { advanceStep, advanceTurn } from '../../src/engine/turn';
import {
  ActionType,
  CardType,
  Color,
  EventType,
  TurnPhase,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type DeckCardEntry,
  type GameState,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';

function makeBasicCreature(name: string, subtypes: readonly string[] = ['Soldier']): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 2,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: [...subtypes],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: 2,
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

function makeNonbasicLand(name: string): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 0,
    colors: [Color.Green],
    colorIdentity: [Color.Green],
    supertypes: [],
    cardTypes: [CardType.Land, CardType.Creature],
    subtypes: ['Forest', 'Dryad'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: 1,
    toughness: 1,
    loyalty: null,
    defense: null,
  };
}

function makeDecks(p1Cards: readonly DeckCardEntry[], p2Cards: readonly DeckCardEntry[]): readonly PlayerDeckInput[] {
  const filler: DeckCardEntry = { cardDefId: 'filler', base: makeBasicCreature('Filler') };
  const pad = (cards: readonly DeckCardEntry[]) => [
    ...cards,
    ...Array.from({ length: Math.max(0, 15 - cards.length) }, (_, i) => ({
      ...filler,
      cardDefId: `filler_${i}`,
    })),
  ];
  return [
    { playerId: 'p1', name: 'P1', commanders: [], library: pad(p1Cards) },
    { playerId: 'p2', name: 'P2', commanders: [], library: pad(p2Cards) },
  ];
}

describe('CR 614 Replacement Effects & Ocelot Pride / Blood Moon / Winota', () => {
  it('Rest in Peace redirects dying creatures to Exile instead of Graveyard and emits ReplacementApplied', () => {
    const ripEntry: DeckCardEntry = { cardDefId: 'rip', base: createRestInPeace() };
    const bearEntry: DeckCardEntry = { cardDefId: 'bear', base: makeBasicCreature('Grizzly Bear') };
    let state = createInitialGameState(makeDecks([ripEntry], [bearEntry]), 1).state;

    const ripId = Object.values(state.objects).find((o) => o.base.name === 'Rest in Peace')!.id;
    const bearId = Object.values(state.objects).find((o) => o.base.name === 'Grizzly Bear')!.id;

    const mRip = moveObjectToZone(state, ripId, Zone.Battlefield, { controllerId: 'p1' });
    state = mRip.nextState;
    const mBear = moveObjectToZone(state, bearId, Zone.Battlefield, { controllerId: 'p2' });
    state = mBear.nextState;

    // Attempting to move Grizzly Bear from Battlefield -> Graveyard must be replaced with Exile
    const died = moveObjectToZone(state, mBear.newObjectId, Zone.Graveyard);
    state = died.nextState;

    expect(state.objects[died.newObjectId]?.zone).toBe(Zone.Exile);
    expect(state.exile).toContain(died.newObjectId);
    expect(state.players.p2!.graveyard).not.toContain(died.newObjectId);
    expect(died.events.some((e) => e.type === EventType.ReplacementApplied)).toBe(true);
    expect(died.events.some((e) => e.type === EventType.Died)).toBe(false);

    // Once Rest in Peace leaves the battlefield, creatures die normally to Graveyard
    const removeRip = moveObjectToZone(state, mRip.newObjectId, Zone.Exile);
    state = removeRip.nextState;
    const fillerId = state.players.p2!.hand[0]!;
    const mFiller = moveObjectToZone(state, fillerId, Zone.Battlefield, { controllerId: 'p2' });
    state = mFiller.nextState;
    const normalDie = moveObjectToZone(state, mFiller.newObjectId, Zone.Graveyard);
    expect(normalDie.nextState.objects[normalDie.newObjectId]?.zone).toBe(Zone.Graveyard);
    expect(normalDie.events.some((e) => e.type === EventType.Died)).toBe(true);
  });

  it('Ocelot Pride triggers at controller EndStep iff lifeGainedThisTurn > 0 and creates a 1/1 Cat token', () => {
    const ocelotEntry: DeckCardEntry = { cardDefId: 'ocelot', base: createOcelotPride() };
    let state = createInitialGameState(makeDecks([ocelotEntry], []), 2).state;

    const ocelotId = Object.values(state.objects).find((o) => o.base.name === 'Ocelot Pride')!.id;
    const mOcelot = moveObjectToZone(state, ocelotId, Zone.Battlefield, { controllerId: 'p1' });
    state = {
      ...mOcelot.nextState,
      step: TurnStep.Main2,
      phase: TurnPhase.PostcombatMain,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      passedPriorityPlayerIds: [],
      players: {
        ...mOcelot.nextState.players,
        p1: { ...mOcelot.nextState.players.p1!, lifeGainedThisTurn: 2 },
      },
    };

    // Pass priority from Main2 -> EndStep: Ocelot Pride must trigger and go on the stack
    const p1Pass = passPriority(state, 'p1');
    const p2Pass = passPriority(p1Pass.nextState, 'p2');
    expect(p2Pass.nextState.step).toBe(TurnStep.EndStep);
    expect(p2Pass.nextState.stack).toHaveLength(1);
    expect(p2Pass.nextState.stack[0]?.abilityId).toBe('ocelot_end_step_cat');

    // Resolve the trigger: creates a 1/1 white Cat creature token
    const r1 = passPriority(p2Pass.nextState, 'p1');
    const r2 = passPriority(r1.nextState, 'p2');
    const cats = r2.nextState.battlefield
      .map((id) => r2.nextState.objects[id]!)
      .filter((o) => o.isToken && o.base.name === 'Cat');
    expect(cats).toHaveLength(1);
    expect(cats[0]?.base.power).toBe(1);
    expect(cats[0]?.base.toughness).toBe(1);

    // Advance to next turn: lifeGainedThisTurn resets to 0; entering p1's EndStep with 0 life gained must NOT trigger
    const nextTurn = advanceTurn(r2.nextState).nextState;
    expect(nextTurn.players.p1?.lifeGainedThisTurn).toBe(0);
    const p1NextTurn: GameState = {
      ...nextTurn,
      activePlayerId: 'p1',
      step: TurnStep.Main2,
      phase: TurnPhase.PostcombatMain,
      priorityPlayerId: 'p1',
      passedPriorityPlayerIds: [],
    };
    const q1 = passPriority(p1NextTurn, 'p1');
    const q2 = passPriority(q1.nextState, 'p2');
    expect(q2.nextState.step).toBe(TurnStep.EndStep);
    expect(q2.nextState.stack).toHaveLength(0);
  });

  it('Blood Moon applies Layer 4 Mountain override to nonbasic lands on ETB and cleans up on LTB', () => {
    const bmEntry: DeckCardEntry = { cardDefId: 'bm', base: createBloodMoon() };
    const arborEntry: DeckCardEntry = { cardDefId: 'arbor', base: makeNonbasicLand('Dryad Arbor') };
    let state = createInitialGameState(makeDecks([bmEntry], [arborEntry]), 3).state;

    const bmId = Object.values(state.objects).find((o) => o.base.name === 'Blood Moon')!.id;
    const arborId = Object.values(state.objects).find((o) => o.base.name === 'Dryad Arbor')!.id;

    const mArbor = moveObjectToZone(state, arborId, Zone.Battlefield, { controllerId: 'p2' });
    state = mArbor.nextState;
    const mBm = moveObjectToZone(state, bmId, Zone.Battlefield, { controllerId: 'p1' });
    state = evaluateAllCharacteristics(mBm.nextState);

    expect(state.objects[mArbor.newObjectId]?.computed?.effective.subtypes).toEqual(['Mountain']);

    // Removing Blood Moon removes its WhileOnBattlefield continuous effect
    const removeBm = moveObjectToZone(state, mBm.newObjectId, Zone.Graveyard);
    state = evaluateAllCharacteristics(removeBm.nextState);
    expect(state.objects[mArbor.newObjectId]?.computed?.effective.subtypes).toEqual(['Forest', 'Dryad']);
  });

  it('Winota triggers once when a non-Human attacks and does not trigger when only Humans attack', () => {
    const winotaEntry: DeckCardEntry = { cardDefId: 'winota', base: createWinotaJoinerOfForces() };
    const dogEntry: DeckCardEntry = { cardDefId: 'dog', base: makeBasicCreature('Watchdog', ['Dog']) };
    const humanEntry: DeckCardEntry = { cardDefId: 'human', base: makeBasicCreature('Knight', ['Human']) };
    let state = createInitialGameState(makeDecks([winotaEntry, dogEntry, humanEntry], []), 4).state;

    const findByName = (s: GameState, name: string) =>
      Object.values(s.objects).find((o) => o.base.name === name)!.id;

    const mW = moveObjectToZone(state, findByName(state, 'Winota, Joiner of Forces'), Zone.Battlefield, { controllerId: 'p1' });
    state = mW.nextState;
    const mDog = moveObjectToZone(state, findByName(state, 'Watchdog'), Zone.Battlefield, { controllerId: 'p1' });
    state = mDog.nextState;
    const mHum = moveObjectToZone(state, findByName(state, 'Knight'), Zone.Battlefield, { controllerId: 'p1' });
    state = mHum.nextState;

    // Clear summoning sickness & move to DeclareAttackers
    state = {
      ...state,
      step: TurnStep.BeginningOfCombat,
      phase: TurnPhase.Combat,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      objects: {
        ...state.objects,
        [mDog.newObjectId]: { ...state.objects[mDog.newObjectId]!, summoningSick: false },
        [mHum.newObjectId]: { ...state.objects[mHum.newObjectId]!, summoningSick: false },
      },
    };
    state = advanceStep(state).nextState;

    // Attack with Human only -> Winota does NOT trigger
    const humanAttack = dispatchAction(state, {
      type: ActionType.DeclareAttackers,
      playerId: 'p1',
      declarations: [{ attackerId: mHum.newObjectId, defender: { kind: 'PLAYER', id: 'p2' } }],
    });
    expect(humanAttack.errors).toEqual([]);
    expect(humanAttack.nextState.stack).toHaveLength(0);

    // Attack with Dog (non-Human) -> Winota triggers ONCE
    const dogAttack = dispatchAction(state, {
      type: ActionType.DeclareAttackers,
      playerId: 'p1',
      declarations: [{ attackerId: mDog.newObjectId, defender: { kind: 'PLAYER', id: 'p2' } }],
    });
    expect(dogAttack.errors).toEqual([]);
    expect(dogAttack.nextState.stack).toHaveLength(1);
    expect(dogAttack.nextState.stack[0]?.abilityId).toBe('winota_nonhuman_attack');

    // Place a Human creature on top of p1's library, then resolve Winota's trigger
    const humanInLibEntry = makeBasicCreature('Recruiter Human', ['Human']);
    const topHumanId = 'obj_winota_test_human';
    const preResolve: GameState = {
      ...dogAttack.nextState,
      objects: {
        ...dogAttack.nextState.objects,
        [topHumanId]: createCardObject({
          id: topHumanId,
          cardInstanceKey: 'winota_top_human',
          cardDefId: 'def_recruiter_human',
          ownerId: 'p1',
          zone: Zone.Library,
          base: humanInLibEntry,
          timestamp: 999,
        }),
      },
      players: {
        ...dogAttack.nextState.players,
        p1: {
          ...dogAttack.nextState.players.p1!,
          library: [topHumanId, ...dogAttack.nextState.players.p1!.library],
        },
      },
    };
    const p1Pass = dispatchAction(preResolve, { type: ActionType.PassPriority, playerId: 'p1' });
    const p2Pass = dispatchAction(p1Pass.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    expect(p2Pass.errors).toEqual([]);
    const finalState = evaluateAllCharacteristics(p2Pass.nextState);
    const putHumanId = finalState.battlefield.find(
      (id) => finalState.objects[id]?.base.name === 'Recruiter Human',
    );
    expect(putHumanId).toBeDefined();
    expect(finalState.objects[putHumanId!]?.tapped).toBe(true);
    expect(finalState.combat?.attackers.some((a) => a.attackerId === putHumanId)).toBe(true);
    expect(finalState.objects[putHumanId!]?.computed?.effective.keywords).toContain('INDESTRUCTIBLE');
  });
});
