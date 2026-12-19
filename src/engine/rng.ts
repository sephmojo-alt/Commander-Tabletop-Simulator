/**
 * Commander Tabletop Simulator — Deterministic Seeded PRNG & Allocators
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 * Never mutates input arrays, RngState, or GameState.
 */

import type {
  ChoiceId,
  EffectId,
  EventId,
  GameState,
  ObjectId,
  RngState,
  StackItemId,
  Timestamp,
  TriggerId,
} from './types';

/**
 * Initializes a deterministic PRNG state from an integer seed (normalized to uint32).
 */
export function createRngState(seed: number): RngState {
  const normalized = seed >>> 0;
  return {
    seed: normalized,
    state: normalized,
    calls: 0,
  };
}

/**
 * Pure Mulberry32 PRNG step returning a uniform float in [0, 1) and the next RngState.
 */
export function nextRandom(rng: RngState): {
  readonly value: number;
  readonly nextRng: RngState;
} {
  const nextStateVal = (rng.state + 0x6d2b79f5) >>> 0;
  let t = nextStateVal;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;

  return {
    value,
    nextRng: {
      seed: rng.seed,
      state: nextStateVal,
      calls: rng.calls + 1,
    },
  };
}

/**
 * Pure deterministic integer generator in [0, maxExclusive).
 */
export function nextRandomInt(
  rng: RngState,
  maxExclusive: number,
): {
  readonly value: number;
  readonly nextRng: RngState;
} {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new RangeError('maxExclusive must be a positive integer');
  }
  const { value, nextRng } = nextRandom(rng);
  return {
    value: Math.floor(value * maxExclusive),
    nextRng,
  };
}

/**
 * Non-mutating deterministic Fisher-Yates shuffle.
 */
export function shuffleArray<T>(
  items: readonly T[],
  rng: RngState,
): {
  readonly items: readonly T[];
  readonly nextRng: RngState;
} {
  const result = [...items];
  let currentRng = rng;

  for (let i = result.length - 1; i > 0; i -= 1) {
    const step = nextRandomInt(currentRng, i + 1);
    currentRng = step.nextRng;
    const j = step.value;

    if (i !== j) {
      const itemI = result[i] as T;
      const itemJ = result[j] as T;
      result[i] = itemJ;
      result[j] = itemI;
    }
  }

  return {
    items: result,
    nextRng: currentRng,
  };
}

/**
 * Allocates the next monotonic globalTimestamp (Rule 613.7).
 */
export function allocateTimestamp(state: GameState): {
  readonly timestamp: Timestamp;
  readonly nextState: GameState;
} {
  const timestamp = state.globalTimestamp + 1;
  return {
    timestamp,
    nextState: {
      ...state,
      globalTimestamp: timestamp,
    },
  };
}

export function allocateObjectId(state: GameState): {
  readonly id: ObjectId;
  readonly nextState: GameState;
} {
  const seq = state.nextObjectSeq;
  return {
    id: `obj_${seq}`,
    nextState: {
      ...state,
      nextObjectSeq: seq + 1,
    },
  };
}

export function allocateEventId(state: GameState): {
  readonly id: EventId;
  readonly nextState: GameState;
} {
  const seq = state.nextEventSeq;
  return {
    id: `evt_${seq}`,
    nextState: {
      ...state,
      nextEventSeq: seq + 1,
    },
  };
}

export function allocateStackItemId(state: GameState): {
  readonly id: StackItemId;
  readonly nextState: GameState;
} {
  const seq = state.nextStackSeq;
  return {
    id: `stk_${seq}`,
    nextState: {
      ...state,
      nextStackSeq: seq + 1,
    },
  };
}

export function allocateEffectId(state: GameState): {
  readonly id: EffectId;
  readonly nextState: GameState;
} {
  const seq = state.nextEffectSeq;
  return {
    id: `eff_${seq}`,
    nextState: {
      ...state,
      nextEffectSeq: seq + 1,
    },
  };
}

export function allocateTriggerId(state: GameState): {
  readonly id: TriggerId;
  readonly nextState: GameState;
} {
  const seq = state.nextTriggerSeq;
  return {
    id: `trg_${seq}`,
    nextState: {
      ...state,
      nextTriggerSeq: seq + 1,
    },
  };
}

export function allocateChoiceId(state: GameState): {
  readonly id: ChoiceId;
  readonly nextState: GameState;
} {
  const seq = state.nextChoiceSeq;
  return {
    id: `chc_${seq}`,
    nextState: {
      ...state,
      nextChoiceSeq: seq + 1,
    },
  };
}
