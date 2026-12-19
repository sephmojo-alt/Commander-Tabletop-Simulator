import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDecklistText, validateParsedDeck } from '../../../src/data/deckParser';
import { loadDecksFromFile } from './autoLoop';
import { runAuditorBatch } from './cli';
import { generateChaosDeckBatch } from './gen-chaos-decks';

const CACHE_PATH = path.join('tests', 'sim', '.cache', 'oracle-cards.jsonl.gz');
const hasCache = fs.existsSync(CACHE_PATH);

describe('Chaos Deck Batch Generator (gen-chaos-decks.ts)', () => {
  it.skipIf(!hasCache)(
    'generates 20 valid chaos decks (10 Modern 60-card + 10 Commander 100-card with Partner & Background pairings) maximizing unique coverage and loading as a multi-deck pool',
    () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chaos-gen-test-'));
      try {
        const res = generateChaosDeckBatch({
          seed: 1337,
          count60: 10,
          count100: 10,
          outputDir: tmpDir,
          cachePath: CACHE_PATH,
          quiet: true,
        });

        expect(res.decks).toHaveLength(20);
        const modSummaries = res.decks.filter((d) => d.format === 'modern');
        const cmdSummaries = res.decks.filter((d) => d.format === 'commander');
        expect(modSummaries).toHaveLength(10);
        expect(cmdSummaries).toHaveLength(10);

        // Verify Partner and Choose a Background pairings are generated with 2 commanders + 98 library
        expect(cmdSummaries.some((d) => d.pairingMode === 'PARTNER' && d.commanders.length === 2)).toBe(true);
        expect(cmdSummaries.some((d) => d.pairingMode === 'BACKGROUND' && d.commanders.length === 2)).toBe(true);
        expect(cmdSummaries.some((d) => d.pairingMode === 'SINGLE' && d.commanders.length === 1)).toBe(true);

        // Verify massive unique non-land coverage (near 100% unique across all 20 decks)
        expect(res.totalUniqueNonLandCards).toBeGreaterThanOrEqual(900);
        expect(res.totalUniqueFullCards).toBeGreaterThan(0);
        expect(res.totalUniquePartialCards).toBeGreaterThan(0);

        // Verify every generated file passes strict parser & format validation
        for (const d of res.decks) {
          const text = fs.readFileSync(d.filePath, 'utf8');
          const fmt = d.format === 'commander' ? 'EDH4' : 'MODERN';
          const parsed = parseDecklistText(text, fmt);
          const check = validateParsedDeck(parsed, fmt);
          expect(check.valid, `${d.fileName}: ${check.errors.join('; ')}`).toBe(true);
          if (d.format === 'commander') {
            expect(check.counts.commanders).toBe(d.commanders.length);
            expect(check.counts.commanders + check.counts.maindeck).toBe(100);
          } else {
            expect(check.counts.maindeck).toBe(60);
          }
        }

        // Verify autoLoop loadDecksFromFile directory mode loads ALL 10 decks per format (no Boros-vs-Boros fallback!)
        const loadedMod = loadDecksFromFile(tmpDir, 'modern');
        expect(loadedMod).toHaveLength(10);
        expect(loadedMod.every((d) => d.library.length === 60)).toBe(true);

        const loadedCmd = loadDecksFromFile(tmpDir, 'commander');
        expect(loadedCmd).toHaveLength(10);
        expect(loadedCmd.every((d) => d.commanders.length >= 1 && d.commanders.length <= 2)).toBe(true);
        expect(loadedCmd.every((d) => d.commanders.length + d.library.length === 100)).toBe(true);

        // Verify distinct deck-vs-deck matchups pass format & zone-conservation checks cleanly
        const modAudit = runAuditorBatch({
          format: 'modern',
          games: 2,
          maxTurns: 25,
          check: 'format',
          reportOnly: true,
          bot: 'heuristic',
          failureOutputDir: tmpDir,
          bo3: false,
          decks: loadedMod,
        });
        expect(modAudit.cleanGames).toBe(2);

        const cmdAudit = runAuditorBatch({
          format: 'commander',
          games: 1,
          maxTurns: 20,
          check: 'format',
          reportOnly: true,
          bot: 'heuristic',
          failureOutputDir: tmpDir,
          bo3: false,
          decks: loadedCmd,
        });
        expect(cmdAudit.cleanGames).toBe(1);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
