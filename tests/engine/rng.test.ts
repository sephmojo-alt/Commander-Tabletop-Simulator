import { describe, expect, it } from 'vitest';
import {
  allocateChoiceId,
  allocateEffectId,
  allocateEventId,
  allocateObjectId,
  allocateStackItemId,
  allocateTimestamp,
  allocateTriggerId,
  createRngState,
  nextRandom,
  nextRandomInt,
  shuffleArray,
} from '../../src/engine/rng';
import { TurnPhase, TurnStep, type GameState } from '../../src/engine/types';

function makeMinimalGameState(): GameState {
  return {
    config: {
      format: 'COMMANDER_4P',
      startingLife: 40,
      startingHandSize: 7,
      defaultMaxHandSize: 7,
      commanderDamageThreshold: 21,
      poisonLossThreshold: 10,
      skipFirstTurnDrawForStartingPlayer: false,
      sandboxModeEnabled: false,
      maxSbaIterations: 100,
      maxActionsPerStep: 500,
    },
    rng: createRngState(42),
    globalTimestamp: 0,
    turnNumber: 1,
    turnOrder: ['p1', 'p2'],
    activePlayerIndex: 0,
    activePlayerId: 'p1',
    priorityPlayerId: 'p1',
    passedPriorityPlayerIds: [],
    phase: TurnPhase.Beginning,
    step: TurnStep.Untap,
    cleanupRetryNeeded: false,
    actionsTakenThisStep: 0,
    players: {},
    objects: {},
    battlefield: [],
    exile: [],
    command: [],
    stack: [],
    pendingTriggers: [],
    continuousEffects: [],
    replacementEffects: [],
    combat: null,
    pendingChoice: null,
    pendingCast: null,
    nextObjectSeq: 1,
    nextEventSeq: 1,
    nextEffectSeq: 1,
    nextStackSeq: 1,
    nextTriggerSeq: 1,
    nextChoiceSeq: 1,
    eventLog: [],
    winnerId: null,
    isDraw: false,
    gameOver: false,
  };
}

describe('P1-02: Deterministic Seeded PRNG & Allocators', () => {
  it('produces identical 100-number sequences and identical shuffles for the same seed', () => {
    let rng1 = createRngState(12345);
    let rng2 = createRngState(12345);

    const seq1: number[] = [];
    const seq2: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const r1 = nextRandom(rng1);
      const r2 = nextRandom(rng2);
      seq1.push(r1.value);
      seq2.push(r2.value);
      rng1 = r1.nextRng;
      rng2 = r2.nextRng;
    }

    expect(seq1).toEqual(seq2);
    expect(rng1).toEqual(rng2);
    expect(rng1.calls).toBe(100);
    expect(new Set(seq1).size).toBeGreaterThan(95);

    const deck = Array.from({ length: 60 }, (_, i) => `card_${i}`);
    const s1 = shuffleArray(deck, createRngState(12345));
    const s2 = shuffleArray(deck, createRngState(12345));
    expect(s1.items).toEqual(s2.items);
    expect(s1.nextRng).toEqual(s2.nextRng);
    expect(s1.nextRng.calls).toBe(59);
  });

  it('produces different permutations for different seeds on a 60-card array', () => {
    const deck = Array.from({ length: 60 }, (_, i) => i);
    const s1 = shuffleArray(deck, createRngState(11111));
    const s2 = shuffleArray(deck, createRngState(22222));
    expect(s1.items).not.toEqual(s2.items);
  });

  it('shuffleArray preserves all elements without duplicates, drops, or input mutation', () => {
    const original = Array.from({ length: 60 }, (_, i) => i);
    const snapshot = [...original];

    const { items, nextRng } = shuffleArray(original, createRngState(98765));

    expect(original).toEqual(snapshot);
    expect(items).toHaveLength(60);
    expect([...items].sort((a, b) => a - b)).toEqual(snapshot);
    expect(items).not.toEqual(snapshot);
    expect(nextRng.calls).toBe(59);
  });

  it('keeps nextRandom in [0, 1) and validates nextRandomInt bounds', () => {
    let rng = createRngState(777);
    for (let i = 0; i < 200; i += 1) {
      const r = nextRandom(rng);
      expect(r.value).toBeGreaterThanOrEqual(0);
      expect(r.value).toBeLessThan(1);
      rng = r.nextRng;
    }

    let intRng = createRngState(777);
    for (let i = 0; i < 100; i += 1) {
      const r = nextRandomInt(intRng, 10);
      expect(Number.isInteger(r.value)).toBe(true);
      expect(r.value).toBeGreaterThanOrEqual(0);
      expect(r.value).toBeLessThan(10);
      intRng = r.nextRng;
    }

    expect(() => nextRandomInt(intRng, 0)).toThrow(RangeError);
    expect(() => nextRandomInt(intRng, -5)).toThrow(RangeError);
    expect(() => nextRandomInt(intRng, 2.5)).toThrow(RangeError);
    expect(() => nextRandomInt(intRng, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('allocateTimestamp and all ID allocators increment monotonically without mutating input GameState', () => {
    const initial = makeMinimalGameState();

    const ts1 = allocateTimestamp(initial);
    const ts2 = allocateTimestamp(ts1.nextState);
    expect(ts1.timestamp).toBe(1);
    expect(ts2.timestamp).toBe(2);
    expect(initial.globalTimestamp).toBe(0);

    const obj1 = allocateObjectId(initial);
    const obj2 = allocateObjectId(obj1.nextState);
    expect(obj1.id).toBe('obj_1');
    expect(obj2.id).toBe('obj_2');
    expect(initial.nextObjectSeq).toBe(1);

    const evt1 = allocateEventId(initial);
    const evt2 = allocateEventId(evt1.nextState);
    expect(evt1.id).toBe('evt_1');
    expect(evt2.id).toBe('evt_2');
    expect(initial.nextEventSeq).toBe(1);

    const stk1 = allocateStackItemId(initial);
    const stk2 = allocateStackItemId(stk1.nextState);
    expect(stk1.id).toBe('stk_1');
    expect(stk2.id).toBe('stk_2');
    expect(initial.nextStackSeq).toBe(1);

    const eff1 = allocateEffectId(initial);
    const eff2 = allocateEffectId(eff1.nextState);
    expect(eff1.id).toBe('eff_1');
    expect(eff2.id).toBe('eff_2');
    expect(initial.nextEffectSeq).toBe(1);

    const trg1 = allocateTriggerId(initial);
    const trg2 = allocateTriggerId(trg1.nextState);
    expect(trg1.id).toBe('trg_1');
    expect(trg2.id).toBe('trg_2');
    expect(initial.nextTriggerSeq).toBe(1);

    const chc1 = allocateChoiceId(initial);
    const chc2 = allocateChoiceId(chc1.nextState);
    expect(chc1.id).toBe('chc_1');
    expect(chc2.id).toBe('chc_2');
    expect(initial.nextChoiceSeq).toBe(1);
  });
});
