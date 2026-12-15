// ============================================================================
// @mind-sculptor/engine — Deterministic PRNG, Format Configs & Initial GameState Factory
// ============================================================================

import type {
  CardObject,
  FormatRules,
  GameFormat,
  GameState,
  ManaPool,
  MatchBestOf,
  MatchState,
  ParsedManaCost,
  PlayerState,
  RulesMode,
  StepId,
  StepStopConfig,
  ZoneId
} from './types/index.js';

const constructed60 = (id: GameFormat, label: string): FormatRules => ({
  id,
  label,
  category: 'constructed60',
  maxSeats: 2,
  startingLife: 20,
  hasCommander: false,
  hasSideboard: true,
  minDeckSize: 60,
  singleton: false,
  maxCopies: 4,
  firstPlayerSkipsDraw: true,
  freeMulligans: 0,
  defaultBestOf: 3
});

export const FORMAT_RULES: Record<GameFormat, FormatRules> = {
  STANDARD: constructed60('STANDARD', 'Standard'),
  PIONEER: constructed60('PIONEER', 'Pioneer'),
  MODERN: constructed60('MODERN', 'Modern'),
  LEGACY: constructed60('LEGACY', 'Legacy'),
  VINTAGE: constructed60('VINTAGE', 'Vintage'),
  PREMODERN: constructed60('PREMODERN', 'Premodern'),
  PAUPER: constructed60('PAUPER', 'Pauper'),
  LIMITED: {
    id: 'LIMITED',
    label: 'Draft / Sealed',
    category: 'limited',
    maxSeats: 2,
    startingLife: 20,
    hasCommander: false,
    hasSideboard: true,
    minDeckSize: 40,
    singleton: false,
    maxCopies: 99,
    firstPlayerSkipsDraw: true,
    freeMulligans: 0,
    defaultBestOf: 3
  },
  COMMANDER_4: {
    id: 'COMMANDER_4',
    label: 'Commander (4-Pod)',
    category: 'commander',
    maxSeats: 4,
    startingLife: 40,
    hasCommander: true,
    hasSideboard: false,
    minDeckSize: 100,
    exactDeckSize: 100,
    singleton: true,
    maxCopies: 1,
    firstPlayerSkipsDraw: false,
    freeMulligans: 1,
    defaultBestOf: 1
  },
  COMMANDER_1V1: {
    id: 'COMMANDER_1V1',
    label: 'Commander 1v1',
    category: 'commander',
    maxSeats: 2,
    startingLife: 30,
    hasCommander: true,
    hasSideboard: false,
    minDeckSize: 100,
    exactDeckSize: 100,
    singleton: true,
    maxCopies: 1,
    firstPlayerSkipsDraw: true,
    freeMulligans: 0,
    defaultBestOf: 1
  },
  CALI_COMMANDER: {
    id: 'CALI_COMMANDER',
    label: 'Cali Commander (1v1)',
    category: 'commander',
    maxSeats: 2,
    startingLife: 30,
    hasCommander: true,
    hasSideboard: false,
    minDeckSize: 100,
    exactDeckSize: 100,
    singleton: true,
    maxCopies: 1,
    firstPlayerSkipsDraw: true,
    freeMulligans: 0,
    defaultBestOf: 1
  },
  SANDBOX: {
    id: 'SANDBOX',
    label: 'Sandbox / Goldfish',
    category: 'sandbox',
    maxSeats: 4,
    startingLife: 40,
    hasCommander: true,
    hasSideboard: true,
    minDeckSize: 1,
    singleton: false,
    maxCopies: 99,
    firstPlayerSkipsDraw: false,
    freeMulligans: 1,
    defaultBestOf: 1
  }
};

export function createMatchState(
  bestOf: MatchBestOf,
  startingSeat = 0,
  preGame = false
): MatchState {
  return {
    bestOf,
    winsNeeded: Math.floor(bestOf / 2) + 1,
    gameNumber: 1,
    wins: {},
    draws: 0,
    results: [],
    status: preGame ? 'PRE_GAME' : 'IN_GAME',
    matchWinnerSeat: null,
    matchIsDraw: false,
    startingSeat,
    playDrawChooserSeat: null,
    drawOffer: null,
    deckLists: {}
  };
}

export function createEmptyManaPool(): ManaPool {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
}

export function createEmptyZones(): Record<ZoneId, string[]> {
  return {
    library: [],
    hand: [],
    battlefield: [],
    graveyard: [],
    exile: [],
    command: [],
    stack: [],
    sideboard: []
  };
}

export function createDefaultStops(): Partial<Record<StepId, StepStopConfig>> {
  return {
    MAIN_1: { ownTurn: true, oppTurn: false },
    DECLARE_ATTACKERS: { ownTurn: true, oppTurn: true },
    DECLARE_BLOCKERS: { ownTurn: true, oppTurn: true },
    MAIN_2: { ownTurn: true, oppTurn: false },
    END_STEP: { ownTurn: false, oppTurn: true }
  };
}

/**
 * Deterministic Mulberry32 PRNG step: returns [nextSeed, float0to1].
 */
export function nextRandom(seed: number): [number, number] {
  let t = (seed + 0x6d2b79f5) | 0;
  const nextSeed = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const val = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return [nextSeed, val];
}

export function deterministicShuffle<T>(items: readonly T[], seed: number): { items: T[]; seed: number } {
  const arr = [...items];
  let curSeed = seed;
  for (let i = arr.length - 1; i > 0; i--) {
    const [ns, r] = nextRandom(curSeed);
    curSeed = ns;
    const j = Math.floor(r * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return { items: arr, seed: curSeed };
}

export function parseManaCost(raw: string): ParsedManaCost {
  const out: ParsedManaCost = {
    raw: String(raw || ''),
    generic: 0,
    W: 0,
    U: 0,
    B: 0,
    R: 0,
    G: 0,
    C: 0,
    X: 0,
    mv: 0
  };
  const matches = out.raw.match(/\{([^}]+)\}/g) || [];
  for (const sym of matches) {
    const inner = sym.slice(1, -1).toUpperCase();
    if (/^\d+$/.test(inner)) {
      const n = parseInt(inner, 10);
      out.generic += n;
      out.mv += n;
    } else if (inner === 'X') {
      out.X += 1;
    } else if (inner === 'W' || inner === 'U' || inner === 'B' || inner === 'R' || inner === 'G' || inner === 'C') {
      out[inner] += 1;
      out.mv += 1;
    } else if (inner.includes('/')) {
      // Hybrid or Phyrexian symbol counts as 1 MV (or 2 for 2/W)
      const parts = inner.split('/');
      if (/^\d+$/.test(parts[0])) {
        out.generic += parseInt(parts[0], 10);
        out.mv += parseInt(parts[0], 10);
      } else {
        out.mv += 1;
        // For simplified mana payment, treat first valid color or generic
        const first = parts[0];
        if (first === 'W' || first === 'U' || first === 'B' || first === 'R' || first === 'G') {
          out[first] += 1;
        } else {
          out.generic += 1;
        }
      }
    }
  }
  return out;
}

export function canPayManaCost(pool: ManaPool, cost: ParsedManaCost): boolean {
  const rem: ManaPool = { ...pool };
  for (const c of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
    if (rem[c] < cost[c]) return false;
    rem[c] -= cost[c];
  }
  const totalRem = rem.W + rem.U + rem.B + rem.R + rem.G + rem.C;
  return totalRem >= cost.generic;
}

export function payManaCostFromPool(pool: ManaPool, cost: ParsedManaCost): ManaPool | null {
  if (!canPayManaCost(pool, cost)) return null;
  const rem: ManaPool = { ...pool };
  for (const c of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
    rem[c] -= cost[c];
  }
  let genLeft = cost.generic;
  // Spend colorless first, then colors
  for (const c of ['C', 'W', 'U', 'B', 'R', 'G'] as const) {
    if (genLeft <= 0) break;
    const take = Math.min(rem[c], genLeft);
    rem[c] -= take;
    genLeft -= take;
  }
  return rem;
}

export interface CreateGameOptions {
  id?: string;
  format?: GameFormat;
  rulesMode?: RulesMode;
  /** Match length; defaults to the format's defaultBestOf (Bo3 for 60-card 1v1 & Limited) */
  bestOf?: MatchBestOf;
  /** Seat taking the first turn of Game 1 */
  startingSeat?: number;
  /** Start in PRE_GAME awaiting decks from all seats before START_MATCH rolls first player & deals hands */
  preGame?: boolean;
  seed?: number;
  players?: Array<{ id?: string; name: string; isAI?: boolean }>;
}

export function createInitialGameState(opts: CreateGameOptions = {}): GameState {
  const format = opts.format || 'STANDARD';
  const rulesMode: RulesMode = opts.rulesMode || (format === 'SANDBOX' ? 'SANDBOX' : 'STRICT');
  const rules = FORMAT_RULES[format];
  const playerInputs = opts.players && opts.players.length
    ? opts.players
    : Array.from({ length: rules.maxSeats }, (_, i) => ({
        id: `seat_${i + 1}`,
        name: `Seat ${i + 1}`,
        isAI: false
      }));

  const players: PlayerState[] = playerInputs.map((p, idx) => ({
    seatIdx: idx,
    id: p.id || `seat_${idx + 1}`,
    name: p.name,
    isAI: Boolean(p.isAI),
    life: rules.startingLife,
    lost: false,
    manaPool: createEmptyManaPool(),
    counters: { poison: 0, energy: 0, experience: 0, rad: 0, storm: 0 },
    commanderTax: 0,
    commanderDamageTaken: {},
    monarch: false,
    initiative: false,
    landsPlayedThisTurn: 0,
    maxLandsPerTurn: 1,
    handRevealedToAll: false,
    playWithTopRevealed: false,
    mulligansTaken: 0,
    openingHandKept: false,
    zones: createEmptyZones()
  }));

  const stops: Record<number, Partial<Record<StepId, StepStopConfig>>> = {};
  const yieldedTriggerKeys: Record<number, string[]> = {};
  players.forEach(p => {
    stops[p.seatIdx] = createDefaultStops();
    yieldedTriggerKeys[p.seatIdx] = [];
  });

  // Multiplayer pods (3+ seats) are always single games
  const requestedBestOf: MatchBestOf = opts.bestOf ?? rules.defaultBestOf;
  const bestOf: MatchBestOf = players.length > 2 ? 1 : requestedBestOf;
  const startingSeat = Math.min(Math.max(0, opts.startingSeat ?? 0), players.length - 1);

  return {
    version: 2,
    id: opts.id || 'game_1',
    format,
    rulesMode,
    rngSeed: opts.seed ?? 133742,
    seq: 0,
    nextTimestamp: 1,
    turnNumber: 1,
    activeSeat: startingSeat,
    step: 'MAIN_1',
    turnHistory: {
      lifeGainedThisTurn: {},
      lifeLostThisTurn: {},
      spellsCastThisTurn: {},
      creaturesDiedThisTurn: 0,
      attackedThisTurn: {}
    },
    players,
    cards: {},
    stack: [],
    triggerQueue: [],
    combat: {
      attackers: {},
      blockers: {},
      firstStrikeDealt: false,
      regularDamageDealt: false
    },
    priority: {
      holderSeat: startingSeat,
      passedSeats: [],
      holdPrioritySeats: [],
      yieldedUntilEotSeats: [],
      yieldedTriggerKeys,
      stops
    },
    manualContinuousEffects: [],
    disabledEffectIds: [],
    prompts: [],
    derived: {
      byCardId: {},
      activeEffects: [],
      activeReplacements: []
    },
    log: [
      {
        seq: 0,
        timestamp: 0,
        seatIdx: null,
        kind: 'system',
        message: `Game initialized (${rules.label}, ${rules.startingLife} life${bestOf > 1 ? `, Best-of-${bestOf} match` : ''}).`
      }
    ],
    winnerSeat: null,
    gameIsDraw: false,
    match: createMatchState(bestOf, startingSeat, Boolean(opts.preGame))
  };
}

export function cloneGameState(state: GameState): GameState {
  return structuredClone(state);
}

export function makeCardObject(
  id: string,
  ownerSeat: number,
  zone: ZoneId,
  timestamp: number,
  partial: Partial<CardObject> & { name: string }
): CardObject {
  const manaCost = partial.manaCost || '';
  const parsedCost = parseManaCost(manaCost);
  return {
    id,
    oracleId: partial.oracleId,
    name: partial.name,
    manaCost,
    manaValue: partial.manaValue ?? parsedCost.mv,
    typeLine: partial.typeLine || '',
    oracleText: partial.oracleText || '',
    colors: partial.colors ? [...partial.colors] : [],
    colorIdentity: partial.colorIdentity ? [...partial.colorIdentity] : [],
    basePower: partial.basePower ?? '',
    baseToughness: partial.baseToughness ?? '',
    baseLoyalty: partial.baseLoyalty ?? '',
    keywords: partial.keywords ? [...partial.keywords] : [],
    img: partial.img || '',
    faces: partial.faces ? structuredClone(partial.faces) : undefined,
    activeFaceIndex: partial.activeFaceIndex ?? 0,
    isToken: Boolean(partial.isToken),
    isCommander: Boolean(partial.isCommander),
    ownerSeat,
    controllerSeat: partial.controllerSeat ?? ownerSeat,
    zone,
    timestamp,
    tapped: Boolean(partial.tapped),
    summoningSick: partial.summoningSick ?? false,
    faceDown: Boolean(partial.faceDown),
    faceDownKind: partial.faceDownKind || '',
    counters: partial.counters ? { ...partial.counters } : {},
    damage: partial.damage ?? 0,
    deathtouchDamageReceived: Boolean(partial.deathtouchDamageReceived),
    attachedTo: partial.attachedTo ?? null,
    noUntap: Boolean(partial.noUntap),
    ptMod: partial.ptMod || '',
    dsl: partial.dsl ? structuredClone(partial.dsl) : undefined,
    rulings: partial.rulings ? [...partial.rulings] : undefined,
    legalities: partial.legalities ? { ...partial.legalities } : undefined
  };
}
