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
import { runSeededSimulation, type SimFailureDump, type SimRunSummary } from './runner';

export const HARD_MAX_RETRIES = 3;
export const DEFAULT_OLLAMA_MODEL = 'qwen2.5-coder:7b';
export const DEFAULT_OLLAMA_URL = 'http://localhost:11434/api/chat';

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

export function parseOllamaPatches(rawResponse: string): readonly ProposedPatch[] {
  const trimmed = rawResponse.trim();
  const jsonText = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    : trimmed;

  const parsed = JSON.parse(jsonText) as {
    readonly patches?: readonly { readonly filePath?: unknown; readonly content?: unknown }[];
  };
  if (!parsed || !Array.isArray(parsed.patches)) {
    throw new Error('Ollama response missing "patches" array');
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
  const res = spawnSync('git', [...args], { encoding: 'utf8' });
  return {
    ok: res.status === 0,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
  };
}

async function defaultCallOllama(
  prompt: string,
  model: string,
  ollamaUrl: string,
): Promise<string> {
  const response = await fetch(ollamaUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      format: 'json',
      options: { temperature: 0 },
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
  if (!response.ok) {
    throw new Error(`Ollama HTTP ${response.status}: ${await response.text()}`);
  }
  const json = (await response.json()) as { readonly message?: { readonly content?: string } };
  return json.message?.content ?? '';
}

function defaultRunVitest() {
  const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const res = spawnSync(cmd, ['vitest', 'run'], { encoding: 'utf8' });
  return {
    ok: res.status === 0,
    output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim(),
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
    ? `--- src/engine/priority.ts ---\n${deps.readFile('src/engine/priority.ts').slice(0, 6000)}`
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

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const failureFile = args.find((a) => !a.startsWith('--'));
  const pushOnPass = args.includes('--push');

  if (!failureFile) {
    console.error('Usage: npx tsx tests/sim/autofix.ts <tests/sim/failures/seed-N.json> [--push]');
    process.exitCode = 1;
    return;
  }

  const result = await runAutofix(failureFile, { pushOnPass });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.fixed ? 0 : 1;
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  void runCli();
}
