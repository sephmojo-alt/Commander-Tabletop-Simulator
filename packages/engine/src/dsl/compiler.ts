// ============================================================================
// @mind-sculptor/engine — Declarative Card DSL Compiler (Scryfall Oracle -> CardDSL)
// ============================================================================

import { getRegisteredCardDSL } from './registry.js';
import type {
  ActivatedAbilitySpec,
  CardDSL,
  CardObject,
  ContinuousEffectSpec,
  ManaType,
  QuickEffectSpec,
  ReplacementEffectSpec,
  TriggeredAbilitySpec,
  TriggerEventType
} from '../types/index.js';

export const CANONICAL_KEYWORDS = [
  'Double strike', 'First strike', 'Deathtouch', 'Lifelink', 'Trample',
  'Flying', 'Reach', 'Vigilance', 'Haste', 'Menace', 'Defender',
  'Indestructible', 'Hexproof', 'Shroud', 'Ward', 'Infect', 'Wither',
  'Toxic', 'Shadow', 'Horsemanship', 'Fear', 'Intimidate', 'Flash',
  'Prowess', 'Exalted', 'Skulk', 'Battle cry'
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
  if (!cardName) return out;
  const escapedFull = cardName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  out = out.replace(new RegExp(escapedFull, 'gi'), '~');
  const commaIdx = cardName.indexOf(',');
  if (commaIdx > 2) {
    const shortName = cardName.slice(0, commaIdx).trim();
    const escapedShort = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\b${escapedShort}\\b`, 'gi'), '~');
  }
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

  const tokArtifactMatch = txt.match(/\bcreate\s+(a|an|one|two|three|four|five|\d+)\s+(?:tapped\s+)?(Treasure|Food|Clue|Blood|Map|Powerstone)\s+tokens?\b/i);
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
): { event: TriggerEventType; scope: string } | null {
  const c = String(condRaw || '').toLowerCase().trim();

  if (leadWord.toLowerCase().startsWith('at the beginning of')) {
    if (/your upkeep\b/.test(c)) return { event: 'PHASE_UPKEEP', scope: 'self_turn' };
    if (/each upkeep\b|each player's upkeep\b/.test(c)) return { event: 'PHASE_UPKEEP', scope: 'any_turn' };
    if (/each opponent's upkeep\b/.test(c)) return { event: 'PHASE_UPKEEP', scope: 'opponent_turn' };
    if (/your draw step\b/.test(c)) return { event: 'PHASE_DRAW', scope: 'self_turn' };
    if (/combat on your turn\b/.test(c)) return { event: 'PHASE_BEGIN_COMBAT', scope: 'self_turn' };
    if (/each combat\b/.test(c)) return { event: 'PHASE_BEGIN_COMBAT', scope: 'any_turn' };
    if (/your end step\b/.test(c)) return { event: 'PHASE_END_STEP', scope: 'self_turn' };
    if (/each end step\b/.test(c)) return { event: 'PHASE_END_STEP', scope: 'any_turn' };
    if (/each opponent's end step\b/.test(c)) return { event: 'PHASE_END_STEP', scope: 'opponent_turn' };
    return null;
  }

  if (/\ba land\b.*\benters\b.*\bunder your control\b|\ba land you control enters\b/.test(c)) {
    return { event: 'LANDFALL', scope: 'your_land' };
  }
  if (/\ba land enters\b/.test(c)) return { event: 'LANDFALL', scope: 'any_land' };
  if (/^(?:~|this\s+\w+)\s+enters\b/.test(c)) return { event: 'ENTERS_BATTLEFIELD', scope: 'self' };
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
  if (/\banother creature you control dies\b/.test(c)) return { event: 'DIES', scope: 'other_your_creature' };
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
  if (/\b(?:equipped|enchanted) creature deals combat damage to a player\b/.test(c)) return { event: 'COMBAT_DAMAGE_PLAYER', scope: 'attached_host' };
  if (/\bcreatures? you control deals? combat damage to a player\b/.test(c)) return { event: 'COMBAT_DAMAGE_PLAYER', scope: 'your_creature' };

  if (/^(?:~|this\s+\w+)\s+attacks\b/.test(c)) return { event: 'ATTACKS', scope: 'self' };
  if (/\b(?:equipped|enchanted) creature attacks\b/.test(c)) return { event: 'ATTACKS', scope: 'attached_host' };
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

function parseActivatedAbilities(cleanText: string, typeLine: string): ActivatedAbilitySpec[] {
  const abilities: ActivatedAbilitySpec[] = [];
  const lines = String(cleanText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  lines.forEach((line, idx) => {
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) return;
    const costText = line.slice(0, colonIdx).trim();
    const effectText = line.slice(colonIdx + 1).trim();
    if (/^(when|whenever|at the beginning)/i.test(costText)) return;

    const tapCost = /\{T\}/i.test(costText);
    const sacSelf = /sacrifice\s+(?:~|this\s+\w+)/i.test(costText);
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
    abilities.push({
      actIdx: idx,
      costText,
      tapCost,
      sacSelf,
      isManaAbility,
      producesMana: producesMana.length ? producesMana : undefined,
      effectText
    });
  });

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

export function compileCardDSL(card: Pick<CardObject, 'name' | 'typeLine' | 'oracleText' | 'keywords' | 'faces' | 'activeFaceIndex' | 'dsl'>): CardDSL {
  if (card.dsl && card.dsl.schemaVersion === 1) {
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
  lines.forEach((line, idx) => {
    const stripped = line.replace(/^[A-Za-z ]{3,22}\s*[—–-]\s*/, '');
    const m = stripped.match(/^(When|Whenever|At the beginning of)\s+([^,]+),\s*(.+)$/i);
    if (!m) return;
    const classified = classifyTriggerCondition(m[1], m[2]);
    if (!classified) return;
    const effectText = m[3].trim();
    triggers.push({
      trigIdx: idx,
      triggerKey: `${activeName.toLowerCase()}::${classified.event}::${idx}`,
      event: classified.event,
      scope: classified.scope,
      optional: /\byou may\b/i.test(effectText),
      fullText: stripped,
      effectText,
      quickEffects: extractQuickEffects(effectText)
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

  const dsl: CardDSL = {
    schemaVersion: 1,
    keywords: Array.from(kwSet),
    toxicValue,
    cantBeBlocked,
    continuousEffects: parseStaticContinuousEffects(cleanText),
    replacementEffects: parseReplacementEffects(cleanText),
    triggers,
    activatedAbilities: parseActivatedAbilities(cleanText, activeType)
  };
  dslCache.set(cacheKey, dsl);
  return dsl;
}
