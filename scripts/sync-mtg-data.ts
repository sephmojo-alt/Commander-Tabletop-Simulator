/**
 * Local Offline MTG Data Sync Script
 *
 * Downloads and caches authoritative Scryfall bulk data (oracle-cards, rulings,
 * oracle-tags) and Comprehensive Rules under `tests/sim/.cache/` (gitignored).
 *
 * Usage: npm run sync:mtg-data
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

const CACHE_DIR = path.join('tests', 'sim', '.cache');
const SCRYFALL_HEADERS = {
  'User-Agent': 'CommanderTabletopSimulator/1.0 (local-rules-auditor)',
  Accept: 'application/json',
};

interface ScryfallBulkMeta {
  readonly download_uri?: string;
  readonly jsonl_download_uri?: string;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: SCRYFALL_HEADERS, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return (await res.json()) as T;
}

async function downloadFile(url: string, destPath: string): Promise<number> {
  const res = await fetch(url, { headers: SCRYFALL_HEADERS, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
  return buf.byteLength;
}

async function syncBulkEndpoint(slug: string, outFileName: string): Promise<void> {
  const meta = await fetchJson<ScryfallBulkMeta>(`https://api.scryfall.com/bulk-data/${slug}`);
  const uri = meta.jsonl_download_uri ?? meta.download_uri;
  if (!uri) {
    throw new Error(`No download URI returned for Scryfall bulk-data/${slug}`);
  }
  const dest = path.join(CACHE_DIR, outFileName);
  const bytes = await downloadFile(uri, dest);
  console.log(`[sync:mtg-data] Cached ${slug} -> ${dest} (${(bytes / 1024 / 1024).toFixed(2)} MB)`);
}

async function syncComprehensiveRules(): Promise<void> {
  const urls = [
    'https://raw.githubusercontent.com/chaoticgoodcomputing/mtg-rules/main/cr.txt',
    'https://raw.githubusercontent.com/chaoticgoodcomputing/mtg-rules/main/MagicCompRules.txt',
  ];
  const dest = path.join(CACHE_DIR, 'comprehensive-rules.txt');
  for (const url of urls) {
    try {
      const bytes = await downloadFile(url, dest);
      console.log(`[sync:mtg-data] Cached Comprehensive Rules -> ${dest} (${(bytes / 1024).toFixed(1)} KB)`);
      return;
    } catch {
      // try next mirror
    }
  }
  console.warn('[sync:mtg-data] Warning: Could not download Comprehensive Rules; keeping existing cache if present.');
}

async function main(): Promise<void> {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  await syncBulkEndpoint('oracle-cards', 'oracle-cards.jsonl.gz');
  await syncBulkEndpoint('rulings', 'rulings.jsonl.gz');
  await syncBulkEndpoint('oracle-tags', 'oracle-tags.jsonl.gz');
  await syncComprehensiveRules();
  console.log('[sync:mtg-data] Sync complete.');
}

main().catch((err) => {
  console.error('[sync:mtg-data] Failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
