/**
 * Commander Tabletop Simulator — Event-Sourced Audit -> Autofix -> Verify Loop
 *
 * Wraps the standalone Event-Sourced Rules Auditor (`cli.ts`) and local Ollama
 * self-healing loop (`autofix.ts` patch sanitizer + escalation logger) into one
 * automated command:
 *
 *   npm run audit:auto -- --format=commander --games=25 --check=all --push
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createBloodMoon,
  createGalvanicDischarge,
  createGuideOfSouls,
  createOcelotPride,
  createPheliaExuberantShepherd,
  createRestInPeace,
  createSimicGrowthChamber,
  createWinotaJoinerOfForces,
} from '../../../src/data/cardPrimitives';
import {
  buildPlayerDeckInput,
  parseDecklistText,
  type DeckCatalogEntry,
} from '../../../src/data/deckParser';
import type { ConfiguredFormatId } from '../../../src/data/formats';
import { mapScryfallCardToDeckEntry } from '../../../src/data/scryfallMapper';
import type { CardCharacteristics, PlayerDeckInput } from '../../../src/engine/types';
import {
  DEFAULT_OLLAMA_MODEL,
  HARD_MAX_RETRIES,
  formatEscalationRow,
  parseOllamaPatches,
  type EscalationEntry,
} from '../autofix';
import type { SimBotMode } from '../runner';
import {
  DEFAULT_BUG_HISTORY_PATH,
  isFixedBugRegressed,
  loadBugHistory,
  saveBugHistory,
  shouldSkipEscalatedBug,
  upsertBugHistoryEntry,
  type BugHistoryFile,
} from './bugHistory';
import { loadCardContracts, type CardContractsCache } from './cardContracts';
import { getOracleCard } from './mtgDataLookup';
import {
  formatAuditCheckSelection,
  parseAuditCheckSelection,
  type AuditCheckName,
  type AuditCheckSelection,
  type AuditFormatMode,
} from './checks';
import {
  buildAuditorDecks,
  normalizeAuditFormat,
  runAuditedGame,
  runAuditorBatch,
  type AuditedGameResult,
  type ParsedAuditorCliArgs,
} from './cli';
import type {
  AuditBatchSummary,
  CardCoverageSummary,
  DeckCoverageEntry,
  GroupedAuditViolation,
} from './report';

export const DEFAULT_GENERATE_OLLAMA_URL = 'http://127.0.0.1:11434/api/generate';
export const DEFAULT_AGY_COMPLEX_MODEL = 'gemini-4-neon-high';
export const DEFAULT_AGY_SIMPLE_MODEL = 'gemini-4-hydrogen-medium';
export const DEFAULT_AGY_MODEL = DEFAULT_AGY_COMPLEX_MODEL;
export const OLLAMA_TIMEOUT_MS = 90_000;
export const SUBPROCESS_TIMEOUT_MS = 60_000;
export const AGY_TIMEOUT_MS = 320_000;

const COMPLEX_CHECK_CATEGORIES: ReadonlySet<AuditCheckName> = new Set(['layers', 'apnap', 'sba']);
const CATEGORY_PRIORITY: Readonly<Record<AuditCheckName, number>> = {
  layers: 0,
  apnap: 1,
  sba: 2,
  'clause-contract': 3,
  triggers: 4,
  targets: 5,
  format: 6,
};

export interface ParsedAutoLoopArgs {
  readonly format: AuditFormatMode;
  readonly games: number;
  readonly maxTurns: number;
  readonly check: AuditCheckSelection;
  readonly push: boolean;
  readonly escalateToAgy: boolean;
  readonly agyComplexModel: string;
  readonly agySimpleModel: string;
  readonly maxEscalations: number;
  readonly skipLocalComplex: boolean;
  readonly bot: SimBotMode;
  readonly seed?: number;
  readonly deckFile?: string;
  readonly bo3: boolean;
  readonly semanticJudge: boolean;
  readonly semanticJudgeModel?: string;
  readonly semanticJudgeEndpoint?: string;
  readonly failureOutputDir: string;
  readonly regressionsDir: string;
  readonly escalationsFile: string;
  readonly bugHistoryFile: string;
}

export interface AgyCallResult {
  readonly ok: boolean;
  readonly status?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly error?: string;
  readonly stdout: string;
  readonly stderr: string;
}

export interface AutoLoopDeps {
  readonly execGit: (args: readonly string[]) => {
    readonly ok: boolean;
    readonly stdout: string;
    readonly stderr: string;
  };
  readonly callOllamaGenerate: (
    prompt: string,
    model: string,
    ollamaUrl: string,
  ) => Promise<string>;
  readonly runBatch: (args: ParsedAuditorCliArgs) => AuditBatchSummary;
  readonly runSingleAudit: (params: {
    readonly format: AuditFormatMode;
    readonly seed: number;
    readonly maxTurns: number;
    readonly check: AuditCheckSelection;
    readonly bot: SimBotMode;
    readonly contracts: CardContractsCache;
    readonly reportOnly: boolean;
    readonly failureOutputDir: string;
    readonly decks?: readonly PlayerDeckInput[];
    readonly semanticJudge?: boolean;
    readonly semanticJudgeOptions?: import('./semanticJudge').SemanticJudgeOptions;
  }) => AuditedGameResult;
  readonly runVitest: () => { readonly ok: boolean; readonly output: string };
  readonly readFile: (filePath: string) => string;
  readonly writeFile: (filePath: string, content: string) => void;
  readonly fileExists: (filePath: string) => boolean;
  readonly moveFile: (fromPath: string, toPath: string) => void;
  readonly appendEscalation: (entry: EscalationEntry) => void;
  readonly removeEscalation: (seedOrTicket: string) => void;
  readonly loadHistory: (filePath: string) => BugHistoryFile;
  readonly saveHistory: (history: BugHistoryFile, filePath: string) => void;
  readonly callAgy: (prompt: string, agyModel: string) => AgyCallResult;
  readonly log: (line: string) => void;
}

export interface UniqueBugFixOutcome {
  readonly signature: string;
  readonly slug: string;
  readonly branchName: string;
  readonly sampleSeed: number;
  readonly duplicateCount: number;
  readonly fixed: boolean;
  readonly attempts: number;
  readonly committedHash?: string;
  readonly movedToRegressionPath?: string;
  readonly escalated: boolean;
  readonly skipped?: boolean;
  readonly compilerGap?: boolean;
  readonly regression?: boolean;
  readonly error?: string;
}

export interface AutoLoopSummary {
  readonly format: AuditFormatMode;
  readonly check: AuditCheckSelection;
  readonly gamesRun: number;
  readonly cleanGames: number;
  readonly uniqueBugsFound: number;
  readonly totalViolations: number;
  readonly autoFixed: number;
  readonly escalated: number;
  readonly compilerCoverageGaps?: number;
  readonly skippedAlreadyEscalated: number;
  readonly regressionsDetected: number;
  readonly outcomes: readonly UniqueBugFixOutcome[];
  readonly deckCoverage?: readonly DeckCoverageEntry[];
  readonly cardCoverage?: CardCoverageSummary;
}

export function parseAutoLoopCliArgs(argv: readonly string[]): ParsedAutoLoopArgs {
  let format: AuditFormatMode = 'commander';
  let games = 25;
  let maxTurns = 120;
  let check: AuditCheckSelection = 'all';
  let push = false;
  let escalateToAgy = false;
  let agyComplexModel = DEFAULT_AGY_COMPLEX_MODEL;
  let agySimpleModel = DEFAULT_AGY_SIMPLE_MODEL;
  let maxEscalations = 3;
  let skipLocalComplex = true;
  let bot: SimBotMode = 'heuristic';
  let seed: number | undefined;
  let deckFile: string | undefined;
  let bo3 = false;
  let semanticJudge = false;
  let semanticJudgeModel: string | undefined;
  let semanticJudgeEndpoint: string | undefined;
  let failureOutputDir = path.join('tests', 'sim', 'failures');
  let regressionsDir = path.join('tests', 'sim', 'regressions');
  let escalationsFile = 'ESCALATIONS.md';
  let bugHistoryFile = DEFAULT_BUG_HISTORY_PATH;

  for (const arg of argv) {
    if (arg === '--push') {
      push = true;
    } else if (arg === '--bo3') {
      bo3 = true;
    } else if (arg === '--semantic-judge') {
      semanticJudge = true;
    } else if (arg.startsWith('--semantic-judge-model=')) {
      const val = arg.slice('--semantic-judge-model='.length).trim();
      if (val) semanticJudgeModel = val;
    } else if (arg.startsWith('--semantic-judge-endpoint=')) {
      const val = arg.slice('--semantic-judge-endpoint='.length).trim();
      if (val) semanticJudgeEndpoint = val;
    } else if (arg === '--escalate-to-agy') {
      escalateToAgy = true;
    } else if (arg === '--skip-local-complex') {
      skipLocalComplex = true;
    } else if (arg === '--no-skip-local-complex') {
      skipLocalComplex = false;
    } else if (arg.startsWith('--agy-complex-model=') || arg.startsWith('--agy-model=')) {
      const val = arg.split('=')[1]?.trim() ?? '';
      if (val) agyComplexModel = val;
    } else if (arg.startsWith('--agy-simple-model=')) {
      const val = arg.slice('--agy-simple-model='.length).trim();
      if (val) agySimpleModel = val;
    } else if (arg.startsWith('--max-escalations=')) {
      const n = Number.parseInt(arg.slice('--max-escalations='.length), 10);
      if (Number.isInteger(n) && n > 0) maxEscalations = n;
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
    } else if (arg.startsWith('--deck=')) {
      const val = arg.slice('--deck='.length).trim();
      if (val) deckFile = val;
    } else if (arg.startsWith('--check=')) {
      check = parseAuditCheckSelection(arg.slice('--check='.length));
    } else if (arg.startsWith('--bot=')) {
      const val = arg.slice('--bot='.length);
      if (val === 'heuristic' || val === 'fuzz' || val === 'mixed') bot = val;
    } else if (arg.startsWith('--failures-dir=')) {
      failureOutputDir = arg.slice('--failures-dir='.length);
    } else if (arg.startsWith('--regressions-dir=')) {
      regressionsDir = arg.slice('--regressions-dir='.length);
    } else if (arg.startsWith('--escalations-file=')) {
      escalationsFile = arg.slice('--escalations-file='.length);
    } else if (arg.startsWith('--bug-history=')) {
      bugHistoryFile = arg.slice('--bug-history='.length);
    }
  }

  return {
    format,
    games,
    maxTurns,
    check,
    push,
    escalateToAgy,
    agyComplexModel,
    agySimpleModel,
    maxEscalations,
    skipLocalComplex,
    bot,
    ...(seed !== undefined ? { seed } : {}),
    ...(deckFile !== undefined ? { deckFile } : {}),
    bo3,
    semanticJudge,
    ...(semanticJudgeModel !== undefined ? { semanticJudgeModel } : {}),
    ...(semanticJudgeEndpoint !== undefined ? { semanticJudgeEndpoint } : {}),
    failureOutputDir,
    regressionsDir,
    escalationsFile,
    bugHistoryFile,
  };
}

/**
 * Deterministic short git-safe branch slug for a unique audit signature.
 */
export function slugifyAuditSignature(signature: string): string {
  // Simple FNV-1a 32-bit hash for collision resistance
  let hash = 0x811c9dc5;
  for (let i = 0; i < signature.length; i += 1) {
    hash ^= signature.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const shortHash = hash.toString(16).padStart(8, '0').slice(0, 6);

  const prefix = signature
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
    .replace(/-+$/, '');

  return `${prefix || 'bug'}-${shortHash}`;
}

function getRelevantEngineFilesForCheck(checkName: AuditCheckName): readonly string[] {
  switch (checkName) {
    case 'triggers':
      return ['src/engine/triggers.ts', 'src/engine/priority.ts'];
    case 'targets':
      return ['src/engine/targeting.ts', 'src/engine/legalActions.ts'];
    case 'apnap':
      return ['src/engine/triggers.ts', 'src/engine/state.ts'];
    case 'sba':
      return ['src/engine/priority.ts', 'src/engine/turn.ts'];
    case 'layers':
      return ['src/engine/priority.ts', 'src/engine/stack.ts'];
    case 'format':
      return ['src/engine/state.ts', 'src/engine/sideboard.ts'];
    case 'clause-contract':
      return ['src/engine/stack.ts', 'src/engine/legalActions.ts'];
  }
}

function flushLog(line: string): void {
  process.stdout.write(`${line}\n`);
}

function defaultExecGit(args: readonly string[]) {
  const res = spawnSync('git', [...args], {
    encoding: 'utf8',
    timeout: SUBPROCESS_TIMEOUT_MS,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
    },
  });
  const timedOut =
    (res.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ||
    res.signal === 'SIGTERM';
  return {
    ok: !timedOut && res.status === 0,
    stdout: (res.stdout ?? '').trim(),
    stderr: timedOut
      ? `git ${args.join(' ')} timed out after ${SUBPROCESS_TIMEOUT_MS}ms`
      : (res.stderr ?? '').trim(),
  };
}

async function defaultCallOllamaGenerate(
  prompt: string,
  model: string,
  ollamaUrl: string,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(ollamaUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
      body: JSON.stringify({
        model,
        stream: false,
        format: 'json',
        options: { num_predict: 2048, num_ctx: 8192, temperature: 0.1 },
        system:
          'You are a strict TypeScript MTG rules engine debugger. Respond ONLY with compact valid JSON search-and-replace edits: {"edits":[{"filePath":"src/engine/<file>.ts","search":"<exact verbatim lines from snippet>","replace":"<updated lines>"}]}. Never rewrite whole files and never modify files outside src/engine/.',
        prompt,
      }),
    });
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    if (isTimeout) {
      throw new Error(`Ollama generate timed out after ${OLLAMA_TIMEOUT_MS}ms`);
    }
    throw err;
  }
  if (!response.ok) {
    throw new Error(`Ollama HTTP ${response.status}: ${await response.text()}`);
  }
  const json = (await response.json()) as { readonly response?: string };
  return json.response ?? '';
}

function defaultRunVitest() {
  const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const res = spawnSync(cmd, ['vitest', 'run'], {
    encoding: 'utf8',
    timeout: SUBPROCESS_TIMEOUT_MS,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  const timedOut =
    (res.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ||
    res.signal === 'SIGTERM';
  return {
    ok: !timedOut && res.status === 0,
    output: timedOut
      ? `npx vitest run timed out after ${SUBPROCESS_TIMEOUT_MS}ms`
      : `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim(),
  };
}

export function sanitizeSingleLinePrompt(prompt: string): string {
  return prompt
    .replace(/\r?\n+/g, ' | ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function resolveAgyBinary(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  existsFn: (p: string) => boolean = fs.existsSync,
): string {
  const override = env.AGY_BIN?.trim();
  if (override) {
    return override;
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      const candidate = path.join(localAppData, 'agy', 'bin', 'agy.exe');
      if (existsFn(candidate)) {
        return candidate;
      }
    }
    return 'agy.exe';
  }
  return 'agy';
}

export function buildAgyArgs(prompt: string, agyModel: string): readonly string[] {
  return [
    '-p',
    sanitizeSingleLinePrompt(prompt),
    '--model',
    agyModel,
    '--print-timeout',
    '300s',
  ];
}

export function formatTailLines(text: string, maxLines = 15): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  const lines = trimmed.split(/\r?\n/);
  return lines.slice(-maxLines).join('\n');
}

function defaultCallAgy(prompt: string, agyModel: string): AgyCallResult {
  const cmd = resolveAgyBinary();
  const args = buildAgyArgs(prompt, agyModel);
  const res = spawnSync(cmd, [...args], {
    encoding: 'utf8',
    shell: false,
    timeout: AGY_TIMEOUT_MS,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code;
  const timedOut = errCode === 'ETIMEDOUT' || res.signal === 'SIGTERM';
  const missing = errCode === 'ENOENT';
  const rawStderr = (res.stderr ?? '').trim();
  const errorStr = res.error ? String(res.error) : undefined;
  return {
    ok: !res.error && !timedOut && !missing && res.status === 0,
    status: res.status,
    signal: res.signal,
    ...(errorStr !== undefined ? { error: errorStr } : {}),
    stdout: (res.stdout ?? '').trim(),
    stderr: missing
      ? `agy CLI not found (${cmd})`
      : timedOut
        ? `agy timed out after ${AGY_TIMEOUT_MS}ms${rawStderr ? `\n${rawStderr}` : ''}`
        : rawStderr,
  };
}

function createDefaultDeps(escalationsFile: string): AutoLoopDeps {
  return {
    execGit: defaultExecGit,
    callOllamaGenerate: defaultCallOllamaGenerate,
    runBatch: runAuditorBatch,
    runSingleAudit: runAuditedGame,
    runVitest: defaultRunVitest,
    readFile: (p) => fs.readFileSync(p, 'utf8'),
    writeFile: (p, content) => {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content, 'utf8');
    },
    fileExists: (p) => fs.existsSync(p),
    moveFile: (fromPath, toPath) => {
      fs.mkdirSync(path.dirname(toPath), { recursive: true });
      fs.renameSync(fromPath, toPath);
    },
    appendEscalation: (entry) => {
      const row = formatEscalationRow(entry);
      const current = fs.existsSync(escalationsFile)
        ? fs.readFileSync(escalationsFile, 'utf8')
        : '# Commander Tabletop Simulator — Escalations Queue\n\n| Date (UTC) | ID / Seed | Branch | Category | Failure Summary | Artifact / Failure Dump | Status |\n| :--- | :--- | :--- | :--- | :--- | :--- | :--- |\n';
      const cleaned = current.replace(
        /\|\s*—\s*\|\s*—\s*\|\s*—\s*\|\s*—\s*\|\s*\*\(Queue empty[^)]*\)\*\s*\|\s*—\s*\|\s*—\s*\|\r?\n?/g,
        '',
      );
      fs.writeFileSync(escalationsFile, `${cleaned.trimEnd()}\n${row}\n`, 'utf8');
    },
    removeEscalation: (seedOrTicket) => {
      if (!fs.existsSync(escalationsFile)) return;
      const lines = fs.readFileSync(escalationsFile, 'utf8').split(/\r?\n/);
      const filtered = lines.filter((l) => !l.includes(`| ${seedOrTicket} |`));
      fs.writeFileSync(escalationsFile, `${filtered.join('\n').trimEnd()}\n`, 'utf8');
    },
    loadHistory: loadBugHistory,
    saveHistory: saveBugHistory,
    callAgy: defaultCallAgy,
    log: flushLog,
  };
}

function extractRelevantCodeWindow(
  content: string,
  checkName: AuditCheckName,
  windowLines = 40,
): string {
  const lines = content.split(/\r?\n/);
  if (lines.length <= windowLines) {
    return content;
  }

  const anchorPattern: Record<AuditCheckName, RegExp> = {
    triggers: /collectTriggersForEvents|flushTriggersToStack|AttackersDeclared/,
    targets: /validateTargetSelection|getLegalTargets|buildTargetSelections/,
    apnap: /getAPNAPOrder|flushTriggersToStack/,
    sba: /runBaselineSbaLoop|runPriorityLoop/,
    layers: /evaluateLayers|ApplyContinuousEffect|ContinuousEffect/,
    format: /createInitialGameState|validateSideboardSession/,
    'clause-contract': /OptionalPayEnergy|resolveOptionalPaymentChoice|buildTargetSelections/,
  };

  const re = anchorPattern[checkName];
  const hitIdx = lines.findIndex((l) => re.test(l));
  const center = hitIdx === -1 ? 0 : hitIdx;
  const start = Math.max(0, center - 10);
  const end = Math.min(lines.length, start + windowLines);
  return lines.slice(start, end).join('\n');
}

function readCompactLedgerTail(
  deps: AutoLoopDeps,
  dumpFilePath: string,
  maxEntries = 15,
): string {
  if (!deps.fileExists(dumpFilePath)) {
    return '';
  }
  try {
    const raw = deps.readFile(dumpFilePath);
    const parsed = JSON.parse(raw) as {
      readonly ledgerTail?: readonly {
        readonly seq: number;
        readonly turn: number;
        readonly step: string;
        readonly kind: string;
        readonly summary: string;
      }[];
    };
    const tail = (parsed.ledgerTail ?? []).slice(-maxEntries);
    if (tail.length === 0) return '';
    return tail
      .map((e) => `#${e.seq} T${e.turn}/${e.step} [${e.kind}] ${e.summary}`)
      .join('\n');
  } catch {
    return '';
  }
}

function buildAuditFixPrompt(
  bug: GroupedAuditViolation,
  attempt: number,
  previousFeedback: string,
  sourceContext: string,
  ledgerTailText: string,
): string {
  return [
    `Event-Sourced Rules Auditor Autofix Attempt ${attempt}/${HARD_MAX_RETRIES}`,
    `Signature: ${bug.signature}`,
    `Sample Seed: ${bug.sampleSeed} | Ledger seq=${bug.sampleSeq} | Turn ${bug.sampleTurn} / ${bug.sampleStep}`,
    `Expected: ${JSON.stringify(bug.expected)}`,
    `Actual: ${JSON.stringify(bug.actual)}`,
    ledgerTailText ? `Last ~15 ledger entries:\n${ledgerTailText}` : '',
    previousFeedback ? `Previous attempt feedback:\n${previousFeedback}` : '',
    `Relevant ~40-line code window (copy exact lines for "search"):\n${sourceContext}`,
    `Return ONLY valid JSON: {"edits":[{"filePath":"src/engine/<file>.ts","search":"<exact lines>","replace":"<updated lines>"}]}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function formatAutoLoopSummaryTable(summary: AutoLoopSummary): string {
  const lines: string[] = [];
  lines.push(
    `=== AUDIT AUTO-LOOP SUMMARY (${summary.format} | check=${formatAuditCheckSelection(summary.check)}) ===`,
  );
  lines.push('Metric            | Value');
  lines.push('------------------|------');
  lines.push(`Games Run         | ${summary.gamesRun}`);
  lines.push(`Clean Games       | ${summary.cleanGames}`);
  lines.push(`Unique Bugs Found | ${summary.uniqueBugsFound} (${summary.totalViolations} total)`);
  lines.push(`Auto-Fixed        | ${summary.autoFixed}`);
  lines.push(`Escalated         | ${summary.escalated}`);
  if ((summary.compilerCoverageGaps ?? 0) > 0) {
    lines.push(`Compiler Gaps     | ${summary.compilerCoverageGaps}`);
  }
  if (summary.skippedAlreadyEscalated > 0) {
    lines.push(`Skipped (Cached)  | ${summary.skippedAlreadyEscalated}`);
  }
  if (summary.regressionsDetected > 0) {
    lines.push(`Regressions       | ${summary.regressionsDetected}`);
  }

  if (summary.outcomes.length > 0) {
    lines.push('------------------------------------------------------------');
    for (const o of summary.outcomes) {
      const status = o.skipped
        ? 'SKIPPED'
        : o.compilerGap
          ? 'COMPILER-GAP'
          : o.fixed
            ? 'FIXED'
            : o.regression
              ? 'REGRESSION-ESCALATED'
              : 'ESCALATED';
      lines.push(
        `[${status}] seed=${o.sampleSeed} (${o.duplicateCount}x) tries=${o.attempts} branch=${o.branchName} :: ${o.signature}`,
      );
    }
  }

  if (summary.deckCoverage && summary.deckCoverage.length > 0) {
    lines.push('=== DECK COVERAGE ===');
    const nameWidth = Math.max(
      4,
      ...summary.deckCoverage.map((d) => d.deckName.length),
    );
    lines.push(`${'Deck'.padEnd(nameWidth)} | Games | Violations`);
    lines.push(`${'-'.repeat(nameWidth)}-|-------|-----------`);
    for (const d of summary.deckCoverage) {
      lines.push(
        `${d.deckName.padEnd(nameWidth)} | ${String(d.gamesPlayed).padEnd(5)} | ${d.violationsFound}`,
      );
    }
  }

  if (summary.cardCoverage && summary.cardCoverage.totalUniqueCards > 0) {
    const cc = summary.cardCoverage;
    const pct = ((cc.exercisedCards / cc.totalUniqueCards) * 100).toFixed(1);
    lines.push('=== CARD COVERAGE ===');
    lines.push(`Card Coverage     | ${cc.exercisedCards}/${cc.totalUniqueCards} unique cards exercised (${pct}%)`);
    if (cc.unexercisedCards.length > 0) {
      const preview = cc.unexercisedCards.slice(0, 15).join(', ');
      const extra =
        cc.unexercisedCards.length > 15
          ? ` ... (+${cc.unexercisedCards.length - 15} more)`
          : '';
      lines.push(`Unexercised Cards | ${preview}${extra}`);
    }
    if (cc.unhandledClauses && cc.unhandledClauses.length > 0) {
      lines.push(`Unhandled Clauses | ${cc.unhandledClauses.slice(0, 10).join(', ')}`);
    } else {
      lines.push('Unhandled Clauses | none');
    }
  }
  return lines.join('\n');
}

export function sortEscalationBugs(
  bugs: readonly GroupedAuditViolation[],
): readonly GroupedAuditViolation[] {
  return [...bugs].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    const pa = CATEGORY_PRIORITY[a.checkName] ?? 99;
    const pb = CATEGORY_PRIORITY[b.checkName] ?? 99;
    if (pa !== pb) return pa - pb;
    return a.signature.localeCompare(b.signature);
  });
}

export function classifyEscalationTier(
  bug: GroupedAuditViolation,
  complexModel = DEFAULT_AGY_COMPLEX_MODEL,
  simpleModel = DEFAULT_AGY_SIMPLE_MODEL,
): { readonly tier: 1 | 2; readonly model: string; readonly reason: string } {
  const sig = `${bug.cardNameOrRule} ${bug.summary}`.toLowerCase();
  const isTier2 =
    COMPLEX_CHECK_CATEGORIES.has(bug.checkName) ||
    /cr\s*(500\.2|117\.3|603\.4|613|614|704)|false_trigger|replacement|pay-energy|pendingchoice|priority/.test(
      sig,
    );
  if (isTier2) {
    return {
      tier: 2,
      model: complexModel,
      reason: `Tier 2 (${bug.checkName} / complex rules)`,
    };
  }
  return {
    tier: 1,
    model: simpleModel,
    reason: `Tier 1 (${bug.checkName} / card hookup)`,
  };
}

export function selectAgyModelTier(
  bugs: readonly GroupedAuditViolation[],
  complexModel: string,
  simpleModel: string,
): { readonly model: string; readonly reason: string } {
  const complexCats = [...new Set(bugs.map((b) => b.checkName).filter((c) => COMPLEX_CHECK_CATEGORIES.has(c)))];
  if (complexCats.length > 0) {
    return {
      model: complexModel,
      reason: `complex category: ${complexCats.join('/')}`,
    };
  }
  const simpleCats = [...new Set(bugs.map((b) => b.checkName))];
  return {
    model: simpleModel,
    reason: `${simpleCats.join('/') || 'simple'} only`,
  };
}

function mapAuditFormatToConfiguredFormat(format: AuditFormatMode): ConfiguredFormatId {
  switch (format) {
    case 'commander':
      return 'EDH4';
    case 'standard':
      return 'STANDARD_2P';
    case 'modern':
      return 'MODERN';
    case 'pioneer':
      return 'PIONEER';
    case 'legacy':
      return 'LEGACY';
    case '60card':
      return 'DUEL60';
  }
}

function resolveDeckFilePaths(deckSpec: string, format: AuditFormatMode): readonly string[] {
  // Support comma-separated list of explicit deck paths
  if (deckSpec.includes(',')) {
    const parts = deckSpec
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (parts.length > 0) return parts;
  }

  // Support pointing --deck= at a directory of generated chaos decks (e.g. tests/sim/.cache/chaos-decks)
  try {
    if (fs.existsSync(deckSpec) && fs.statSync(deckSpec).isDirectory()) {
      const allTxt = fs
        .readdirSync(deckSpec)
        .filter((name) => name.toLowerCase().endsWith('.txt'))
        .sort();
      const genPrefix = format === 'commander' ? 'gen-chaos-100-' : 'gen-chaos-60-';
      const sizeSuffix = format === 'commander' ? '-100' : '-60';
      const preferred = allTxt.filter((n) => n.toLowerCase().startsWith(genPrefix));
      const matched =
        preferred.length > 0
          ? preferred
          : allTxt.filter((n) => n.toLowerCase().includes(sizeSuffix));
      if (matched.length > 0) {
        return matched.map((n) => path.join(deckSpec, n));
      }
      if (allTxt.length > 0) {
        return allTxt.map((n) => path.join(deckSpec, n));
      }
    }
  } catch {
    // Fall through to single-file path (important for mocked readFileFn in unit tests)
  }

  return [deckSpec];
}

export function loadDecksFromFile(
  deckFile: string,
  format: AuditFormatMode,
  readFileFn: (filePath: string) => string = (p) => fs.readFileSync(p, 'utf8'),
): readonly PlayerDeckInput[] {
  const filePaths = resolveDeckFilePaths(deckFile, format);
  const configuredFormat = mapAuditFormatToConfiguredFormat(format);
  const knownCards: readonly CardCharacteristics[] = [
    createGuideOfSouls(),
    createPheliaExuberantShepherd(),
    createOcelotPride(),
    createRestInPeace(),
    createWinotaJoinerOfForces(),
    createBloodMoon(),
    createGalvanicDischarge(),
    createSimicGrowthChamber(),
  ];
  const catalog: Record<string, DeckCatalogEntry> = {};
  for (const card of knownCards) {
    catalog[card.name] = card;
    catalog[card.name.toLowerCase()] = card;
  }

  const parsedDecks = filePaths.map((fp) => {
    const raw = readFileFn(fp);
    const parsed = parseDecklistText(raw, configuredFormat);
    const allLines = [...parsed.commanders, ...parsed.mainboard, ...parsed.sideboard];
    for (const line of allLines) {
      const key = line.name.toLowerCase();
      if (catalog[line.name] || catalog[key]) continue;
      const scryfallCard = getOracleCard(line.name);
      if (scryfallCard) {
        const mapped = mapScryfallCardToDeckEntry(scryfallCard);
        catalog[line.name] = mapped;
        catalog[key] = mapped;
      }
    }
    const baseName = parsed.deckName ?? path.basename(fp, path.extname(fp));
    return { parsed, baseName };
  });

  const builtDecks = parsedDecks.map((item, idx) =>
    buildPlayerDeckInput(item.parsed, `p${idx + 1}`, item.baseName, catalog),
  );

  // When loading a directory / multi-deck pool (2+ for 60-card, 4+ for Commander), use ALL loaded decks directly
  // so buildRoundRobinMatchupSchedule pairs every unique chaos deck against every other!
  const targetCount = format === 'commander' ? 4 : 2;
  if (builtDecks.length >= targetCount) {
    return builtDecks;
  }

  // Single-file (or undersized list): pad remaining seats with format defaults or clones
  const primary = builtDecks[0]!;
  const defaults = buildAuditorDecks(format);
  const needed = targetCount - builtDecks.length;
  const opponents = defaults
    .slice(1, 1 + needed)
    .map((deck, idx) => ({ ...deck, playerId: `p${builtDecks.length + idx + 1}` }));

  if (builtDecks.length + opponents.length >= targetCount) {
    return [...builtDecks, ...opponents];
  }

  const padded: PlayerDeckInput[] = [...builtDecks];
  for (let i = builtDecks.length; i < targetCount; i += 1) {
    padded.push({ ...primary, playerId: `p${i + 1}`, name: `${primary.name} (P${i + 1})` });
  }
  return padded;
}

export async function runAuditAutoLoop(
  args: ParsedAutoLoopArgs,
  options?: {
    readonly model?: string;
    readonly maxRetries?: number;
    readonly ollamaUrl?: string;
  },
  depOverrides?: Partial<AutoLoopDeps>,
): Promise<AutoLoopSummary> {
  const deps: AutoLoopDeps = {
    ...createDefaultDeps(args.escalationsFile),
    ...depOverrides,
  };
  const model = options?.model ?? DEFAULT_OLLAMA_MODEL;
  const ollamaUrl =
    options?.ollamaUrl ?? process.env.OLLAMA_GENERATE_URL ?? DEFAULT_GENERATE_OLLAMA_URL;
  const maxRetries = Math.max(
    1,
    Math.min(options?.maxRetries ?? HARD_MAX_RETRIES, HARD_MAX_RETRIES),
  );

  const loadedDecks = args.deckFile
    ? loadDecksFromFile(args.deckFile, args.format, deps.readFile)
    : buildAuditorDecks(args.format);
  deps.log(
    `[AUDIT:AUTO] Loaded ${loadedDecks.length} deck(s) for format=${args.format}: ${loadedDecks.map((d) => d.name).join(', ')}`,
  );
  if (args.deckFile && loadedDecks[0]) {
    const primaryCards = [
      ...loadedDecks[0].commanders,
      ...loadedDecks[0].library,
      ...(loadedDecks[0].sideboard ?? []),
    ];
    const nonBasic = primaryCards.filter((c) => !c.base.supertypes.includes('BASIC' as never));
    const hydrated = nonBasic.filter((c) => c.base.oracleText.trim().length > 0 || c.base.abilities.length > 0).length;
    deps.log(
      `[AUDIT:AUTO] Hydrated --deck="${args.deckFile}": ${hydrated}/${nonBasic.length} non-basic card(s) loaded with real Oracle text/abilities`,
    );
  }
  deps.log(
    `[AUDIT:AUTO] Running ${args.seed !== undefined ? `seed=${args.seed}` : `${args.games} game(s)`} (format=${args.format}, check=${formatAuditCheckSelection(args.check)}, maxTurns=${args.maxTurns}, push=${args.push}, semanticJudge=${args.semanticJudge})`,
  );

  const semanticJudgeOpts = args.semanticJudge
    ? {
        ...(args.semanticJudgeModel !== undefined ? { model: args.semanticJudgeModel } : {}),
        ...(args.semanticJudgeEndpoint !== undefined
          ? { endpoint: args.semanticJudgeEndpoint }
          : {}),
      }
    : undefined;

  const batch = deps.runBatch({
    format: args.format,
    games: args.games,
    maxTurns: args.maxTurns,
    ...(args.seed !== undefined ? { seed: args.seed } : {}),
    check: args.check,
    reportOnly: false,
    bot: args.bot,
    failureOutputDir: args.failureOutputDir,
    bo3: args.bo3,
    semanticJudge: args.semanticJudge,
    ...(args.semanticJudgeModel !== undefined ? { semanticJudgeModel: args.semanticJudgeModel } : {}),
    ...(args.semanticJudgeEndpoint !== undefined
      ? { semanticJudgeEndpoint: args.semanticJudgeEndpoint }
      : {}),
    ...(semanticJudgeOpts !== undefined ? { semanticJudgeOptions: semanticJudgeOpts } : {}),
    ...(args.deckFile !== undefined ? { decks: loadedDecks } : {}),
  });

  if (batch.coverageWarning) {
    deps.log(`[AUDIT:AUTO] ${batch.coverageWarning}`);
  }

  if (batch.grouped.length === 0) {
    const cleanSummary: AutoLoopSummary = {
      format: args.format,
      check: args.check,
      gamesRun: batch.gamesRun,
      cleanGames: batch.cleanGames,
      uniqueBugsFound: 0,
      totalViolations: 0,
      autoFixed: 0,
      escalated: 0,
      skippedAlreadyEscalated: 0,
      regressionsDetected: 0,
      outcomes: [],
      ...(batch.deckCoverage !== undefined ? { deckCoverage: batch.deckCoverage } : {}),
      ...(batch.cardCoverage !== undefined ? { cardCoverage: batch.cardCoverage } : {}),
    };
    deps.log(formatAutoLoopSummaryTable(cleanSummary));
    return cleanSummary;
  }

  deps.log(
    `[AUDIT:AUTO] Deduplicated ${batch.totalViolations} violation(s) into ${batch.grouped.length} unique bug signature(s).`,
  );

  const contracts = loadCardContracts();
  const baseBranchRes = deps.execGit(['rev-parse', '--abbrev-ref', 'HEAD']);
  const baseBranch = baseBranchRes.ok && baseBranchRes.stdout ? baseBranchRes.stdout : 'main';
  const headShaRes = deps.execGit(['rev-parse', '--short', 'HEAD']);
  const headSha = headShaRes.ok && headShaRes.stdout ? headShaRes.stdout : 'unknown';

  let history = deps.loadHistory(args.bugHistoryFile);
  let historyDirty = false;

  const sortedBugs = sortEscalationBugs(batch.grouped);
  const outcomes: UniqueBugFixOutcome[] = [];
  const pendingEscalations: Array<{
    readonly bug: GroupedAuditViolation;
    readonly slug: string;
    readonly branchName: string;
    readonly dumpFilePath: string;
    readonly seedOrTicket: string;
    readonly attempts: number;
    readonly regression: boolean;
  }> = [];
  let autoFixed = 0;
  let escalated = 0;
  let compilerCoverageGaps = 0;
  let skippedAlreadyEscalated = 0;
  let regressionsDetected = 0;

  // Track cards in loadedDecks whose Oracle text only compiled partially (`compileCoverage === 'PARTIAL'`).
  // Those gaps belong in `src/data/oracleCompiler.ts`, NOT `src/engine/*.ts` local Ollama patch retries.
  const partialCompiledCardNames = new Set<string>();
  for (const deck of loadedDecks) {
    for (const entry of [...deck.commanders, ...deck.library, ...(deck.sideboard ?? [])]) {
      const hasUnparsed =
        entry.base.compileCoverage === 'PARTIAL' ||
        (entry.base.unparsedClauses?.length ?? 0) > 0 ||
        (entry.backFace !== undefined &&
          (entry.backFace.compileCoverage === 'PARTIAL' ||
            (entry.backFace.unparsedClauses?.length ?? 0) > 0));
      if (hasUnparsed) {
        partialCompiledCardNames.add(entry.base.name.trim().toLowerCase());
        if (entry.backFace) {
          partialCompiledCardNames.add(entry.backFace.name.trim().toLowerCase());
        }
      }
    }
  }

  const totalBugs = sortedBugs.length;
  for (let bugIdx = 0; bugIdx < totalBugs; bugIdx += 1) {
    const bug = sortedBugs[bugIdx]!;
    const bugTag = `[${bugIdx + 1}/${totalBugs}]`;
    const slug = slugifyAuditSignature(bug.signature);
    const branchName = `autofix/audit-${slug}`;
    const dumpFilePath = path.join(args.failureOutputDir, `audit-${bug.sampleSeed}.json`);

    const existingEntry = history.entries[bug.signature];
    if (shouldSkipEscalatedBug(existingEntry, headSha)) {
      skippedAlreadyEscalated += 1;
      deps.log(
        `[AUDIT:AUTO] ${bugTag} Skipping already-escalated bug at HEAD (${headSha}): ${bug.signature}`,
      );
      outcomes.push({
        signature: bug.signature,
        slug,
        branchName,
        sampleSeed: bug.sampleSeed,
        duplicateCount: bug.count,
        fixed: false,
        attempts: 0,
        escalated: false,
        skipped: true,
      });
      continue;
    }

    const isRegression = isFixedBugRegressed(existingEntry);
    if (isRegression) {
      regressionsDetected += 1;
      deps.log(
        `[AUDIT:AUTO] ${bugTag} REGRESSION detected for previously fixed bug (fixedAt=${existingEntry?.commitSha ?? 'unknown'}): ${bug.signature}`,
      );
    }

    const bugCardBaseName = bug.cardNameOrRule.split(' (')[0]?.trim().toLowerCase() ?? '';
    const isCompilerGap =
      bug.cardNameOrRule.includes('(unhandled-clause)') ||
      (bugCardBaseName.length > 0 && partialCompiledCardNames.has(bugCardBaseName));
    if (isCompilerGap) {
      deps.log(
        `[AUDIT:AUTO] ${bugTag} Compiler coverage gap ("${bug.cardNameOrRule.split(' (')[0]?.trim()}") — skipping src/engine/ Ollama retries (${bug.count}x, sample seed=${bug.sampleSeed}, seq=${bug.sampleSeq})`,
      );
      const seedOrTicket = `audit-seed-${bug.sampleSeed}`;
      const diffSummary = `seq=${bug.sampleSeq} T${bug.sampleTurn}/${bug.sampleStep} | ${bug.signature}`;
      deps.appendEscalation({
        dateUtc: new Date().toISOString(),
        seedOrTicket,
        branch: branchName,
        category: 'COMPILER_GAP',
        summary: `${diffSummary} | partial oracleCompiler coverage (src/data/oracleCompiler.ts)`.slice(0, 240),
        dumpPath: dumpFilePath,
      });
      history = upsertBugHistoryEntry(history, {
        signature: bug.signature,
        status: 'escalated',
        occurrences: bug.count,
        commitSha: headSha,
        sampleSeed: bug.sampleSeed,
      });
      historyDirty = true;
      compilerCoverageGaps += 1;
      outcomes.push({
        signature: bug.signature,
        slug,
        branchName,
        sampleSeed: bug.sampleSeed,
        duplicateCount: bug.count,
        fixed: false,
        attempts: 0,
        escalated: false,
        compilerGap: true,
        error: 'Partial oracleCompiler coverage (belongs in src/data/oracleCompiler.ts)',
      });
      continue;
    }

    const skipLocal = args.skipLocalComplex && COMPLEX_CHECK_CATEGORIES.has(bug.checkName);
    if (skipLocal) {
      const tierInfo = classifyEscalationTier(bug, args.agyComplexModel, args.agySimpleModel);
      deps.log(
        `[AUDIT:AUTO] ${bugTag} Skipping local Ollama for complex category "${bug.checkName}" -> ${tierInfo.reason} [${tierInfo.model}] (${bug.count}x, sample seed=${bug.sampleSeed}, seq=${bug.sampleSeq}, T${bug.sampleTurn}/${bug.sampleStep})`,
      );
      const seedOrTicket = `audit-seed-${bug.sampleSeed}`;
      const diffSummary = `seq=${bug.sampleSeq} T${bug.sampleTurn}/${bug.sampleStep} exp=${JSON.stringify(bug.expected)} act=${JSON.stringify(bug.actual)} | ${bug.signature}`;
      deps.appendEscalation({
        dateUtc: new Date().toISOString(),
        seedOrTicket,
        branch: branchName,
        category: isRegression ? `REGRESSION:${bug.checkName.toUpperCase()}` : bug.checkName.toUpperCase(),
        summary: `${diffSummary} | skipped local (complex)`.slice(0, 240),
        dumpPath: dumpFilePath,
      });
      history = upsertBugHistoryEntry(history, {
        signature: bug.signature,
        status: 'escalated',
        occurrences: bug.count,
        commitSha: headSha,
        sampleSeed: bug.sampleSeed,
        ...(isRegression ? { regression: true } : {}),
      });
      historyDirty = true;
      escalated += 1;
      pendingEscalations.push({
        bug,
        slug,
        branchName,
        dumpFilePath,
        seedOrTicket,
        attempts: 0,
        regression: isRegression,
      });
      outcomes.push({
        signature: bug.signature,
        slug,
        branchName,
        sampleSeed: bug.sampleSeed,
        duplicateCount: bug.count,
        fixed: false,
        attempts: 0,
        escalated: true,
        ...(isRegression ? { regression: true } : {}),
        error: 'Skipped local Ollama for complex category',
      });
      continue;
    }

    deps.log(
      `[AUDIT:AUTO] ${bugTag} Fixing unique bug (${bug.count}x, sample seed=${bug.sampleSeed}, seq=${bug.sampleSeq}, T${bug.sampleTurn}/${bug.sampleStep}) on branch ${branchName}`,
    );

    const checkoutRes = deps.execGit(['checkout', '-B', branchName]);
    if (!checkoutRes.ok) {
      deps.log(`[AUDIT:AUTO] ${bugTag} checkout failed: ${checkoutRes.stderr}`);
      escalated += 1;
      outcomes.push({
        signature: bug.signature,
        slug,
        branchName,
        sampleSeed: bug.sampleSeed,
        duplicateCount: bug.count,
        fixed: false,
        attempts: 0,
        escalated: true,
        error: `Failed to checkout ${branchName}: ${checkoutRes.stderr}`,
      });
      continue;
    }

    const candidateFiles = getRelevantEngineFilesForCheck(bug.checkName);
    const sourceContext = candidateFiles
      .filter((f) => deps.fileExists(f))
      .map((f) => `--- ${f} ---\n${extractRelevantCodeWindow(deps.readFile(f), bug.checkName, 40)}`)
      .join('\n\n');
    const ledgerTailText = readCompactLedgerTail(deps, dumpFilePath, 15);

    let attempts = 0;
    let fixed = false;
    let committedHash: string | undefined;
    let movedToRegressionPath: string | undefined;
    let lastFeedback = '';

    while (attempts < maxRetries) {
      attempts += 1;
      const prompt = buildAuditFixPrompt(
        bug,
        attempts,
        lastFeedback,
        sourceContext,
        ledgerTailText,
      );

      try {
        deps.log(
          `[AUDIT:AUTO] ${bugTag} attempt ${attempts}/${maxRetries} calling ollama (${model}, ${prompt.length} chars)...`,
        );
        const raw = await deps.callOllamaGenerate(prompt, model, ollamaUrl);
        const patches = parseOllamaPatches(raw, deps.readFile);
        deps.log(
          `[AUDIT:AUTO] ${bugTag} attempt ${attempts}/${maxRetries} ollama responded (${raw.length} chars, ${patches.length} patch(es))`,
        );
        if (patches.length === 0) {
          lastFeedback = 'Ollama returned 0 patches.';
          deps.log(`[AUDIT:AUTO] ${bugTag} attempt ${attempts}/${maxRetries} failed: ${lastFeedback}`);
          continue;
        }

        for (const patch of patches) {
          deps.writeFile(patch.filePath, patch.content);
        }

        // Verify 1: full Vitest suite
        deps.log(`[AUDIT:AUTO] ${bugTag} attempt ${attempts}/${maxRetries} running vitest...`);
        const vitestRes = deps.runVitest();
        if (!vitestRes.ok) {
          lastFeedback = `npx vitest run failed:\n${vitestRes.output.slice(-1500)}`;
          deps.log(
            `[AUDIT:AUTO] ${bugTag} attempt ${attempts}/${maxRetries} vitest failed; reverting patch`,
          );
          deps.execGit(['checkout', '--', '.']);
          continue;
        }
        deps.log(`[AUDIT:AUTO] ${bugTag} attempt ${attempts}/${maxRetries} vitest passed`);

        // Verify 2: re-run the failing seed through the auditor
        deps.log(
          `[AUDIT:AUTO] ${bugTag} attempt ${attempts}/${maxRetries} re-auditing seed=${bug.sampleSeed}...`,
        );
        const reAudit = deps.runSingleAudit({
          format: args.format,
          seed: bug.sampleSeed,
          maxTurns: args.maxTurns,
          check: args.check,
          bot: args.bot,
          contracts,
          reportOnly: true,
          failureOutputDir: args.failureOutputDir,
          ...(args.deckFile !== undefined ? { decks: loadedDecks } : {}),
          ...(args.semanticJudge ? { semanticJudge: true } : {}),
          ...(semanticJudgeOpts !== undefined ? { semanticJudgeOptions: semanticJudgeOpts } : {}),
        });

        const stillFails = reAudit.violations.some(
          (v) => `${v.checkName} :: ${v.cardNameOrRule} :: ${v.summary}` === bug.signature,
        );
        if (stillFails || reAudit.violations.length > 0) {
          lastFeedback = `Re-audit of seed ${bug.sampleSeed} still reported ${reAudit.violations.length} violation(s): ${JSON.stringify(reAudit.violations[0] ?? {})}`;
          deps.log(
            `[AUDIT:AUTO] ${bugTag} attempt ${attempts}/${maxRetries} re-audit failed (${reAudit.violations.length} violation(s)); reverting patch`,
          );
          deps.execGit(['checkout', '--', '.']);
          continue;
        }

        // Both Vitest AND re-audit passed!
        const regressionPath = path.join(args.regressionsDir, path.basename(dumpFilePath));
        if (deps.fileExists(dumpFilePath)) {
          deps.moveFile(dumpFilePath, regressionPath);
          movedToRegressionPath = regressionPath;
        }

        deps.log(`[AUDIT:AUTO] ${bugTag} committing fix on ${branchName}...`);
        deps.execGit(['add', 'src/engine', args.regressionsDir]);
        const commitRes = deps.execGit([
          'commit',
          '-m',
          `fix(audit): resolve ${slug} (seed-${bug.sampleSeed})`,
        ]);
        if (!commitRes.ok) {
          lastFeedback = `Git commit failed: ${commitRes.stderr}`;
          deps.log(`[AUDIT:AUTO] ${bugTag} commit failed: ${commitRes.stderr}`);
          deps.execGit(['checkout', '--', '.']);
          continue;
        }

        if (args.push) {
          deps.log(`[AUDIT:AUTO] ${bugTag} pushing branch ${branchName}...`);
          const pushRes = deps.execGit(['push', '-u', 'origin', branchName]);
          if (!pushRes.ok) {
            deps.log(`[AUDIT:AUTO] ${bugTag} warning: git push failed: ${pushRes.stderr}`);
          }
        }

        const hashRes = deps.execGit(['rev-parse', '--short', 'HEAD']);
        committedHash = hashRes.stdout || 'unknown';
        fixed = true;
        autoFixed += 1;
        deps.log(
          `[AUDIT:AUTO] ${bugTag} FIXED on ${branchName} (${committedHash}) in ${attempts} attempt(s)`,
        );
        break;
      } catch (err) {
        lastFeedback = err instanceof Error ? err.message : String(err);
        deps.log(
          `[AUDIT:AUTO] ${bugTag} attempt ${attempts}/${maxRetries} error: ${lastFeedback}; reverting`,
        );
        deps.execGit(['checkout', '--', '.']);
      }
    }

    if (fixed) {
      // Merge verified fix into baseBranch so the fix sticks on main/audited branch
      deps.execGit(['checkout', baseBranch]);
      const mergeRes = deps.execGit(['merge', '--no-ff', branchName, '-m', `merge: ${branchName}`]);
      if (!mergeRes.ok) {
        deps.log(`[AUDIT:AUTO] ${bugTag} warning: merge into ${baseBranch} failed: ${mergeRes.stderr}`);
      } else if (args.push) {
        deps.execGit(['push', 'origin', baseBranch]);
      }

      const postFixShaRes = deps.execGit(['rev-parse', '--short', 'HEAD']);
      const fixSha = postFixShaRes.ok && postFixShaRes.stdout ? postFixShaRes.stdout : (committedHash ?? headSha);
      history = upsertBugHistoryEntry(history, {
        signature: bug.signature,
        status: 'fixed',
        occurrences: bug.count,
        commitSha: fixSha,
        sampleSeed: bug.sampleSeed,
        regression: false,
      });
      historyDirty = true;

      outcomes.push({
        signature: bug.signature,
        slug,
        branchName,
        sampleSeed: bug.sampleSeed,
        duplicateCount: bug.count,
        fixed: true,
        attempts,
        ...(committedHash !== undefined ? { committedHash } : {}),
        ...(movedToRegressionPath !== undefined ? { movedToRegressionPath } : {}),
        escalated: false,
      });
    } else {
      // All 3 retries failed -> revert, return to baseBranch, log to ESCALATIONS.md, continue
      deps.log(`[AUDIT:AUTO] ${bugTag} exhausting retries; reverting and logging to ESCALATIONS.md...`);
      deps.execGit(['checkout', '--', '.']);
      deps.execGit(['reset', '--hard', 'HEAD']);
      deps.execGit(['checkout', baseBranch]);

      const seedOrTicket = `audit-seed-${bug.sampleSeed}`;
      const diffSummary = `seq=${bug.sampleSeq} T${bug.sampleTurn}/${bug.sampleStep} exp=${JSON.stringify(bug.expected)} act=${JSON.stringify(bug.actual)} | ${bug.signature}`;
      deps.appendEscalation({
        dateUtc: new Date().toISOString(),
        seedOrTicket,
        branch: branchName,
        category: isRegression ? `REGRESSION:${bug.checkName.toUpperCase()}` : bug.checkName.toUpperCase(),
        summary: `${diffSummary} | err=${lastFeedback}`.slice(0, 240),
        dumpPath: dumpFilePath,
      });

      history = upsertBugHistoryEntry(history, {
        signature: bug.signature,
        status: 'escalated',
        occurrences: bug.count,
        commitSha: headSha,
        sampleSeed: bug.sampleSeed,
        ...(isRegression ? { regression: true } : {}),
      });
      historyDirty = true;

      escalated += 1;
      pendingEscalations.push({
        bug,
        slug,
        branchName,
        dumpFilePath,
        seedOrTicket,
        attempts,
        regression: isRegression,
      });
      outcomes.push({
        signature: bug.signature,
        slug,
        branchName,
        sampleSeed: bug.sampleSeed,
        duplicateCount: bug.count,
        fixed: false,
        attempts,
        escalated: true,
        ...(isRegression ? { regression: true } : {}),
        error: lastFeedback,
      });
    }
  }

  // Batched, sorted, model-tiered agy escalation pass at the very end of the loop
  if (args.escalateToAgy && pendingEscalations.length > 0) {
    const topEscalations = pendingEscalations.slice(0, args.maxEscalations);
    const tier = selectAgyModelTier(
      topEscalations.map((e) => e.bug),
      args.agyComplexModel,
      args.agySimpleModel,
    );
    deps.log(
      `[AUDIT:AUTO] Escalating ${topEscalations.length} bug(s) via ${tier.model} (${tier.reason})`,
    );

    const batchedPrompt = sanitizeSingleLinePrompt(
      [
        `Fix the top ${topEscalations.length} escalated MTG rules bug(s) in src/engine/ logged in ${args.escalationsFile}:`,
        ...topEscalations.map(
          (item, idx) =>
            `${idx + 1}. [${item.seedOrTicket}] (${item.bug.count}x${item.regression ? ', REGRESSION' : ''}) ${item.bug.signature}; Ledger diff: seq=${item.bug.sampleSeq} T${item.bug.sampleTurn}/${item.bug.sampleStep} expected=${JSON.stringify(item.bug.expected)} actual=${JSON.stringify(item.bug.actual)}; Dump: ${item.dumpFilePath}`,
        ),
        `After fixing in src/engine/, verify with npx vitest run and npx tsx tests/sim/auditor/cli.ts. Do NOT weaken tests/sim/invariants.ts or tests/sim/auditor/.`,
      ].join(' '),
    );

    const agyRes = deps.callAgy(batchedPrompt, tier.model);
    if (agyRes.ok) {
      if (agyRes.stdout) deps.log(`[AUDIT:AUTO] agy stdout: ${agyRes.stdout.slice(0, 300)}`);
      if (agyRes.stderr) deps.log(`[AUDIT:AUTO] agy stderr: ${agyRes.stderr.slice(0, 300)}`);
      const vitestAfterAgy = deps.runVitest();
      if (vitestAfterAgy.ok) {
        let resolvedAny = false;
        const postAgyShaRes = deps.execGit(['rev-parse', '--short', 'HEAD']);
        const postAgySha = postAgyShaRes.ok && postAgyShaRes.stdout ? postAgyShaRes.stdout : headSha;

        for (const item of topEscalations) {
          const reAudit = deps.runSingleAudit({
            format: args.format,
            seed: item.bug.sampleSeed,
            maxTurns: args.maxTurns,
            check: args.check,
            bot: args.bot,
            contracts,
            reportOnly: true,
            failureOutputDir: args.failureOutputDir,
            ...(args.semanticJudge ? { semanticJudge: true } : {}),
            ...(semanticJudgeOpts !== undefined ? { semanticJudgeOptions: semanticJudgeOpts } : {}),
          });
          if (reAudit.violations.length === 0) {
            resolvedAny = true;
            autoFixed += 1;
            escalated = Math.max(0, escalated - 1);
            deps.log(`[AUDIT:AUTO] agy resolved ${item.seedOrTicket}`);
            const regressionPath = path.join(args.regressionsDir, path.basename(item.dumpFilePath));
            if (deps.fileExists(item.dumpFilePath)) {
              deps.moveFile(item.dumpFilePath, regressionPath);
            }
            deps.removeEscalation(item.seedOrTicket);
            history = upsertBugHistoryEntry(history, {
              signature: item.bug.signature,
              status: 'fixed',
              occurrences: 0,
              commitSha: postAgySha,
              sampleSeed: item.bug.sampleSeed,
              regression: false,
            });
            historyDirty = true;
            const idx = outcomes.findIndex((o) => o.signature === item.bug.signature);
            if (idx !== -1) {
              outcomes[idx] = {
                ...outcomes[idx]!,
                branchName: baseBranch,
                fixed: true,
                escalated: false,
                movedToRegressionPath: regressionPath,
              };
            }
          } else {
            deps.log(`[AUDIT:AUTO] agy left open (${item.seedOrTicket}: ${reAudit.violations.length} violation(s) remain)`);
          }
        }
        if (resolvedAny) {
          deps.saveHistory(history, args.bugHistoryFile);
          historyDirty = false;
          if (args.push) {
            deps.execGit([
              'add',
              'src/engine',
              args.regressionsDir,
              args.escalationsFile,
              args.bugHistoryFile,
            ]);
            deps.execGit(['commit', '-m', `fix(audit): resolve ${autoFixed} escalated bug(s) via agy`]);
            deps.execGit(['push', 'origin', baseBranch]);
          }
        }
      } else {
        deps.log('[AUDIT:AUTO] agy left open (npx vitest run failed after agy)');
      }
    } else {
      const statusText = agyRes.status !== undefined ? String(agyRes.status) : 'null';
      const signalText = agyRes.signal !== undefined ? String(agyRes.signal) : 'null';
      const errorText = agyRes.error ?? 'none';
      deps.log(
        `[AUDIT:AUTO] agy left open (status=${statusText}, signal=${signalText}, error=${errorText})`,
      );
      const stderrTail = formatTailLines(agyRes.stderr, 15);
      if (stderrTail) {
        deps.log(`[AUDIT:AUTO] agy stderr (last 15 lines):\n${stderrTail}`);
      }
      const stdoutTail = formatTailLines(agyRes.stdout, 15);
      if (stdoutTail) {
        deps.log(`[AUDIT:AUTO] agy stdout (last 15 lines):\n${stdoutTail}`);
      }
    }
  }

  if (historyDirty) {
    deps.saveHistory(history, args.bugHistoryFile);
  }

  if (args.push && (escalated > 0 || historyDirty)) {
    deps.log(`[AUDIT:AUTO] pushing ESCALATIONS.md and bug-history.json to ${baseBranch}...`);
    deps.execGit(['add', args.escalationsFile, args.bugHistoryFile]);
    deps.execGit(['commit', '-m', '[CF-Pages-Skip] chore: update audit ESCALATIONS.md and bug-history.json']);
    const pushRes = deps.execGit(['push', 'origin', baseBranch]);
    if (!pushRes.ok) {
      deps.log(`[AUDIT:AUTO] warning: git push ESCALATIONS.md failed: ${pushRes.stderr}`);
    }
  }

  const finalSummary: AutoLoopSummary = {
    format: args.format,
    check: args.check,
    gamesRun: batch.gamesRun,
    cleanGames: batch.cleanGames,
    uniqueBugsFound: batch.grouped.length,
    totalViolations: batch.totalViolations,
    autoFixed,
    escalated,
    ...(compilerCoverageGaps > 0 ? { compilerCoverageGaps } : {}),
    skippedAlreadyEscalated,
    regressionsDetected,
    outcomes,
    ...(batch.deckCoverage !== undefined ? { deckCoverage: batch.deckCoverage } : {}),
    ...(batch.cardCoverage !== undefined ? { cardCoverage: batch.cardCoverage } : {}),
  };
  deps.log(formatAutoLoopSummaryTable(finalSummary));
  return finalSummary;
}

async function runCli(): Promise<void> {
  const args = parseAutoLoopCliArgs(process.argv.slice(2));
  const summary = await runAuditAutoLoop(args);
  process.exitCode = summary.escalated > 0 ? 2 : 0;
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  void runCli();
}
