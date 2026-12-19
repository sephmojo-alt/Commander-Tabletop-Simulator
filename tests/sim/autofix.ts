/**
 * Commander Tabletop Simulator — Local Ollama Self-Healing Autofix Loop
 *
 * Workflow:
 * 1. Read failing seed dump (`tests/sim/failures/seed-<N>.json`) — or run `runner.ts` to find one.
 * 2. Isolate on git branch `autofix/seed-<N>` (never commits unverified code to `main`).
 * 3. Retry up to a hard cap of 3 attempts with local Ollama (`qwen2.5-coder:7b`):
 *    - Sanitize proposed file patches strictly to `^src/engine/.+\.ts$`.
 *    - Re-run failing seed + full `npx vitest run`.
 * 4. On pass: move failing seed into `tests/sim/regressions/seed-<N>.json` and commit on `autofix/seed-<N>`.
 * 5. After 3 failed attempts: revert working tree cleanly, return to base branch, and log to `ESCALATIONS.md`.
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  runSeededSimulation,
  type SimBotMode,
  type SimFailureDump,
  type SimMode,
  type SimRunSummary,
} from './runner';

export const HARD_MAX_RETRIES = 3;
export const DEFAULT_OLLAMA_MODEL = 'qwen2.5-coder:7b';
export const DEFAULT_OLLAMA_URL = 'http://localhost:11434/api/chat';
export const AUTOFIX_OLLAMA_TIMEOUT_MS = 90_000;
export const AUTOFIX_SUBPROCESS_TIMEOUT_MS = 60_000;

const ALLOWED_ENGINE_PATH_RE = /^src\/engine\/[A-Za-z0-9_/-]+\.ts$/;

export interface ProposedPatch {
  readonly filePath: string;
  readonly content: string;
}

export interface AutofixDeps {
  readonly execGit: (args: readonly string[]) => {
    readonly ok: boolean;
    readonly stdout: string;
    readonly stderr: string;
  };
  readonly callOllama: (prompt: string, model: string, ollamaUrl: string) => Promise<string>;
  readonly runSeed: (dump: SimFailureDump) => SimRunSummary;
  readonly runVitest: () => { readonly ok: boolean; readonly output: string };
  readonly readFile: (filePath: string) => string;
  readonly writeFile: (filePath: string, content: string) => void;
  readonly fileExists: (filePath: string) => boolean;
  readonly moveFile: (fromPath: string, toPath: string) => void;
  readonly appendEscalation: (entry: EscalationEntry) => void;
}

export interface EscalationEntry {
  readonly dateUtc: string;
  readonly seedOrTicket: string;
  readonly branch: string;
  readonly category: string;
  readonly summary: string;
  readonly dumpPath: string;
}

export interface AutofixOptions {
  readonly model?: string;
  readonly maxRetries?: number;
  readonly ollamaUrl?: string;
  readonly regressionsDir?: string;
  readonly escalationsFile?: string;
  readonly pushOnPass?: boolean;
}

export interface AutofixResult {
  readonly seed: number;
  readonly branchName: string;
  readonly fixed: boolean;
  readonly attempts: number;
  readonly committedHash?: string;
  readonly movedToRegressionPath?: string;
  readonly reverted: boolean;
  readonly escalated: boolean;
  readonly error?: string;
}

export interface AutofixLoopOptions {
  readonly players: 2 | 4;
  readonly games: number;
  readonly startSeed?: number;
  readonly bot?: SimBotMode;
  readonly maxTurns?: number;
  readonly pushOnPass?: boolean;
  readonly failureOutputDir?: string;
  readonly regressionsDir?: string;
  readonly escalationsFile?: string;
  readonly model?: string;
  readonly maxRetries?: number;
  readonly ollamaUrl?: string;
  readonly runGame?: (opts: {
    readonly mode: SimMode;
    readonly seed: number;
    readonly bot: SimBotMode;
    readonly maxTurns: number;
    readonly failureOutputDir: string;
  }) => SimRunSummary;
  readonly log?: (line: string) => void;
}

export interface AutofixLoopSummary {
  readonly players: 2 | 4;
  readonly gamesRun: number;
  readonly passedCleanly: number;
  readonly failedCount: number;
  readonly fixedCount: number;
  readonly escalatedCount: number;
  readonly results: readonly AutofixResult[];
}

export type ParsedAutofixCli =
  | { readonly mode: 'single'; readonly failureFile: string; readonly pushOnPass: boolean }
  | {
      readonly mode: 'loop';
      readonly players: 2 | 4;
      readonly games: number;
      readonly startSeed: number;
      readonly bot: SimBotMode;
      readonly maxTurns: number;
      readonly pushOnPass: boolean;
    };

export function sanitizePatchPath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (normalized.includes('..')) {
    return null;
  }
  if (!ALLOWED_ENGINE_PATH_RE.test(normalized)) {
    return null;
  }
  return normalized;
}

export function parseOllamaPatches(
  rawResponse: string,
  readFileFn: (filePath: string) => string = (p) => fs.readFileSync(p, 'utf8'),
): readonly ProposedPatch[] {
  const trimmed = rawResponse.trim();
  const jsonText = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    : trimmed;

  const parsed = JSON.parse(jsonText) as {
    readonly patches?: readonly { readonly filePath?: unknown; readonly content?: unknown }[];
    readonly edits?: readonly {
      readonly filePath?: unknown;
      readonly search?: unknown;
      readonly replace?: unknown;
    }[];
  };

  if (parsed && Array.isArray(parsed.edits)) {
    const fileContents = new Map<string, string>();
    for (const e of parsed.edits) {
      if (
        typeof e.filePath !== 'string' ||
        typeof e.search !== 'string' ||
        typeof e.replace !== 'string'
      ) {
        throw new Error('Invalid edit entry shape (expected {filePath, search, replace})');
      }
      const safePath = sanitizePatchPath(e.filePath);
      if (safePath === null) {
        throw new Error(
          `Rejected disallowed patch path "${e.filePath}" (only src/engine/*.ts may be modified)`,
        );
      }
      const current = fileContents.get(safePath) ?? readFileFn(safePath);
      const normCurrent = current.replace(/\r\n/g, '\n');
      const normSearch = e.search.replace(/\r\n/g, '\n');
      const normReplace = e.replace.replace(/\r\n/g, '\n');
      if (!normSearch || !normCurrent.includes(normSearch)) {
        throw new Error(`Edit search snippet not found in "${safePath}"`);
      }
      const updated = normCurrent.replace(normSearch, normReplace);
      fileContents.set(safePath, updated);
    }
    return [...fileContents.entries()].map(([filePath, content]) => ({ filePath, content }));
  }

  if (!parsed || !Array.isArray(parsed.patches)) {
    throw new Error('Ollama response missing "edits" or "patches" array');
  }

  const sanitized: ProposedPatch[] = [];
  for (const p of parsed.patches) {
    if (typeof p.filePath !== 'string' || typeof p.content !== 'string') {
      throw new Error('Invalid patch entry shape');
    }
    const safePath = sanitizePatchPath(p.filePath);
    if (safePath === null) {
      throw new Error(
        `Rejected disallowed patch path "${p.filePath}" (only src/engine/*.ts may be modified)`,
      );
    }
    sanitized.push({ filePath: safePath, content: p.content });
  }
  return sanitized;
}

export function formatEscalationRow(entry: EscalationEntry): string {
  const clean = (s: string) => s.replace(/\|/g, '/').replace(/\r?\n/g, ' ').trim();
  return `| ${clean(entry.dateUtc)} | ${clean(entry.seedOrTicket)} | \`${clean(entry.branch)}\` | ${clean(entry.category)} | ${clean(entry.summary)} | \`${clean(entry.dumpPath)}\` | OPEN |`;
}

function defaultExecGit(args: readonly string[]) {
  const res = spawnSync('git', [...args], {
    encoding: 'utf8',
    timeout: AUTOFIX_SUBPROCESS_TIMEOUT_MS,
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
      ? `git ${args.join(' ')} timed out after ${AUTOFIX_SUBPROCESS_TIMEOUT_MS}ms`
      : (res.stderr ?? '').trim(),
  };
}

async function defaultCallOllama(
  prompt: string,
  model: string,
  ollamaUrl: string,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(ollamaUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(AUTOFIX_OLLAMA_TIMEOUT_MS),
      body: JSON.stringify({
        model,
        stream: false,
        format: 'json',
        options: { num_predict: 1024, num_ctx: 8192, temperature: 0.1 },
        messages: [
          {
            role: 'system',
            content:
              'You are a strict TypeScript MTG rules engine debugger. Respond ONLY with JSON: {"patches":[{"filePath":"src/engine/<file>.ts","content":"<full updated file>"}]}. Never modify files outside src/engine/.',
          },
          { role: 'user', content: prompt },
        ],
      }),
    });
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    if (isTimeout) {
      throw new Error(`Ollama chat timed out after ${AUTOFIX_OLLAMA_TIMEOUT_MS}ms`);
    }
    throw err;
  }
  if (!response.ok) {
    throw new Error(`Ollama HTTP ${response.status}: ${await response.text()}`);
  }
  const json = (await response.json()) as { readonly message?: { readonly content?: string } };
  return json.message?.content ?? '';
}

function defaultRunVitest() {
  const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const res = spawnSync(cmd, ['vitest', 'run'], {
    encoding: 'utf8',
    timeout: AUTOFIX_SUBPROCESS_TIMEOUT_MS,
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
      ? `npx vitest run timed out after ${AUTOFIX_SUBPROCESS_TIMEOUT_MS}ms`
      : `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim(),
  };
}

function createDefaultDeps(escalationsFile: string): AutofixDeps {
  return {
    execGit: defaultExecGit,
    callOllama: defaultCallOllama,
    runSeed: (dump) =>
      runSeededSimulation({
        mode: dump.mode,
        seed: dump.seed,
        bot: dump.bot,
        maxTurns: dump.maxTurns,
      }),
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
  };
}

function buildAutofixPrompt(
  dump: SimFailureDump,
  attempt: number,
  previousFeedback: string,
  engineFilesContext: string,
): string {
  return [
    `Autofix Attempt ${attempt}/${HARD_MAX_RETRIES} for failing simulation seed ${dump.seed}.`,
    `Mode: ${dump.mode}, Bot: ${dump.bot}, Failed at action index: ${dump.failedAtActionIndex}.`,
    `Violations:\n${JSON.stringify(dump.violations, null, 2)}`,
    `Last 10 actions:\n${JSON.stringify(dump.actionTrace.slice(-10), null, 2)}`,
    previousFeedback ? `Previous attempt feedback:\n${previousFeedback}` : '',
    `Relevant engine files:\n${engineFilesContext}`,
    `Return ONLY valid JSON: {"patches":[{"filePath":"src/engine/<file>.ts","content":"<full updated content>"}]}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export async function runAutofix(
  failureFilePath: string,
  options?: AutofixOptions,
  depOverrides?: Partial<AutofixDeps>,
): Promise<AutofixResult> {
  const escalationsFile = options?.escalationsFile ?? 'ESCALATIONS.md';
  const regressionsDir = options?.regressionsDir ?? path.join('tests', 'sim', 'regressions');
  const model = options?.model ?? DEFAULT_OLLAMA_MODEL;
  const ollamaUrl = options?.ollamaUrl ?? process.env.OLLAMA_URL ?? DEFAULT_OLLAMA_URL;
  const maxRetries = Math.max(1, Math.min(options?.maxRetries ?? HARD_MAX_RETRIES, HARD_MAX_RETRIES));
  const deps: AutofixDeps = { ...createDefaultDeps(escalationsFile), ...depOverrides };

  const dump = JSON.parse(deps.readFile(failureFilePath)) as SimFailureDump;
  const branchName = `autofix/seed-${dump.seed}`;

  // Record base branch to return cleanly on escalation
  const baseBranchRes = deps.execGit(['rev-parse', '--abbrev-ref', 'HEAD']);
  const baseBranch = baseBranchRes.ok && baseBranchRes.stdout ? baseBranchRes.stdout : 'main';

  // Ensure working tree is clean before branching
  const statusRes = deps.execGit(['status', '--porcelain']);
  if (statusRes.ok && statusRes.stdout.length > 0) {
    return {
      seed: dump.seed,
      branchName,
      fixed: false,
      attempts: 0,
      reverted: false,
      escalated: false,
      error: 'Working tree is dirty; commit or stash changes before running autofix.',
    };
  }

  // Create or checkout isolated autofix branch
  const checkoutRes = deps.execGit(['checkout', '-B', branchName]);
  if (!checkoutRes.ok) {
    return {
      seed: dump.seed,
      branchName,
      fixed: false,
      attempts: 0,
      reverted: false,
      escalated: false,
      error: `Failed to checkout branch ${branchName}: ${checkoutRes.stderr}`,
    };
  }

  let attempts = 0;
  let lastFeedback = '';

  const priorityFileContext = deps.fileExists('src/engine/priority.ts')
    ? `--- src/engine/priority.ts ---\n${deps.readFile('src/engine/priority.ts').split(/\r?\n/).slice(0, 40).join('\n')}`
    : '';

  while (attempts < maxRetries) {
    attempts += 1;
    const prompt = buildAutofixPrompt(dump, attempts, lastFeedback, priorityFileContext);

    try {
      const rawResponse = await deps.callOllama(prompt, model, ollamaUrl);
      const patches = parseOllamaPatches(rawResponse);

      if (patches.length === 0) {
        lastFeedback = 'No patches returned by Ollama.';
        continue;
      }

      for (const patch of patches) {
        deps.writeFile(patch.filePath, patch.content);
      }

      const seedResult = deps.runSeed(dump);
      if (!seedResult.passed) {
        lastFeedback = `Seed ${dump.seed} still failed: ${JSON.stringify(seedResult.violations)}`;
        deps.execGit(['checkout', '--', '.']);
        continue;
      }

      const testResult = deps.runVitest();
      if (!testResult.ok) {
        lastFeedback = `Vitest failed:\n${testResult.output.slice(-2000)}`;
        deps.execGit(['checkout', '--', '.']);
        continue;
      }

      // Both failing seed AND full Vitest suite passed!
      const regressionPath = path.join(regressionsDir, path.basename(failureFilePath));
      if (deps.fileExists(failureFilePath)) {
        deps.moveFile(failureFilePath, regressionPath);
      }

      deps.execGit(['add', 'src/engine', regressionsDir]);
      if (!deps.fileExists(failureFilePath)) {
        deps.execGit(['add', '-u', failureFilePath]);
      }

      const commitMsg = `feat: autofix seed-${dump.seed} invariant violation`;
      const commitRes = deps.execGit(['commit', '-m', commitMsg]);
      if (!commitRes.ok) {
        lastFeedback = `Git commit failed: ${commitRes.stderr}`;
        continue;
      }

      if (options?.pushOnPass) {
        deps.execGit(['push', '-u', 'origin', branchName]);
      }

      const hashRes = deps.execGit(['rev-parse', '--short', 'HEAD']);
      return {
        seed: dump.seed,
        branchName,
        fixed: true,
        attempts,
        committedHash: hashRes.stdout || 'unknown',
        movedToRegressionPath: regressionPath,
        reverted: false,
        escalated: false,
      };
    } catch (err) {
      lastFeedback = err instanceof Error ? err.message : String(err);
      deps.execGit(['checkout', '--', '.']);
    }
  }

  // All 3 retries exhausted -> revert cleanly, return to base branch, and log to ESCALATIONS.md
  deps.execGit(['reset', '--hard', 'HEAD']);
  deps.execGit(['checkout', baseBranch]);

  const violationSummary = dump.violations.map((v) => `${v.code}: ${v.message}`).join('; ');
  deps.appendEscalation({
    dateUtc: new Date().toISOString(),
    seedOrTicket: `seed-${dump.seed}`,
    branch: branchName,
    category: dump.violations[0]?.code ?? 'SIM_FAILURE',
    summary: `${violationSummary} | Last autofix error: ${lastFeedback}`.slice(0, 220),
    dumpPath: failureFilePath,
  });

  return {
    seed: dump.seed,
    branchName,
    fixed: false,
    attempts,
    reverted: true,
    escalated: true,
    error: lastFeedback,
  };
}

export function parseAutofixCliArgs(argv: readonly string[]): ParsedAutofixCli | null {
  const pushOnPass = argv.includes('--push');
  const hasLoopFlag = argv.some((a) => a.startsWith('--players=') || a.startsWith('--games='));

  if (!hasLoopFlag) {
    const failureFile = argv.find((a) => !a.startsWith('--'));
    if (!failureFile) {
      return null;
    }
    return { mode: 'single', failureFile, pushOnPass };
  }

  let players: 2 | 4 = 4;
  let games = 10;
  let startSeed = 1;
  let bot: SimBotMode = 'fuzz';
  let maxTurns = 120;

  for (const arg of argv) {
    if (arg.startsWith('--players=')) {
      const val = Number.parseInt(arg.slice('--players='.length), 10);
      if (val === 2 || val === 4) players = val;
    } else if (arg.startsWith('--games=')) {
      const val = Number.parseInt(arg.slice('--games='.length), 10);
      if (Number.isInteger(val) && val > 0) games = val;
    } else if (arg.startsWith('--seed=')) {
      const val = Number.parseInt(arg.slice('--seed='.length), 10);
      if (Number.isInteger(val)) startSeed = val;
    } else if (arg.startsWith('--bot=')) {
      const val = arg.slice('--bot='.length);
      if (val === 'heuristic' || val === 'fuzz' || val === 'mixed') bot = val;
    } else if (arg.startsWith('--max-turns=')) {
      const val = Number.parseInt(arg.slice('--max-turns='.length), 10);
      if (Number.isInteger(val) && val > 0) maxTurns = val;
    }
  }

  return { mode: 'loop', players, games, startSeed, bot, maxTurns, pushOnPass };
}

export async function runAutofixLoop(
  options: AutofixLoopOptions,
  depOverrides?: Partial<AutofixDeps>,
): Promise<AutofixLoopSummary> {
  const mode: SimMode = options.players === 2 ? '2p' : '4p';
  const startSeed = options.startSeed ?? 1;
  const bot: SimBotMode = options.bot ?? 'fuzz';
  const maxTurns = options.maxTurns ?? 120;
  const failureOutputDir = options.failureOutputDir ?? path.join('tests', 'sim', 'failures');
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const runGame =
    options.runGame ??
    ((opts) =>
      runSeededSimulation({
        mode: opts.mode,
        seed: opts.seed,
        bot: opts.bot,
        maxTurns: opts.maxTurns,
        failureOutputDir: opts.failureOutputDir,
      }));

  const execGit = depOverrides?.execGit ?? defaultExecGit;
  const baseBranchRes = execGit(['rev-parse', '--abbrev-ref', 'HEAD']);
  const baseBranch = baseBranchRes.ok && baseBranchRes.stdout ? baseBranchRes.stdout : 'main';

  let passedCleanly = 0;
  let failedCount = 0;
  let fixedCount = 0;
  let escalatedCount = 0;
  const results: AutofixResult[] = [];

  log(
    `[AUTOFIX-LOOP] Starting ${options.games} ${options.players}-player game(s) (bot=${bot}, startSeed=${startSeed}, maxTurns=${maxTurns}, push=${Boolean(options.pushOnPass)})`,
  );

  for (let i = 0; i < options.games; i += 1) {
    const seed = startSeed + i;
    const summary = runGame({ mode, seed, bot, maxTurns, failureOutputDir });

    if (summary.passed) {
      passedCleanly += 1;
      log(
        `[${i + 1}/${options.games}] PASS seed=${seed} turns=${summary.turnsPlayed} actions=${summary.actionsExecuted} winner=${summary.winnerId ?? 'none'}`,
      );
      continue;
    }

    failedCount += 1;
    const failureFile =
      summary.failureFilePath ?? path.join(failureOutputDir, `seed-${seed}.json`);
    log(
      `[${i + 1}/${options.games}] FAIL seed=${seed} (${summary.violations.map((v) => v.code).join(', ')}) -> running autofix on ${failureFile}`,
    );

    const fixRes = await runAutofix(
      failureFile,
      {
        ...(options.model !== undefined ? { model: options.model } : {}),
        ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
        ...(options.ollamaUrl !== undefined ? { ollamaUrl: options.ollamaUrl } : {}),
        ...(options.regressionsDir !== undefined ? { regressionsDir: options.regressionsDir } : {}),
        ...(options.escalationsFile !== undefined
          ? { escalationsFile: options.escalationsFile }
          : {}),
        ...(options.pushOnPass !== undefined ? { pushOnPass: options.pushOnPass } : {}),
      },
      depOverrides,
    );
    results.push(fixRes);

    if (fixRes.fixed) {
      fixedCount += 1;
      log(
        `[${i + 1}/${options.games}] FIXED seed=${seed} attempts=${fixRes.attempts} branch=${fixRes.branchName} commit=${fixRes.committedHash ?? 'n/a'}`,
      );
      // Return to baseBranch before continuing loop so next failing seed branches cleanly
      execGit(['checkout', baseBranch]);
    } else {
      escalatedCount += 1;
      log(
        `[${i + 1}/${options.games}] ESCALATED seed=${seed} attempts=${fixRes.attempts} reverted=${fixRes.reverted} -> logged to ESCALATIONS.md`,
      );
    }
  }

  log(
    `[AUTOFIX-LOOP] Complete: games=${options.games} passed=${passedCleanly} failed=${failedCount} fixed=${fixedCount} escalated=${escalatedCount}`,
  );

  return {
    players: options.players,
    gamesRun: options.games,
    passedCleanly,
    failedCount,
    fixedCount,
    escalatedCount,
    results,
  };
}

async function runCli(): Promise<void> {
  const parsed = parseAutofixCliArgs(process.argv.slice(2));
  if (!parsed) {
    console.error(
      'Usage:\n  npx tsx tests/sim/autofix.ts <tests/sim/failures/seed-N.json> [--push]\n  npx tsx tests/sim/autofix.ts --players=<2|4> --games=<N> [--seed=<N>] [--bot=fuzz|heuristic|mixed] [--max-turns=30] [--push]',
    );
    process.exitCode = 1;
    return;
  }

  if (parsed.mode === 'single') {
    const result = await runAutofix(parsed.failureFile, { pushOnPass: parsed.pushOnPass });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.fixed ? 0 : 1;
    return;
  }

  const loopSummary = await runAutofixLoop({
    players: parsed.players,
    games: parsed.games,
    startSeed: parsed.startSeed,
    bot: parsed.bot,
    maxTurns: parsed.maxTurns,
    pushOnPass: parsed.pushOnPass,
  });
  process.exitCode = loopSummary.escalatedCount > 0 ? 1 : 0;
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  void runCli();
}
