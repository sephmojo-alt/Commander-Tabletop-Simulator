import { describe, expect, it } from 'vitest';
import { createInitialGameState } from '../../src/engine/state';
import {
  getLegalTargets,
  hasAnyLegalTarget,
  hasKeyword,
  isLegalTarget,
  isProtectedFrom,
  validateTargetDivisions,
  validateTargetSelection,
} from '../../src/engine/targeting';
import {
  CardType,
  Color,
  EngineErrorCode,
  Keyword,
  StackItemKind,
  Zone,
  type CardCharacteristics,
  type PlayerDeckInput,
  type StackItem,
  type TargetSpec,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';

function makeCreature(
  name: string,
  opts?: {
    colors?: readonly Color[];
    keywords?: readonly Keyword[];
    protections?: CardCharacteristics['protections'];
  },
): CardCharacteristics {
  return {
    name,
    manaCost: { generic: 1, W: 0, U: 0, B: 0, R: 0, G: 0, C: 0, xCount: 0 },
    manaValue: 1,
    colors: opts?.colors ?? [Color.Green],
    colorIdentity: opts?.colors ?? [Color.Green],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Soldier'],
    oracleText: '',
    abilities: [],
    keywords: opts?.keywords ?? [],
    ...(opts?.protections !== undefined ? { protections: opts.protections } : {}),
    power: 2,
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

function makeDeck(playerId: string, cards: CardCharacteristics[]): PlayerDeckInput {
  return {
    playerId,
    name: `Player ${playerId}`,
    commanders: [],
    library: cards.map((base, idx) => ({ cardDefId: `${playerId}_${idx}`, base })),
  };
}

const creatureSpec: TargetSpec = {
  id: 'target_creature',
  allowedKinds: ['OBJECT'],
  objectFilter: { zones: [Zone.Battlefield], cardTypes: [CardType.Creature] },
  minTargets: 1,
  maxTargets: 1,
};

describe('P2-01: Target Validation & Hexproof / Shroud / Protection', () => {
  it('enforces Hexproof (blocks opponents, allows controller) and Shroud (blocks all)', () => {
    const p1Deck = makeDeck('p1', [
      makeCreature('Hexproof Elf', { keywords: [Keyword.Hexproof] }),
      makeCreature('Shroud Sphinx', { keywords: [Keyword.Shroud] }),
      makeCreature('Red Bolt Source', { colors: [Color.Red] }),
    ]);
    const p2Deck = makeDeck('p2', [makeCreature('Red Spell Source', { colors: [Color.Red] })]);

    const { state } = createInitialGameState([p1Deck, p2Deck], 50, { startingHandSize: 3 });
    const hexHand = state.players['p1']!.hand.find((id) => state.objects[id]?.base.name === 'Hexproof Elf')!;
    const shroudHand = state.players['p1']!.hand.find((id) => state.objects[id]?.base.name === 'Shroud Sphinx')!;
    const p1Src = state.players['p1']!.hand.find((id) => state.objects[id]?.base.name === 'Red Bolt Source')!;
    const p2Src = state.players['p2']!.hand[0]!;

    const m1 = moveObjectToZone(state, hexHand, Zone.Battlefield, { controllerId: 'p1' });
    const m2 = moveObjectToZone(m1.nextState, shroudHand, Zone.Battlefield, { controllerId: 'p1' });
    const s = m2.nextState;

    expect(hasKeyword(s.objects[m1.newObjectId]!, Keyword.Hexproof)).toBe(true);
    expect(isLegalTarget(s, { kind: 'OBJECT', id: m1.newObjectId }, creatureSpec, p1Src, 'p1')).toBe(true);
    expect(isLegalTarget(s, { kind: 'OBJECT', id: m1.newObjectId }, creatureSpec, p2Src, 'p2')).toBe(false);

    expect(isLegalTarget(s, { kind: 'OBJECT', id: m2.newObjectId }, creatureSpec, p1Src, 'p1')).toBe(false);
    expect(isLegalTarget(s, { kind: 'OBJECT', id: m2.newObjectId }, creatureSpec, p2Src, 'p2')).toBe(false);
  });

  it('blocks targeting when target has Protection from source color', () => {
    const p1Deck = makeDeck('p1', [
      makeCreature('White Knight', {
        colors: [Color.White],
        keywords: [Keyword.Protection],
        protections: [{ colors: [Color.Red] }],
      }),
    ]);
    const p2Deck = makeDeck('p2', [
      makeCreature('Red Source', { colors: [Color.Red] }),
      makeCreature('Blue Source', { colors: [Color.Blue] }),
    ]);

    const { state } = createInitialGameState([p1Deck, p2Deck], 51, { startingHandSize: 2 });
    const knightHand = state.players['p1']!.hand[0]!;
    const redSrc = state.players['p2']!.hand.find((id) => state.objects[id]?.base.name === 'Red Source')!;
    const blueSrc = state.players['p2']!.hand.find((id) => state.objects[id]?.base.name === 'Blue Source')!;

    const moved = moveObjectToZone(state, knightHand, Zone.Battlefield, { controllerId: 'p1' });
    const s = moved.nextState;

    expect(isProtectedFrom(s.objects[moved.newObjectId]!, s.objects[redSrc]!)).toBe(true);
    expect(isProtectedFrom(s.objects[moved.newObjectId]!, s.objects[blueSrc]!)).toBe(false);
    expect(isLegalTarget(s, { kind: 'OBJECT', id: moved.newObjectId }, creatureSpec, redSrc, 'p2')).toBe(false);
    expect(isLegalTarget(s, { kind: 'OBJECT', id: moved.newObjectId }, creatureSpec, blueSrc, 'p2')).toBe(true);
    expect(getLegalTargets(s, creatureSpec, redSrc, 'p2')).toHaveLength(0);
    expect(getLegalTargets(s, creatureSpec, blueSrc, 'p2')).toHaveLength(1);
  });

  it('validates target selection bounds, Rule 601.2d divisions, and fizzle check', () => {
    const p1Deck = makeDeck('p1', [makeCreature('Bear 1'), makeCreature('Bear 2')]);
    const p2Deck = makeDeck('p2', [makeCreature('Source')]);
    const { state } = createInitialGameState([p1Deck, p2Deck], 52, { startingHandSize: 2 });

    const m1 = moveObjectToZone(state, state.players['p1']!.hand[0]!, Zone.Battlefield, { controllerId: 'p1' });
    const m2 = moveObjectToZone(m1.nextState, m1.nextState.players['p1']!.hand[0]!, Zone.Battlefield, {
      controllerId: 'p1',
    });
    const src = m2.nextState.players['p2']!.hand[0]!;
    const t1 = { kind: 'OBJECT' as const, id: m1.newObjectId };
    const t2 = { kind: 'OBJECT' as const, id: m2.newObjectId };

    expect(validateTargetSelection(m2.nextState, [t1], [creatureSpec], src, 'p2')).toBeNull();
    expect(validateTargetSelection(m2.nextState, [], [creatureSpec], src, 'p2')?.code).toBe(
      EngineErrorCode.IllegalTarget,
    );

    // Valid division: 2 + 1 = 3
    expect(
      validateTargetDivisions([t1, t2], [{ totalAmount: 3, allocations: { [t1.id]: 2, [t2.id]: 1 } }]),
    ).toBeNull();

    // Invalid division: 0 allocated to a target
    expect(
      validateTargetDivisions([t1, t2], [{ totalAmount: 3, allocations: { [t1.id]: 3, [t2.id]: 0 } }])?.code,
    ).toBe(EngineErrorCode.InvalidDivision);

    // Invalid division: sum != totalAmount
    expect(
      validateTargetDivisions([t1, t2], [{ totalAmount: 4, allocations: { [t1.id]: 2, [t2.id]: 1 } }])?.code,
    ).toBe(EngineErrorCode.InvalidDivision);

    const stackItem: StackItem = {
      id: 'stk_1',
      kind: StackItemKind.Spell,
      sourceId: src,
      controllerId: 'p2',
      ownerId: 'p2',
      name: 'Shock',
      chosenModes: [],
      xValue: 0,
      targets: [t1],
      targetSpecs: [creatureSpec],
      effects: [],
      isCopy: false,
      timestamp: 10,
    };
    expect(hasAnyLegalTarget(m2.nextState, stackItem)).toBe(true);
    const afterDeath = moveObjectToZone(m2.nextState, t1.id, Zone.Graveyard).nextState;
    expect(hasAnyLegalTarget(afterDeath, stackItem)).toBe(false);
  });
});
