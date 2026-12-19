/**
 * Commander Tabletop Simulator — Rules Auditor Report & Failure Dump Writer
 *
 * Groups violations by unique signature (`checkName :: cardName/rule :: summary`),
 * renders a concise phone-readable stdout report, and writes structured JSON
 * dumps to `tests/sim/failures/audit-<seed>.json`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Action, GameState, TurnStep } from '../../../src/engine/types';
import type { AuditCheckName, AuditCheckSelection, AuditFormatMode, AuditViolation } from './checks';
import { canonicalizeViolationSignature } from './bugHistory';
import type { SerializableLedgerEntry, StepProvenance } from './ledger';

export interface GroupedAuditViolation {
  readonly signature: string;
  readonly checkName: AuditCheckName;
  readonly cardNameOrRule: string;
  readonly summary: string;
  readonly count: number;
  readonly sampleSeed: number;
  readonly sampleSeq: number;
  readonly sampleTurn: number;
  readonly sampleStep: TurnStep;
  readonly expected: unknown;
  readonly actual: unknown;
}

export interface SemanticFailureFinding {
  readonly seed: number;
  readonly seq: number;
  readonly turn: number;
  readonly step: TurnStep;
  readonly cardNameOrRule: string;
  readonly status: string;
  readonly missingEffect: string;
  readonly confidence?: number;
  readonly oracleText: string;
  readonly diff?: unknown;
  readonly provenance?: StepProvenance;
}

export interface AuditFailureDump {
  readonly seed: number;
  readonly format: AuditFormatMode;
  readonly check: AuditCheckSelection;
  readonly turnsPlayed: number;
  readonly actionsExecuted: number;
  readonly violationCount: number;
  readonly semanticFindings?: readonly SemanticFailureFinding[];
  readonly groupedViolations: readonly GroupedAuditViolation[];
  readonly violations: readonly AuditViolation[];
  readonly ledgerTail: readonly SerializableLedgerEntry[];
  readonly actionTraceTail: readonly Action[];
  readonly finalStateSummary: {
    readonly turnNumber: number;
    readonly step: TurnStep;
    readonly gameOver: boolean;
    readonly winnerId: string | null;
    readonly battlefieldCount: number;
    readonly continuousEffectsCount: number;
    readonly lives: Readonly<Record<string, number>>;
  };
}

export interface DeckCoverageEntry {
  readonly deckName: string;
  readonly gamesPlayed: number;
  readonly violationsFound: number;
}

export interface CardCoverageSummary {
  readonly totalUniqueCards: number;
  readonly exercisedCards: number;
  readonly unexercisedCards: readonly string[];
  readonly unhandledClauses?: readonly string[];
}

export interface AuditBatchSummary {
  readonly format: AuditFormatMode;
  readonly check: AuditCheckSelection;
  readonly gamesRun: number;
  readonly cleanGames: number;
  readonly gamesWithViolations: number;
  readonly totalViolations: number;
  readonly grouped: readonly GroupedAuditViolation[];
  readonly dumpPaths: readonly string[];
  readonly deckCoverage?: readonly DeckCoverageEntry[];
  readonly cardCoverage?: CardCoverageSummary;
  readonly coverageWarning?: string;
}

export function violationSignature(v: AuditViolation): string {
  return canonicalizeViolationSignature(v);
}

export function groupViolations(
  violations: readonly AuditViolation[],
): readonly GroupedAuditViolation[] {
  const map = new Map<string, GroupedAuditViolation>();

  for (const v of violations) {
    const sig = violationSignature(v);
    const existing = map.get(sig);
    if (!existing) {
      map.set(sig, {
        signature: sig,
        checkName: v.checkName,
        cardNameOrRule: v.cardNameOrRule,
        summary: v.summary,
        count: 1,
        sampleSeed: v.seed,
        sampleSeq: v.seq,
        sampleTurn: v.turn,
        sampleStep: v.step,
        expected: v.expected,
        actual: v.actual,
      });
    } else {
      map.set(sig, { ...existing, count: existing.count + 1 });
    }
  }

  return [...map.values()].sort((a, b) => b.count - a.count || a.signature.localeCompare(b.signature));
}

function compactValue(val: unknown): string {
  if (typeof val === 'string') return val.slice(0, 48);
  try {
    const s = JSON.stringify(val);
    return s.length > 56 ? `${s.slice(0, 53)}...` : s;
  } catch {
    return String(val);
  }
}

export function formatPhoneReadableReport(summary: AuditBatchSummary): string {
  const lines: string[] = [];
  lines.push(
    `=== RULES AUDITOR REPORT (${summary.format} | check=${Array.isArray(summary.check) ? summary.check.join(',') : summary.check}) ===`,
  );
  lines.push(
    `Games: ${summary.gamesRun} | Clean: ${summary.cleanGames} | Flagged: ${summary.gamesWithViolations} | Unique Bugs: ${summary.grouped.length} (${summary.totalViolations} total)`,
  );

  if (summary.grouped.length === 0) {
    lines.push('Status: ALL CHECKS PASSED (0 violations)');
    return lines.join('\n');
  }

  lines.push('------------------------------------------------------------');
  lines.push('Cnt | Seed | Seq  | Turn/Step           | Signature');
  lines.push('------------------------------------------------------------');

  for (const g of summary.grouped.slice(0, 20)) {
    const cnt = String(g.count).padStart(3);
    const seed = String(g.sampleSeed).padStart(4);
    const seq = String(g.sampleSeq).padStart(4);
    const loc = `T${g.sampleTurn}/${g.sampleStep}`.padEnd(19).slice(0, 19);
    lines.push(`${cnt} | ${seed} | ${seq} | ${loc} | ${g.signature}`);
    lines.push(`    diff: exp=${compactValue(g.expected)} | act=${compactValue(g.actual)}`);
  }

  if (summary.dumpPaths.length > 0) {
    lines.push('------------------------------------------------------------');
    lines.push(`Dumps saved: ${summary.dumpPaths.join(', ')}`);
  }

  return lines.join('\n');
}

export function saveAuditFailureDump(
  outputDir: string,
  params: {
    readonly seed: number;
    readonly format: AuditFormatMode;
    readonly check: AuditCheckSelection;
    readonly turnsPlayed: number;
    readonly actionsExecuted: number;
    readonly violations: readonly AuditViolation[];
    readonly ledgerTail: readonly SerializableLedgerEntry[];
    readonly actionTraceTail: readonly Action[];
    readonly finalState: GameState;
  },
): string {
  fs.mkdirSync(outputDir, { recursive: true });
  const filePath = path.join(outputDir, `audit-${params.seed}.json`);

  const lives: Record<string, number> = {};
  for (const [pid, p] of Object.entries(params.finalState.players)) {
    lives[pid] = p.life;
  }

  const semanticFindings: SemanticFailureFinding[] = params.violations
    .filter((v) => typeof v.details?.oracleText === 'string')
    .map((v) => ({
      seed: v.seed,
      seq: v.seq,
      turn: v.turn,
      step: v.step,
      cardNameOrRule: v.cardNameOrRule,
      status: String(v.details?.status ?? 'NOOP'),
      missingEffect: String(v.details?.missingEffect ?? v.summary),
      ...(typeof v.details?.confidence === 'number' ? { confidence: v.details.confidence } : {}),
      oracleText: String(v.details?.oracleText ?? ''),
      ...(v.details?.stateDiff !== undefined ? { diff: v.details.stateDiff } : {}),
      ...(v.details?.provenance !== undefined
        ? { provenance: v.details.provenance as StepProvenance }
        : {}),
    }));

  const dump: AuditFailureDump = {
    seed: params.seed,
    format: params.format,
    check: params.check,
    turnsPlayed: params.turnsPlayed,
    actionsExecuted: params.actionsExecuted,
    violationCount: params.violations.length,
    ...(semanticFindings.length > 0 ? { semanticFindings } : {}),
    groupedViolations: groupViolations(params.violations),
    violations: params.violations,
    ledgerTail: params.ledgerTail,
    actionTraceTail: params.actionTraceTail,
    finalStateSummary: {
      turnNumber: params.finalState.turnNumber,
      step: params.finalState.step,
      gameOver: params.finalState.gameOver,
      winnerId: params.finalState.winnerId,
      battlefieldCount: params.finalState.battlefield.length,
      continuousEffectsCount: params.finalState.continuousEffects.length,
      lives,
    },
  };

  fs.writeFileSync(filePath, `${JSON.stringify(dump, null, 2)}\n`, 'utf8');
  return filePath;
}
