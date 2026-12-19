/**
 * Cross-Format Local Audit Sweep
 *
 * Runs Modern (200 Bo3), Standard (200 Bo3), Pioneer (200 Bo3), Legacy (200 Bo3),
 * and Commander (50 single games) sequentially with `--check=all` (100% local,
 * never invokes `--escalate-to-agy`). Tees each format's output to
 * `tests/sim/.logs/sweep-<format>-<timestamp>.log` and prints a combined summary.
 *
 * Usage: npm run audit:sweep
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const LOGS_DIR = path.join('tests', 'sim', '.logs');
fs.mkdirSync(LOGS_DIR, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-');

const SWEEP_PLAN = [
  { format: 'modern', games: 200, bo3: true },
  { format: 'standard', games: 200, bo3: true },
  { format: 'pioneer', games: 200, bo3: true },
  { format: 'legacy', games: 200, bo3: true },
  { format: 'commander', games: 50, bo3: false },
];

const results = [];

for (const step of SWEEP_PLAN) {
  const args = [
    'tsx',
    'tests/sim/auditor/autoLoop.ts',
    `--format=${step.format}`,
    `--games=${step.games}`,
    '--check=all',
    ...(step.bo3 ? ['--bo3'] : []),
  ];

  console.log(`\n[SWEEP] Starting ${step.format} (${step.games} ${step.bo3 ? 'Bo3 matches' : 'games'})...`);
  const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });

  const combinedOut = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
  const logPath = path.join(LOGS_DIR, `sweep-${step.format}-${stamp}.log`);
  fs.writeFileSync(logPath, `${combinedOut}\n`, 'utf8');

  const gamesRun = Number(/Games Run\s*\|\s*(\d+)/.exec(combinedOut)?.[1] ?? 0);
  const cleanGames = Number(/Clean Games\s*\|\s*(\d+)/.exec(combinedOut)?.[1] ?? 0);
  const uniqueBugs = Number(/Unique Bugs Found\s*\|\s*(\d+)/.exec(combinedOut)?.[1] ?? 0);
  const skipped = Number(/Skipped \(Cached\)\s*\|\s*(\d+)/.exec(combinedOut)?.[1] ?? 0);
  const cardCov = /Card Coverage\s*\|\s*([^\r\n]+)/.exec(combinedOut)?.[1]?.trim() ?? 'n/a';
  const unhandled = /Unhandled Clauses\s*\|\s*([^\r\n]+)/.exec(combinedOut)?.[1]?.trim() ?? 'none';

  results.push({
    format: step.format,
    gamesRun,
    cleanGames,
    uniqueBugs,
    skipped,
    cardCov,
    unhandled,
    logPath,
  });
}

console.log('\n=== COMBINED LOCAL SWEEP SUMMARY ===');
console.log('Format    | Games | Clean | New Bugs | Suppressed | Card Coverage');
console.log('----------|-------|-------|----------|------------|--------------');
for (const r of results) {
  console.log(
    `${r.format.padEnd(9)} | ${String(r.gamesRun).padEnd(5)} | ${String(r.cleanGames).padEnd(5)} | ${String(r.uniqueBugs).padEnd(8)} | ${String(r.skipped).padEnd(10)} | ${r.cardCov}`,
  );
}
for (const r of results) {
  console.log(`[SWEEP] ${r.format} unhandled clauses: ${r.unhandled} (log: ${r.logPath})`);
}
