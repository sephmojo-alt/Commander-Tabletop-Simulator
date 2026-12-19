/**
 * Commander Tabletop Simulator — Persistent Bug History & Canonical Signatures
 *
 * Prevents re-fixing or re-escalating the same bug across consecutive runs of
 * `autoLoop.ts` by stripping dynamic fields (seeds, seq, turns, object IDs,
 * line numbers) and persisting status in `tests/sim/auditor/bug-history.json`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuditViolation } from './checks';

export type BugHistoryStatus = 'fixed' | 'escalated' | 'open';

export interface BugHistoryEntry {
  readonly signature: string;
  readonly status: BugHistoryStatus;
  readonly count: number;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly commitSha: string;
  readonly sampleSeed: number;
  readonly regression?: boolean;
}

export interface BugHistoryFile {
  readonly schemaVersion: 1;
  readonly entries: Readonly<Record<string, BugHistoryEntry>>;
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_BUG_HISTORY_PATH = path.join(THIS_DIR, 'bug-history.json');

/**
 * Strips dynamic per-run identifiers (seed, seq, turn, obj_N, stk_N, eff_N,
 * evt_N, trg_N, line numbers) so identical bugs hash identically across seeds.
 */
export function normalizeAuditText(raw: string): string {
  return raw
    .replace(/\b(?:audit-)?seed-\d+\b/gi, 'seed-N')
    .replace(/\bseed=\d+\b/gi, 'seed=N')
    .replace(/\bseq=\d+\b/gi, 'seq=N')
    .replace(/\bturn=\d+\b/gi, 'turn=N')
    .replace(/\bT\d+(?=\/|[,\s]|$)/g, 'TN')
    .replace(/\bobj_\d+\b/g, 'obj_N')
    .replace(/\bstk_\d+\b/g, 'stk_N')
    .replace(/\beff_\d+\b/g, 'eff_N')
    .replace(/\btrg_\d+\b/g, 'trg_N')
    .replace(/\bevt_\d+\b/g, 'evt_N')
    .replace(/\bchc_\d+\b/g, 'chc_N')
    .replace(/:\d+(?::\d+)?\b/g, ':L')
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonicalizeViolationSignature(v: AuditViolation): string {
  const normRule = normalizeAuditText(v.cardNameOrRule);
  // Semantic judge findings include free-text LLM `missingEffect` in `summary`, which would
  // fragment a single bug into many signatures. Canonicalize by (checkName, cardNameOrRule, abilityKey).
  if (normRule.includes('(semantic-judge ::')) {
    const rawAbilityKey =
      typeof v.details?.abilityKey === 'string' && v.details.abilityKey.trim().length > 0
        ? v.details.abilityKey.trim()
        : typeof v.details?.eventType === 'string'
          ? v.details.eventType
          : 'semantic';
    const normAbilityKey = rawAbilityKey
      .replace(/delayed_trg_\d+/g, 'delayed_trigger')
      .replace(/reflexive_trg_\d+/g, 'reflexive_trigger');
    return `${v.checkName} :: ${normRule} :: ${normAbilityKey}`;
  }
  const normSummary = normalizeAuditText(v.summary);
  return `${v.checkName} :: ${normRule} :: ${normSummary}`;
}

export function createEmptyBugHistory(): BugHistoryFile {
  return { schemaVersion: 1, entries: {} };
}

export function loadBugHistory(filePath: string = DEFAULT_BUG_HISTORY_PATH): BugHistoryFile {
  if (!fs.existsSync(filePath)) {
    return createEmptyBugHistory();
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as BugHistoryFile;
    if (!parsed || typeof parsed !== 'object' || !parsed.entries) {
      return createEmptyBugHistory();
    }
    return parsed;
  } catch {
    return createEmptyBugHistory();
  }
}

export function saveBugHistory(
  history: BugHistoryFile,
  filePath: string = DEFAULT_BUG_HISTORY_PATH,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(history, null, 2)}\n`, 'utf8');
}

export function shouldSkipEscalatedBug(
  entry: BugHistoryEntry | undefined,
  currentHeadSha: string,
): boolean {
  if (!entry) return false;
  return entry.status === 'escalated' && entry.commitSha === currentHeadSha;
}

export function isFixedBugRegressed(entry: BugHistoryEntry | undefined): boolean {
  return entry?.status === 'fixed';
}

export function upsertBugHistoryEntry(
  history: BugHistoryFile,
  update: {
    readonly signature: string;
    readonly status: BugHistoryStatus;
    readonly occurrences: number;
    readonly commitSha: string;
    readonly sampleSeed: number;
    readonly nowIso?: string;
    readonly regression?: boolean;
  },
): BugHistoryFile {
  const now = update.nowIso ?? new Date().toISOString();
  const prev = history.entries[update.signature];
  const nextEntry: BugHistoryEntry = {
    signature: update.signature,
    status: update.status,
    count: (prev?.count ?? 0) + update.occurrences,
    firstSeen: prev?.firstSeen ?? now,
    lastSeen: now,
    commitSha: update.commitSha,
    sampleSeed: update.sampleSeed,
    ...(update.regression !== undefined
      ? { regression: update.regression }
      : prev?.regression !== undefined
        ? { regression: prev.regression }
        : {}),
  };

  return {
    schemaVersion: 1,
    entries: {
      ...history.entries,
      [update.signature]: nextEntry,
    },
  };
}
