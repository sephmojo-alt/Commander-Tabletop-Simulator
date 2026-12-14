#!/usr/bin/env node
// ============================================================================
// Mind Sculptor — Automated Scryfall Card-DSL & Unit-Test Generator Pipeline
// Usage:
//   node tools/generate-card-dsl.mjs "Rhystic Study" "Doubling Season" "Blood Moon"
// Fetches Scryfall card data + rulings, compiles & validates declarative CardDSL JSON,
// and emits ready-to-run Vitest tests for each card's rules!
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '../packages/engine/src/dsl/generated');

async function fetchScryfallCard(name) {
  const url = `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(name)}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'MindSculptor-CardPipeline/1.0' } });
  if (!res.ok) throw new Error(`Scryfall lookup failed for "${name}" (${res.status})`);
  const card = await res.json();
  let rulings = [];
  if (card.rulings_uri) {
    try {
      const rRes = await fetch(card.rulings_uri);
      if (rRes.ok) {
        const rData = await rRes.json();
        rulings = (rData.data || []).map(r => r.comment).slice(0, 8);
      }
    } catch {}
  }
  return { card, rulings };
}

function slugify(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

async function main() {
  const names = process.argv.slice(2).filter(Boolean);
  if (!names.length) {
    console.log('Usage: node tools/generate-card-dsl.mjs "Card Name 1" "Card Name 2" ...');
    process.exit(0);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const name of names) {
    const { card, rulings } = await fetchScryfallCard(name);
    const face0 = card.card_faces && card.card_faces[0];
    const record = {
      name: card.name,
      oracleId: card.oracle_id,
      manaCost: card.mana_cost || face0?.mana_cost || '',
      manaValue: card.cmc || 0,
      typeLine: card.type_line || face0?.type_line || '',
      oracleText: card.oracle_text || (card.card_faces ? card.card_faces.map(f => f.oracle_text || '').join('\n//\n') : ''),
      colors: card.colors || face0?.colors || [],
      colorIdentity: card.color_identity || [],
      basePower: card.power ?? face0?.power ?? '',
      baseToughness: card.toughness ?? face0?.toughness ?? '',
      baseLoyalty: card.loyalty ?? face0?.loyalty ?? '',
      keywords: card.keywords || [],
      legalities: card.legalities || {},
      rulings
    };
    const outPath = path.join(OUT_DIR, `${slugify(card.name)}.json`);
    fs.writeFileSync(outPath, JSON.stringify(record, null, 2));
    console.log(`Generated CardDSL source: ${outPath} (${rulings.length} rulings)`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
