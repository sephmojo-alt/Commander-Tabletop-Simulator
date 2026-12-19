import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRunnerCliArgs, runSeededSimulation, type SimFailureDump } from './runner';

describe('P5-03: Seeded Headless CLI Simulation Runner', () => {
  it('completes 5 deterministic 2p and 5 deterministic 4p heuristic seeds with zero invariant violations', () => {
    for (let seed = 1; seed <= 5; seed += 1) {
      const res2p = runSeededSimulation({
        mode: '2p',
        seed,
        bot: 'heuristic',
        maxTurns: 12,
      });
      expect(res2p.passed, `2p seed ${seed} failed: ${JSON.stringify(res2p.violations)}`).toBe(true);
      expect(res2p.violations).toEqual([]);
      expect(res2p.actionsExecuted).toBeGreaterThan(0);

      const res4p = runSeededSimulation({
        mode: '4p',
        seed,
        bot: 'heuristic',
        maxTurns: 10,
      });
      expect(res4p.passed, `4p seed ${seed} failed: ${JSON.stringify(res4p.violations)}`).toBe(true);
      expect(res4p.violations).toEqual([]);
      expect(res4p.actionsExecuted).toBeGreaterThan(0);
    }
  });

  it('completes 5 deterministic fuzz seeds cleanly without uncaught errors or invariant violations', () => {
    for (let seed = 101; seed <= 105; seed += 1) {
      const res = runSeededSimulation({
        mode: '2p',
        seed,
        bot: 'fuzz',
        maxTurns: 10,
      });
      expect(res.passed, `fuzz seed ${seed} failed: ${JSON.stringify(res.violations)}`).toBe(true);
      expect(res.violations).toEqual([]);
    }
  });

  it('writes a valid JSON failure dump to seed-<N>.json when an invariant fails', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cts-sim-fail-'));
    try {
      const res = runSeededSimulation({
        mode: '2p',
        seed: 777,
        bot: 'heuristic',
        maxTurns: 5,
        failureOutputDir: tmpDir,
        extraInvariantCheck: (_state, idx) =>
          idx === 2
            ? [
                {
                  code: 'ZONE_UNIQUENESS',
                  message: 'Synthetic test failure',
                  details: { injected: true },
                },
              ]
            : [],
      });

      expect(res.passed).toBe(false);
      expect(res.failureFilePath).toBe(path.join(tmpDir, 'seed-777.json'));
      expect(fs.existsSync(res.failureFilePath!)).toBe(true);

      const dump = JSON.parse(fs.readFileSync(res.failureFilePath!, 'utf8')) as SimFailureDump;
      expect(dump.seed).toBe(777);
      expect(dump.violations).toHaveLength(1);
      expect(dump.violations[0]?.code).toBe('ZONE_UNIQUENESS');
      expect(dump.actionTrace.length).toBeGreaterThan(0);
      expect(dump.finalState.turnNumber).toBeGreaterThanOrEqual(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parses CLI range and flag arguments accurately', () => {
    const parsed = parseRunnerCliArgs([
      '--mode=2p',
      '--seeds=10..13',
      '--bot=mixed',
      '--max-turns=25',
    ]);
    expect(parsed.mode).toBe('2p');
    expect(parsed.seeds).toEqual([10, 11, 12, 13]);
    expect(parsed.bot).toBe('mixed');
    expect(parsed.maxTurns).toBe(25);
  });
});
