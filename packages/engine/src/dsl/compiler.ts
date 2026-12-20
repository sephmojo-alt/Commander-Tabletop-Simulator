// ============================================================================
// @mind-sculptor/engine — Declarative Card DSL Compiler (Scryfall Oracle -> CardDSL)
// ============================================================================

import { getRegisteredCardDSL } from './registry.js';
import { parseProtectionQualities, parseWardCost } from '../rules/nuances.js';
import type {
  ActivatedAbilitySpec,
  CardDSL,
  CardObject,
  Color,
  ContinuousEffectSpec,
  ManaSpendRestriction,
  ManaType,
  ModalSpellOption,
  QuickEffectSpec,
  ReplacementEffectSpec,
  SpellEffectSpec,
  TargetRequirementKind,
  TriggeredAbilitySpec,
  TriggerEventType
} from '../types/index.js';

/**
 * CR 106.6: Universal Oracle-text parser for restricted mana spending clauses
 * (Powerstone, Mishra's Workshop, Ancient Ziggurat, Jeweled Lotus, Cavern of Souls,
 * Delighted Halfling, Jegantha, Pillar of the Paruns, Eldrazi Temple, Omen Hawker, etc.).
 */
export function parseManaSpendRestrictionClause(tailText: string): ManaSpendRestriction | undefined {
  const cleaned = tailText.trim();
  if (!cleaned) return undefined;

  if (/this\s+mana\s+can't\s+be\s+spent\s+to\s+pay\s+generic\s+mana\s+costs/i.test(cleaned)) {
    return {
      label: "Can't pay generic costs",
      allowSpells: true,
      allowAbilities: true,
      allowOtherCosts: true,
      cantPayGeneric: true
    };
  }

  const nonTypeMatch = cleaned.match(
    /this\s+mana\s+can't\s+be\s+spent\s+to\s+cast\s+(?:a\s+|an\s+)?non(artifact|creature|enchantment|instant|sorcery|planeswalker)\s+spells?/i
  );
  if (nonTypeMatch) {
    const reqType = nonTypeMatch[1].toLowerCase();
    return {
      label: `Can't cast non${reqType} spells`,
      allowSpells: true,
      allowAbilities: true,
      allowOtherCosts: true,
      forbidSpellWithoutCardType: reqType
    };
  }

  if (/this\s+mana\s+can't\s+be\s+spent\s+to\s+cast\s+spells/i.test(cleaned)) {
    return {
      label: "Can't cast spells",
      allowSpells: false,
      allowAbilities: true,
      allowOtherCosts: true
    };
  }

  const onlyMatch = cleaned.match(/spend\s+this\s+mana\s+only\s+to\s+([^.]+)/i);
  if (onlyMatch) {
    let body = onlyMatch[1].trim();
    const cantBeCountered = /,?\s*and\s+that\s+spell\s+can't\s+be\s+countered$/i.test(body);
    if (cantBeCountered) {
      body = body.replace(/,?\s*and\s+that\s+spell\s+can't\s+be\s+countered$/i, '').trim();
    }
    const hasCast = /\bcast\b/i.test(body);
    const hasActivate = /\bactivate\s+abilities\b/i.test(body);
    if (!hasCast && !hasActivate) return undefined;

    const extractTypes = (phrase: string): string[] => {
      const types: string[] = [];
      if (/\bartifacts?\b/i.test(phrase)) types.push('artifact');
      if (/\bcreatures?\b/i.test(phrase)) types.push('creature');
      if (/\benchantments?\b/i.test(phrase)) types.push('enchantment');
      if (/\binstants?\b/i.test(phrase)) types.push('instant');
      if (/\bsorcer(?:y|ies)\b/i.test(phrase)) types.push('sorcery');
      if (/\bplaneswalkers?\b/i.test(phrase)) types.push('planeswalker');
      if (/\bbattles?\b/i.test(phrase)) types.push('battle');
      return types;
    };

    const extractSubtypes = (phrase: string): string[] => {
      const known = [
        'Eldrazi', 'Sliver', 'Dragon', 'Wizard', 'Elf', 'Goblin', 'Zombie', 'Spirit',
        'Ally', 'Elemental', 'Shrine', 'Vampire', 'Angel', 'Demon', 'Knight', 'Soldier',
        'Merfolk', 'Human', 'Cat', 'Dog', 'Dinosaur', 'Phyrexian', 'Saga', 'Aura', 'Equipment'
      ];
      return known.filter(st => new RegExp(`\\b${st}s?\\b`, 'i').test(phrase));
    };

    const actSplit = body.split(/\bor\s+to\s+activate\s+abilities|\bor\s+activate\s+abilities/i);
    const castClause = hasCast ? actSplit[0] : '';
    const activateClause = hasActivate
      ? (actSplit.length > 1 ? actSplit.slice(1).join(' ') : body.replace(/^activate\s+abilities/i, ''))
      : '';

    const allowedSpellCardTypes = hasCast ? extractTypes(castClause) : [];
    const allowedSpellSupertypes = hasCast && /\blegendary\b/i.test(castClause) ? ['legendary'] : [];
    const allowedSpellSubtypes = hasCast ? extractSubtypes(castClause) : [];
    const requireCommanderSpell = hasCast && /\byour\s+commander\b/i.test(castClause);
    const requireMulticoloredSpell = hasCast && /\bmulticolored\b/i.test(castClause);
    const requireColorlessSpell = hasCast && /\bcolorless\b/i.test(castClause);
    const requireHistoricSpell = hasCast && /\bhistoric\b/i.test(castClause);

    const allowedAbilitySourceCardTypes = hasActivate ? extractTypes(activateClause) : [];
    const allowedAbilitySourceSubtypes = hasActivate ? extractSubtypes(activateClause) : [];
    const requireColorlessAbilitySource = hasActivate && /\bcolorless\b/i.test(activateClause);

    const labelParts: string[] = [];
    if (hasCast) {
      if (requireCommanderSpell) labelParts.push('Commander only');
      else if (requireHistoricSpell) labelParts.push('Historic spells only');
      else if (requireMulticoloredSpell) labelParts.push('Multicolored spells only');
      else if (allowedSpellSupertypes.length) labelParts.push('Legendary spells only');
      else if (allowedSpellSubtypes.length) labelParts.push(`${requireColorlessSpell ? 'Colorless ' : ''}${allowedSpellSubtypes.join('/')} spells`);
      else if (allowedSpellCardTypes.length) labelParts.push(`${allowedSpellCardTypes.join('/')} spells only`);
      else labelParts.push('Specific spells only');
    }
    if (hasActivate) labelParts.push(hasCast ? 'or abilities' : 'Abilities only');
    if (cantBeCountered) labelParts.push("(can't be countered)");

    return {
      label: labelParts.join(' '),
      allowSpells: hasCast,
      allowAbilities: hasActivate,
      allowOtherCosts: false,
      ...(allowedSpellCardTypes.length ? { allowedSpellCardTypes } : {}),
      ...(allowedSpellSupertypes.length ? { allowedSpellSupertypes } : {}),
      ...(allowedSpellSubtypes.length ? { allowedSpellSubtypes } : {}),
      ...(requireCommanderSpell ? { requireCommanderSpell: true } : {}),
      ...(requireMulticoloredSpell ? { requireMulticoloredSpell: true } : {}),
      ...(requireColorlessSpell ? { requireColorlessSpell: true } : {}),
      ...(requireHistoricSpell ? { requireHistoricSpell: true } : {}),
      ...(allowedAbilitySourceCardTypes.length ? { allowedAbilitySourceCardTypes } : {}),
      ...(allowedAbilitySourceSubtypes.length ? { allowedAbilitySourceSubtypes } : {}),
      ...(requireColorlessAbilitySource ? { requireColorlessAbilitySource: true } : {}),
      ...(cantBeCountered ? { cantBeCountered: true } : {})
    };
  }

  return undefined;
}

export const CANONICAL_KEYWORDS = [
  'Double strike', 'First strike', 'Deathtouch', 'Lifelink', 'Trample',
  'Flying', 'Reach', 'Vigilance', 'Haste', 'Menace', 'Defender',
  'Indestructible', 'Hexproof', 'Shroud', 'Ward', 'Infect', 'Wither',
  'Toxic', 'Shadow', 'Horsemanship', 'Fear', 'Intimidate', 'Flash',
  'Prowess', 'Exalted', 'Skulk', 'Battle cry', 'Ascend', 'Mobilize', 'Read ahead'
] as const;

const CREATURE_SUBTYPES = new Set([
  'elf', 'elves', 'goblin', 'goblins', 'zombie', 'zombies', 'soldier', 'soldiers',
  'merfolk', 'vampire', 'vampires', 'sliver', 'slivers', 'angel', 'angels',
  'dragon', 'dragons', 'wizard', 'wizards', 'knight', 'knights', 'human', 'humans',
  'spirit', 'spirits', 'beast', 'beasts', 'bird', 'birds', 'cat', 'cats',
  'dinosaur', 'dinosaurs', 'eldrazi', 'elemental', 'elementals', 'faerie', 'faeries',
  'fungus', 'saproling', 'saprolings', 'rat', 'rats', 'rogue', 'rogues', 'pirate', 'pirates',
  'squirrel', 'squirrels', 'treefolk', 'warrior', 'warriors', 'ally', 'allies',
  'artifact', 'enchantment', 'token', 'legendary', 'white', 'blue', 'black', 'red', 'green', 'colorless'
]);

const SUBTYPE_SINGULAR: Record<string, string> = {
  elves: 'elf', goblins: 'goblin', zombies: 'zombie', soldiers: 'soldier',
  vampires: 'vampire', slivers: 'sliver', angels: 'angel', dragons: 'dragon',
  wizards: 'wizard', knights: 'knight', humans: 'human', spirits: 'spirit',
  beasts: 'beast', birds: 'bird', cats: 'cat', dinosaurs: 'dinosaur',
  elementals: 'elemental', faeries: 'faerie', saprolings: 'saproling',
  rats: 'rat', rogues: 'rogue', pirates: 'pirate', squirrels: 'squirrel',
  warriors: 'warrior', allies: 'ally'
};

const WORD_NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10
};

const dslCache = new Map<string, CardDSL>();

export function stripReminderText(text: string): string {
  return String(text || '')
    .replace(/\([^()]*\)/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function parseBasePTNumber(val: string | number | undefined | null): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(String(val).trim());
  return Number.isFinite(n) ? n : null;
}

export function parseWordOrInt(tok: string | undefined, fallback = 1): number {
  if (!tok) return fallback;
  const low = String(tok).trim().toLowerCase();
  if (WORD_NUMBERS[low] !== undefined) return WORD_NUMBERS[low];
  const n = parseInt(low, 10);
  return Number.isFinite(n) ? n : fallback;
}

export function extractKeywordsFromClause(clause: string): string[] {
  const found = new Set<string>();
  const text = String(clause || '');
  for (const kw of CANONICAL_KEYWORDS) {
    const re = new RegExp(`\\b${kw.replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (re.test(text)) found.add(kw);
  }
  if (/can't be blocked\b/i.test(text) && !/except/i.test(text)) {
    found.add('Unblockable');
  }
  return Array.from(found);
}

export function parsePtModString(ptMod: string): {
  setP: number | null;
  setT: number | null;
  modP: number;
  modT: number;
  extraKeywords: string[];
} {
  const s = String(ptMod || '').trim();
  if (!s) return { setP: null, setT: null, modP: 0, modT: 0, extraKeywords: [] };
  const extraKeywords = extractKeywordsFromClause(s);
  const deltaMatch = s.match(/([+-]\d+)\s*\/\s*([+-]\d+)/);
  if (deltaMatch) {
    return {
      setP: null,
      setT: null,
      modP: parseInt(deltaMatch[1], 10) || 0,
      modT: parseInt(deltaMatch[2], 10) || 0,
      extraKeywords
    };
  }
  const setMatch = s.match(/\b(\d+)\s*\/\s*(\d+)\b/);
  if (setMatch) {
    return {
      setP: parseInt(setMatch[1], 10),
      setT: parseInt(setMatch[2], 10),
      modP: 0,
      modT: 0,
      extraKeywords
    };
  }
  return { setP: null, setT: null, modP: 0, modT: 0, extraKeywords };
}

function singularizeSubtype(word: string): string {
  const low = String(word || '').toLowerCase();
  return SUBTYPE_SINGULAR[low] || low;
}

function normalizeCardSelfRef(text: string, cardName: string): string {
  let out = String(text || '');
  if (cardName) {
    const escapedFull = cardName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escapedFull, 'gi'), '~');
    const commaIdx = cardName.indexOf(',');
    if (commaIdx > 2) {
      const shortName = cardName.slice(0, commaIdx).trim();
      const escapedShort = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`\\b${escapedShort}\\b`, 'gi'), '~');
    }
  }
  // 2024+ Foundations Oracle templating ("this creature", "this artifact", "this land", etc.)
  out = out.replace(
    /\bthis\s+(?:creature|artifact|enchantment|land|permanent|equipment|aura|planeswalker|battle|vehicle|saga)\b/gi,
    '~'
  );
  return out;
}

function extractQuickEffects(effectClause: string): QuickEffectSpec[] {
  const actions: QuickEffectSpec[] = [];
  const txt = String(effectClause || '');

  const drawMatch = txt.match(/\bdraw\s+(a|an|one|two|three|four|five|six|seven|\d+)\s+cards?\b/i);
  if (drawMatch) {
    const count = parseWordOrInt(drawMatch[1], 1);
    actions.push({ type: 'draw', count, label: `Draw ${count}` });
  }

  const tokArtifactMatch = txt.match(/\bcreate\s+(a|an|one|two|three|four|five|\d+)\s+(?:tapped\s+)?(Treasure|Gold|Food|Clue|Blood|Map|Powerstone)\s+tokens?\b/i);
  if (tokArtifactMatch) {
    const count = parseWordOrInt(tokArtifactMatch[1], 1);
    const tName = tokArtifactMatch[2].charAt(0).toUpperCase() + tokArtifactMatch[2].slice(1).toLowerCase();
    actions.push({ type: 'token', count, tokenName: tName, label: `+${count} ${tName}` });
  } else {
    const tokCreatureMatch = txt.match(/\bcreate\s+(a|an|one|two|three|four|five|\d+)\s+(?:tapped\s+and\s+attacking\s+|tapped\s+)?(\d+\/\d+)\s+[^.,;]*?\b(Soldier|Goblin|Zombie|Spirit|Saproling|Elf|Angel|Dragon|Beast|Bird|Knight|Human|Wizard|Thopter|Servo|Construct|Vampire|Squirrel|Insect|Cat|Rat|Elemental|Merfolk|Warrior)\b/i);
    if (tokCreatureMatch) {
      const count = parseWordOrInt(tokCreatureMatch[1], 1);
      const tName = `${tokCreatureMatch[3]} ${tokCreatureMatch[2]}`;
      actions.push({ type: 'token', count, tokenName: tName, label: `+${count} ${tName}` });
    }
  }

  if (/\binvestigate\b/i.test(txt)) {
    actions.push({ type: 'token', count: 1, tokenName: 'Clue', label: '+1 Clue' });
  }

  const gainMatch = txt.match(/\bgains?\s+(\d+)\s+life\b/i);
  if (gainMatch) {
    const amount = parseInt(gainMatch[1], 10) || 1;
    actions.push({ type: 'gainLife', amount, label: `+${amount} Life` });
  }

  const oppLoseMatch = txt.match(/\beach\s+opponent\s+loses\s+(\d+)\s+life\b/i);
  if (oppLoseMatch) {
    const amount = parseInt(oppLoseMatch[1], 10) || 1;
    actions.push({ type: 'opponentsLoseLife', amount, label: `Opponents -${amount} Life` });
  } else {
    const selfLoseMatch = txt.match(/\byou\s+lose\s+(\d+)\s+life\b/i);
    if (selfLoseMatch) {
      const amount = parseInt(selfLoseMatch[1], 10) || 1;
      actions.push({ type: 'selfLoseLife', amount, label: `-${amount} Life` });
    }
  }

  const plusCounterMatch = txt.match(/\bput\s+(a|an|one|two|three|four|five|\d+)\s+\+1\/\+1\s+counters?\s+on\s+(?:~|this\s+creature|it)\b/i);
  if (plusCounterMatch) {
    const count = parseWordOrInt(plusCounterMatch[1], 1);
    actions.push({ type: 'plusCounter', count, label: `+${count} (+1/+1)` });
  }

  const scryMatch = txt.match(/\b(scry|surveil)\s+(\d+)\b/i);
  if (scryMatch) {
    const count = parseInt(scryMatch[2], 10) || 1;
    const verb = scryMatch[1].charAt(0).toUpperCase() + scryMatch[1].slice(1).toLowerCase();
    actions.push({ type: 'scrySurveil', count, label: `${verb} ${count}` });
  }

  const millMatch = txt.match(/\bmill\s+(a|an|one|two|three|four|five|\d+)\s+cards?\b/i);
  if (millMatch) {
    const count = parseWordOrInt(millMatch[1], 1);
    actions.push({ type: 'mill', count, label: `Mill ${count}` });
  }

  const energyMatch = txt.match(/\bget\s+((?:\{E\})+)\b/i);
  if (energyMatch) {
    const count = (energyMatch[1].match(/\{E\}/gi) || []).length;
    if (count > 0) actions.push({ type: 'energy', count, label: `+${count} Energy` });
  }

  const tempBuffMatch = txt.match(/(?:~|this\s+creature)\s+gets\s+([+-]\d+\/[+-]\d+)\s+until\s+end\s+of\s+turn/i);
  if (tempBuffMatch) {
    actions.push({ type: 'tempBuff', ptMod: tempBuffMatch[1], label: `${tempBuffMatch[1]} EOT` });
  }

  return actions;
}

function classifyTriggerCondition(
  leadWord: string,
  condRaw: string
): { event: TriggerEventType; scope: string; batchOnce?: boolean } | null {
  const c = String(condRaw || '').toLowerCase().trim();
  const batchOnce = /\bone or more\b/.test(c);

  if (leadWord.toLowerCase().startsWith('at the beginning of')) {
    if (/your upkeep\b/.test(c)) return { event: 'PHASE_UPKEEP', scope: 'self_turn' };
    if (/each upkeep\b|each player's upkeep\b/.test(c)) return { event: 'PHASE_UPKEEP', scope: 'any_turn' };
    if (/each opponent's upkeep\b/.test(c)) return { event: 'PHASE_UPKEEP', scope: 'opponent_turn' };
    if (/your draw step\b/.test(c)) return { event: 'PHASE_DRAW', scope: 'self_turn' };
    if (/your (?:precombat |first )?main phase\b/.test(c)) return { event: 'PHASE_MAIN_1', scope: 'self_turn' };
    if (/each (?:player'?s )?(?:precombat |first )?main phase\b/.test(c)) return { event: 'PHASE_MAIN_1', scope: 'any_turn' };
    if (/each opponent'?s (?:precombat |first )?main phase\b/.test(c)) return { event: 'PHASE_MAIN_1', scope: 'opponent_turn' };
    if (/your (?:postcombat |second )?main phase\b/.test(c)) return { event: 'PHASE_MAIN_2', scope: 'self_turn' };
    if (/combat on your turn\b/.test(c)) return { event: 'PHASE_BEGIN_COMBAT', scope: 'self_turn' };
    if (/each combat\b/.test(c)) return { event: 'PHASE_BEGIN_COMBAT', scope: 'any_turn' };
    if (/your end step\b/.test(c)) return { event: 'PHASE_END_STEP', scope: 'self_turn' };
    if (/each end step\b|the end step\b/.test(c)) return { event: 'PHASE_END_STEP', scope: 'any_turn' };
    if (/each opponent's end step\b/.test(c)) return { event: 'PHASE_END_STEP', scope: 'opponent_turn' };
    return null;
  }

  if (/\ba land\b.*\benters\b.*\bunder your control\b|\ba land you control enters\b/.test(c)) {
    return { event: 'LANDFALL', scope: 'your_land' };
  }
  if (/\ba land enters\b/.test(c)) return { event: 'LANDFALL', scope: 'any_land' };
  if (/^(?:~|this\s+\w+)\s+enters\b/.test(c)) return { event: 'ENTERS_BATTLEFIELD', scope: 'self' };
  if (/\ba permanent you control enters tapped\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'your_permanent_tapped' };
  }
  if (/\ba permanent you control enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'your_permanent' };
  }
  if (/\ba creature an opponent controls enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'opponent_creature' };
  }
  if (/\banother creature\b.*\benters\b.*\bunder your control\b|\banother creature you control enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'other_your_creature' };
  }
  if (/\ba creature\b.*\benters\b.*\bunder your control\b|\ba creature you control enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'your_creature' };
  }
  if (/\banother creature enters\b/.test(c)) return { event: 'ENTERS_BATTLEFIELD', scope: 'other_any_creature' };
  if (/\ba creature enters\b/.test(c)) return { event: 'ENTERS_BATTLEFIELD', scope: 'any_creature' };
  if (/\ban artifact\b.*\benters\b.*\bunder your control\b|\ban artifact you control enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'your_artifact' };
  }
  if (/\ban enchantment\b.*\benters\b.*\bunder your control\b|\ban enchantment you control enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'your_enchantment' };
  }

  if (/^(?:~|this\s+\w+)\s+dies\b/.test(c)) return { event: 'DIES', scope: 'self' };
  if (/^(?:~|this\s+\w+)\s+leaves the battlefield\b/.test(c)) return { event: 'LEAVES_BATTLEFIELD', scope: 'self' };
  if (/\b(?:equipped|enchanted) creature dies\b/.test(c)) return { event: 'DIES', scope: 'attached_host' };
  const otherYourDies = c.match(/\b(?:another|one or more other)\s+([a-z]+)\s+you control dies?\b/);
  if (otherYourDies) {
    const noun = otherYourDies[1];
    if (noun === 'creature' || noun === 'creatures' || noun === 'permanent' || noun === 'permanents') {
      return { event: 'DIES', scope: 'other_your_creature', ...(batchOnce ? { batchOnce: true } : {}) };
    }
    return { event: 'DIES', scope: `other_your_subtype:${singularizeSubtype(noun)}`, ...(batchOnce ? { batchOnce: true } : {}) };
  }
  if (/\ba creature you control dies\b/.test(c)) return { event: 'DIES', scope: 'your_creature' };
  if (/\ba creature an opponent controls dies\b/.test(c)) return { event: 'DIES', scope: 'opponent_creature' };
  if (/\b(?:~ or another creature|another creature|a creature|a nontoken creature)\s+dies\b/.test(c)) {
    return { event: 'DIES', scope: /nontoken/.test(c) ? 'any_nontoken_creature' : 'any_creature' };
  }

  if (/\ban opponent casts\b/.test(c)) {
    return { event: 'SPELL_CAST', scope: /noncreature/.test(c) ? 'opponent_noncreature' : 'opponent_any' };
  }
  if (/\byou cast\b/.test(c)) {
    if (/instant or sorcery/.test(c)) return { event: 'SPELL_CAST', scope: 'you_instant_sorcery' };
    if (/noncreature/.test(c)) return { event: 'SPELL_CAST', scope: 'you_noncreature' };
    if (/creature spell/.test(c)) return { event: 'SPELL_CAST', scope: 'you_creature' };
    if (/artifact spell/.test(c)) return { event: 'SPELL_CAST', scope: 'you_artifact' };
    if (/enchantment spell/.test(c)) return { event: 'SPELL_CAST', scope: 'you_enchantment' };
    return { event: 'SPELL_CAST', scope: 'you_any' };
  }
  if (/\ba player casts\b|\bany player casts\b/.test(c)) {
    return { event: 'SPELL_CAST', scope: /noncreature/.test(c) ? 'any_noncreature' : 'any_any' };
  }

  if (/\ban opponent draws\b/.test(c)) return { event: 'CARD_DRAWN', scope: 'opponent' };
  if (/\byou draw\b/.test(c)) return { event: 'CARD_DRAWN', scope: 'you' };
  if (/\ba player draws\b/.test(c)) return { event: 'CARD_DRAWN', scope: 'any' };

  if (/^(?:~|this\s+\w+)\s+deals combat damage to a player\b/.test(c)) return { event: 'COMBAT_DAMAGE_PLAYER', scope: 'self' };
  if (/\b(?:equipped|enchanted) creature deals combat damage\b/.test(c)) return { event: 'COMBAT_DAMAGE_PLAYER', scope: 'attached_host' };
  const dmgSubMatch = c.match(/\b(?:a|an|one or more)\s+(non-[a-z]+|[a-z]+)\s+(?:creatures?\s+)?you control deals? combat damage to a player\b/);
  if (dmgSubMatch && !/^(?:creature|creatures|permanent|permanents)$/.test(dmgSubMatch[1])) {
    const rawSub = dmgSubMatch[1].replace(/s$/, '');
    return {
      event: 'COMBAT_DAMAGE_PLAYER',
      scope: rawSub.startsWith('non-') ? `non_subtype:${rawSub.slice(4)}` : `subtype:${rawSub}`
    };
  }
  if (/\b(?:one or more )?creatures? you control deals? combat damage to a player\b/.test(c)) return { event: 'COMBAT_DAMAGE_PLAYER', scope: 'your_creature' };

  if (/^(?:~|this\s+\w+)\s+attacks\b/.test(c)) return { event: 'ATTACKS', scope: 'self' };
  if (/\b(?:equipped|enchanted) creature attacks\b/.test(c)) return { event: 'ATTACKS', scope: 'attached_host' };
  const atkNonSubMatch = c.match(/\ba\s+non-([a-z]+)\s+creature\s+you\s+control\s+attacks\b/);
  if (atkNonSubMatch) {
    return { event: 'ATTACKS', scope: `non_subtype:${atkNonSubMatch[1]}` };
  }
  const atkSubMatch = c.match(/\b(?:a|an|another)\s+([a-z]+)\s+(?:creature\s+)?you\s+control\s+attacks\b/);
  if (atkSubMatch && !/^(?:creature|permanent|token|nontoken)$/.test(atkSubMatch[1])) {
    return { event: 'ATTACKS', scope: `subtype:${atkSubMatch[1]}` };
  }
  if (/\b(?:a creature you control|one or more creatures you control|you)\s+attacks?\b/.test(c)) return { event: 'ATTACKS', scope: 'your_creature' };
  if (/^(?:~|this\s+\w+)\s+blocks\b/.test(c)) return { event: 'BLOCKS', scope: 'self' };

  if (/\byou gain life\b/.test(c)) return { event: 'LIFE_GAINED', scope: 'you' };
  if (/\ban opponent loses life\b/.test(c)) return { event: 'LIFE_LOST', scope: 'opponent' };
  if (/\byou create one or more tokens\b|\ba token enters\b/.test(c)) return { event: 'TOKEN_CREATED', scope: 'you' };

  return null;
}

function parseStaticContinuousEffects(cleanText: string): ContinuousEffectSpec[] {
  const effects: ContinuousEffectSpec[] = [];
  const lines = String(cleanText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  lines.forEach((line, lineIdx) => {
    if (/^(when|whenever|at the beginning of|if )/i.test(line)) return;
    if (line.includes(':') && !/^(all |other |creatures |nonbasic |each |equipped |enchanted )/i.test(line)) return;

    const sentences = line.split(/(?<=\.)\s+/).map(s => s.trim()).filter(Boolean);
    sentences.forEach((sent, sIdx) => {
      const idSuffix = `${lineIdx}_${sIdx}`;

      // Layer 4: Blood Moon ("Nonbasic lands are Mountains.")
      const moonMatch = sent.match(/^nonbasic lands are (plains|islands|swamps|mountains|forests)\.?$/i);
      if (moonMatch) {
        const sub = moonMatch[1].replace(/s$/i, '');
        const cap = sub.charAt(0).toUpperCase() + sub.slice(1).toLowerCase();
        effects.push({
          subId: `l4_moon_${idSuffix}`,
          layer: 4,
          scope: 'nonbasic_lands',
          setLandSubtype: cap,
          removeLandAbilities: true,
          summary: `Nonbasic lands are ${cap}s`
        });
        return;
      }

      // Layer 4: Urborg / Yavimaya ("Each land is a Swamp in addition to its other land types.")
      const urborgMatch = sent.match(/^each land is an?\s+(plains|island|swamp|mountain|forest)\s+in addition/i);
      if (urborgMatch) {
        const cap = urborgMatch[1].charAt(0).toUpperCase() + urborgMatch[1].slice(1).toLowerCase();
        effects.push({
          subId: `l4_landtype_${idSuffix}`,
          layer: 4,
          scope: 'all_lands',
          addLandSubtype: cap,
          summary: `Each land is a ${cap} in addition to its other types`
        });
        return;
      }

      // Layer 4: Dryad of the Ilysian Grove ("Lands you control are every basic land type in addition...")
      if (/lands you control are every basic land type in addition/i.test(sent)) {
        effects.push({
          subId: `l4_dryad_${idSuffix}`,
          layer: 4,
          scope: 'all_lands',
          addLandSubtype: 'Plains Island Swamp Mountain Forest',
          summary: 'Lands you control are every basic land type'
        });
        return;
      }

      // Layer 4 + 7b: Opalescence ("Each other non-Aura enchantment is a creature in addition to its other types and has base power and base toughness each equal to its mana value.")
      if (/each other non-aura enchantment is a creature/i.test(sent)) {
        effects.push({
          subId: `l4_opalescence_${idSuffix}`,
          layer: 4,
          scope: 'other_non_aura_enchantments',
          addType: 'Creature',
          summary: 'Each other non-Aura enchantment is a Creature'
        });
        if (/base power and (?:base )?toughness.*mana value/i.test(sent)) {
          effects.push({
            subId: `l7b_opalescence_${idSuffix}`,
            layer: 7,
            sublayer: '7b',
            scope: 'other_non_aura_enchantments',
            ptEqualsManaValue: true,
            summary: 'Other non-Aura enchantments have base P/T equal to mana value'
          });
        }
        return;
      }

      // Layer 4: Mycosynth Lattice / Enchanted Evening
      const allTypeMatch = sent.match(/^all permanents are (artifacts|enchantments) in addition/i);
      if (allTypeMatch) {
        const t = allTypeMatch[1].slice(0, -1);
        const cap = t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
        effects.push({
          subId: `l4_alltype_${idSuffix}`,
          layer: 4,
          scope: 'all_permanents',
          addType: cap,
          summary: `All permanents are ${cap}s`
        });
        return;
      }

      // Layer 6: Lose all abilities
      if (/\b(?:all )?creatures lose all abilities\b/i.test(sent)) {
        effects.push({
          subId: `l6_loseall_${idSuffix}`,
          layer: 6,
          scope: 'all_creatures',
          removeAllAbilities: true,
          summary: 'All creatures lose all abilities'
        });
      }
      if (/\b(?:enchanted|equipped) creature loses all abilities\b/i.test(sent)) {
        effects.push({
          subId: `l6_att_loseall_${idSuffix}`,
          layer: 6,
          scope: 'attached_host',
          removeAllAbilities: true,
          summary: 'Attached creature loses all abilities'
        });
      }

      // Layer 7b: Base P/T setters
      const allBasePtMatch = sent.match(/\b(?:all )?creatures\b[^.]*?\bbase power and toughness (\d+)\/(\d+)/i);
      if (allBasePtMatch) {
        effects.push({
          subId: `l7b_all_${idSuffix}`,
          layer: 7,
          sublayer: '7b',
          scope: 'all_creatures',
          setPower: parseInt(allBasePtMatch[1], 10),
          setToughness: parseInt(allBasePtMatch[2], 10),
          summary: `All creatures have base P/T ${allBasePtMatch[1]}/${allBasePtMatch[2]}`
        });
      }
      const attBasePtMatch = sent.match(/\b(?:enchanted|equipped) creature\b[^.]*?\b(?:base power and toughness|is an?)\s+(\d+)\/(\d+)/i);
      if (attBasePtMatch) {
        effects.push({
          subId: `l7b_att_${idSuffix}`,
          layer: 7,
          sublayer: '7b',
          scope: 'attached_host',
          setPower: parseInt(attBasePtMatch[1], 10),
          setToughness: parseInt(attBasePtMatch[2], 10),
          summary: `Attached creature is base ${attBasePtMatch[1]}/${attBasePtMatch[2]}`
        });
      }

      // Layer 7c + 6: Attached Equipment/Aura
      const attPtMatch = sent.match(/\b(?:equipped|enchanted) creature gets ([+-]\d+)\/([+-]\d+)/i);
      if (attPtMatch) {
        effects.push({
          subId: `l7c_att_${idSuffix}`,
          layer: 7,
          sublayer: '7c',
          scope: 'attached_host',
          modPower: parseInt(attPtMatch[1], 10),
          modToughness: parseInt(attPtMatch[2], 10),
          summary: `Attached creature gets ${attPtMatch[1]}/${attPtMatch[2]}`
        });
      }
      const attKwMatch = sent.match(/\b(?:equipped|enchanted) creature\b[^.]*?\b(?:has|gains)\s+([^.]+)/i);
      if (attKwMatch) {
        const kws = extractKeywordsFromClause(attKwMatch[1]);
        if (kws.length) {
          effects.push({
            subId: `l6_att_kw_${idSuffix}`,
            layer: 6,
            scope: 'attached_host',
            addKeywords: kws,
            summary: `Attached creature has ${kws.join(', ')}`
          });
        }
      }

      // Layer 7c: Anthems & Lords
      const anthemYourMatch = sent.match(/^(other\s+)?(?:(\w+)\s+)?creatures you control get ([+-]\d+)\/([+-]\d+)/i);
      if (anthemYourMatch) {
        const isOther = Boolean(anthemYourMatch[1]);
        const maybeSub = anthemYourMatch[2] ? anthemYourMatch[2].toLowerCase() : null;
        const subtype = (maybeSub && CREATURE_SUBTYPES.has(maybeSub)) ? singularizeSubtype(maybeSub) : null;
        effects.push({
          subId: `l7c_your_${idSuffix}`,
          layer: 7,
          sublayer: '7c',
          scope: isOther ? 'other_your_creatures' : 'your_creatures',
          subtype,
          modPower: parseInt(anthemYourMatch[3], 10),
          modToughness: parseInt(anthemYourMatch[4], 10),
          summary: `${isOther ? 'Other ' : ''}${subtype ? subtype + ' ' : ''}creatures you control get ${anthemYourMatch[3]}/${anthemYourMatch[4]}`
        });
      }

      const anthemOppMatch = sent.match(/^(?:(\w+)\s+)?creatures your opponents control get ([+-]\d+)\/([+-]\d+)/i);
      if (anthemOppMatch) {
        const maybeSub = anthemOppMatch[1] ? anthemOppMatch[1].toLowerCase() : null;
        const subtype = (maybeSub && CREATURE_SUBTYPES.has(maybeSub)) ? singularizeSubtype(maybeSub) : null;
        effects.push({
          subId: `l7c_opp_${idSuffix}`,
          layer: 7,
          sublayer: '7c',
          scope: 'opponent_creatures',
          subtype,
          modPower: parseInt(anthemOppMatch[2], 10),
          modToughness: parseInt(anthemOppMatch[3], 10),
          summary: `Opponents' ${subtype ? subtype + ' ' : ''}creatures get ${anthemOppMatch[2]}/${anthemOppMatch[3]}`
        });
      }

      const anthemAllMatch = sent.match(/^all\s+(?:(\w+)\s+)?creatures get ([+-]\d+)\/([+-]\d+)/i);
      if (anthemAllMatch) {
        const maybeSub = anthemAllMatch[1] ? anthemAllMatch[1].toLowerCase() : null;
        const subtype = (maybeSub && CREATURE_SUBTYPES.has(maybeSub)) ? singularizeSubtype(maybeSub) : null;
        effects.push({
          subId: `l7c_all_${idSuffix}`,
          layer: 7,
          sublayer: '7c',
          scope: 'all_creatures',
          subtype,
          modPower: parseInt(anthemAllMatch[2], 10),
          modToughness: parseInt(anthemAllMatch[3], 10),
          summary: `All ${subtype ? subtype + ' ' : ''}creatures get ${anthemAllMatch[2]}/${anthemAllMatch[3]}`
        });
      }

      // Layer 6: Keyword grants
      const kwYourMatch = sent.match(/^(other\s+)?(?:(\w+)\s+)?creatures you control\b[^.]*?\bhave\s+([^.]+)/i);
      if (kwYourMatch) {
        const isOther = Boolean(kwYourMatch[1]);
        const maybeSub = kwYourMatch[2] ? kwYourMatch[2].toLowerCase() : null;
        const subtype = (maybeSub && CREATURE_SUBTYPES.has(maybeSub)) ? singularizeSubtype(maybeSub) : null;
        const kws = extractKeywordsFromClause(kwYourMatch[3]);
        if (kws.length) {
          effects.push({
            subId: `l6_your_kw_${idSuffix}`,
            layer: 6,
            scope: isOther ? 'other_your_creatures' : 'your_creatures',
            subtype,
            addKeywords: kws,
            summary: `${isOther ? 'Other ' : ''}${subtype ? subtype + ' ' : ''}creatures you control have ${kws.join(', ')}`
          });
        }
      }
    });
  });

  return effects;
}

function parseReplacementEffects(cleanText: string): ReplacementEffectSpec[] {
  const reps: ReplacementEffectSpec[] = [];
  const lines = String(cleanText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  lines.forEach((line, idx) => {
    const low = line.toLowerCase();
    // Rest in Peace / Leyline of the Void ("If a card or token would be put into a graveyard from anywhere, exile it instead.")
    if (/if a card(?: or token)? would be put into (?:a|an opponent's) graveyard.*exile it instead/i.test(low)) {
      const oppOnly = /an opponent's graveyard/i.test(low);
      reps.push({
        subId: `r614_rip_${idx}`,
        eventKind: 'ZONE_CHANGE',
        appliesTo: oppOnly ? 'opponents' : 'any',
        toZone: 'graveyard',
        action: 'EXILE_INSTEAD',
        summary: oppOnly ? 'Exile cards put into opponents\' graveyards instead' : 'Exile cards/tokens put into any graveyard instead'
      });
    }

    // Doubling Season / Anointed Procession / Parallel Lives ("If an effect would create one or more tokens under your control, it creates twice that many...")
    if (/would create one or more tokens under your control.*twice that many/i.test(low)) {
      reps.push({
        subId: `r614_tok2x_${idx}`,
        eventKind: 'CREATE_TOKEN',
        appliesTo: 'you',
        action: 'DOUBLE',
        summary: 'Create twice as many tokens'
      });
    }

    // Doubling Season / Branching Evolution / Vorinclex ("If an effect would put one or more counters on a permanent you control, it puts twice that many...")
    if (/would put one or more (?:\+1\/\+1 )?counters on a (?:permanent|creature) you control.*twice that many/i.test(low)) {
      const plusOnly = /\+1\/\+1 counters/i.test(low);
      reps.push({
        subId: `r614_ctr2x_${idx}`,
        eventKind: 'ADD_COUNTERS',
        appliesTo: 'you',
        counterType: plusOnly ? '+1/+1' : undefined,
        action: 'DOUBLE',
        summary: plusOnly ? 'Double +1/+1 counters placed on your creatures' : 'Double counters placed on your permanents'
      });
    }

    // Hardened Scales ("If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.")
    if (/one or more \+1\/\+1 counters would be put on a creature you control.*that many plus one/i.test(low)) {
      reps.push({
        subId: `r614_scales_${idx}`,
        eventKind: 'ADD_COUNTERS',
        appliesTo: 'you',
        counterType: '+1/+1',
        action: 'ADD_ONE',
        summary: 'Put an additional +1/+1 counter on your creatures'
      });
    }

    // Furnace of Rath / Dictate of the Twin Gods / Gisela ("If a source would deal damage ... deals double that damage ... instead")
    if (/would deal damage.*double that damage.*instead/i.test(low)) {
      const toOppOnly = /to an opponent or a permanent an opponent controls/i.test(low);
      reps.push({
        subId: `r614_dmg2x_${idx}`,
        eventKind: 'DAMAGE',
        appliesTo: toOppOnly ? 'opponents' : 'any',
        action: 'DOUBLE',
        summary: toOppOnly ? 'Double damage dealt to opponents/their permanents' : 'Double all damage dealt'
      });
    }

    // Gisela half-damage prevention ("If a source would deal damage to you or a permanent you control, prevent half that damage, rounded up.")
    if (/would deal damage to you or a permanent you control, prevent half that damage/i.test(low)) {
      reps.push({
        subId: `r614_dmghalf_${idx}`,
        eventKind: 'DAMAGE',
        appliesTo: 'you',
        action: 'HALVE_ROUND_UP',
        summary: 'Prevent half damage (rounded up) to you and your permanents'
      });
    }

    // Alhammarret's Archive / Thought Reflection ("If you would draw a card, draw two cards instead.")
    if (/if you would draw a card.*draw two cards instead/i.test(low)) {
      reps.push({
        subId: `r614_draw2x_${idx}`,
        eventKind: 'DRAW',
        appliesTo: 'you',
        action: 'DOUBLE',
        summary: 'Draw twice as many cards'
      });
    }
  });

  return reps;
}

function parseSingleSentenceEffects(
  sentence: string,
  setTarget: (t: TargetRequirementKind) => void
): SpellEffectSpec[] {
  const effects: SpellEffectSpec[] = [];
  const txt = String(sentence || '').trim();
  if (!txt) return effects;
  const low = txt.toLowerCase();

  // 0a. Exile ~, then return it/him/her to the battlefield transformed (Ajani, Tamiyo, Origins PWs)
  if (/\bexile\s+~[^.]*return\s+(?:it|him|her)\s+to\s+the\s+battlefield\s+transformed\b/i.test(low)) {
    effects.push({ kind: 'EXILE_SELF_TRANSFORM', target: 'self' });
    return effects;
  }

  // 0a2. Ongoing cost: "sacrifice ~ unless you pay {E}{E}" / "sacrifice ~ unless you pay {U}" / "sacrifice ~ unless you pay 2 life"
  const sacUnlessMatch = txt.match(/sacrifice\s+(?:~|this\s+\w+)\s+unless\s+you\s+pay\s+([^.,;]+)/i);
  if (sacUnlessMatch) {
    const rawCost = sacUnlessMatch[1].trim();
    const energySyms = rawCost.match(/\{E\}/gi) || [];
    const lifeMatch = rawCost.match(/(\d+)\s+life\b/i);
    const manaSyms = (rawCost.match(/\{[^}]+\}/g) || []).filter(s => !/^\{E\}$/i.test(s));
    const manaCost = manaSyms.length ? manaSyms.join('') : undefined;
    const energyCost = energySyms.length > 0 ? energySyms.length : undefined;
    const lifeCost = lifeMatch ? parseInt(lifeMatch[1], 10) : undefined;
    if (manaCost || energyCost || lifeCost) {
      effects.push({
        kind: 'SACRIFICE_UNLESS_PAY',
        target: 'self',
        unlessPayCost: {
          manaCost,
          energyCost,
          lifeCost,
          label: rawCost
        }
      });
      return effects;
    }
  }

  // 0b. Grant play/cast from exile permission ("Until end of turn, you may cast/play that card/it")
  if (/\buntil\s+end\s+of\s+turn,\s+you\s+may\s+(?:cast|play)\s+(?:that|those|it)\b/i.test(low)) {
    effects.push({ kind: 'GRANT_PLAY_EXILED', playPermissionUntilEot: true });
    return effects;
  }

  // 0c. Scry / Surveil N (Opt, Preordain, Consider, Dragon's Rage Channeler, Jace +2)
  const scryMatch = txt.match(/\b(scry|surveil)\s+(\d+)\b/i);
  if (scryMatch) {
    effects.push({
      kind: 'SCRY_SURVEIL',
      scryMode: scryMatch[1].toLowerCase() === 'surveil' ? 'surveil' : 'scry',
      count: parseInt(scryMatch[2], 10) || 1
    });
  }

  // 0d. Fateseal / Look at top of target player's library (Jace +2) & Ponder-style look/reorder
  const fatesealMatch = txt.match(/look\s+at\s+the\s+top\s+(?:(a|an|one|two|three|four|five|\d+)\s+)?cards?\s+of\s+target\s+player'?s\s+library/i);
  if (fatesealMatch) {
    setTarget('player');
    effects.push({
      kind: 'FATESEAL_LOOK_TOP',
      target: 'player',
      count: fatesealMatch[1] ? parseWordOrInt(fatesealMatch[1], 1) : 1
    });
  } else {
    const ponderMatch = txt.match(/look\s+at\s+the\s+top\s+(a|an|one|two|three|four|five|\d+)\s+cards?\s+of\s+your\s+library.*put\s+them\s+back\s+in\s+any\s+order/i);
    if (ponderMatch) {
      effects.push({
        kind: 'SCRY_SURVEIL',
        scryMode: 'scry',
        count: parseWordOrInt(ponderMatch[1], 3),
        allowShuffle: /you\s+may\s+shuffle/i.test(low)
      });
    }
  }

  // 0e. Library Tutor (Demonic Tutor, Behold the Beyond, Diabolic Tutor)
  const tutorHandMatch = txt.match(/search your library for (?:up to )?(a|an|one|two|three|\d+) cards?, put (?:that card|them) into your hand/i);
  if (tutorHandMatch) {
    effects.push({ kind: 'TUTOR_LIBRARY', tutorDest: 'hand', count: parseWordOrInt(tutorHandMatch[1], 1) });
  }

  // 1. Counter target spell / noncreature spell
  if (/\bcounter target noncreature spell\b/i.test(low)) {
    setTarget('noncreature_spell');
    effects.push({ kind: 'COUNTER_SPELL', target: 'noncreature_spell' });
  } else if (/\bcounter target spell\b/i.test(low)) {
    setTarget('spell');
    effects.push({ kind: 'COUNTER_SPELL', target: 'spell' });
  }

  // 2. Swords to Plowshares / Path to Exile / Targeted Exile / Graveyard Exile / Flicker
  const untilSourceLeaves = /until\s+(?:~|this\s+\w+)\s+leaves\s+the\s+battlefield/i.test(low);
  const returnAtNextEndStep =
    /at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step,\s+return\s+(?:that|those|it)\b[^.]*to\s+the\s+battlefield|return\s+(?:that|those|it)\b[^.]*to\s+the\s+battlefield[^.]*at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step/i.test(low);
  const returnImmediately =
    !returnAtNextEndStep &&
    /then\s+return\s+(?:that|those|it)\b[^.]*to\s+the\s+battlefield/i.test(low);
  const putCounterOnSourceIfOwnReturn =
    /if\s+it\s+entered\s+under\s+your\s+control,\s+put\s+(?:a|one)\s+\+1\/\+1\s+counter\s+on\s+~/i.test(low);
  if (/\bexile\s+all\s+graveyards\b/i.test(low)) {
    effects.push({ kind: 'EXILE_GRAVEYARD', target: 'all_graveyards' });
  } else if (/\bexile\s+(?:all\s+cards\s+from\s+)?target\s+(?:player|opponent)'?s\s+graveyard\b/i.test(low)) {
    setTarget('player');
    effects.push({ kind: 'EXILE_GRAVEYARD', target: 'player' });
  } else if (/\bexile\s+(?:up to one\s+)?(?:another\s+|other\s+)?target\s+creature\b/i.test(low)) {
    setTarget('creature');
    const isSwords = /(?:its|that creature'?s)?\s*controller gains life equal to its power/i.test(low);
    const isPath = /search their library for a basic land/i.test(low);
    effects.push({
      kind: 'EXILE',
      target: 'creature',
      grantControllerLifePower: isSwords,
      grantControllerBasicLand: isPath,
      untilSourceLeaves: untilSourceLeaves || undefined,
      returnAtNextEndStep: returnAtNextEndStep || undefined,
      returnImmediately: returnImmediately || undefined,
      putCounterOnSourceIfOwnReturn: putCounterOnSourceIfOwnReturn || undefined
    });
    if (returnAtNextEndStep || returnImmediately) return effects;
  } else if (/\bexile\s+(?:up to one\s+)?(?:another\s+|other\s+)?target\s+nonland(?:,\s*nontoken)?\s+permanent\b/i.test(low)) {
    setTarget('nonland_permanent');
    effects.push({
      kind: 'EXILE',
      target: 'nonland_permanent',
      untilSourceLeaves: untilSourceLeaves || undefined,
      returnAtNextEndStep: returnAtNextEndStep || undefined,
      returnImmediately: returnImmediately || undefined,
      putCounterOnSourceIfOwnReturn: putCounterOnSourceIfOwnReturn || undefined
    });
    if (returnAtNextEndStep || returnImmediately) return effects;
  } else if (/\bexile\s+(?:up to one\s+)?(?:another\s+|other\s+)?target\s+permanent\b/i.test(low)) {
    setTarget('permanent');
    effects.push({
      kind: 'EXILE',
      target: 'permanent',
      untilSourceLeaves: untilSourceLeaves || undefined,
      returnAtNextEndStep: returnAtNextEndStep || undefined,
      returnImmediately: returnImmediately || undefined,
      putCounterOnSourceIfOwnReturn: putCounterOnSourceIfOwnReturn || undefined
    });
    if (returnAtNextEndStep || returnImmediately) return effects;
  } else if (/\bexile all creatures\b/i.test(low)) {
    effects.push({ kind: 'EXILE', target: 'all_creatures' });
  } else if (/exile\s+all\s+cards\s+from\s+target\s+player'?s\s+library/i.test(low)) {
    setTarget('player');
    effects.push({
      kind: 'EXILE_LIBRARY',
      target: 'player',
      shuffleHandIntoLibrary: /shuffles?\s+(?:their|his or her)\s+hand\s+into\s+(?:their|his or her)\s+library/i.test(low)
    });
  }

  // 3. Destroy (Board Wipes & Targeted Removal)
  if (/\bdestroy all artifacts, creatures, and enchantments\b/i.test(low)) {
    effects.push({ kind: 'DESTROY', target: 'all_artifacts_creatures_enchantments' });
  } else if (/\bdestroy all nonland permanents\b/i.test(low)) {
    effects.push({ kind: 'DESTROY', target: 'all_nonland' });
  } else if (/\bdestroy all creatures\b/i.test(low)) {
    effects.push({ kind: 'DESTROY', target: 'all_creatures' });
  } else if (/\bdestroy target (?:non\w+\s+)?creature\b/i.test(low)) {
    setTarget('creature');
    effects.push({ kind: 'DESTROY', target: 'creature' });
  } else if (/\bdestroy target (?:artifact or enchantment|artifact|enchantment)\b/i.test(low)) {
    setTarget('artifact_or_enchantment');
    effects.push({ kind: 'DESTROY', target: 'artifact_or_enchantment' });
  } else if (/\bdestroy target nonland permanent\b/i.test(low)) {
    setTarget('nonland_permanent');
    effects.push({ kind: 'DESTROY', target: 'nonland_permanent' });
  } else if (/\bdestroy target permanent\b/i.test(low)) {
    setTarget('permanent');
    effects.push({ kind: 'DESTROY', target: 'permanent' });
  }

  // 4. Bounce (Targeted, Mass, or Self like Batterskull)
  if (/\breturn\s+~\s+to\s+its\s+owner'?s\s+hand\b/i.test(low)) {
    effects.push({ kind: 'BOUNCE_SELF', target: 'self' });
  } else if (/\breturn target creature to its owner's hand\b/i.test(low)) {
    setTarget('creature');
    effects.push({ kind: 'BOUNCE', target: 'creature' });
  } else if (/\breturn target nonland permanent.*to its owner's hand\b/i.test(low)) {
    setTarget('nonland_permanent');
    effects.push({ kind: 'BOUNCE', target: 'nonland_permanent' });
  } else if (/\breturn all creatures to their owners' hands\b/i.test(low)) {
    effects.push({ kind: 'BOUNCE', target: 'all_creatures' });
  } else if (/\breturn\s+(?:a|another|an)\s+(land|creature|artifact|enchantment|permanent)\s+you\s+control\s+to\s+its\s+owner'?s\s+hand\b/i.test(low)) {
    const m = low.match(/\breturn\s+(a|another|an)\s+(land|creature|artifact|enchantment|permanent)\s+you\s+control\s+to\s+its\s+owner'?s\s+hand\b/i)!;
    const kindMap: Record<string, import('../types/index.js').SpellEffectSpec['target']> = {
      land: 'your_land',
      creature: 'your_creature',
      artifact: 'your_artifact',
      enchantment: 'your_enchantment',
      permanent: 'your_permanent',
    };
    effects.push({
      kind: 'BOUNCE',
      target: kindMap[m[2]] || 'your_land',
      ...(m[1] === 'another' ? { excludeSelf: true } : {}),
    });
  }

  // 4b. Reanimate / Regrow from graveyard
  const reanMatch = txt.match(/\breturn\s+target\s+(?:creature\s+)?card[^.]*?\bfrom\s+your\s+graveyard\s+to\s+(the\s+battlefield|your\s+hand)\b/i);
  if (reanMatch) {
    effects.push({
      kind: 'REANIMATE',
      target: 'self',
      reanimateDest: /battlefield/i.test(reanMatch[1]) ? 'battlefield' : 'hand'
    });
  }

  // 4c. Sacrifice Self (Ball Lightning, Blistering Firecat), Cataclysm-style Keep-1-Per-Type (Ajani -4), or Player Sacrifice (Edicts)
  if (
    /\beach\s+opponent\s+chooses\s+an\s+artifact,\s+a\s+creature,\s+an\s+enchantment,\s+and\s+a\s+planeswalker\s+from\s+among\s+the\s+nonland\s+permanents\s+they\s+control,\s+then\s+sacrifices\s+the\s+rest\b/i.test(low)
  ) {
    effects.push({ kind: 'SACRIFICE_KEEP_ONE_PER_TYPE', target: 'each_opponent' });
    return effects;
  }
  if (/\bsacrifice\s+~/i.test(low)) {
    effects.push({ kind: 'SACRIFICE_SELF', target: 'self' });
  } else if (/\beach\s+opponent\s+sacrifices\s+(?:a|one)\s+creature\b/i.test(low)) {
    effects.push({ kind: 'SACRIFICE_PLAYER', target: 'each_opponent', count: 1 });
  } else if (/\btarget\s+(?:player|opponent)\s+sacrifices\s+(?:a|one)\s+creature\b/i.test(low)) {
    setTarget('player');
    effects.push({ kind: 'SACRIFICE_PLAYER', target: 'player', count: 1 });
  }

  // 4d. Tap / Untap (Amulet of Vigor, Floodpits Drowner, Mana Vault)
  if (/\buntap\s+it\b/i.test(low)) {
    effects.push({ kind: 'TAP_UNTAP', target: 'triggering_card', untap: true });
  } else if (/\buntap\s+~/i.test(low)) {
    effects.push({ kind: 'TAP_UNTAP', target: 'self', untap: true });
  } else if (/\btap\s+target\s+creature\b/i.test(low)) {
    setTarget('creature');
    effects.push({ kind: 'TAP_UNTAP', target: 'creature', untap: false });
  } else if (/\buntap\s+target\s+creature\b/i.test(low)) {
    setTarget('creature');
    effects.push({ kind: 'TAP_UNTAP', target: 'creature', untap: true });
  } else if (/\btap\s+target\s+permanent\b/i.test(low)) {
    setTarget('permanent');
    effects.push({ kind: 'TAP_UNTAP', target: 'permanent', untap: false });
  } else if (/\buntap\s+target\s+permanent\b/i.test(low)) {
    setTarget('permanent');
    effects.push({ kind: 'TAP_UNTAP', target: 'permanent', untap: true });
  }

  // 5. Direct Damage (including self-damage like Mana Vault, nonbasic land damage like Sunspine Lynx,
  //    and dynamic/reflexive damage like Ajani, Nacatl Avenger 0!)
  const COLOR_NAME_MAP: Record<string, Color> = {
    white: 'W',
    blue: 'U',
    black: 'B',
    red: 'R',
    green: 'G'
  };
  const isReflexiveWhenDo = /^when\s+you\s+do\b/i.test(low);
  const condOtherColorMatch = txt.match(/\bif\s+you\s+control\s+an?\s+(white|blue|black|red|green)\s+permanent(?:\s+other\s+than\s+~)?\b/i);
  const conditionOtherColorPermanent = condOtherColorMatch ? COLOR_NAME_MAP[condOtherColorMatch[1].toLowerCase()] : undefined;

  if (/deals\s+damage\s+to\s+each\s+player\s+equal\s+to\s+the\s+number\s+of\s+nonbasic\s+lands/i.test(low)) {
    effects.push({ kind: 'DEAL_DAMAGE', target: 'each_player', amount: 1, amountExpr: 'nonbasic_lands_controlled' });
  }
  const dmgDyn = txt.match(
    /deals?\s+damage\s+equal\s+to\s+the\s+number\s+of\s+(creatures|artifacts)\s+you\s+control\s+to\s+(any\s+target|target\s+creature\s+or\s+planeswalker|target\s+creature|target\s+(?:player|opponent)|each\s+opponent)\b/i
  );
  if (dmgDyn) {
    const expr: SpellEffectSpec['amountExpr'] =
      dmgDyn[1].toLowerCase() === 'artifacts' ? 'artifacts_you_control' : 'creatures_you_control';
    const tgtPhrase = dmgDyn[2].toLowerCase();
    if (tgtPhrase === 'each opponent') {
      effects.push({
        kind: 'DEAL_DAMAGE',
        target: 'each_opponent',
        amount: 0,
        amountExpr: expr,
        ...(conditionOtherColorPermanent ? { conditionOtherColorPermanent } : {})
      });
    } else {
      const req: TargetRequirementKind =
        tgtPhrase.includes('any target')
          ? 'any_target'
          : tgtPhrase.includes('planeswalker')
          ? 'creature_or_pw'
          : tgtPhrase.includes('creature')
          ? 'creature'
          : 'player';
      if (!isReflexiveWhenDo) setTarget(req);
      effects.push({
        kind: 'DEAL_DAMAGE',
        target: req,
        amount: 0,
        amountExpr: expr,
        ...(conditionOtherColorPermanent ? { conditionOtherColorPermanent } : {}),
        ...(isReflexiveWhenDo ? { reflexiveTarget: true } : {})
      });
    }
  }
  const dmgSelf = txt.match(/(?:~|it)\s+deals\s+(\d+)\s+damage\s+to\s+you\b/i);
  if (dmgSelf) {
    effects.push({ kind: 'DEAL_DAMAGE', target: 'self', amount: parseInt(dmgSelf[1], 10) });
  }
  const dmgAny = !dmgDyn ? txt.match(/deals\s+(\d+)\s+damage\s+to\s+any\s+target/i) : null;
  const dmgCpw = !dmgDyn ? txt.match(/deals\s+(\d+)\s+damage\s+to\s+target\s+creature\s+or\s+planeswalker/i) : null;
  const dmgCre = !dmgDyn ? txt.match(/deals\s+(\d+)\s+damage\s+to\s+target\s+creature\b/i) : null;
  const dmgPlr = !dmgDyn ? txt.match(/deals\s+(\d+)\s+damage\s+to\s+target\s+(?:player|opponent)/i) : null;
  const dmgAllCre = !dmgDyn ? txt.match(/deals\s+(\d+)\s+damage\s+to\s+each\s+creature\b/i) : null;
  const dmgEachOpp = !dmgDyn ? txt.match(/deals\s+(\d+)\s+damage\s+to\s+each\s+opponent\b/i) : null;
  if (dmgAny) {
    if (!isReflexiveWhenDo) setTarget('any_target');
    effects.push({
      kind: 'DEAL_DAMAGE',
      target: 'any_target',
      amount: parseInt(dmgAny[1], 10),
      ...(conditionOtherColorPermanent ? { conditionOtherColorPermanent } : {}),
      ...(isReflexiveWhenDo ? { reflexiveTarget: true } : {})
    });
  } else if (dmgCpw) {
    if (!isReflexiveWhenDo) setTarget('creature_or_pw');
    effects.push({
      kind: 'DEAL_DAMAGE',
      target: 'creature_or_pw',
      amount: parseInt(dmgCpw[1], 10),
      ...(conditionOtherColorPermanent ? { conditionOtherColorPermanent } : {}),
      ...(isReflexiveWhenDo ? { reflexiveTarget: true } : {})
    });
  } else if (dmgCre) {
    if (!isReflexiveWhenDo) setTarget('creature');
    effects.push({
      kind: 'DEAL_DAMAGE',
      target: 'creature',
      amount: parseInt(dmgCre[1], 10),
      ...(conditionOtherColorPermanent ? { conditionOtherColorPermanent } : {}),
      ...(isReflexiveWhenDo ? { reflexiveTarget: true } : {})
    });
  } else if (dmgPlr) {
    if (!isReflexiveWhenDo) setTarget('player');
    effects.push({
      kind: 'DEAL_DAMAGE',
      target: 'player',
      amount: parseInt(dmgPlr[1], 10),
      ...(conditionOtherColorPermanent ? { conditionOtherColorPermanent } : {}),
      ...(isReflexiveWhenDo ? { reflexiveTarget: true } : {})
    });
  } else if (dmgAllCre) {
    effects.push({
      kind: 'DEAL_DAMAGE',
      target: 'all_creatures',
      amount: parseInt(dmgAllCre[1], 10),
      ...(conditionOtherColorPermanent ? { conditionOtherColorPermanent } : {})
    });
  } else if (dmgEachOpp) {
    effects.push({
      kind: 'DEAL_DAMAGE',
      target: 'each_opponent',
      amount: parseInt(dmgEachOpp[1], 10),
      ...(conditionOtherColorPermanent ? { conditionOtherColorPermanent } : {})
    });
  }

  // 6. Pump Until End of Turn
  const pumpTarget = txt.match(/target\s+creature\s+gets\s+([+-]\d+\/[+-]\d+)(?:[^.]*?\bgains?\s+([^.]+?))?\s+until\s+end\s+of\s+turn/i);
  const pumpTeam = txt.match(/creatures\s+you\s+control\s+get\s+([+-]\d+\/[+-]\d+)(?:[^.]*?\bgain\s+([^.]+?))?\s+until\s+end\s+of\s+turn/i);
  if (pumpTarget) {
    setTarget('creature');
    effects.push({
      kind: 'PUMP_EOT',
      target: 'creature',
      ptMod: pumpTarget[1],
      keywords: pumpTarget[2] ? extractKeywordsFromClause(pumpTarget[2]) : []
    });
  } else if (pumpTeam) {
    effects.push({
      kind: 'PUMP_EOT',
      target: 'your_creatures',
      ptMod: pumpTeam[1],
      keywords: pumpTeam[2] ? extractKeywordsFromClause(pumpTeam[2]) : []
    });
  }

  // 7. Ramp Basic Land (Rampant Growth, Cultivate, Kodama's Reach)
  if (/search your library for (?:up to two|a) basic land/i.test(low) && /onto the battlefield tapped/i.test(low)) {
    const isCultivate = /up to two basic land/i.test(low) && /other into your hand/i.test(low);
    effects.push({ kind: 'RAMP_BASIC_LAND', count: 1, tapped: true, extraToHand: isCultivate });
  }

  // 8. Draw / Put Back / Discard / Mill / Energy / Counters / Life / Tokens
  const drawSpell = txt.match(/\b(?:you\s+(?:may\s+)?|target\s+player\s+)?draws?\s+(a|an|one|two|three|four|five|six|seven|\d+)\s+cards?\b/i);
  if (drawSpell && !/\bif\b.*\bdraw\b/i.test(low)) {
    effects.push({ kind: 'DRAW', target: 'self', count: parseWordOrInt(drawSpell[1], 1) });
  }

  // 8b. Put cards from hand onto top/bottom of library (Brainstorm, Jace 0, etc.)
  const putBackMatch = txt.match(/put\s+(a|an|one|two|three|four|five|\d+)\s+cards?\s+from\s+your\s+hand\s+on\s+(top|the\s+bottom)\s+of\s+your\s+library/i);
  if (putBackMatch) {
    effects.push({
      kind: 'PUT_FROM_HAND_TO_LIBRARY',
      target: 'self',
      count: parseWordOrInt(putBackMatch[1], 1),
      libraryPosition: /bottom/i.test(putBackMatch[2]) ? 'bottom' : 'top'
    });
  }

  // 8c. Discard cards (Faithless Looting, Careful Study, Mind Rot, Behold the Beyond, etc.)
  const oppDiscardMatch = txt.match(/target\s+(?:player|opponent)\s+discards?\s+(a|an|one|two|three|four|five|\d+)\s+cards?/i);
  const eachOppDiscardMatch = !oppDiscardMatch
    ? txt.match(/each\s+opponent\s+discards?\s+(a|an|one|two|three|four|five|\d+)\s+cards?/i)
    : null;
  const selfDiscardMatch = !oppDiscardMatch && !eachOppDiscardMatch
    ? txt.match(/\bdiscards?\s+(a|an|one|two|three|four|five|\d+)\s+cards?\b/i)
    : null;
  if (/\bdiscard\s+your\s+hand\b/i.test(low)) {
    effects.push({ kind: 'DISCARD_CARDS', target: 'self', count: 99 });
  } else if (oppDiscardMatch) {
    setTarget('player');
    effects.push({ kind: 'DISCARD_CARDS', target: 'player', count: parseWordOrInt(oppDiscardMatch[1], 1) });
  } else if (eachOppDiscardMatch) {
    effects.push({ kind: 'DISCARD_CARDS', target: 'each_opponent', count: parseWordOrInt(eachOppDiscardMatch[1], 1) });
  } else if (selfDiscardMatch) {
    effects.push({ kind: 'DISCARD_CARDS', target: 'self', count: parseWordOrInt(selfDiscardMatch[1], 1) });
  }

  // 8c2. Mill N cards (Barrowgoyf, Hedron Crab, etc.)
  const millMatch = txt.match(/\b(target\s+(?:player|opponent)\s+|each\s+opponent\s+|you\s+)?mills?\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+cards?\b/i);
  if (millMatch) {
    const who = (millMatch[1] || '').toLowerCase();
    const cnt = parseWordOrInt(millMatch[2], 1);
    if (who.startsWith('target')) {
      setTarget('player');
      effects.push({ kind: 'MILL', target: 'player', count: cnt });
    } else if (who.startsWith('each opponent')) {
      effects.push({ kind: 'MILL', target: 'each_opponent', count: cnt });
    } else {
      effects.push({ kind: 'MILL', target: 'self', count: cnt });
    }
  }

  // 8c3. Energy counters ("you get {E}{E}", "and get {E}"), Poison / Experience / Rad counters, Proliferate, Extra Turn!
  const energyMatch = txt.match(/\b(?:you|and)\s+get\s+((?:\{E\})+)/i);
  if (energyMatch) {
    const cnt = (energyMatch[1].match(/\{E\}/gi) || []).length;
    if (cnt > 0) effects.push({ kind: 'ADD_ENERGY', target: 'self', count: cnt });
  }
  if (/\bproliferate\b/i.test(low)) {
    effects.push({ kind: 'PROLIFERATE', target: 'self' });
  }
  const expMatch = txt.match(/\b(?:you|and)\s+get\s+(a|an|one|two|three|\d+)\s+experience\s+counters?\b/i);
  if (expMatch) {
    effects.push({ kind: 'ADD_PLAYER_COUNTER', target: 'self', counterType: 'experience', count: parseWordOrInt(expMatch[1], 1) });
  }
  const oppPoisonMatch = txt.match(/\beach\s+opponent\s+gets\s+(a|an|one|two|three|\d+)\s+poison\s+counters?\b/i);
  const tgtPoisonMatch = !oppPoisonMatch
    ? txt.match(/\btarget\s+(?:player|opponent)\s+gets\s+(a|an|one|two|three|\d+)\s+poison\s+counters?\b/i)
    : null;
  if (oppPoisonMatch) {
    effects.push({ kind: 'ADD_PLAYER_COUNTER', target: 'each_opponent', counterType: 'poison', count: parseWordOrInt(oppPoisonMatch[1], 1) });
  } else if (tgtPoisonMatch) {
    setTarget('player');
    effects.push({ kind: 'ADD_PLAYER_COUNTER', target: 'player', counterType: 'poison', count: parseWordOrInt(tgtPoisonMatch[1], 1) });
  }
  const radEachMatch = txt.match(/\beach\s+(?:player|opponent)\s+gets\s+(a|an|one|two|three|\d+)\s+rad\s+counters?\b/i);
  const radTgtMatch = !radEachMatch
    ? txt.match(/\btarget\s+(?:player|opponent)\s+gets\s+(a|an|one|two|three|\d+)\s+rad\s+counters?\b/i)
    : null;
  if (radEachMatch) {
    effects.push({ kind: 'ADD_PLAYER_COUNTER', target: /opponent/i.test(radEachMatch[0]) ? 'each_opponent' : 'each_player', counterType: 'rad', count: parseWordOrInt(radEachMatch[1], 1) });
  } else if (radTgtMatch) {
    setTarget('player');
    effects.push({ kind: 'ADD_PLAYER_COUNTER', target: 'player', counterType: 'rad', count: parseWordOrInt(radTgtMatch[1], 1) });
  }
  if (/\btake\s+an\s+extra\s+turn\s+after\s+this\s+one\b/i.test(low)) {
    effects.push({ kind: 'EXTRA_TURN', target: 'self' });
  }

  // 8c4. Put counters on ~, target creature, or each <Subtype|creature> you control (Ajani +2, Cathars' Crusade, Aether Vial)
  const ctrSelfMatch = txt.match(/\bput\s+(a|an|one|two|three|four|five|\d+)\s+([+−-]\d+\/[+−-]\d+|[a-z]+)\s+counters?\s+on\s+~/i);
  if (ctrSelfMatch) {
    effects.push({
      kind: 'ADD_COUNTERS',
      target: 'self',
      counterType: ctrSelfMatch[2].replace('−', '-'),
      amount: parseWordOrInt(ctrSelfMatch[1], 1)
    });
  } else {
    const ctrEachYourMatch = txt.match(
      /\bput\s+(a|an|one|two|three|four|five|\d+)\s+([+−-]\d+\/[+−-]\d+|[a-z]+)\s+counters?\s+on\s+each\s+(?:(other)\s+)?([a-z]+)\s+you\s+control\b/i
    );
    const ctrEachAllMatch = !ctrEachYourMatch
      ? txt.match(/\bput\s+(a|an|one|two|three|four|five|\d+)\s+([+−-]\d+\/[+−-]\d+|[a-z]+)\s+counters?\s+on\s+each\s+creature\b/i)
      : null;
    const ctrTgtMatch = !ctrEachYourMatch && !ctrEachAllMatch
      ? txt.match(/\bput\s+(a|an|one|two|three|four|five|\d+)\s+([+−-]\d+\/[+−-]\d+|[a-z]+)\s+counters?\s+on\s+target\s+creature\b/i)
      : null;
    if (ctrEachYourMatch) {
      const nounLow = ctrEachYourMatch[4].toLowerCase();
      const isGenericCreature = nounLow === 'creature' || nounLow === 'creatures';
      effects.push({
        kind: 'ADD_COUNTERS',
        target: 'your_creatures',
        counterType: ctrEachYourMatch[2].replace('−', '-'),
        amount: parseWordOrInt(ctrEachYourMatch[1], 1),
        ...(ctrEachYourMatch[3] ? { excludeSelf: true } : {}),
        ...(!isGenericCreature ? { subtypeFilter: singularizeSubtype(nounLow), matchAllPermanentTypes: true } : {})
      });
    } else if (ctrEachAllMatch) {
      effects.push({
        kind: 'ADD_COUNTERS',
        target: 'all_creatures',
        counterType: ctrEachAllMatch[2].replace('−', '-'),
        amount: parseWordOrInt(ctrEachAllMatch[1], 1)
      });
    } else if (ctrTgtMatch) {
      setTarget('creature');
      effects.push({
        kind: 'ADD_COUNTERS',
        target: 'creature',
        counterType: ctrTgtMatch[2].replace('−', '-'),
        amount: parseWordOrInt(ctrTgtMatch[1], 1)
      });
    }
  }

  if (/\bconnives?\b/i.test(low)) {
    effects.push({ kind: 'DRAW', target: 'self', count: 1 });
    effects.push({ kind: 'DISCARD_CARDS', target: 'self', count: 1 });
    effects.push({ kind: 'ADD_COUNTERS', target: 'self', counterType: '+1/+1', amount: 1 });
  }

  const selfLose = txt.match(/\byou\s+lose\s+(\d+)\s+life\b/i);
  if (selfLose) {
    effects.push({ kind: 'SELF_LOSE_LIFE', target: 'self', amount: parseInt(selfLose[1], 10) });
  }
  const oppLose = txt.match(/\beach\s+opponent\s+loses\s+(\d+)\s+life\b/i);
  if (oppLose) {
    effects.push({ kind: 'OPPONENTS_LOSE_LIFE', target: 'each_opponent', amount: parseInt(oppLose[1], 10) });
  }
  const theyLose = !oppLose ? txt.match(/\b(?:they|that\s+player)\s+loses?\s+(\d+)\s+life\b/i) : null;
  if (theyLose) {
    effects.push({ kind: 'OPPONENTS_LOSE_LIFE', target: 'damaged_player', amount: parseInt(theyLose[1], 10) });
  }
  const selfGain = txt.match(/\byou\s+gain\s+(\d+)\s+life\b/i);
  if (selfGain) {
    effects.push({ kind: 'GAIN_LIFE', target: 'self', amount: parseInt(selfGain[1], 10) });
  }

  // Detect dynamic "for each" / "equal to" multiplier on this sentence!
  let sentenceAmountExpr: SpellEffectSpec['amountExpr'];
  if (/\bfor\s+each\s+opponent\b/i.test(low)) sentenceAmountExpr = 'opponents';
  else if (/\b(?:for\s+each\s+creature\s+you\s+control|equal\s+to\s+the\s+number\s+of\s+creatures\s+you\s+control)\b/i.test(low)) sentenceAmountExpr = 'creatures_you_control';
  else if (/\b(?:for\s+each\s+artifact\s+you\s+control|equal\s+to\s+the\s+number\s+of\s+artifacts\s+you\s+control)\b/i.test(low)) sentenceAmountExpr = 'artifacts_you_control';
  else if (/\b(?:for\s+each\s+card\s+in\s+your\s+hand|equal\s+to\s+the\s+number\s+of\s+cards\s+in\s+your\s+hand)\b/i.test(low)) sentenceAmountExpr = 'cards_in_hand';

  if (sentenceAmountExpr && /\byou\s+gain\s+life\s+equal\s+to\b/i.test(low)) {
    effects.push({ kind: 'GAIN_LIFE', target: 'self', amount: 1, amountExpr: sentenceAmountExpr });
  }
  if (sentenceAmountExpr && /\bdraw\s+a\s+card\s+for\s+each\b/i.test(low)) {
    effects.push({ kind: 'DRAW', target: 'self', count: 1, amountExpr: sentenceAmountExpr });
  }

  // 8d0. Ocelot Pride City's Blessing token copy ("for each token you control that entered this turn, create a token that's a copy of it")
  if (/for\s+each\s+token\s+you\s+control\s+that\s+entered\s+this\s+turn,\s*create\s+a\s+token\s+that'?s\s+a\s+copy\s+of\s+it/i.test(low)) {
    effects.push({ kind: 'COPY_TOKENS_ENTERED_THIS_TURN', target: 'self' });
    return effects;
  }

  // 8d. Universal Token Creation (Creature tokens of ANY subtype, Predefined Artifact tokens, Investigate, Named Land tokens!)
  const PREDEFINED_TOKEN_ORACLE: Record<string, string> = {
    Treasure: '{T}, Sacrifice this artifact: Add one mana of any color.',
    Gold: 'Sacrifice this artifact: Add one mana of any color.',
    Powerstone: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.",
    Clue: '{2}, Sacrifice this artifact: Draw a card.',
    Food: '{2}, {T}, Sacrifice this artifact: You gain 3 life.',
    Blood: '{1}, {T}, Discard a card, Sacrifice this artifact: Draw a card.',
    Map: '{1}, {T}, Sacrifice this artifact: Target creature you control explores.'
  };

  const tokCre = txt.match(
    /\bcreate\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:(tapped(?:\s+and\s+attacking)?)\s+)?(\d+\/\d+)\s+([^.,;]+?)\s+creature\s+tokens?(?:\s+with\s+("[^"]+"|[^.,;]+?))?(?:\s+named\s+([A-Z][A-Za-z0-9' -]+?))?(?=[.,;\n]|$|\s+that\b)/i
  );
  const tokArt = !tokCre
    ? txt.match(/\bcreate\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:(tapped)\s+)?(Treasure|Clue|Food|Blood|Map|Powerstone|Junk|Gold|Shard)\s+tokens?\b/i)
    : null;
  const tokNamed = !tokCre && !tokArt
    ? txt.match(/\bcreate\s+(a|an|one|two|three|four|five|\d+)\s+(?:(tapped)\s+)?[^.,;]*?\b(land|artifact|enchantment)\b[^.,;]*?\btokens?\s+named\s+([A-Z][A-Za-z0-9' -]+?)(?=[.,;\n]|$|\s+that\b|\s+with\b)/i)
    : null;

  if (tokCre) {
    const [pw, tg] = tokCre[3].split('/');
    const rawDesc = tokCre[4].trim();
    const tokenColors: Color[] = [];
    if (/\bwhite\b/i.test(rawDesc)) tokenColors.push('W');
    if (/\bblue\b/i.test(rawDesc)) tokenColors.push('U');
    if (/\bblack\b/i.test(rawDesc)) tokenColors.push('B');
    if (/\bred\b/i.test(rawDesc)) tokenColors.push('R');
    if (/\bgreen\b/i.test(rawDesc)) tokenColors.push('G');
    const subtypes = rawDesc
      .split(/\s+/)
      .filter(w => !/^(white|blue|black|red|green|colorless|artifact|enchantment|legendary|and)$/i.test(w))
      .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ') || 'Creature';
    const isArtCre = /\bartifact\b/i.test(rawDesc);
    const isEnchCre = /\benchantment\b/i.test(rawDesc);
    const typePrefix = `Token${isEnchCre ? ' Enchantment' : ''}${isArtCre ? ' Artifact' : ''} Creature`;
    const tokName = tokCre[6]?.trim() || subtypes;
    const rawWith = tokCre[5] || '';
    const quotedOracle = rawWith.match(/"([^"]+)"/)?.[1]?.trim();
    const kwList = rawWith ? extractKeywordsFromClause(rawWith) : [];
    const tapped = Boolean(tokCre[2] || /\bthat\s+(?:is|are)\s+tapped\b/i.test(txt));
    effects.push({
      kind: 'CREATE_TOKEN',
      count: parseWordOrInt(tokCre[1], 1),
      amountExpr: sentenceAmountExpr,
      tokenName: tokName,
      tokenTypeLine: `${typePrefix} — ${subtypes}`,
      tokenPower: pw,
      tokenToughness: tg,
      ...(tokenColors.length ? { tokenColors } : {}),
      ...(quotedOracle ? { tokenOracleText: quotedOracle } : {}),
      keywords: kwList,
      tapped
    });
  } else if (tokArt) {
    const tName = tokArt[3].charAt(0).toUpperCase() + tokArt[3].slice(1).toLowerCase();
    effects.push({
      kind: 'CREATE_TOKEN',
      count: parseWordOrInt(tokArt[1], 1),
      tokenName: tName,
      tokenTypeLine: `Token Artifact — ${tName}`,
      tokenOracleText: PREDEFINED_TOKEN_ORACLE[tName] || '',
      tapped: Boolean(tokArt[2])
    });
  } else if (tokNamed) {
    const tKind = tokNamed[3].charAt(0).toUpperCase() + tokNamed[3].slice(1).toLowerCase();
    const tName = tokNamed[4].trim();
    const isLand = tKind === 'Land';
    effects.push({
      kind: 'CREATE_TOKEN',
      count: parseWordOrInt(tokNamed[1], 1),
      tokenName: tName,
      tokenTypeLine: `Token ${tKind}`,
      tokenOracleText: isLand ? '({T}: Add {W}, {U}, {B}, {R}, or {G}.)' : '',
      tapped: Boolean(tokNamed[2])
    });
  }

  if (/\binvestigate\b/i.test(low)) {
    effects.push({
      kind: 'CREATE_TOKEN',
      count: 1,
      tokenName: 'Clue',
      tokenTypeLine: 'Token Artifact — Clue',
      tokenOracleText: PREDEFINED_TOKEN_ORACLE.Clue
    });
  }

  // 8e. Exile top N cards of a player's library (Ragavan, Gonti, Etali, etc.)
  const exileTopMatch = txt.match(
    /\bexile\s+the\s+top\s+(?:(a|an|one|two|three|four|five|\d+)\s+)?cards?\s+of\s+(that\s+player'?s|your|each\s+opponent'?s|target\s+(?:player|opponent)'?s)\s+library/i
  );
  if (exileTopMatch) {
    const cnt = exileTopMatch[1] ? parseWordOrInt(exileTopMatch[1], 1) : 1;
    const who = exileTopMatch[2].toLowerCase();
    if (who.startsWith('that player')) {
      effects.push({ kind: 'EXILE_TOP_LIBRARY', target: 'damaged_player', count: cnt });
    } else if (who.startsWith('your')) {
      effects.push({ kind: 'EXILE_TOP_LIBRARY', target: 'self', count: cnt });
    } else if (who.startsWith('each opponent')) {
      effects.push({ kind: 'EXILE_TOP_LIBRARY', target: 'each_opponent', count: cnt });
    } else {
      setTarget('player');
      effects.push({ kind: 'EXILE_TOP_LIBRARY', target: 'player', count: cnt });
    }
  }

  return effects;
}

function parseClauseSpellEffects(clause: string): {
  spellEffects: SpellEffectSpec[];
  targetRequirement?: TargetRequirementKind;
  unparsedClauses: string[];
} {
  const effects: SpellEffectSpec[] = [];
  const unparsedClauses: string[] = [];
  let targetRequirement: TargetRequirementKind | undefined;
  const setTarget = (t: TargetRequirementKind) => {
    if (!targetRequirement) targetRequirement = t;
  };

  const raw = String(clause || '').trim();
  if (!raw) return { spellEffects: effects, targetRequirement, unparsedClauses };

  // Special multi-sentence Rummage ("You may discard up to N cards. If you do, draw that many cards.")
  const rummageMatch = raw.match(
    /^(?:you\s+may\s+)?discard\s+up\s+to\s+(a|an|one|two|three|four|five|\d+)\s+cards?\.\s*if\s+you\s+do,\s*draw\s+that\s+many\s+cards?\.?$/i
  );
  if (rummageMatch) {
    const qty = parseWordOrInt(rummageMatch[1], 2);
    effects.push({
      kind: 'DISCARD_CARDS',
      target: 'self',
      count: qty,
      upTo: true,
      drawEqualToDiscarded: true
    });
    return { spellEffects: effects, targetRequirement, unparsedClauses };
  }

  // Special multi-sentence Galvanic Discharge ("Choose target creature or planeswalker. You get {E}{E}{E} (three energy counters), then you may pay any amount of {E}. ~ deals that much damage...")
  const galvMatch = raw.match(
    /choose\s+target\s+creature\s+or\s+planeswalker\.\s*you\s+get\s+((?:\{E\})+)(?:\s*\([^)]*\))?\s*,\s*then\s+you\s+may\s+pay\s+any\s+amount\s+of\s+\{E\}\.\s*~\s+deals\s+that\s+much\s+damage/i
  );
  if (galvMatch) {
    setTarget('creature_or_pw');
    const gainE = (galvMatch[1].match(/\{E\}/gi) || []).length;
    effects.push({ kind: 'ADD_ENERGY', target: 'self', count: gainE });
    effects.push({ kind: 'PAY_ENERGY_DAMAGE', target: 'creature_or_pw' });
    return { spellEffects: effects, targetRequirement, unparsedClauses };
  }

  // Special multi-sentence Guide of Souls attack trigger ("you may pay {E}{E}{E}. When/If you do, put two +1/+1 counters ... on target attacking creature")
  const payEBuffMatch = raw.match(
    /you\s+may\s+pay\s+((?:\{E\})+)\.\s*(?:if|when)\s+you\s+do,\s*put\s+(a|an|one|two|three|four|\d+)\s+\+1\/\+1\s+counters?(?:\s+and\s+a\s+flying\s+counter)?\s+on\s+target\s+(?:attacking\s+)?creature/i
  );
  if (payEBuffMatch) {
    const costE = (payEBuffMatch[1].match(/\{E\}/gi) || []).length;
    const cnt = parseWordOrInt(payEBuffMatch[2], 2);
    effects.push({
      kind: 'PAY_ENERGY_BUFF',
      target: 'creature',
      energyCost: costE,
      amount: cnt,
      keywords: /\bflying\b/i.test(raw) ? ['Flying'] : []
    });
    return { spellEffects: effects, targetRequirement, unparsedClauses };
  }

  // Special multi-sentence Winota / Collected Company / Muxus: Look at top N cards -> put a <Subtype> creature onto battlefield (tapped and attacking + optional keyword EOT)!
  const lookBfMatch = raw.match(
    /(?:look\s+at|reveal)\s+the\s+top\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+cards?\s+of\s+your\s+library[^.]*\.\s*you\s+may\s+put\s+(?:a|an|one)\s+(?:([A-Za-z]+)\s+)?creature\s+cards?\s+(?:from\s+among\s+them\s+)?onto\s+the\s+battlefield(\s+tapped(?:\s+and\s+attacking)?)?/i
  );
  if (lookBfMatch) {
    const n = parseWordOrInt(lookBfMatch[1], 6);
    const sub = lookBfMatch[2] && !/^(?:nonland|colorless)$/i.test(lookBfMatch[2]) ? [lookBfMatch[2]] : undefined;
    const tapAtk = (lookBfMatch[3] || '').toLowerCase();
    const grantKws: string[] = [];
    if (/gains?\s+indestructible\s+until\s+end\s+of\s+turn/i.test(raw)) grantKws.push('Indestructible');
    if (/gains?\s+haste\s+until\s+end\s+of\s+turn/i.test(raw)) grantKws.push('Haste');
    effects.push({
      kind: 'LOOK_TOP_PICK',
      target: 'self',
      lookTopCount: n,
      lookTopFilter: 'creature',
      lookTopDest: 'battlefield',
      lookTopSubtypes: sub,
      tapped: /tapped/.test(tapAtk),
      attacking: /attacking/.test(tapAtk),
      grantKeywordsEot: grantKws.length ? grantKws : undefined
    });
    return { spellEffects: effects, targetRequirement, unparsedClauses };
  }

  // Special multi-sentence Impulse / Ancient Stirrings / Atraxa look-at-top-N-and-pick!
  const lookPickMatch = raw.match(
    /(?:look\s+at|reveal)\s+the\s+top\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+cards?\s+of\s+your\s+library[^.]*\.\s*(?:you\s+may\s+)?(?:reveal\s+|put\s+)(?:a|an|one)\s+(?:(colorless|creature|land|instant\s+or\s+sorcery|permanent)\s+)?cards?\s+(?:from\s+among\s+them\s+)?(?:and\s+put\s+it\s+)?into\s+your\s+hand/i
  );
  if (lookPickMatch) {
    const n = parseWordOrInt(lookPickMatch[1], 4);
    const rawFilter = (lookPickMatch[2] || 'any').toLowerCase().replace(/\s+/g, '_');
    const filter = (['colorless', 'creature', 'land', 'instant_or_sorcery', 'permanent'].includes(rawFilter)
      ? rawFilter
      : 'any') as SpellEffectSpec['lookTopFilter'];
    effects.push({ kind: 'LOOK_TOP_PICK', target: 'self', lookTopCount: n, lookTopFilter: filter });
    return { spellEffects: effects, targetRequirement, unparsedClauses };
  }

  // Generic Token Copy (CR 707.2 — Reflection of Kiki-Jiki, Kiki-Jiki, Twinflame, Heat Shimmer, Cackling Counterpart, Quasiduplicate, etc.)
  const copyTokenMatch = raw.match(
    /\bcreate\s+(a|an|one|two|three|four|five|\d+)\s+(?:(tapped(?:\s+and\s+attacking)?)\s+)?tokens?\s+that(?:'s|\s+is|\s+are)\s+(?:a\s+)?cop(?:y|ies)\s+of\s+(another\s+|other\s+)?target\s+(nonlegendary\s+)?(creature|artifact|permanent)(\s+you\s+control)?\b/i
  );
  if (copyTokenMatch) {
    const qty = parseWordOrInt(copyTokenMatch[1], 1);
    const tapAtk = (copyTokenMatch[2] || '').toLowerCase();
    const isOther = Boolean(copyTokenMatch[3]);
    const isNonlegendary = Boolean(copyTokenMatch[4]);
    const what = copyTokenMatch[5].toLowerCase();
    const youControl = Boolean(copyTokenMatch[6]);

    let req: TargetRequirementKind = 'creature';
    if (what === 'creature') {
      if (youControl && isOther && isNonlegendary) req = 'other_your_nonlegendary_creature';
      else if (youControl && isNonlegendary) req = 'your_nonlegendary_creature';
      else if (youControl && isOther) req = 'other_your_creature';
      else if (youControl) req = 'your_creature';
      else req = 'creature';
    } else if (what === 'artifact') {
      req = 'artifact_or_enchantment';
    } else {
      req = 'permanent';
    }
    setTarget(req);

    const exceptMatch = raw.match(/\bexcept\s+([^.\n]+)/i);
    const exceptText = exceptMatch ? exceptMatch[1] : '';
    const extraKeywords: string[] = [];
    if (exceptText) {
      extractKeywordsFromClause(exceptText).forEach(kw => {
        if (!extraKeywords.includes(kw)) extraKeywords.push(kw);
      });
    }
    if (/\b(?:it|they|that\s+token|those\s+tokens)\s+gains?\s+haste\b/i.test(raw) && !extraKeywords.includes('Haste')) {
      extraKeywords.push('Haste');
    }
    const removeLegendary = /\bisn'?t\s+legendary\b|\bnot\s+legendary\b/i.test(exceptText || raw);
    const sacrificeAtNextEndStep = /\bsacrifice\s+(?:it|them|that\s+token|those\s+tokens)\s+at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step\b|\bat\s+the\s+beginning\s+of\s+the\s+(?:next\s+)?end\s+step,\s*sacrifice\s+(?:it|them|this\s+\w+)\b/i.test(raw);
    const exileAtNextEndStep = !sacrificeAtNextEndStep && /\bexile\s+(?:it|them|that\s+token|those\s+tokens)\s+at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step\b|\bat\s+the\s+beginning\s+of\s+the\s+(?:next\s+)?end\s+step,\s*exile\s+(?:it|them|this\s+\w+)\b/i.test(raw);

    effects.push({
      kind: 'CREATE_TOKEN_COPY',
      target: req,
      count: qty,
      ...(isOther ? { excludeSelf: true } : {}),
      ...(extraKeywords.length ? { keywords: extraKeywords } : {}),
      ...(removeLegendary ? { removeLegendary: true } : {}),
      tapped: /tapped/.test(tapAtk),
      attacking: /attacking/.test(tapAtk),
      ...(sacrificeAtNextEndStep ? { sacrificeAtNextEndStep: true } : {}),
      ...(exileAtNextEndStep ? { exileAtNextEndStep: true } : {})
    });
    return { spellEffects: effects, targetRequirement, unparsedClauses };
  }

  const isLinkedWhole =
    (/exile\s+(?:up to one\s+)?(?:another\s+|other\s+)?target\s+creature/i.test(raw) && /(controller gains life equal to its power|search their library for a basic land)/i.test(raw)) ||
    (/exile\s+[^.]*target/i.test(raw) && /return\s+(?:that|those|it)\b[^.]*to\s+the\s+battlefield/i.test(raw)) ||
    (/look at the top/i.test(raw) && /put them back in any order/i.test(raw)) ||
    (/exile all cards from target player'?s library/i.test(raw) && /shuffles?/i.test(raw));

  const sentences = isLinkedWhole
    ? [raw]
    : raw
        .split(/(?<=[.!?])\s+|\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);

  for (const sent of sentences) {
    const parsed = parseSingleSentenceEffects(sent, setTarget);
    if (parsed.length > 0) {
      effects.push(...parsed);
    } else if (!/^(?:then\s+)?shuffle\.?$/i.test(sent)) {
      unparsedClauses.push(sent);
    }
  }

  return { spellEffects: effects, targetRequirement, unparsedClauses };
}

function parseActivatedAbilities(cleanText: string, typeLine: string, cardName: string): ActivatedAbilitySpec[] {
  const abilities: ActivatedAbilitySpec[] = [];
  const lines = String(cleanText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const isPlaneswalker = /\bplaneswalker\b/i.test(typeLine || '');

  lines.forEach((line, idx) => {
    // 1. Equip {X}
    const equipMatch = line.match(/^equip\s+((?:\{[^}]+\})+)/i);
    if (equipMatch) {
      abilities.push({
        actIdx: idx,
        kind: 'EQUIP',
        label: `Equip ${equipMatch[1]}`,
        costText: equipMatch[1],
        manaCost: equipMatch[1],
        tapCost: false,
        sacSelf: false,
        isManaAbility: false,
        requiresTarget: 'creature',
        effectText: `Attach ~ to target creature you control (${equipMatch[1]}).`
      });
      return;
    }

    // 2. Planeswalker Loyalty Abilities (+2: ..., 0: ..., −1: ..., -3: ...)
    const loyMatch = isPlaneswalker ? line.match(/^([+−–-]\d+|0)\s*:\s*(.+)$/) : null;
    if (loyMatch) {
      const rawDelta = loyMatch[1].replace(/[−–]/g, '-');
      const loyaltyDelta = parseInt(rawDelta, 10) || 0;
      const effectText = loyMatch[2].trim();
      const parsedEff = parseClauseSpellEffects(effectText);
      const signStr = loyaltyDelta > 0 ? `+${loyaltyDelta}` : `${loyaltyDelta}`;
      abilities.push({
        actIdx: idx,
        kind: 'LOYALTY',
        label: `[${signStr}] ${effectText.slice(0, 38)}${effectText.length > 38 ? '…' : ''}`,
        costText: signStr,
        tapCost: false,
        sacSelf: false,
        loyaltyDelta,
        isManaAbility: false,
        requiresTarget: parsedEff.targetRequirement,
        spellEffects: parsedEff.spellEffects,
        effectText
      });
      return;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) return;
    const costText = line.slice(0, colonIdx).trim();
    const effectText = line.slice(colonIdx + 1).trim();
    if (/^(when|whenever|at the beginning)/i.test(costText)) return;

    const tapCost = /\{T\}/i.test(costText);
    const sacSelf = /sacrifice\s+(?:~|this\s+\w+)/i.test(costText);
    const lifeMatch = costText.match(/pay\s+(\d+)\s+life/i);
    const lifeCost = lifeMatch ? parseInt(lifeMatch[1], 10) : undefined;
    const manaCostSyms = (costText.match(/\{(?:\d+|[WUBRGCX])\}/gi) || []).join('');

    // 3. Fetchland ("{T}, Pay 1 life, Sacrifice ~: Search your library for an Island or Swamp card, put it onto the battlefield, then shuffle.")
    const fetchMatch = effectText.match(/search your library for an?\s+(Plains|Island|Swamp|Mountain|Forest)(?:\s+or\s+(Plains|Island|Swamp|Mountain|Forest))?\s+card.*onto the battlefield/i);
    if (sacSelf && fetchMatch) {
      const subs = [fetchMatch[1], fetchMatch[2]].filter(Boolean) as string[];
      abilities.push({
        actIdx: idx,
        kind: 'FETCH_LAND',
        label: `Crack Fetch (${subs.join('/')})`,
        costText,
        manaCost: manaCostSyms || undefined,
        tapCost,
        sacSelf: true,
        lifeCost,
        isManaAbility: false,
        fetchSubtypes: subs,
        effectText
      });
      return;
    }

    // Parse optional CR 106.6 mana spending restriction from trailing sentences of `effectText`
    const firstDotIdx = effectText.indexOf('.');
    const tailAfterAdd = (firstDotIdx >= 0 ? effectText.slice(firstDotIdx + 1) : '').trim();
    const manaRestriction = parseManaSpendRestrictionClause(tailAfterAdd);

    // 4. Treasure / Gold / Black Lotus / Jeweled Lotus / Any-Color Sacrifice Mana (CR 106.1a/b + 106.6)
    const sacAnyColorMatch = sacSelf
      ? effectText.match(/add\s+(one|two|three|four|\d+)\s+mana\s+of\s+any(?:\s+one)?\s+(color|type)\b/i)
      : null;
    if (sacAnyColorMatch) {
      const qtyWord = sacAnyColorMatch[1].toLowerCase();
      const manaAmount =
        qtyWord === 'four' ? 4 :
        qtyWord === 'three' ? 3 :
        qtyWord === 'two' ? 2 :
        qtyWord === 'one' ? 1 :
        Math.max(1, parseInt(qtyWord, 10) || 1);
      const allowsColorless = sacAnyColorMatch[2].toLowerCase() === 'type';
      const allowedManaTypes: ManaType[] = allowsColorless
        ? ['W', 'U', 'B', 'R', 'G', 'C']
        : ['W', 'U', 'B', 'R', 'G'];
      abilities.push({
        actIdx: idx,
        kind: 'SAC_MANA',
        label: manaAmount > 1 ? `Sacrifice for ${manaAmount} Mana of Any Color` : 'Sacrifice for Any Color Mana',
        costText,
        manaCost: manaCostSyms || undefined,
        tapCost,
        sacSelf: true,
        lifeCost,
        isManaAbility: true,
        anyColor: true,
        manaAmount,
        allowedManaTypes,
        ...(manaRestriction ? { manaRestriction } : {}),
        effectText
      });
      return;
    }

    // 5. Clue / Food sacrifice abilities
    if (sacSelf && /draw a card/i.test(effectText)) {
      abilities.push({
        actIdx: idx,
        kind: 'SAC_DRAW',
        label: `Sacrifice (${manaCostSyms || '0'}): Draw 1`,
        costText,
        manaCost: manaCostSyms || undefined,
        tapCost,
        sacSelf: true,
        isManaAbility: false,
        spellEffects: [{ kind: 'DRAW', count: 1 }],
        effectText
      });
      return;
    }
    if (sacSelf && /gain (\d+) life/i.test(effectText)) {
      const gAmt = parseInt(effectText.match(/gain (\d+) life/i)![1], 10) || 3;
      abilities.push({
        actIdx: idx,
        kind: 'SAC_GAIN_LIFE',
        label: `Sacrifice (${manaCostSyms || '0'}): +${gAmt} Life`,
        costText,
        manaCost: manaCostSyms || undefined,
        tapCost,
        sacSelf: true,
        isManaAbility: false,
        spellEffects: [{ kind: 'GAIN_LIFE', amount: gAmt }],
        effectText
      });
      return;
    }

    // 6. Standard Mana Ability ("{T}: Add {G}", "{T}: Add {C}{C}", "{T}: Add {R} or {W}", Commander Identity, Any Color)
    const selfDmgMatch = effectText.match(/deals\s+(\d+)\s+damage\s+to\s+you\b/i);
    const selfDamage = selfDmgMatch ? parseInt(selfDmgMatch[1], 10) : undefined;

    const cmdIdManaMatch = effectText.match(
      /^add\s+(one|two|three|four|\d+)\s+mana\s+of\s+any(?:\s+one)?\s+color\s+in\s+your\s+commander'?s\s+color\s+identity\b/i
    );
    if (cmdIdManaMatch) {
      const qtyWord = cmdIdManaMatch[1].toLowerCase();
      const manaAmount =
        qtyWord === 'four' ? 4 :
        qtyWord === 'three' ? 3 :
        qtyWord === 'two' ? 2 :
        qtyWord === 'one' ? 1 :
        Math.max(1, parseInt(qtyWord, 10) || 1);
      abilities.push({
        actIdx: idx,
        kind: 'MANA',
        label: 'Add Commander Color',
        costText,
        manaCost: manaCostSyms || undefined,
        tapCost,
        sacSelf,
        lifeCost,
        selfDamage,
        isManaAbility: true,
        anyColor: true,
        manaAmount,
        producesCommanderIdentity: true,
        ...(manaRestriction ? { manaRestriction } : {}),
        effectText
      });
      return;
    }

    const anyColorManaMatch = effectText.match(
      /^add\s+(one|two|three|four|\d+)\s+mana\s+of\s+any(?:\s+one)?\s+(color|type)\b/i
    );
    const choiceManaMatch = effectText.match(/^add\s+(\{[WUBRGC]\}(?:(?:,\s*|\s+or\s+|\s*,\s*or\s+)\{[WUBRGC]\})+)/i);
    if (anyColorManaMatch && !/target/i.test(effectText)) {
      const qtyWord = anyColorManaMatch[1].toLowerCase();
      const manaAmount =
        qtyWord === 'four' ? 4 :
        qtyWord === 'three' ? 3 :
        qtyWord === 'two' ? 2 :
        qtyWord === 'one' ? 1 :
        Math.max(1, parseInt(qtyWord, 10) || 1);
      const allowsColorless = anyColorManaMatch[2].toLowerCase() === 'type';
      const allowedManaTypes: ManaType[] = allowsColorless
        ? ['W', 'U', 'B', 'R', 'G', 'C']
        : ['W', 'U', 'B', 'R', 'G'];
      abilities.push({
        actIdx: idx,
        kind: 'MANA',
        label: manaAmount > 1 ? `Add ${manaAmount} Mana of Any Color` : 'Add Any Color Mana',
        costText,
        manaCost: manaCostSyms || undefined,
        tapCost,
        sacSelf,
        lifeCost,
        selfDamage,
        isManaAbility: true,
        anyColor: true,
        manaAmount,
        allowedManaTypes,
        ...(manaRestriction ? { manaRestriction } : {}),
        effectText
      });
      return;
    }
    if (choiceManaMatch && !/target/i.test(effectText)) {
      const syms = choiceManaMatch[1].match(/\{([WUBRGC])\}/gi) || [];
      const uniq = Array.from(new Set(syms.map(s => s.slice(1, -1).toUpperCase() as ManaType)));
      uniq.forEach((ch, mIdx) => {
        abilities.push({
          actIdx: idx * 10 + mIdx,
          kind: 'MANA',
          label: `Add {${ch}}`,
          costText,
          manaCost: manaCostSyms || undefined,
          tapCost,
          sacSelf,
          lifeCost,
          selfDamage,
          isManaAbility: true,
          producesMana: [ch],
          ...(manaRestriction ? { manaRestriction } : {}),
          effectText
        });
      });
      return;
    }

    const manaAddMatch = effectText.match(/^add\s+((?:\{[WUBRGC]\})+)/i);
    const producesMana: ManaType[] = [];
    if (manaAddMatch) {
      const syms = manaAddMatch[1].match(/\{([WUBRGC])\}/gi) || [];
      syms.forEach(s => {
        const ch = s.slice(1, -1).toUpperCase() as ManaType;
        producesMana.push(ch);
      });
    }
    const isManaAbility = producesMana.length > 0 && !/target/i.test(effectText);
    const parsedGeneric = isManaAbility ? { spellEffects: [], targetRequirement: undefined } : parseClauseSpellEffects(effectText);
    abilities.push({
      actIdx: idx,
      kind: isManaAbility ? 'MANA' : 'GENERIC',
      label: isManaAbility ? `Add ${producesMana.map(m => `{${m}}`).join('')}` : `${costText}: ${effectText.slice(0, 36)}`,
      costText,
      manaCost: manaCostSyms || undefined,
      tapCost,
      sacSelf,
      lifeCost,
      selfDamage,
      isManaAbility,
      producesMana: producesMana.length ? producesMana : undefined,
      ...(isManaAbility && manaRestriction ? { manaRestriction } : {}),
      requiresTarget: parsedGeneric.targetRequirement,
      spellEffects: parsedGeneric.spellEffects.length ? parsedGeneric.spellEffects : undefined,
      effectText
    });
  });

  // Implicit Treasure / Gold / Powerstone / Clue / Food token abilities when oracleText is empty
  const lowName = String(cardName || '').trim().toLowerCase();
  if (!abilities.length) {
    if (lowName === 'treasure') {
      abilities.push({
        actIdx: 120, kind: 'SAC_MANA', label: 'Sacrifice Treasure (+1 Mana of Any Color)',
        costText: '{T}, Sacrifice Treasure', tapCost: true, sacSelf: true, isManaAbility: true,
        anyColor: true, manaAmount: 1, allowedManaTypes: ['W', 'U', 'B', 'R', 'G'],
        effectText: 'Add one mana of any color.'
      });
    } else if (lowName === 'gold') {
      abilities.push({
        actIdx: 123, kind: 'SAC_MANA', label: 'Sacrifice Gold (+1 Mana of Any Color)',
        costText: 'Sacrifice Gold', tapCost: false, sacSelf: true, isManaAbility: true,
        anyColor: true, manaAmount: 1, allowedManaTypes: ['W', 'U', 'B', 'R', 'G'],
        effectText: 'Add one mana of any color.'
      });
    } else if (lowName === 'powerstone') {
      abilities.push({
        actIdx: 124, kind: 'MANA', label: 'Add {C} (Powerstone)',
        costText: '{T}', tapCost: true, sacSelf: false, isManaAbility: true,
        producesMana: ['C'],
        manaRestriction: {
          label: "Can't cast nonartifact spells",
          allowSpells: true,
          allowAbilities: true,
          allowOtherCosts: true,
          forbidSpellWithoutCardType: 'artifact'
        },
        effectText: "Add {C}. This mana can't be spent to cast a nonartifact spell."
      });
    } else if (lowName === 'clue') {
      abilities.push({
        actIdx: 121, kind: 'SAC_DRAW', label: 'Sacrifice Clue ({2}): Draw 1',
        costText: '{2}, Sacrifice Clue', manaCost: '{2}', tapCost: false, sacSelf: true, isManaAbility: false, spellEffects: [{ kind: 'DRAW', count: 1 }], effectText: 'Draw a card.'
      });
    } else if (lowName === 'food') {
      abilities.push({
        actIdx: 122, kind: 'SAC_GAIN_LIFE', label: 'Sacrifice Food ({2}): +3 Life',
        costText: '{2}, {T}, Sacrifice Food', manaCost: '{2}', tapCost: true, sacSelf: true, isManaAbility: false, spellEffects: [{ kind: 'GAIN_LIFE', amount: 3 }], effectText: 'You gain 3 life.'
      });
    }
  }

  // Implicit basic land mana abilities (CR 305.6)
  if (!abilities.some(a => a.isManaAbility)) {
    const tl = String(typeLine || '');
    const basicMap: Array<[RegExp, ManaType]> = [
      [/\bPlains\b/i, 'W'],
      [/\bIsland\b/i, 'U'],
      [/\bSwamp\b/i, 'B'],
      [/\bMountain\b/i, 'R'],
      [/\bForest\b/i, 'G']
    ];
    basicMap.forEach(([re, mType], bIdx) => {
      if (re.test(tl)) {
        abilities.push({
          actIdx: 100 + bIdx,
          kind: 'MANA',
          label: `Tap for {${mType}}`,
          costText: '{T}',
          tapCost: true,
          sacSelf: false,
          isManaAbility: true,
          producesMana: [mType],
          effectText: `Add {${mType}}.`
        });
      }
    });
  }

  return abilities;
}

function parseSpellEffects(cleanText: string, typeLine: string): {
  spellEffects: SpellEffectSpec[];
  modalOptions?: ModalSpellOption[];
  targetRequirement?: TargetRequirementKind;
} {
  // Aura spells require targeting the enchanted object at cast time (CR 303.4a)
  if (/\baura\b/i.test(typeLine || '')) {
    const enchMatch = cleanText.match(/^enchant\s+([^\n.]+)/im);
    if (enchMatch) {
      const what = enchMatch[1].toLowerCase();
      if (/\bcreature\b/.test(what)) return { spellEffects: [], targetRequirement: 'creature' };
      if (/\bartifact\b|\benchantment\b/.test(what)) return { spellEffects: [], targetRequirement: 'artifact_or_enchantment' };
      if (/\bplayer\b|\bopponent\b/.test(what)) return { spellEffects: [], targetRequirement: 'player' };
      return { spellEffects: [], targetRequirement: 'permanent' };
    }
    return { spellEffects: [], targetRequirement: 'permanent' };
  }

  if (!/\b(instant|sorcery)\b/i.test(typeLine || '')) {
    return { spellEffects: [] };
  }

  // Modal spells ("Choose one —\n• ...\n• ...") like Abrade, Boros Charm, Command cycles!
  const lines = String(cleanText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (/^choose one\b/i.test(lines[0] || '') && lines.some(l => l.startsWith('•'))) {
    const modalOptions: ModalSpellOption[] = [];
    lines.filter(l => l.startsWith('•')).forEach((bullet, idx) => {
      const body = bullet.replace(/^•\s*/, '').trim();
      const parsed = parseClauseSpellEffects(body);
      if (parsed.spellEffects.length > 0) {
        modalOptions.push({
          idx,
          label: body,
          effect: parsed.spellEffects[0],
          targetRequirement: parsed.targetRequirement
        });
      }
    });
    if (modalOptions.length >= 2) {
      return { spellEffects: [], modalOptions };
    }
  }

  return parseClauseSpellEffects(cleanText);
}

export function compileCardDSL(card: Pick<CardObject, 'name' | 'typeLine' | 'oracleText' | 'keywords' | 'faces' | 'activeFaceIndex' | 'dsl'>): CardDSL {
  if (card.dsl && card.dsl.schemaVersion === 1 && (!card.faces || card.faces.length <= 1)) {
    return card.dsl;
  }
  const face = card.faces && card.faces[card.activeFaceIndex || 0];
  const activeName = face ? face.name : card.name;
  const registered = getRegisteredCardDSL(activeName);
  if (registered) return registered;
  const activeType = face ? face.typeLine : card.typeLine;
  const activeOracle = face ? face.oracleText : card.oracleText;
  const rawKws = Array.isArray(card.keywords) ? card.keywords : [];

  const cacheKey = `${activeName}|${activeType}|${activeOracle}|${rawKws.join(',')}`;
  const cached = dslCache.get(cacheKey);
  if (cached) return cached;

  const cleanText = normalizeCardSelfRef(stripReminderText(activeOracle), activeName);
  const kwSet = new Set<string>();
  for (const k of rawKws) {
    const canon = CANONICAL_KEYWORDS.find(ck => ck.toLowerCase() === String(k || '').toLowerCase());
    if (canon) kwSet.add(canon);
  }

  const lines = cleanText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let cantBeBlocked = false;
  let toxicValue = 0;

  for (const line of lines) {
    const toxicMatch = line.match(/\btoxic\s+(\d+)\b/i);
    if (toxicMatch) {
      toxicValue = Math.max(toxicValue, parseInt(toxicMatch[1], 10) || 1);
      kwSet.add('Toxic');
    }
    if (/^(?:~|this\s+\w+)\s+can't be blocked\.?$/i.test(line)) {
      cantBeBlocked = true;
      kwSet.add('Unblockable');
    }
    if (!/^(when|whenever|at the beginning of|all |other |creatures |equipped |enchanted |if )/i.test(line) && !line.includes(':')) {
      const tokens = line.split(/,\s*/);
      const allKws = tokens.length > 0 && tokens.every(tok =>
        CANONICAL_KEYWORDS.some(ck => new RegExp(`^${ck.replace(/\s+/g, '\\s+')}(?:\\s+\\S+)?$`, 'i').test(tok.trim()))
      );
      if (allKws) {
        extractKeywordsFromClause(line).forEach(k => kwSet.add(k));
      }
    }
  }

  const triggers: TriggeredAbilitySpec[] = [];
  const ROMAN_CHAPTERS: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
  let sagaFinalChapter = 0;

  lines.forEach((line, idx) => {
    // CR 714: Saga chapter lines ("I — ...", "I, II — ...", "III — ...")
    const sagaMatch = line.match(/^((?:I|II|III|IV|V|VI)(?:\s*,\s*(?:I|II|III|IV|V|VI))*)\s*[—–-]\s*(.+)$/);
    if (sagaMatch && /\bsaga\b/i.test(activeType)) {
      const chapters = sagaMatch[1]
        .split(',')
        .map(r => ROMAN_CHAPTERS[r.trim()])
        .filter((n): n is number => n !== undefined);
      const effectText = sagaMatch[2].trim();
      const parsedCh = parseClauseSpellEffects(effectText);
      const quickCh = extractQuickEffects(effectText);
      for (const ch of chapters) {
        sagaFinalChapter = Math.max(sagaFinalChapter, ch);
        triggers.push({
          trigIdx: 100 + idx * 10 + ch,
          triggerKey: `${activeName.toLowerCase()}::SAGA_CHAPTER::${ch}`,
          event: 'SAGA_CHAPTER',
          scope: `chapter:${ch}`,
          sagaChapter: ch,
          optional: /^(?:if\s+[^,]+,\s*)?you may\b/i.test(effectText) && !parsedCh.spellEffects.some(e => e.upTo),
          fullText: line,
          effectText,
          quickEffects: quickCh,
          spellEffects: parsedCh.spellEffects.length ? parsedCh.spellEffects : undefined,
          targetRequirement: parsedCh.targetRequirement
        });
      }
      return;
    }

    const stripped = line.replace(/^[A-Za-z ]{3,22}(?:\s*[—–]\s*|\s+-\s+)/, '');
    const m = stripped.match(/^(When|Whenever|At the beginning of)\s+([^,]+),\s*(.+)$/i);
    if (!m) return;
    const classified = classifyTriggerCondition(m[1], m[2]);
    if (!classified) return;
    let effectText = m[3].trim();
    let interveningIf: TriggeredAbilitySpec['interveningIf'];
    const ifMatch = effectText.match(/^if\s+([^,]+),\s*(.+)$/i);
    if (ifMatch) {
      const condLow = ifMatch[1].toLowerCase().trim();
      if (/you\s+gained\s+life\s+this\s+turn/.test(condLow)) {
        interveningIf = 'gained_life_this_turn';
        effectText = ifMatch[2].trim();
      } else if (/a\s+creature\s+died\s+this\s+turn/.test(condLow)) {
        interveningIf = 'creature_died_this_turn';
        effectText = ifMatch[2].trim();
      } else if (/you\s+attacked\s+this\s+turn/.test(condLow)) {
        interveningIf = 'attacked_this_turn';
        effectText = ifMatch[2].trim();
      } else if (/you\s+cast\s+two\s+or\s+more\s+spells\s+this\s+turn/.test(condLow)) {
        interveningIf = 'cast_two_spells_this_turn';
        effectText = ifMatch[2].trim();
      } else if (/^~\s+is\s+tapped$/.test(condLow)) {
        interveningIf = 'self_is_tapped';
        effectText = ifMatch[2].trim();
      }
    }
    const parsedTrig = parseClauseSpellEffects(effectText);
    triggers.push({
      trigIdx: idx,
      triggerKey: `${activeName.toLowerCase()}::${classified.event}::${idx}`,
      event: classified.event,
      scope: classified.scope,
      ...(classified.batchOnce ? { batchOnce: true } : {}),
      interveningIf,
      optional: /^(?:if\s+[^,]+,\s*)?you may\b/i.test(effectText),
      fullText: stripped,
      effectText,
      quickEffects: extractQuickEffects(effectText),
      spellEffects: parsedTrig.spellEffects.length ? parsedTrig.spellEffects : undefined,
      targetRequirement: parsedTrig.targetRequirement
    });
  });

  if (kwSet.has('Prowess') && !triggers.some(t => t.event === 'SPELL_CAST' && t.scope === 'you_noncreature')) {
    triggers.push({
      trigIdx: 99,
      triggerKey: `${activeName.toLowerCase()}::SPELL_CAST::prowess`,
      event: 'SPELL_CAST',
      scope: 'you_noncreature',
      optional: false,
      fullText: 'Prowess — Whenever you cast a noncreature spell, ~ gets +1/+1 until end of turn.',
      effectText: '~ gets +1/+1 until end of turn.',
      quickEffects: [{ type: 'tempBuff', ptMod: '+1/+1', label: '+1/+1 EOT' }]
    });
  }

  // CR 702.181: Mobilize N (e.g., Voice of Victory — "Whenever this creature attacks, create N tapped and attacking 1/1 red Warrior creature tokens. Sacrifice them at the beginning of the next end step.")
  const mobMatch = cleanText.match(/\bmobilize\s+(\d+)\b/i);
  if (mobMatch) {
    const mobN = Math.max(1, parseInt(mobMatch[1], 10) || 1);
    kwSet.add('Mobilize');
    triggers.push({
      trigIdx: 98,
      triggerKey: `${activeName.toLowerCase()}::ATTACKS::mobilize`,
      event: 'ATTACKS',
      scope: 'self',
      optional: false,
      fullText: `Mobilize ${mobN} — Whenever ${activeName} attacks, create ${mobN} tapped and attacking 1/1 red Warrior creature token${mobN === 1 ? '' : 's'}. Sacrifice them at the beginning of the next end step.`,
      effectText: `create ${mobN} tapped and attacking 1/1 red Warrior creature token${mobN === 1 ? '' : 's'}. Sacrifice them at the beginning of the next end step.`,
      quickEffects: [],
      spellEffects: [
        {
          kind: 'CREATE_TOKEN',
          tokenName: 'Warrior',
          tokenTypeLine: 'Token Creature — Warrior',
          tokenPower: '1',
          tokenToughness: '1',
          count: mobN,
          tapped: true,
          attacking: true,
          sacrificeAtNextEndStep: true
        }
      ]
    });
  }

  const continuousEffects = parseStaticContinuousEffects(cleanText);
  const replacementEffects = parseReplacementEffects(cleanText);
  const activatedAbilities = parseActivatedAbilities(cleanText, activeType, activeName);
  const { spellEffects, modalOptions, targetRequirement } = parseSpellEffects(cleanText, activeType);

  // Compute transparent compileCoverage & unparsedClauses for UI inspection
  const unparsedClauses: string[] = [];
  for (const t of triggers) {
    if ((!t.spellEffects || t.spellEffects.length === 0) && (!t.quickEffects || t.quickEffects.length === 0)) {
      unparsedClauses.push(t.fullText);
    }
  }
  for (const a of activatedAbilities) {
    if (!a.isManaAbility && a.kind !== 'FETCH_LAND' && a.kind !== 'EQUIP' && (!a.spellEffects || a.spellEffects.length === 0)) {
      unparsedClauses.push(`${a.costText}: ${a.effectText}`);
    }
  }
  const nonKwMeaningfulLines = lines.filter(l => {
    if (l.startsWith('•') || /^choose one\b/i.test(l)) return false;
    return l.includes(':') || /\b(when|whenever|at the beginning|if |target |draw |create |destroy |exile |counter |search |sacrifice |discard |return |put |deals? |loses? |gains? |tap |untap |mill |scry |surveil )\b/i.test(l);
  });
  const totalParsedUnits =
    triggers.length +
    activatedAbilities.filter(a => a.actIdx < 100).length +
    continuousEffects.length +
    replacementEffects.length +
    (spellEffects?.length || 0) +
    (modalOptions?.length ? 1 : 0);

  let compileCoverage: CardDSL['compileCoverage'] = 'FULL';
  if (nonKwMeaningfulLines.length > 0) {
    if (totalParsedUnits === 0) {
      compileCoverage = 'UNPARSED';
      unparsedClauses.push(...nonKwMeaningfulLines);
    } else if (unparsedClauses.length > 0 || totalParsedUnits < nonKwMeaningfulLines.length) {
      compileCoverage = 'PARTIAL';
    }
  }

  const protections = parseProtectionQualities(cleanText);
  const wardCost = parseWardCost(cleanText);
  if (wardCost) kwSet.add('Ward');

  const dsl: CardDSL = {
    schemaVersion: 1,
    keywords: Array.from(kwSet),
    protections: protections.length ? protections : undefined,
    wardCost,
    toxicValue,
    cantBeBlocked,
    continuousEffects,
    replacementEffects,
    triggers,
    activatedAbilities,
    spellEffects,
    modalOptions,
    targetRequirement,
    ...(sagaFinalChapter > 0 ? { sagaFinalChapter } : {}),
    compileCoverage,
    unparsedClauses: unparsedClauses.length ? unparsedClauses.slice(0, 6) : undefined
  };
  dslCache.set(cacheKey, dsl);
  return dsl;
}
