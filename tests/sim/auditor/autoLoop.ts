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
  DEFAULT_OLLAMA_MODEL,
  HARD_MAX_RETRIES,
  formatEscalationRow,
  parseOllamaPatches,
  type EscalationEntry,
} from '../autofix';
import type { SimBotMode } from '../runner';
import { loadCardContracts, type CardContractsCache } from './cardContracts';
import {
  formatAuditCheckSelection,
  parseAuditCheckSelection,
  type AuditCheckName,
  type AuditCheckSelection,
  type AuditFormatMode,
} from './checks';
import {
  runAuditedGame,
  runAuditorBatch,
  type AuditedGameResult,
  type ParsedAuditorCliArgs,
} from './cli';
import type { AuditBatchSummary, GroupedAuditViolation } from './report';

export const DEFAULT_GENERATE_OLLAMA_URL = 'http://127.0.0.1:11434/api/generate';
export const DEFAULT_AGY_MODEL = 'gemini-4-neon-high';
export const OLLAMA_TIMEOUT_MS = 90_000;
export const SUBPROCESS_TIMEOUT_MS = 60_000;
export const AGY_TIMEOUT_MS = 320_000;

export interface ParsedAutoLoopArgs {
  readonly format: AuditFormatMode;
  readonly games: number;
  readonly maxTurns: number;
  readonly check: AuditCheckSelection;
  readonly push: boolean;
  readonly escalateToAgy: boolean;
  readonly agyModel: string;
  readonly bot: SimBotMode;
  readonly seed?: number;
  readonly failureOutputDir: string;
  readonly regressionsDir: string;
  readonly escalationsFile: string;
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
  }) => AuditedGameResult;
  readonly runVitest: () => { readonly ok: boolean; readonly output: string };
  readonly readFile: (filePath: string) => string;
  readonly writeFile: (filePath: string, content: string) => void;
  readonly fileExists: (filePath: string) => boolean;
  readonly moveFile: (fromPath: string, toPath: string) => void;
  readonly appendEscalation: (entry: EscalationEntry) => void;
  readonly removeEscalation: (seedOrTicket: string) => void;
  readonly callAgy: (
    prompt: string,
    agyModel: string,
  ) => { readonly ok: boolean; readonly stdout: string; readonly stderr: string };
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
  readonly outcomes: readonly UniqueBugFixOutcome[];
}

export function parseAutoLoopCliArgs(argv: readonly string[]): ParsedAutoLoopArgs {
  let format: AuditFormatMode = 'commander';
  let games = 25;
  let maxTurns = 120;
  let check: AuditCheckSelection = 'all';
  let push = false;
  let escalateToAgy = false;
  let agyModel = DEFAULT_AGY_MODEL;
  let bot: SimBotMode = 'heuristic';
  let seed: number | undefined;
  let failureOutputDir = path.join('tests', 'sim', 'failures');
  let regressionsDir = path.join('tests', 'sim', 'regressions');
  let escalationsFile = 'ESCALATIONS.md';

  for (const arg of argv) {
    if (arg === '--push') {
      push = true;
    } else if (arg === '--escalate-to-agy') {
      escalateToAgy = true;
    } else if (arg.startsWith('--agy-model=')) {
      const val = arg.slice('--agy-model='.length).trim();
      if (val) agyModel = val;
    } else if (arg.startsWith('--format=')) {
      const val = arg.slice('--format='.length);
      if (val === 'commander' || val === '60card') format = val;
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
    } else if (arg.startsWith('--regressions-dir=')) {
      regressionsDir = arg.slice('--regressions-dir='.length);
    } else if (arg.startsWith('--escalations-file=')) {
      escalationsFile = arg.slice('--escalations-file='.length);
    }
  }

  return {
    format,
    games,
    maxTurns,
    check,
    push,
    escalateToAgy,
    agyModel,
    bot,
    ...(seed !== undefined ? { seed } : {}),
    failureOutputDir,
    regressionsDir,
    escalationsFile,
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
        options: { num_predict: 1024, num_ctx: 8192, temperature: 0.1 },
        system:
          'You are a strict TypeScript MTG rules engine debugger. Respond ONLY with valid JSON: {"patches":[{"filePath":"src/engine/<file>.ts","content":"<full updated file>"}]}. Never modify files outside src/engine/.',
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

function defaultCallAgy(
  prompt: string,
  agyModel: string,
): { readonly ok: boolean; readonly stdout: string; readonly stderr: string } {
  const cmd = process.platform === 'win32' ? 'agy.cmd' : 'agy';
  const res = spawnSync(
    cmd,
    [
      '-p',
      prompt,
      '--model',
      agyModel,
      '--print-timeout',
      '300s',
      '--output-format',
      'json',
    ],
    {
      encoding: 'utf8',
      timeout: AGY_TIMEOUT_MS,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    },
  );
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code;
  const timedOut = errCode === 'ETIMEDOUT' || res.signal === 'SIGTERM';
  const missing = errCode === 'ENOENT';
  return {
    ok: !timedOut && !missing && res.status === 0,
    stdout: (res.stdout ?? '').trim(),
    stderr: missing
      ? 'agy CLI not found on PATH'
      : timedOut
        ? `agy timed out after ${AGY_TIMEOUT_MS}ms`
        : (res.stderr ?? '').trim(),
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
  };

  const re = anchorPattern[checkName];
  const hitIdx = lines.findIndex((l) => re.test(l));
  const center = hitIdx === -1 ? 0 : hitIdx;
  const start = Math.max(0, center - 10);
  const end = Math.min(lines.length, start + windowLines);
  return lines
    .slice(start, end)
    .map((l, idx) => `${start + idx + 1}: ${l}`)
    .join('\n');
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
    `Relevant ~40-line code window:\n${sourceContext}`,
    `Return ONLY valid JSON: {"patches":[{"filePath":"src/engine/<file>.ts","content":"<full updated content>"}]}`,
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

  if (summary.outcomes.length > 0) {
    lines.push('------------------------------------------------------------');
    for (const o of summary.outcomes) {
      const status = o.fixed ? 'FIXED' : 'ESCALATED';
      lines.push(
        `[${status}] seed=${o.sampleSeed} (${o.duplicateCount}x) tries=${o.attempts} branch=${o.branchName} :: ${o.signature}`,
      );
    }
  }
  return lines.join('\n');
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

  deps.log(
    `[AUDIT:AUTO] Running ${args.seed !== undefined ? `seed=${args.seed}` : `${args.games} game(s)`} (format=${args.format}, check=${formatAuditCheckSelection(args.check)}, maxTurns=${args.maxTurns}, push=${args.push})`,
  );

  const batch = deps.runBatch({
    format: args.format,
    games: args.games,
    maxTurns: args.maxTurns,
    ...(args.seed !== undefined ? { seed: args.seed } : {}),
    check: args.check,
    reportOnly: false,
    bot: args.bot,
    failureOutputDir: args.failureOutputDir,
  });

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
      outcomes: [],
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

  const outcomes: UniqueBugFixOutcome[] = [];
  let autoFixed = 0;
  let escalated = 0;

  const totalBugs = batch.grouped.length;
  for (let bugIdx = 0; bugIdx < totalBugs; bugIdx += 1) {
    const bug = batch.grouped[bugIdx]!;
    const bugTag = `[${bugIdx + 1}/${totalBugs}]`;
    const slug = slugifyAuditSignature(bug.signature);
    const branchName = `autofix/audit-${slug}`;
    const dumpFilePath = path.join(args.failureOutputDir, `audit-${bug.sampleSeed}.json`);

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
        const patches = parseOllamaPatches(raw);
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
      // Return to baseBranch cleanly before moving to the next unique bug
      deps.execGit(['checkout', baseBranch]);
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
        category: bug.checkName.toUpperCase(),
        summary: `${diffSummary} | err=${lastFeedback}`.slice(0, 240),
        dumpPath: dumpFilePath,
      });

      let agyResolved = false;
      if (args.escalateToAgy) {
        const agyPrompt = [
          `Fix the escalated MTG rules bug in src/engine/ logged in ${args.escalationsFile} (${seedOrTicket}).`,
          `Signature: ${bug.signature}`,
          `Ledger diff: seq=${bug.sampleSeq} T${bug.sampleTurn}/${bug.sampleStep} expected=${JSON.stringify(bug.expected)} actual=${JSON.stringify(bug.actual)}`,
          `Sample seed dump: ${dumpFilePath}`,
          `Do NOT weaken tests/sim/invariants.ts or tests/sim/auditor/.`,
        ].join('\n');

        deps.log(
          `[AUDIT:AUTO] ${bugTag} escalating to agy (${args.agyModel})...`,
        );
        const agyRes = deps.callAgy(agyPrompt, args.agyModel);
        if (agyRes.stdout) deps.log(`[AUDIT:AUTO] ${bugTag} agy stdout: ${agyRes.stdout.slice(0, 300)}`);
        if (agyRes.stderr) deps.log(`[AUDIT:AUTO] ${bugTag} agy stderr: ${agyRes.stderr.slice(0, 300)}`);

        if (agyRes.ok) {
          const vitestAfterAgy = deps.runVitest();
          const reAuditAfterAgy = vitestAfterAgy.ok
            ? deps.runSingleAudit({
                format: args.format,
                seed: bug.sampleSeed,
                maxTurns: args.maxTurns,
                check: args.check,
                bot: args.bot,
                contracts,
                reportOnly: true,
                failureOutputDir: args.failureOutputDir,
              })
            : null;

          if (
            vitestAfterAgy.ok &&
            reAuditAfterAgy !== null &&
            reAuditAfterAgy.violations.length === 0
          ) {
            agyResolved = true;
            autoFixed += 1;
            deps.log(`[AUDIT:AUTO] ${bugTag} agy resolved ${seedOrTicket}`);

            const regressionPath = path.join(args.regressionsDir, path.basename(dumpFilePath));
            if (deps.fileExists(dumpFilePath)) {
              deps.moveFile(dumpFilePath, regressionPath);
              movedToRegressionPath = regressionPath;
            }
            deps.removeEscalation(seedOrTicket);

            if (args.push) {
              deps.execGit(['add', 'src/engine', args.regressionsDir, args.escalationsFile]);
              deps.execGit([
                'commit',
                '-m',
                `fix(audit): resolve ${slug} via agy (${seedOrTicket})`,
              ]);
              deps.execGit(['push', 'origin', baseBranch]);
            }

            const hashRes = deps.execGit(['rev-parse', '--short', 'HEAD']);
            outcomes.push({
              signature: bug.signature,
              slug,
              branchName: baseBranch,
              sampleSeed: bug.sampleSeed,
              duplicateCount: bug.count,
              fixed: true,
              attempts,
              committedHash: hashRes.stdout || 'unknown',
              ...(movedToRegressionPath !== undefined ? { movedToRegressionPath } : {}),
              escalated: false,
            });
          } else {
            deps.log(`[AUDIT:AUTO] ${bugTag} agy left open (${seedOrTicket}: verification failed)`);
          }
        } else {
          deps.log(`[AUDIT:AUTO] ${bugTag} agy left open (${seedOrTicket}: ${agyRes.stderr || 'non-zero exit'})`);
        }
      }

      if (!agyResolved) {
        if (args.push) {
          deps.log(`[AUDIT:AUTO] ${bugTag} pushing ESCALATIONS.md to ${baseBranch}...`);
          deps.execGit(['add', args.escalationsFile]);
          deps.execGit(['commit', '-m', `chore: log audit escalation ${slug}`]);
          const pushRes = deps.execGit(['push', 'origin', baseBranch]);
          if (!pushRes.ok) {
            deps.log(`[AUDIT:AUTO] ${bugTag} warning: git push ESCALATIONS.md failed: ${pushRes.stderr}`);
          }
        }

        escalated += 1;
        outcomes.push({
          signature: bug.signature,
          slug,
          branchName,
          sampleSeed: bug.sampleSeed,
          duplicateCount: bug.count,
          fixed: false,
          attempts,
          escalated: true,
          error: lastFeedback,
        });
      }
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
    outcomes,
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
