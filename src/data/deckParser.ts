/**
 * Commander Tabletop Simulator — Decklist Parser & Format Validator
 *
 * Architecture Boundary (/src/data): Parses Moxfield, Archidekt, and plain-text
 * decklists and converts them into strict engine `PlayerDeckInput` payloads.
 */

import {
  CardType,
  type CardCharacteristics,
  type DeckCardEntry,
  type PlayerDeckInput,
  type PlayerId,
} from '../engine/types';
import { FORMAT_SPECS, type ConfiguredFormatId } from './formats';

export interface ParsedCardLine {
  readonly name: string;
  readonly qty: number;
  readonly isCommander: boolean;
}

export interface ParsedDeck {
  readonly deckName?: string;
  readonly commanders: readonly ParsedCardLine[];
  readonly mainboard: readonly ParsedCardLine[];
  readonly sideboard: readonly ParsedCardLine[];
}

export interface DeckValidationResult {
  readonly valid: boolean;
  readonly formatId: ConfiguredFormatId;
  readonly errors: readonly string[];
  readonly counts: {
    readonly commanders: number;
    readonly maindeck: number;
    readonly sideboard: number;
    readonly total: number;
  };
}

function sumQty(entries: readonly ParsedCardLine[]): number {
  return entries.reduce((sum, entry) => sum + entry.qty, 0);
}

function cleanCardLine(rawLine: string): {
  readonly qty: number;
  readonly name: string;
  readonly taggedCommander: boolean;
  readonly taggedSideboard: boolean;
} | null {
  let line = rawLine.trim();
  if (!line) return null;

  let taggedCommander = false;
  let taggedSideboard = false;

  if (/^commander:\s*/i.test(line)) {
    taggedCommander = true;
    line = line.replace(/^commander:\s*/i, '').trim();
  } else if (/^sb:\s*/i.test(line)) {
    taggedSideboard = true;
    line = line.replace(/^sb:\s*/i, '').trim();
  }

  if (/\*CMDR\*/i.test(line) || /\[Commander\]/i.test(line)) {
    taggedCommander = true;
    line = line.replace(/\*CMDR\*/gi, '').replace(/\[Commander\]/gi, '').trim();
  }
  if (/\[Sideboard\]/i.test(line)) {
    taggedSideboard = true;
    line = line.replace(/\[Sideboard\]/gi, '').trim();
  }

  // Strip foil / etched / altered markers (*F*, *E*, *A*)
  line = line.replace(/\s+\*[A-Za-z]+\*\s*$/g, '').trim();

  // Strip Archidekt-style bracket category tags like [Ramp], [Removal]
  line = line.replace(/\s*\[[^\]]*\]\s*$/g, '').trim();

  // Strip trailing set code + collector number: e.g. "(MH3) 29", "(MH3) 29a", "(CMR) 123"
  line = line.replace(/\s+\([A-Za-z0-9]{2,6}\)(?:\s+[A-Za-z0-9-]+)?\s*$/i, '').trim();

  const match = line.match(/^(\d+)x?\s+(.+)$/i);
  const qty = match ? Number.parseInt(match[1] ?? '1', 10) : 1;
  const name = (match ? (match[2] ?? '') : line).trim();
  if (!name || !Number.isInteger(qty) || qty <= 0) {
    return null;
  }

  return { qty, name, taggedCommander, taggedSideboard };
}

/**
 * Parses plain-text decklists (MTGO, Arena, Moxfield text export, Archidekt text export)
 * strictly respecting format boundaries (Commander Command Zone vs. 60-card Maindeck/Sideboard).
 */
export function parseDecklistText(raw: string, formatId: ConfiguredFormatId): ParsedDeck {
  const spec = FORMAT_SPECS[formatId];
  const lines = raw.split(/\r?\n/);

  const commanders: ParsedCardLine[] = [];
  const mainboard: ParsedCardLine[] = [];
  const sideboard: ParsedCardLine[] = [];

  type Section = 'auto' | 'commander' | 'main' | 'sideboard';
  let section: Section = 'auto';

  // Split into non-empty blocks to detect blank-line separated blocks cleanly in auto mode
  let seenBlankAfterCards = false;
  let explicitSectionSeen = false;

  // Track blocks in auto mode for Commander bottom-block detection (Moxfield MTGO export)
  const autoBlocks: ParsedCardLine[][] = [];
  let currentAutoBlock: ParsedCardLine[] = [];

  const flushAutoBlock = (): void => {
    if (currentAutoBlock.length > 0) {
      autoBlocks.push(currentAutoBlock);
      currentAutoBlock = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (section === 'auto') {
        flushAutoBlock();
      }
      if (commanders.length > 0 || mainboard.length > 0 || autoBlocks.length > 0) {
        seenBlankAfterCards = true;
      }
      continue;
    }

    // Comment headers (`// Commander`, `// Sideboard`, `# Mainboard`)
    if (/^\/\/|^#/.test(trimmed)) {
      flushAutoBlock();
      if (/commander/i.test(trimmed)) {
        section = 'commander';
        explicitSectionSeen = true;
      } else if (/sideboard/i.test(trimmed)) {
        section = 'sideboard';
        explicitSectionSeen = true;
      } else if (/deck|main/i.test(trimmed)) {
        section = 'main';
        explicitSectionSeen = true;
      }
      continue;
    }

    // Section headers (`COMMANDER:`, `Deck`, `Mainboard`, `Sideboard`)
    if (/^commander:?$/i.test(trimmed)) {
      flushAutoBlock();
      section = 'commander';
      explicitSectionSeen = true;
      continue;
    }
    if (/^(deck|mainboard|maindeck|main):?$/i.test(trimmed)) {
      flushAutoBlock();
      section = 'main';
      explicitSectionSeen = true;
      continue;
    }
    if (/^sideboard:?$/i.test(trimmed)) {
      flushAutoBlock();
      section = 'sideboard';
      explicitSectionSeen = true;
      continue;
    }

    const parsed = cleanCardLine(trimmed);
    if (!parsed) continue;

    if (parsed.taggedCommander) {
      commanders.push({ name: parsed.name, qty: parsed.qty, isCommander: true });
      continue;
    }
    if (parsed.taggedSideboard) {
      sideboard.push({ name: parsed.name, qty: parsed.qty, isCommander: false });
      continue;
    }

    if (section === 'commander') {
      commanders.push({ name: parsed.name, qty: parsed.qty, isCommander: true });
    } else if (section === 'sideboard') {
      sideboard.push({ name: parsed.name, qty: parsed.qty, isCommander: false });
    } else if (section === 'main') {
      mainboard.push({ name: parsed.name, qty: parsed.qty, isCommander: false });
    } else {
      // section === 'auto'
      if (!spec.hasCommander) {
        if (seenBlankAfterCards) {
          sideboard.push({ name: parsed.name, qty: parsed.qty, isCommander: false });
        } else {
          mainboard.push({ name: parsed.name, qty: parsed.qty, isCommander: false });
        }
      } else {
        currentAutoBlock.push({ name: parsed.name, qty: parsed.qty, isCommander: false });
      }
    }
  }

  flushAutoBlock();

  // Resolve auto-mode blocks for Commander formats
  if (spec.hasCommander && autoBlocks.length > 0) {
    if (commanders.length === 0 && !explicitSectionSeen && autoBlocks.length >= 2) {
      const firstBlock = autoBlocks[0]!;
      const lastBlock = autoBlocks[autoBlocks.length - 1]!;
      const firstQty = sumQty(firstBlock);
      const lastQty = sumQty(lastBlock);

      if (firstQty >= 1 && firstQty <= 2) {
        for (const c of firstBlock) {
          commanders.push({ ...c, isCommander: true });
        }
        for (let i = 1; i < autoBlocks.length; i += 1) {
          mainboard.push(...autoBlocks[i]!);
        }
      } else if (lastQty >= 1 && lastQty <= 2) {
        // Moxfield MTGO export format: 99-card deck, blank line, then 1-2 commanders at bottom
        for (let i = 0; i < autoBlocks.length - 1; i += 1) {
          mainboard.push(...autoBlocks[i]!);
        }
        for (const c of lastBlock) {
          commanders.push({ ...c, isCommander: true });
        }
      } else {
        for (const block of autoBlocks) {
          mainboard.push(...block);
        }
      }
    } else {
      for (const block of autoBlocks) {
        mainboard.push(...block);
      }
    }
  }

  // Fallback for Commander lists with no header/blank separator: first 1-copy line is Commander
  if (spec.hasCommander && commanders.length === 0 && mainboard.length > 0) {
    const first = mainboard[0]!;
    if (first.qty === 1) {
      mainboard.shift();
      commanders.push({ ...first, isCommander: true });
    }
  }

  return { commanders, mainboard, sideboard };
}

interface MoxfieldCardEntry {
  readonly quantity?: number;
  readonly name?: string;
  readonly card?: { readonly name?: string };
}

interface MoxfieldBoard {
  readonly cards?: Record<string, MoxfieldCardEntry> | readonly MoxfieldCardEntry[];
}

export interface MoxfieldDeckJson {
  readonly name?: string;
  readonly boards?: {
    readonly commanders?: MoxfieldBoard;
    readonly mainboard?: MoxfieldBoard;
    readonly sideboard?: MoxfieldBoard;
  };
  readonly commanders?: MoxfieldBoard;
  readonly mainboard?: MoxfieldBoard;
  readonly sideboard?: MoxfieldBoard;
}

export function parseMoxfieldDeckJson(data: MoxfieldDeckJson): ParsedDeck {
  const extract = (board: MoxfieldBoard | undefined, isCommander: boolean): ParsedCardLine[] => {
    if (!board || typeof board !== 'object') return [];
    const cardsMap = board.cards ?? (board as Record<string, MoxfieldCardEntry>);
    const list = Array.isArray(cardsMap) ? cardsMap : Object.values(cardsMap);
    const out: ParsedCardLine[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const qty = Math.max(1, Number.parseInt(String(entry.quantity ?? 1), 10) || 1);
      const name = String(entry.card?.name ?? entry.name ?? '').trim();
      if (name) {
        out.push({ name, qty, isCommander });
      }
    }
    return out;
  };

  const boards = data.boards ?? data;
  return {
    ...(data.name !== undefined ? { deckName: String(data.name) } : {}),
    commanders: extract(boards.commanders, true),
    mainboard: extract(boards.mainboard, false),
    sideboard: extract(boards.sideboard, false),
  };
}

export interface ArchidektDeckJson {
  readonly name?: string;
  readonly categories?: readonly { readonly name?: string; readonly isPremier?: boolean }[];
  readonly cards?: readonly {
    readonly quantity?: number;
    readonly categories?: readonly string[];
    readonly card?: { readonly oracleCard?: { readonly name?: string }; readonly name?: string };
  }[];
}

export function parseArchidektDeckJson(data: ArchidektDeckJson): ParsedDeck {
  const premierCats = new Set<string>();
  for (const cat of data.categories ?? []) {
    if (cat.name && cat.isPremier) {
      premierCats.add(cat.name.toLowerCase());
    }
  }

  const commanders: ParsedCardLine[] = [];
  const mainboard: ParsedCardLine[] = [];
  const sideboard: ParsedCardLine[] = [];

  for (const entry of data.cards ?? []) {
    const qty = Math.max(1, Number.parseInt(String(entry.quantity ?? 1), 10) || 1);
    const name = String(entry.card?.oracleCard?.name ?? entry.card?.name ?? '').trim();
    if (!name) continue;

    const cats = (entry.categories ?? []).map((c) => c.toLowerCase());
    if (cats.includes('maybeboard')) continue;

    if (cats.some((c) => c === 'commander' || premierCats.has(c))) {
      commanders.push({ name, qty, isCommander: true });
    } else if (cats.includes('sideboard')) {
      sideboard.push({ name, qty, isCommander: false });
    } else {
      mainboard.push({ name, qty, isCommander: false });
    }
  }

  return {
    ...(data.name !== undefined ? { deckName: String(data.name) } : {}),
    commanders,
    mainboard,
    sideboard,
  };
}

export function validateParsedDeck(
  parsed: ParsedDeck,
  formatId: ConfiguredFormatId,
): DeckValidationResult {
  const spec = FORMAT_SPECS[formatId];
  const errors: string[] = [];

  const commanderCount = sumQty(parsed.commanders);
  const maindeckCount = sumQty(parsed.mainboard);
  const sideboardCount = sumQty(parsed.sideboard);
  const total = commanderCount + maindeckCount + sideboardCount;

  if (spec.hasCommander) {
    if (commanderCount < spec.minCommanders || commanderCount > spec.maxCommanders) {
      errors.push(
        `${spec.label} requires ${spec.minCommanders}–${spec.maxCommanders} commander(s), found ${commanderCount}`,
      );
    }
    if (sideboardCount > spec.maxSideboardSize) {
      errors.push(
        `${spec.label} does not allow sideboard cards (found ${sideboardCount})`,
      );
    }
    const expectedLibrarySize = (spec.exactTotalWithCommanders ?? 100) - commanderCount;
    if (spec.exactTotalWithCommanders !== null) {
      if (commanderCount + maindeckCount !== spec.exactTotalWithCommanders) {
        errors.push(
          `${spec.label} requires exactly ${spec.exactTotalWithCommanders} total cards (${commanderCount} commander(s) + ${expectedLibrarySize} library), found ${commanderCount} + ${maindeckCount} = ${commanderCount + maindeckCount}`,
        );
      }
    }
    // Ensure commander cards are NOT duplicated inside the maindeck library
    const cmdNames = new Set(parsed.commanders.map((c) => c.name.toLowerCase()));
    for (const m of parsed.mainboard) {
      if (cmdNames.has(m.name.toLowerCase())) {
        errors.push(
          `Commander "${m.name}" must be excluded from the ${expectedLibrarySize}-card library`,
        );
      }
    }
  } else {
    if (commanderCount > 0) {
      errors.push(`${spec.label} does not use commanders (found ${commanderCount})`);
    }
    if (maindeckCount < spec.minMaindeckSize) {
      errors.push(
        `${spec.label} requires at least ${spec.minMaindeckSize} maindeck cards, found ${maindeckCount}`,
      );
    }
    if (sideboardCount > spec.maxSideboardSize) {
      errors.push(
        `${spec.label} allows at most ${spec.maxSideboardSize} sideboard cards, found ${sideboardCount}`,
      );
    }
  }

  return {
    valid: errors.length === 0,
    formatId,
    errors,
    counts: {
      commanders: commanderCount,
      maindeck: maindeckCount,
      sideboard: sideboardCount,
      total,
    },
  };
}

function makeDefaultPlaceholderCard(name: string): CardCharacteristics {
  const isBasicLand = /^(Plains|Island|Swamp|Mountain|Forest|Wastes)$/i.test(name);
  return {
    name,
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [],
    supertypes: [],
    cardTypes: [isBasicLand ? CardType.Land : CardType.Creature],
    subtypes: isBasicLand ? [name] : [],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: isBasicLand ? null : 2,
    toughness: isBasicLand ? null : 2,
    loyalty: null,
    defense: null,
  };
}

export type DeckCatalogEntry =
  | CardCharacteristics
  | {
      readonly base: CardCharacteristics;
      readonly backFace?: CardCharacteristics;
    };

function resolveCatalogEntry(
  name: string,
  catalog?: Readonly<Record<string, DeckCatalogEntry>>,
): { readonly base: CardCharacteristics; readonly backFace?: CardCharacteristics } {
  const hit = catalog?.[name] ?? catalog?.[name.toLowerCase()];
  if (!hit) {
    return { base: makeDefaultPlaceholderCard(name) };
  }
  if ('base' in hit && hit.base && typeof hit.base === 'object') {
    return {
      base: hit.base,
      ...(hit.backFace !== undefined ? { backFace: hit.backFace } : {}),
    };
  }
  return { base: hit as CardCharacteristics };
}

function expandEntries(
  lines: readonly ParsedCardLine[],
  catalog?: Readonly<Record<string, DeckCatalogEntry>>,
): DeckCardEntry[] {
  const entries: DeckCardEntry[] = [];
  for (const line of lines) {
    const resolved = resolveCatalogEntry(line.name, catalog);
    const cardDefId = `def_${line.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    for (let i = 0; i < line.qty; i += 1) {
      entries.push({
        cardDefId,
        base: resolved.base,
        ...(resolved.backFace !== undefined ? { backFace: resolved.backFace } : {}),
      });
    }
  }
  return entries;
}

/**
 * Converts a ParsedDeck into an engine PlayerDeckInput.
 * - Commander(s) are strictly placed in `commanders` (Command Zone) and NEVER in `library`.
 * - Sideboard cards are strictly placed in `sideboard` and NEVER in `library`.
 */
export function buildPlayerDeckInput(
  parsed: ParsedDeck,
  playerId: PlayerId,
  name: string,
  catalog?: Readonly<Record<string, DeckCatalogEntry>>,
): PlayerDeckInput {
  return {
    playerId,
    name,
    commanders: expandEntries(parsed.commanders, catalog),
    library: expandEntries(parsed.mainboard, catalog),
    sideboard: expandEntries(parsed.sideboard, catalog),
  };
}
