import { describe, expect, it } from 'vitest';
import {
  formatEscalationRow,
  parseAutofixCliArgs,
  parseOllamaPatches,
  runAutofix,
  runAutofixLoop,
  sanitizePatchPath,
  type AutofixDeps,
  type EscalationEntry,
} from './autofix';
import type { SimFailureDump } from './runner';

function makeDump(seed: number): SimFailureDump {
  return {
    seed,
    mode: '4p',
    bot: 'fuzz',
    maxTurns: 20,
    failedAtActionIndex: 12,
    violations: [
      {
        code: 'ZONE_UNIQUENESS',
        message: 'Duplicate object obj_7 in hand and battlefield',
        details: { objectId: 'obj_7' },
      },
    ],
    actionTrace: [],
    finalState: {} as SimFailureDump['finalState'],
  };
}

describe('P5-04: Local Ollama Self-Healing Autofix Loop', () => {
  it('succeeds on attempt 2, commits on autofix/seed-42, and moves seed to regressions/', async () => {
    const gitCalls: string[][] = [];
    const writtenFiles: Record<string, string> = {};
    const movedFiles: Array<[string, string]> = [];
    const escalations: EscalationEntry[] = [];
    let ollamaAttempt = 0;

    const deps: AutofixDeps = {
      execGit: (args) => {
        gitCalls.push([...args]);
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
          return { ok: true, stdout: 'main', stderr: '' };
        }
        if (args[0] === 'rev-parse' && args[1] === '--short') {
          return { ok: true, stdout: 'abc1234', stderr: '' };
        }
        if (args[0] === 'status') {
          return { ok: true, stdout: '', stderr: '' };
        }
        return { ok: true, stdout: '', stderr: '' };
      },
      callOllama: async (_prompt, model) => {
        expect(model).toBe('qwen2.5-coder:7b');
        ollamaAttempt += 1;
        return JSON.stringify({
          patches: [
            {
              filePath: 'src/engine/zones.ts',
              content: `// patched attempt ${ollamaAttempt}\n`,
            },
          ],
        });
      },
      runSeed: (dump) => ({
        seed: dump.seed,
        passed: ollamaAttempt >= 2,
        turnsPlayed: 5,
        actionsExecuted: 20,
        winnerId: null,
        isDraw: false,
        violations: ollamaAttempt >= 2 ? [] : dump.violations,
      }),
      runVitest: () => ({ ok: true, output: 'All tests passed' }),
      readFile: (p) => (p.endsWith('.json') ? JSON.stringify(makeDump(42)) : '// source'),
      writeFile: (p, c) => {
        writtenFiles[p] = c;
      },
      fileExists: (p) => p.endsWith('seed-42.json') || p === 'src/engine/priority.ts',
      moveFile: (from, to) => {
        movedFiles.push([from, to]);
      },
      appendEscalation: (entry) => {
        escalations.push(entry);
      },
    };

    const res = await runAutofix('tests/sim/failures/seed-42.json', {}, deps);

    expect(res.fixed).toBe(true);
    expect(res.attempts).toBe(2);
    expect(res.branchName).toBe('autofix/seed-42');
    expect(res.committedHash).toBe('abc1234');
    expect(res.reverted).toBe(false);
    expect(res.escalated).toBe(false);
    expect(escalations).toHaveLength(0);
    expect(movedFiles).toHaveLength(1);
    expect(movedFiles[0]?.[1]).toContain('regressions');
    expect(gitCalls.some((c) => c[0] === 'checkout' && c[2] === 'autofix/seed-42')).toBe(true);
    expect(gitCalls.some((c) => c[0] === 'commit')).toBe(true);
    expect(writtenFiles['src/engine/zones.ts']).toContain('attempt 2');
  });

  it('caps strictly at 3 retries, reverts cleanly, never commits, and logs to ESCALATIONS.md', async () => {
    const gitCalls: string[][] = [];
    const escalations: EscalationEntry[] = [];
    let ollamaCalls = 0;

    const deps: AutofixDeps = {
      execGit: (args) => {
        gitCalls.push([...args]);
        if (args[0] === 'rev-parse') return { ok: true, stdout: 'main', stderr: '' };
        if (args[0] === 'status') return { ok: true, stdout: '', stderr: '' };
        return { ok: true, stdout: '', stderr: '' };
      },
      callOllama: async () => {
        ollamaCalls += 1;
        return JSON.stringify({
          patches: [{ filePath: 'src/engine/priority.ts', content: '// still broken' }],
        });
      },
      runSeed: (dump) => ({
        seed: dump.seed,
        passed: false,
        turnsPlayed: 3,
        actionsExecuted: 12,
        winnerId: null,
        isDraw: false,
        violations: dump.violations,
      }),
      runVitest: () => ({ ok: false, output: 'FAIL' }),
      readFile: (p) => (p.endsWith('.json') ? JSON.stringify(makeDump(99)) : '// source'),
      writeFile: () => {},
      fileExists: () => true,
      moveFile: () => {},
      appendEscalation: (entry) => {
        escalations.push(entry);
      },
    };

    // Even if caller passes maxRetries: 10, hard cap is strictly 3
    const res = await runAutofix('tests/sim/failures/seed-99.json', { maxRetries: 10 }, deps);

    expect(ollamaCalls).toBe(3);
    expect(res.fixed).toBe(false);
    expect(res.attempts).toBe(3);
    expect(res.reverted).toBe(true);
    expect(res.escalated).toBe(true);
    expect(gitCalls.some((c) => c[0] === 'commit')).toBe(false);
    expect(gitCalls.some((c) => c[0] === 'reset' && c[1] === '--hard')).toBe(true);
    expect(gitCalls.some((c) => c[0] === 'checkout' && c[1] === 'main')).toBe(true);
    expect(escalations).toHaveLength(1);
    expect(escalations[0]?.seedOrTicket).toBe('seed-99');
    expect(formatEscalationRow(escalations[0]!)).toContain('autofix/seed-99');
  });

  it('rejects any patch targeting legacy UI files, tests, or paths outside src/engine/*.ts', () => {
    expect(sanitizePatchPath('src/engine/zones.ts')).toBe('src/engine/zones.ts');
    expect(sanitizePatchPath('index.html')).toBeNull();
    expect(sanitizePatchPath('app.js')).toBeNull();
    expect(sanitizePatchPath('tabletop.css')).toBeNull();
    expect(sanitizePatchPath('firebase-bridge.js')).toBeNull();
    expect(sanitizePatchPath('tests/sim/invariants.ts')).toBeNull();
    expect(sanitizePatchPath('src/engine/../ui/board.ts')).toBeNull();

    expect(() =>
      parseOllamaPatches(
        JSON.stringify({
          patches: [{ filePath: 'app.js', content: 'alert(1)' }],
        }),
      ),
    ).toThrow(/Rejected disallowed patch path/);
  });

  it('parses both single-file and loop-mode CLI flags accurately', () => {
    expect(parseAutofixCliArgs(['tests/sim/failures/seed-7.json', '--push'])).toEqual({
      mode: 'single',
      failureFile: 'tests/sim/failures/seed-7.json',
      pushOnPass: true,
    });

    expect(
      parseAutofixCliArgs(['--players=4', '--games=5', '--push']),
    ).toEqual({
      mode: 'loop',
      players: 4,
      games: 5,
      startSeed: 1,
      bot: 'fuzz',
      maxTurns: 120,
      pushOnPass: true,
    });
  });

  it('runs loop mode across all games, autofixing or escalating failures and continuing', async () => {
    const logs: string[] = [];
    const escalations: EscalationEntry[] = [];
    const deps: AutofixDeps = {
      execGit: (args) => {
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
          return { ok: true, stdout: 'main', stderr: '' };
        }
        if (args[0] === 'rev-parse' && args[1] === '--short') {
          return { ok: true, stdout: 'def5678', stderr: '' };
        }
        if (args[0] === 'status') return { ok: true, stdout: '', stderr: '' };
        return { ok: true, stdout: '', stderr: '' };
      },
      callOllama: async () =>
        JSON.stringify({
          patches: [{ filePath: 'src/engine/zones.ts', content: '// patched\n' }],
        }),
      // Seed 2 fixes, seed 4 fails all 3 attempts
      runSeed: (dump) => ({
        seed: dump.seed,
        passed: dump.seed === 2,
        turnsPlayed: 4,
        actionsExecuted: 10,
        winnerId: null,
        isDraw: false,
        violations: dump.seed === 2 ? [] : dump.violations,
      }),
      runVitest: () => ({ ok: true, output: 'ok' }),
      readFile: (p) => {
        const match = /seed-(\d+)\.json/.exec(p);
        const s = match ? Number(match[1]) : 1;
        return JSON.stringify(makeDump(s));
      },
      writeFile: () => {},
      fileExists: () => true,
      moveFile: () => {},
      appendEscalation: (entry) => {
        escalations.push(entry);
      },
    };

    const summary = await runAutofixLoop(
      {
        players: 4,
        games: 5,
        pushOnPass: true,
        log: (line) => logs.push(line),
        runGame: ({ seed }) => {
          if (seed === 2 || seed === 4) {
            return {
              seed,
              passed: false,
              turnsPlayed: 3,
              actionsExecuted: 9,
              winnerId: null,
              isDraw: false,
              failureFilePath: `tests/sim/failures/seed-${seed}.json`,
              violations: makeDump(seed).violations,
            };
          }
          return {
            seed,
            passed: true,
            turnsPlayed: 15,
            actionsExecuted: 100,
            winnerId: 'p1',
            isDraw: false,
            violations: [],
          };
        },
      },
      deps,
    );

    expect(summary.gamesRun).toBe(5);
    expect(summary.passedCleanly).toBe(3);
    expect(summary.failedCount).toBe(2);
    expect(summary.fixedCount).toBe(1);
    expect(summary.escalatedCount).toBe(1);
    expect(escalations).toHaveLength(1);
    expect(escalations[0]?.seedOrTicket).toBe('seed-4');
    expect(logs.some((l) => l.includes('FIXED seed=2'))).toBe(true);
    expect(logs.some((l) => l.includes('ESCALATED seed=4'))).toBe(true);
    expect(logs.some((l) => l.includes('[5/5] PASS seed=5'))).toBe(true);
  });
});
