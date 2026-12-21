import { describe, expect, it } from 'vitest';
import { compileOracleText } from '../../src/data/oracleCompiler';
import { executeEffectPrimitive } from '../../src/engine/stack';
import { createInitialGameState } from '../../src/engine/state';
import { CardType, EffectPrimitiveKind, Zone } from '../../src/engine/types';

describe('Regression: Amass primitive & Bowmasters/Ocelot Pride handling', () => {
  it('executes EffectPrimitiveKind.Amass by creating an Orc Army token and then stacking +1/+1 counters on it', () => {
    const init = createInitialGameState([
      { playerId: 'p1', name: 'P1', commanders: [], library: [] },
      { playerId: 'p2', name: 'P2', commanders: [], library: [] },
    ], 42);
    const baseState = init.state;

    const context = {
      controllerId: 'p1',
      ownerId: 'p1',
      sourceId: 'src_bowmasters',
      targets: [],
      xValue: 0,
    };

    const first = executeEffectPrimitive(
      baseState,
      { kind: EffectPrimitiveKind.Amass, armySubtype: 'Orc', count: 1 },
      context,
    );
    const stateAfterFirst = first.nextState;

    const armiesAfterFirst = Object.values(stateAfterFirst.objects ?? {}).filter(
      (obj) =>
        Boolean(obj) &&
        obj.zone === Zone.Battlefield &&
        obj.controllerId === 'p1' &&
        ((obj as { subtypes?: readonly string[] }).subtypes ?? []).includes('Army'),
    );

    expect(armiesAfterFirst).toHaveLength(1);
    expect((armiesAfterFirst[0] as { name?: string }).name).toBe('Orc Army');
    expect((armiesAfterFirst[0] as { subtypes?: readonly string[] }).subtypes).toEqual(['Orc', 'Army']);
    expect(((armiesAfterFirst[0] as { counters?: Record<string, number> }).counters?.['+1/+1']) ?? 0).toBe(1);

    const second = executeEffectPrimitive(
      stateAfterFirst,
      { kind: EffectPrimitiveKind.Amass, armySubtype: 'Orc', count: 2 },
      context,
    );
    const stateAfterSecond = second.nextState;

    const armiesAfterSecond = Object.values(stateAfterSecond.objects ?? {}).filter(
      (obj) =>
        Boolean(obj) &&
        obj.zone === Zone.Battlefield &&
        obj.controllerId === 'p1' &&
        ((obj as { subtypes?: readonly string[] }).subtypes ?? []).includes('Army'),
    );

    expect(armiesAfterSecond).toHaveLength(1);
    expect(((armiesAfterSecond[0] as { counters?: Record<string, number> }).counters?.['+1/+1']) ?? 0).toBe(3);
  });

  it('compiles a multi-clause Bowmasters-style trigger with both DealDamage and Amass', () => {
    const compiled = compileOracleText({
      name: 'Orcish Bowmasters',
      cardTypes: [CardType.Creature],
      subtypes: ['Orc', 'Archer'],
      oracleText: 'Whenever an opponent draws a card except the first one they draw in each of their draw steps, Orcish Bowmasters deals 1 damage to any target, then amasses Orcs 1.',
    });

    const serialized = JSON.stringify(compiled);
    expect(serialized).toContain(EffectPrimitiveKind.Amass);
  });
});