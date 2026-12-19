import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';

const inputPath = path.resolve(process.cwd(), 'tests/sim/.cache/oracle-cards.jsonl.gz');
const outputPath = path.resolve(process.cwd(), 'tests/sim/.cache/chaos-decks');

const keywordRegexes: Record<string, RegExp> = {
  'replacement-effects': /\binstead\b/i,
  'modal-and-payments': /choose one|choose two|pay \{/i,
  'copies-and-clones': /\bcopy\b|\bclone\b|as a copy/i,
  'layers-and-statics': /all creatures|lose all abilities|become a/i,
  'intervening-if-triggers': /^(when|whenever|at the beginning).*?,\s*if /im,
  'stack-and-free-spells': /without paying its mana cost|counter target/i,
};

const BASICS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];

function padDeck(cards: string[], targetSize: number, maxNonland: number): string[] {
  const unique = Array.from(new Set(cards)).slice(0, maxNonland);
  const deck = unique.map((name) => `1 ${name}`);
  let idx = 0;
  while (deck.length < targetSize) {
    deck.push(`1 ${BASICS[idx % BASICS.length]}`);
    idx++;
  }
  return deck;
}

async function generateDecks(): Promise<void> {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Missing cached file: ${inputPath}`);
  }

  fs.mkdirSync(outputPath, { recursive: true });

  const rl = readline.createInterface({
    input: fs.createReadStream(inputPath).pipe(zlib.createGunzip()),
    crlfDelay: Infinity,
  });

  const buckets: Record<string, string[]> = {};
  for (const key of Object.keys(keywordRegexes)) {
    buckets[key] = [];
  }

  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line || line === '[' || line === ']') continue;
    const cleanLine = line.endsWith(',') ? line.slice(0, -1) : line;

    let card: { name?: string; type_line?: string; oracle_text?: string };
    try {
      card = JSON.parse(cleanLine);
    } catch {
      continue;
    }

    const typeLine = (card.type_line ?? '').toLowerCase();
    if (
      !card.name ||
      !card.oracle_text ||
      typeLine.includes('token') ||
      typeLine.includes('emblem') ||
      typeLine.includes('conspiracy') ||
      typeLine.includes('scheme')
    ) {
      continue;
    }

    for (const [key, regex] of Object.entries(keywordRegexes)) {
      if (regex.test(card.oracle_text)) {
        buckets[key].push(card.name);
      }
    }
  }

  for (const [key, cards] of Object.entries(buckets)) {
    const deck60 = padDeck(cards, 60, 36);
    const deck100 = padDeck(cards, 100, 64);

    const file60 = path.join(outputPath, `${key}-60.txt`);
    const file100 = path.join(outputPath, `${key}-100.txt`);

    fs.writeFileSync(file60, deck60.join('\n') + '\n', 'utf8');
    fs.writeFileSync(file100, deck100.join('\n') + '\n', 'utf8');

    console.log(`[gen:chaos-decks] ${key}: ${cards.length} matches -> ${file60}, ${file100}`);
  }
}

generateDecks().catch((err) => {
  console.error('[gen:chaos-decks] Failed:', err);
  process.exit(1);
});

