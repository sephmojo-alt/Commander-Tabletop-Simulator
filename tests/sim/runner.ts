/**
 * Commander Tabletop Simulator — Seeded Headless CLI Simulation Runner
 *
 * Runs deterministic 2-player and 4-player headless games, checks all
 * invariants after every action, and dumps failing seeds to
 * `tests/sim/failures/seed-<N>.json`.
 *
 * Usage:
 *   npx tsx tests/sim/runner.ts --mode=4p --seeds=1..20 --bot=heuristic --max-turns=30
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseManaCost } from '../../src/engine/mana';
import { dispatchAction } from '../../src/engine/priority';
import { createRngState } from '../../src/engine/rng';
import { createInitialGameState } from '../../src/engine/state';
import { advanceStep } from '../../src/engine/turn';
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
  type GameState,
  type PlayerDeckInput,
  type PlayerId,
} from '../../src/engine/types';
import {
  chooseAndDispatchSafeBotAction,
  createHeuristicBot,
  createRandomFuzzBot,
  getPriorityWindowKey,
  type BotPolicy,
} from './botPolicies';
import {
  assertAllInvariants,
  computeNormalizedStateHash,
  type InvariantViolation,
} from './invariants';

export type SimMode = '2p' | '4p';
export type SimBotMode = 'heuristic' | 'fuzz' | 'mixed';

export interface SimRunOptions {
  readonly mode: SimMode;
  readonly seed: number;
  readonly bot: SimBotMode;
  readonly maxTurns: number;
  readonly failureOutputDir?: string;
  /** Optional test hook to inject custom invariant checks in unit tests. */
  readonly extraInvariantCheck?: (
    state: GameState,
    actionIndex: number,
  ) => readonly InvariantViolation[];
}

export interface SimFailureDump {
  readonly seed: number;
  readonly mode: SimMode;
  readonly bot: SimBotMode;
  readonly maxTurns: number;
  readonly failedAtActionIndex: number;
  readonly violations: readonly InvariantViolation[];
  readonly actionTrace: readonly Action[];
  readonly finalState: GameState;
}

export interface SimRunSummary {
  readonly seed: number;
  readonly passed: boolean;
  readonly turnsPlayed: number;
  readonly actionsExecuted: number;
  readonly winnerId: PlayerId | null;
  readonly isDraw: boolean;
  readonly failureFilePath?: string;
  readonly violations: readonly InvariantViolation[];
}

function makeBasicLand(name: string, subtype: string, color: Color, mana: ManaType): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [color],
    supertypes: [Supertype.Basic],
    cardTypes: [CardType.Land],
    subtypes: [subtype],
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

function makeCreatureCard(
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
      manaCost.generic +
      manaCost.W +
      manaCost.U +
      manaCost.B +
      manaCost.R +
      manaCost.G +
      manaCost.C,
    colors: [color],
    colorIdentity: [color],
    supertypes: isLegendary ? [Supertype.Legendary] : [],
    cardTypes: [CardType.Creature],
    subtypes: ['Warrior'],
    oracleText: keywords.join(', '),
    abilities: [],
    keywords,
    power,
    toughness,
    loyalty: null,
    defense: null,
  };
}

function makeDamageInstant(name: string, cost: string, color: Color, amount: number): CardCharacteristics {
  const manaCost = parseManaCost(cost);
  return {
    name,
    manaCost,
    manaValue: manaCost.generic + manaCost.R + manaCost.B + manaCost.W + manaCost.U + manaCost.G,
    colors: [color],
    colorIdentity: [color],
    supertypes: [],
    cardTypes: [CardType.Instant],
    subtypes: [],
    oracleText: `Deal ${amount} damage to any target.`,
    abilities: [
      {
        id: `${name.toLowerCase().replace(/\s+/g, '_')}_spell`,
        kind: AbilityKind.Spell,
        text: `Deal ${amount} damage to any target.`,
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
            amount,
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

function makeDrawSorcery(name: string, cost: string, color: Color, count: number): CardCharacteristics {
  const manaCost = parseManaCost(cost);
  return {
    name,
    manaCost,
    manaValue: manaCost.generic + manaCost.U + manaCost.G + manaCost.W + manaCost.B + manaCost.R,
    colors: [color],
    colorIdentity: [color],
    supertypes: [],
    cardTypes: [CardType.Sorcery],
    subtypes: [],
    oracleText: `Draw ${count} cards.`,
    abilities: [
      {
        id: `${name.toLowerCase().replace(/\s+/g, '_')}_spell`,
        kind: AbilityKind.Spell,
        text: `Draw ${count} cards.`,
        targetSpecs: [],
        effects: [{ kind: EffectPrimitiveKind.Draw, recipient: { kind: 'CONTROLLER' }, count }],
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function buildStarterDeck(
  playerId: PlayerId,
  name: string,
  color: Color,
  mana: ManaType,
  landName: string,
): PlayerDeckInput {
  const land = makeBasicLand(landName, landName, color, mana);
  const commander = makeCreatureCard(
    `${name}'s Champion`,
    `{2}{${mana}}`,
    color,
    4,
    4,
    [Keyword.Vigilance],
    true,
  );

  const library: { readonly cardDefId: string; readonly base: CardCharacteristics }[] = [];
  for (let i = 0; i < 18; i += 1) {
    library.push({ cardDefId: `${playerId}_land_${i}`, base: land });
  }
  for (let i = 0; i < 6; i += 1) {
    library.push({
      cardDefId: `${playerId}_scout_${i}`,
      base: makeCreatureCard('Swift Scout', `{${mana}}`, color, 2, 1, [Keyword.Haste]),
    });
  }
  for (let i = 0; i < 6; i += 1) {
    library.push({
      cardDefId: `${playerId}_bear_${i}`,
      base: makeCreatureCard('Stalwart Bear', `{1}{${mana}}`, color, 2, 2, []),
    });
  }
  for (let i = 0; i < 4; i += 1) {
    library.push({
      cardDefId: `${playerId}_flyer_${i}`,
      base: makeCreatureCard('Sky Striker', `{2}{${mana}}`, color, 3, 2, [Keyword.Flying]),
    });
  }
  for (let i = 0; i < 4; i += 1) {
    library.push({
      cardDefId: `${playerId}_bolt_${i}`,
      base: makeDamageInstant('Arc Spark', `{${mana}}`, color, 2),
    });
  }
  for (let i = 0; i < 2; i += 1) {
    library.push({
      cardDefId: `${playerId}_draw_${i}`,
      base: makeDrawSorcery('Insight', `{1}{${mana}}`, color, 2),
    });
  }

  return {
    playerId,
    name,
    commanders: [{ cardDefId: `${playerId}_cmd`, base: commander }],
    library,
  };
}

export function createStarterTestDecks(mode: SimMode): readonly PlayerDeckInput[] {
  const decks: PlayerDeckInput[] = [
    buildStarterDeck('p1', 'Red Aggro', Color.Red, ManaType.Red, 'Mountain'),
    buildStarterDeck('p2', 'Green Stompy', Color.Green, ManaType.Green, 'Forest'),
  ];
  if (mode === '4p') {
    decks.push(
      buildStarterDeck('p3', 'White Skies', Color.White, ManaType.White, 'Plains'),
      buildStarterDeck('p4', 'Blue Tempo', Color.Blue, ManaType.Blue, 'Island'),
    );
  }
  return decks;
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

function writeFailureDump(outputDir: string, dump: SimFailureDump): string {
  fs.mkdirSync(outputDir, { recursive: true });
  const filePath = path.join(outputDir, `seed-${dump.seed}.json`);
  fs.writeFileSync(filePath, `${JSON.stringify(dump, null, 2)}\n`, 'utf8');
  return filePath;
}

export function runSeededSimulation(options: SimRunOptions): SimRunSummary {
  const decks = createStarterTestDecks(options.mode);
  const init = createInitialGameState(decks, options.seed);
  // Advance past initial Turn 1 Untap (no priority window) into Upkeep
  let state = advanceStep(init.state).nextState;

  let botRng = createRngState((options.seed ^ 0x9e3779b9) >>> 0);
  const heuristicBot = createHeuristicBot();
  const fuzzBot = createRandomFuzzBot();

  const pickPolicy = (playerIdx: number): BotPolicy => {
    if (options.bot === 'heuristic') return heuristicBot;
    if (options.bot === 'fuzz') return fuzzBot;
    return playerIdx % 2 === 0 ? heuristicBot : fuzzBot;
  };

  const actionTrace: Action[] = [];
  const repeatedStateHashes: Record<string, number> = {};
  let stepActionCount = 0;
  let lastStepKey = `${state.turnNumber}:${state.step}`;
  let lastPriorityWindowKey = '';
  const rejectedActionKeys = new Set<string>();
  const failureDir = options.failureOutputDir ?? path.join('tests', 'sim', 'failures');

  const maxTotalActions = Math.max(options.maxTurns * decks.length * 40, 200);

  for (let i = 0; i < maxTotalActions; i += 1) {
    if (state.gameOver || state.turnNumber > options.maxTurns) {
      break;
    }

    const actor = getActingPlayerId(state);
    if (actor === null) {
      const stepped = advanceStep(state);
      state = stepped.nextState;
      continue;
    }

    const windowKey = getPriorityWindowKey(state, actor);
    if (windowKey !== lastPriorityWindowKey) {
      rejectedActionKeys.clear();
      lastPriorityWindowKey = windowKey;
    }

    const playerIdx = Math.max(0, state.turnOrder.indexOf(actor));
    const policy = pickPolicy(playerIdx);
    const safe = chooseAndDispatchSafeBotAction(
      policy,
      state,
      actor,
      botRng,
      rejectedActionKeys,
    );
    botRng = safe.nextRng;

    if (safe.action === null || safe.result === null) {
      const violation: InvariantViolation = {
        code: 'INFINITE_LOOP',
        message: `Acting player "${actor}" has zero legal actions in non-terminal state`,
        details: { actor, turnNumber: state.turnNumber, step: state.step },
      };
      const filePath = writeFailureDump(failureDir, {
        seed: options.seed,
        mode: options.mode,
        bot: options.bot,
        maxTurns: options.maxTurns,
        failedAtActionIndex: actionTrace.length,
        violations: [violation],
        actionTrace,
        finalState: state,
      });
      return {
        seed: options.seed,
        passed: false,
        turnsPlayed: state.turnNumber,
        actionsExecuted: actionTrace.length,
        winnerId: state.winnerId,
        isDraw: state.isDraw,
        failureFilePath: filePath,
        violations: [violation],
      };
    }

    actionTrace.push(safe.action);
    const res = safe.result;

    if (res.errors.length > 0) {
      const violation: InvariantViolation = {
        code: 'INFINITE_LOOP',
        message: `Legal action returned EngineError: ${res.errors.map((e) => `${e.code}:${e.message}`).join('; ')}`,
        details: { action: safe.action, errors: res.errors },
      };
      const filePath = writeFailureDump(failureDir, {
        seed: options.seed,
        mode: options.mode,
        bot: options.bot,
        maxTurns: options.maxTurns,
        failedAtActionIndex: actionTrace.length - 1,
        violations: [violation],
        actionTrace,
        finalState: state,
      });
      return {
        seed: options.seed,
        passed: false,
        turnsPlayed: state.turnNumber,
        actionsExecuted: actionTrace.length,
        winnerId: state.winnerId,
        isDraw: state.isDraw,
        failureFilePath: filePath,
        violations: [violation],
      };
    }

    state = res.nextState;

    const stepKey = `${state.turnNumber}:${state.step}`;
    if (stepKey !== lastStepKey) {
      stepActionCount = 0;
      lastStepKey = stepKey;
    } else {
      stepActionCount += 1;
    }

    const hash = computeNormalizedStateHash(state);
    repeatedStateHashes[hash] = (repeatedStateHashes[hash] ?? 0) + 1;

    const violations: InvariantViolation[] = [
      ...assertAllInvariants(state, res.events, {
        stepActionCount,
        repeatedStateHashes,
        maxRepeatedStates: 8,
        maxStepActions: state.config.maxActionsPerStep,
      }),
      ...(options.extraInvariantCheck ? options.extraInvariantCheck(state, i) : []),
    ];

    if (violations.length > 0) {
      const filePath = writeFailureDump(failureDir, {
        seed: options.seed,
        mode: options.mode,
        bot: options.bot,
        maxTurns: options.maxTurns,
        failedAtActionIndex: actionTrace.length - 1,
        violations,
        actionTrace,
        finalState: state,
      });
      return {
        seed: options.seed,
        passed: false,
        turnsPlayed: state.turnNumber,
        actionsExecuted: actionTrace.length,
        winnerId: state.winnerId,
        isDraw: state.isDraw,
        failureFilePath: filePath,
        violations,
      };
    }
  }

  return {
    seed: options.seed,
    passed: true,
    turnsPlayed: state.turnNumber,
    actionsExecuted: actionTrace.length,
    winnerId: state.winnerId,
    isDraw: state.isDraw,
    violations: [],
  };
}

export interface ParsedCliArgs {
  readonly mode: SimMode;
  readonly seeds: readonly number[];
  readonly bot: SimBotMode;
  readonly maxTurns: number;
  readonly failureOutputDir: string;
}

export function parseRunnerCliArgs(argv: readonly string[]): ParsedCliArgs {
  let mode: SimMode = '4p';
  let bot: SimBotMode = 'heuristic';
  let maxTurns = 120;
  let seeds: number[] = [1, 2, 3, 4, 5];
  let failureOutputDir = path.join('tests', 'sim', 'failures');

  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      const val = arg.slice('--mode='.length);
      if (val === '2p' || val === '4p') mode = val;
    } else if (arg.startsWith('--players=')) {
      const val = Number.parseInt(arg.slice('--players='.length), 10);
      if (val === 2) mode = '2p';
      else if (val === 4) mode = '4p';
    } else if (arg.startsWith('--games=')) {
      const n = Number.parseInt(arg.slice('--games='.length), 10);
      if (Number.isInteger(n) && n > 0) {
        seeds = Array.from({ length: n }, (_, idx) => idx + 1);
      }
    } else if (arg.startsWith('--bot=')) {
      const val = arg.slice('--bot='.length);
      if (val === 'heuristic' || val === 'fuzz' || val === 'mixed') bot = val;
    } else if (arg.startsWith('--max-turns=')) {
      const n = Number.parseInt(arg.slice('--max-turns='.length), 10);
      if (Number.isInteger(n) && n > 0) maxTurns = n;
    } else if (arg.startsWith('--seed=')) {
      const n = Number.parseInt(arg.slice('--seed='.length), 10);
      if (Number.isInteger(n)) seeds = [n];
    } else if (arg.startsWith('--seeds=')) {
      const raw = arg.slice('--seeds='.length);
      if (raw.includes('..')) {
        const [startStr, endStr] = raw.split('..');
        const start = Number.parseInt(startStr ?? '1', 10);
        const end = Number.parseInt(endStr ?? '1', 10);
        if (Number.isInteger(start) && Number.isInteger(end) && end >= start) {
          seeds = Array.from({ length: end - start + 1 }, (_, idx) => start + idx);
        }
      } else {
        seeds = raw
          .split(',')
          .map((s) => Number.parseInt(s.trim(), 10))
          .filter((n) => Number.isInteger(n));
      }
    } else if (arg.startsWith('--failures-dir=')) {
      failureOutputDir = arg.slice('--failures-dir='.length);
    }
  }

  return { mode, seeds, bot, maxTurns, failureOutputDir };
}

function runCli(): void {
  const parsed = parseRunnerCliArgs(process.argv.slice(2));
  let failures = 0;

  for (const seed of parsed.seeds) {
    const summary = runSeededSimulation({
      mode: parsed.mode,
      seed,
      bot: parsed.bot,
      maxTurns: parsed.maxTurns,
      failureOutputDir: parsed.failureOutputDir,
    });
    const status = summary.passed ? 'PASS' : 'FAIL';
    console.log(
      `[${status}] mode=${parsed.mode} bot=${parsed.bot} seed=${seed} turns=${summary.turnsPlayed} actions=${summary.actionsExecuted} winner=${summary.winnerId ?? 'none'}${summary.failureFilePath ? ` dump=${summary.failureFilePath}` : ''}`,
    );
    if (!summary.passed) {
      failures += 1;
    }
  }

  process.exitCode = failures > 0 ? 1 : 0;
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  runCli();
}
