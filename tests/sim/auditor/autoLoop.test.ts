import { describe, expect, it } from 'vitest';
import { TurnStep } from '../../../src/engine/types';
import type { EscalationEntry } from '../autofix';
import {
  canonicalizeViolationSignature,
  createEmptyBugHistory,
  type BugHistoryFile,
} from './bugHistory';
import {
  buildAgyArgs,
  DEFAULT_AGY_COMPLEX_MODEL,
  DEFAULT_AGY_SIMPLE_MODEL,
  DEFAULT_GENERATE_OLLAMA_URL,
  formatAutoLoopSummaryTable,
  formatTailLines,
  loadDecksFromFile,
  parseAutoLoopCliArgs,
  resolveAgyBinary,
  runAuditAutoLoop,
  sanitizeSingleLinePrompt,
  selectAgyModelTier,
  slugifyAuditSignature,
  sortEscalationBugs,
  type AutoLoopDeps,
} from './autoLoop';
import { buildAuditorDecks, buildRoundRobinMatchupSchedule, normalizeAuditFormat } from './cli';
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
      loadHistory: () => createEmptyBugHistory(),
      saveHistory: () => {},
      callAgy: () => ({ ok: false, stdout: '', stderr: 'not used' }),
      log: (line) => {
        logs.push(line);
      },
    };

    const args = parseAutoLoopCliArgs([
      '--format=commander',
      '--games=5',
      '--check=all',
      '--no-skip-local-complex',
      '--push',
    ]);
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
    expect(gitCalls.some((c) => c[0] === 'merge' && c[1] === '--no-ff')).toBe(true);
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
      loadHistory: () => createEmptyBugHistory(),
      saveHistory: () => {},
      callAgy: () => ({ ok: false, stdout: '', stderr: 'not used' }),
      log: (l) => {
        logs.push(l);
      },
    };

    const res = await runAuditAutoLoop(
      parseAutoLoopCliArgs([
        '--format=commander',
        '--games=1',
        '--check=layers',
        '--no-skip-local-complex',
      ]),
      {},
      deps,
    );
    expect(calls).toBe(3);
    expect(res.escalated).toBe(1);
    expect(escalations[0]?.summary).toContain('timed out after 90000ms');
    expect(logs.some((l) => l.includes('timed out after 90000ms'))).toBe(true);
  });

  it('batches, sorts, and model-tiers a single agy call at the end of the loop', async () => {
    const parsed = parseAutoLoopCliArgs([
      '--format=commander',
      '--games=3',
      '--escalate-to-agy',
      '--max-escalations=2',
      '--push',
    ]);
    expect(parsed.escalateToAgy).toBe(true);
    expect(parsed.maxEscalations).toBe(2);
    expect(parsed.skipLocalComplex).toBe(true);
    expect(parsed.agyComplexModel).toBe(DEFAULT_AGY_COMPLEX_MODEL);
    expect(parsed.agySimpleModel).toBe(DEFAULT_AGY_SIMPLE_MODEL);

    // 1x triggers, 2x layers, 1x apnap -> sorted order: layers (2x), apnap (1x), triggers (1x)
    const bugTrig = makeViolation(10, 'triggers', 'Guide of Souls', 'Trigger bug', 5);
    const bugLayer1 = makeViolation(11, 'layers', 'Rule 613 Layers', 'Layer bug', 10);
    const bugLayer2 = makeViolation(12, 'layers', 'Rule 613 Layers', 'Layer bug', 15);
    const bugApnap = makeViolation(13, 'apnap', 'Rule 101.4 APNAP', 'APNAP bug', 20);
    const grouped = groupViolations([bugTrig, bugLayer1, bugLayer2, bugApnap]);

    const sorted = sortEscalationBugs(grouped);
    expect(sorted.map((b) => b.checkName)).toEqual(['layers', 'apnap', 'triggers']);

    // Model tier selection check: simple-only vs complex
    expect(selectAgyModelTier([sorted[2]!], 'neon', 'hydrogen').model).toBe('hydrogen');
    expect(selectAgyModelTier([sorted[0]!], 'neon', 'hydrogen').model).toBe('neon');

    const removedEscalations: string[] = [];
    const movedFiles: Array<[string, string]> = [];
    const logs: string[] = [];
    let agyCallCount = 0;
    let ollamaCallCount = 0;

    const deps: AutoLoopDeps = {
      execGit: (args) =>
        args[0] === 'rev-parse'
          ? { ok: true, stdout: 'main', stderr: '' }
          : { ok: true, stdout: '', stderr: '' },
      callOllamaGenerate: async () => {
        ollamaCallCount += 1;
        return JSON.stringify({ patches: [] });
      },
      runBatch: () => ({
        format: 'commander',
        check: 'all',
        gamesRun: 3,
        cleanGames: 0,
        gamesWithViolations: 3,
        totalViolations: 4,
        grouped,
        dumpPaths: ['tests/sim/failures/audit-11.json'],
      }),
      runSingleAudit: ({ seed }) => ({
        seed,
        turnsPlayed: 5,
        actionsExecuted: 10,
        winnerId: null,
        // seed 11 fixed by agy; seed 13 still fails
        violations: seed === 11 ? [] : [bugApnap],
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
      loadHistory: () => createEmptyBugHistory(),
      saveHistory: () => {},
      callAgy: (prompt, model) => {
        agyCallCount += 1;
        expect(model).toBe(DEFAULT_AGY_COMPLEX_MODEL);
        // Batched prompt includes top 2 (layers + apnap) and excludes 3rd (triggers)
        expect(prompt).toContain('audit-seed-11');
        expect(prompt).toContain('audit-seed-13');
        expect(prompt).not.toContain('audit-seed-10');
        return { ok: true, stdout: '{"status":"partial"}', stderr: '' };
      },
      log: (l) => {
        logs.push(l);
      },
    };

    const res = await runAuditAutoLoop(parsed, {}, deps);
    // Only 1 batched agy call at the end; layers & apnap skipped local Ollama (only triggers ran 3 Ollama retries)
    expect(agyCallCount).toBe(1);
    expect(ollamaCallCount).toBe(3);
    expect(res.autoFixed).toBe(1);
    expect(res.escalated).toBe(2);
    expect(removedEscalations).toEqual(['audit-seed-11']);
    expect(movedFiles).toHaveLength(1);
    expect(logs.some((l) => l.includes(`Escalating 2 bug(s) via ${DEFAULT_AGY_COMPLEX_MODEL}`))).toBe(true);
    expect(logs.some((l) => l.includes('agy resolved audit-seed-11'))).toBe(true);
  });

  it('canonicalizes signatures across seeds/obj/seq/turn, skips already-escalated at same HEAD, and flags REGRESSION for fixed bugs', async () => {
    const vA = makeViolation(3, 'targets', 'Phelia (obj_12)', 'Target obj_12 at seed-3 seq=44 T12/MAIN_1', 44);
    const vB = makeViolation(19, 'targets', 'Phelia (obj_99)', 'Target obj_99 at seed-19 seq=102 T27/MAIN_1', 102);
    expect(canonicalizeViolationSignature(vA)).toBe(canonicalizeViolationSignature(vB));

    const fixedBug = makeViolation(5, 'triggers', 'Guide of Souls', 'Double trigger', 10);
    const escalatedBug = makeViolation(6, 'layers', 'Rule 613', 'P/T drift', 20);
    const fixedSig = canonicalizeViolationSignature(fixedBug);
    const escSig = canonicalizeViolationSignature(escalatedBug);

    let savedHistory: BugHistoryFile = createEmptyBugHistory();
    const initialHistory: BugHistoryFile = {
      schemaVersion: 1,
      entries: {
        [fixedSig]: {
          signature: fixedSig,
          status: 'fixed',
          count: 1,
          firstSeen: '2026-12-18T00:00:00Z',
          lastSeen: '2026-12-18T00:00:00Z',
          commitSha: 'old111',
          sampleSeed: 5,
        },
        [escSig]: {
          signature: escSig,
          status: 'escalated',
          count: 2,
          firstSeen: '2026-12-18T00:00:00Z',
          lastSeen: '2026-12-18T00:00:00Z',
          commitSha: 'head999',
          sampleSeed: 6,
        },
      },
    };

    const escalations: EscalationEntry[] = [];
    const logs: string[] = [];
    let agyCalls = 0;

    const deps: AutoLoopDeps = {
      execGit: (args) => {
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
          return { ok: true, stdout: 'main', stderr: '' };
        }
        if (args[0] === 'rev-parse' && args[1] === '--short') {
          return { ok: true, stdout: 'head999', stderr: '' };
        }
        return { ok: true, stdout: '', stderr: '' };
      },
      callOllamaGenerate: async () => JSON.stringify({ patches: [] }),
      runBatch: () => ({
        format: 'commander',
        check: 'all',
        gamesRun: 2,
        cleanGames: 0,
        gamesWithViolations: 2,
        totalViolations: 2,
        grouped: groupViolations([fixedBug, escalatedBug]),
        dumpPaths: [],
      }),
      runSingleAudit: () => ({
        seed: 5,
        turnsPlayed: 5,
        actionsExecuted: 10,
        winnerId: null,
        violations: [fixedBug],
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
      loadHistory: () => initialHistory,
      saveHistory: (h) => {
        savedHistory = h;
      },
      callAgy: () => {
        agyCalls += 1;
        return { ok: false, stdout: '', stderr: 'not fixed' };
      },
      log: (l) => {
        logs.push(l);
      },
    };

    const summary = await runAuditAutoLoop(
      parseAutoLoopCliArgs(['--format=commander', '--games=2', '--escalate-to-agy']),
      {},
      deps,
    );

    // escalatedBug at HEAD head999 is skipped; fixedBug is flagged as REGRESSION and escalated once
    expect(summary.skippedAlreadyEscalated).toBe(1);
    expect(summary.regressionsDetected).toBe(1);
    expect(agyCalls).toBe(1);
    expect(escalations).toHaveLength(1);
    expect(escalations[0]?.category).toBe('REGRESSION:TRIGGERS');
    expect(savedHistory.entries[fixedSig]?.regression).toBe(true);
    expect(logs.some((l) => l.includes('Skipping already-escalated bug at HEAD (head999)'))).toBe(true);
    expect(logs.some((l) => l.includes('REGRESSION detected'))).toBe(true);
  });

  it('resolves agy.exe cleanly on Windows, builds plain-text single-line args, and logs full diagnostics on non-zero exit', async () => {
    // 1. Windows binary resolution prefers %LOCALAPPDATA%\agy\bin\agy.exe, else agy.exe (never agy.cmd)
    expect(
      resolveAgyBinary('win32', { LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' }, () => true),
    ).toContain('agy.exe');
    expect(
      resolveAgyBinary('win32', { LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' }, () => false),
    ).toBe('agy.exe');
    expect(resolveAgyBinary('linux', {}, () => false)).toBe('agy');
    expect(resolveAgyBinary('win32', { AGY_BIN: 'D:\\custom\\agy.exe' }, () => false)).toBe(
      'D:\\custom\\agy.exe',
    );

    // 2. Args omit --output-format json and collapse multiline prompts to a single line
    const agyArgs = buildAgyArgs('Line 1\nLine 2\r\n  Line 3', 'gemini-4-neon-high');
    expect(agyArgs).not.toContain('--output-format');
    expect(agyArgs).not.toContain('json');
    expect(agyArgs[0]).toBe('-p');
    expect(agyArgs[1]).not.toMatch(/[\r\n]/);
    expect(sanitizeSingleLinePrompt('A\n\nB')).toBe('A | B');

    // 3. formatTailLines keeps only the last 15 lines
    const twentyLines = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`).join('\n');
    const tail15 = formatTailLines(twentyLines, 15).split('\n');
    expect(tail15).toHaveLength(15);
    expect(tail15[0]).toBe('line-6');
    expect(tail15[14]).toBe('line-20');

    // 4. Non-zero agy exit logs status, signal, error, and last 15 lines of stderr & stdout
    const bug = makeViolation(3, 'layers', 'Rule 613 Layers', 'Layer drift', 11);
    const logs: string[] = [];
    let capturedPrompt = '';

    const deps: AutoLoopDeps = {
      execGit: (args) =>
        args[0] === 'rev-parse'
          ? { ok: true, stdout: 'main', stderr: '' }
          : { ok: true, stdout: '', stderr: '' },
      callOllamaGenerate: async () => JSON.stringify({ patches: [] }),
      runBatch: () => ({
        format: 'commander',
        check: 'layers',
        gamesRun: 1,
        cleanGames: 0,
        gamesWithViolations: 1,
        totalViolations: 1,
        grouped: groupViolations([bug]),
        dumpPaths: ['tests/sim/failures/audit-3.json'],
      }),
      runSingleAudit: () => ({
        seed: 3,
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
      appendEscalation: () => {},
      removeEscalation: () => {},
      loadHistory: () => createEmptyBugHistory(),
      saveHistory: () => {},
      callAgy: (prompt) => {
        capturedPrompt = prompt;
        return {
          ok: false,
          status: 1,
          signal: null,
          error: 'Error: spawnSync agy.exe EACCES',
          stderr: Array.from({ length: 18 }, (_, i) => `err-line-${i + 1}`).join('\n'),
          stdout: Array.from({ length: 18 }, (_, i) => `out-line-${i + 1}`).join('\n'),
        };
      },
      log: (l) => {
        logs.push(l);
      },
    };

    await runAuditAutoLoop(
      parseAutoLoopCliArgs(['--format=commander', '--games=1', '--check=layers', '--escalate-to-agy']),
      {},
      deps,
    );

    expect(capturedPrompt).not.toMatch(/[\r\n]/);
    expect(
      logs.some((l) =>
        l.includes('status=1, signal=null, error=Error: spawnSync agy.exe EACCES'),
      ),
    ).toBe(true);
    const stderrLog = logs.find((l) => l.includes('agy stderr (last 15 lines):'));
    expect(stderrLog).toBeDefined();
    expect(stderrLog).not.toContain('err-line-3\n');
    expect(stderrLog).toContain('err-line-4');
    expect(stderrLog).toContain('err-line-18');

    const stdoutLog = logs.find((l) => l.includes('agy stdout (last 15 lines):'));
    expect(stdoutLog).toBeDefined();
    expect(stdoutLog).not.toContain('out-line-3\n');
    expect(stdoutLog).toContain('out-line-4');
    expect(stdoutLog).toContain('out-line-18');
  });

  it('supports format aliases like --format=modern, round-robin matchup scheduling, and Deck Coverage table', () => {
    expect(normalizeAuditFormat('modern')).toBe('modern');
    expect(normalizeAuditFormat('standard')).toBe('standard');
    expect(normalizeAuditFormat('edh4')).toBe('commander');
    expect(parseAutoLoopCliArgs(['--format=modern', '--games=20']).format).toBe('modern');

    const decks60 = buildAuditorDecks('60card');
    const schedule2p = buildRoundRobinMatchupSchedule(decks60, 2);
    expect(schedule2p).toHaveLength(2);
    expect(schedule2p[0]?.[0]?.name).not.toBe(schedule2p[0]?.[1]?.name);
    expect(schedule2p[1]?.[0]?.name).toBe(decks60[1]?.name);
    expect(schedule2p[1]?.[1]?.name).toBe(decks60[0]?.name);

    const table = formatAutoLoopSummaryTable({
      format: '60card',
      check: 'all',
      gamesRun: 20,
      cleanGames: 20,
      uniqueBugsFound: 0,
      totalViolations: 0,
      autoFixed: 0,
      escalated: 0,
      skippedAlreadyEscalated: 0,
      regressionsDetected: 0,
      outcomes: [],
      deckCoverage: [
        { deckName: 'Boros Energy P1', gamesPlayed: 20, violationsFound: 0 },
        { deckName: 'Boros Energy P2', gamesPlayed: 20, violationsFound: 0 },
      ],
    });
    expect(table).toContain('=== DECK COVERAGE ===');
    expect(table).toContain('Boros Energy P1 | 20    | 0');
    expect(table).toContain('Boros Energy P2 | 20    | 0');
  });

  it('parses --deck=<path> and loads .txt decklists matching the requested format', () => {
    const parsed = parseAutoLoopCliArgs(['--format=modern', '--deck=decks/boros.txt', '--games=5']);
    expect(parsed.deckFile).toBe('decks/boros.txt');

    const modernTxt = [
      '4 Guide of Souls',
      '4 Ocelot Pride',
      '20 Plains',
      '32 Swift Scout',
      '',
      'Sideboard',
      '2 Rest in Peace',
    ].join('\n');
    const modernDecks = loadDecksFromFile('decks/boros.txt', 'modern', () => modernTxt);
    expect(modernDecks).toHaveLength(2);
    expect(modernDecks[0]?.name).toBe('boros');
    expect(modernDecks[0]?.library).toHaveLength(60);
    expect(modernDecks[0]?.sideboard).toHaveLength(2);

    const commanderTxt = [
      'Commander',
      '1 Winota, Joiner of Forces',
      '',
      'Deck',
      '37 Plains',
      '62 Swift Scout',
    ].join('\n');
    const commanderDecks = loadDecksFromFile('decks/winota.txt', 'commander', () => commanderTxt);
    expect(commanderDecks).toHaveLength(4);
    expect(commanderDecks[0]?.name).toBe('winota');
    expect(commanderDecks[0]?.commanders).toHaveLength(1);
    expect(commanderDecks[0]?.library).toHaveLength(99);
  });
});
