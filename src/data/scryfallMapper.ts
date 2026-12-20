/**
 * Commander Tabletop Simulator — Scryfall Card JSON to Engine Primitives Mapper
 *
 * Architecture Boundary (/src/data): Pure deterministic mapping from Scryfall
 * oracle-card JSON objects into strict engine `CardCharacteristics` (+ `backFace`
 * for DFCs/MDFCs). Zero DOM/UI/Node imports.
 */

import { getManaValue, parseManaCost } from '../engine/mana';
import {
  AbilityKind,
  CardType,
  Color,
  CostComponentKind,
  Keyword,
  ManaType,
  Supertype,
  type Ability,
  type CardCharacteristics,
  type ManaAbility,
} from '../engine/types';
import { compileOracleText } from './oracleCompiler';

export interface ScryfallFaceInput {
  readonly name?: string;
  readonly mana_cost?: string;
  readonly type_line?: string;
  readonly oracle_text?: string;
  readonly colors?: readonly string[];
  readonly color_indicator?: readonly string[];
  readonly power?: string;
  readonly toughness?: string;
  readonly loyalty?: string;
  readonly defense?: string;
}

export interface ScryfallCardInput {
  readonly oracle_id?: string;
  readonly name: string;
  readonly mana_cost?: string;
  readonly cmc?: number;
  readonly type_line?: string;
  readonly oracle_text?: string;
  readonly colors?: readonly string[];
  readonly color_identity?: readonly string[];
  readonly power?: string;
  readonly toughness?: string;
  readonly loyalty?: string;
  readonly defense?: string;
  readonly keywords?: readonly string[];
  readonly card_faces?: readonly ScryfallFaceInput[];
}

const COLOR_MAP: Readonly<Record<string, Color>> = {
  W: Color.White,
  U: Color.Blue,
  B: Color.Black,
  R: Color.Red,
  G: Color.Green,
};

const SUPERTYPE_MAP: Readonly<Record<string, Supertype>> = {
  basic: Supertype.Basic,
  legendary: Supertype.Legendary,
  snow: Supertype.Snow,
  world: Supertype.World,
};

const CARD_TYPE_MAP: Readonly<Record<string, CardType>> = {
  artifact: CardType.Artifact,
  battle: CardType.Battle,
  creature: CardType.Creature,
  enchantment: CardType.Enchantment,
  instant: CardType.Instant,
  kindred: CardType.Kindred,
  tribal: CardType.Kindred,
  land: CardType.Land,
  planeswalker: CardType.Planeswalker,
  sorcery: CardType.Sorcery,
};

const KEYWORD_MAP: Readonly<Record<string, Keyword>> = {
  flying: Keyword.Flying,
  'first strike': Keyword.FirstStrike,
  'double strike': Keyword.DoubleStrike,
  deathtouch: Keyword.Deathtouch,
  haste: Keyword.Haste,
  hexproof: Keyword.Hexproof,
  indestructible: Keyword.Indestructible,
  lifelink: Keyword.Lifelink,
  menace: Keyword.Menace,
  reach: Keyword.Reach,
  trample: Keyword.Trample,
  vigilance: Keyword.Vigilance,
  flash: Keyword.Flash,
  defender: Keyword.Defender,
  shroud: Keyword.Shroud,
  ward: Keyword.Ward,
  protection: Keyword.Protection,
  'read ahead': Keyword.ReadAhead,
};

const BASIC_SUBTYPE_TO_MANA: Readonly<Record<string, ManaType>> = {
  plains: ManaType.White,
  island: ManaType.Blue,
  swamp: ManaType.Black,
  mountain: ManaType.Red,
  forest: ManaType.Green,
};

function parseColors(raw?: readonly string[]): readonly Color[] {
  if (!raw || raw.length === 0) return [];
  const out: Color[] = [];
  for (const c of raw) {
    const mapped = COLOR_MAP[c.toUpperCase()];
    if (mapped && !out.includes(mapped)) out.push(mapped);
  }
  return out;
}

function parseTypeLine(typeLine?: string): {
  readonly supertypes: readonly Supertype[];
  readonly cardTypes: readonly CardType[];
  readonly subtypes: readonly string[];
} {
  if (!typeLine) {
    return { supertypes: [], cardTypes: [CardType.Creature], subtypes: [] };
  }
  const [leftPart = '', rightPart = ''] = typeLine.split(/[—–]/);
  const supertypes: Supertype[] = [];
  const cardTypes: CardType[] = [];

  for (const token of leftPart.trim().split(/\s+/).filter(Boolean)) {
    const lower = token.toLowerCase();
    const st = SUPERTYPE_MAP[lower];
    if (st && !supertypes.includes(st)) {
      supertypes.push(st);
      continue;
    }
    const ct = CARD_TYPE_MAP[lower];
    if (ct && !cardTypes.includes(ct)) {
      cardTypes.push(ct);
    }
  }

  const subtypes = rightPart
    .trim()
    .split(/\s+/)
    .filter((s) => s.length > 0);

  return {
    supertypes,
    cardTypes: cardTypes.length > 0 ? cardTypes : [CardType.Artifact],
    subtypes,
  };
}

function parseStat(raw?: string): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isFinite(parsed)) return parsed;
  if (raw.includes('*')) return 0;
  return null;
}

function parseKeywords(raw?: readonly string[], oracleText?: string): readonly Keyword[] {
  const out: Keyword[] = [];
  for (const kw of raw ?? []) {
    const mapped = KEYWORD_MAP[kw.trim().toLowerCase()];
    if (mapped && !out.includes(mapped)) {
      out.push(mapped);
    }
  }
  if (out.length === 0 && oracleText) {
    const lower = oracleText.toLowerCase();
    for (const [k, v] of Object.entries(KEYWORD_MAP)) {
      if (new RegExp(`(?:^|[\\n,.]\\s*)${k}(?:$|[\\n,.])`).test(lower) && !out.includes(v)) {
        out.push(v);
      }
    }
  }
  return out;
}

function safeParseManaCost(manaCostStr?: string) {
  if (!manaCostStr || manaCostStr.trim().length === 0) return null;
  // Normalize hybrid/phyrexian symbols like {W/U} or {2/W} or {W/P} into a valid ManaCost symbol
  const normalized = manaCostStr
    .replace(/\{([WUBRGC])\/P\}/gi, '{$1}')
    .replace(/\{2\/([WUBRGC])\}/gi, '{$1}')
    .replace(/\{([WUBRGC])\/[WUBRGC]\}/gi, '{$1}');
  try {
    return parseManaCost(normalized);
  } catch {
    return null;
  }
}

function buildLandManaAbilities(
  name: string,
  subtypes: readonly string[],
  oracleText: string,
): readonly ManaAbility[] {
  const abilities: ManaAbility[] = [];
  const addedTypes = new Set<ManaType>();

  for (const st of subtypes) {
    const mt = BASIC_SUBTYPE_TO_MANA[st.toLowerCase()];
    if (mt && !addedTypes.has(mt)) {
      addedTypes.add(mt);
      abilities.push({
        id: `mana_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${mt.toLowerCase()}`,
        kind: AbilityKind.Mana,
        text: `{T}: Add {${mt}}.`,
        costs: [{ kind: CostComponentKind.TapSource }],
        produces: { [mt]: 1 },
      });
    }
  }

  // Parse explicit "{T}: Add ..." lines for nonbasic lands
  if (abilities.length === 0) {
    const lower = oracleText.toLowerCase();
    if (/\{t\}:[^.\n]*add\b[^.\n]*mana of any (?:one )?color/.test(lower)) {
      const qtyMatch = lower.match(/add\s+(two|three|four)\s+mana of any/);
      const qty =
        qtyMatch?.[1] === 'four'
          ? 4
          : qtyMatch?.[1] === 'three'
            ? 3
            : qtyMatch?.[1] === 'two'
              ? 2
              : 1;
      const isCmdId = /in your commander'?s color identity/.test(lower);
      abilities.push({
        id: 'mana_any_color',
        kind: AbilityKind.Mana,
        text: isCmdId
          ? `{T}: Add ${qty} mana of any color in your commander's color identity.`
          : `{T}: Add ${qty} mana of any color.`,
        costs: [{ kind: CostComponentKind.TapSource }],
        produces: {},
        canProduceAnyColor: true,
        anyColorAmount: qty,
        ...(isCmdId
          ? { restrictToCommanderIdentity: true }
          : {
              allowedManaTypes: [
                ManaType.White,
                ManaType.Blue,
                ManaType.Black,
                ManaType.Red,
                ManaType.Green,
              ],
            }),
      });
    } else {
      const symbolMatches = oracleText.match(/\{T\}:[^.\n]*Add\s+((?:\{[WUBRGC]\}(?:\s+or\s+)?)+)/i);
      if (symbolMatches?.[1]) {
        const syms = [...symbolMatches[1].matchAll(/\{([WUBRGC])\}/gi)].map((m) =>
          m[1]!.toUpperCase(),
        );
        const symToMana: Record<string, ManaType> = {
          W: ManaType.White,
          U: ManaType.Blue,
          B: ManaType.Black,
          R: ManaType.Red,
          G: ManaType.Green,
          C: ManaType.Colorless,
        };
        for (const s of new Set(syms)) {
          const mt = symToMana[s];
          if (mt) {
            abilities.push({
              id: `mana_parsed_${mt.toLowerCase()}`,
              kind: AbilityKind.Mana,
              text: `{T}: Add {${s}}.`,
              costs: [{ kind: CostComponentKind.TapSource }],
              produces: { [mt]: 1 },
            });
          }
        }
      }
    }
  }

  return abilities;
}

function mapFace(
  face: ScryfallFaceInput,
  fallbackName: string,
  cmc: number,
  colorIdentity: readonly Color[],
  keywordsRaw?: readonly string[],
): CardCharacteristics {
  const name = face.name?.trim() || fallbackName;
  const oracleText = (face.oracle_text ?? '').trim();
  const { supertypes, cardTypes, subtypes } = parseTypeLine(face.type_line);
  const manaCost = safeParseManaCost(face.mana_cost);
  const colors = parseColors(face.colors?.length ? face.colors : face.color_indicator);
  const keywords = parseKeywords(keywordsRaw, oracleText);

  const compiled = compileOracleText({
    name,
    oracleText,
    cardTypes,
    subtypes,
    keywords,
  });

  const abilities: Ability[] = [...compiled.abilities];
  const hasCompiledMana = abilities.some((a) => a.kind === AbilityKind.Mana);
  if (cardTypes.includes(CardType.Land) && !hasCompiledMana) {
    abilities.push(...buildLandManaAbilities(name, subtypes, oracleText));
  }

  return {
    name,
    manaCost,
    manaValue: manaCost ? getManaValue(manaCost) : Math.max(0, Math.floor(cmc)),
    colors,
    colorIdentity,
    supertypes,
    cardTypes,
    subtypes,
    oracleText,
    abilities,
    keywords,
    power: cardTypes.includes(CardType.Creature) ? (parseStat(face.power) ?? 0) : null,
    toughness: cardTypes.includes(CardType.Creature) ? (parseStat(face.toughness) ?? 0) : null,
    loyalty: cardTypes.includes(CardType.Planeswalker) ? parseStat(face.loyalty) : null,
    defense: cardTypes.includes(CardType.Battle) ? parseStat(face.defense) : null,
    ...(compiled.sagaFinalChapter !== undefined
      ? { sagaFinalChapter: compiled.sagaFinalChapter }
      : {}),
    ...(compiled.cantBlock ? { cantBlock: true } : {}),
    ...(compiled.cantBeBlocked ? { cantBeBlocked: true } : {}),
    ...(compiled.mustAttackIfAble ? { mustAttackIfAble: true } : {}),
    ...(compiled.cantBeCountered ? { cantBeCountered: true } : {}),
    compileCoverage: compiled.compileCoverage,
    ...(compiled.unparsedClauses.length > 0
      ? { unparsedClauses: compiled.unparsedClauses }
      : {}),
  };
}

/**
 * Converts a Scryfall oracle-card JSON payload into strict engine `CardCharacteristics`
 * (plus `backFace` when `card_faces` has 2 faces).
 */
export function mapScryfallCardToDeckEntry(card: ScryfallCardInput): {
  readonly base: CardCharacteristics;
  readonly backFace?: CardCharacteristics;
} {
  const colorIdentity = parseColors(card.color_identity);
  const cmc = typeof card.cmc === 'number' && Number.isFinite(card.cmc) ? card.cmc : 0;

  if (Array.isArray(card.card_faces) && card.card_faces.length >= 2) {
    const front = mapFace(card.card_faces[0]!, card.name, cmc, colorIdentity, card.keywords);
    const back = mapFace(card.card_faces[1]!, card.name, cmc, colorIdentity, card.keywords);
    return { base: front, backFace: back };
  }

  const single = mapFace(
    {
      name: card.name,
      ...(card.mana_cost !== undefined ? { mana_cost: card.mana_cost } : {}),
      ...(card.type_line !== undefined ? { type_line: card.type_line } : {}),
      ...(card.oracle_text !== undefined ? { oracle_text: card.oracle_text } : {}),
      ...(card.colors !== undefined ? { colors: card.colors } : {}),
      ...(card.power !== undefined ? { power: card.power } : {}),
      ...(card.toughness !== undefined ? { toughness: card.toughness } : {}),
      ...(card.loyalty !== undefined ? { loyalty: card.loyalty } : {}),
      ...(card.defense !== undefined ? { defense: card.defense } : {}),
    },
    card.name,
    cmc,
    colorIdentity,
    card.keywords,
  );
  return { base: single };
}
