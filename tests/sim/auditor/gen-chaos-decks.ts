/**
 * Chaos Deck Batch Generator (`tests/sim/auditor/gen-chaos-decks.ts`)
 *
 * Reads the local Scryfall bulk cache (`tests/sim/.cache/oracle-cards.jsonl.gz`),
 * filters through `oracleCompiler.ts` for cards that compile to `FULL` or `PARTIAL`
 * (with >= 1 executable ability), and generates 20 playable, color-identity-legal
 * chaos decks (10x 60-card Modern + 10x 100-card Singleton Commander, including
 * Partner, Partner With, Choose a Background, Friends Forever, and Doctor+Companion
 * commander pairings) while maximizing unique non-land card coverage across the batch.
 *
 * Usage:
 *   npx tsx tests/sim/auditor/gen-chaos-decks.ts
 *   npx tsx tests/sim/auditor/gen-chaos-decks.ts --seed=42 --count60=10 --count100=10
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { parseDecklistText, validateParsedDeck } from '../../../src/data/deckParser';
import {
  mapScryfallCardToDeckEntry,
  type ScryfallCardInput,
} from '../../../src/data/scryfallMapper';
import { CardType, Supertype } from '../../../src/engine/types';

export type WubrgColor = 'W' | 'U' | 'B' | 'R' | 'G';

const ALL_COLORS: readonly WubrgColor[] = ['W', 'U', 'B', 'R', 'G'];

const BASIC_LAND_BY_COLOR: Readonly<Record<WubrgColor, string>> = {
  W: 'Plains',
  U: 'Island',
  B: 'Swamp',
  R: 'Mountain',
  G: 'Forest',
};

const BASIC_LAND_NAMES = new Set<string>(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);

const TWO_COLOR_IDENTITIES: readonly (readonly WubrgColor[])[] = [
  ['W', 'U'],
  ['U', 'B'],
  ['B', 'R'],
  ['R', 'G'],
  ['G', 'W'],
  ['W', 'B'],
  ['U', 'R'],
  ['B', 'G'],
  ['R', 'W'],
  ['G', 'U'],
];

const THREE_COLOR_IDENTITIES: readonly (readonly WubrgColor[])[] = [
  ['W', 'U', 'B'],
  ['U', 'B', 'R'],
  ['B', 'R', 'G'],
  ['R', 'G', 'W'],
  ['G', 'W', 'U'],
  ['W', 'B', 'G'],
  ['U', 'R', 'W'],
  ['B', 'G', 'U'],
  ['R', 'W', 'B'],
  ['G', 'U', 'R'],
];

const NON_PLAYABLE_LAYOUTS = new Set([
  'token',
  'double_faced_token',
  'art_series',
  'emblem',
  'planar',
  'scheme',
  'vanguard',
  'reversible_card',
  'memorabilia',
  'minigame',
  'augment',
  'host',
]);

interface RawScryfallCard extends ScryfallCardInput {
  readonly layout?: string;
  readonly set_type?: string;
  readonly legalities?: Readonly<Record<string, string>>;
}

export interface CompiledCandidate {
  readonly name: string;
  readonly colorIdentity: readonly WubrgColor[];
  readonly manaValue: number;
  readonly isLand: boolean;
  readonly isBasicLand: boolean;
  readonly isCreature: boolean;
  readonly isLegendary: boolean;
  readonly coverage: 'FULL' | 'PARTIAL';
  readonly abilityCount: number;
  readonly legalModern: boolean;
  readonly legalCommander: boolean;
  readonly isLegalCommander: boolean;
  readonly hasGenericPartner: boolean;
  readonly partnerWithName?: string;
  readonly hasChooseBackground: boolean;
  readonly isBackground: boolean;
  readonly hasFriendsForever: boolean;
  readonly hasDoctorsCompanion: boolean;
  readonly isTimeLordDoctor: boolean;
}

export type CommanderPairingMode =
  | 'SINGLE'
  | 'PARTNER'
  | 'PARTNER_WITH'
  | 'BACKGROUND'
  | 'FRIENDS_FOREVER'
  | 'DOCTOR_COMPANION';

export interface GeneratedDeckSummary {
  readonly fileName: string;
  readonly filePath: string;
  readonly format: 'modern' | 'commander';
  readonly colors: readonly WubrgColor[];
  readonly pairingMode?: CommanderPairingMode;
  readonly commanders: readonly string[];
  readonly totalCards: number;
  readonly landCount: number;
  readonly nonLandCount: number;
  readonly fullCount: number;
  readonly partialCount: number;
  readonly uniqueNonLandNames: readonly string[];
}

export interface ChaosBatchResult {
  readonly seed: number;
  readonly outputDir: string;
  readonly decks: readonly GeneratedDeckSummary[];
  readonly totalUniqueNonLandCards: number;
  readonly totalUniqueFullCards: number;
  readonly totalUniquePartialCards: number;
  readonly totalPoolSize: number;
  readonly totalPoolFull: number;
  readonly totalPoolPartial: number;
}

export interface GenChaosDecksOptions {
  readonly seed?: number;
  readonly count60?: number;
  readonly count100?: number;
  readonly outputDir?: string;
  readonly cachePath?: string;
  readonly quiet?: boolean;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace<T>(arr: T[], rand: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

function normalizeColorIdentity(raw?: readonly string[]): readonly WubrgColor[] {
  if (!Array.isArray(raw)) return [];
  const out: WubrgColor[] = [];
  for (const c of ALL_COLORS) {
    if (raw.includes(c)) out.push(c);
  }
  return out;
}

function unionColorIdentity(
  a: readonly WubrgColor[],
  b: readonly WubrgColor[],
): readonly WubrgColor[] {
  const set = new Set<WubrgColor>([...a, ...b]);
  return ALL_COLORS.filter((c) => set.has(c));
}

function isColorSubset(
  cardIdentity: readonly WubrgColor[],
  allowed: ReadonlySet<WubrgColor>,
): boolean {
  for (const c of cardIdentity) {
    if (!allowed.has(c)) return false;
  }
  return true;
}

function formatColorsLabel(colors: readonly WubrgColor[]): string {
  return colors.length > 0 ? colors.join('/') : 'C';
}

function getFrontOracleText(card: RawScryfallCard): string {
  if (Array.isArray(card.card_faces) && card.card_faces.length > 0) {
    return card.card_faces[0]?.oracle_text ?? card.oracle_text ?? '';
  }
  return card.oracle_text ?? '';
}

function getFrontTypeLine(card: RawScryfallCard): string {
  if (Array.isArray(card.card_faces) && card.card_faces.length > 0) {
    return card.card_faces[0]?.type_line ?? card.type_line ?? '';
  }
  return card.type_line ?? '';
}

export function loadCompiledScryfallCandidates(
  cachePath: string = path.join('tests', 'sim', '.cache', 'oracle-cards.jsonl.gz'),
): readonly CompiledCandidate[] {
  if (!fs.existsSync(cachePath)) {
    throw new Error(
      `Missing Scryfall oracle cache at "${cachePath}". Run "npm run sync:mtg-data" first.`,
    );
  }

  const raw = zlib.gunzipSync(fs.readFileSync(cachePath)).toString('utf8');
  const lines = raw.split(/\r?\n/);
  const seen = new Set<string>();
  const candidates: CompiledCandidate[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let card: RawScryfallCard;
    try {
      card = JSON.parse(trimmed) as RawScryfallCard;
    } catch {
      continue;
    }

    if (!card.name || seen.has(card.name)) continue;
    if (card.layout && NON_PLAYABLE_LAYOUTS.has(card.layout)) continue;
    if (card.set_type === 'funny' || card.set_type === 'memorabilia') continue;

    const frontType = getFrontTypeLine(card);
    if (!frontType || frontType === 'Card' || frontType === 'Card // Card') continue;
    if (/\b(Token|Emblem|Conspiracy|Scheme|Phenomenon|Plane|Vanguard)\b/i.test(frontType)) {
      continue;
    }

    const legalModern = card.legalities?.modern === 'legal';
    const legalCommander = card.legalities?.commander === 'legal';
    if (!legalModern && !legalCommander) continue;

    seen.add(card.name);

    const mapped = mapScryfallCardToDeckEntry(card);
    const base = mapped.base;
    const isLand = base.cardTypes.includes(CardType.Land);
    const isBasicLand =
      base.supertypes.includes(Supertype.Basic) || BASIC_LAND_NAMES.has(card.name);
    const isCreature = base.cardTypes.includes(CardType.Creature);
    const isLegendary = base.supertypes.includes(Supertype.Legendary);
    const abilityCount = base.abilities.length;
    const coverage: 'FULL' | 'PARTIAL' =
      base.compileCoverage === 'FULL' ? 'FULL' : 'PARTIAL';

    const frontText = getFrontOracleText(card);
    const keywordsLower = (card.keywords ?? []).map((k) => k.toLowerCase());

    const partnerWithMatch = frontText.match(/\bPartner with ([^(\n\r]+?)(?:\s*\(|\r|\n|$)/i);
    const partnerWithName = partnerWithMatch?.[1]?.trim();
    const hasChooseBackground =
      /\bChoose a Background\b/i.test(frontText) ||
      keywordsLower.includes('choose a background');
    const isBackground =
      isLegendary &&
      base.cardTypes.includes(CardType.Enchantment) &&
      base.subtypes.some((s) => s.toLowerCase() === 'background');
    const hasFriendsForever =
      /\bFriends forever\b/i.test(frontText) || keywordsLower.includes('friends forever');
    const hasDoctorsCompanion =
      /\bDoctor's companion\b/i.test(frontText) || keywordsLower.includes("doctor's companion");
    const hasGenericPartner =
      !partnerWithName &&
      !hasFriendsForever &&
      !hasDoctorsCompanion &&
      !hasChooseBackground &&
      (keywordsLower.includes('partner') || /^Partner(?:\s*\([^)]*\))?$/im.test(frontText));

    const isTimeLordDoctor =
      isLegendary &&
      isCreature &&
      base.subtypes.some((s) => s.toLowerCase() === 'time') &&
      base.subtypes.some((s) => s.toLowerCase() === 'lord') &&
      base.subtypes.some((s) => s.toLowerCase() === 'doctor') &&
      base.subtypes.length === 3;

    const canBeCommanderText = /\bcan be your commander\b/i.test(frontText);
    const isLegalCommander =
      legalCommander &&
      ((isLegendary && isCreature) || (isLegendary && canBeCommanderText));

    // Keep playable compiled cards:
    // - Non-lands must be FULL (with non-empty abilities or keywords/stats; prefer executable abilities)
    //   OR PARTIAL with >= 1 executable ability.
    //   Skip pure blank vanillas (0 abilities AND 0 keywords) for chaos stress testing unless they are
    //   a specialty Partner/Background commander needed for pairing variety.
    const hasExecutableAbility = abilityCount > 0;
    const isSpecialtyCommanderOrBg =
      isLegalCommander &&
      (hasGenericPartner ||
        Boolean(partnerWithName) ||
        hasChooseBackground ||
        hasFriendsForever ||
        hasDoctorsCompanion ||
        isTimeLordDoctor);
    const passesFilter = isBasicLand
      ? true
      : isLand
        ? hasExecutableAbility
        : hasExecutableAbility || (isSpecialtyCommanderOrBg && (coverage === 'FULL' || base.keywords.length > 0)) || (isBackground && hasExecutableAbility);

    if (!passesFilter) continue;

    candidates.push({
      name: card.name,
      colorIdentity: normalizeColorIdentity(card.color_identity),
      manaValue: Number.isFinite(base.manaValue) ? base.manaValue : 0,
      isLand,
      isBasicLand,
      isCreature,
      isLegendary,
      coverage,
      abilityCount,
      legalModern,
      legalCommander,
      isLegalCommander,
      hasGenericPartner,
      ...(partnerWithName !== undefined ? { partnerWithName } : {}),
      hasChooseBackground,
      isBackground,
      hasFriendsForever,
      hasDoctorsCompanion,
      isTimeLordDoctor,
    });
  }

  return candidates;
}

interface CommanderPairSelection {
  readonly mode: CommanderPairingMode;
  readonly commanders: readonly CompiledCandidate[];
  readonly colors: readonly WubrgColor[];
}

function pickFromBucket(
  pool: readonly CompiledCandidate[],
  count: number,
  alreadyInDeck: Set<string>,
  globalUsed: Set<string>,
  rand: () => number,
  targetFullRatio: number,
): CompiledCandidate[] {
  const freshFull: CompiledCandidate[] = [];
  const freshPartial: CompiledCandidate[] = [];
  const reusedFull: CompiledCandidate[] = [];
  const reusedPartial: CompiledCandidate[] = [];

  for (const c of pool) {
    if (alreadyInDeck.has(c.name)) continue;
    const isFresh = !globalUsed.has(c.name);
    if (isFresh && c.coverage === 'FULL') freshFull.push(c);
    else if (isFresh) freshPartial.push(c);
    else if (c.coverage === 'FULL') reusedFull.push(c);
    else reusedPartial.push(c);
  }

  shuffleInPlace(freshFull, rand);
  shuffleInPlace(freshPartial, rand);
  shuffleInPlace(reusedFull, rand);
  shuffleInPlace(reusedPartial, rand);

  const wantFull = Math.round(count * targetFullRatio);
  const wantPartial = count - wantFull;

  const picked: CompiledCandidate[] = [];
  const takeFrom = (src: CompiledCandidate[], limit: number): void => {
    while (picked.length < count && limit > 0 && src.length > 0) {
      const next = src.pop()!;
      if (alreadyInDeck.has(next.name)) continue;
      alreadyInDeck.add(next.name);
      globalUsed.add(next.name);
      picked.push(next);
      limit -= 1;
    }
  };

  // Fill desired FULL/PARTIAL split from fresh cards first, then spill over to fresh other tier, then reused
  takeFrom(freshFull, wantFull);
  takeFrom(freshPartial, wantPartial);
  takeFrom(freshFull, count - picked.length);
  takeFrom(freshPartial, count - picked.length);
  takeFrom(reusedFull, count - picked.length);
  takeFrom(reusedPartial, count - picked.length);

  return picked;
}

function buildManaBase(params: {
  readonly targetLands: number;
  readonly colors: readonly WubrgColor[];
  readonly nonBasicPool: readonly CompiledCandidate[];
  readonly singleton: boolean;
  readonly alreadyInDeck: Set<string>;
  readonly globalUsed: Set<string>;
  readonly rand: () => number;
}): { readonly entries: readonly { readonly qty: number; readonly name: string }[]; readonly fullCount: number; readonly partialCount: number } {
  const { targetLands, colors, nonBasicPool, singleton, alreadyInDeck, globalUsed, rand } = params;
  const colorSet = new Set<WubrgColor>(colors);

  const eligibleNonBasics = nonBasicPool.filter(
    (c) =>
      c.isLand &&
      !c.isBasicLand &&
      c.abilityCount > 0 &&
      isColorSubset(c.colorIdentity, colorSet) &&
      !alreadyInDeck.has(c.name),
  );

  // Prefer multi-color / utility lands that match at least 1 of our colors
  const freshNb = eligibleNonBasics.filter((c) => !globalUsed.has(c.name));
  const reusedNb = eligibleNonBasics.filter((c) => globalUsed.has(c.name));
  shuffleInPlace(freshNb, rand);
  shuffleInPlace(reusedNb, rand);

  const maxNonBasicSlots = singleton ? Math.min(12, Math.floor(targetLands * 0.35)) : Math.min(8, Math.floor(targetLands * 0.35));
  const entries: { qty: number; name: string }[] = [];
  let landSlotsUsed = 0;
  let fullCount = 0;
  let partialCount = 0;

  for (const nb of [...freshNb, ...reusedNb]) {
    if (landSlotsUsed >= maxNonBasicSlots) break;
    if (alreadyInDeck.has(nb.name)) continue;
    const qty = singleton ? 1 : Math.min(2, maxNonBasicSlots - landSlotsUsed);
    alreadyInDeck.add(nb.name);
    globalUsed.add(nb.name);
    entries.push({ qty, name: nb.name });
    landSlotsUsed += qty;
    if (nb.coverage === 'FULL') fullCount += qty;
    else partialCount += qty;
  }

  const remainingBasics = targetLands - landSlotsUsed;
  const basicNames =
    colors.length > 0 ? colors.map((c) => BASIC_LAND_BY_COLOR[c]) : ['Wastes'];
  const basicCounts = new Map<string, number>();
  for (let i = 0; i < remainingBasics; i += 1) {
    const bName = basicNames[i % basicNames.length]!;
    basicCounts.set(bName, (basicCounts.get(bName) ?? 0) + 1);
  }
  for (const [bName, qty] of basicCounts.entries()) {
    entries.push({ qty, name: bName });
  }

  return { entries, fullCount, partialCount };
}

function buildCurvedNonLands(params: {
  readonly targetSlots: number;
  readonly colors: readonly WubrgColor[];
  readonly candidatePool: readonly CompiledCandidate[];
  readonly alreadyInDeck: Set<string>;
  readonly globalUsed: Set<string>;
  readonly rand: () => number;
}): {
  readonly picked: readonly CompiledCandidate[];
  readonly fullCount: number;
  readonly partialCount: number;
} {
  const { targetSlots, colors, candidatePool, alreadyInDeck, globalUsed, rand } = params;
  const colorSet = new Set<WubrgColor>(colors);

  // Playable non-land cards matching color identity & reasonable MV (<= 7)
  const eligible = candidatePool.filter(
    (c) =>
      !c.isLand &&
      c.abilityCount > 0 &&
      c.manaValue <= 7 &&
      isColorSubset(c.colorIdentity, colorSet),
  );

  // Split by curve buckets: low (0-2), mid (3-4), high (5-7)
  // Also strongly prefer colored cards matching the deck's colors over colorless artifacts so colors shine
  const lowPool = eligible.filter((c) => c.manaValue <= 2);
  const midPool = eligible.filter((c) => c.manaValue >= 3 && c.manaValue <= 4);
  const highPool = eligible.filter((c) => c.manaValue >= 5);

  const wantLow = Math.round(targetSlots * 0.42);
  const wantMid = Math.round(targetSlots * 0.40);
  const wantHigh = targetSlots - wantLow - wantMid;

  const picked: CompiledCandidate[] = [];
  picked.push(...pickFromBucket(lowPool, wantLow, alreadyInDeck, globalUsed, rand, 0.7));
  picked.push(...pickFromBucket(midPool, wantMid, alreadyInDeck, globalUsed, rand, 0.65));
  picked.push(...pickFromBucket(highPool, wantHigh, alreadyInDeck, globalUsed, rand, 0.65));

  if (picked.length < targetSlots) {
    picked.push(
      ...pickFromBucket(eligible, targetSlots - picked.length, alreadyInDeck, globalUsed, rand, 0.65),
    );
  }

  // Fallback if an unusually tiny color bucket didn't reach targetSlots (allow MV > 7)
  if (picked.length < targetSlots) {
    const extended = candidatePool.filter(
      (c) => !c.isLand && c.abilityCount > 0 && isColorSubset(c.colorIdentity, colorSet),
    );
    picked.push(
      ...pickFromBucket(extended, targetSlots - picked.length, alreadyInDeck, globalUsed, rand, 0.65),
    );
  }

  const fullCount = picked.filter((c) => c.coverage === 'FULL').length;
  const partialCount = picked.length - fullCount;
  return { picked, fullCount, partialCount };
}

function selectCommanderPlan(
  count100: number,
  candidates: readonly CompiledCandidate[],
  rand: () => number,
): readonly CommanderPairSelection[] {
  const byName = new Map<string, CompiledCandidate>();
  for (const c of candidates) byName.set(c.name.toLowerCase(), c);

  const usedCommanders = new Set<string>();
  const usedColorKeys = new Set<string>();
  const selections: CommanderPairSelection[] = [];

  const partnerPool = shuffleInPlace(
    candidates.filter((c) => c.isLegalCommander && c.hasGenericPartner),
    rand,
  );
  const chooseBgPool = shuffleInPlace(
    candidates.filter((c) => c.isLegalCommander && c.hasChooseBackground),
    rand,
  );
  const backgroundPool = shuffleInPlace(
    candidates.filter((c) => c.legalCommander && c.isBackground),
    rand,
  );
  const friendsPool = shuffleInPlace(
    candidates.filter((c) => c.isLegalCommander && c.hasFriendsForever),
    rand,
  );
  const doctorPool = shuffleInPlace(
    candidates.filter((c) => c.isLegalCommander && c.isTimeLordDoctor),
    rand,
  );
  const companionPool = shuffleInPlace(
    candidates.filter((c) => c.isLegalCommander && c.hasDoctorsCompanion),
    rand,
  );
  const partnerWithPairs: [CompiledCandidate, CompiledCandidate][] = [];
  const seenPwPair = new Set<string>();
  for (const c of candidates) {
    if (!c.isLegalCommander || !c.partnerWithName) continue;
    const mate = byName.get(c.partnerWithName.toLowerCase());
    if (!mate || !mate.isLegalCommander || mate.name === c.name) continue;
    const pairKey = [c.name, mate.name].sort().join('||');
    if (seenPwPair.has(pairKey)) continue;
    seenPwPair.add(pairKey);
    partnerWithPairs.push([c, mate]);
  }
  shuffleInPlace(partnerWithPairs, rand);

  const singlePool23 = shuffleInPlace(
    candidates.filter(
      (c) =>
        c.isLegalCommander &&
        !c.hasGenericPartner &&
        !c.hasChooseBackground &&
        !c.partnerWithName &&
        c.colorIdentity.length >= 2 &&
        c.colorIdentity.length <= 3,
    ),
    rand,
  );

  // Target pairing schedule for up to 10 Commander decks:
  // 2x generic Partner, 2x Choose a Background + Background, 1x Partner With / Friends Forever / Doctor+Companion, rest 2-3 color singles
  const desiredModes: CommanderPairingMode[] = [];
  for (let i = 0; i < count100; i += 1) {
    if (i === 0 || i === 1) desiredModes.push('PARTNER');
    else if (i === 2 || i === 3) desiredModes.push('BACKGROUND');
    else if (i === 4) desiredModes.push('PARTNER_WITH');
    else if (i === 5 && count100 >= 10) desiredModes.push('DOCTOR_COMPANION');
    else desiredModes.push('SINGLE');
  }

  const tryPickPartner = (): CommanderPairSelection | null => {
    for (let i = 0; i < partnerPool.length; i += 1) {
      const a = partnerPool[i]!;
      if (usedCommanders.has(a.name)) continue;
      for (let j = i + 1; j < partnerPool.length; j += 1) {
        const b = partnerPool[j]!;
        if (usedCommanders.has(b.name)) continue;
        const colors = unionColorIdentity(a.colorIdentity, b.colorIdentity);
        if (colors.length < 2 || colors.length > 3) continue;
        const key = colors.join('');
        if (usedColorKeys.has(key) && usedColorKeys.size < 16) continue;
        usedCommanders.add(a.name);
        usedCommanders.add(b.name);
        usedColorKeys.add(key);
        return { mode: 'PARTNER', commanders: [a, b], colors };
      }
    }
    return null;
  };

  const tryPickBackground = (): CommanderPairSelection | null => {
    for (const cmd of chooseBgPool) {
      if (usedCommanders.has(cmd.name)) continue;
      for (const bg of backgroundPool) {
        if (usedCommanders.has(bg.name)) continue;
        const colors = unionColorIdentity(cmd.colorIdentity, bg.colorIdentity);
        if (colors.length < 2 || colors.length > 3) continue;
        const key = colors.join('');
        if (usedColorKeys.has(key) && usedColorKeys.size < 16) continue;
        usedCommanders.add(cmd.name);
        usedCommanders.add(bg.name);
        usedColorKeys.add(key);
        return { mode: 'BACKGROUND', commanders: [cmd, bg], colors };
      }
    }
    return null;
  };

  const tryPickPartnerWith = (): CommanderPairSelection | null => {
    for (const [a, b] of partnerWithPairs) {
      if (usedCommanders.has(a.name) || usedCommanders.has(b.name)) continue;
      const colors = unionColorIdentity(a.colorIdentity, b.colorIdentity);
      if (colors.length < 2 || colors.length > 4) continue;
      usedCommanders.add(a.name);
      usedCommanders.add(b.name);
      usedColorKeys.add(colors.join(''));
      return { mode: 'PARTNER_WITH', commanders: [a, b], colors };
    }
    // Fallback to Friends Forever if no compiled Partner With pair matched
    for (let i = 0; i < friendsPool.length; i += 1) {
      const a = friendsPool[i]!;
      if (usedCommanders.has(a.name)) continue;
      for (let j = i + 1; j < friendsPool.length; j += 1) {
        const b = friendsPool[j]!;
        if (usedCommanders.has(b.name)) continue;
        const colors = unionColorIdentity(a.colorIdentity, b.colorIdentity);
        if (colors.length < 2 || colors.length > 4) continue;
        usedCommanders.add(a.name);
        usedCommanders.add(b.name);
        usedColorKeys.add(colors.join(''));
        return { mode: 'FRIENDS_FOREVER', commanders: [a, b], colors };
      }
    }
    return null;
  };

  const tryPickDoctorCompanion = (): CommanderPairSelection | null => {
    for (const doc of doctorPool) {
      if (usedCommanders.has(doc.name)) continue;
      for (const comp of companionPool) {
        if (usedCommanders.has(comp.name)) continue;
        const colors = unionColorIdentity(doc.colorIdentity, comp.colorIdentity);
        if (colors.length < 2 || colors.length > 4) continue;
        usedCommanders.add(doc.name);
        usedCommanders.add(comp.name);
        usedColorKeys.add(colors.join(''));
        return { mode: 'DOCTOR_COMPANION', commanders: [doc, comp], colors };
      }
    }
    return null;
  };

  const tryPickSingle = (): CommanderPairSelection | null => {
    // Prefer FULL-compiled legendary creatures with unused 2-3 color identity first
    const ordered = [
      ...singlePool23.filter((c) => c.coverage === 'FULL'),
      ...singlePool23.filter((c) => c.coverage === 'PARTIAL'),
    ];
    for (const cmd of ordered) {
      if (usedCommanders.has(cmd.name)) continue;
      const key = cmd.colorIdentity.join('');
      if (usedColorKeys.has(key) && usedColorKeys.size < 16) continue;
      usedCommanders.add(cmd.name);
      usedColorKeys.add(key);
      return { mode: 'SINGLE', commanders: [cmd], colors: cmd.colorIdentity };
    }
    for (const cmd of ordered) {
      if (usedCommanders.has(cmd.name)) continue;
      usedCommanders.add(cmd.name);
      return { mode: 'SINGLE', commanders: [cmd], colors: cmd.colorIdentity };
    }
    return null;
  };

  for (const mode of desiredModes) {
    let picked: CommanderPairSelection | null = null;
    if (mode === 'PARTNER') picked = tryPickPartner() ?? tryPickSingle();
    else if (mode === 'BACKGROUND') picked = tryPickBackground() ?? tryPickSingle();
    else if (mode === 'PARTNER_WITH') picked = tryPickPartnerWith() ?? tryPickPartner() ?? tryPickSingle();
    else if (mode === 'DOCTOR_COMPANION') picked = tryPickDoctorCompanion() ?? tryPickBackground() ?? tryPickSingle();
    else picked = tryPickSingle();

    if (picked) selections.push(picked);
  }

  return selections;
}

export function generateChaosDeckBatch(options: GenChaosDecksOptions = {}): ChaosBatchResult {
  const seed = options.seed ?? ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  const count60 = options.count60 ?? 10;
  const count100 = options.count100 ?? 10;
  const outputDir = options.outputDir ?? path.join('tests', 'sim', '.cache', 'chaos-decks');
  const cachePath = options.cachePath ?? path.join('tests', 'sim', '.cache', 'oracle-cards.jsonl.gz');

  const rand = createMulberry32(seed);
  const allCandidates = loadCompiledScryfallCandidates(cachePath);
  fs.mkdirSync(outputDir, { recursive: true });

  const modernPool = allCandidates.filter((c) => c.legalModern);
  const commanderPool = allCandidates.filter((c) => c.legalCommander);

  const globalUsedNonLands = new Set<string>();
  const globalUsedLands = new Set<string>();
  const uniqueNonLandByName = new Map<string, 'FULL' | 'PARTIAL'>();
  const decks: GeneratedDeckSummary[] = [];

  // 1. Generate 60-card Modern chaos decks across diverse 2-3 color identities
  const modernColorChoices: (readonly WubrgColor[])[] = [
    ...shuffleInPlace([...TWO_COLOR_IDENTITIES], rand).slice(0, Math.ceil(count60 * 0.6)),
    ...shuffleInPlace([...THREE_COLOR_IDENTITIES], rand).slice(0, Math.floor(count60 * 0.4)),
  ];
  shuffleInPlace(modernColorChoices, rand);

  for (let i = 0; i < count60; i += 1) {
    const colors = modernColorChoices[i % modernColorChoices.length]!;
    const alreadyInDeck = new Set<string>();

    const nonLands = buildCurvedNonLands({
      targetSlots: 36,
      colors,
      candidatePool: modernPool,
      alreadyInDeck,
      globalUsed: globalUsedNonLands,
      rand,
    });

    const manaBase = buildManaBase({
      targetLands: 24,
      colors,
      nonBasicPool: modernPool,
      singleton: false,
      alreadyInDeck,
      globalUsed: globalUsedLands,
      rand,
    });

    for (const c of nonLands.picked) {
      uniqueNonLandByName.set(c.name, c.coverage);
    }

    const numStr = String(i + 1).padStart(2, '0');
    const fileName = `gen-chaos-60-${numStr}.txt`;
    const filePath = path.join(outputDir, fileName);

    const lines: string[] = [
      `// Chaos 60-Card Modern List #${numStr} | Seed: ${seed} | Colors: ${formatColorsLabel(colors)} | Lands: 24 | Non-Lands: ${nonLands.picked.length} (FULL: ${nonLands.fullCount}, PARTIAL: ${nonLands.partialCount})`,
      '// Deck',
      ...nonLands.picked.map((c) => `1 ${c.name}`),
      ...manaBase.entries.map((e) => `${e.qty} ${e.name}`),
    ];
    const content = lines.join('\n') + '\n';

    const parsed = parseDecklistText(content, 'MODERN');
    const validation = validateParsedDeck(parsed, 'MODERN');
    if (!validation.valid) {
      throw new Error(`Generated invalid 60-card deck ${fileName}: ${validation.errors.join('; ')}`);
    }

    fs.writeFileSync(filePath, content, 'utf8');
    decks.push({
      fileName,
      filePath,
      format: 'modern',
      colors,
      commanders: [],
      totalCards: validation.counts.total,
      landCount: 24,
      nonLandCount: nonLands.picked.length,
      fullCount: nonLands.fullCount,
      partialCount: nonLands.partialCount,
      uniqueNonLandNames: nonLands.picked.map((c) => c.name),
    });
  }

  // 2. Generate 100-card Singleton Commander chaos decks (including Partner, Partner With, Background, Doctor+Companion!)
  const commanderPlans = selectCommanderPlan(count100, commanderPool, rand);
  for (let i = 0; i < commanderPlans.length; i += 1) {
    const plan = commanderPlans[i]!;
    const alreadyInDeck = new Set<string>();
    for (const cmd of plan.commanders) {
      alreadyInDeck.add(cmd.name);
      globalUsedNonLands.add(cmd.name);
      uniqueNonLandByName.set(cmd.name, cmd.coverage);
    }

    const landTarget = 36;
    const libraryTarget = 100 - plan.commanders.length;
    const nonLandTarget = libraryTarget - landTarget;

    const nonLands = buildCurvedNonLands({
      targetSlots: nonLandTarget,
      colors: plan.colors,
      candidatePool: commanderPool,
      alreadyInDeck,
      globalUsed: globalUsedNonLands,
      rand,
    });

    const manaBase = buildManaBase({
      targetLands: landTarget,
      colors: plan.colors,
      nonBasicPool: commanderPool,
      singleton: true,
      alreadyInDeck,
      globalUsed: globalUsedLands,
      rand,
    });

    for (const c of nonLands.picked) {
      uniqueNonLandByName.set(c.name, c.coverage);
    }

    const cmdFull = plan.commanders.filter((c) => c.coverage === 'FULL').length;
    const totalFull = nonLands.fullCount + cmdFull;
    const totalPartial = nonLands.partialCount + (plan.commanders.length - cmdFull);

    const numStr = String(i + 1).padStart(2, '0');
    const fileName = `gen-chaos-100-${numStr}.txt`;
    const filePath = path.join(outputDir, fileName);

    // Note: keep top comment line free of "commander"/"sideboard" keywords before explicit section headers
    const lines: string[] = [
      `// Chaos 100-Card Singleton List #${numStr} | Seed: ${seed} | Identity: ${formatColorsLabel(plan.colors)} | Pairing: ${plan.mode} | Lands: ${landTarget} | Non-Lands: ${nonLands.picked.length + plan.commanders.length} (FULL: ${totalFull}, PARTIAL: ${totalPartial})`,
      '// Commander',
      ...plan.commanders.map((c) => `1 ${c.name}`),
      '// Deck',
      ...nonLands.picked.map((c) => `1 ${c.name}`),
      ...manaBase.entries.map((e) => `${e.qty} ${e.name}`),
    ];
    const content = lines.join('\n') + '\n';

    const parsed = parseDecklistText(content, 'EDH4');
    const validation = validateParsedDeck(parsed, 'EDH4');
    if (!validation.valid) {
      throw new Error(`Generated invalid 100-card deck ${fileName}: ${validation.errors.join('; ')}`);
    }

    fs.writeFileSync(filePath, content, 'utf8');
    decks.push({
      fileName,
      filePath,
      format: 'commander',
      colors: plan.colors,
      pairingMode: plan.mode,
      commanders: plan.commanders.map((c) => c.name),
      totalCards: validation.counts.total,
      landCount: landTarget,
      nonLandCount: nonLands.picked.length + plan.commanders.length,
      fullCount: totalFull,
      partialCount: totalPartial,
      uniqueNonLandNames: [...plan.commanders.map((c) => c.name), ...nonLands.picked.map((c) => c.name)],
    });
  }

  let totalUniqueFullCards = 0;
  let totalUniquePartialCards = 0;
  for (const cov of uniqueNonLandByName.values()) {
    if (cov === 'FULL') totalUniqueFullCards += 1;
    else totalUniquePartialCards += 1;
  }

  const nonLandPool = allCandidates.filter((c) => !c.isLand && c.abilityCount > 0);
  const totalPoolFull = nonLandPool.filter((c) => c.coverage === 'FULL').length;
  const totalPoolPartial = nonLandPool.length - totalPoolFull;

  const result: ChaosBatchResult = {
    seed,
    outputDir,
    decks,
    totalUniqueNonLandCards: uniqueNonLandByName.size,
    totalUniqueFullCards,
    totalUniquePartialCards,
    totalPoolSize: nonLandPool.length,
    totalPoolFull,
    totalPoolPartial,
  };

  if (!options.quiet) {
    printBatchSummary(result);
  }

  return result;
}

function printBatchSummary(res: ChaosBatchResult): void {
  console.log(`\n=== CHAOS DECK GENERATOR SUMMARY (seed=${res.seed}) ===`);
  console.log(`Output Directory : ${res.outputDir}`);
  console.log(
    `Compiled Pool    : ${res.totalPoolSize} playable non-land cards (${res.totalPoolFull} FULL, ${res.totalPoolPartial} PARTIAL w/ >=1 ability)`,
  );
  console.log(
    `Unique Coverage  : ${res.totalUniqueNonLandCards} unique non-land cards across ${res.decks.length} decks (${res.totalUniqueFullCards} FULL [${((res.totalUniqueFullCards / Math.max(1, res.totalUniqueNonLandCards)) * 100).toFixed(1)}%], ${res.totalUniquePartialCards} PARTIAL [${((res.totalUniquePartialCards / Math.max(1, res.totalUniqueNonLandCards)) * 100).toFixed(1)}%])`,
  );
  console.log('');
  console.log(
    'File                  | Format    | Colors | Mode / Lead(s)                                   | Cards | FULL | PARTIAL',
  );
  console.log(
    '----------------------|-----------|--------|--------------------------------------------------|-------|------|--------',
  );
  for (const d of res.decks) {
    const lead =
      d.format === 'commander'
        ? `[${d.pairingMode}] ${d.commanders.join(' + ')}`
        : `60-card (${d.landCount} lands)`;
    console.log(
      `${d.fileName.padEnd(21)} | ${d.format.padEnd(9)} | ${formatColorsLabel(d.colors).padEnd(6)} | ${lead.slice(0, 48).padEnd(48)} | ${String(d.totalCards).padStart(5)} | ${String(d.fullCount).padStart(4)} | ${String(d.partialCount).padStart(7)}`,
    );
  }
  console.log('');
  console.log('Example auditor runs using the generated multi-deck pool:');
  console.log(
    `  npx tsx tests/sim/auditor/autoLoop.ts --format=modern --games=20 --bo3 --bot=mixed --check=all --deck=${res.outputDir}`,
  );
  console.log(
    `  npx tsx tests/sim/auditor/autoLoop.ts --format=commander --games=10 --bot=mixed --check=all --deck=${res.outputDir}`,
  );
}

function parseCliArgs(argv: readonly string[]): GenChaosDecksOptions {
  let seed: number | undefined;
  let count60 = 10;
  let count100 = 10;
  let outputDir: string | undefined;
  let cachePath: string | undefined;

  for (const arg of argv) {
    if (arg.startsWith('--seed=')) {
      const n = Number.parseInt(arg.slice('--seed='.length), 10);
      if (Number.isInteger(n)) seed = n;
    } else if (arg.startsWith('--count60=')) {
      const n = Number.parseInt(arg.slice('--count60='.length), 10);
      if (Number.isInteger(n) && n >= 0) count60 = n;
    } else if (arg.startsWith('--count100=')) {
      const n = Number.parseInt(arg.slice('--count100='.length), 10);
      if (Number.isInteger(n) && n >= 0) count100 = n;
    } else if (arg.startsWith('--out=')) {
      outputDir = arg.slice('--out='.length).trim() || undefined;
    } else if (arg.startsWith('--cache=')) {
      cachePath = arg.slice('--cache='.length).trim() || undefined;
    }
  }

  return {
    ...(seed !== undefined ? { seed } : {}),
    count60,
    count100,
    ...(outputDir !== undefined ? { outputDir } : {}),
    ...(cachePath !== undefined ? { cachePath } : {}),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  generateChaosDeckBatch(parseCliArgs(process.argv.slice(2)));
}
