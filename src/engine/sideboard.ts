/**
 * Commander Tabletop Simulator — Between-Round Sideboarding (60-Card Formats)
 *
 * Pure deterministic rules functions. Zero DOM/UI/Node imports.
 * Enforces >= 60 maindeck cards, strict card pool conservation across
 * maindeck + sideboard, and clean next-game library/sideboard reset.
 */

import { createInitialGameState } from './state';
import type {
  DeckCardEntry,
  GameConfig,
  GameEvent,
  GameFormat,
  GameState,
  PlayerDeckInput,
  PlayerId,
} from './types';

export interface SideboardSession {
  readonly playerId: PlayerId;
  readonly playerName: string;
  readonly format: GameFormat;
  readonly minMaindeckSize: number;
  readonly maxInitialSideboardSize: number;
  readonly originalMaindeck: readonly DeckCardEntry[];
  readonly originalSideboard: readonly DeckCardEntry[];
  readonly maindeck: readonly DeckCardEntry[];
  readonly sideboard: readonly DeckCardEntry[];
  /** Registered multiset keyed by `${cardDefId}::${base.name}` to guarantee strict conservation. */
  readonly registeredPoolCounts: Readonly<Record<string, number>>;
}

export interface SideboardValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly maindeckCount: number;
  readonly sideboardCount: number;
  readonly totalPoolCount: number;
}

export interface SideboardSwapRequest {
  readonly moveOut?: readonly { readonly card: string; readonly count: number }[];
  readonly bringIn?: readonly { readonly card: string; readonly count: number }[];
}

function entryKey(entry: DeckCardEntry): string {
  return `${entry.cardDefId}::${entry.base.name}`;
}

function countPool(entries: readonly DeckCardEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of entries) {
    const key = entryKey(entry);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function matchesCardIdentifier(entry: DeckCardEntry, cardIdentifier: string): boolean {
  const needle = cardIdentifier.trim().toLowerCase();
  return (
    entry.cardDefId.toLowerCase() === needle ||
    entry.base.name.toLowerCase() === needle
  );
}

export function createSideboardSession(
  deck: PlayerDeckInput,
  options?: {
    readonly format?: GameFormat;
    readonly minMaindeckSize?: number;
    readonly maxInitialSideboardSize?: number;
  },
): SideboardSession {
  const format: GameFormat = options?.format ?? 'STANDARD_2P';
  const maindeck = [...deck.library];
  const sideboard = [...(deck.sideboard ?? [])];

  return {
    playerId: deck.playerId,
    playerName: deck.name,
    format,
    minMaindeckSize: options?.minMaindeckSize ?? 60,
    maxInitialSideboardSize: options?.maxInitialSideboardSize ?? 15,
    originalMaindeck: maindeck,
    originalSideboard: sideboard,
    maindeck,
    sideboard,
    registeredPoolCounts: countPool([...maindeck, ...sideboard]),
  };
}

export function moveMainToSideboard(
  session: SideboardSession,
  cardIdentifier: string,
  count = 1,
): { readonly session: SideboardSession; readonly error?: string } {
  if (!Number.isInteger(count) || count <= 0) {
    return { session, error: `Invalid move count: ${count}` };
  }

  const remainingMain: DeckCardEntry[] = [];
  const moved: DeckCardEntry[] = [];

  for (const entry of session.maindeck) {
    if (moved.length < count && matchesCardIdentifier(entry, cardIdentifier)) {
      moved.push(entry);
    } else {
      remainingMain.push(entry);
    }
  }

  if (moved.length < count) {
    return {
      session,
      error: `Requested to move ${count}x "${cardIdentifier}" from maindeck to sideboard, but only ${moved.length} found in maindeck`,
    };
  }

  return {
    session: {
      ...session,
      maindeck: remainingMain,
      sideboard: [...session.sideboard, ...moved],
    },
  };
}

export function moveSideboardToMain(
  session: SideboardSession,
  cardIdentifier: string,
  count = 1,
): { readonly session: SideboardSession; readonly error?: string } {
  if (!Number.isInteger(count) || count <= 0) {
    return { session, error: `Invalid move count: ${count}` };
  }

  const remainingSideboard: DeckCardEntry[] = [];
  const moved: DeckCardEntry[] = [];

  for (const entry of session.sideboard) {
    if (moved.length < count && matchesCardIdentifier(entry, cardIdentifier)) {
      moved.push(entry);
    } else {
      remainingSideboard.push(entry);
    }
  }

  if (moved.length < count) {
    return {
      session,
      error: `Requested to bring in ${count}x "${cardIdentifier}" from sideboard, but only ${moved.length} found in sideboard`,
    };
  }

  return {
    session: {
      ...session,
      maindeck: [...session.maindeck, ...moved],
      sideboard: remainingSideboard,
    },
  };
}

export function applySideboardSwaps(
  session: SideboardSession,
  swaps: SideboardSwapRequest,
): { readonly session: SideboardSession; readonly errors: readonly string[] } {
  let current = session;
  const errors: string[] = [];

  for (const outItem of swaps.moveOut ?? []) {
    const res = moveMainToSideboard(current, outItem.card, outItem.count);
    if (res.error) {
      errors.push(res.error);
    } else {
      current = res.session;
    }
  }

  for (const inItem of swaps.bringIn ?? []) {
    const res = moveSideboardToMain(current, inItem.card, inItem.count);
    if (res.error) {
      errors.push(res.error);
    } else {
      current = res.session;
    }
  }

  return {
    session: errors.length === 0 ? current : session,
    errors,
  };
}

export function resetSideboardToOriginal(session: SideboardSession): SideboardSession {
  return {
    ...session,
    maindeck: [...session.originalMaindeck],
    sideboard: [...session.originalSideboard],
  };
}

export function validateSideboardSession(session: SideboardSession): SideboardValidationResult {
  const errors: string[] = [];

  if (session.format !== 'STANDARD_2P') {
    errors.push(
      `Between-round sideboarding is only allowed in 60-card formats (got ${session.format})`,
    );
  }

  if (session.maindeck.length < session.minMaindeckSize) {
    errors.push(
      `Maindeck must contain at least ${session.minMaindeckSize} cards after sideboarding (found ${session.maindeck.length})`,
    );
  }

  if (session.originalSideboard.length > session.maxInitialSideboardSize) {
    errors.push(
      `Initial sideboard exceeds maximum of ${session.maxInitialSideboardSize} cards (found ${session.originalSideboard.length})`,
    );
  }

  // Strict multiset conservation across maindeck + sideboard (no duplicated or lost cards)
  const currentCounts = countPool([...session.maindeck, ...session.sideboard]);
  const allKeys = new Set([
    ...Object.keys(session.registeredPoolCounts),
    ...Object.keys(currentCounts),
  ]);

  for (const key of allKeys) {
    const expected = session.registeredPoolCounts[key] ?? 0;
    const actual = currentCounts[key] ?? 0;
    if (actual !== expected) {
      errors.push(
        `Card pool conservation violated for "${key}": expected ${expected}, found ${actual}`,
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    maindeckCount: session.maindeck.length,
    sideboardCount: session.sideboard.length,
    totalPoolCount: session.maindeck.length + session.sideboard.length,
  };
}

export function finalizeSideboardDeck(
  session: SideboardSession,
):
  | { readonly ok: true; readonly deck: PlayerDeckInput }
  | { readonly ok: false; readonly errors: readonly string[] } {
  const validation = validateSideboardSession(session);
  if (!validation.valid) {
    return { ok: false, errors: validation.errors };
  }

  return {
    ok: true,
    deck: {
      playerId: session.playerId,
      name: session.playerName,
      commanders: [],
      library: [...session.maindeck],
      sideboard: [...session.sideboard],
    },
  };
}

/**
 * Validates every player's between-round sideboard state and initializes a clean next game
 * with the updated maindeck shuffled as the library and sideboard strictly excluded.
 */
export function startNextGameAfterSideboarding(params: {
  readonly sessions: readonly SideboardSession[];
  readonly seed: number;
  readonly configOverrides?: Partial<GameConfig>;
}):
  | {
      readonly ok: true;
      readonly state: GameState;
      readonly events: readonly GameEvent[];
      readonly updatedDecks: readonly PlayerDeckInput[];
    }
  | { readonly ok: false; readonly errors: readonly string[] } {
  const updatedDecks: PlayerDeckInput[] = [];
  const allErrors: string[] = [];

  for (const session of params.sessions) {
    const finalized = finalizeSideboardDeck(session);
    if (!finalized.ok) {
      allErrors.push(...finalized.errors.map((e) => `[${session.playerId}] ${e}`));
    } else {
      updatedDecks.push(finalized.deck);
    }
  }

  if (allErrors.length > 0) {
    return { ok: false, errors: allErrors };
  }

  const init = createInitialGameState(updatedDecks, params.seed, {
    format: 'STANDARD_2P',
    ...params.configOverrides,
  });

  return {
    ok: true,
    state: init.state,
    events: init.events,
    updatedDecks,
  };
}
