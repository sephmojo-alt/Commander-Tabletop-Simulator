import { describe, expect, it } from 'vitest';
import { TurnStep } from '../../../src/engine/types';
import type { EscalationEntry } from '../autofix';
import {
  DEFAULT_GENERATE_OLLAMA_URL,
  parseAutoLoopCliArgs,
  runAuditAutoLoop,
  slugifyAuditSignature,
  type AutoLoopDeps,
} from './autoLoop';
import type { AuditViolation } from './checks';
import { groupViolations } from './report';

function makeViolation(
  seed: number,
  checkName: AuditViolation['checkName'],
  cardNameOrRule: string,
  summary: string,
  seq: number,
): AuditViolation {
  return {
    checkName,
    cardNameOrRule,
    summary,
    seed,
    seq,
    turn: 5,
    step: TurnStep.DeclareAttackers,
    expected: 1,
    actual: 2,
  };
}

describe('Event-Sourced Audit Auto-Loop (autoLoop.ts)', () => {
  it('parses defaults and comma-separated --check=triggers,targets flags', () => {
    const defaults = parseAutoLoopCliArgs([]);
    expect(defaults).toMatchObject({
      format: 'commander',
      games: 25,
      maxTurns: 120,
      check: 'all',
      push: false,
    });

    const custom = parseAutoLoopCliArgs([
      '--format=60card',
      '--games=5',
      '--max-turns=60',
      '--check=triggers,targets',
      '--push',
    ]);
    expect(custom).toMatchObject({
      format: '60card',
      games: 5,
      maxTurns: 60,
      check: ['triggers', 'targets'],
      push: true,
    });

    const slug = slugifyAuditSignature('triggers :: Guide of Souls :: Double trigger');
    expect(slug).toMatch(/^[a-z0-9-]+-[a-f0-9]{6}$/);
  });

  it('deduplicates failures by unique signature, auto-fixes one bug, escalates another after 3 tries, and pushes cleanly', async () => {
    const bug1Dupes = [
      makeViolation(1, 'triggers', 'Guide of Souls', 'Double attack trigger', 42),
      makeViolation(2, 'triggers', 'Guide of Souls', 'Double attack trigger', 55),
      makeViolation(3, 'triggers', 'Guide of Souls', 'Double attack trigger', 61),
    ];
    const bug2 = makeViolation(4, 'layers', 'Rule 613 Layers', 'P/T mismatch', 99);
    const allViolations = [...bug1Dupes, bug2];
    const grouped = groupViolations(allViolations);

    const gitCalls: string[][] = [];
    const movedFiles: Array<[string, string]> = [];
    const escalations: EscalationEntry[] = [];
    const logs: string[] = [];
    const ollamaUrlsSeen: string[] = [];
    let bug1Calls = 0;
    let bug2Calls = 0;

    const deps: AutoLoopDeps = {
      execGit: (args) => {
        gitCalls.push([...args]);
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
          return { ok: true, stdout: 'main', stderr: '' };
        }
        if (args[0] === 'rev-parse' && args[1] === '--short') {
          return { ok: true, stdout: 'feed123', stderr: '' };
        }
        return { ok: true, stdout: '', stderr: '' };
      },
      callOllamaGenerate: async (prompt, model, url) => {
        expect(model).toBe('qwen2.5-coder:7b');
        ollamaUrlsSeen.push(url);
        if (prompt.includes('Guide of Souls')) {
          bug1Calls += 1;
          return JSON.stringify({
            patches: [{ filePath: 'src/engine/triggers.ts', content: `// fix ${bug1Calls}\n` }],
          });
        }
        bug2Calls += 1;
        return JSON.stringify({
          patches: [{ filePath: 'src/engine/priority.ts', content: `// bad ${bug2Calls}\n` }],
        });
      },
      runBatch: () => ({
        format: 'commander',
        check: 'all',
        gamesRun: 5,
        cleanGames: 1,
        gamesWithViolations: 4,
        totalViolations: allViolations.length,
        grouped,
        dumpPaths: ['tests/sim/failures/audit-1.json', 'tests/sim/failures/audit-4.json'],
      }),
      runSingleAudit: ({ seed }) => ({
        seed,
        turnsPlayed: 10,
        actionsExecuted: 50,
        winnerId: null,
        // Bug 1 (seed 1) passes on attempt 2; Bug 2 (seed 4) always fails
        violations: seed === 1 && bug1Calls >= 2 ? [] : [bug2],
      }),
      runVitest: () => ({ ok: true, output: 'PASS' }),
      readFile: () => '// engine source',
      writeFile: () => {},
      fileExists: () => true,
      moveFile: (from, to) => {
        movedFiles.push([from, to]);
      },
      appendEscalation: (entry) => {
        escalations.push(entry);
      },
      removeEscalation: () => {},
      callAgy: () => ({ ok: false, stdout: '', stderr: 'not used' }),
      log: (line) => {
        logs.push(line);
      },
    };

    const args = parseAutoLoopCliArgs(['--format=commander', '--games=5', '--check=all', '--push']);
    const summary = await runAuditAutoLoop(args, {}, deps);

    expect(summary.gamesRun).toBe(5);
    expect(summary.uniqueBugsFound).toBe(2);
    expect(summary.totalViolations).toBe(4);
    expect(summary.autoFixed).toBe(1);
    expect(summary.escalated).toBe(1);

    // Deduplication: 3 duplicate seeds of bug 1 only triggered ONE fix loop (2 retries), NOT 3 separate loops
    expect(bug1Calls).toBe(2);
    // Bug 2 capped strictly at 3 retries
    expect(bug2Calls).toBe(3);
    expect(ollamaUrlsSeen.every((u) => u === DEFAULT_GENERATE_OLLAMA_URL)).toBe(true);

    // Bug 1 moved to regressions & pushed to autofix/audit-<slug>
    expect(movedFiles).toHaveLength(1);
    expect(movedFiles[0]?.[1]).toContain('regressions');
    expect(gitCalls.some((c) => c[0] === 'checkout' && c[2]?.startsWith('autofix/audit-'))).toBe(true);
    expect(gitCalls.some((c) => c[0] === 'push' && c[3]?.startsWith('autofix/audit-'))).toBe(true);

    // Bug 2 reverted, logged with seq/turn/step diff to ESCALATIONS.md, and pushed
    expect(escalations).toHaveLength(1);
    expect(escalations[0]?.summary).toContain('seq=99');
    expect(escalations[0]?.summary).toContain('T5/DECLARE_ATTACKERS');
    expect(gitCalls.some((c) => c[0] === 'add' && c[1] === 'ESCALATIONS.md')).toBe(true);
    expect(logs.some((l) => l.includes('calling ollama'))).toBe(true);
    expect(logs.some((l) => l.includes('ollama responded'))).toBe(true);
    expect(logs.some((l) => l.includes('running vitest'))).toBe(true);
    expect(logs.some((l) => l.includes('pushing branch'))).toBe(true);
    expect(logs.some((l) => l.includes('AUDIT AUTO-LOOP SUMMARY'))).toBe(true);
  });

  it('treats an Ollama timeout error as a failed attempt rather than hanging', async () => {
    const bug = makeViolation(9, 'layers', 'Rule 613 Layers', 'Timeout test', 12);
    const escalations: EscalationEntry[] = [];
    const logs: string[] = [];
    let calls = 0;

    const deps: AutoLoopDeps = {
      execGit: (args) =>
        args[0] === 'rev-parse'
          ? { ok: true, stdout: 'main', stderr: '' }
          : { ok: true, stdout: '', stderr: '' },
      callOllamaGenerate: async () => {
        calls += 1;
        throw new Error('Ollama generate timed out after 90000ms');
      },
      runBatch: () => ({
        format: 'commander',
        check: 'layers',
        gamesRun: 1,
        cleanGames: 0,
        gamesWithViolations: 1,
        totalViolations: 1,
        grouped: groupViolations([bug]),
        dumpPaths: ['tests/sim/failures/audit-9.json'],
      }),
      runSingleAudit: () => ({
        seed: 9,
        turnsPlayed: 5,
        actionsExecuted: 10,
        winnerId: null,
        violations: [bug],
      }),
      runVitest: () => ({ ok: true, output: 'PASS' }),
      readFile: () => '// src',
      writeFile: () => {},
      fileExists: () => true,
      moveFile: () => {},
      appendEscalation: (e) => {
        escalations.push(e);
      },
      removeEscalation: () => {},
      callAgy: () => ({ ok: false, stdout: '', stderr: 'not used' }),
      log: (l) => {
        logs.push(l);
      },
    };

    const res = await runAuditAutoLoop(
      parseAutoLoopCliArgs(['--format=commander', '--games=1', '--check=layers']),
      {},
      deps,
    );
    expect(calls).toBe(3);
    expect(res.escalated).toBe(1);
    expect(escalations[0]?.summary).toContain('timed out after 90000ms');
    expect(logs.some((l) => l.includes('timed out after 90000ms'))).toBe(true);
  });

  it('escalates to agy when --escalate-to-agy is set, resolving on pass or leaving open on failure', async () => {
    const parsed = parseAutoLoopCliArgs([
      '--format=commander',
      '--games=2',
      '--escalate-to-agy',
      '--agy-model=gemini-4-neon-high',
      '--push',
    ]);
    expect(parsed.escalateToAgy).toBe(true);
    expect(parsed.agyModel).toBe('gemini-4-neon-high');

    const bug1 = makeViolation(11, 'layers', 'Rule 613 Layers', 'Bug A', 10);
    const bug2 = makeViolation(12, 'layers', 'Rule 613 Layers', 'Bug B', 20);
    const grouped = groupViolations([bug1, bug2]);

    const removedEscalations: string[] = [];
    const movedFiles: Array<[string, string]> = [];
    const logs: string[] = [];
    let agyCallCount = 0;

    const deps: AutoLoopDeps = {
      execGit: (args) =>
        args[0] === 'rev-parse'
          ? { ok: true, stdout: 'main', stderr: '' }
          : { ok: true, stdout: '', stderr: '' },
      callOllamaGenerate: async () => JSON.stringify({ patches: [] }),
      runBatch: () => ({
        format: 'commander',
        check: 'all',
        gamesRun: 2,
        cleanGames: 0,
        gamesWithViolations: 2,
        totalViolations: 2,
        grouped,
        dumpPaths: ['tests/sim/failures/audit-11.json', 'tests/sim/failures/audit-12.json'],
      }),
      runSingleAudit: ({ seed }) => ({
        seed,
        turnsPlayed: 5,
        actionsExecuted: 10,
        winnerId: null,
        // seed 11 fixed by agy; seed 12 still fails
        violations: seed === 11 ? [] : [bug2],
      }),
      runVitest: () => ({ ok: true, output: 'PASS' }),
      readFile: () => '// src',
      writeFile: () => {},
      fileExists: () => true,
      moveFile: (from, to) => {
        movedFiles.push([from, to]);
      },
      appendEscalation: () => {},
      removeEscalation: (id) => {
        removedEscalations.push(id);
      },
      callAgy: (_prompt, model) => {
        expect(model).toBe('gemini-4-neon-high');
        agyCallCount += 1;
        // First bug succeeds via agy; second bug simulates missing/failed agy
        return agyCallCount === 1
          ? { ok: true, stdout: '{"status":"fixed"}', stderr: '' }
          : { ok: false, stdout: '', stderr: 'agy CLI not found on PATH' };
      },
      log: (l) => {
        logs.push(l);
      },
    };

    const res = await runAuditAutoLoop(parsed, {}, deps);
    expect(agyCallCount).toBe(2);
    expect(res.autoFixed).toBe(1);
    expect(res.escalated).toBe(1);
    expect(removedEscalations).toEqual(['audit-seed-11']);
    expect(movedFiles).toHaveLength(1);
    expect(movedFiles[0]?.[1]).toContain('regressions');
    expect(logs.some((l) => l.includes('agy resolved audit-seed-11'))).toBe(true);
    expect(logs.some((l) => l.includes('agy left open (audit-seed-12'))).toBe(true);
  });
});
