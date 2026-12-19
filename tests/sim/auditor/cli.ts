/**
 * Commander Tabletop Simulator — Event-Sourced Rules Auditor CLI
 *
 * Standalone local CLI wrapping tests/sim/ (botPolicies, invariants) and
 * src/engine/ to audit games step-by-step against CardContracts and MTG rules.
 *
 * Usage:
 *   npx tsx tests/sim/auditor/cli.ts --format=commander --games=5 --check=all
 *   npx tsx tests/sim/auditor/cli.ts --format=60card --seed=42 --check=triggers --report
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createGuideOfSouls,
  createPheliaExuberantShepherd,
} from '../../../src/data/cardPrimitives';
import { getEngineConfigOverridesForFormat } from '../../../src/data/formats';
import { parseManaCost } from '../../../src/engine/mana';
import { dispatchAction } from '../../../src/engine/priority';
import { createRngState } from '../../../src/engine/rng';
import { createInitialGameState } from '../../../src/engine/state';
import { advanceStep } from '../../../src/engine/turn';
import {
  AbilityKind,
  CardType,
  Color,
  CostComponentKind,
  EffectPrimitiveKind,
  Keyword,
  ManaType,
  Supertype,
  TurnStep,
  Zone,
  type Action,
  type CardCharacteristics,
  type DeckCardEntry,
  type GameState,
  type PlayerDeckInput,
  type PlayerId,
} from '../../../src/engine/types';
import { createHeuristicBot, createRandomFuzzBot, type BotPolicy } from '../botPolicies';
import { assertSbaQuiescence } from '../invariants';
import type { SimBotMode } from '../runner';
import { loadCardContracts, type CardContractsCache } from './cardContracts';
import {
  parseAuditCheckSelection,
  runAuditChecks,
  type AuditCheckSelection,
  type AuditFormatMode,
  type AuditViolation,
} from './checks';
import { createAuditLedger } from './ledger';
import {
  formatPhoneReadableReport,
  groupViolations,
  saveAuditFailureDump,
  type AuditBatchSummary,
  type DeckCoverageEntry,
} from './report';

export function normalizeAuditFormat(raw: string): AuditFormatMode | null {
  const val = raw.trim().toLowerCase();
  if (
    val === 'commander' ||
    val === 'edh4' ||
    val === 'cali' ||
    val === 'commander_4p' ||
    val === 'commander_2p'
  ) {
    return 'commander';
  }
  if (
    val === '60card' ||
    val === 'duel60' ||
    val === 'standard' ||
    val === 'standard_2p' ||
    val === 'modern' ||
    val === 'pioneer' ||
    val === 'legacy'
  ) {
    return '60card';
  }
  return null;
}

export interface ParsedAuditorCliArgs {
  readonly format: AuditFormatMode;
  readonly games: number;
  readonly maxTurns: number;
  readonly seed?: number;
  readonly check: AuditCheckSelection;
  readonly reportOnly: boolean;
  readonly bot: SimBotMode;
  readonly failureOutputDir: string;
}

export interface AuditedGameResult {
  readonly seed: number;
  readonly turnsPlayed: number;
  readonly actionsExecuted: number;
  readonly winnerId: PlayerId | null;
  readonly violations: readonly AuditViolation[];
  readonly dumpPath?: string;
}

export function parseAuditorCliArgs(argv: readonly string[]): ParsedAuditorCliArgs {
  let format: AuditFormatMode = 'commander';
  let games = 10;
  let maxTurns = 120;
  let seed: number | undefined;
  let check: AuditCheckSelection = 'all';
  let reportOnly = false;
  let bot: SimBotMode = 'heuristic';
  let failureOutputDir = path.join('tests', 'sim', 'failures');

  for (const arg of argv) {
    if (arg === '--report') {
      reportOnly = true;
    } else if (arg.startsWith('--format=')) {
      const normalized = normalizeAuditFormat(arg.slice('--format='.length));
      if (normalized !== null) format = normalized;
    } else if (arg.startsWith('--games=')) {
      const n = Number.parseInt(arg.slice('--games='.length), 10);
      if (Number.isInteger(n) && n > 0) games = n;
    } else if (arg.startsWith('--max-turns=')) {
      const n = Number.parseInt(arg.slice('--max-turns='.length), 10);
      if (Number.isInteger(n) && n > 0) maxTurns = n;
    } else if (arg.startsWith('--seed=')) {
      const n = Number.parseInt(arg.slice('--seed='.length), 10);
      if (Number.isInteger(n)) seed = n;
    } else if (arg.startsWith('--check=')) {
      check = parseAuditCheckSelection(arg.slice('--check='.length));
    } else if (arg.startsWith('--bot=')) {
      const val = arg.slice('--bot='.length);
      if (val === 'heuristic' || val === 'fuzz' || val === 'mixed') bot = val;
    } else if (arg.startsWith('--failures-dir=')) {
      failureOutputDir = arg.slice('--failures-dir='.length);
    }
  }

  return {
    format,
    games,
    maxTurns,
    ...(seed !== undefined ? { seed } : {}),
    check,
    reportOnly,
    bot,
    failureOutputDir,
  };
}

function makeBasicLand(name: string, color: Color, mana: ManaType): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [color],
    supertypes: [Supertype.Basic],
    cardTypes: [CardType.Land],
    subtypes: [name],
    oracleText: `{T}: Add {${mana}}.`,
    abilities: [
      {
        id: `tap_${mana.toLowerCase()}`,
        kind: AbilityKind.Mana,
        text: `{T}: Add {${mana}}.`,
        costs: [{ kind: CostComponentKind.TapSource }],
        produces: { [mana]: 1 },
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function makeDryadArbor(): CardCharacteristics {
  return {
    name: 'Dryad Arbor',
    manaCost: null,
    manaValue: 0,
    colors: [Color.Green],
    colorIdentity: [Color.Green],
    supertypes: [],
    cardTypes: [CardType.Land, CardType.Creature],
    subtypes: ['Forest', 'Dryad'],
    oracleText: '{T}: Add {G}.',
    abilities: [
      {
        id: 'tap_g',
        kind: AbilityKind.Mana,
        text: '{T}: Add {G}.',
        costs: [{ kind: CostComponentKind.TapSource }],
        produces: { [ManaType.Green]: 1 },
      },
    ],
    keywords: [],
    power: 1,
    toughness: 1,
    loyalty: null,
    defense: null,
  };
}

function makeCreature(
  name: string,
  cost: string,
  color: Color,
  power: number,
  toughness: number,
  keywords: readonly Keyword[] = [],
  isLegendary = false,
): CardCharacteristics {
  const manaCost = parseManaCost(cost);
  return {
    name,
    manaCost,
    manaValue:
      manaCost.generic + manaCost.W + manaCost.U + manaCost.B + manaCost.R + manaCost.G + manaCost.C,
    colors: [color],
    colorIdentity: [color],
    supertypes: isLegendary ? [Supertype.Legendary] : [],
    cardTypes: [CardType.Creature],
    subtypes: ['Soldier'],
    oracleText: keywords.join(', '),
    abilities: [],
    keywords,
    power,
    toughness,
    loyalty: null,
    defense: null,
  };
}

function makeArcSpark(mana: ManaType, color: Color): CardCharacteristics {
  const manaCost = parseManaCost(`{${mana}}`);
  return {
    name: 'Arc Spark',
    manaCost,
    manaValue: 1,
    colors: [color],
    colorIdentity: [color],
    supertypes: [],
    cardTypes: [CardType.Instant],
    subtypes: [],
    oracleText: 'Deal 2 damage to any target.',
    abilities: [
      {
        id: 'arc_spark_spell',
        kind: AbilityKind.Spell,
        text: 'Deal 2 damage to any target.',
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
            amount: 2,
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

/**
 * Builds format-accurate decks exercising Guide of Souls, Phelia, animated creature-lands
 * (Dryad Arbor), instants, creatures, and strict 100-card Commander / 60+15 60-card pools.
 */
export function buildAuditorDecks(format: AuditFormatMode): readonly PlayerDeckInput[] {
  const plains = makeBasicLand('Plains', Color.White, ManaType.White);
  const dryadArbor = makeDryadArbor();
  const guide = createGuideOfSouls();
  const phelia = createPheliaExuberantShepherd();
  const scout = makeCreature('Swift Scout', '{W}', Color.White, 2, 1, [Keyword.Haste]);
  const bear = makeCreature('Stalwart Bear', '{1}{W}', Color.White, 2, 2, []);
  const flyer = makeCreature('Sky Striker', '{2}{W}', Color.White, 3, 2, [Keyword.Flying]);
  const spark = makeArcSpark(ManaType.White, Color.White);

  if (format === 'commander') {
    const seats: { readonly id: PlayerId; readonly name: string }[] = [
      { id: 'p1', name: 'White Energy' },
      { id: 'p2', name: 'Shepherd Blink' },
      { id: 'p3', name: 'White Tempo' },
      { id: 'p4', name: 'White Flyers' },
    ];
    return seats.map((seat) => {
      const cmd: DeckCardEntry = {
        cardDefId: `${seat.id}_cmd`,
        base: makeCreature(`${seat.name} Champion`, '{2}{W}', Color.White, 4, 4, [Keyword.Vigilance], true),
      };
      const lib: DeckCardEntry[] = [];
      // 38 Plains + 2 Dryad Arbor = 40 lands
      for (let i = 0; i < 38; i += 1) lib.push({ cardDefId: `${seat.id}_plains_${i}`, base: plains });
      for (let i = 0; i < 2; i += 1) lib.push({ cardDefId: `${seat.id}_arbor_${i}`, base: dryadArbor });
      // Include Guide of Souls & Phelia prominently so attack triggers & targeting fire in live games
      for (let i = 0; i < 6; i += 1) lib.push({ cardDefId: `${seat.id}_guide_${i}`, base: guide });
      for (let i = 0; i < 6; i += 1) lib.push({ cardDefId: `${seat.id}_phelia_${i}`, base: phelia });
      for (let i = 0; i < 16; i += 1) lib.push({ cardDefId: `${seat.id}_scout_${i}`, base: scout });
      for (let i = 0; i < 14; i += 1) lib.push({ cardDefId: `${seat.id}_bear_${i}`, base: bear });
      for (let i = 0; i < 9; i += 1) lib.push({ cardDefId: `${seat.id}_flyer_${i}`, base: flyer });
      for (let i = 0; i < 8; i += 1) lib.push({ cardDefId: `${seat.id}_spark_${i}`, base: spark });
      // Exact 99 library + 1 commander = 100 cards
      return {
        playerId: seat.id,
        name: seat.name,
        commanders: [cmd],
        library: lib,
        sideboard: [],
      };
    });
  }

  // 60-card + 15-card sideboard format
  const make60Deck = (id: PlayerId, name: string): PlayerDeckInput => {
    const lib: DeckCardEntry[] = [];
    for (let i = 0; i < 22; i += 1) lib.push({ cardDefId: `${id}_plains_${i}`, base: plains });
    for (let i = 0; i < 2; i += 1) lib.push({ cardDefId: `${id}_arbor_${i}`, base: dryadArbor });
    for (let i = 0; i < 4; i += 1) lib.push({ cardDefId: `${id}_guide_${i}`, base: guide });
    for (let i = 0; i < 4; i += 1) lib.push({ cardDefId: `${id}_phelia_${i}`, base: phelia });
    for (let i = 0; i < 10; i += 1) lib.push({ cardDefId: `${id}_scout_${i}`, base: scout });
    for (let i = 0; i < 8; i += 1) lib.push({ cardDefId: `${id}_bear_${i}`, base: bear });
    for (let i = 0; i < 6; i += 1) lib.push({ cardDefId: `${id}_flyer_${i}`, base: flyer });
    for (let i = 0; i < 4; i += 1) lib.push({ cardDefId: `${id}_spark_${i}`, base: spark });

    const sb: DeckCardEntry[] = [];
    for (let i = 0; i < 15; i += 1) {
      sb.push({
        cardDefId: `${id}_sb_hate_${i}`,
        base: makeCreature(`Sideboard Tech ${i}`, '{1}{W}', Color.White, 2, 2, []),
      });
    }
    return { playerId: id, name, commanders: [], library: lib, sideboard: sb };
  };

  return [make60Deck('p1', 'Boros Energy P1'), make60Deck('p2', 'Boros Energy P2')];
}

function getActingPlayerId(state: GameState): PlayerId | null {
  if (state.gameOver) return null;
  if (state.pendingChoice !== null) return state.pendingChoice.playerId;
  if (
    state.step === TurnStep.DeclareAttackers &&
    state.combat !== null &&
    !state.combat.attackersDeclared
  ) {
    return state.activePlayerId;
  }
  if (
    state.step === TurnStep.DeclareBlockers &&
    state.combat !== null &&
    state.combat.defendersPendingBlockDeclaration.length > 0
  ) {
    return state.combat.defendersPendingBlockDeclaration[0] ?? null;
  }
  return state.priorityPlayerId;
}

function cloneDeckForSeat(deck: PlayerDeckInput, seatId: PlayerId): PlayerDeckInput {
  return {
    ...deck,
    playerId: seatId,
  };
}

/**
 * Builds a deterministic round-robin matchup schedule across all registered decks
 * so every deck gets balanced representation across `--games`.
 */
export function buildRoundRobinMatchupSchedule(
  decks: readonly PlayerDeckInput[],
  playersPerGame: 2 | 4,
): readonly (readonly PlayerDeckInput[])[] {
  if (decks.length === 0) return [];
  if (playersPerGame === 2) {
    if (decks.length === 1) {
      const d = decks[0]!;
      return [[cloneDeckForSeat(d, 'p1'), cloneDeckForSeat(d, 'p2')]];
    }
    const pairs: (readonly PlayerDeckInput[])[] = [];
    for (let i = 0; i < decks.length; i += 1) {
      for (let j = 0; j < decks.length; j += 1) {
        if (i === j) continue;
        pairs.push([cloneDeckForSeat(decks[i]!, 'p1'), cloneDeckForSeat(decks[j]!, 'p2')]);
      }
    }
    return pairs;
  }

  // 4-player pods: rotate seatings deterministically so every deck appears in every seat evenly
  const seatIds: readonly PlayerId[] = ['p1', 'p2', 'p3', 'p4'];
  const pods: (readonly PlayerDeckInput[])[] = [];
  for (let offset = 0; offset < decks.length; offset += 1) {
    const pod = seatIds.map((seatId, seatIdx) =>
      cloneDeckForSeat(decks[(offset + seatIdx) % decks.length]!, seatId),
    );
    pods.push(pod);
  }
  return pods;
}

export function runAuditedGame(params: {
  readonly format: AuditFormatMode;
  readonly seed: number;
  readonly maxTurns: number;
  readonly check: AuditCheckSelection;
  readonly bot: SimBotMode;
  readonly contracts: CardContractsCache;
  readonly reportOnly: boolean;
  readonly failureOutputDir: string;
  readonly decks?: readonly PlayerDeckInput[];
}): AuditedGameResult {
  const decks = params.decks ?? buildAuditorDecks(params.format);
  const configOverrides = getEngineConfigOverridesForFormat(
    params.format === 'commander' ? 'EDH4' : 'DUEL60',
  );
  const init = createInitialGameState(decks, params.seed, configOverrides);
  const initialState = init.state;

  const ledger = createAuditLedger();
  ledger.recordEvents(initialState, init.events);

  // Advance out of initial Untap into Turn 1 Upkeep
  const stepped0 = advanceStep(initialState);
  let state = stepped0.nextState;
  ledger.recordEvents(state, stepped0.events);

  let botRng = createRngState((params.seed ^ 0x9e3779b9) >>> 0);
  const heuristicBot = createHeuristicBot();
  const fuzzBot = createRandomFuzzBot();
  const pickPolicy = (idx: number): BotPolicy =>
    params.bot === 'heuristic'
      ? heuristicBot
      : params.bot === 'fuzz'
        ? fuzzBot
        : idx % 2 === 0
          ? heuristicBot
          : fuzzBot;

  const actionTrace: Action[] = [];
  const maxTotalActions = Math.max(params.maxTurns * decks.length * 40, 200);

  for (let i = 0; i < maxTotalActions; i += 1) {
    if (state.gameOver || state.turnNumber > params.maxTurns) {
      break;
    }

    const actor = getActingPlayerId(state);
    if (actor === null) {
      const adv = advanceStep(state);
      state = adv.nextState;
      ledger.recordEvents(state, adv.events);
      continue;
    }

    const idx = Math.max(0, state.turnOrder.indexOf(actor));
    const chosen = pickPolicy(idx).chooseAction(state, actor, botRng);
    botRng = chosen.nextRng;
    if (chosen.action === null) {
      break;
    }

    ledger.recordAction(state, chosen.action);
    actionTrace.push(chosen.action);

    const res = dispatchAction(state, chosen.action);
    if (res.errors.length > 0) {
      break;
    }

    state = res.nextState;
    ledger.recordEvents(state, res.events);
    ledger.recordSbaCheck(state, assertSbaQuiescence(state).length);
  }

  ledger.recordLayerEval(state);

  const violations = runAuditChecks(
    {
      seed: params.seed,
      format: params.format,
      ledger,
      contracts: params.contracts,
      initialDecks: decks,
      initialState,
      finalState: state,
    },
    params.check,
  );

  let dumpPath: string | undefined;
  if (violations.length > 0 && !params.reportOnly) {
    dumpPath = saveAuditFailureDump(params.failureOutputDir, {
      seed: params.seed,
      format: params.format,
      check: params.check,
      turnsPlayed: state.turnNumber,
      actionsExecuted: actionTrace.length,
      violations,
      ledgerTail: ledger.toSerializableEntries(150),
      actionTraceTail: actionTrace.slice(-80),
      finalState: state,
    });
  }

  return {
    seed: params.seed,
    turnsPlayed: state.turnNumber,
    actionsExecuted: actionTrace.length,
    winnerId: state.winnerId,
    violations,
    ...(dumpPath !== undefined ? { dumpPath } : {}),
  };
}

export function runAuditorBatch(args: ParsedAuditorCliArgs): AuditBatchSummary {
  const contracts = loadCardContracts();
  const registeredDecks = buildAuditorDecks(args.format);
  const playersPerGame: 2 | 4 = args.format === 'commander' ? 4 : 2;
  const schedule = buildRoundRobinMatchupSchedule(registeredDecks, playersPerGame);

  const coverageWarning =
    args.seed === undefined && args.games < registeredDecks.length
      ? `Warning: --games=${args.games} is smaller than ${registeredDecks.length} registered decks; not all decks will be covered in this run.`
      : undefined;

  const coverageMap = new Map<string, { gamesPlayed: number; violationsFound: number }>();
  for (const d of registeredDecks) {
    coverageMap.set(d.name, { gamesPlayed: 0, violationsFound: 0 });
  }

  const seeds =
    args.seed !== undefined
      ? [args.seed]
      : Array.from({ length: args.games }, (_, idx) => idx + 1);

  const allViolations: AuditViolation[] = [];
  const dumpPaths: string[] = [];
  let cleanGames = 0;

  for (let i = 0; i < seeds.length; i += 1) {
    const seed = seeds[i]!;
    const matchupDecks = schedule.length > 0 ? schedule[i % schedule.length] : undefined;
    const res = runAuditedGame({
      format: args.format,
      seed,
      maxTurns: args.maxTurns,
      check: args.check,
      bot: args.bot,
      contracts,
      reportOnly: args.reportOnly,
      failureOutputDir: args.failureOutputDir,
      ...(matchupDecks !== undefined ? { decks: matchupDecks } : {}),
    });

    if (matchupDecks) {
      for (const deck of matchupDecks) {
        const cur = coverageMap.get(deck.name) ?? { gamesPlayed: 0, violationsFound: 0 };
        cur.gamesPlayed += 1;
        cur.violationsFound += res.violations.length;
        coverageMap.set(deck.name, cur);
      }
    }

    if (res.violations.length === 0) {
      cleanGames += 1;
    } else {
      allViolations.push(...res.violations);
      if (res.dumpPath) dumpPaths.push(res.dumpPath);
    }
  }

  const deckCoverage: DeckCoverageEntry[] = [...coverageMap.entries()].map(([deckName, stats]) => ({
    deckName,
    gamesPlayed: stats.gamesPlayed,
    violationsFound: stats.violationsFound,
  }));

  return {
    format: args.format,
    check: args.check,
    gamesRun: seeds.length,
    cleanGames,
    gamesWithViolations: seeds.length - cleanGames,
    totalViolations: allViolations.length,
    grouped: groupViolations(allViolations),
    dumpPaths,
    deckCoverage,
    ...(coverageWarning !== undefined ? { coverageWarning } : {}),
  };
}

function runCli(): void {
  const args = parseAuditorCliArgs(process.argv.slice(2));
  const summary = runAuditorBatch(args);
  console.log(formatPhoneReadableReport(summary));
  process.exitCode = summary.totalViolations > 0 ? 1 : 0;
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  runCli();
}
