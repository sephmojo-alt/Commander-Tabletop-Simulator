import { describe, expect, it } from 'vitest';
import { createInitialGameState } from '../../src/engine/state';
import {
  CardType,
  Color,
  EventType,
  Zone,
  ZoneVisibility,
  type CardCharacteristics,
  type PlayerDeckInput,
} from '../../src/engine/types';
import {
  ZONE_METADATA,
  canPlayerSeeObject,
  discardCard,
  drawCards,
  millCards,
  moveObjectToZone,
  shuffleLibrary,
} from '../../src/engine/zones';

function makeCreature(name: string): CardCharacteristics {
  return {
    name,
    manaCost: { generic: 1, W: 0, U: 0, B: 0, R: 0, G: 1, C: 0, xCount: 0 },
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

function makeDeck(playerId: string, size = 10): PlayerDeckInput {
  return {
    playerId,
    name: `Player ${playerId}`,
    commanders: [{ cardDefId: `cmd_${playerId}`, base: makeCreature(`Cmd ${playerId}`) }],
    library: Array.from({ length: size }, (_, i) => ({
      cardDefId: `bear_${playerId}_${i}`,
      base: makeCreature(`Bear ${i}`),
    })),
  };
}

describe('P1-04: Zone Transitions, Visibility & Rule 400.7', () => {
  it('assigns a new ObjectId, removes old ObjectId, preserves cardInstanceKey, and bumps globalTimestamp on zone change', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 10);
    const oldId = state.players['p1']!.hand[0]!;
    const oldObj = state.objects[oldId]!;
    const prevTimestamp = state.globalTimestamp;

    const { nextState, newObjectId, events } = moveObjectToZone(state, oldId, Zone.Battlefield);

    expect(newObjectId).not.toBe(oldId);
    expect(nextState.objects[oldId]).toBeUndefined();
    expect(nextState.objects[newObjectId]).toBeDefined();
    expect(nextState.objects[newObjectId]?.cardInstanceKey).toBe(oldObj.cardInstanceKey);
    expect(nextState.objects[newObjectId]?.zone).toBe(Zone.Battlefield);
    expect(nextState.players['p1']!.hand).not.toContain(oldId);
    expect(nextState.battlefield).toContain(newObjectId);
    expect(nextState.globalTimestamp).toBeGreaterThan(prevTimestamp);
    expect(events.map((e) => e.type)).toEqual([EventType.ZoneChanged, EventType.EntersBattlefield]);
    // Input state must remain unmutated
    expect(state.objects[oldId]).toBeDefined();
    expect(state.battlefield).toHaveLength(0);
  });

  it('emits ZONE_CHANGED, LEAVES_BATTLEFIELD, and DIED when moving Battlefield -> Graveyard', () => {
    const { state } = createInitialGameState([makeDeck('p1'), makeDeck('p2')], 11);
    const handId = state.players['p1']!.hand[0]!;
    const entered = moveObjectToZone(state, handId, Zone.Battlefield);

    const killed = moveObjectToZone(entered.nextState, entered.newObjectId, Zone.Graveyard);

    expect(killed.events.map((e) => e.type)).toEqual([
      EventType.ZoneChanged,
      EventType.LeavesBattlefield,
      EventType.Died,
    ]);
    expect(killed.nextState.battlefield).not.toContain(entered.newObjectId);
    expect(killed.nextState.players['p1']!.graveyard[0]).toBe(killed.newObjectId);
  });

  it('sets hasDrawnFromEmptyLibrary when drawing from an empty library without throwing', () => {
    const { state } = createInitialGameState([makeDeck('p1', 7), makeDeck('p2', 7)], 12);
    expect(state.players['p1']!.library).toHaveLength(0);

    const { nextState, events } = drawCards(state, 'p1', 1);

    expect(nextState.players['p1']!.hasDrawnFromEmptyLibrary).toBe(true);
    expect(events).toHaveLength(0);
  });

  it('supports drawCards, millCards, discardCard, and shuffleLibrary (emitting SHUFFLED)', () => {
    const { state } = createInitialGameState([makeDeck('p1', 20), makeDeck('p2', 20)], 13);

    const drawn = drawCards(state, 'p1', 2);
    expect(drawn.nextState.players['p1']!.hand).toHaveLength(9);
    expect(drawn.nextState.players['p1']!.library).toHaveLength(11);
    expect(drawn.events.filter((e) => e.type === EventType.CardDrawn)).toHaveLength(2);

    const milled = millCards(drawn.nextState, 'p1', 2);
    expect(milled.nextState.players['p1']!.graveyard).toHaveLength(2);
    expect(milled.events.filter((e) => e.type === EventType.CardMilled)).toHaveLength(2);

    const cardToDiscard = milled.nextState.players['p1']!.hand[0]!;
    const discarded = discardCard(milled.nextState, 'p1', cardToDiscard);
    expect(discarded.nextState.players['p1']!.hand).toHaveLength(8);
    expect(discarded.events.some((e) => e.type === EventType.CardDiscarded)).toBe(true);

    const prevLib = discarded.nextState.players['p1']!.library;
    const shuffled = shuffleLibrary(discarded.nextState, 'p1');
    expect(shuffled.events.map((e) => e.type)).toEqual([EventType.Shuffled]);
    expect(shuffled.nextState.players['p1']!.library).toHaveLength(prevLib.length);
    expect(shuffled.nextState.players['p1']!.library).not.toEqual(prevLib);
  });

  it('enforces zone visibility rules across Library, Hand, Exile (face-down/up), Battlefield, Graveyard, Command', () => {
    expect(ZONE_METADATA[Zone.Library].defaultVisibility).toBe(ZoneVisibility.Hidden);
    expect(ZONE_METADATA[Zone.Hand].defaultVisibility).toBe(ZoneVisibility.OwnerOnly);

    const { state } = createInitialGameState([makeDeck('p1', 12), makeDeck('p2', 12)], 14);
    const libId = state.players['p1']!.library[0]!;
    const handId = state.players['p1']!.hand[0]!;
    const cmdId = state.command[0]!;

    expect(canPlayerSeeObject(state, libId, 'p1')).toBe(false);
    expect(canPlayerSeeObject(state, libId, 'p2')).toBe(false);
    expect(canPlayerSeeObject(state, handId, 'p1')).toBe(true);
    expect(canPlayerSeeObject(state, handId, 'p2')).toBe(false);
    expect(canPlayerSeeObject(state, cmdId, 'p2')).toBe(true);

    const exiledFaceDown = moveObjectToZone(state, handId, Zone.Exile, { faceDown: true });
    expect(canPlayerSeeObject(exiledFaceDown.nextState, exiledFaceDown.newObjectId, 'p1')).toBe(false);
    expect(canPlayerSeeObject(exiledFaceDown.nextState, exiledFaceDown.newObjectId, 'p2')).toBe(false);

    const exiledFaceUp = moveObjectToZone(exiledFaceDown.nextState, exiledFaceDown.newObjectId, Zone.Exile, {
      faceDown: false,
    });
    expect(canPlayerSeeObject(exiledFaceUp.nextState, exiledFaceUp.newObjectId, 'p2')).toBe(true);
  });
});
