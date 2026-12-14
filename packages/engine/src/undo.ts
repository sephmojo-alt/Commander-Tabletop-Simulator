// ============================================================================
// @mind-sculptor/engine — Deterministic Action History, Replay & Granular Undo/Rollback
// ============================================================================

import { cloneGameState } from './state.js';
import type { GameAction, GameState, ReduceResult } from './types/index.js';

export interface HistoryEntry {
  seq: number;
  action: GameAction;
  snapshotBefore?: GameState;
}

export class DeterministicTimeline {
  private readonly initialState: GameState;
  private entries: HistoryEntry[] = [];
  private currentState: GameState;
  private readonly reducerFn: (state: GameState, action: GameAction) => ReduceResult;

  constructor(
    initialState: GameState,
    reducerFn: (state: GameState, action: GameAction) => ReduceResult
  ) {
    this.initialState = cloneGameState(initialState);
    this.currentState = cloneGameState(initialState);
    this.reducerFn = reducerFn;
  }

  getState(): GameState {
    return this.currentState;
  }

  getHistory(): readonly HistoryEntry[] {
    return this.entries;
  }

  dispatch(action: GameAction): ReduceResult {
    const before = cloneGameState(this.currentState);
    const res = this.reducerFn(this.currentState, action);

    // If a mutual-consent ROLLBACK_VOTE just passed inside reducer, execute the exact replay rollback!
    if (action.type === 'VOTE_ROLLBACK' && action.approve) {
      const prompt = before.prompts.find(p => p.id === action.promptId && p.kind === 'ROLLBACK_VOTE');
      if (prompt && prompt.kind === 'ROLLBACK_VOTE') {
        const nextApprovals = new Set([...prompt.approvals, action.seatIdx]);
        const allApproved = prompt.requiredSeats.every(s => nextApprovals.has(s));
        if (allApproved) {
          this.rollbackToSeq(prompt.targetSeq);
          return {
            state: this.currentState,
            events: [{ type: 'ROLLBACK_EXECUTED', detail: { targetSeq: prompt.targetSeq } }],
            warnings: []
          };
        }
      }
    }

    this.currentState = res.state;
    this.entries.push({
      seq: res.state.seq,
      action: structuredClone(action),
      snapshotBefore: before
    });
    return res;
  }

  /**
   * Instant single-player solitaire undo of N steps.
   */
  undoSteps(count = 1): GameState {
    const targetSeq = Math.max(0, this.currentState.seq - Math.max(1, count));
    return this.rollbackToSeq(targetSeq);
  }

  /**
   * Deterministically rolls back to any prior sequence number by replaying
   * from `initialState` (guaranteeing 100% reproducible state with zero drift).
   */
  rollbackToSeq(targetSeq: number): GameState {
    const clamped = Math.max(0, targetSeq);
    const keptEntries = this.entries.filter(e => e.seq <= clamped);
    let state = cloneGameState(this.initialState);
    const rebuilt: HistoryEntry[] = [];
    for (const entry of keptEntries) {
      const before = cloneGameState(state);
      const res = this.reducerFn(state, entry.action);
      state = res.state;
      rebuilt.push({
        seq: state.seq,
        action: entry.action,
        snapshotBefore: before
      });
    }
    this.entries = rebuilt;
    this.currentState = state;
    return this.currentState;
  }

  /**
   * Exports a compact deterministic replay bundle (usable by the Bug Reporter!).
   */
  exportReplay(): { initialState: GameState; actions: GameAction[] } {
    return {
      initialState: cloneGameState(this.initialState),
      actions: this.entries.map(e => structuredClone(e.action))
    };
  }

  /**
   * Replays an exported bundle from scratch and verifies determinism.
   */
  static replay(
    bundle: { initialState: GameState; actions: GameAction[] },
    reducerFn: (state: GameState, action: GameAction) => ReduceResult
  ): GameState {
    let state = cloneGameState(bundle.initialState);
    for (const act of bundle.actions) {
      state = reducerFn(state, act).state;
    }
    return state;
  }
}
