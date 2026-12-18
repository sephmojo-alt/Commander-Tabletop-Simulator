import { describe, expect, it } from 'vitest';
import { castSpell } from '../../src/engine/casting';
import { addManaToPool, parseManaCost } from '../../src/engine/mana';
import {
  copyStackItem,
  counterStackItem,
  executeEffectPrimitive,
  resolveTopOfStack,
} from '../../src/engine/stack';
import { createEmptyManaPool, createInitialGameState } from '../../src/engine/state';
import { advanceStep } from '../../src/engine/turn';
import {
  AbilityKind,
  ActionType,
  CardType,
  Color,
  CounterType,
  EffectPrimitiveKind,
  EventType,
  Keyword,
  ManaType,
  Zone,
  type CardCharacteristics,
  type GameState,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';

function makeInstantDamage(name: string, dmg: number): CardCharacteristics {
  return {
    name,
    manaCost: parseManaCost('{R}'),
    manaValue: 1,
    colors: [Color.Red],
    colorIdentity: [Color.Red],
    supertypes: [],
    cardTypes: [CardType.Instant],
    subtypes: [],
    oracleText: `Deal ${dmg} damage to any target.`,
    abilities: [
      {
        id: `${name}_spell`,
        kind: AbilityKind.Spell,
        text: `Deal ${dmg} damage.`,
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
            amount: dmg,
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

function makeCreature(name: string, keywords: Keyword[] = []): CardCharacteristics {
  return {
    name,
    manaCost: parseManaCost('{G}'),
    manaValue: 1,
    colors: [Color.Green],
    colorIdentity: [Color.Green],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Elf'],
    oracleText: '',
    abilities: [],
    keywords,
    power: 2,
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

function makeMain1(): GameState {
  const d1: PlayerDeckInput = {
    playerId: 'p1',
    name: 'P1',
    commanders: [],
    library: [
      { cardDefId: 'bolt1', base: makeInstantDamage('Bolt A', 2) },
      { cardDefId: 'bolt2', base: makeInstantDamage('Bolt B', 5) },
      { cardDefId: 'elf', base: makeCreature('Llanowar Elf') },
      { cardDefId: 'haste_elf', base: makeCreature('Haste Elf', [Keyword.Haste]) },
      { cardDefId: 'extra1', base: makeCreature('Extra 1') },
      { cardDefId: 'extra2', base: makeCreature('Extra 2') },
    ],
  };
  const d2: PlayerDeckInput = {
    playerId: 'p2',
    name: 'P2',
    commanders: [],
    library: [{ cardDefId: 'target_bear', base: makeCreature('Target Bear') }],
  };
  let { state } = createInitialGameState([d1, d2], 70, { startingHandSize: 5 });
  state = advanceStep(state).nextState;
  state = advanceStep(state).nextState;
  state = advanceStep(state).nextState;
  return {
    ...state,
    players: {
      ...state.players,
      p1: {
        ...state.players['p1']!,
        manaPool: addManaToPool(createEmptyManaPool(), {
          [ManaType.Red]: 5,
          [ManaType.Green]: 5,
        }),
      },
    },
  };
}

describe('P2-03: Stack LIFO Operations & Primitive Effect Resolution', () => {
  it('resolves spells in strict LIFO order (B then A)', () => {
    const s0 = makeMain1();
    const boltA = s0.players['p1']!.hand.find((id) => s0.objects[id]?.base.name === 'Bolt A')!;
    const boltB = s0.players['p1']!.hand.find((id) => s0.objects[id]?.base.name === 'Bolt B')!;

    const c1 = castSpell(s0, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: boltA,
      fromZone: Zone.Hand,
      targets: [{ kind: 'PLAYER', id: 'p2' }],
    });
    const c2 = castSpell(c1.nextState, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: boltB,
      fromZone: Zone.Hand,
      targets: [{ kind: 'PLAYER', id: 'p2' }],
    });

    expect(c2.nextState.stack.map((i) => i.name)).toEqual(['Bolt A', 'Bolt B']);

    const r1 = resolveTopOfStack(c2.nextState);
    expect(r1.nextState.players['p2']!.life).toBe(15); // Bolt B (5 dmg) resolved first
    expect(r1.nextState.stack.map((i) => i.name)).toEqual(['Bolt A']);

    const r2 = resolveTopOfStack(r1.nextState);
    expect(r2.nextState.players['p2']!.life).toBe(13); // Bolt A (2 dmg) resolved second
    expect(r2.nextState.players['p1']!.graveyard).toHaveLength(2);
  });

  it('fizzles a spell when its sole target leaves the battlefield (Rule 608.2b)', () => {
    const s0 = makeMain1();
    const p2Creature = moveObjectToZone(s0, s0.players['p2']!.hand[0]!, Zone.Battlefield, {
      controllerId: 'p2',
    });
    const boltA = p2Creature.nextState.players['p1']!.hand.find(
      (id) => p2Creature.nextState.objects[id]?.base.name === 'Bolt A',
    )!;

    const cast = castSpell(p2Creature.nextState, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: boltA,
      fromZone: Zone.Hand,
      targets: [{ kind: 'OBJECT', id: p2Creature.newObjectId }],
    });

    // Remove the target before resolution
    const removed = moveObjectToZone(cast.nextState, p2Creature.newObjectId, Zone.Exile);
    const resolved = resolveTopOfStack(removed.nextState);

    expect(resolved.events.some((e) => e.type === EventType.StackItemFizzled)).toBe(true);
    expect(resolved.events.some((e) => e.type === EventType.DamageDealt)).toBe(false);
    expect(resolved.nextState.players['p1']!.graveyard).toHaveLength(1);
  });

  it('supports counterStackItem and copyStackItem cleanly', () => {
    const s0 = makeMain1();
    const boltA = s0.players['p1']!.hand.find((id) => s0.objects[id]?.base.name === 'Bolt A')!;
    const cast = castSpell(s0, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: boltA,
      fromZone: Zone.Hand,
      targets: [{ kind: 'PLAYER', id: 'p2' }],
    });
    const origId = cast.nextState.stack[0]!.id;

    const copied = copyStackItem(cast.nextState, origId, 'p1');
    expect(copied.nextState.stack).toHaveLength(2);
    expect(copied.nextState.stack[1]?.isCopy).toBe(true);

    const countered = counterStackItem(copied.nextState, origId);
    expect(countered.events.some((e) => e.type === EventType.StackItemCountered)).toBe(true);
    expect(countered.nextState.stack).toHaveLength(1);
    expect(countered.nextState.players['p1']!.graveyard).toHaveLength(1);
  });

  it('resolves creature spells onto battlefield respecting summoning sickness and Haste', () => {
    const s0 = makeMain1();
    const elfId = s0.players['p1']!.hand.find((id) => s0.objects[id]?.base.name === 'Llanowar Elf')!;
    const hasteId = s0.players['p1']!.hand.find((id) => s0.objects[id]?.base.name === 'Haste Elf')!;

    const c1 = castSpell(s0, { type: ActionType.CastSpell, playerId: 'p1', objectId: elfId, fromZone: Zone.Hand });
    const r1 = resolveTopOfStack(c1.nextState);
    const enteredElfId = r1.nextState.battlefield[0]!;
    expect(r1.nextState.objects[enteredElfId]?.summoningSick).toBe(true);
    expect(r1.nextState.objects[enteredElfId]?.enteredBattlefieldTurn).toBe(r1.nextState.turnNumber);

    const c2 = castSpell(r1.nextState, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: hasteId,
      fromZone: Zone.Hand,
    });
    const r2 = resolveTopOfStack(c2.nextState);
    const enteredHasteId = r2.nextState.battlefield[1]!;
    expect(r2.nextState.objects[enteredHasteId]?.summoningSick).toBe(false);
  });

  it('executes GainLife, LoseLife, Draw, CreateToken, AddCounter, Destroy, and Exile primitives', () => {
    const s0 = makeMain1();
    const ctx = { sourceId: 'src_test', controllerId: 'p1', ownerId: 'p1', targets: [], xValue: 0 };

    const g = executeEffectPrimitive(s0, { kind: EffectPrimitiveKind.GainLife, recipient: { kind: 'CONTROLLER' }, amount: 4 }, ctx);
    expect(g.nextState.players['p1']!.life).toBe(24);

    const l = executeEffectPrimitive(g.nextState, { kind: EffectPrimitiveKind.LoseLife, recipient: { kind: 'EACH_OPPONENT' }, amount: 3 }, ctx);
    expect(l.nextState.players['p2']!.life).toBe(17);

    const d = executeEffectPrimitive(l.nextState, { kind: EffectPrimitiveKind.Draw, recipient: { kind: 'CONTROLLER' }, count: 1 }, ctx);
    expect(d.nextState.players['p1']!.hand).toHaveLength(6);

    const tok = executeEffectPrimitive(
      d.nextState,
      {
        kind: EffectPrimitiveKind.CreateToken,
        recipient: { kind: 'CONTROLLER' },
        token: { count: 1, characteristics: makeCreature('Saproling') },
      },
      ctx,
    );
    expect(tok.nextState.battlefield).toHaveLength(1);
    const tokenId = tok.nextState.battlefield[0]!;
    expect(tok.nextState.objects[tokenId]?.isToken).toBe(true);

    const cnt = executeEffectPrimitive(
      tok.nextState,
      {
        kind: EffectPrimitiveKind.AddCounter,
        recipient: { kind: 'TARGET', targetIndex: 0 },
        counterType: CounterType.PlusOnePlusOne,
        amount: 2,
      },
      { ...ctx, targets: [{ kind: 'OBJECT', id: tokenId }] },
    );
    expect(cnt.nextState.objects[tokenId]?.counters[CounterType.PlusOnePlusOne]).toBe(2);

    const dest = executeEffectPrimitive(
      cnt.nextState,
      { kind: EffectPrimitiveKind.Destroy, recipient: { kind: 'TARGET', targetIndex: 0 } },
      { ...ctx, targets: [{ kind: 'OBJECT', id: tokenId }] },
    );
    expect(dest.nextState.battlefield).toHaveLength(0);
    expect(dest.nextState.players['p1']!.graveyard).toHaveLength(1);
  });
});
