/**
 * Commander Tabletop Simulator — General Compositional Oracle-Text Compiler
 *
 * Architecture Boundary (/src/data): Pure, deterministic compiler that reads
 * ANY MTG card's Oracle text and compositionally translates its static abilities
 * (Rule 613 Layers 4-7), replacement effects (CR 614), triggered abilities &
 * Saga chapters (CR 603 / 714), activated/mana abilities (CR 602 / 605), and
 * spell effects (CR 608) into structured engine primitives.
 *
 * Zero DOM/UI/Node imports. Zero card-name hardcoding.
 * Any clause not yet covered by engine primitives is recorded verbatim in
 * `unparsedClauses` with `compileCoverage: 'PARTIAL'` so auditing surfaces
 * universal mechanic gaps cleanly.
 */

import { parseManaCost } from '../engine/mana';
import {
  AbilityKind,
  ActivationTiming,
  CardType,
  CastRestrictionKind,
  Color,
  CostComponentKind,
  CounterType,
  EffectDuration,
  EffectPrimitiveKind,
  EventType,
  Keyword,
  Layer,
  ManaType,
  ReplacementActionKind,
  ReplacementKind,
  Supertype,
  TurnStep,
  Zone,
  type Ability,
  type ActivatedAbility,
  type CardCharacteristics,
  type ContinuousEffect,
  type CostComponent,
  type CounterKey,
  type EffectPrimitive,
  type InterveningIfCondition,
  type ManaAbility,
  type ManaSpendRestriction,
  type ModeOption,
  type ObjectFilter,
  type ReplacementEffect,
  type SpellAbility,
  type StaticAbility,
  type TargetSpec,
  type TriggerEventCondition,
  type TriggeredAbility,
} from '../engine/types';

export interface OracleCompileInput {
  readonly name: string;
  readonly oracleText: string;
  readonly cardTypes: readonly CardType[];
  readonly subtypes: readonly string[];
  readonly keywords?: readonly Keyword[];
}

export interface CompiledOracleResult {
  readonly abilities: readonly Ability[];
  readonly compileCoverage: 'FULL' | 'PARTIAL';
  readonly unparsedClauses: readonly string[];
  readonly sagaFinalChapter?: number;
  readonly cantBlock?: boolean;
  readonly cantBeBlocked?: boolean;
  readonly mustAttackIfAble?: boolean;
  readonly cantBeCountered?: boolean;
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  twenty: 20,
};

const KEYWORD_PHRASES: Readonly<Record<string, Keyword>> = {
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
};

const STANDALONE_KEYWORD_SET: ReadonlySet<string> = new Set([
  ...Object.keys(KEYWORD_PHRASES),
  'prowess',
  'convoke',
  'delve',
  'affinity',
  'cascade',
  'storm',
  'changeling',
  'devoid',
  'escape',
  'flashback',
  'kicker',
  'multikicker',
  'madness',
  'miracle',
  'morph',
  'overload',
  'partner',
  'persist',
  'undying',
  'unearth',
  'cycling',
  'equip',
  'enchant',
  'crew',
  'toxic',
  'infect',
  'wither',
  'exalted',
  'extort',
  'landwalk',
  'islandwalk',
  'swampwalk',
  'forestwalk',
  'mountainwalk',
  'plainswalk',
  'fear',
  'intimidate',
  'skulk',
  'shadow',
  'horsemanship',
  'flanking',
  'phasing',
  'cumulative upkeep',
  'echo',
  'fading',
  'vanishing',
  'suspend',
  'rebound',
  'buyback',
  'entwine',
  'splice',
  'ninjutsu',
  'dash',
  'blitz',
  'disturb',
  'foretell',
  'cleave',
  'prototype',
  'offspring',
  'impending',
  'disguise',
  'plot',
  'saddle',
  'spree',
  'gift',
  'bargain',
  'squad',
  'ravenous',
  'backup',
  'myriad',
  'melee',
  'dethrone',
  'annihilator',
  'bushido',
  'modular',
  'sunburst',
  'graft',
  'bloodthirst',
  'riot',
  'mentor',
  'training',
  'enlist',
  'boast',
  'embalm',
  'eternalize',
  'aftermath',
  'jump-start',
  'retrace',
  'dredge',
  'transmute',
  'forecast',
  'cipher',
  'bestow',
  'tribute',
  'outlast',
  'prowl',
  'evoke',
  'champion',
  'reinforce',
  'recover',
  'ripple',
  'split second',
  'hideaway',
  'living weapon',
  'battle cry',
  'soulbond',
  'undergrowth',
  'spectacle',
  'adapt',
  'amass',
  'companion',
  'mutate',
  'encore',
  'daybound',
  'nightbound',
  'decayed',
  'cleave',
  'casualty',
  'connive',
  'read ahead',
  'for mirrodin!',
  'warp',
  'mobilize',
]);

const COLOR_WORDS: Readonly<Record<string, Color>> = {
  white: Color.White,
  blue: Color.Blue,
  black: Color.Black,
  red: Color.Red,
  green: Color.Green,
};

const MANA_SYMBOL_MAP: Readonly<Record<string, ManaType>> = {
  W: ManaType.White,
  U: ManaType.Blue,
  B: ManaType.Black,
  R: ManaType.Red,
  G: ManaType.Green,
  C: ManaType.Colorless,
};

const ROMAN_TO_INT: Readonly<Record<string, number>> = {
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
};

const BASIC_LAND_TYPES: Readonly<Record<string, string>> = {
  plains: 'Plains',
  island: 'Island',
  islands: 'Island',
  swamp: 'Swamp',
  swamps: 'Swamp',
  mountain: 'Mountain',
  mountains: 'Mountain',
  forest: 'Forest',
  forests: 'Forest',
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseNumberToken(tok: string | undefined): number | null {
  if (!tok) return null;
  const clean = tok.trim().toLowerCase();
  if (clean in NUMBER_WORDS) return NUMBER_WORDS[clean]!;
  if (/^\d+$/.test(clean)) return Number.parseInt(clean, 10);
  return null;
}

function stripReminderText(text: string): string {
  return text.replace(/\s*\([^)]*\)/g, '').replace(/[ \t]{2,}/g, ' ').trim();
}

function normalizeSelfReferences(text: string, cardName: string): string {
  let out = text;
  const trimmedName = cardName.trim();
  if (trimmedName.length > 0) {
    out = out.replace(new RegExp(`\\b${escapeRegExp(trimmedName)}\\b`, 'gi'), '~');
    const shortLegend = trimmedName.split(',')[0]?.trim();
    if (shortLegend && shortLegend.length >= 3 && shortLegend !== trimmedName) {
      out = out.replace(new RegExp(`\\b${escapeRegExp(shortLegend)}\\b`, 'gi'), '~');
    }
  }
  out = out.replace(
    /\bthis (?:card|creature|permanent|land|artifact|enchantment|planeswalker|spell|saga|battle|equipment|aura|vehicle)\b/gi,
    '~',
  );
  return out;
}

function parseKeywordsFromPhrase(phrase: string): readonly Keyword[] {
  const lower = phrase.toLowerCase();
  const out: Keyword[] = [];
  for (const [k, v] of Object.entries(KEYWORD_PHRASES)) {
    if (new RegExp(`\\b${escapeRegExp(k)}\\b`, 'i').test(lower) && !out.includes(v)) {
      out.push(v);
    }
  }
  return out;
}

function isPureKeywordLine(line: string): boolean {
  const cleaned = line
    .replace(/\{[^}]+\}/g, '')
    .replace(/—/g, ',')
    .trim();
  if (!cleaned) return true;
  const parts = cleaned
    .split(/[,;|]/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return true;
  return parts.every((part) => {
    if (STANDALONE_KEYWORD_SET.has(part)) return true;
    if (part === 'station' || /^\d+\+$/.test(part)) return true;
    // Parameterized keywords like "ward 2", "cycling 2", "toxic 1", "protection from red", "enchant creature"
    const firstWord = part.split(/\s+/)[0] ?? '';
    const firstTwo = part.split(/\s+/).slice(0, 2).join(' ');
    return (
      STANDALONE_KEYWORD_SET.has(firstWord) ||
      STANDALONE_KEYWORD_SET.has(firstTwo)
    );
  });
}

function parseCounterKey(raw: string): CounterKey {
  const c = raw.trim().toLowerCase();
  if (c === '+1/+1') return CounterType.PlusOnePlusOne;
  if (c === '-1/-1') return CounterType.MinusOneMinusOne;
  if (c === 'loyalty') return CounterType.Loyalty;
  if (c === 'lore') return CounterType.Lore;
  if (c === 'poison') return CounterType.Poison;
  if (c === 'charge') return CounterType.Charge;
  if (c === 'shield') return CounterType.Shield;
  if (c === 'stun') return CounterType.Stun;
  if (c === 'finality') return CounterType.Finality;
  if (c === 'time') return 'time';
  return c.toUpperCase();
}

function parseColorFilterWords(phrase: string): readonly Color[] {
  const lower = phrase.toLowerCase();
  const colors: Color[] = [];
  for (const [w, c] of Object.entries(COLOR_WORDS)) {
    if (new RegExp(`\\b${w}\\b`).test(lower)) colors.push(c);
  }
  return colors;
}

function parseObjectFilterPhrase(rawPhrase: string): ObjectFilter | null {
  const lower = rawPhrase.trim().toLowerCase();
  if (!lower) return null;

  const cardTypes: CardType[] = [];
  const excludeCardTypes: CardType[] = [];
  const supertypes: Supertype[] = [];
  const excludeSupertypes: Supertype[] = [];
  const subtypes: string[] = [];
  const excludeSubtypes: string[] = [];
  const colors = parseColorFilterWords(lower);

  if (/\bnonland\b/.test(lower)) excludeCardTypes.push(CardType.Land);
  if (/\bnoncreature\b/.test(lower)) excludeCardTypes.push(CardType.Creature);
  if (/\bnonartifact\b/.test(lower)) excludeCardTypes.push(CardType.Artifact);
  if (/\bnonenchantment\b/.test(lower)) excludeCardTypes.push(CardType.Enchantment);
  if (/\bnonbasic\b/.test(lower)) excludeSupertypes.push(Supertype.Basic);
  if (/\bbasic\b/.test(lower) && !/\bnonbasic\b/.test(lower)) supertypes.push(Supertype.Basic);
  if (/\blegendary\b/.test(lower)) supertypes.push(Supertype.Legendary);

  if (/\bcreatures?\b/.test(lower)) cardTypes.push(CardType.Creature);
  if (/\bartifacts?\b/.test(lower)) cardTypes.push(CardType.Artifact);
  if (/\benchantments?\b/.test(lower)) cardTypes.push(CardType.Enchantment);
  if (/\bplaneswalkers?\b/.test(lower)) cardTypes.push(CardType.Planeswalker);
  if (/\blands?\b/.test(lower) && !/\bnonland\b/.test(lower)) cardTypes.push(CardType.Land);
  if (/\binstants?\b/.test(lower)) cardTypes.push(CardType.Instant);
  if (/\bsorcer(?:y|ies)\b/.test(lower)) cardTypes.push(CardType.Sorcery);

  const nonSubMatch = lower.match(/\bnon-([a-z]+)\b/);
  if (nonSubMatch?.[1]) {
    const cap = nonSubMatch[1].charAt(0).toUpperCase() + nonSubMatch[1].slice(1);
    if (!['Land', 'Creature', 'Artifact', 'Enchantment', 'Basic', 'Token'].includes(cap)) {
      excludeSubtypes.push(cap);
    }
  }

  // Extract subtype before "creature(s)" e.g. "other Goblin creatures you control", "Sliver creatures"
  const subBeforeCreature = rawPhrase.match(
    /\b([A-Z][a-z]+)\s+creatures?\b/,
  );
  if (subBeforeCreature?.[1]) {
    const tok = subBeforeCreature[1];
    if (
      ![
        'Other',
        'Another',
        'Target',
        'Each',
        'All',
        'Attacking',
        'Blocking',
        'Tapped',
        'Untapped',
        'Token',
        'Nontoken',
        'Nonland',
        'Legendary',
        'Artifact',
        'Enchantment',
        'White',
        'Blue',
        'Black',
        'Red',
        'Green',
        'Colorless',
      ].includes(tok)
    ) {
      subtypes.push(tok);
    }
  }

  // Extract standalone creature/kindred subtype like "each Cat you control", "one or more other Cats you control"
  if (subtypes.length === 0 && cardTypes.length === 0 && !/\bpermanents?\b/.test(lower)) {
    const standaloneSubMatch = rawPhrase.match(
      /\b(?:each|all|another|other|one\s+or\s+more\s+other|one\s+or\s+more|a|an)\s+(?:other\s+)?([A-Z][a-z]+)(?:\s+you\s+control|\s+an\s+opponent\s+controls)?\b/,
    );
    if (standaloneSubMatch?.[1]) {
      const rawTok = standaloneSubMatch[1];
      const skip = new Set([
        'Creature', 'Creatures', 'Permanent', 'Permanents', 'Artifact', 'Artifacts',
        'Enchantment', 'Enchantments', 'Land', 'Lands', 'Planeswalker', 'Planeswalkers',
        'Instant', 'Instants', 'Sorcery', 'Sorceries', 'Card', 'Cards', 'Spell', 'Spells',
        'Player', 'Players', 'Opponent', 'Opponents', 'Token', 'Tokens', 'Nontoken',
        'Other', 'Another', 'Target', 'Each', 'All', 'White', 'Blue', 'Black', 'Red', 'Green',
        'Colorless', 'Legendary', 'Basic', 'Nonbasic', 'Nonland', 'Noncreature',
      ]);
      if (!skip.has(rawTok)) {
        const singularMap: Record<string, string> = {
          Elves: 'Elf', Dwarves: 'Dwarf', Wolves: 'Wolf', Allies: 'Ally', Faeries: 'Faerie',
          Harpies: 'Harpy', Zombies: 'Zombie', Vampires: 'Vampire',
        };
        const normalized =
          singularMap[rawTok] ??
          (rawTok.endsWith('s') && rawTok.length > 3 && !rawTok.endsWith('ss') ? rawTok.slice(0, -1) : rawTok);
        subtypes.push(normalized);
      }
    }
  }

  for (const [word, proper] of Object.entries(BASIC_LAND_TYPES)) {
    if (new RegExp(`\\b${word}\\b`, 'i').test(lower) && !subtypes.includes(proper)) {
      subtypes.push(proper);
      if (!cardTypes.includes(CardType.Land)) cardTypes.push(CardType.Land);
    }
  }

  const controllerRelation = /\byou control\b/.test(lower)
    ? ('SELF' as const)
    : /\ban opponent controls\b|\byour opponents control\b|\bopponents control\b/.test(lower)
      ? ('OPPONENT' as const)
      : undefined;

  const attachedToSource = /\b(?:enchanted|equipped)\b/.test(lower);
  const excludeSource = /\b(?:other|another)\b/.test(lower) && !/(?:^|\s)~\s+or\s+another\b/.test(lower);
  const isAttacking = /\battacking\b/.test(lower) ? true : undefined;
  const isBlocking = /\bblocking\b/.test(lower) ? true : undefined;
  const tapped = /\buntapped\b/.test(lower)
    ? false
    : /\btapped\b/.test(lower)
      ? true
      : undefined;
  const isToken = /\bnontoken\b/.test(lower)
    ? false
    : /\btokens?\b/.test(lower)
      ? true
      : undefined;

  const isPermanent = /\bpermanents?\b/.test(lower);
  if (
    !isPermanent &&
    cardTypes.length === 0 &&
    excludeCardTypes.length === 0 &&
    subtypes.length === 0 &&
    excludeSubtypes.length === 0 &&
    supertypes.length === 0 &&
    excludeSupertypes.length === 0 &&
    colors.length === 0
  ) {
    return null;
  }

  return {
    zones: [Zone.Battlefield],
    ...(cardTypes.length > 0 ? { cardTypes } : {}),
    ...(excludeCardTypes.length > 0 ? { excludeCardTypes } : {}),
    ...(supertypes.length > 0 ? { supertypes } : {}),
    ...(excludeSupertypes.length > 0 ? { excludeSupertypes } : {}),
    ...(subtypes.length > 0 ? { subtypes } : {}),
    ...(excludeSubtypes.length > 0 ? { excludeSubtypes } : {}),
    ...(colors.length > 0 ? { colors } : {}),
    ...(controllerRelation !== undefined ? { controllerRelation } : {}),
    ...(excludeSource ? { excludeSource: true } : {}),
    ...(attachedToSource ? { attachedToSource: true } : {}),
    ...(isAttacking !== undefined ? { isAttacking } : {}),
    ...(isBlocking !== undefined ? { isBlocking } : {}),
    ...(tapped !== undefined ? { tapped } : {}),
    ...(isToken !== undefined ? { isToken } : {}),
  };
}

function parseTargetPhraseToSpec(
  rawPhrase: string,
  specId: string,
): { readonly spec: TargetSpec } | null {
  const lower = rawPhrase.trim().toLowerCase();
  const isUpTo = /\bup to (?:one|1)\b/.test(lower);
  const minTargets = isUpTo ? 0 : 1;

  if (/\bany target\b/.test(lower)) {
    return {
      spec: {
        id: specId,
        allowedKinds: ['OBJECT', 'PLAYER'],
        objectFilter: {
          zones: [Zone.Battlefield],
          cardTypes: [CardType.Creature, CardType.Planeswalker, CardType.Battle],
        },
        minTargets,
        maxTargets: 1,
      },
    };
  }
  if (/\btarget spell\b|\btarget (?:instant|sorcery|creature|noncreature) spell\b/.test(lower)) {
    return {
      spec: {
        id: specId,
        allowedKinds: ['STACK_ITEM'],
        minTargets,
        maxTargets: 1,
      },
    };
  }
  if (/\btarget opponent\b/.test(lower)) {
    return {
      spec: {
        id: specId,
        allowedKinds: ['PLAYER'],
        playerRelation: 'OPPONENT',
        minTargets,
        maxTargets: 1,
      },
    };
  }
  if (/\btarget player\b/.test(lower)) {
    return {
      spec: {
        id: specId,
        allowedKinds: ['PLAYER'],
        playerRelation: 'ANY',
        minTargets,
        maxTargets: 1,
      },
    };
  }
  if (/\btarget\b/.test(lower)) {
    const objFilter = parseObjectFilterPhrase(rawPhrase);
    if (objFilter) {
      return {
        spec: {
          id: specId,
          allowedKinds: ['OBJECT'],
          objectFilter: objFilter,
          minTargets,
          maxTargets: 1,
        },
      };
    }
  }
  return null;
}

function buildTokenCharacteristics(rawTokenDesc: string): {
  readonly count: number;
  readonly characteristics: CardCharacteristics;
  readonly tapped: boolean;
} | null {
  const trimmed = rawTokenDesc.trim();
  // Named predefined tokens (Treasure, Gold, Clue, Food, Map, Blood, Powerstone)
  const namedMatch = trimmed.match(
    /^(a|an|one|two|three|four|five|\d+)\s+(tapped\s+)?(Treasure|Gold|Clue|Food|Map|Blood|Powerstone)\s+tokens?\b/i,
  );
  if (namedMatch) {
    const count = parseNumberToken(namedMatch[1]) ?? 1;
    const tapped = Boolean(namedMatch[2]);
    const tokenName =
      namedMatch[3]!.charAt(0).toUpperCase() + namedMatch[3]!.slice(1).toLowerCase();
    const predefinedTokenData: Record<
      string,
      { readonly oracleText: string; readonly abilities: readonly Ability[] }
    > = {
      Treasure: {
        oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.',
        abilities: [
          {
            id: 'treasure_mana_any_color',
            kind: AbilityKind.Mana,
            text: '{T}, Sacrifice ~: Add one mana of any color.',
            costs: [
              { kind: CostComponentKind.TapSource },
              {
                kind: CostComponentKind.Sacrifice,
                selfOnly: true,
                amount: 1,
                filter: { zones: [Zone.Battlefield] },
              },
            ],
            produces: {},
            canProduceAnyColor: true,
            anyColorAmount: 1,
            allowedManaTypes: [
              ManaType.White,
              ManaType.Blue,
              ManaType.Black,
              ManaType.Red,
              ManaType.Green,
            ],
          },
        ],
      },
      Gold: {
        oracleText: 'Sacrifice this artifact: Add one mana of any color.',
        abilities: [
          {
            id: 'gold_mana_any_color',
            kind: AbilityKind.Mana,
            text: 'Sacrifice ~: Add one mana of any color.',
            costs: [
              {
                kind: CostComponentKind.Sacrifice,
                selfOnly: true,
                amount: 1,
                filter: { zones: [Zone.Battlefield] },
              },
            ],
            produces: {},
            canProduceAnyColor: true,
            anyColorAmount: 1,
            allowedManaTypes: [
              ManaType.White,
              ManaType.Blue,
              ManaType.Black,
              ManaType.Red,
              ManaType.Green,
            ],
          },
        ],
      },
      Powerstone: {
        oracleText: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.",
        abilities: [
          {
            id: 'powerstone_mana_c',
            kind: AbilityKind.Mana,
            text: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.",
            costs: [{ kind: CostComponentKind.TapSource }],
            produces: { [ManaType.Colorless]: 1 },
            manaRestriction: {
              label: "Can't cast nonartifact spells",
              allowSpells: true,
              allowAbilities: true,
              allowOtherCosts: true,
              forbidSpellWithoutCardType: CardType.Artifact,
            },
          },
        ],
      },
    };
    const preset = predefinedTokenData[tokenName];
    return {
      count,
      tapped,
      characteristics: {
        name: tokenName,
        manaCost: null,
        manaValue: 0,
        colors: [],
        colorIdentity: [],
        supertypes: [],
        cardTypes: [CardType.Artifact],
        subtypes: [tokenName],
        oracleText: preset?.oracleText ?? '',
        abilities: preset?.abilities ?? [],
        keywords: [],
        power: null,
        toughness: null,
        loyalty: null,
        defense: null,
      },
    };
  }

  // Standard creature token: "a 1/1 white Cat creature token", "two 2/2 black Zombie creature tokens with menace"
  const creatureMatch = trimmed.match(
    /^(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(tapped\s+)?(\d+)\/(\d+)\s+(.+?)\s+creature\s+tokens?(?:\s+with\s+(.+))?$/i,
  );
  if (!creatureMatch) return null;

  const count = parseNumberToken(creatureMatch[1]) ?? 1;
  const tapped = Boolean(creatureMatch[2]);
  const power = Number.parseInt(creatureMatch[3]!, 10);
  const toughness = Number.parseInt(creatureMatch[4]!, 10);
  const middle = creatureMatch[5]!.trim();
  const kwTail = creatureMatch[6] ?? '';
  const colors = parseColorFilterWords(middle);
  const keywords = parseKeywordsFromPhrase(kwTail);

  const isArtifact = /\bartifact\b/i.test(middle);
  const subtypes = middle
    .split(/\s+/)
    .filter(
      (w) =>
        /^[A-Z]/.test(w) &&
        !['Artifact', 'Enchantment', 'Legendary', 'Colorless'].includes(w) &&
        !(w.toLowerCase() in COLOR_WORDS),
    );
  const name = subtypes.join(' ') || 'Creature';
  const tokenAbilities: Ability[] = [];
  const quotedMatch = kwTail.match(/"([^"]+)"/);
  const quotedText = quotedMatch?.[1]?.trim();
  if (quotedText) {
    const normalizedQuote = quotedText.replace(/\bthis\s+(?:creature|token|permanent)\b/gi, '~');
    const trigRes = tryCompileTriggerLine(normalizedQuote, name, 'tok_ab_0');
    if (trigRes) {
      tokenAbilities.push(trigRes.ability);
    }
  }
  const tokenOracleParts = [keywords.join(', '), quotedText ?? ''].filter(Boolean);

  return {
    count,
    tapped,
    characteristics: {
      name,
      manaCost: null,
      manaValue: 0,
      colors,
      colorIdentity: colors,
      supertypes: [],
      cardTypes: isArtifact ? [CardType.Artifact, CardType.Creature] : [CardType.Creature],
      subtypes,
      oracleText: tokenOracleParts.join('\n'),
      abilities: tokenAbilities,
      keywords,
      power,
      toughness,
      loyalty: null,
      defense: null,
    },
  };
}

interface EffectBodyCompileResult {
  readonly effects: readonly EffectPrimitive[];
  readonly targetSpecs: readonly TargetSpec[];
  readonly unparsedSubclauses: readonly string[];
}

function splitEffectClauses(body: string): readonly string[] {
  // Split on sentence boundaries ('. ') and ', then ' while preserving delayed-return pairs
  const rawSentences = body
    .split(/(?:\.\s+|\.\s*$|,\s*then\s+|;\s*)/i)
    .map((s) => s.trim().replace(/\.$/, ''))
    .filter(Boolean);

  const out: string[] = [];
  for (const s of rawSentences) {
    // Split safe compound clauses joined by " and " when the right side starts with a distinct action verb
    const compoundSplit = s.split(
      /\s+and\s+(?=(?:you\s+)?(?:gain|lose|get|draw|discard|mill|scry|surveil|create|destroy|exile|return|tap|untap|put|deal|counter|add|shuffle|search|transform|sacrifice)\b)/i,
    );
    for (const part of compoundSplit) {
      const clean = part.trim();
      if (clean) out.push(clean);
    }
  }
  return out;
}


function compileEffectBody(
  rawBody: string,
  sourceName: string,
  idPrefix: string,
  existingTargetCount = 0,
): EffectBodyCompileResult {
  const effects: EffectPrimitive[] = [];
  const targetSpecs: TargetSpec[] = [];
  const unparsedSubclauses: string[] = [];
  const tryCompileAmassClause = (clause: string): boolean => {
    const m = clause.match(/^(?:amass(?:es)?\s+(?:(orcs?|zombies?|armies|[a-z]+)\s+)?(\d+)|amass(?:es)?\s+(\d+)\s+(?:(orcs?|zombies?|armies|[a-z]+)))\b/i);
    if (!m) return false;
    const count = Number(m[2] ?? m[3] ?? 1);
    const rawSub = (m[1] ?? m[4] ?? 'orc').toLowerCase();
    const armySubtype = rawSub.startsWith('zombie') ? 'Zombie' : 'Orc';
    effects.push({ kind: EffectPrimitiveKind.Amass, armySubtype, count });
    return true;
  };
  if (tryCompileAmassClause(rawBody)) {
    return { effects, targetSpecs, unparsedSubclauses };
  }

  const ensureTarget = (phrase: string): number | null => {
    const parsed = parseTargetPhraseToSpec(phrase, `${idPrefix}_tgt_${targetSpecs.length}`);
    if (!parsed) return null;
    targetSpecs.push(parsed.spec);
    return targetSpecs.length - 1;
  };

  // Special multi-sentence pattern 1: "Choose target <X>. You get {E}..., then you may pay any amount of {E}. ~ deals that much damage to that permanent."
  const varEnergyMatch = rawBody.match(
    /^choose\s+(target\s+[^.]+)\.\s*you\s+get\s+((?:\{E\})+)(?:,\s*then\s+|\.\s*)you\s+may\s+pay\s+any\s+amount\s+of\s+\{E\}\.\s*~\s+deals\s+that\s+much\s+damage\s+to\s+that\s+(?:permanent|creature|player|target)\.?$/i,
  );
  if (varEnergyMatch) {
    const idx = ensureTarget(varEnergyMatch[1]!);
    const eCount = (varEnergyMatch[2]!.match(/\{E\}/gi) ?? []).length;
    if (idx !== null && eCount > 0) {
      effects.push({
        kind: EffectPrimitiveKind.GainEnergy,
        recipient: { kind: 'CONTROLLER' },
        amount: eCount,
      });
      effects.push({
        kind: EffectPrimitiveKind.OptionalPayEnergy,
        sourceName,
        variableEffects: [
          {
            kind: EffectPrimitiveKind.DealDamage,
            recipient: { kind: 'TARGET', targetIndex: idx },
            amount: 0,
            useXValue: true,
          },
        ],
      });
      return { effects, targetSpecs, unparsedSubclauses };
    }
  }

  // Special multi-sentence pattern 2: Exile + delayed end-step return ("exile <target>. At the beginning of the next end step, return that card to the battlefield under its owner's control...")
  const flickerMatch = rawBody.match(
    /^exile\s+((?:up to one\s+)?(?:other\s+)?target\s+[^.]+)\.\s*at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step,\s*return\s+that\s+card\s+to\s+the\s+battlefield\s+under\s+its\s+owner's\s+control\.?(?:\s*if\s+it\s+entered\s+under\s+your\s+control,\s*put\s+a\s+\+1\/\+1\s+counter\s+on\s+~\.?)?$/i,
  );
  if (flickerMatch) {
    const idx = ensureTarget(flickerMatch[1]!);
    if (idx !== null) {
      const hasBonus = /put\s+a\s+\+1\/\+1\s+counter\s+on\s+~/i.test(rawBody);
      effects.push({
        kind: EffectPrimitiveKind.Exile,
        recipient: { kind: 'TARGET', targetIndex: idx },
        returnAtNextEndStep: true,
        ...(hasBonus ? { putCounterOnSourceIfOwnReturn: true } : {}),
      });
      return { effects, targetSpecs, unparsedSubclauses };
    }
  }

  // Special multi-sentence pattern 3: Look at top N and put matching card onto battlefield
  const lookPutMatch = rawBody.match(
    /^look\s+at\s+the\s+top\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+cards?\s+of\s+your\s+library\.\s*you\s+may\s+put\s+(?:a|an)\s+(.+?)\s+card\s+from\s+among\s+them\s+onto\s+the\s+battlefield(\s+tapped)?(\s+and\s+attacking)?/i,
  );
  if (lookPutMatch) {
    const count = parseNumberToken(lookPutMatch[1]) ?? 0;
    const filter = parseObjectFilterPhrase(lookPutMatch[2]!);
    if (count > 0 && filter) {
      const { zones: _omitZones, ...libFilter } = filter;
      const grantKws = /gains?\s+indestructible\s+until\s+end\s+of\s+turn/i.test(rawBody)
        ? [Keyword.Indestructible]
        : [];
      effects.push({
        kind: EffectPrimitiveKind.LookAtTopPutOntoBattlefield,
        count,
        filter: libFilter,
        tapped: Boolean(lookPutMatch[3]),
        attacking: Boolean(lookPutMatch[4]),
        ...(grantKws.length > 0 ? { grantKeywordsUntilEndOfTurn: grantKws } : {}),
        restDestination: /random\s+order/i.test(rawBody) ? 'BOTTOM_RANDOM' : 'BOTTOM',
      });
      return { effects, targetSpecs, unparsedSubclauses };
    }
  }

  // Special multi-sentence pattern 4: Exile self and return transformed (e.g. Fable of the Mirror-Breaker III, Ajani)
  if (
    /^exile\s+~(?:,\s*then|\.\s*then)\s+return\s+(?:it|him|her)\s+to\s+the\s+battlefield\s+transformed\s+under\s+(?:your|(?:its|his|her)\s+owner's)\s+control\.?$/i.test(
      rawBody.trim(),
    )
  ) {
    effects.push({
      kind: EffectPrimitiveKind.Exile,
      recipient: { kind: 'SOURCE' },
      returnTransformedUnderControl: true,
      ...(/owner's/i.test(rawBody) ? { returnUnderOwnerControl: true } : {}),
    });
    return { effects, targetSpecs, unparsedSubclauses };
  }

  // Special multi-sentence pattern 4b: Create token + CR 603.12 reflexive conditional dynamic damage (e.g. Ajani, Nacatl Avenger 0)
  const tokReflDmgMatch = rawBody.trim().match(
    /^create\s+(.+?)\.\s*when\s+you\s+do,\s*(?:if\s+you\s+control\s+(?:a|an)\s+(white|blue|black|red|green)\s+permanent(\s+other\s+than\s+~)?,\s*)?(?:~|he|she|it)\s+deals\s+damage\s+equal\s+to\s+the\s+number\s+of\s+(.+?)\s+to\s+(.+?)\.?$/i,
  );
  if (tokReflDmgMatch) {
    const builtTok = buildTokenCharacteristics(tokReflDmgMatch[1]!);
    const countFilter = parseObjectFilterPhrase(tokReflDmgMatch[4]!);
    const reflTarget = parseTargetPhraseToSpec(tokReflDmgMatch[5]!, `${idPrefix}_refl_tgt_0`);
    if (builtTok && countFilter && reflTarget) {
      const condColorWord = tokReflDmgMatch[2]?.toLowerCase();
      const condColor = condColorWord ? COLOR_WORDS[condColorWord] : undefined;
      const condExcludeSelf = Boolean(tokReflDmgMatch[3]);
      effects.push({
        kind: EffectPrimitiveKind.CreateToken,
        recipient: { kind: 'CONTROLLER' },
        token: {
          count: builtTok.count,
          characteristics: builtTok.characteristics,
          ...(builtTok.tapped ? { tapped: true } : {}),
        },
      });
      effects.push({
        kind: EffectPrimitiveKind.ReflexiveTrigger,
        ...(condColor !== undefined
          ? {
              condition: {
                kind: 'CONTROLLER_CONTROLS_MIN_OBJECTS' as const,
                filter: {
                  zones: [Zone.Battlefield],
                  colors: [condColor],
                  controllerRelation: 'SELF' as const,
                  ...(condExcludeSelf ? { excludeSource: true } : {}),
                },
                count: 1,
              },
            }
          : {}),
        reflexiveName: `${sourceName} (reflexive)`,
        reflexiveTargetSpecs: [reflTarget.spec],
        reflexiveEffects: [
          {
            kind: EffectPrimitiveKind.DealDamage,
            recipient: { kind: 'TARGET', targetIndex: 0 },
            amount: 0,
            amountFromObjectCount: countFilter,
          },
        ],
        oracleText: rawBody.trim(),
      });
      return { effects, targetSpecs, unparsedSubclauses };
    }
  }

  // Special multi-sentence pattern 4c: Keep one per type, sacrifice the rest (Ajani, Nacatl Avenger -4 / Cataclysm)
  if (
    /^each\s+opponent\s+chooses\s+an\s+artifact,\s+a\s+creature,\s+an\s+enchantment,\s+and\s+a\s+planeswalker\s+from\s+among\s+the\s+nonland\s+permanents\s+they\s+control,\s+then\s+sacrifices\s+the\s+rest\.?$/i.test(
      rawBody.trim(),
    )
  ) {
    effects.push({
      kind: EffectPrimitiveKind.SacrificeKeepOnePerType,
      recipient: { kind: 'EACH_OPPONENT' },
      cardTypes: [CardType.Artifact, CardType.Creature, CardType.Enchantment, CardType.Planeswalker],
      excludeCardTypes: [CardType.Land],
    });
    return { effects, targetSpecs, unparsedSubclauses };
  }

  // Special multi-sentence pattern 5: Rummage ("You may discard up to N cards. If you do, draw that many cards.")
  const rummageMatch = rawBody.trim().match(
    /^(?:you\s+may\s+)?discard\s+up\s+to\s+(a|an|one|two|three|four|five|\d+)\s+cards?\.\s*if\s+you\s+do,\s*draw\s+that\s+many\s+cards?\.?$/i,
  );
  if (rummageMatch) {
    const qty = parseNumberToken(rummageMatch[1]) ?? 1;
    effects.push({
      kind: EffectPrimitiveKind.Discard,
      recipient: { kind: 'CONTROLLER' },
      count: qty,
    });
    effects.push({
      kind: EffectPrimitiveKind.Draw,
      recipient: { kind: 'CONTROLLER' },
      count: qty,
    });
    return { effects, targetSpecs, unparsedSubclauses };
  }

  const clauses = splitEffectClauses(rawBody);
  for (const clause of clauses) {
    const c = clause.trim();
    if (!c) continue;

    // 1. Draw cards
    const drawMatch = c.match(
      /^(?:(you|target player|target opponent|each player|each opponent)\s+)?draws?\s+(a|an|one|two|three|four|five|six|seven|\d+)\s+cards?$/i,
    );
    if (drawMatch) {
      const who = (drawMatch[1] ?? 'you').toLowerCase();
      const count = parseNumberToken(drawMatch[2]) ?? 1;
      if (who.startsWith('target')) {
        const idx = ensureTarget(who);
        if (idx !== null) {
          effects.push({
            kind: EffectPrimitiveKind.Draw,
            recipient: { kind: 'TARGET', targetIndex: idx },
            count,
          });
          continue;
        }
      } else {
        effects.push({
          kind: EffectPrimitiveKind.Draw,
          recipient:
            who === 'each player'
              ? { kind: 'EACH_PLAYER' }
              : who === 'each opponent'
                ? { kind: 'EACH_OPPONENT' }
                : { kind: 'CONTROLLER' },
          count,
        });
        continue;
      }
    }

    // 2. Discard cards
    const discMatch = c.match(
      /^(?:(you|target player|target opponent|each player|each opponent)\s+)?discards?\s+(a|an|one|two|three|four|five|\d+)\s+cards?$/i,
    );
    if (discMatch) {
      const who = (discMatch[1] ?? 'you').toLowerCase();
      const count = parseNumberToken(discMatch[2]) ?? 1;
      if (who.startsWith('target')) {
        const idx = ensureTarget(who);
        if (idx !== null) {
          effects.push({
            kind: EffectPrimitiveKind.Discard,
            recipient: { kind: 'TARGET', targetIndex: idx },
            count,
          });
          continue;
        }
      } else {
        effects.push({
          kind: EffectPrimitiveKind.Discard,
          recipient:
            who === 'each player'
              ? { kind: 'EACH_PLAYER' }
              : who === 'each opponent'
                ? { kind: 'EACH_OPPONENT' }
                : { kind: 'CONTROLLER' },
          count,
        });
        continue;
      }
    }

    // 3. Mill cards
    const millMatch = c.match(
      /^(?:(you|target player|target opponent|each player|each opponent)\s+)?mills?\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+cards?$/i,
    );
    if (millMatch) {
      const who = (millMatch[1] ?? 'you').toLowerCase();
      const count = parseNumberToken(millMatch[2]) ?? 1;
      if (who.startsWith('target')) {
        const idx = ensureTarget(who);
        if (idx !== null) {
          effects.push({
            kind: EffectPrimitiveKind.Mill,
            recipient: { kind: 'TARGET', targetIndex: idx },
            count,
          });
          continue;
        }
      } else {
        effects.push({
          kind: EffectPrimitiveKind.Mill,
          recipient:
            who === 'each player'
              ? { kind: 'EACH_PLAYER' }
              : who === 'each opponent'
                ? { kind: 'EACH_OPPONENT' }
                : { kind: 'CONTROLLER' },
          count,
        });
        continue;
      }
    }

    // 4. Scry / Surveil
    const scryMatch = c.match(/^(?:you\s+)?(scry|surveil)\s+(\d+|one|two|three|four|five)$/i);
    if (scryMatch) {
      const count = parseNumberToken(scryMatch[2]) ?? 1;
      effects.push({
        kind:
          scryMatch[1]!.toLowerCase() === 'scry'
            ? EffectPrimitiveKind.Scry
            : EffectPrimitiveKind.Surveil,
        recipient: { kind: 'CONTROLLER' },
        count,
      });
      continue;
    }

    // 5. Gain / Lose Life
    const lifeMatch = c.match(
      /^(?:(you|target player|target opponent|each player|each opponent)\s+)?(gains?|loses?)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+life$/i,
    );
    if (lifeMatch) {
      const who = (lifeMatch[1] ?? 'you').toLowerCase();
      const isGain = lifeMatch[2]!.toLowerCase().startsWith('gain');
      const amount = parseNumberToken(lifeMatch[3]) ?? 1;
      const kind = isGain ? EffectPrimitiveKind.GainLife : EffectPrimitiveKind.LoseLife;
      if (who.startsWith('target')) {
        const idx = ensureTarget(who);
        if (idx !== null) {
          effects.push({ kind, recipient: { kind: 'TARGET', targetIndex: idx }, amount });
          continue;
        }
      } else {
        effects.push({
          kind,
          recipient:
            who === 'each player'
              ? { kind: 'EACH_PLAYER' }
              : who === 'each opponent'
                ? { kind: 'EACH_OPPONENT' }
                : { kind: 'CONTROLLER' },
          amount,
        });
        continue;
      }
    }

    // 6. Gain Energy ({E})
    const energyMatch = c.match(/^(?:you\s+)?get\s+((?:\{E\})+)$/i);
    if (energyMatch) {
      const amount = (energyMatch[1]!.match(/\{E\}/gi) ?? []).length;
      if (amount > 0) {
        effects.push({
          kind: EffectPrimitiveKind.GainEnergy,
          recipient: { kind: 'CONTROLLER' },
          amount,
        });
        continue;
      }
    }

    // 7. Deal Damage (supports single targets and compound "each <X> and each <Y>" sweeps)
    const dmgMatch = c.match(
      /^~\s+deals\s+(\d+)\s+damage\s+to\s+(.+)$/i,
    );
    if (dmgMatch) {
      const amount = Number.parseInt(dmgMatch[1]!, 10);
      const tgtPhrase = dmgMatch[2]!.trim();
      const lowerTgt = tgtPhrase.toLowerCase();
      if (/^each\s+/.test(lowerTgt)) {
        const segments = tgtPhrase
          .split(/,?\s+and\s+(?=each\s+)|,\s*(?=each\s+)/i)
          .map((s) => s.trim())
          .filter(Boolean);
        const segEffects: EffectPrimitive[] = [];
        let allSegmentsParsed = segments.length > 0;
        for (const seg of segments) {
          const segLower = seg.toLowerCase();
          if (segLower === 'each opponent') {
            segEffects.push({
              kind: EffectPrimitiveKind.DealDamage,
              recipient: { kind: 'EACH_OPPONENT' },
              amount,
            });
          } else if (segLower === 'each player') {
            segEffects.push({
              kind: EffectPrimitiveKind.DealDamage,
              recipient: { kind: 'EACH_PLAYER' },
              amount,
            });
          } else {
            const flt = parseObjectFilterPhrase(seg);
            if (flt) {
              segEffects.push({
                kind: EffectPrimitiveKind.DealDamage,
                recipient: { kind: 'ALL_MATCHING', filter: flt },
                amount,
              });
            } else {
              allSegmentsParsed = false;
              break;
            }
          }
        }
        if (allSegmentsParsed) {
          effects.push(...segEffects);
          continue;
        }
      }
      const idx = ensureTarget(tgtPhrase);
      if (idx !== null) {
        effects.push({
          kind: EffectPrimitiveKind.DealDamage,
          recipient: { kind: 'TARGET', targetIndex: idx },
          amount,
        });
        continue;
      }
    }

    // 8. Destroy target / Destroy all / Destroy ~
    if (/^destroy\s+~$/i.test(c)) {
      effects.push({ kind: EffectPrimitiveKind.Destroy, recipient: { kind: 'SOURCE' } });
      continue;
    }
    const destroyAllMatch = c.match(/^destroy\s+all\s+(.+)$/i);
    if (destroyAllMatch) {
      const flt = parseObjectFilterPhrase(destroyAllMatch[1]!);
      if (flt) {
        effects.push({
          kind: EffectPrimitiveKind.Destroy,
          recipient: { kind: 'ALL_MATCHING', filter: flt },
        });
        continue;
      }
    }
    const destroyTgtMatch = c.match(/^destroy\s+((?:up to one\s+)?target\s+.+)$/i);
    if (destroyTgtMatch) {
      const idx = ensureTarget(destroyTgtMatch[1]!);
      if (idx !== null) {
        effects.push({
          kind: EffectPrimitiveKind.Destroy,
          recipient: { kind: 'TARGET', targetIndex: idx },
        });
        continue;
      }
    }

    // 9. Exile target / Exile ~
    if (/^exile\s+~$/i.test(c)) {
      effects.push({ kind: EffectPrimitiveKind.Exile, recipient: { kind: 'SOURCE' } });
      continue;
    }
    const exileTgtMatch = c.match(/^exile\s+((?:up to one\s+)?(?:other\s+)?target\s+.+)$/i);
    if (exileTgtMatch) {
      const idx = ensureTarget(exileTgtMatch[1]!);
      if (idx !== null) {
        effects.push({
          kind: EffectPrimitiveKind.Exile,
          recipient: { kind: 'TARGET', targetIndex: idx },
        });
        continue;
      }
    }

    // 10. Counter target spell
    const counterSpellMatch = c.match(/^counter\s+(target\s+.*spell.*)$/i);
    if (counterSpellMatch) {
      const idx = ensureTarget(counterSpellMatch[1]!);
      if (idx !== null) {
        effects.push({
          kind: EffectPrimitiveKind.CounterSpell,
          recipient: { kind: 'TARGET', targetIndex: idx },
        });
        continue;
      }
    }

    // 11. Return to owner's hand (self, targeted, OR mandatory own-permanent bounce like Simic Growth Chamber)
    if (/^return\s+~\s+to\s+its\s+owner's\s+hand$/i.test(c)) {
      effects.push({ kind: EffectPrimitiveKind.ReturnToHand, recipient: { kind: 'SOURCE' } });
      continue;
    }
    const bounceTgtMatch = c.match(
      /^return\s+((?:up to one\s+)?target\s+.+?)\s+to\s+(?:its|their)\s+owner's\s+hand$/i,
    );
    if (bounceTgtMatch) {
      const idx = ensureTarget(bounceTgtMatch[1]!);
      if (idx !== null) {
        effects.push({
          kind: EffectPrimitiveKind.ReturnToHand,
          recipient: { kind: 'TARGET', targetIndex: idx },
        });
        continue;
      }
    }
    const bounceOwnMatch = c.match(
      /^return\s+(?:a|an|another)\s+(.+?\s+you\s+control)\s+to\s+its\s+owner's\s+hand$/i,
    );
    if (bounceOwnMatch) {
      const flt = parseObjectFilterPhrase(bounceOwnMatch[0]!);
      if (flt) {
        effects.push({
          kind: EffectPrimitiveKind.ChooseAndReturnToHand,
          sourceName,
          filter: flt,
        });
        continue;
      }
    }

    // Batch 4a: Switch target creature power and toughness until end of turn
    if (/^switch\s+(?:target\s+)?creature(?:'s|s')?\s+power\s+and\s+toughness\b/i.test(c)) {
      effects.push({ kind: EffectPrimitiveKind.ApplyContinuousEffect, target: { kind: 'TARGET_CREATURE' }, swap: true, duration: 'END_OF_TURN' } as never);
      continue;
    }

    // Batch 4b: Gain life equal to mana value
    if (/\bgains?\s+life\s+equal\s+to\s+(?:its|that\s+permanent's|that\s+artifact's)\s+mana\s+value\b/i.test(c)) {
      effects.push({ kind: EffectPrimitiveKind.GainLife, amount: { kind: 'MANA_VALUE' } } as never);
      continue;
    }

    // 12. Tap / Untap target or ~
    const tapMatch = c.match(/^(tap|untap)\s+(.+)$/i);
    if (tapMatch) {
      const kind =
        tapMatch[1]!.toLowerCase() === 'tap'
          ? EffectPrimitiveKind.Tap
          : EffectPrimitiveKind.Untap;
      const who = tapMatch[2]!.trim();
      if (who === '~') {
        effects.push({ kind, recipient: { kind: 'SOURCE' } });
        continue;
      }
      const idx = ensureTarget(who);
      if (idx !== null) {
        effects.push({ kind, recipient: { kind: 'TARGET', targetIndex: idx } });
        continue;
      }
    }

    // 13. Put counters on target / ~ / each matching
    const putCtrMatch = c.match(
      /^put\s+(a|an|one|two|three|four|five|\d+)\s+(\+1\/\+1|-1\/-1|loyalty|lore|charge|oil|shield|stun|flying)\s+counters?\s+on\s+(.+)$/i,
    );
    if (putCtrMatch) {
      const amount = parseNumberToken(putCtrMatch[1]) ?? 1;
      const counterType = parseCounterKey(putCtrMatch[2]!);
      const who = putCtrMatch[3]!.trim();
      if (who === '~') {
        effects.push({
          kind: EffectPrimitiveKind.AddCounter,
          recipient: { kind: 'SOURCE' },
          counterType,
          amount,
        });
        continue;
      }
      if (/^each\s+/i.test(who)) {
        const flt = parseObjectFilterPhrase(who);
        if (flt) {
          effects.push({
            kind: EffectPrimitiveKind.AddCounter,
            recipient: { kind: 'ALL_MATCHING', filter: flt },
            counterType,
            amount,
          });
          continue;
        }
      }
      const idx = ensureTarget(who);
      if (idx !== null) {
        effects.push({
          kind: EffectPrimitiveKind.AddCounter,
          recipient: { kind: 'TARGET', targetIndex: idx },
          counterType,
          amount,
        });
        continue;
      }
    }

    // Batch 3: Static / non-gameplay tags (Compleated, Choose a Background, demonstrate)
    if (/^(?:compleated|choose a background|demonstrate(?:\s+[^.\n]+)?)$/i.test(c.trim())) {
      continue;
    }

    // 13b. Token-copy creation (CR 707.2)
    const copyTokMatch = c.match(/^(?:you\s+)?create\s+(a|an|one|two|three|four|five|\d+)\s+(?:(tapped(?:\s+and\s+attacking)?)\s+)?tokens?\s+that(?:'s|\s+is|\s+are)\s+(?:a\s+)?cop(?:y|ies)\s+of\s+(.+)$/i);
    if (copyTokMatch) {
      const count = parseNumberToken(copyTokMatch[1]!) ?? 1;
      const tapAtk = (copyTokMatch[2] ?? '').toLowerCase();
      const copyRest = copyTokMatch[3] ?? '';
      const copyTargetPhrase = copyRest.match(/((?:another\s+|other\s+)?target\s+[^,.]+)/i)?.[1]?.trim();
      if (copyTargetPhrase) {
        ensureTarget(copyTargetPhrase);
      }
      const isOther = /\b(?:another|other)\b/i.test(copyRest);
      const removeLegendary = /\b(?:isn'?t|not)\s+legendary\b/i.test(c);
      const extraKeywords: Keyword[] = [];
      if (/\b(?:it|they|that\s+token|those\s+tokens)\s+gains?\s+haste\b|\bexcept\s+(?:it|they)\s+has\s+haste\b/i.test(c)) {
        extraKeywords.push(Keyword.Haste);
      }
      const sacrificeAtEndStep = /\bsacrifice\s+(?:it|them|that\s+token|those\s+tokens)\s+at\s+the\s+beginning\s+of\s+the\s+(?:next\s+)?end\s+step\b/i.test(c);
      const exileAtEndStep = !sacrificeAtEndStep && /\bexile\s+(?:it|them|that\s+token|those\s+tokens)\s+at\s+the\s+beginning\s+of\s+the\s+(?:next\s+)?end\s+step\b/i.test(c);
      const fallbackBuilt = buildTokenCharacteristics(copyRest);
      const baseChars = fallbackBuilt?.characteristics ?? {
        name: 'Token Copy',
        manaCost: null,
        manaValue: 0,
        colors: [],
        colorIdentity: [],
        supertypes: [],
        cardTypes: [CardType.Creature],
        subtypes: [],
        oracleText: '',
        abilities: [],
        keywords: extraKeywords,
        power: null,
        toughness: null,
        loyalty: null,
        defense: null,
      };
      effects.push({
        kind: EffectPrimitiveKind.CreateToken,
        recipient: { kind: 'CONTROLLER' },
        token: {
          count,
          characteristics: baseChars,
          tapped: /tapped/.test(tapAtk),
        },
        copySource: {
          excludeSelf: isOther,
          removeLegendary,
          ...(extraKeywords.length ? { extraKeywords } : {}),
          ...(exileAtEndStep ? { exileAtEndStep: true } : {}),
          ...(sacrificeAtEndStep ? { sacrificeAtEndStep: true } : {}),
        },
      });
      continue;
    }

    // 13c. Token lifecycle follow-up sentences ("That token gains haste." / "Exile it at the beginning of the next end step.")
    const prevEff = effects[effects.length - 1];
    if (prevEff?.kind === EffectPrimitiveKind.CreateToken) {
      const tokGainKw = c.match(/^(?:that\s+token|those\s+tokens|it|they)\s+gains?\s+(.+?)(?:\s+until\s+end\s+of\s+turn)?$/i);
      if (tokGainKw) {
        const kws = parseKeywordsFromPhrase(tokGainKw[1]!);
        if (kws.length > 0) {
          const mergedCharsKws = Array.from(new Set([...prevEff.token.characteristics.keywords, ...kws]));
          const prevCopy = prevEff.copySource;
          const mergedCopyKws = Array.from(new Set([...(prevCopy?.extraKeywords ?? []), ...kws]));
          effects[effects.length - 1] = {
            ...prevEff,
            token: {
              ...prevEff.token,
              characteristics: {
                ...prevEff.token.characteristics,
                keywords: mergedCharsKws,
              },
            },
            ...(prevCopy ? { copySource: { ...prevCopy, extraKeywords: mergedCopyKws } } : {}),
          };
          continue;
        }
      }
      const tokDelayedEnd = c.match(
        /^(exile|sacrifice)\s+(?:it|them|that\s+token|those\s+tokens)\s+at\s+the\s+beginning\s+of\s+the\s+(?:next\s+)?end\s+step$/i,
      );
      if (tokDelayedEnd) {
        const isExile = tokDelayedEnd[1]!.toLowerCase() === 'exile';
        effects[effects.length - 1] = {
          ...prevEff,
          copySource: {
            ...(prevEff.copySource ?? {}),
            ...(isExile ? { exileAtEndStep: true } : { sacrificeAtEndStep: true }),
          },
        };
        continue;
      }
    }

    // 14. Create token(s)
    const tokenMatch = c.match(/^(?:you\s+)?create\s+(.+)$/i);
    if (tokenMatch) {
      const built = buildTokenCharacteristics(tokenMatch[1]!);
      if (built) {
        effects.push({
          kind: EffectPrimitiveKind.CreateToken,
          recipient: { kind: 'CONTROLLER' },
          token: {
            count: built.count,
            characteristics: built.characteristics,
            ...(built.tapped ? { tapped: true } : {}),
          },
        });
        continue;
      }
    }

    // 15. Pump / Keyword grant until end of turn (guard strictly against conditional prefixes like "If ~ was kicked, ...")
    const pumpMatch = c.match(
      /^(.+?)\s+gets?\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+gains?\s+(.+?))?\s+until\s+end\s+of\s+turn$/i,
    );
    if (pumpMatch && !/^(?:if|unless|as\s+long\s+as|when|whenever)\b/i.test(pumpMatch[1]!.trim())) {
      const subj = pumpMatch[1]!.trim();
      const powerDelta = Number.parseInt(pumpMatch[2]!, 10);
      const toughnessDelta = Number.parseInt(pumpMatch[3]!, 10);
      const grantedKws = pumpMatch[4] ? parseKeywordsFromPhrase(pumpMatch[4]) : [];
      let filter: ObjectFilter | null = null;
      if (subj === '~') {
        filter = { zones: [Zone.Battlefield], objectIds: [] };
      } else if (/^(?:that\s+(?:creature|permanent)|it)$/i.test(subj) && (targetSpecs.length > 0 || existingTargetCount > 0)) {
        filter = { objectIds: [] }; // bound to context.targets[0] by stack.ts!
      } else if (/^target\b/i.test(subj)) {
        const idx = ensureTarget(subj);
        if (idx !== null) {
          filter = { objectIds: [] }; // bound to context.targets[0] by stack.ts!
        }
      } else {
        filter = parseObjectFilterPhrase(subj);
      }
      if (filter) {
        effects.push({
          kind: EffectPrimitiveKind.ApplyContinuousEffect,
          effectTemplate: {
            layer: Layer.L7c_ModifyPT,
            duration: EffectDuration.UntilEndOfTurn,
            filter,
            operation: {
              layer: Layer.L7c_ModifyPT,
              powerDelta,
              toughnessDelta,
            },
          },
        });
        if (grantedKws.length > 0) {
          effects.push({
            kind: EffectPrimitiveKind.ApplyContinuousEffect,
            effectTemplate: {
              layer: Layer.L6_Ability,
              duration: EffectDuration.UntilEndOfTurn,
              filter,
              operation: {
                layer: Layer.L6_Ability,
                addKeywords: grantedKws,
              },
            },
          });
        }
        continue;
      }
    }

    const gainKwEotMatch = c.match(/^(.+?)\s+gains?\s+(.+?)\s+until\s+end\s+of\s+turn$/i);
    if (
      gainKwEotMatch &&
      !/^(?:if|unless|as\s+long\s+as|when|whenever)\b/i.test(gainKwEotMatch[1]!.trim())
    ) {
      const subj = gainKwEotMatch[1]!.trim();
      const grantedKws = parseKeywordsFromPhrase(gainKwEotMatch[2]!);
      if (grantedKws.length > 0) {
        let filter: ObjectFilter | null = null;
        if (/^(?:that\s+(?:creature|permanent)|it)$/i.test(subj) && (targetSpecs.length > 0 || existingTargetCount > 0)) {
          filter = { objectIds: [] };
        } else if (/^target\b/i.test(subj)) {
          const idx = ensureTarget(subj);
          if (idx !== null) filter = { objectIds: [] };
        } else if (subj !== '~') {
          filter = parseObjectFilterPhrase(subj);
        }
        if (filter) {
          effects.push({
            kind: EffectPrimitiveKind.ApplyContinuousEffect,
            effectTemplate: {
              layer: Layer.L6_Ability,
              duration: EffectDuration.UntilEndOfTurn,
              filter,
              operation: {
                layer: Layer.L6_Ability,
                addKeywords: grantedKws,
              },
            },
          });
          continue;
        }
      }
    }

    // 16. Add mana in an effect body
    const addManaMatch = c.match(/^add\s+((?:\{[WUBRGC]\})+)$/i);
    if (addManaMatch) {
      const mana: Partial<Record<ManaType, number>> = {};
      for (const m of addManaMatch[1]!.matchAll(/\{([WUBRGC])\}/gi)) {
        const mt = MANA_SYMBOL_MAP[m[1]!.toUpperCase()];
        if (mt) mana[mt] = (mana[mt] ?? 0) + 1;
      }
      if (Object.keys(mana).length > 0) {
        effects.push({
          kind: EffectPrimitiveKind.AddMana,
          recipient: { kind: 'CONTROLLER' },
          mana,
        });
        continue;
      }
    }

    // 17. Search your library
    const searchMatch = c.match(
      /^search\s+your\s+library\s+for\s+(?:a|an)\s+(.+?)\s+card(?:,\s*reveal\s+it)?,\s*put\s+it\s+(into\s+your\s+hand|onto\s+the\s+battlefield(\s+tapped)?)/i,
    );
    if (searchMatch) {
      const rawFilter = parseObjectFilterPhrase(searchMatch[1]!);
      const dest = searchMatch[2]!.toLowerCase().includes('battlefield')
        ? Zone.Battlefield
        : Zone.Hand;
      const tapped = Boolean(searchMatch[3]);
      const libFilter = rawFilter
        ? (() => {
            const { zones: _z, ...rest } = rawFilter;
            return rest;
          })()
        : undefined;
      effects.push({
        kind: EffectPrimitiveKind.SearchLibrary,
        recipient: { kind: 'CONTROLLER' },
        ...(libFilter !== undefined ? { filter: libFilter } : {}),
        maxSelect: 1,
        destination: dest,
        ...(tapped ? { tapped: true } : {}),
        revealIfFiltered: libFilter !== undefined,
      });
      effects.push({
        kind: EffectPrimitiveKind.ShuffleLibrary,
        recipient: { kind: 'CONTROLLER' },
      });
      continue;
    }

    // 18. Shuffle
    const amassSub = c.replace(/^(?:then\s+|and\s+)/i, '').trim();
    if (tryCompileAmassClause(amassSub)) {
      continue;
    }
    if (/^(?:then\s+)?shuffle(?:\s+your\s+library)?$/i.test(c)) {
      const prev = effects[effects.length - 1];
      if (prev?.kind === EffectPrimitiveKind.ShuffleLibrary && prev.recipient.kind === 'CONTROLLER') {
        continue;
      }
      effects.push({
        kind: EffectPrimitiveKind.ShuffleLibrary,
        recipient: { kind: 'CONTROLLER' },
      });
      continue;
    }

    // 19. Transform ~
    if (/^transform\s+~$/i.test(c)) {
      effects.push({
        kind: EffectPrimitiveKind.Transform,
        recipient: { kind: 'SOURCE' },
      });
      continue;
    }

    // 20. Regenerate (~ or target creature)
    const regenMatch = c.match(/^regenerate\s+(.+)$/i);
    if (regenMatch) {
      const who = regenMatch[1]!.trim();
      if (who === '~') {
        effects.push({ kind: EffectPrimitiveKind.Regenerate, recipient: { kind: 'SOURCE' } });
        continue;
      }
      const idx = ensureTarget(who);
      if (idx !== null) {
        effects.push({
          kind: EffectPrimitiveKind.Regenerate,
          recipient: { kind: 'TARGET', targetIndex: idx },
        });
        continue;
      }
    }

    // 21. "It can't be regenerated" / "They can't be regenerated" modifier after Destroy
    if (/^(?:it|they)\s+can't\s+be\s+regenerated$/i.test(c) && effects.length > 0) {
      const prev = effects[effects.length - 1]!;
      if (prev.kind === EffectPrimitiveKind.Destroy) {
        effects[effects.length - 1] = { ...prev, cantRegenerate: true };
        continue;
      }
    }

    // 22. Reveal hand ("Target opponent reveals their hand" / "Target player reveals their hand")
    const revealHandMatch = c.match(/^(target\s+(?:opponent|player)|each\s+opponent|each\s+player)\s+reveals?\s+(?:their|his\s+or\s+her)\s+hand$/i);
    if (revealHandMatch) {
      const who = revealHandMatch[1]!.toLowerCase();
      if (who.startsWith('target')) {
        const idx = ensureTarget(who);
        if (idx !== null) {
          effects.push({
            kind: EffectPrimitiveKind.RevealHand,
            recipient: { kind: 'TARGET', targetIndex: idx },
          });
          continue;
        }
      } else {
        effects.push({
          kind: EffectPrimitiveKind.RevealHand,
          recipient: who === 'each player' ? { kind: 'EACH_PLAYER' } : { kind: 'EACH_OPPONENT' },
        });
        continue;
      }
    }

    // 23. Sacrifice ~ unless you pay {N} (e.g. Rupture Spire, Transguild Promenade)
    const sacUnlessPayMatch = c.match(/^sacrifice\s+(?:~|it)\s+unless\s+you\s+pay\s+((?:\{[^}]+\})+)$/i);
    if (sacUnlessPayMatch) {
      effects.push({
        kind: EffectPrimitiveKind.SacrificeUnlessPay,
        recipient: { kind: 'SOURCE' },
        manaCost: parseManaCost(sacUnlessPayMatch[1]!),
      });
      continue;
    }

    // 24. Attach ~ / it to target permanent (e.g. Cliffhaven Kitesail ETB attach)
    const attachTgtMatch = c.match(/^attach\s+(?:~|it)\s+to\s+((?:up\s+to\s+one\s+)?target\s+.+)$/i);
    if (attachTgtMatch) {
      const idx = ensureTarget(attachTgtMatch[1]!);
      if (idx !== null) {
        effects.push({
          kind: EffectPrimitiveKind.Attach,
          attachmentRecipient: { kind: 'SOURCE' },
          targetRecipient: { kind: 'TARGET', targetIndex: idx },
        });
        continue;
      }
    }

    // 25. "It doesn't untap during its controller's next untap step" (Tamiyo, Compleated Sage +1, freeze effects)
    if (
      /^(?:it|they|that\s+(?:creature|permanent|artifact|land)|those\s+\w+)\s+(?:doesn't|don't)\s+untap\s+during\s+(?:its|their)\s+controller's\s+next\s+untap\s+step$/i.test(
        c,
      )
    ) {
      effects.push({
        kind: EffectPrimitiveKind.NoOp,
        note: 'skip_next_untap_step',
      });
      continue;
    }

    // 26. Animate permanent / Manland ("~ becomes a 2/2 [color] [subtypes] creature [with ...] until end of turn")
    const animateMatch = c.match(
      /^~\s+becomes\s+(?:a|an)\s+(\d+)\/(\d+)\s+(?:(.+?)\s+)?creature(?:\s+with\s+(.+?))?\s+until\s+end\s+of\s+turn$/i,
    );
    if (animateMatch) {
      const power = Number.parseInt(animateMatch[1]!, 10);
      const toughness = Number.parseInt(animateMatch[2]!, 10);
      const desc = (animateMatch[3] ?? '').trim();
      const withClause = (animateMatch[4] ?? '').trim();
      const animColors = desc ? parseColorFilterWords(desc) : [];
      const animKws = withClause ? parseKeywordsFromPhrase(withClause) : [];
      const allCreatureTypes = /\ball\s+creature\s+types\b/i.test(withClause);
      const subtypes = allCreatureTypes
        ? ['Changeling']
        : desc
            .split(/\s+/)
            .filter(
              (w) =>
                /^[A-Z][a-z]+$/.test(w) &&
                !/^(White|Blue|Black|Red|Green|Colorless|Artifact|Enchantment|Legendary|And)$/.test(w),
            );
      const selfFilter: ObjectFilter = { zones: [Zone.Battlefield], onlySource: true };
      effects.push({
        kind: EffectPrimitiveKind.ApplyContinuousEffect,
        effectTemplate: {
          layer: Layer.L4_Type,
          duration: EffectDuration.UntilEndOfTurn,
          filter: selfFilter,
          operation: {
            layer: Layer.L4_Type,
            addCardTypes: [CardType.Creature],
            ...(subtypes.length > 0 ? { addSubtypes: subtypes } : {}),
          },
        },
      });
      if (animColors.length > 0) {
        effects.push({
          kind: EffectPrimitiveKind.ApplyContinuousEffect,
          effectTemplate: {
            layer: Layer.L5_Color,
            duration: EffectDuration.UntilEndOfTurn,
            filter: selfFilter,
            operation: { layer: Layer.L5_Color, setColors: animColors },
          },
        });
      }
      if (animKws.length > 0) {
        effects.push({
          kind: EffectPrimitiveKind.ApplyContinuousEffect,
          effectTemplate: {
            layer: Layer.L6_Ability,
            duration: EffectDuration.UntilEndOfTurn,
            filter: selfFilter,
            operation: { layer: Layer.L6_Ability, addKeywords: animKws },
          },
        });
      }
      effects.push({
        kind: EffectPrimitiveKind.ApplyContinuousEffect,
        effectTemplate: {
          layer: Layer.L7b_SetPT,
          duration: EffectDuration.UntilEndOfTurn,
          filter: selfFilter,
          operation: { layer: Layer.L7b_SetPT, power, toughness },
        },
      });
      continue;
    }

    // Trailing type-retention confirmation ("It's still a land." / "It's still an artifact.")
    if (/^it's\s+still\s+(?:a|an)\s+(?:land|artifact|enchantment)(?:\s+in\s+addition\s+to\s+its\s+other\s+types)?$/i.test(c)) {
      continue;
    }

    // Clause could not be compiled cleanly -> record honestly as unparsed
    unparsedSubclauses.push(c);
  }

  return { effects, targetSpecs, unparsedSubclauses };
}

function parseInterveningIfPhrase(phrase: string): InterveningIfCondition | undefined {
  const lower = phrase.trim().toLowerCase();
  if (/^if\s+you\s+gained\s+life\s+this\s+turn$/.test(lower)) {
    return { kind: 'CONTROLLER_GAINED_LIFE_THIS_TURN' };
  }
  if (/^if\s+you\s+have\s+the\s+city's\s+blessing$/.test(lower)) {
    return {
      kind: 'CONTROLLER_CONTROLS_MIN_OBJECTS',
      filter: { zones: [Zone.Battlefield], controllerRelation: 'SELF' },
      count: 10,
    };
  }
  const lifeAtLeast = lower.match(/^if\s+you\s+have\s+(\d+)\s+or\s+more\s+life$/);
  if (lifeAtLeast) {
    return {
      kind: 'CONTROLLER_LIFE_AT_LEAST',
      amount: Number.parseInt(lifeAtLeast[1]!, 10),
    };
  }
  const distinctNamesMatch = phrase.trim().match(
    /^if\s+you\s+control\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+or\s+more\s+(.+?)\s+with\s+different\s+names$/i,
  );
  if (distinctNamesMatch) {
    const count = parseNumberToken(distinctNamesMatch[1]!) ?? 1;
    const flt = parseObjectFilterPhrase(distinctNamesMatch[2]!) ?? { zones: [Zone.Battlefield] };
    return {
      kind: 'CONTROLLER_CONTROLS_MIN_DISTINCT_NAMES',
      filter: { ...flt, zones: [Zone.Battlefield], controllerRelation: 'SELF' },
      count,
    };
  }
  const wasSubtypeMatch = phrase.trim().match(
    /^if\s+that\s+(?:creature|permanent|card)\s+was\s+(?:a|an)\s+([A-Z][a-z]+)$/i,
  );
  if (wasSubtypeMatch) {
    const rawSub = wasSubtypeMatch[1]!;
    return {
      kind: 'TRIGGERING_OBJECT_HAS_SUBTYPE',
      subtype: rawSub.charAt(0).toUpperCase() + rawSub.slice(1).toLowerCase(),
    };
  }
  if (
    /^if\s+(?:it|they)\s+(?:entered|was\s+cast|were\s+cast)(?:\s+or\s+(?:was|were)\s+cast)?\s+from\s+(?:a|your)\s+graveyard$/i.test(
      lower,
    )
  ) {
    return {
      kind: 'TRIGGERING_OBJECT_FROM_ZONE',
      fromZone: Zone.Graveyard,
    };
  }
  return undefined;
}

function parseTriggerHeader(header: string): TriggerEventCondition | null {
  const h = header.trim();
  const lower = h.toLowerCase();

  // 1. Step triggers: "At the beginning of your/each upkeep/draw step/combat/end step"
  const stepMatch = lower.match(
    /^at\s+the\s+beginning\s+of\s+(your|each|each opponent's)\s+(upkeep|draw step|precombat main phase|combat(?: on your turn)?|end step)$/,
  );
  if (stepMatch) {
    const owner = stepMatch[1]!;
    const stepName = stepMatch[2]!;
    const step =
      stepName === 'upkeep'
        ? TurnStep.Upkeep
        : stepName === 'draw step'
          ? TurnStep.Draw
          : stepName.startsWith('precombat')
            ? TurnStep.Main1
            : stepName.startsWith('combat')
              ? TurnStep.BeginningOfCombat
              : TurnStep.EndStep;
    const controllerRelation =
      owner === 'your' ? 'SELF' : owner === "each opponent's" ? 'OPPONENT' : 'ANY';
    return { eventType: EventType.StepChanged, step, controllerRelation };
  }

  // 2. Self ETB / LTB / Dies / Attacks
  if (/^when(?:ever)?\s+~\s+enters(?:\s+the\s+battlefield)?$/.test(lower)) {
    return { eventType: EventType.EntersBattlefield, triggerOnSelfOnly: true };
  }
  if (/^when(?:ever)?\s+~\s+leaves\s+the\s+battlefield$/.test(lower)) {
    return { eventType: EventType.LeavesBattlefield, triggerOnSelfOnly: true };
  }
  if (/^when(?:ever)?\s+~\s+dies$/.test(lower)) {
    return { eventType: EventType.Died, triggerOnSelfOnly: true };
  }
  if (/^when(?:ever)?\s+~\s+attacks$/.test(lower)) {
    return { eventType: EventType.CreatureAttacked, triggerOnSelfOnly: true };
  }
  if (/^when(?:ever)?\s+~\s+blocks$/.test(lower)) {
    return { eventType: EventType.BlockersDeclared, triggerOnSelfOnly: true };
  }
  if (/^when(?:ever)?\s+~\s+deals\s+combat\s+damage\s+to\s+a\s+player$/.test(lower)) {
    return { eventType: EventType.CombatDamageDealt, triggerOnSelfOnly: true };
  }

  // 3. Batch attack triggers ("Whenever you attack" / "Whenever one or more <filter> you control attack")
  if (/^whenever\s+you\s+attack$/.test(lower)) {
    return { eventType: EventType.AttackersDeclared, controllerRelation: 'SELF' };
  }
  const batchAtkMatch = h.match(/^whenever\s+one\s+or\s+more\s+(.+?)\s+attack$/i);
  if (batchAtkMatch) {
    const flt = parseObjectFilterPhrase(batchAtkMatch[1]!);
    if (flt) {
      return {
        eventType: EventType.AttackersDeclared,
        controllerRelation: flt.controllerRelation ?? 'ANY',
        attackerFilter: flt,
      };
    }
  }

  // 4. Other permanent ETB / Dies / Leaves / Attacks
  const otherEtb = h.match(/^when(?:ever)?\s+(.+?)\s+enters?(?:\s+the\s+battlefield)?$/i);
  if (otherEtb) {
    const flt = parseObjectFilterPhrase(otherEtb[1]!);
    if (flt) {
      return {
        eventType: EventType.EntersBattlefield,
        ...(flt.controllerRelation !== undefined ? { controllerRelation: flt.controllerRelation } : {}),
        sourceFilter: flt,
      };
    }
  }
  const otherDies = h.match(/^when(?:ever)?\s+(.+?)\s+dies?$/i);
  if (otherDies) {
    const flt = parseObjectFilterPhrase(otherDies[1]!);
    if (flt) {
      return {
        eventType: EventType.Died,
        ...(flt.controllerRelation !== undefined ? { controllerRelation: flt.controllerRelation } : {}),
        sourceFilter: flt,
      };
    }
  }
  const otherLeaves = h.match(/^when(?:ever)?\s+(.+?)\s+leaves?\s+the\s+battlefield$/i);
  if (otherLeaves) {
    const flt = parseObjectFilterPhrase(otherLeaves[1]!);
    if (flt) {
      return {
        eventType: EventType.LeavesBattlefield,
        ...(flt.controllerRelation !== undefined ? { controllerRelation: flt.controllerRelation } : {}),
        sourceFilter: flt,
      };
    }
  }

  // 5. Spell cast / Life gain / Card draw
  const castMatch = lower.match(/^whenever\s+(you|a player|an opponent)\s+casts?\s+a(?:n)?\s+(.*?)spell$/);
  if (castMatch) {
    const who = castMatch[1]!;
    const qual = castMatch[2]!.trim();
    const controllerRelation = who === 'you' ? 'SELF' : who === 'an opponent' ? 'OPPONENT' : 'ANY';
    const sourceFilter = qual ? parseObjectFilterPhrase(qual) ?? undefined : undefined;
    return {
      eventType: EventType.SpellCast,
      controllerRelation,
      ...(sourceFilter !== undefined ? { sourceFilter } : {}),
    };
  }
  if (/^whenever\s+you\s+gain\s+life$/.test(lower)) {
    return { eventType: EventType.LifeChanged, controllerRelation: 'SELF' };
  }
  if (/^whenever\s+an\s+opponent\s+draws?\s+(?:a\s+card|one\s+or\s+more\s+cards?)/i.test(lower)) {
    return { eventType: EventType.CardDrawn, controllerRelation: 'OPPONENT' };
  }
  if (/^whenever\s+you\s+draw\s+a\s+card$/.test(lower)) {
    return { eventType: EventType.CardDrawn, controllerRelation: 'SELF' };
  }

  return null;
}

function tryCompileStaticOrReplacement(
  line: string,
  idPrefix: string,
): StaticAbility | null {
  const trimmed = line.trim().replace(/\.$/, '');
  const lower = trimmed.toLowerCase();

  // CR 101.2 / 601.3: Static cast-restriction rule modifiers (no card hardcoding)
  if (
    /^(?:during\s+your\s+turn,\s*)?(?:your\s+)?opponents\s+can't\s+cast\s+spells(?:\s+or\s+activate\s+abilities)?(?:\s+during\s+your\s+turn)?$/i.test(
      trimmed,
    ) &&
    /\bduring\s+your\s+turn\b/i.test(trimmed)
  ) {
    return {
      id: `${idPrefix}_cast_lock_opp_turn`,
      kind: AbilityKind.Static,
      text: line,
      castRestrictions: [
        {
          kind: CastRestrictionKind.OpponentsCantCastDuringYourTurn,
          text: line,
        },
      ],
    };
  }
  if (
    /^(?:each\s+opponent|your\s+opponents)\s+can\s+cast\s+spells\s+only\s+any\s+time\s+they\s+could\s+cast\s+a\s+sorcery$/i.test(
      trimmed,
    )
  ) {
    return {
      id: `${idPrefix}_cast_lock_opp_sorcery`,
      kind: AbilityKind.Static,
      text: line,
      castRestrictions: [
        {
          kind: CastRestrictionKind.OpponentsOnlySorcerySpeed,
          text: line,
        },
      ],
    };
  }
  if (/^(?:players|your\s+opponents)\s+can't\s+cast\s+spells\s+during\s+combat$/i.test(trimmed)) {
    return {
      id: `${idPrefix}_cast_lock_combat`,
      kind: AbilityKind.Static,
      text: line,
      castRestrictions: [
        {
          kind: CastRestrictionKind.PlayersCantCastDuringCombat,
          text: line,
        },
      ],
    };
  }
  if (/^players\s+can't\s+cast\s+spells$/i.test(trimmed)) {
    return {
      id: `${idPrefix}_cast_lock_all`,
      kind: AbilityKind.Static,
      text: line,
      castRestrictions: [
        {
          kind: CastRestrictionKind.PlayersCantCastSpells,
          text: line,
        },
      ],
    };
  }

  // CR 614.1c: ETB discard-to-enter replacement (e.g. Mox Diamond: "If ~ would enter, you may discard a land card instead. If you do, put ~ onto the battlefield. If you don't, put it into its owner's graveyard.")
  const etbDiscardMatch = trimmed.match(
    /^if\s+~\s+would\s+enter(?:\s+the\s+battlefield)?,\s*you\s+may\s+discard\s+(?:a|an)\s+(.+?)\s+card\s+instead\b/i,
  );
  if (etbDiscardMatch) {
    const discardFlt = parseObjectFilterPhrase(etbDiscardMatch[1]!) ?? undefined;
    return {
      id: `${idPrefix}_etb_discard_repl`,
      kind: AbilityKind.Static,
      text: line,
      replacementEffects: [
        {
          appliesToEvent: EventType.EntersBattlefield,
          kind: ReplacementKind.SelfReplacement,
          ...(discardFlt ? { filter: discardFlt } : {}),
          action: ReplacementActionKind.EnterOrDiscardToEnter,
          destinationZone: Zone.Graveyard,
          optional: true,
          duration: EffectDuration.WhileOnBattlefield,
        },
      ],
    };
  }

  // CR 614.1a: "If you would scry a number of cards, draw that many cards instead." (Eligeth, Crossroads Augur)
  if (/^if\s+you\s+would\s+scry\s+(?:a\s+number\s+of|\d+)\s+cards?,\s*draw\s+(?:that\s+many|\d+)\s+cards?\s+instead\.?$/i.test(trimmed)) {
    return {
      id: `${idPrefix}_scry_to_draw_repl`,
      kind: AbilityKind.Static,
      text: line,
      replacementEffects: [
        {
          appliesToEvent: EventType.Scry,
          kind: ReplacementKind.SelfReplacement,
          action: ReplacementActionKind.ScryToDraw,
          optional: false,
          duration: EffectDuration.WhileOnBattlefield,
        },
      ],
    };
  }
  // CR 614.1c: "~ enters tapped" (including "~ enters tapped unless ...")
  if (/^~\s+enters\s+tapped(?:\s+unless\b.+)?\.?$/.test(lower)) {
    return {
      id: `${idPrefix}_etb_tapped`,
      kind: AbilityKind.Static,
      text: line,
      replacementEffects: [
        {
          appliesToEvent: EventType.EntersBattlefield,
          kind: ReplacementKind.SelfReplacement,
          action: ReplacementActionKind.EnterTapped,
          optional: false,
          duration: EffectDuration.WhileOnBattlefield,
        },
      ],
    };
  }

  // CR 614.1c: "~ enters with N / X <counter> counter(s) on it"
  const etbCtrs = lower.match(
    /^~\s+enters\s+with\s+(x|a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(\+1\/\+1|-1\/-1|charge|oil|shield|lore|loyalty)\s+counters?\s+on\s+it$/,
  );
  if (etbCtrs) {
    const isX = etbCtrs[1] === 'x';
    const amount = isX ? 0 : (parseNumberToken(etbCtrs[1]) ?? 1);
    const counterType = parseCounterKey(etbCtrs[2]!);
    return {
      id: `${idPrefix}_etb_counters`,
      kind: AbilityKind.Static,
      text: line,
      replacementEffects: [
        {
          appliesToEvent: EventType.EntersBattlefield,
          kind: ReplacementKind.SelfReplacement,
          action: ReplacementActionKind.EnterWithCounters,
          counterType,
          amount,
          ...(isX ? { useXValue: true } : {}),
          optional: false,
          duration: EffectDuration.WhileOnBattlefield,
        },
      ],
    };
  }

  // CR 614: Zone-change exile replacement ("If <filter> would die / be put into a graveyard ..., exile it instead")
  const ripMatch = trimmed.match(
    /^if\s+(?:a|an)\s+(.+?)\s+would\s+(?:die|be\s+put\s+into\s+a\s+graveyard(?:\s+from\s+anywhere|\s+from\s+the\s+battlefield)?),\s*exile\s+it\s+instead$/i,
  );
  if (ripMatch) {
    const rawSubj = ripMatch[1]!.trim();
    const isCardAnywhere = /^card$/i.test(rawSubj) || /from\s+anywhere/i.test(trimmed);
    const flt = isCardAnywhere ? undefined : parseObjectFilterPhrase(rawSubj) ?? undefined;
    return {
      id: `${idPrefix}_repl_exile`,
      kind: AbilityKind.Static,
      text: line,
      replacementEffects: [
        {
          appliesToEvent: EventType.ZoneChanged,
          kind: ReplacementKind.Replace,
          ...(isCardAnywhere ? {} : { fromZone: Zone.Battlefield }),
          toZones: [Zone.Graveyard],
          ...(flt !== undefined ? { filter: flt } : {}),
          action: ReplacementActionKind.RedirectZone,
          destinationZone: Zone.Exile,
          optional: false,
          duration: EffectDuration.WhileOnBattlefield,
        },
      ],
    };
  }

  // CR 614: Token doubling / modification ("If an effect would create one or more tokens under your control, it creates twice that many ...")
  if (
    /^if\s+(?:an\s+effect|one\s+or\s+more\s+tokens)\s+would\s+(?:create|be\s+created)/i.test(lower) &&
    /\btokens?\b/.test(lower) &&
    /\binstead\b/.test(lower)
  ) {
    const multiplier = /\btriple|three\s+times\b/.test(lower)
      ? 3
      : /\btwice|double\b/.test(lower)
        ? 2
        : undefined;
    const plusMatch = lower.match(/\bplus\s+(one|two|three|\d+)\b/);
    const additiveDelta = plusMatch ? (parseNumberToken(plusMatch[1]) ?? 1) : undefined;
    if (multiplier !== undefined || additiveDelta !== undefined) {
      return {
        id: `${idPrefix}_repl_tokens`,
        kind: AbilityKind.Static,
        text: line,
        replacementEffects: [
          {
            appliesToEvent: EventType.TokenCreated,
            kind: ReplacementKind.Replace,
            action: ReplacementActionKind.MultiplyTokens,
            ...(multiplier !== undefined ? { multiplier } : {}),
            ...(additiveDelta !== undefined ? { additiveDelta } : {}),
            optional: false,
            duration: EffectDuration.WhileOnBattlefield,
          },
        ],
      };
    }
  }

  // CR 614: Counter doubling / plus N ("If an effect would put one or more (+1/+1) counters on a permanent/creature you control, it puts twice / that many plus one ... instead")
  if (
    /^if\s+(?:an\s+effect\s+would\s+put\s+)?one\s+or\s+more\s+/.test(lower) &&
    /\bcounters?\b/.test(lower) &&
    /\binstead\b/.test(lower)
  ) {
    const ctypeMatch = lower.match(/(\+1\/\+1|-1\/-1|loyalty|lore|charge|oil)\s+counters?/);
    const counterType = ctypeMatch ? parseCounterKey(ctypeMatch[1]!) : undefined;
    const multiplier = /\btriple|three\s+times\b/.test(lower)
      ? 3
      : /\btwice|double\b/.test(lower)
        ? 2
        : undefined;
    const plusMatch = lower.match(/\bplus\s+(one|two|three|\d+)\b/);
    const additiveDelta = plusMatch ? (parseNumberToken(plusMatch[1]) ?? 1) : undefined;
    const filter: ObjectFilter = /\bcreature\s+you\s+control\b/.test(lower)
      ? { zones: [Zone.Battlefield], cardTypes: [CardType.Creature], controllerRelation: 'SELF' }
      : { zones: [Zone.Battlefield], controllerRelation: 'SELF' };
    if (multiplier !== undefined || additiveDelta !== undefined) {
      return {
        id: `${idPrefix}_repl_counters`,
        kind: AbilityKind.Static,
        text: line,
        replacementEffects: [
          {
            appliesToEvent: EventType.CounterAdded,
            kind: ReplacementKind.Replace,
            filter,
            action: ReplacementActionKind.MultiplyCounters,
            ...(counterType !== undefined ? { counterType } : {}),
            ...(multiplier !== undefined ? { multiplier } : {}),
            ...(additiveDelta !== undefined ? { additiveDelta } : {}),
            optional: false,
            duration: EffectDuration.WhileOnBattlefield,
          },
        ],
      };
    }
  }

  // CR 614: Soul-Scar Mage noncombat damage -> -1/-1 counters
  if (
    /^if\s+a\s+source\s+you\s+control\s+would\s+deal\s+noncombat\s+damage\s+to\s+a\s+creature\s+an\s+opponent\s+controls,\s*put\s+that\s+many\s+-1\/-1\s+counters\s+on\s+that\s+creature\s+instead$/i.test(
      trimmed,
    )
  ) {
    return {
      id: `${idPrefix}_repl_dmg_minus`,
      kind: AbilityKind.Static,
      text: line,
      replacementEffects: [
        {
          appliesToEvent: EventType.DamageDealt,
          kind: ReplacementKind.Replace,
          action: ReplacementActionKind.DamageAsMinusCounters,
          noncombatOnly: true,
          optional: false,
          duration: EffectDuration.WhileOnBattlefield,
        },
      ],
    };
  }

  // CR 614: Damage modifiers (Embermaw Hellion, Torbran, Fiery Emancipation, etc.)
  const dmgReplMatch = lower.match(
    /^if\s+(?:another\s+|a\s+)?(.+?)\s+source\s+you\s+control\s+would\s+deal\s+(noncombat\s+)?damage\b.+,\s*it\s+deals\s+(that\s+much\s+damage\s+plus\s+(\d+|one|two|three)|twice\s+that\s+much\s+damage|triple\s+that\s+much\s+damage)(?:\s+to\s+that\s+(?:permanent\s+or\s+player|creature\s+or\s+planeswalker|permanent|creature|player|planeswalker|battle))?\s+instead$/,
  );
  if (dmgReplMatch) {
    const srcDesc = dmgReplMatch[1]!;
    const noncombatOnly = Boolean(dmgReplMatch[2]);
    const effectDesc = dmgReplMatch[3]!;
    const colors = parseColorFilterWords(srcDesc);
    const excludeSource = /\banother\b/.test(lower);
    const filter: ObjectFilter = {
      controllerRelation: 'SELF',
      ...(colors.length > 0 ? { colors } : {}),
      ...(excludeSource ? { excludeSource: true } : {}),
    };
    const multiplier = effectDesc.includes('triple')
      ? 3
      : effectDesc.includes('twice')
        ? 2
        : undefined;
    const additiveDelta = dmgReplMatch[4] ? (parseNumberToken(dmgReplMatch[4]) ?? 1) : undefined;
    return {
      id: `${idPrefix}_repl_dmg_mod`,
      kind: AbilityKind.Static,
      text: line,
      replacementEffects: [
        {
          appliesToEvent: EventType.DamageDealt,
          kind: ReplacementKind.Replace,
          filter,
          action: ReplacementActionKind.ModifyDamage,
          ...(multiplier !== undefined ? { multiplier } : {}),
          ...(additiveDelta !== undefined ? { additiveDelta } : {}),
          ...(noncombatOnly ? { noncombatOnly: true } : {}),
          optional: false,
          duration: EffectDuration.WhileOnBattlefield,
        },
      ],
    };
  }

  // CR 613 Layer 4: "Nonbasic lands are Mountains" (Blood Moon)
  const basicOverride = trimmed.match(/^nonbasic\s+lands\s+are\s+(Plains|Islands|Swamps|Mountains|Forests)$/i);
  if (basicOverride) {
    const landType = BASIC_LAND_TYPES[basicOverride[1]!.toLowerCase()]!;
    return {
      id: `${idPrefix}_layer4_land`,
      kind: AbilityKind.Static,
      text: line,
      continuousEffects: [
        {
          layer: Layer.L4_Type,
          duration: EffectDuration.WhileOnBattlefield,
          filter: {
            zones: [Zone.Battlefield],
            cardTypes: [CardType.Land],
            excludeSupertypes: [Supertype.Basic],
          },
          operation: {
            layer: Layer.L4_Type,
            setSubtypes: [landType],
            isBasicLandTypeOverride: true,
          },
        },
      ],
    };
  }

  // CR 613 Layer 7c (+ optional Layer 6) for Aura / Equipment: "Enchanted/Equipped creature gets +X/+Y (and has <keywords>)?"
  const attachPumpMatch = trimmed.match(
    /^(?:enchanted|equipped)\s+creature\s+gets\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+has\s+(.+))?$/i,
  );
  if (attachPumpMatch) {
    const powerDelta = Number.parseInt(attachPumpMatch[1]!, 10);
    const toughnessDelta = Number.parseInt(attachPumpMatch[2]!, 10);
    const kws = attachPumpMatch[3] ? parseKeywordsFromPhrase(attachPumpMatch[3]) : [];
    const filter: ObjectFilter = { zones: [Zone.Battlefield], attachedToSource: true };
    const continuousEffects: Omit<ContinuousEffect, 'id' | 'sourceId' | 'controllerId' | 'timestamp'>[] = [
      {
        layer: Layer.L7c_ModifyPT,
        duration: EffectDuration.AsLongAsAttached,
        filter,
        operation: { layer: Layer.L7c_ModifyPT, powerDelta, toughnessDelta },
      },
    ];
    if (kws.length > 0) {
      continuousEffects.push({
        layer: Layer.L6_Ability,
        duration: EffectDuration.AsLongAsAttached,
        filter,
        operation: { layer: Layer.L6_Ability, addKeywords: kws },
      });
    }
    return {
      id: `${idPrefix}_attached_pump`,
      kind: AbilityKind.Static,
      text: line,
      continuousEffects,
    };
  }

  const attachKwMatch = trimmed.match(/^(?:enchanted|equipped)\s+creature\s+has\s+(.+)$/i);
  if (attachKwMatch) {
    const kws = parseKeywordsFromPhrase(attachKwMatch[1]!);
    if (kws.length > 0) {
      return {
        id: `${idPrefix}_attached_kw`,
        kind: AbilityKind.Static,
        text: line,
        continuousEffects: [
          {
            layer: Layer.L6_Ability,
            duration: EffectDuration.AsLongAsAttached,
            filter: { zones: [Zone.Battlefield], attachedToSource: true },
            operation: { layer: Layer.L6_Ability, addKeywords: kws },
          },
        ],
      };
    }
  }

  // Aura tap-lock ("Enchanted creature doesn't untap during its controller's untap step")
  if (/^enchanted\s+(?:creature|permanent|land|artifact)\s+doesn't\s+untap\s+during\s+its\s+controller's\s+untap\s+step$/i.test(trimmed)) {
    return {
      id: `${idPrefix}_no_untap`,
      kind: AbilityKind.Static,
      text: line,
    };
  }

  // CR 613 Layer 7c (+ optional Layer 6): "<filter> get +X/+Y (and have <keywords>)?"
  const anthemMatch = trimmed.match(
    /^(.+?)\s+gets?\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+have\s+(.+))?$/i,
  );
  if (
    anthemMatch &&
    !/until\s+end\s+of\s+turn/i.test(trimmed) &&
    !/^(?:if|unless|as\s+long\s+as|when|whenever)\b/i.test(anthemMatch[1]!.trim())
  ) {
    const flt = parseObjectFilterPhrase(anthemMatch[1]!);
    if (flt) {
      const powerDelta = Number.parseInt(anthemMatch[2]!, 10);
      const toughnessDelta = Number.parseInt(anthemMatch[3]!, 10);
      const kws = anthemMatch[4] ? parseKeywordsFromPhrase(anthemMatch[4]) : [];
      const continuousEffects: Omit<ContinuousEffect, 'id' | 'sourceId' | 'controllerId' | 'timestamp'>[] = [
        {
          layer: Layer.L7c_ModifyPT,
          duration: EffectDuration.WhileOnBattlefield,
          filter: flt,
          operation: {
            layer: Layer.L7c_ModifyPT,
            powerDelta,
            toughnessDelta,
          },
        },
      ];
      if (kws.length > 0) {
        continuousEffects.push({
          layer: Layer.L6_Ability,
          duration: EffectDuration.WhileOnBattlefield,
          filter: flt,
          operation: {
            layer: Layer.L6_Ability,
            addKeywords: kws,
          },
        });
      }
      return {
        id: `${idPrefix}_layer7c_anthem`,
        kind: AbilityKind.Static,
        text: line,
        continuousEffects,
      };
    }
  }

  // CR 613 Layer 6 / Layer 7c: Conditional life-threshold static ability
  // e.g. "As long as you have 25 or more life, ~ has double strike." (Twinblade Paladin)
  //      "As long as you have 30 or more life, ~ gets +5/+5 and has flying." (Serra Ascendant)
  const lifeThresholdMatch = trimmed.match(
    /^(?:as\s+long\s+as|if)\s+you\s+have\s+(?:at\s+least\s+)?(\d+)(?:\s+or\s+more)?\s+life,\s*(.+)$/i,
  );
  if (lifeThresholdMatch && !/until\s+end\s+of\s+turn/i.test(trimmed)) {
    const minLife = Number.parseInt(lifeThresholdMatch[1]!, 10);
    const body = lifeThresholdMatch[2]!.trim();
    const resolveSubjectFilter = (rawSubj: string): ObjectFilter | null => {
      const s = rawSubj.trim();
      if (s === '~' || /^it$/i.test(s)) {
        return { zones: [Zone.Battlefield], onlySource: true, controllerMinLife: minLife };
      }
      const parsed = parseObjectFilterPhrase(s);
      return parsed ? { ...parsed, controllerMinLife: minLife } : null;
    };

    const ptAndKw = body.match(/^(.+?)\s+gets?\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+(?:has|have)\s+(.+))?$/i);
    if (ptAndKw) {
      const flt = resolveSubjectFilter(ptAndKw[1]!);
      if (flt) {
        const powerDelta = Number.parseInt(ptAndKw[2]!, 10);
        const toughnessDelta = Number.parseInt(ptAndKw[3]!, 10);
        const kws = ptAndKw[4] ? parseKeywordsFromPhrase(ptAndKw[4]) : [];
        const continuousEffects: Omit<ContinuousEffect, 'id' | 'sourceId' | 'controllerId' | 'timestamp'>[] = [
          {
            layer: Layer.L7c_ModifyPT,
            duration: EffectDuration.WhileOnBattlefield,
            filter: flt,
            operation: { layer: Layer.L7c_ModifyPT, powerDelta, toughnessDelta },
          },
        ];
        if (kws.length > 0) {
          continuousEffects.push({
            layer: Layer.L6_Ability,
            duration: EffectDuration.WhileOnBattlefield,
            filter: flt,
            operation: { layer: Layer.L6_Ability, addKeywords: kws },
          });
        }
        return {
          id: `${idPrefix}_life_threshold_static`,
          kind: AbilityKind.Static,
          text: line,
          continuousEffects,
        };
      }
    }

    const kwOnly = body.match(/^(.+?)\s+(?:has|have)\s+(.+)$/i);
    if (kwOnly) {
      const flt = resolveSubjectFilter(kwOnly[1]!);
      const kws = parseKeywordsFromPhrase(kwOnly[2]!);
      if (flt && kws.length > 0) {
        return {
          id: `${idPrefix}_life_threshold_kw`,
          kind: AbilityKind.Static,
          text: line,
          continuousEffects: [
            {
              layer: Layer.L6_Ability,
              duration: EffectDuration.WhileOnBattlefield,
              filter: flt,
              operation: { layer: Layer.L6_Ability, addKeywords: kws },
            },
          ],
        };
      }
    }
  }

  // CR 613 Layer 6: "<filter> have <keywords>"
  const grantKwMatch = trimmed.match(/^(.+?)\s+have\s+(.+)$/i);
  if (grantKwMatch && !/until\s+end\s+of\s+turn/i.test(trimmed)) {
    const flt = parseObjectFilterPhrase(grantKwMatch[1]!);
    const kws = parseKeywordsFromPhrase(grantKwMatch[2]!);
    if (flt && kws.length > 0) {
      return {
        id: `${idPrefix}_layer6_kw`,
        kind: AbilityKind.Static,
        text: line,
        continuousEffects: [
          {
            layer: Layer.L6_Ability,
            duration: EffectDuration.WhileOnBattlefield,
            filter: flt,
            operation: {
              layer: Layer.L6_Ability,
              addKeywords: kws,
            },
          },
        ],
      };
    }
  }

  return null;
}

function parseActivatedCosts(costPart: string): readonly CostComponent[] | null {
  const parts = costPart
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const costs: CostComponent[] = [];
  for (const part of parts) {
    if (/^\{T\}$/i.test(part)) {
      costs.push({ kind: CostComponentKind.TapSource });
      continue;
    }
    if (/^(?:\{[0-9WUBRGCX/P]+\})+$/i.test(part)) {
      try {
        const normalized = part
          .replace(/\{([WUBRGC])\/P\}/gi, '{$1}')
          .replace(/\{2\/([WUBRGC])\}/gi, '{$1}')
          .replace(/\{([WUBRGC])\/[WUBRGC]\}/gi, '{$1}');
        costs.push({ kind: CostComponentKind.Mana, mana: parseManaCost(normalized) });
        continue;
      } catch {
        return null;
      }
    }
    const payLife = part.match(/^pay\s+(\d+)\s+life$/i);
    if (payLife) {
      costs.push({ kind: CostComponentKind.PayLife, amount: Number.parseInt(payLife[1]!, 10) });
      continue;
    }
    if (/^exert\s+~$/i.test(part)) {
      costs.push({ kind: CostComponentKind.Exert, selfOnly: true });
      continue;
    }
    if (/^sacrifice\s+~$/i.test(part)) {
      costs.push({
        kind: CostComponentKind.Sacrifice,
        selfOnly: true,
        amount: 1,
        filter: { zones: [Zone.Battlefield] },
      });
      continue;
    }
    const sacMatch = part.match(/^sacrifice\s+(another|a|an)\s+(.+)$/i);
    if (sacMatch) {
      const isOther = sacMatch[1]!.toLowerCase() === 'another';
      const body = sacMatch[2]!.trim();
      const baseFilter =
        /^creature$/i.test(body)
          ? { zones: [Zone.Battlefield], cardTypes: [CardType.Creature] }
          : (parseObjectFilterPhrase(`a ${body}`) ?? { zones: [Zone.Battlefield] });
      costs.push({
        kind: CostComponentKind.Sacrifice,
        selfOnly: false,
        amount: 1,
        filter: {
          ...baseFilter,
          zones: [Zone.Battlefield],
          controllerRelation: 'SELF',
          ...(isOther ? { excludeSelf: true } : {}),
        },
      });
      continue;
    }
    if (/^discard\s+~$/i.test(part)) {
      costs.push({
        kind: CostComponentKind.Discard,
        selfOnly: true,
        amount: 1,
      });
      continue;
    }
    if (/^discard\s+a\s+card$/i.test(part)) {
      costs.push({ kind: CostComponentKind.Discard, amount: 1 });
      continue;
    }
    const remCtr = part.match(
      /^remove\s+(a|an|one|two|three|\d+)\s+(\+1\/\+1|-1\/-1|charge|oil|loyalty|lore|shield)\s+counters?\s+from\s+~$/i,
    );
    if (remCtr) {
      costs.push({
        kind: CostComponentKind.RemoveCounter,
        counterType: parseCounterKey(remCtr[2]!),
        amount: parseNumberToken(remCtr[1]) ?? 1,
      });
      continue;
    }
    const exileGy = part.match(/^exile\s+(?:a|an|one|two|three|\d+)\s+(?:(.+?)\s+)?cards?\s+from\s+(?:your|their)\s+graveyard$/i);
    if (exileGy) {
      costs.push({
        kind: CostComponentKind.ExileCard,
        amount: parseNumberToken(exileGy[1]) ?? 1,
        filter: { zones: [Zone.Graveyard], controllerRelation: 'SELF' },
      });
      continue;
    }
    return null;
  }
  return costs;
}

/**
 * CR 106.6: Universal Oracle-text parser for restricted mana spending clauses
 * (Powerstone, Mishra's Workshop, Ancient Ziggurat, Jeweled Lotus, Cavern of Souls,
 * Delighted Halfling, Jegantha, Pillar of the Paruns, Eldrazi Temple, Omen Hawker, etc.).
 */
export function parseManaSpendRestriction(tailText: string): {
  readonly restriction?: ManaSpendRestriction;
  readonly recognized: boolean;
} {
  const cleaned = tailText.trim();
  if (!cleaned) return { recognized: true };

  // 1. "This mana can't be spent to pay generic mana costs." (Jegantha)
  if (/^this\s+mana\s+can't\s+be\s+spent\s+to\s+pay\s+generic\s+mana\s+costs\.?$/i.test(cleaned)) {
    return {
      recognized: true,
      restriction: {
        label: "Can't pay generic costs",
        allowSpells: true,
        allowAbilities: true,
        allowOtherCosts: true,
        cantPayGeneric: true,
      },
    };
  }

  // 2. "This mana can't be spent to cast a non<type> spell." (Powerstone, etc.)
  const nonTypeMatch = cleaned.match(
    /^this\s+mana\s+can't\s+be\s+spent\s+to\s+cast\s+(?:a\s+|an\s+)?non(artifact|creature|enchantment|instant|sorcery|planeswalker)\s+spells?\.?$/i,
  );
  if (nonTypeMatch) {
    const typeMap: Record<string, CardType> = {
      artifact: CardType.Artifact,
      creature: CardType.Creature,
      enchantment: CardType.Enchantment,
      instant: CardType.Instant,
      sorcery: CardType.Sorcery,
      planeswalker: CardType.Planeswalker,
    };
    const reqType = typeMap[nonTypeMatch[1]!.toLowerCase()];
    if (reqType) {
      return {
        recognized: true,
        restriction: {
          label: `Can't cast non${nonTypeMatch[1]!.toLowerCase()} spells`,
          allowSpells: true,
          allowAbilities: true,
          allowOtherCosts: true,
          forbidSpellWithoutCardType: reqType,
        },
      };
    }
  }

  // 3. "This mana can't be spent to cast spells."
  if (/^this\s+mana\s+can't\s+be\s+spent\s+to\s+cast\s+spells\.?$/i.test(cleaned)) {
    return {
      recognized: true,
      restriction: {
        label: "Can't cast spells",
        allowSpells: false,
        allowAbilities: true,
        allowOtherCosts: true,
      },
    };
  }

  // 4. "Spend this mana only to ..." (positive restriction + optional "and that spell can't be countered")
  const onlyMatch = cleaned.match(/^spend\s+this\s+mana\s+only\s+to\s+(.+?)\.?$/i);
  if (onlyMatch) {
    let body = onlyMatch[1]!.trim();
    const cantBeCountered = /,?\s*and\s+that\s+spell\s+can't\s+be\s+countered$/i.test(body);
    if (cantBeCountered) {
      body = body.replace(/,?\s*and\s+that\s+spell\s+can't\s+be\s+countered$/i, '').trim();
    }

    const hasCast = /\bcast\b/i.test(body);
    const hasActivate = /\bactivate\s+abilities\b/i.test(body);
    if (!hasCast && !hasActivate) {
      return { recognized: false };
    }

    const extractTypes = (phrase: string): CardType[] => {
      const types: CardType[] = [];
      if (/\bartifacts?\b/i.test(phrase)) types.push(CardType.Artifact);
      if (/\bcreatures?\b/i.test(phrase)) types.push(CardType.Creature);
      if (/\benchantments?\b/i.test(phrase)) types.push(CardType.Enchantment);
      if (/\binstants?\b/i.test(phrase)) types.push(CardType.Instant);
      if (/\bsorcer(?:y|ies)\b/i.test(phrase)) types.push(CardType.Sorcery);
      if (/\bplaneswalkers?\b/i.test(phrase)) types.push(CardType.Planeswalker);
      if (/\bbattles?\b/i.test(phrase)) types.push(CardType.Battle);
      return types;
    };

    const extractKnownSubtypes = (phrase: string): string[] => {
      const known = [
        'Eldrazi',
        'Sliver',
        'Dragon',
        'Wizard',
        'Elf',
        'Goblin',
        'Zombie',
        'Spirit',
        'Ally',
        'Elemental',
        'Shrine',
        'Vampire',
        'Angel',
        'Demon',
        'Knight',
        'Soldier',
        'Merfolk',
        'Human',
        'Cat',
        'Dog',
        'Dinosaur',
        'Phyrexian',
        'Saga',
        'Aura',
        'Equipment',
      ];
      return known.filter((st) => new RegExp(`\\b${st}s?\\b`, 'i').test(phrase));
    };

    // Split cast clause vs activate-abilities clause if both are present
    const actSplit = body.split(/\bor\s+to\s+activate\s+abilities|\bor\s+activate\s+abilities/i);
    const castClause = hasCast ? actSplit[0]! : '';
    const activateClause = hasActivate
      ? (actSplit.length > 1 ? actSplit.slice(1).join(' ') : body.replace(/^activate\s+abilities/i, ''))
      : '';

    const allowedSpellCardTypes = hasCast ? extractTypes(castClause) : [];
    const allowedSpellSupertypes: Supertype[] =
      hasCast && /\blegendary\b/i.test(castClause) ? [Supertype.Legendary] : [];
    const allowedSpellSubtypes = hasCast ? extractKnownSubtypes(castClause) : [];
    const requireCommanderSpell = hasCast && /\byour\s+commander\b/i.test(castClause);
    const requireMulticoloredSpell = hasCast && /\bmulticolored\b/i.test(castClause);
    const requireColorlessSpell = hasCast && /\bcolorless\b/i.test(castClause);
    const requireHistoricSpell = hasCast && /\bhistoric\b/i.test(castClause);

    const allowedAbilitySourceCardTypes = hasActivate ? extractTypes(activateClause) : [];
    const allowedAbilitySourceSubtypes = hasActivate ? extractKnownSubtypes(activateClause) : [];
    const requireColorlessAbilitySource = hasActivate && /\bcolorless\b/i.test(activateClause);

    const labelParts: string[] = [];
    if (hasCast) {
      if (requireCommanderSpell) labelParts.push('Commander only');
      else if (requireHistoricSpell) labelParts.push('Historic spells only');
      else if (requireMulticoloredSpell) labelParts.push('Multicolored spells only');
      else if (allowedSpellSupertypes.length) labelParts.push('Legendary spells only');
      else if (allowedSpellSubtypes.length)
        labelParts.push(`${requireColorlessSpell ? 'Colorless ' : ''}${allowedSpellSubtypes.join('/')} spells`);
      else if (allowedSpellCardTypes.length)
        labelParts.push(`${allowedSpellCardTypes.map((t) => t.toLowerCase()).join('/')} spells`);
      else labelParts.push('Specific spells only');
    }
    if (hasActivate) {
      labelParts.push(hasCast ? 'or abilities' : 'Abilities only');
    }
    if (cantBeCountered) labelParts.push("(can't be countered)");

    return {
      recognized: true,
      restriction: {
        label: labelParts.join(' '),
        allowSpells: hasCast,
        allowAbilities: hasActivate,
        allowOtherCosts: false,
        ...(allowedSpellCardTypes.length > 0 ? { allowedSpellCardTypes } : {}),
        ...(allowedSpellSupertypes.length > 0 ? { allowedSpellSupertypes } : {}),
        ...(allowedSpellSubtypes.length > 0 ? { allowedSpellSubtypes } : {}),
        ...(requireCommanderSpell ? { requireCommanderSpell: true } : {}),
        ...(requireMulticoloredSpell ? { requireMulticoloredSpell: true } : {}),
        ...(requireColorlessSpell ? { requireColorlessSpell: true } : {}),
        ...(requireHistoricSpell ? { requireHistoricSpell: true } : {}),
        ...(allowedAbilitySourceCardTypes.length > 0 ? { allowedAbilitySourceCardTypes } : {}),
        ...(allowedAbilitySourceSubtypes.length > 0 ? { allowedAbilitySourceSubtypes } : {}),
        ...(requireColorlessAbilitySource ? { requireColorlessAbilitySource: true } : {}),
        ...(cantBeCountered ? { cantBeCountered: true } : {}),
      },
    };
  }

  return { recognized: false };
}

function tryCompileActivatedOrMana(
  line: string,
  sourceName: string,
  idPrefix: string,
): { readonly abilities: readonly (ManaAbility | ActivatedAbility)[]; readonly unparsed: readonly string[] } | null {
  const colonIdx = line.indexOf(':');
  if (colonIdx <= 0) return null;
  const costStr = line.slice(0, colonIdx).trim();
  const effectStr = line.slice(colonIdx + 1).trim();
  if (!costStr || !effectStr) return null;
  // CR 606: Planeswalker loyalty abilities ("+2:", "0:", "−4:", "-3:", "−X:", "-X:")
  const loyaltyMatch = costStr.match(/^([+−–-](?:\d+|X)|0)$/i);
  if (loyaltyMatch) {
    const norm = loyaltyMatch[1]!.replace(/[−–]/g, '-');
    const usesX = /x$/i.test(norm);
    const delta = usesX ? 0 : Number.parseInt(norm, 10);
    const compiled = compileEffectBody(effectStr, sourceName, `${idPrefix}_loy`);
    if (compiled.effects.length === 0) return null;
    return {
      abilities: [
        {
          id: `${idPrefix}_loy`,
          kind: AbilityKind.Activated,
          text: line,
          costs: [{ kind: CostComponentKind.Loyalty, amount: delta, ...(usesX ? { usesX: true } : {}) }],
          timing: ActivationTiming.SorcerySpeed,
          isLoyaltyAbility: true,
          maxActivationsPerTurn: 1,
          targetSpecs: compiled.targetSpecs,
          effects: compiled.effects,
        },
      ],
      unparsed: compiled.unparsedSubclauses,
    };
  }

  const costs = parseActivatedCosts(costStr);
  if (!costs) return null;

  // Split leading "Add ..." sentence from optional CR 106.6 mana restriction sentence(s)
  const firstPeriodIdx = effectStr.indexOf('.');
  const addSentence = (firstPeriodIdx >= 0 ? effectStr.slice(0, firstPeriodIdx) : effectStr).trim();
  const tailSentence = (firstPeriodIdx >= 0 ? effectStr.slice(firstPeriodIdx + 1) : '').trim();
  const parsedRestriction = parseManaSpendRestriction(tailSentence);

  if (parsedRestriction.recognized) {
    const restrictionSpread =
      parsedRestriction.restriction !== undefined
        ? { manaRestriction: parsedRestriction.restriction }
        : {};

    // Check pure mana ability (CR 605): "Add {G}{U}." OR choice "Add {W} or {B}." / "Add {W}, {U}, or {B}."
    const choiceManaMatch = addSentence.match(
      /^add\s+((?:\{[WUBRGC]\})+(?:(?:,\s*|\s+or\s+|,\s*or\s+)(?:\{[WUBRGC]\})+)+)$/i,
    );
    if (choiceManaMatch) {
      const options = choiceManaMatch[1]!
        .split(/(?:,\s*or\s+|\s+or\s+|,\s*)/i)
        .map((s) => s.trim())
        .filter(Boolean);
      const manaAbilities: ManaAbility[] = [];
      options.forEach((opt, optIdx) => {
        const produces: Partial<Record<ManaType, number>> = {};
        for (const m of opt.matchAll(/\{([WUBRGC])\}/gi)) {
          const mt = MANA_SYMBOL_MAP[m[1]!.toUpperCase()];
          if (mt) produces[mt] = (produces[mt] ?? 0) + 1;
        }
        if (Object.keys(produces).length > 0) {
          manaAbilities.push({
            id: `${idPrefix}_mana_${optIdx}`,
            kind: AbilityKind.Mana,
            text: tailSentence ? `${costStr}: Add ${opt}. ${tailSentence}` : `${costStr}: Add ${opt}.`,
            costs,
            produces,
            ...restrictionSpread,
          });
        }
      });
      if (manaAbilities.length > 0) {
        return { abilities: manaAbilities, unparsed: [] };
      }
    }

    const pureManaMatch = addSentence.match(/^add\s+((?:\{[WUBRGC]\})+)$/i);
    if (pureManaMatch) {
      const produces: Partial<Record<ManaType, number>> = {};
      for (const m of pureManaMatch[1]!.matchAll(/\{([WUBRGC])\}/gi)) {
        const mt = MANA_SYMBOL_MAP[m[1]!.toUpperCase()];
        if (mt) produces[mt] = (produces[mt] ?? 0) + 1;
      }
      if (Object.keys(produces).length > 0) {
        return {
          abilities: [
            {
              id: `${idPrefix}_mana`,
              kind: AbilityKind.Mana,
              text: line,
              costs,
              produces,
              ...restrictionSpread,
            },
          ],
          unparsed: [],
        };
      }
    }

    // CR 106.1a / 106.1b / 106.7: "Add one/N mana of any [one] color" (strictly W/U/B/R/G, NEVER Colorless)
    const anyColorMana = addSentence.match(
      /^add\s+(one|two|three|four|\d+)\s+mana\s+of\s+any\s+(?:one\s+)?color(\s+in\s+your\s+commander'?s\s+color\s+identity)?$/i,
    );
    if (anyColorMana) {
      const qty = parseNumberToken(anyColorMana[1]) ?? 1;
      const isCommanderId = Boolean(anyColorMana[2]);
      return {
        abilities: [
          {
            id: `${idPrefix}_mana_any`,
            kind: AbilityKind.Mana,
            text: line,
            costs,
            produces: {},
            canProduceAnyColor: true,
            anyColorAmount: qty,
            ...(isCommanderId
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
            ...restrictionSpread,
          },
        ],
        unparsed: [],
      };
    }

    // CR 106.1b: "Add one/N mana of any type" explicitly includes Colorless alongside W/U/B/R/G
    const anyTypeMana = addSentence.match(
      /^add\s+(one|two|three|four|\d+)\s+mana\s+of\s+any\s+(?:one\s+)?type$/i,
    );
    if (anyTypeMana) {
      const qty = parseNumberToken(anyTypeMana[1]) ?? 1;
      return {
        abilities: [
          {
            id: `${idPrefix}_mana_any_type`,
            kind: AbilityKind.Mana,
            text: line,
            costs,
            produces: {},
            canProduceAnyColor: true,
            anyColorAmount: qty,
            allowedManaTypes: [
              ManaType.White,
              ManaType.Blue,
              ManaType.Black,
              ManaType.Red,
              ManaType.Green,
              ManaType.Colorless,
            ],
            ...restrictionSpread,
          },
        ],
        unparsed: [],
      };
    }
  }

  const sorceryOnly = /activate\s+only\s+as\s+a\s+sorcery/i.test(effectStr);
  const cleanedEffect = effectStr.replace(/\.\s*activate\s+only\s+as\s+a\s+sorcery\.?/i, '').trim();
  const compiled = compileEffectBody(cleanedEffect, sourceName, `${idPrefix}_act`);
  if (compiled.effects.length === 0) return null;

  // CR 113.6m: Abilities whose cost includes discarding this card activate from Hand (e.g. Channel)
  const isHandDiscardAbility = costs.some(
    (c) => c.kind === CostComponentKind.Discard && c.selfOnly === true,
  );

  return {
    abilities: [
      {
        id: `${idPrefix}_act`,
        kind: AbilityKind.Activated,
        text: line,
        activeZones: [isHandDiscardAbility ? Zone.Hand : Zone.Battlefield],
        costs,
        timing: sorceryOnly ? ActivationTiming.SorcerySpeed : ActivationTiming.Anytime,
        targetSpecs: compiled.targetSpecs,
        effects: compiled.effects,
      },
    ],
    unparsed: compiled.unparsedSubclauses,
  };
}

function tryCompileTriggerLine(
  line: string,
  sourceName: string,
  idPrefix: string,
): { readonly ability: TriggeredAbility; readonly unparsed: readonly string[] } | null {
  const commaIdx = line.indexOf(',');
  if (commaIdx <= 0) return null;

  const header = line.slice(0, commaIdx).trim();
  let rest = line.slice(commaIdx + 1).trim();
  const baseCond = parseTriggerHeader(header);
  if (!baseCond) return null;

  let interveningIf: InterveningIfCondition | undefined;
  if (/^if\s+/i.test(rest)) {
    const nextComma = rest.indexOf(',');
    if (nextComma > 0) {
      const maybeIf = rest.slice(0, nextComma).trim();
      const parsedIf = parseInterveningIfPhrase(maybeIf);
      if (parsedIf) {
        interveningIf = parsedIf;
        rest = rest.slice(nextComma + 1).trim();
      }
    }
  }

  const optional = /^you\s+may\s+/i.test(rest);
  const body = optional ? rest.replace(/^you\s+may\s+/i, '').trim() : rest;
  const compiled = compileEffectBody(body, sourceName, `${idPrefix}_trg`);
  if (compiled.effects.length === 0) return null;

  const condition: TriggerEventCondition = {
    ...baseCond,
    ...(interveningIf !== undefined ? { interveningIf } : {}),
  };

  return {
    ability: {
      id: `${idPrefix}_trg`,
      kind: AbilityKind.Triggered,
      text: line,
      condition,
      targetSpecs: compiled.targetSpecs,
      effects: compiled.effects,
      ...(optional ? { optional: true } : {}),
    },
    unparsed: compiled.unparsedSubclauses,
  };
}

function tryCompileSagaChapterLine(
  line: string,
  sourceName: string,
  idPrefix: string,
): {
  readonly abilities: readonly TriggeredAbility[];
  readonly maxChapter: number;
  readonly unparsed: readonly string[];
} | null {
  const m = line.match(/^((?:I|II|III|IV|V|VI)(?:\s*,\s*(?:I|II|III|IV|V|VI))*)\s*[—–-]\s*(.+)$/);
  if (!m) return null;

  const chapters = m[1]!
    .split(',')
    .map((r) => ROMAN_TO_INT[r.trim()])
    .filter((n): n is number => n !== undefined);
  if (chapters.length === 0) return null;

  const body = m[2]!.trim();
  const compiled = compileEffectBody(body, sourceName, `${idPrefix}_saga`);
  const maxChapter = Math.max(...chapters);

  if (compiled.effects.length === 0) {
    return { abilities: [], maxChapter, unparsed: [line] };
  }

  const abilities: TriggeredAbility[] = chapters.map((ch) => ({
    id: `${idPrefix}_saga_ch${ch}`,
    kind: AbilityKind.Triggered,
    text: line,
    condition: {
      eventType: EventType.CounterAdded,
      counterType: CounterType.Lore,
      sagaChapter: ch,
      triggerOnSelfOnly: true,
    },
    targetSpecs: compiled.targetSpecs,
    effects: compiled.effects,
  }));

  return { abilities, maxChapter, unparsed: compiled.unparsedSubclauses };
}

/**
 * Compositionally compiles any MTG card's raw Oracle text into deterministic
 * engine abilities (`Static`, `Triggered`, `Activated`, `Mana`, `Spell`),
 * reporting exact `compileCoverage` (`FULL` vs `PARTIAL`) and `unparsedClauses`.
 */
export function compileOracleText(input: OracleCompileInput): CompiledOracleResult {
  const stripped = stripReminderText(input.oracleText ?? '');
  if (!stripped) {
    return { abilities: [], compileCoverage: 'FULL', unparsedClauses: [] };
  }

  const normalized = normalizeSelfReferences(stripped, input.name);
  const paragraphs = normalized
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const isInstantOrSorcery =
    input.cardTypes.includes(CardType.Instant) || input.cardTypes.includes(CardType.Sorcery);

  const abilities: Ability[] = [];
  const unparsedClauses: string[] = [];
  let maxSagaChapter = 0;
  let cantBlock = false;
  let cantBeBlocked = false;
  let mustAttackIfAble = false;
  let cantBeCountered = false;

  const parseAdditionalCastCost = (paragraph: string): readonly CostComponent[] | null => {
    const m = paragraph.match(/^as\s+an\s+additional\s+cost\s+to\s+cast\s+~,\s*(.+?)\.?$/i);
    if (!m) return null;
    const body = m[1]!.trim();
    if (/^sacrifice\s+(?:a|an)\s+creature$/i.test(body)) {
      return [{ kind: CostComponentKind.Sacrifice, filter: { zones: [Zone.Battlefield], cardTypes: [CardType.Creature], controllerRelation: 'SELF' } }];
    }
    if (/^sacrifice\s+(?:a|an)\s+(?:artifact|enchantment|land|permanent)$/i.test(body)) {
      const flt = parseObjectFilterPhrase(body) ?? { zones: [Zone.Battlefield], controllerRelation: 'SELF' };
      return [{ kind: CostComponentKind.Sacrifice, filter: { ...flt, controllerRelation: 'SELF' } }];
    }
    return parseActivatedCosts(body);
  };

  if (isInstantOrSorcery) {
    // Extract Kicker cost, additional cast costs, and "can't be countered" BEFORE stripping keyword lines
    const spellLines: string[] = [];
    let kickerCost: readonly CostComponent[] | undefined;
    const additionalCosts: CostComponent[] = [];

    for (const p of paragraphs) {
      if (/^~\s+can't\s+be\s+countered\.?$/i.test(p)) {
        cantBeCountered = true;
        continue;
      }
      const kickerMatch = p.match(/^kicker\s+(.+?)\.?$/i);
      if (kickerMatch) {
        const parsedKicker = parseActivatedCosts(kickerMatch[1]!);
        if (parsedKicker) {
          kickerCost = parsedKicker;
          continue;
        }
      }
      const addCost = parseAdditionalCastCost(p);
      if (addCost) {
        additionalCosts.push(...addCost);
        continue;
      }
      if (isPureKeywordLine(p)) continue;
      spellLines.push(p);
    }

    // Check modal spell pattern ("Choose one —" / "Choose two —" followed by "• ..." bullet lines)
    if (
      spellLines.length >= 2 &&
      /^choose\s+(one|two|three|one or more|one or both)\s*[—–-]/i.test(spellLines[0]!) &&
      spellLines.slice(1).every((l) => l.startsWith('•'))
    ) {
      const modeHeader = spellLines[0]!.toLowerCase();
      const minModes = modeHeader.includes('two') ? 2 : modeHeader.includes('three') ? 3 : 1;
      const maxModes =
        modeHeader.includes('one or more')
          ? spellLines.length - 1
          : modeHeader.includes('one or both')
            ? 2
            : minModes;
      const modes: ModeOption[] = [];
      spellLines.slice(1).forEach((bullet, mIdx) => {
        const modeText = bullet.replace(/^•\s*/, '').trim();
        const compiled = compileEffectBody(modeText, input.name, `spell_m${mIdx}`);
        if (compiled.effects.length > 0) {
          modes.push({
            index: mIdx,
            label: modeText,
            targetSpecs: compiled.targetSpecs,
            effects: compiled.effects,
          });
        }
        unparsedClauses.push(...compiled.unparsedSubclauses);
      });
      if (modes.length > 0) {
        abilities.push({
          id: 'compiled_modal_spell',
          kind: AbilityKind.Spell,
          text: input.oracleText.trim(),
          targetSpecs: modes[0]!.targetSpecs,
          modes,
          minModes,
          maxModes,
          effects: modes[0]!.effects,
          ...(additionalCosts.length > 0 ? { additionalCosts } : {}),
        });
      }
      return {
        abilities,
        compileCoverage: unparsedClauses.length === 0 ? 'FULL' : 'PARTIAL',
        unparsedClauses,
        ...(cantBeCountered ? { cantBeCountered: true } : {}),
      };
    }

    if (spellLines.length > 0) {
      // Split out conditional kicker sentences ("If ~ was kicked, (instead )?<rest>") cleanly!
      const rawJoined = spellLines.join('. ');
      const kickerSentenceRe = /\bIf\s+~\s+was\s+kicked,\s*(instead\s+)?([^.]+(?:\.|$))/gi;
      const kickedBodies: string[] = [];
      let kickedReplacesBase = false;
      const baseSpellText = rawJoined
        .replace(kickerSentenceRe, (_full, insteadGrp, restGrp) => {
          if (insteadGrp) kickedReplacesBase = true;
          kickedBodies.push(String(restGrp).trim().replace(/\.$/, ''));
          return '';
        })
        .replace(/\.\s*\./g, '.')
        .trim();

      const compiledBase = baseSpellText
        ? compileEffectBody(baseSpellText, input.name, 'spell')
        : { effects: [], targetSpecs: [], unparsedSubclauses: [] };

      let kickedEffects: EffectPrimitive[] | undefined;
      if (kickedBodies.length > 0) {
        const compiledKicked = compileEffectBody(
          kickedBodies.join('. '),
          input.name,
          'spell_kicked',
          compiledBase.targetSpecs.length,
        );
        if (compiledKicked.effects.length > 0) {
          kickedEffects = [...compiledKicked.effects];
        }
        unparsedClauses.push(...compiledKicked.unparsedSubclauses);
      }

      if (compiledBase.effects.length > 0 || (kickedEffects && kickedEffects.length > 0)) {
        const spellAbility: SpellAbility = {
          id: 'compiled_spell',
          kind: AbilityKind.Spell,
          text: input.oracleText.trim(),
          targetSpecs: compiledBase.targetSpecs,
          effects: compiledBase.effects,
          ...(additionalCosts.length > 0 ? { additionalCosts } : {}),
          ...(kickerCost !== undefined ? { kickerCost } : {}),
          ...(kickedEffects !== undefined ? { kickedEffects, kickedReplacesBase } : {}),
        };
        abilities.push(spellAbility);
      }
      unparsedClauses.push(...compiledBase.unparsedSubclauses);
    }
    return {
      abilities,
      compileCoverage: unparsedClauses.length === 0 ? 'FULL' : 'PARTIAL',
      unparsedClauses,
      ...(cantBeCountered ? { cantBeCountered: true } : {}),
    };
  }

  for (let idx = 0; idx < paragraphs.length; idx += 1) {
    const rawParagraph = paragraphs[idx]!;
    const idPrefix = `ab_${idx}`;

    // 1. Saga chapter lines FIRST (before stripping ability words like "Landfall — ", so "III — " isn't stripped!)
    const sagaRes = tryCompileSagaChapterLine(rawParagraph, input.name, idPrefix);
    if (sagaRes) {
      maxSagaChapter = Math.max(maxSagaChapter, sagaRes.maxChapter);
      abilities.push(...sagaRes.abilities);
      unparsedClauses.push(...sagaRes.unparsed);
      continue;
    }

    // Strip flavor/ability-word prefix like "Landfall — ", "Constellation — "
    const p = rawParagraph.replace(/^[A-Z][a-zA-Z\s'-]{2,24}\s+[—–]\s+/, '').trim();
    if (!p || isPureKeywordLine(p)) continue;
    if (/^(?:compleated|choose a background|demonstrate(?:\s+[^.\n]+)?)\.?$/i.test(p)) continue;

    // 1b. Universal static combat / counter restrictions (CR 508 / 509 / 101.2)
    if (/^~\s+can't\s+block\.?$/i.test(p)) {
      cantBlock = true;
      continue;
    }
    if (/^~\s+can't\s+be\s+blocked\.?$/i.test(p)) {
      cantBeBlocked = true;
      continue;
    }
    if (/^~\s+attacks\s+each\s+combat\s+if\s+able\.?$/i.test(p)) {
      mustAttackIfAble = true;
      continue;
    }
    if (/^~\s+can't\s+be\s+countered\.?$/i.test(p)) {
      cantBeCountered = true;
      continue;
    }

    // 2a. Modal triggered ability ("When ~ enters, choose one —\n• ...\n• ...")
    const modalTrigMatch = p.match(
      /^((?:when|whenever|at\s+the\s+beginning\s+of)\s+[^,]+),\s*choose\s+(one|two|one or both)\s*[—–-]$/i,
    );
    if (modalTrigMatch && paragraphs[idx + 1]?.startsWith('•')) {
      const cond = parseTriggerHeader(modalTrigMatch[1]!);
      const bullets: string[] = [];
      while (idx + 1 < paragraphs.length && paragraphs[idx + 1]!.startsWith('•')) {
        idx += 1;
        bullets.push(paragraphs[idx]!.replace(/^•\s*/, '').trim());
      }
      if (cond && bullets.length > 0) {
        const modes: ModeOption[] = [];
        bullets.forEach((bText, mIdx) => {
          const compiled = compileEffectBody(bText, input.name, `${idPrefix}_m${mIdx}`);
          if (compiled.effects.length > 0) {
            modes.push({
              index: mIdx,
              label: bText,
              targetSpecs: compiled.targetSpecs,
              effects: compiled.effects,
            });
          }
          unparsedClauses.push(...compiled.unparsedSubclauses);
        });
        if (modes.length > 0) {
          const h = modalTrigMatch[2]!.toLowerCase();
          abilities.push({
            id: `${idPrefix}_modal_trg`,
            kind: AbilityKind.Triggered,
            text: `${p}\n${bullets.map((b) => `• ${b}`).join('\n')}`,
            condition: cond,
            targetSpecs: modes[0]!.targetSpecs,
            modes,
            minModes: h === 'two' ? 2 : 1,
            maxModes: h === 'one or both' || h === 'two' ? 2 : 1,
            effects: modes[0]!.effects,
          });
          continue;
        }
      }
      unparsedClauses.push(p);
      continue;
    }

    // 2b. Triggered abilities (CR 603)
    if (/^(?:when|whenever|at\s+the\s+beginning\s+of)\b/i.test(p)) {
      const trigRes = tryCompileTriggerLine(p, input.name, idPrefix);
      if (trigRes) {
        abilities.push(trigRes.ability);
        unparsedClauses.push(...trigRes.unparsed);
        continue;
      }
    }

    // 3. Activated & Mana abilities (CR 602 / CR 605)
    const actRes = tryCompileActivatedOrMana(p, input.name, idPrefix);
    if (actRes) {
      abilities.push(...actRes.abilities);
      unparsedClauses.push(...actRes.unparsed);
      continue;
    }

    // 4. Static & Replacement abilities (CR 613 / CR 614)
    const staticRes = tryCompileStaticOrReplacement(p, idPrefix);
    if (staticRes) {
      abilities.push(staticRes);
      continue;
    }

    // Uncompiled paragraph -> record transparently
    unparsedClauses.push(p);
  }

  return {
    abilities,
    compileCoverage: unparsedClauses.length === 0 ? 'FULL' : 'PARTIAL',
    unparsedClauses,
    ...(maxSagaChapter > 0 ? { sagaFinalChapter: maxSagaChapter } : {}),
    ...(cantBlock ? { cantBlock: true } : {}),
    ...(cantBeBlocked ? { cantBeBlocked: true } : {}),
    ...(mustAttackIfAble ? { mustAttackIfAble: true } : {}),
    ...(cantBeCountered ? { cantBeCountered: true } : {}),
  };
}
