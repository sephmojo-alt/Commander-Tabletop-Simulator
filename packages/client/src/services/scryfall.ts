// ============================================================================
// @mind-sculptor/client — Scryfall Card Ingestion, Rulings & Decklist Parser
// ============================================================================

import type { CardFaceData, CardObject, Color } from '@mind-sculptor/engine';
import type { DeckCardEntry } from '@mind-sculptor/engine';

export type ImportedCardTemplate = Omit<
  CardObject,
  'id' | 'ownerSeat' | 'controllerSeat' | 'zone' | 'timestamp'
>;

export interface ParsedDeckLine {
  quantity: number;
  name: string;
  isCommander: boolean;
  isSideboard: boolean;
}

export function parseDecklistText(raw: string, hasCommander: boolean): ParsedDeckLine[] {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map(l => l.trim());

  const out: ParsedDeckLine[] = [];
  let inSideboard = false;
  let inCommander = false;

  for (const line of lines) {
    if (!line) {
      if (inCommander) inCommander = false;
      continue;
    }
    if (/^(?:\/\/\s*)?(?:commander|cmdr):?$/i.test(line)) {
      inCommander = true;
      inSideboard = false;
      continue;
    }
    if (/^(?:\/\/\s*)?sideboard:?$/i.test(line)) {
      inSideboard = true;
      inCommander = false;
      continue;
    }
    if (/^(?:\/\/\s*)?(?:deck|mainboard|maindeck|companion):?$/i.test(line)) {
      inSideboard = false;
      inCommander = false;
      continue;
    }
    if (line.startsWith('//') || line.startsWith('#')) continue;

    // Strip optional inline "CMDR:" prefix
    let work = line;
    let inlineCmdr = false;
    if (/^cmdr:\s*/i.test(work)) {
      inlineCmdr = true;
      work = work.replace(/^cmdr:\s*/i, '').trim();
    }

    const m = work.match(/^(\d+)x?\s+(.+?)(?:\s+\([A-Z0-9]{2,6}\)(?:\s+\S+)?)?(?:\s+\*[FE]\*)?$/i);
    if (!m) continue;
    const quantity = Math.max(1, Math.min(99, parseInt(m[1], 10) || 1));
    let name = m[2].trim();
    let isCommander = inCommander || inlineCmdr;
    if (/\*CMDR\*|\[commander\]|#commander|\(commander\)/i.test(name)) {
      isCommander = true;
      name = name.replace(/\*CMDR\*|\[commander\]|#commander|\(commander\)/gi, '').trim();
    }
    out.push({
      quantity,
      name,
      isCommander,
      isSideboard: inSideboard
    });
  }

  // Fallback for Commander formats: if the user pasted a plain list with no Commander header/tag, promote the first 1-of card!
  if (hasCommander && !out.some(e => e.isCommander)) {
    const firstSingle = out.find(e => !e.isSideboard && e.quantity === 1);
    if (firstSingle) firstSingle.isCommander = true;
  }

  return out;
}

function scryfallToTemplate(sc: Record<string, any>, isCommander = false): ImportedCardTemplate {
  const facesRaw: Array<Record<string, any>> | undefined = Array.isArray(sc.card_faces) ? sc.card_faces : undefined;
  const f0 = facesRaw?.[0];
  const img = sc.image_uris?.normal || sc.image_uris?.large || f0?.image_uris?.normal || f0?.image_uris?.large || '';
  const faces: CardFaceData[] | undefined = facesRaw
    ? facesRaw.map(f => ({
        name: f.name || sc.name,
        manaCost: f.mana_cost || '',
        typeLine: f.type_line || sc.type_line || '',
        oracleText: f.oracle_text || '',
        power: f.power !== undefined ? String(f.power) : undefined,
        toughness: f.toughness !== undefined ? String(f.toughness) : undefined,
        loyalty: f.loyalty !== undefined ? String(f.loyalty) : undefined,
        colors: (Array.isArray(f.colors) && f.colors.length
          ? f.colors
          : (Array.isArray(f.color_indicator) ? f.color_indicator : [])) as Color[],
        img: f.image_uris?.normal || f.image_uris?.large || f.image_uris?.png || f.image_uris?.display || img
      }))
    : undefined;

  return {
    oracleId: sc.oracle_id,
    name: sc.name || f0?.name || 'Unknown Card',
    manaCost: sc.mana_cost || f0?.mana_cost || '',
    manaValue: Number(sc.cmc) || 0,
    typeLine: sc.type_line || f0?.type_line || '',
    oracleText: sc.oracle_text || (faces ? faces.map(f => f.oracleText).filter(Boolean).join('\n//\n') : ''),
    colors: (Array.isArray(sc.colors) ? sc.colors : f0?.colors || []) as Color[],
    colorIdentity: (Array.isArray(sc.color_identity) ? sc.color_identity : []) as Color[],
    basePower: sc.power !== undefined ? String(sc.power) : (f0?.power !== undefined ? String(f0.power) : ''),
    baseToughness: sc.toughness !== undefined ? String(sc.toughness) : (f0?.toughness !== undefined ? String(f0.toughness) : ''),
    baseLoyalty: sc.loyalty !== undefined ? String(sc.loyalty) : (f0?.loyalty !== undefined ? String(f0.loyalty) : ''),
    keywords: Array.isArray(sc.keywords) ? sc.keywords : [],
    img,
    faces,
    activeFaceIndex: 0,
    isToken: false,
    isCommander,
    tapped: false,
    summoningSick: false,
    faceDown: false,
    faceDownKind: '',
    counters: {},
    damage: 0,
    attachedTo: null,
    noUntap: false,
    ptMod: '',
    legalities: sc.legalities && typeof sc.legalities === 'object' ? sc.legalities : undefined
  };
}

const scryfallCardCache = new Map<string, ImportedCardTemplate>();

export async function fetchScryfallCardByName(name: string): Promise<ImportedCardTemplate | null> {
  const key = name.trim().toLowerCase();
  if (scryfallCardCache.has(key)) {
    return structuredClone(scryfallCardCache.get(key)!);
  }
  try {
    const res = await fetch(`https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(name)}`);
    if (!res.ok) return null;
    const sc = await res.json();
    const tpl = scryfallToTemplate(sc);
    scryfallCardCache.set(key, tpl);
    scryfallCardCache.set(tpl.name.toLowerCase(), tpl);
    if (sc.card_faces?.[0]?.name) {
      scryfallCardCache.set(String(sc.card_faces[0].name).toLowerCase(), tpl);
    }
    return structuredClone(tpl);
  } catch {
    return null;
  }
}

export interface ScryfallTokenResult {
  id: string;
  name: string;
  typeLine: string;
  power: string;
  toughness: string;
  colors: Color[];
  keywords: string[];
  oracleText: string;
  img: string;
  setCode: string;
}

const scryfallTokenCache = new Map<string, ScryfallTokenResult[]>();

export async function searchScryfallTokens(query: string): Promise<ScryfallTokenResult[]> {
  const clean = query.trim();
  const key = clean.toLowerCase();
  if (scryfallTokenCache.has(key)) {
    return scryfallTokenCache.get(key)!;
  }
  const q = clean ? `is:token ${clean}` : 'is:token';
  try {
    const res = await fetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=cards&order=released`);
    if (!res.ok) return [];
    const data = await res.json();
    const list: ScryfallTokenResult[] = (data.data || []).slice(0, 24).map((sc: Record<string, any>) => {
      const f0 = Array.isArray(sc.card_faces) ? sc.card_faces[0] : undefined;
      return {
        id: String(sc.id || Math.random()),
        name: String(sc.name || f0?.name || 'Token'),
        typeLine: String(sc.type_line || f0?.type_line || 'Token'),
        power: sc.power !== undefined ? String(sc.power) : (f0?.power !== undefined ? String(f0.power) : ''),
        toughness: sc.toughness !== undefined ? String(sc.toughness) : (f0?.toughness !== undefined ? String(f0.toughness) : ''),
        colors: (Array.isArray(sc.colors) ? sc.colors : f0?.colors || []) as Color[],
        keywords: Array.isArray(sc.keywords) ? sc.keywords : [],
        oracleText: String(sc.oracle_text || f0?.oracle_text || ''),
        img: String(sc.image_uris?.normal || f0?.image_uris?.normal || ''),
        setCode: String(sc.set || '').toUpperCase()
      };
    });
    scryfallTokenCache.set(key, list);
    return list;
  } catch {
    return [];
  }
}

export async function fetchScryfallRulings(oracleId: string): Promise<string[]> {
  if (!oracleId) return [];
  try {
    const res = await fetch(`https://api.scryfall.com/cards/search?q=oracleid%3A${encodeURIComponent(oracleId)}`);
    if (!res.ok) return [];
    const data = await res.json();
    const first = data.data?.[0];
    if (!first?.rulings_uri) return [];
    const rRes = await fetch(first.rulings_uri);
    if (!rRes.ok) return [];
    const rData = await rRes.json();
    return (rData.data || []).slice(0, 8).map((r: any) => `${r.published_at}: ${r.comment}`);
  } catch {
    return [];
  }
}

export async function fetchScryfallDeck(
  lines: ParsedDeckLine[]
): Promise<{ cards: ImportedCardTemplate[]; legalityEntries: DeckCardEntry[]; missing: string[] }> {
  const uniqueNames = Array.from(new Set(lines.map(l => l.name.trim())));
  const toFetch = uniqueNames.filter(n => !scryfallCardCache.has(n.toLowerCase()));

  // Batch fetch via Scryfall /cards/collection (max 75 per request)
  for (let i = 0; i < toFetch.length; i += 75) {
    const chunk = toFetch.slice(i, i + 75);
    try {
      const res = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk.map(name => ({ name })) })
      });
      if (res.ok) {
        const data = await res.json();
        for (const sc of data.data || []) {
          const tpl = scryfallToTemplate(sc);
          scryfallCardCache.set(tpl.name.toLowerCase(), tpl);
          if (sc.card_faces?.[0]?.name) {
            scryfallCardCache.set(String(sc.card_faces[0].name).toLowerCase(), tpl);
          }
        }
      }
    } catch {
      // Fallback to individual fuzzy lookups below
    }
  }

  const missing: string[] = [];
  const cards: ImportedCardTemplate[] = [];
  const legalityEntries: DeckCardEntry[] = [];

  for (const line of lines) {
    let tpl = scryfallCardCache.get(line.name.trim().toLowerCase()) || null;
    if (!tpl) {
      tpl = await fetchScryfallCardByName(line.name);
    }
    if (!tpl) {
      missing.push(line.name);
      // Graceful proxy fallback so offline/unknown cards still load!
      tpl = {
        name: line.name,
        manaCost: '',
        manaValue: 0,
        typeLine: 'Card',
        oracleText: '',
        colors: [],
        colorIdentity: [],
        basePower: '',
        baseToughness: '',
        baseLoyalty: '',
        keywords: [],
        img: '',
        activeFaceIndex: 0,
        isToken: false,
        isCommander: line.isCommander,
        tapped: false,
        summoningSick: false,
        faceDown: false,
        faceDownKind: '',
        counters: {},
        damage: 0,
        attachedTo: null,
        noUntap: false,
        ptMod: ''
      };
    }

    legalityEntries.push({
      name: tpl.name,
      quantity: line.quantity,
      isCommander: line.isCommander,
      isSideboard: line.isSideboard,
      typeLine: tpl.typeLine,
      colorIdentity: tpl.colorIdentity,
      legalities: tpl.legalities
    });

    if (!line.isSideboard) {
      for (let q = 0; q < line.quantity; q++) {
        cards.push({ ...structuredClone(tpl), isCommander: line.isCommander });
      }
    }
  }

  return { cards, legalityEntries, missing };
}

// ============================================================================
// Automatic Scryfall Token Art Cache & Hydrator (for engine-created tokens!)
// ============================================================================
const TOKEN_ART_STORAGE_KEY = 'mindsculptor_token_art_v1';
const tokenArtCache = new Map<string, string>();
const tokenArtInFlight = new Set<string>();
const tokenArtListeners = new Set<() => void>();

try {
  if (typeof localStorage !== 'undefined') {
    const raw = localStorage.getItem(TOKEN_ART_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, string>;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v) tokenArtCache.set(k, v);
      }
    }
  }
} catch {}

function saveTokenArtCache(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const obj: Record<string, string> = {};
    for (const [k, v] of tokenArtCache.entries()) {
      if (v) obj[k] = v;
    }
    localStorage.setItem(TOKEN_ART_STORAGE_KEY, JSON.stringify(obj));
  } catch {}
}

export function subscribeTokenArt(cb: () => void): () => void {
  tokenArtListeners.add(cb);
  return () => { tokenArtListeners.delete(cb); };
}

function notifyTokenArtListeners(): void {
  for (const cb of tokenArtListeners) {
    try { cb(); } catch {}
  }
}

async function queryScryfallTokenImg(q: string): Promise<string> {
  try {
    const res = await fetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=prints&order=released`);
    if (!res.ok) return '';
    const data = await res.json();
    const first = (data.data || [])[0];
    if (!first) return '';
    return String(
      first.image_uris?.normal ||
      first.image_uris?.large ||
      first.card_faces?.[0]?.image_uris?.normal ||
      ''
    );
  } catch {
    return '';
  }
}

export function getDisplayCardImg(card: {
  img?: string;
  faces?: CardFaceData[];
  activeFaceIndex?: number;
  faceDown?: boolean;
  isToken?: boolean;
  name: string;
  basePower?: string;
  baseToughness?: string;
  typeLine?: string;
}): string {
  if (card.faces && card.faces.length > 0) {
    const face = card.faces[card.activeFaceIndex ?? 0] ?? card.faces[0];
    if (face?.img) return face.img;
  }
  if (card.img) return card.img;
  if (!card.isToken || !card.name) return '';

  const key = `${card.name.trim().toLowerCase()}|${card.basePower || ''}|${card.baseToughness || ''}`;
  if (tokenArtCache.has(key)) return tokenArtCache.get(key) || '';

  if (!tokenArtInFlight.has(key)) {
    tokenArtInFlight.add(key);
    void (async () => {
      const cleanName = card.name.replace(/\s+\d+\/\d+$/, '').trim();
      const queries: string[] = [];
      if (card.basePower && card.baseToughness) {
        queries.push(`is:token name:"${cleanName}" pow=${card.basePower} tou=${card.baseToughness}`);
      }
      queries.push(`is:token name:"${cleanName}"`);
      if (cleanName.includes(' ')) {
        queries.push(`is:token name:"${cleanName.split(' ')[0]}"`);
      }

      let found = '';
      for (const q of queries) {
        found = await queryScryfallTokenImg(q);
        if (found) break;
      }
      tokenArtCache.set(key, found);
      tokenArtInFlight.delete(key);
      if (found) {
        saveTokenArtCache();
        notifyTokenArtListeners();
      }
    })();
  }
  return '';
}

export const SAMPLE_DECKS = {
  MODERN_ANGELS: `4 Lightning Bolt
4 Swords to Plowshares
4 Giant Growth
4 Serra Angel
4 Glorious Anthem
4 Llanowar Elves
4 Wrath of God
4 Sol Ring
10 Plains
10 Mountain
8 Forest`,
  MODERN_CONTROL: `4 Counterspell
4 Swords to Plowshares
4 Rhystic Study
4 Smothering Tithe
4 Centaur Courser
4 Humility
4 Rest in Peace
16 Island
16 Plains`,
  EDH_SAMPLE: `COMMANDER:
1 Aurelia, the Warleader

1 Serra Angel
1 Glorious Anthem
1 Sol Ring
1 Arcane Signet
1 Smothering Tithe
1 Gisela, Blade of Goldnight
1 Blood Moon
1 Skullclamp
45 Plains
46 Mountain`
};
