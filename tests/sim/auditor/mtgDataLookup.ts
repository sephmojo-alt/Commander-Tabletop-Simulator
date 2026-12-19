/**
 * Fast Local Offline MTG Data Lookup (`tests/sim/.cache/`)
 *
 * Exposes `getOracleCard`, `getRulings`, `getTags`, and `getComprehensiveRule`
 * backed by the locally synced Scryfall bulk JSONL.gz and Comprehensive Rules.
 * Gracefully returns undefined/[] if cache has not been synced yet.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

const CACHE_DIR = path.join('tests', 'sim', '.cache');

export interface CachedOracleFace {
  readonly name?: string;
  readonly mana_cost?: string;
  readonly type_line?: string;
  readonly oracle_text?: string;
  readonly colors?: readonly string[];
  readonly power?: string;
  readonly toughness?: string;
  readonly loyalty?: string;
  readonly defense?: string;
}

export interface CachedOracleCard {
  readonly oracle_id: string;
  readonly name: string;
  readonly oracle_text?: string;
  readonly type_line?: string;
  readonly mana_cost?: string;
  readonly cmc?: number;
  readonly colors?: readonly string[];
  readonly color_identity?: readonly string[];
  readonly power?: string;
  readonly toughness?: string;
  readonly loyalty?: string;
  readonly defense?: string;
  readonly keywords?: readonly string[];
  readonly card_faces?: readonly CachedOracleFace[];
}

export interface CachedRuling {
  readonly oracle_id: string;
  readonly published_at: string;
  readonly comment: string;
}

let oracleByName: Map<string, CachedOracleCard> | null = null;
let oracleById: Map<string, CachedOracleCard> | null = null;
let rulingsById: Map<string, CachedRuling[]> | null = null;
let tagsById: Map<string, string[]> | null = null;
let crLines: string[] | null = null;

function readJsonlGz(filePath: string): string[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const gz = fs.readFileSync(filePath);
    const raw = zlib.gunzipSync(gz).toString('utf8');
    return raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  } catch {
    return [];
  }
}

function ensureOracleLoaded(): void {
  if (oracleByName !== null) return;
  oracleByName = new Map();
  oracleById = new Map();
  for (const line of readJsonlGz(path.join(CACHE_DIR, 'oracle-cards.jsonl.gz'))) {
    try {
      const card = JSON.parse(line) as CachedOracleCard;
      // Skip non-playable Scryfall art-series cards ("Card" / "Card // Card")
      if (card.type_line === 'Card' || card.type_line === 'Card // Card') continue;
      if (card.name) {
        const lowerName = card.name.toLowerCase();
        if (!oracleByName.has(lowerName)) {
          oracleByName.set(lowerName, card);
        }
      }
      if (Array.isArray(card.card_faces) && card.card_faces[0]?.name) {
        const frontKey = card.card_faces[0].name.toLowerCase();
        if (!oracleByName.has(frontKey)) {
          oracleByName.set(frontKey, card);
        }
      }
      if (card.oracle_id) oracleById.set(card.oracle_id, card);
    } catch {
      // skip malformed line
    }
  }
}

export function getOracleCard(nameOrOracleId: string): CachedOracleCard | undefined {
  ensureOracleLoaded();
  const key = nameOrOracleId.trim();
  return oracleById?.get(key) ?? oracleByName?.get(key.toLowerCase());
}

export function getRulings(oracleId: string): readonly CachedRuling[] {
  if (rulingsById === null) {
    rulingsById = new Map();
    for (const line of readJsonlGz(path.join(CACHE_DIR, 'rulings.jsonl.gz'))) {
      try {
        const r = JSON.parse(line) as CachedRuling;
        if (!r.oracle_id) continue;
        const list = rulingsById.get(r.oracle_id) ?? [];
        list.push(r);
        rulingsById.set(r.oracle_id, list);
      } catch {
        // skip
      }
    }
  }
  return rulingsById.get(oracleId) ?? [];
}

export function getTags(oracleId: string): readonly string[] {
  if (tagsById === null) {
    tagsById = new Map();
    for (const line of readJsonlGz(path.join(CACHE_DIR, 'oracle-tags.jsonl.gz'))) {
      try {
        const entry = JSON.parse(line) as { readonly oracle_id?: string; readonly tag?: string };
        if (!entry.oracle_id || !entry.tag) continue;
        const list = tagsById.get(entry.oracle_id) ?? [];
        list.push(entry.tag);
        tagsById.set(entry.oracle_id, list);
      } catch {
        // skip
      }
    }
  }
  return tagsById.get(oracleId) ?? [];
}

export function getComprehensiveRule(ruleNumber: string): string | undefined {
  if (crLines === null) {
    const crPath = path.join(CACHE_DIR, 'comprehensive-rules.txt');
    crLines = fs.existsSync(crPath) ? fs.readFileSync(crPath, 'utf8').split(/\r?\n/) : [];
  }
  const normalized = ruleNumber.replace(/^CR\s*/i, '').trim();
  if (!normalized) return undefined;
  return crLines.find((line) => line.startsWith(`${normalized} `) || line.startsWith(`${normalized}.`));
}
