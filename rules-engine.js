// ============================================================================
// Commander Tabletop Simulator — Hybrid MTG Rules Engine (v45)
// Pure ES Module (Zero DOM dependencies):
//   1. Scryfall Oracle Text Parser (Keywords, Triggers, Quick-Actions, Static Effects)
//   2. CR 613 Continuous Effects & Layering Evaluator (Layers 1 -> 7a/7b/7c/7d)
//   3. Combat Legality & Two-Step Combat Damage Calculator (First/Double Strike,
//      Trample, Deathtouch, Lifelink, Infect, Toxic, Vigilance, Indestructible, Cmd Dmg, SBAs)
//   4. Game Event Bus & APNAP Trigger Queue Detector
// ============================================================================

export const KEYWORD_ICONS = {
  'Flying': '\u2708\uFE0F',
  'Reach': '\uD83C\uDFF9',
  'First strike': '\u26A1',
  'Double strike': '\u26A1\u26A1',
  'Deathtouch': '\u2620\uFE0F',
  'Lifelink': '\u2764\uFE0F',
  'Trample': '\uD83E\uDDB6',
  'Vigilance': '\uD83D\uDEE1\uFE0F',
  'Haste': '\uD83D\uDCA8',
  'Menace': '\uD83D\uDC65',
  'Defender': '\uD83E\uDDF1',
  'Indestructible': '\u221E',
  'Hexproof': '\uD83D\uDD37',
  'Shroud': '\uD83D\uDD37',
  'Ward': '\uD83D\uDD12',
  'Infect': '\u2623\uFE0F',
  'Toxic': '\u2623\uFE0F',
  'Wither': '\uD83E\uDD40',
  'Shadow': '\uD83D\uDC7B',
  'Unblockable': '\uD83D\uDC7B',
  'Flash': '\u2728',
  'Prowess': '\uD83D\uDD25'
};

const CANONICAL_KEYWORDS = [
  'Double strike', 'First strike', 'Deathtouch', 'Lifelink', 'Trample',
  'Flying', 'Reach', 'Vigilance', 'Haste', 'Menace', 'Defender',
  'Indestructible', 'Hexproof', 'Shroud', 'Ward', 'Infect', 'Wither',
  'Toxic', 'Shadow', 'Horsemanship', 'Fear', 'Intimidate', 'Flash',
  'Prowess', 'Exalted', 'Skulk', 'Battle cry'
];

const CREATURE_SUBTYPES = [
  'elf', 'elves', 'goblin', 'goblins', 'zombie', 'zombies', 'soldier', 'soldiers',
  'merfolk', 'vampire', 'vampires', 'sliver', 'slivers', 'angel', 'angels',
  'dragon', 'dragons', 'wizard', 'wizards', 'knight', 'knights', 'human', 'humans',
  'spirit', 'spirits', 'vampire', 'beast', 'beasts', 'bird', 'birds', 'cat', 'cats',
  'dinosaur', 'dinosaurs', 'eldrazi', 'elemental', 'elementals', 'faerie', 'faeries',
  'fungus', 'saproling', 'saprolings', 'rat', 'rats', 'rogue', 'rogues', 'pirate', 'pirates',
  'squirrel', 'squirrels', 'treefolk', 'warrior', 'warriors', 'ally', 'allies',
  'artifact', 'enchantment', 'token', 'legendary', 'white', 'blue', 'black', 'red', 'green', 'colorless'
];

const SUBTYPE_SINGULAR = {
  elves: 'elf', goblins: 'goblin', zombies: 'zombie', soldiers: 'soldier',
  vampires: 'vampire', slivers: 'sliver', angels: 'angel', dragons: 'dragon',
  wizards: 'wizard', knights: 'knight', humans: 'human', spirits: 'spirit',
  beasts: 'beast', birds: 'bird', cats: 'cat', dinosaurs: 'dinosaur',
  elementals: 'elemental', faeries: 'faerie', saprolings: 'saproling',
  rats: 'rat', rogues: 'rogue', pirates: 'pirate', squirrels: 'squirrel',
  warriors: 'warrior', allies: 'ally'
};

const WORD_NUMBERS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10
};

const parsedOracleCache = new Map();

// ============================================================================
// 1. Utility & Oracle Text Helpers
// ============================================================================
export function stripReminderText(text) {
  return String(text || '')
    .replace(/\([^()]*\)/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function parseWordOrInt(raw, fallback = 1) {
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (WORD_NUMBERS[s] !== undefined) return WORD_NUMBERS[s];
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : fallback;
}

export function parseBasePTNumber(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const s = String(raw).trim();
  if (/^[+-]?\d+$/.test(s)) return parseInt(s, 10);
  if (s.includes('*')) return 0;
  return null;
}

export function parsePtModString(rawStr) {
  const s = String(rawStr || '').trim();
  if (!s) return { modP: 0, modT: 0, setP: null, setT: null, extraKeywords: [] };
  let modP = 0;
  let modT = 0;
  let setP = null;
  let setT = null;

  const modMatch = s.match(/([+-]\d+)\s*\/\s*([+-]\d+)/);
  if (modMatch) {
    modP = parseInt(modMatch[1], 10) || 0;
    modT = parseInt(modMatch[2], 10) || 0;
  } else {
    const setMatch = s.match(/\b(\d+)\s*\/\s*(\d+)\b/);
    if (setMatch) {
      setP = parseInt(setMatch[1], 10);
      setT = parseInt(setMatch[2], 10);
    }
  }

  const extraKeywords = extractKeywordsFromClause(s);
  return { modP, modT, setP, setT, extraKeywords };
}

export function extractKeywordsFromClause(clause) {
  const found = [];
  const lower = String(clause || '').toLowerCase();
  CANONICAL_KEYWORDS.forEach(kw => {
    const re = new RegExp(`\\b${kw.toLowerCase().replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (re.test(lower)) found.push(kw);
  });
  if (/can't be blocked\b|cannot be blocked\b/i.test(lower)) {
    found.push('Unblockable');
  }
  return found;
}

function normalizeCardSelfRef(text, cardName) {
  let out = String(text || '');
  const full = String(cardName || '').trim();
  if (full) {
    const escapedFull = full.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escapedFull, 'gi'), '~');
    const shortName = full.split(',')[0].trim();
    if (shortName && shortName.length >= 4 && shortName !== full) {
      const escapedShort = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`\\b${escapedShort}\\b`, 'gi'), '~');
    }
  }
  return out;
}

function singularizeSubtype(word) {
  const w = String(word || '').toLowerCase().trim();
  return SUBTYPE_SINGULAR[w] || w;
}

function cardMatchesSubtypeOrQuality(card, typeLine, colors, token) {
  const q = singularizeSubtype(token);
  if (!q) return true;
  const tl = String(typeLine || '').toLowerCase();
  if (q === 'token') return Boolean(card && (card.isToken || card.meta === 'Token' || tl.includes('token')));
  if (q === 'nontoken') return !Boolean(card && (card.isToken || card.meta === 'Token' || tl.includes('token')));
  const colorMap = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  if (colorMap[q]) return Array.isArray(colors) && colors.includes(colorMap[q]);
  if (q === 'colorless') return !Array.isArray(colors) || colors.length === 0;
  return new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(tl);
}

// ============================================================================
// 2. Oracle Text Parser (Triggers, Quick-Actions & CR 613 Static Effects)
// ============================================================================
function extractQuickEffects(effectClause) {
  const actions = [];
  const txt = String(effectClause || '');

  // Draw cards
  const drawMatch = txt.match(/\bdraw\s+(a|an|one|two|three|four|five|six|seven|\d+)\s+cards?\b/i);
  if (drawMatch) {
    actions.push({ type: 'draw', count: parseWordOrInt(drawMatch[1], 1), label: `Draw ${parseWordOrInt(drawMatch[1], 1)}` });
  }

  // Create tokens (Treasure, Food, Clue, Blood, or P/T creature token)
  const tokArtifactMatch = txt.match(/\bcreate\s+(a|an|one|two|three|four|five|\d+)\s+(?:tapped\s+)?(Treasure|Food|Clue|Blood|Map|Powerstone)\s+tokens?\b/i);
  if (tokArtifactMatch) {
    const count = parseWordOrInt(tokArtifactMatch[1], 1);
    const tName = tokArtifactMatch[2].charAt(0).toUpperCase() + tokArtifactMatch[2].slice(1).toLowerCase();
    actions.push({ type: 'token', count, tokenName: tName, label: `+${count} ${tName}` });
  } else {
    const tokCreatureMatch = txt.match(/\bcreate\s+(a|an|one|two|three|four|five|\d+)\s+(?:tapped\s+and\s+attacking\s+|tapped\s+)?(\d+\/\d+)\s+[^.,;]*?\b(Soldier|Goblin|Zombie|Spirit|Saproling|Elf|Angel|Dragon|Beast|Bird|Knight|Human|Wizard|Thopter|Servo|Construct|Vampire|Squirrel|Insect|Cat|Rat|Elemental|Merfolk|Warrior|Eldrazi Spawn|Eldrazi Scion)\b/i);
    if (tokCreatureMatch) {
      const count = parseWordOrInt(tokCreatureMatch[1], 1);
      const pt = tokCreatureMatch[2];
      const sub = tokCreatureMatch[3];
      const tName = `${sub} ${pt}`;
      actions.push({ type: 'token', count, tokenName: tName, label: `+${count} ${tName}` });
    }
  }

  // Investigate
  if (/\binvestigate\b/i.test(txt)) {
    actions.push({ type: 'token', count: 1, tokenName: 'Clue', label: '+1 Clue' });
  }

  // Gain life
  const gainMatch = txt.match(/\bgains?\s+(\d+)\s+life\b/i);
  if (gainMatch) {
    const amt = parseInt(gainMatch[1], 10) || 1;
    actions.push({ type: 'gainLife', amount: amt, label: `+${amt} Life` });
  }

  // Each opponent loses life / target opponent loses life / you lose life
  const oppLoseMatch = txt.match(/\beach\s+opponent\s+loses\s+(\d+)\s+life\b/i);
  if (oppLoseMatch) {
    const amt = parseInt(oppLoseMatch[1], 10) || 1;
    actions.push({ type: 'opponentsLoseLife', amount: amt, label: `Opponents -${amt} Life` });
  } else {
    const selfLoseMatch = txt.match(/\byou\s+lose\s+(\d+)\s+life\b/i);
    if (selfLoseMatch) {
      const amt = parseInt(selfLoseMatch[1], 10) || 1;
      actions.push({ type: 'selfLoseLife', amount: amt, label: `-${amt} Life` });
    }
  }

  // +1/+1 counters
  const plusCounterMatch = txt.match(/\bput\s+(a|an|one|two|three|four|five|\d+)\s+\+1\/\+1\s+counters?\s+on\s+(?:~|this\s+creature|it)\b/i);
  if (plusCounterMatch) {
    const count = parseWordOrInt(plusCounterMatch[1], 1);
    actions.push({ type: 'plusCounter', count, label: `+${count} (+1/+1)` });
  }

  // Scry / Surveil
  const scryMatch = txt.match(/\b(scry|surveil)\s+(\d+)\b/i);
  if (scryMatch) {
    const count = parseInt(scryMatch[2], 10) || 1;
    const verb = scryMatch[1].charAt(0).toUpperCase() + scryMatch[1].slice(1).toLowerCase();
    actions.push({ type: 'scrySurveil', count, label: `${verb} ${count}` });
  }

  // Mill
  const millMatch = txt.match(/\bmill\s+(a|an|one|two|three|four|five|\d+)\s+cards?\b/i);
  if (millMatch) {
    const count = parseWordOrInt(millMatch[1], 1);
    actions.push({ type: 'mill', count, label: `Mill ${count}` });
  }

  // Energy
  const energyMatch = txt.match(/\bget\s+((?:\{E\})+)\b/i);
  if (energyMatch) {
    const count = (energyMatch[1].match(/\{E\}/gi) || []).length;
    if (count > 0) actions.push({ type: 'energy', count, label: `+${count} Energy` });
  }

  // Temporary +X/+Y until end of turn on self
  const tempBuffMatch = txt.match(/(?:~|this\s+creature)\s+gets\s+([+-]\d+\/[+-]\d+)\s+until\s+end\s+of\s+turn/i);
  if (tempBuffMatch) {
    actions.push({ type: 'tempBuff', ptMod: tempBuffMatch[1], label: `${tempBuffMatch[1]} EOT` });
  }

  return actions;
}

function classifyTriggerCondition(leadWord, condRaw) {
  const c = String(condRaw || '').toLowerCase().trim();

  // Phase triggers ("At the beginning of ...")
  if (leadWord.toLowerCase().startsWith('at the beginning of')) {
    if (/your upkeep\b/.test(c)) return { event: 'PHASE_UPKEEP', scope: 'self_turn' };
    if (/each opponent's upkeep\b/.test(c)) return { event: 'PHASE_UPKEEP', scope: 'opponent_turn' };
    if (/each(?: player's)? upkeep\b|the upkeep\b/.test(c)) return { event: 'PHASE_UPKEEP', scope: 'any_turn' };
    if (/your draw step\b/.test(c)) return { event: 'PHASE_DRAW', scope: 'self_turn' };
    if (/combat on your turn\b/.test(c)) return { event: 'PHASE_BEGIN_COMBAT', scope: 'self_turn' };
    if (/each combat\b/.test(c)) return { event: 'PHASE_BEGIN_COMBAT', scope: 'any_turn' };
    if (/your end step\b/.test(c)) return { event: 'PHASE_END_STEP', scope: 'self_turn' };
    if (/each(?: player's)? end step\b|the(?: next)? end step\b/.test(c)) return { event: 'PHASE_END_STEP', scope: 'any_turn' };
    return null;
  }

  // Landfall / Land ETB
  if (/\ba land\b.*\benters\b.*\bunder your control\b|\ba land you control enters\b/.test(c)) {
    return { event: 'LANDFALL', scope: 'your_land' };
  }
  if (/\ba land enters\b/.test(c)) {
    return { event: 'LANDFALL', scope: 'any_land' };
  }

  // Self ETB
  if (/^(?:~|this\s+\w+)\s+enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'self' };
  }
  // Other / Any Creature / Artifact / Enchantment ETB
  if (/\banother creature\b.*\benters\b.*\bunder your control\b|\banother creature you control enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'other_your_creature' };
  }
  if (/\ba creature\b.*\benters\b.*\bunder your control\b|\ba creature you control enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'your_creature' };
  }
  if (/\banother creature enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'other_any_creature' };
  }
  if (/\ba creature enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'any_creature' };
  }
  if (/\ban artifact\b.*\benters\b.*\bunder your control\b|\ban artifact you control enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'your_artifact' };
  }
  if (/\ban enchantment\b.*\benters\b.*\bunder your control\b|\ban enchantment you control enters\b/.test(c)) {
    return { event: 'ENTERS_BATTLEFIELD', scope: 'your_enchantment' };
  }

  // Dies / Leaves battlefield
  if (/^(?:~|this\s+\w+)\s+dies\b/.test(c)) {
    return { event: 'DIES', scope: 'self' };
  }
  if (/^(?:~|this\s+\w+)\s+leaves the battlefield\b/.test(c)) {
    return { event: 'LEAVES_BATTLEFIELD', scope: 'self' };
  }
  if (/\b(?:equipped|enchanted) creature dies\b/.test(c)) {
    return { event: 'DIES', scope: 'attached_host' };
  }
  if (/\banother creature you control dies\b/.test(c)) {
    return { event: 'DIES', scope: 'other_your_creature' };
  }
  if (/\ba creature you control dies\b/.test(c)) {
    return { event: 'DIES', scope: 'your_creature' };
  }
  if (/\ba creature an opponent controls dies\b/.test(c)) {
    return { event: 'DIES', scope: 'opponent_creature' };
  }
  if (/\b(?:~ or another creature|another creature|a creature|a nontoken creature)\s+dies\b/.test(c)) {
    return { event: 'DIES', scope: /nontoken/.test(c) ? 'any_nontoken_creature' : 'any_creature' };
  }

  // Spell Cast triggers
  if (/\ban opponent casts\b/.test(c)) {
    if (/noncreature/.test(c)) return { event: 'SPELL_CAST', scope: 'opponent_noncreature' };
    return { event: 'SPELL_CAST', scope: 'opponent_any' };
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
    if (/noncreature/.test(c)) return { event: 'SPELL_CAST', scope: 'any_noncreature' };
    return { event: 'SPELL_CAST', scope: 'any_any' };
  }

  // Draw triggers
  if (/\ban opponent draws\b/.test(c)) return { event: 'CARD_DRAWN', scope: 'opponent' };
  if (/\byou draw\b/.test(c)) return { event: 'CARD_DRAWN', scope: 'you' };
  if (/\ba player draws\b/.test(c)) return { event: 'CARD_DRAWN', scope: 'any' };

  // Combat Damage to a player
  if (/^(?:~|this\s+\w+)\s+deals combat damage to a player\b/.test(c)) {
    return { event: 'COMBAT_DAMAGE_PLAYER', scope: 'self' };
  }
  if (/\b(?:equipped|enchanted) creature deals combat damage to a player\b/.test(c)) {
    return { event: 'COMBAT_DAMAGE_PLAYER', scope: 'attached_host' };
  }
  if (/\bcreatures? you control deals? combat damage to a player\b/.test(c)) {
    return { event: 'COMBAT_DAMAGE_PLAYER', scope: 'your_creature' };
  }

  // Attack / Block triggers
  if (/^(?:~|this\s+\w+)\s+attacks\b/.test(c)) return { event: 'ATTACKS', scope: 'self' };
  if (/\b(?:equipped|enchanted) creature attacks\b/.test(c)) return { event: 'ATTACKS', scope: 'attached_host' };
  if (/\b(?:a creature you control|one or more creatures you control|you)\s+attacks?\b/.test(c)) {
    return { event: 'ATTACKS', scope: 'your_creature' };
  }
  if (/^(?:~|this\s+\w+)\s+blocks\b/.test(c)) return { event: 'BLOCKS', scope: 'self' };

  // Life gain / loss triggers
  if (/\byou gain life\b/.test(c)) return { event: 'LIFE_GAINED', scope: 'you' };
  if (/\ban opponent loses life\b/.test(c)) return { event: 'LIFE_LOST', scope: 'opponent' };

  // Token creation
  if (/\byou create (?:one or more|a|an)\b.*\btoken\b/.test(c)) return { event: 'TOKEN_CREATED', scope: 'you' };

  return null;
}

function parseStaticContinuousEffects(cleanText, cardName) {
  const effects = [];
  const lines = cleanText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  lines.forEach((line, lineIdx) => {
    // Skip triggered & activated abilities
    if (/^(when|whenever|at the beginning of)\b/i.test(line)) return;
    if (/^[^.]+:\s/.test(line) && !/^(landfall|constellation|metalcraft|threshold|morbid|delirium|magecraft)\s*[—-]/i.test(line)) return;

    const sentences = line.split(/(?<=[.!])\s+/).map(s => s.trim()).filter(Boolean);
    sentences.forEach((sent, sIdx) => {
      const idSuffix = `${lineIdx}_${sIdx}`;

      // Layer 4: Blood Moon ("Nonbasic lands are Mountains.")
      if (/^nonbasic lands are mountains\.?$/i.test(sent)) {
        effects.push({
          subId: `l4_bloodmoon_${idSuffix}`,
          layer: 4,
          scope: 'nonbasic_lands',
          setSubtype: 'Mountain',
          removeLandAbilities: true,
          summary: 'Nonbasic lands are Mountains'
        });
        return;
      }

      // Layer 4: Urborg ("Each land is a Swamp in addition to its other land types.")
      const urborgMatch = sent.match(/^each land is an? (Plains|Island|Swamp|Mountain|Forest) in addition/i);
      if (urborgMatch) {
        effects.push({
          subId: `l4_landtype_${idSuffix}`,
          layer: 4,
          scope: 'all_lands',
          addSubtype: urborgMatch[1],
          summary: `All lands are also ${urborgMatch[1]}s`
        });
        return;
      }

      // Layer 4: Mycosynth Lattice / Enchanted Evening ("All permanents are artifacts/enchantments in addition...")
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

      // Layer 6 + 7b combined (Humility / Dress Down / Darksteel Mutation / Kenrith's Transformation)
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

      // Layer 7c + Layer 6: Attached Equipment/Aura ("Equipped/Enchanted creature gets +X/+Y and has flying...")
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

      // Layer 7c: Anthems & Lords ("(Other )?([Subtype] )?creatures you control get +X/+Y")
      const anthemYourMatch = sent.match(/^(other\s+)?(?:(\w+)\s+)?creatures you control get ([+-]\d+)\/([+-]\d+)/i);
      if (anthemYourMatch) {
        const isOther = Boolean(anthemYourMatch[1]);
        const maybeSub = anthemYourMatch[2] ? anthemYourMatch[2].toLowerCase() : null;
        const subtype = (maybeSub && CREATURE_SUBTYPES.includes(maybeSub)) ? singularizeSubtype(maybeSub) : null;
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

      // Layer 7c: Opponent debuff ("Creatures your opponents control get -2/-2" — Elesh Norn!)
      const anthemOppMatch = sent.match(/^(?:(\w+)\s+)?creatures your opponents control get ([+-]\d+)\/([+-]\d+)/i);
      if (anthemOppMatch) {
        const maybeSub = anthemOppMatch[1] ? anthemOppMatch[1].toLowerCase() : null;
        const subtype = (maybeSub && CREATURE_SUBTYPES.includes(maybeSub)) ? singularizeSubtype(maybeSub) : null;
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

      // Layer 7c: Global anthem ("All creatures get +1/+1" / "All Elves get +1/+1")
      const anthemAllMatch = sent.match(/^all\s+(?:(\w+)\s+)?creatures get ([+-]\d+)\/([+-]\d+)/i);
      if (anthemAllMatch) {
        const maybeSub = anthemAllMatch[1] ? anthemAllMatch[1].toLowerCase() : null;
        const subtype = (maybeSub && CREATURE_SUBTYPES.includes(maybeSub)) ? singularizeSubtype(maybeSub) : null;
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

      // Layer 6: Global / Lord keyword grants ("(Other )?([Subtype] )?creatures you control have flying, haste...")
      const kwYourMatch = sent.match(/^(other\s+)?(?:(\w+)\s+)?creatures you control\b[^.]*?\bhave\s+([^.]+)/i);
      if (kwYourMatch) {
        const isOther = Boolean(kwYourMatch[1]);
        const maybeSub = kwYourMatch[2] ? kwYourMatch[2].toLowerCase() : null;
        const subtype = (maybeSub && CREATURE_SUBTYPES.includes(maybeSub)) ? singularizeSubtype(maybeSub) : null;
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

export function parseCardOracleRules(card) {
  if (!card || typeof card !== 'object') {
    return { keywords: [], toxicValue: 0, triggers: [], continuousEffects: [], cantBeBlocked: false };
  }
  const activeName = (card.transformed && card.backName) ? card.backName : (card.name || '');
  const activeOracle = (card.transformed && card.backOracleText) ? card.backOracleText : (card.oracleText || '');
  const activeType = (card.transformed && card.backTypeLine) ? card.backTypeLine : (card.typeLine || '');
  const rawKws = Array.isArray(card.keywords) ? card.keywords : [];

  const cacheKey = `${activeName}|${activeType}|${activeOracle}|${rawKws.join(',')}`;
  if (parsedOracleCache.has(cacheKey)) {
    return parsedOracleCache.get(cacheKey);
  }

  const cleanText = normalizeCardSelfRef(stripReminderText(activeOracle), activeName);
  const kwSet = new Set();
  rawKws.forEach(k => {
    const canon = CANONICAL_KEYWORDS.find(ck => ck.toLowerCase() === String(k || '').toLowerCase());
    if (canon) kwSet.add(canon);
  });

  // Also detect standalone keyword lines in clean Oracle text (for tokens & cards missing Scryfall keyword array)
  const lines = cleanText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let cantBeBlocked = false;
  let toxicValue = 0;

  lines.forEach(line => {
    const toxicMatch = line.match(/\btoxic\s+(\d+)\b/i);
    if (toxicMatch) {
      toxicValue = Math.max(toxicValue, parseInt(toxicMatch[1], 10) || 1);
      kwSet.add('Toxic');
    }
    if (/^(?:~|this\s+\w+)\s+can't be blocked\.?$/i.test(line)) {
      cantBeBlocked = true;
      kwSet.add('Unblockable');
    }
    // Pure keyword lines (e.g. "Flying, vigilance, lifelink")
    if (!/^(when|whenever|at the beginning of|all |other |creatures |equipped |enchanted )/i.test(line) && !line.includes(':')) {
      const tokens = line.split(/,\s*/);
      const allAreKeywords = tokens.length > 0 && tokens.every(tok =>
        CANONICAL_KEYWORDS.some(ck => new RegExp(`^${ck.replace(/\s+/g, '\\s+')}(?:\\s+\\S+)?$`, 'i').test(tok.trim()))
      );
      if (allAreKeywords) {
        extractKeywordsFromClause(line).forEach(k => kwSet.add(k));
      }
    }
  });

  // Parse triggered abilities
  const triggers = [];
  lines.forEach((line, idx) => {
    // Strip ability-word prefix like "Landfall — " or "Magecraft — "
    const strippedLine = line.replace(/^[A-Za-z ]{3,22}\s*[—–-]\s*/, '');
    const m = strippedLine.match(/^(When|Whenever|At the beginning of)\s+([^,]+),\s*(.+)$/i);
    if (!m) return;
    const classified = classifyTriggerCondition(m[1], m[2]);
    if (!classified) return;
    const effectText = m[3].trim();
    triggers.push({
      trigIdx: idx,
      event: classified.event,
      scope: classified.scope,
      optional: /\byou may\b/i.test(effectText),
      fullText: strippedLine,
      effectText,
      quickEffects: extractQuickEffects(effectText)
    });
  });

  // Auto-add Prowess trigger if keyword present and not already parsed
  if (kwSet.has('Prowess') && !triggers.some(t => t.event === 'SPELL_CAST' && t.scope === 'you_noncreature')) {
    triggers.push({
      trigIdx: 99,
      event: 'SPELL_CAST',
      scope: 'you_noncreature',
      optional: false,
      fullText: 'Prowess — Whenever you cast a noncreature spell, ~ gets +1/+1 until end of turn.',
      effectText: '~ gets +1/+1 until end of turn.',
      quickEffects: [{ type: 'tempBuff', ptMod: '+1/+1', label: '+1/+1 EOT' }]
    });
  }

  const continuousEffects = parseStaticContinuousEffects(cleanText, activeName);
  const result = {
    keywords: Array.from(kwSet),
    toxicValue,
    triggers,
    continuousEffects,
    cantBeBlocked
  };
  parsedOracleCache.set(cacheKey, result);
  return result;
}

// ============================================================================
// 3. CR 613 Continuous Effects & Layering Evaluator (Layers 1 -> 7)
// ============================================================================
function effectAppliesToCard(eff, targetCard, targetSeatIdx, targetTypeLine, targetColors) {
  const isCreature = /\bcreature\b/i.test(targetTypeLine || '') || targetCard.row === 'creatures';
  const isLand = /\bland\b/i.test(targetTypeLine || '') || targetCard.row === 'lands';
  const isBasic = /\bbasic\b/i.test(targetTypeLine || '');
  const srcSeat = eff.sourceSeat;

  if (eff.scope === 'specific_card') return targetCard.id === eff.targetCardId;
  if (eff.scope === 'attached_host') return Boolean(eff.attachedHostId && targetCard.id === eff.attachedHostId);
  if (eff.scope === 'nonbasic_lands') return isLand && !isBasic;
  if (eff.scope === 'all_lands') return isLand;
  if (eff.scope === 'all_permanents') return true;
  if (eff.scope === 'all_creatures') {
    return isCreature && (!eff.subtype || cardMatchesSubtypeOrQuality(targetCard, targetTypeLine, targetColors, eff.subtype));
  }
  if (eff.scope === 'your_creatures') {
    return isCreature && targetSeatIdx === srcSeat && (!eff.subtype || cardMatchesSubtypeOrQuality(targetCard, targetTypeLine, targetColors, eff.subtype));
  }
  if (eff.scope === 'other_your_creatures') {
    return isCreature && targetSeatIdx === srcSeat && targetCard.id !== eff.sourceCardId && (!eff.subtype || cardMatchesSubtypeOrQuality(targetCard, targetTypeLine, targetColors, eff.subtype));
  }
  if (eff.scope === 'opponent_creatures') {
    return isCreature && targetSeatIdx !== srcSeat && (!eff.subtype || cardMatchesSubtypeOrQuality(targetCard, targetTypeLine, targetColors, eff.subtype));
  }
  return false;
}

export function evaluateDerivedBoard(gameState) {
  const byCardId = new Map();
  const activeEffects = [];
  if (!gameState || !Array.isArray(gameState.seats)) return { byCardId, activeEffects };

  const disabledIds = new Set(Array.isArray(gameState.disabledEffectIds) ? gameState.disabledEffectIds : []);
  const bfEntries = [];

  // Pass 0: Collect all battlefield permanents with Layer 1 base characteristics
  let tsCounter = 1;
  gameState.seats.forEach((seat, seatIdx) => {
    if (!seat || !Array.isArray(seat.battlefield)) return;
    seat.battlefield.forEach(card => {
      if (!card || !card.id) return;
      const parsed = card.faceDown
        ? { keywords: [], toxicValue: 0, triggers: [], continuousEffects: [], cantBeBlocked: false }
        : parseCardOracleRules(card);

      // Base characteristics (Layer 1)
      let baseP = null;
      let baseT = null;
      let baseTypeLine = card.faceDown
        ? 'Creature'
        : ((card.transformed && card.backTypeLine) ? card.backTypeLine : (card.typeLine || ''));

      if (card.faceDown) {
        baseP = 2;
        baseT = 2;
      } else {
        const rawP = (card.transformed && card.backPower !== undefined && card.backPower !== '') ? card.backPower : card.basePower;
        const rawT = (card.transformed && card.backToughness !== undefined && card.backToughness !== '') ? card.backToughness : card.baseToughness;
        baseP = parseBasePTNumber(rawP);
        baseT = parseBasePTNumber(rawT);
        // Fallback: extract P/T from token name like "Soldier 1/1" or "Angel 4/4"
        if (baseP === null || baseT === null) {
          const namePt = String(card.name || '').match(/\b(\d+)\s*\/\s*(\d+)\b/);
          if (namePt) {
            baseP = parseInt(namePt[1], 10);
            baseT = parseInt(namePt[2], 10);
          }
        }
      }

      const derived = {
        cardId: card.id,
        seatIdx,
        name: card.faceDown ? 'Face-Down 2/2' : ((card.transformed && card.backName) ? card.backName : card.name),
        typeLine: baseTypeLine,
        colors: card.faceDown ? [] : (Array.isArray(card.colors) ? [...card.colors] : []),
        basePower: baseP,
        baseToughness: baseT,
        power: baseP,
        toughness: baseT,
        hasPT: baseP !== null && baseT !== null,
        keywords: new Set(parsed.keywords),
        toxicValue: parsed.toxicValue || 0,
        cantBeBlocked: Boolean(parsed.cantBeBlocked),
        abilitiesRemoved: false,
        appliedEffects: [],
        damage: Number(card.damage) || 0,
        loyalty: (card.counterMap && Number(card.counterMap.Loyalty)) || parseBasePTNumber(card.baseLoyalty) || 0
      };

      byCardId.set(card.id, derived);
      bfEntries.push({ card, seatIdx, derived, parsed, timestamp: tsCounter++ });

      // Collect auto-parsed continuous effects from this permanent
      if (!card.faceDown && Array.isArray(parsed.continuousEffects)) {
        parsed.continuousEffects.forEach(ce => {
          const effId = `auto_${card.id}_${ce.subId}`;
          const effObj = {
            ...ce,
            id: effId,
            auto: true,
            enabled: !disabledIds.has(effId),
            sourceCardId: card.id,
            sourceName: derived.name,
            sourceSeat: seatIdx,
            attachedHostId: card.attachedTo || null,
            timestamp: tsCounter++
          };
          activeEffects.push(effObj);
        });
      }
    });
  });

  // Collect manual continuous effects from gameState.continuousEffects
  (Array.isArray(gameState.continuousEffects) ? gameState.continuousEffects : []).forEach((me, idx) => {
    if (!me || !me.id) return;
    activeEffects.push({
      ...me,
      auto: false,
      enabled: me.enabled !== false && !disabledIds.has(me.id),
      timestamp: Number(me.timestamp) || (10000 + idx)
    });
  });

  const enabledEffects = activeEffects
    .filter(e => e.enabled)
    .sort((a, b) => (a.layer - b.layer) || (a.timestamp - b.timestamp));

  // Layer 4: Type-changing effects
  enabledEffects.filter(e => e.layer === 4).forEach(eff => {
    bfEntries.forEach(({ card, seatIdx, derived }) => {
      if (!effectAppliesToCard(eff, card, seatIdx, derived.typeLine, derived.colors)) return;
      if (eff.setSubtype) {
        derived.typeLine = `Land — ${eff.setSubtype}`;
        if (eff.removeLandAbilities) derived.abilitiesRemoved = true;
        derived.appliedEffects.push(`L4: ${eff.sourceName || eff.summary} (${eff.setSubtype})`);
      } else if (eff.addSubtype && !new RegExp(`\\b${eff.addSubtype}\\b`, 'i').test(derived.typeLine)) {
        derived.typeLine = derived.typeLine ? `${derived.typeLine} ${eff.addSubtype}` : eff.addSubtype;
        derived.appliedEffects.push(`L4: ${eff.sourceName || eff.summary}`);
      } else if (eff.addType && !new RegExp(`\\b${eff.addType}\\b`, 'i').test(derived.typeLine)) {
        derived.typeLine = `${eff.addType} ${derived.typeLine}`.trim();
        derived.appliedEffects.push(`L4: ${eff.sourceName || eff.summary}`);
      }
    });
  });

  // Layer 5: Color-changing effects
  enabledEffects.filter(e => e.layer === 5).forEach(eff => {
    bfEntries.forEach(({ card, seatIdx, derived }) => {
      if (!effectAppliesToCard(eff, card, seatIdx, derived.typeLine, derived.colors)) return;
      if (Array.isArray(eff.setColors)) {
        derived.colors = [...eff.setColors];
        derived.appliedEffects.push(`L5: ${eff.sourceName || eff.summary}`);
      }
    });
  });

  // Layer 6: Ability-adding and ability-removing effects (timestamp order!)
  enabledEffects.filter(e => e.layer === 6).forEach(eff => {
    bfEntries.forEach(({ card, seatIdx, derived }) => {
      if (!effectAppliesToCard(eff, card, seatIdx, derived.typeLine, derived.colors)) return;
      if (eff.removeAllAbilities) {
        derived.keywords.clear();
        derived.cantBeBlocked = false;
        derived.toxicValue = 0;
        derived.abilitiesRemoved = true;
        derived.appliedEffects.push(`L6: ${eff.sourceName || eff.summary} (loses abilities)`);
      }
      if (Array.isArray(eff.addKeywords) && eff.addKeywords.length) {
        eff.addKeywords.forEach(kw => {
          derived.keywords.add(kw);
          if (kw === 'Unblockable') derived.cantBeBlocked = true;
        });
        derived.appliedEffects.push(`L6: ${eff.sourceName || eff.summary} (+${eff.addKeywords.join(', ')})`);
      }
    });
  });

  // Helper: CR 613.6 — if a permanent lost all abilities in Layer 6, its own Layer 7 static abilities don't apply
  const isSourceActiveInLayer7 = (eff) => {
    if (!eff.auto || !eff.sourceCardId) return true;
    const srcD = byCardId.get(eff.sourceCardId);
    return !(srcD && srcD.abilitiesRemoved);
  };

  // Layer 7b: Base P/T setting effects (timestamp order!)
  enabledEffects.filter(e => e.layer === 7 && e.sublayer === '7b' && isSourceActiveInLayer7(e)).forEach(eff => {
    bfEntries.forEach(({ card, seatIdx, derived }) => {
      if (!effectAppliesToCard(eff, card, seatIdx, derived.typeLine, derived.colors)) return;
      if (Number.isFinite(eff.setPower) && Number.isFinite(eff.setToughness)) {
        derived.power = eff.setPower;
        derived.toughness = eff.setToughness;
        derived.hasPT = true;
        derived.appliedEffects.push(`L7b: ${eff.sourceName || eff.summary} (base ${eff.setPower}/${eff.setToughness})`);
      }
    });
  });

  // Apply card's manual ptMod base override if set (e.g. "4/4") in Layer 7b
  bfEntries.forEach(({ card, derived }) => {
    if (!card.ptMod) return;
    const parsedMod = parsePtModString(card.ptMod);
    if (parsedMod.setP !== null && parsedMod.setT !== null) {
      derived.power = parsedMod.setP;
      derived.toughness = parsedMod.setT;
      derived.hasPT = true;
      derived.appliedEffects.push(`L7b: Buff (${parsedMod.setP}/${parsedMod.setT})`);
    }
    parsedMod.extraKeywords.forEach(kw => derived.keywords.add(kw));
  });

  // Layer 7c: P/T modifications (Anthems, Equipment/Auras, Temp Buffs, +1/+1 & -1/-1 Counters)
  enabledEffects.filter(e => e.layer === 7 && (!e.sublayer || e.sublayer === '7c') && isSourceActiveInLayer7(e)).forEach(eff => {
    bfEntries.forEach(({ card, seatIdx, derived }) => {
      if (!derived.hasPT) return;
      if (!effectAppliesToCard(eff, card, seatIdx, derived.typeLine, derived.colors)) return;
      const mp = Number(eff.modPower) || 0;
      const mt = Number(eff.modToughness) || 0;
      if (mp !== 0 || mt !== 0) {
        derived.power += mp;
        derived.toughness += mt;
        const signP = mp >= 0 ? `+${mp}` : `${mp}`;
        const signT = mt >= 0 ? `+${mt}` : `${mt}`;
        derived.appliedEffects.push(`L7c: ${eff.sourceName || eff.summary} (${signP}/${signT})`);
      }
    });
  });

  bfEntries.forEach(({ card, derived }) => {
    if (!derived.hasPT) return;
    const plusCounters = Math.max(0, Number(card.counters) || 0);
    const minusCounters = Math.max(0, Number(card.counterMap && (card.counterMap.minus1 || card.counterMap['-1-1'])) || 0);
    if (plusCounters > 0) {
      derived.power += plusCounters;
      derived.toughness += plusCounters;
      derived.appliedEffects.push(`L7c: ${plusCounters}\u00D7 +1/+1 counter`);
    }
    if (minusCounters > 0) {
      derived.power -= minusCounters;
      derived.toughness -= minusCounters;
      derived.appliedEffects.push(`L7c: ${minusCounters}\u00D7 -1/-1 counter`);
    }
    if (card.ptMod) {
      const parsedMod = parsePtModString(card.ptMod);
      if (parsedMod.modP !== 0 || parsedMod.modT !== 0) {
        derived.power += parsedMod.modP;
        derived.toughness += parsedMod.modT;
        derived.appliedEffects.push(`L7c: Temp buff (${card.ptMod})`);
      }
    }
  });

  // Layer 7d: P/T Switching effects
  enabledEffects.filter(e => e.layer === 7 && e.sublayer === '7d').forEach(eff => {
    bfEntries.forEach(({ card, seatIdx, derived }) => {
      if (!derived.hasPT) return;
      if (!effectAppliesToCard(eff, card, seatIdx, derived.typeLine, derived.colors)) return;
      const tmp = derived.power;
      derived.power = derived.toughness;
      derived.toughness = tmp;
      derived.appliedEffects.push(`L7d: ${eff.sourceName || eff.summary} (P/T switched)`);
    });
  });

  // Finalize keywords array for easy rendering
  byCardId.forEach(d => {
    d.keywords = Array.from(d.keywords);
  });

  return { byCardId, activeEffects };
}

// ============================================================================
// 4. Combat Legality & Full Two-Step Combat Damage Calculator
// ============================================================================
export function checkAttackLegality(attackerDerived) {
  const warnings = [];
  if (!attackerDerived) return { legal: true, warnings };
  if (attackerDerived.keywords.includes('Defender')) {
    warnings.push(`${attackerDerived.name} has Defender (normally can't attack).`);
  }
  return { legal: warnings.length === 0, warnings };
}

export function checkBlockLegality(attackerDerived, blockerDerived, blockerCard) {
  const warnings = [];
  if (!attackerDerived || !blockerDerived) return { legal: true, warnings };
  const atkKws = attackerDerived.keywords || [];
  const blkKws = blockerDerived.keywords || [];

  if (blockerCard && blockerCard.tapped) {
    warnings.push(`${blockerDerived.name} is tapped (normally can't block).`);
  }
  if (attackerDerived.cantBeBlocked || atkKws.includes('Unblockable')) {
    warnings.push(`${attackerDerived.name} can't be blocked.`);
  }
  if (atkKws.includes('Flying') && !blkKws.includes('Flying') && !blkKws.includes('Reach')) {
    warnings.push(`${attackerDerived.name} has Flying — ${blockerDerived.name} lacks Flying/Reach.`);
  }
  if (atkKws.includes('Shadow') && !blkKws.includes('Shadow')) {
    warnings.push(`${attackerDerived.name} has Shadow — ${blockerDerived.name} lacks Shadow.`);
  }
  if (atkKws.includes('Horsemanship') && !blkKws.includes('Horsemanship')) {
    warnings.push(`${attackerDerived.name} has Horsemanship.`);
  }
  return { legal: warnings.length === 0, warnings };
}

export function computeCombatDamagePlan(gameState, derivedBoard) {
  const plan = {
    entries: [],            // human-readable step summaries
    lifeChanges: {},        // seatIdx -> net life delta
    poisonChanges: {},      // seatIdx -> poison delta
    cmdDamageChanges: [],   // [{ targetSeat, sourceSeat, amount }]
    pwLoyaltyChanges: [],   // [{ seatIdx, cardId, name, delta }]
    creatureDamageAdds: {}, // cardId -> damage added
    creatureMinusAdds: {},  // cardId -> -1/-1 counters added (Infect/Wither)
    dyingCards: [],         // [{ seatIdx, cardId, name, reason }]
    combatDamageEvents: [], // [{ sourceCard, sourceSeat, targetSeat, amount, isPlayer }]
    warnings: []
  };

  if (!gameState || !gameState.combat || !derivedBoard) return plan;
  const attackers = gameState.combat.attackers || {};
  const blockers = gameState.combat.blockers || {};
  const atkEntries = Object.entries(attackers);
  if (!atkEntries.length) return plan;

  const findCard = (seatIdx, cardId) => {
    const s = gameState.seats[seatIdx];
    return s && Array.isArray(s.battlefield) ? s.battlefield.find(c => c.id === cardId) : null;
  };

  // Track simulated damage/counters across First Strike -> Regular Damage steps
  const simDamage = new Map();
  const simMinus = new Map();
  const simDeathtouchHit = new Set();
  const deadAfterFirstStrike = new Set();

  const getSimToughness = (cardId) => {
    const d = derivedBoard.byCardId.get(cardId);
    if (!d || !d.hasPT) return 0;
    return d.toughness - (simMinus.get(cardId) || 0);
  };
  const getSimPower = (cardId) => {
    const d = derivedBoard.byCardId.get(cardId);
    if (!d || !d.hasPT) return 0;
    return Math.max(0, d.power - (simMinus.get(cardId) || 0));
  };
  const getSimDmg = (cardId) => {
    const d = derivedBoard.byCardId.get(cardId);
    return (d ? d.damage : 0) + (simDamage.get(cardId) || 0);
  };

  const addLife = (seatIdx, delta) => {
    if (!Number.isInteger(seatIdx) || delta === 0) return;
    plan.lifeChanges[seatIdx] = (plan.lifeChanges[seatIdx] || 0) + delta;
  };
  const addPoison = (seatIdx, delta) => {
    if (!Number.isInteger(seatIdx) || delta <= 0) return;
    plan.poisonChanges[seatIdx] = (plan.poisonChanges[seatIdx] || 0) + delta;
  };

  const dealDamageToCreature = (srcDerived, tgtCardId, amount) => {
    if (amount <= 0) return;
    const kws = srcDerived.keywords || [];
    if (kws.includes('Infect') || kws.includes('Wither')) {
      simMinus.set(tgtCardId, (simMinus.get(tgtCardId) || 0) + amount);
      plan.creatureMinusAdds[tgtCardId] = (plan.creatureMinusAdds[tgtCardId] || 0) + amount;
    } else {
      simDamage.set(tgtCardId, (simDamage.get(tgtCardId) || 0) + amount);
      plan.creatureDamageAdds[tgtCardId] = (plan.creatureDamageAdds[tgtCardId] || 0) + amount;
    }
    if (kws.includes('Deathtouch')) simDeathtouchHit.add(tgtCardId);
    if (kws.includes('Lifelink')) addLife(srcDerived.seatIdx, amount);
  };

  const dealDamageToPlayerOrPW = (atkCard, atkDerived, atkInfo, amount) => {
    if (amount <= 0) return;
    const kws = atkDerived.keywords || [];
    if (kws.includes('Lifelink')) addLife(atkDerived.seatIdx, amount);

    if (atkInfo.targetType === 'planeswalker' && atkInfo.targetCardId) {
      plan.pwLoyaltyChanges.push({
        seatIdx: atkInfo.targetSeat,
        cardId: atkInfo.targetCardId,
        name: atkInfo.targetName,
        delta: -amount
      });
      plan.entries.push(`\u2694\uFE0F ${atkDerived.name} deals ${amount} combat damage to ${atkInfo.targetName}`);
      return;
    }

    // Damage to player
    if (kws.includes('Infect')) {
      addPoison(atkInfo.targetSeat, amount);
      plan.entries.push(`\u2623\uFE0F ${atkDerived.name} (Infect) deals ${amount} poison to ${atkInfo.targetName}`);
    } else {
      addLife(atkInfo.targetSeat, -amount);
      if (atkDerived.toxicValue > 0) {
        addPoison(atkInfo.targetSeat, atkDerived.toxicValue);
      }
      if (atkCard && atkCard.isCommander && Number.isInteger(atkInfo.targetSeat)) {
        plan.cmdDamageChanges.push({ targetSeat: atkInfo.targetSeat, sourceSeat: atkInfo.attackerSeat, amount });
      }
      plan.entries.push(`\u2694\uFE0F ${atkDerived.name} deals ${amount} combat damage to ${atkInfo.targetName}${atkCard && atkCard.isCommander ? ' (Commander Dmg)' : ''}`);
    }
    plan.combatDamageEvents.push({
      sourceCard: atkCard,
      sourceSeat: atkInfo.attackerSeat,
      targetSeat: atkInfo.targetSeat,
      amount,
      isPlayer: true
    });
  };

  // Pre-check Menace warnings
  atkEntries.forEach(([atkId, atkInfo]) => {
    const atkD = derivedBoard.byCardId.get(atkId);
    const blkIds = Object.entries(blockers).filter(([, b]) => b.attackerCardId === atkId).map(([id]) => id);
    if (atkD && atkD.keywords.includes('Menace') && blkIds.length === 1) {
      plan.warnings.push(`${atkD.name} has Menace (must be blocked by 2 or more creatures).`);
    }
  });

  // Determine whether a First Strike step is needed
  const hasAnyFirstStrike = [...atkEntries.map(([id]) => id), ...Object.keys(blockers)].some(cid => {
    const d = derivedBoard.byCardId.get(cid);
    return d && (d.keywords.includes('First strike') || d.keywords.includes('Double strike'));
  });

  const runCombatStep = (isFirstStrikeStep) => {
    const canDealInStep = (d) => {
      if (!d || !d.hasPT) return false;
      const fs = d.keywords.includes('First strike');
      const ds = d.keywords.includes('Double strike');
      return isFirstStrikeStep ? (fs || ds) : (!fs || ds);
    };

    atkEntries.forEach(([atkId, atkInfo]) => {
      if (deadAfterFirstStrike.has(atkId)) return;
      const atkCard = findCard(atkInfo.attackerSeat, atkId);
      const atkD = derivedBoard.byCardId.get(atkId);
      if (!atkCard || !atkD) return;

      const blkIds = Object.entries(blockers)
        .filter(([, b]) => b.attackerCardId === atkId)
        .map(([id]) => id)
        .filter(id => !deadAfterFirstStrike.has(id));

      const wasBlocked = Object.values(blockers).some(b => b.attackerCardId === atkId);

      // Attacker deals damage
      if (canDealInStep(atkD)) {
        const atkPow = getSimPower(atkId);
        if (atkPow > 0) {
          if (!wasBlocked) {
            dealDamageToPlayerOrPW(atkCard, atkD, atkInfo, atkPow);
          } else {
            let remaining = atkPow;
            const hasDT = atkD.keywords.includes('Deathtouch');
            const hasTrample = atkD.keywords.includes('Trample');

            blkIds.forEach((bId, bIdx) => {
              if (remaining <= 0) return;
              const bD = derivedBoard.byCardId.get(bId);
              if (!bD) return;
              const lethalNeeded = hasDT ? 1 : Math.max(0, getSimToughness(bId) - getSimDmg(bId));
              const isLastBlocker = bIdx === blkIds.length - 1;
              const assignAmt = (isLastBlocker && !hasTrample)
                ? remaining
                : Math.min(remaining, Math.max(0, lethalNeeded));
              if (assignAmt > 0) {
                dealDamageToCreature(atkD, bId, assignAmt);
                remaining -= assignAmt;
                plan.entries.push(`\u2694\uFE0F ${atkD.name} deals ${assignAmt} to blocker ${bD.name}${isFirstStrikeStep ? ' (First Strike)' : ''}`);
              }
            });

            if (remaining > 0 && hasTrample) {
              dealDamageToPlayerOrPW(atkCard, atkD, atkInfo, remaining);
            }
          }
        }
      }

      // Blockers deal damage back to attacker
      blkIds.forEach(bId => {
        const bD = derivedBoard.byCardId.get(bId);
        if (!bD || !canDealInStep(bD)) return;
        const blkPow = getSimPower(bId);
        if (blkPow > 0) {
          dealDamageToCreature(bD, atkId, blkPow);
          plan.entries.push(`\uD83D\uDEE1\uFE0F ${bD.name} deals ${blkPow} to ${atkD.name}${isFirstStrikeStep ? ' (First Strike)' : ''}`);
        }
      });
    });

    // SBA check after First Strike step
    if (isFirstStrikeStep) {
      const checkIds = new Set([...atkEntries.map(([id]) => id), ...Object.keys(blockers)]);
      checkIds.forEach(cid => {
        const d = derivedBoard.byCardId.get(cid);
        if (!d || !d.hasPT) return;
        const tough = getSimToughness(cid);
        const dmg = getSimDmg(cid);
        const indest = d.keywords.includes('Indestructible');
        if (tough <= 0 || (!indest && ((dmg > 0 && dmg >= tough) || simDeathtouchHit.has(cid)))) {
          deadAfterFirstStrike.add(cid);
        }
      });
    }
  };

  if (hasAnyFirstStrike) runCombatStep(true);
  runCombatStep(false);

  // Final State-Based Actions for all combat participants + attacked planeswalkers
  const participantIds = new Set([...atkEntries.map(([id]) => id), ...Object.keys(blockers)]);
  participantIds.forEach(cid => {
    const d = derivedBoard.byCardId.get(cid);
    if (!d || !d.hasPT) return;
    const tough = getSimToughness(cid);
    const dmg = getSimDmg(cid);
    const indest = d.keywords.includes('Indestructible');
    if (tough <= 0) {
      plan.dyingCards.push({ seatIdx: d.seatIdx, cardId: cid, name: d.name, reason: '0 toughness' });
    } else if (!indest && simDeathtouchHit.has(cid)) {
      plan.dyingCards.push({ seatIdx: d.seatIdx, cardId: cid, name: d.name, reason: 'Deathtouch' });
    } else if (!indest && dmg > 0 && dmg >= tough) {
      plan.dyingCards.push({ seatIdx: d.seatIdx, cardId: cid, name: d.name, reason: `Lethal damage (${dmg}/${tough})` });
    }
  });

  // Check Planeswalkers reaching 0 loyalty
  const pwNetLoss = new Map();
  plan.pwLoyaltyChanges.forEach(ch => {
    pwNetLoss.set(ch.cardId, (pwNetLoss.get(ch.cardId) || 0) + ch.delta);
  });
  pwNetLoss.forEach((delta, pwId) => {
    const d = derivedBoard.byCardId.get(pwId);
    if (d && (d.loyalty + delta) <= 0) {
      plan.dyingCards.push({ seatIdx: d.seatIdx, cardId: pwId, name: d.name, reason: '0 loyalty' });
    }
  });

  return plan;
}

// ============================================================================
// 5. Game Event Bus & APNAP Trigger Detection
// ============================================================================
export function detectTriggersForEvent(gameState, derivedBoard, event) {
  if (!gameState || !Array.isArray(gameState.seats) || !event || !event.type) return [];
  const fmtMax = Math.min(gameState.seats.length, (gameState.format === 'EDH4') ? 4 : 2);
  const activeTurnSeat = Number.isInteger(event.turnSeat) ? event.turnSeat : 0;

  // APNAP Seat Order: Active Player first, then clockwise non-active players
  const apnapSeats = [];
  for (let i = 0; i < fmtMax; i++) {
    apnapSeats.push((activeTurnSeat + i) % fmtMax);
  }

  const matched = [];

  const checkCardTriggers = (card, controllerSeat, skipLayer6Check = false) => {
    if (!card || card.faceDown) return;
    const derived = derivedBoard && derivedBoard.byCardId && derivedBoard.byCardId.get(card.id);
    if (!skipLayer6Check && derived && derived.abilitiesRemoved) return;

    const parsed = parseCardOracleRules(card);
    if (!parsed.triggers.length) return;

    parsed.triggers.forEach(trig => {
      let fires = false;
      const evSeat = event.seatIdx;
      const evCard = event.card || null;
      const evTypeLine = String((evCard && evCard.typeLine) || event.typeLine || '').toLowerCase();
      const evIsCreature = /\bcreature\b/.test(evTypeLine) || (evCard && evCard.row === 'creatures');
      const evIsLand = /\bland\b/.test(evTypeLine) || (evCard && evCard.row === 'lands');
      const evIsArtifact = /\bartifact\b/.test(evTypeLine);
      const evIsEnchantment = /\benchantment\b/.test(evTypeLine);
      const evIsInstSorc = /\b(instant|sorcery)\b/.test(evTypeLine);
      const evIsToken = Boolean(evCard && (evCard.isToken || evCard.meta === 'Token'));

      if (trig.event === event.type) {
        switch (event.type) {
          case 'PHASE_UPKEEP':
          case 'PHASE_DRAW':
          case 'PHASE_BEGIN_COMBAT':
          case 'PHASE_END_STEP':
            if (trig.scope === 'any_turn') fires = true;
            else if (trig.scope === 'self_turn') fires = (evSeat === controllerSeat);
            else if (trig.scope === 'opponent_turn') fires = (evSeat !== controllerSeat);
            break;

          case 'LANDFALL':
            if (evIsLand || event.type === 'LANDFALL') {
              if (trig.scope === 'any_land') fires = true;
              else if (trig.scope === 'your_land') fires = (evSeat === controllerSeat);
            }
            break;

          case 'ENTERS_BATTLEFIELD':
            if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
            else if (trig.scope === 'your_creature') fires = evIsCreature && evSeat === controllerSeat;
            else if (trig.scope === 'other_your_creature') fires = evIsCreature && evSeat === controllerSeat && (!evCard || evCard.id !== card.id);
            else if (trig.scope === 'any_creature') fires = evIsCreature;
            else if (trig.scope === 'other_any_creature') fires = evIsCreature && (!evCard || evCard.id !== card.id);
            else if (trig.scope === 'your_artifact') fires = evIsArtifact && evSeat === controllerSeat;
            else if (trig.scope === 'your_enchantment') fires = evIsEnchantment && evSeat === controllerSeat;
            break;

          case 'DIES':
            if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
            else if (trig.scope === 'attached_host') fires = Boolean(evCard && card.attachedTo === evCard.id);
            else if (trig.scope === 'your_creature') fires = evIsCreature && evSeat === controllerSeat;
            else if (trig.scope === 'other_your_creature') fires = evIsCreature && evSeat === controllerSeat && (!evCard || evCard.id !== card.id);
            else if (trig.scope === 'opponent_creature') fires = evIsCreature && evSeat !== controllerSeat;
            else if (trig.scope === 'any_nontoken_creature') fires = evIsCreature && !evIsToken;
            else if (trig.scope === 'any_creature') fires = evIsCreature;
            break;

          case 'LEAVES_BATTLEFIELD':
            if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
            break;

          case 'SPELL_CAST':
            if (trig.scope === 'opponent_any') fires = (evSeat !== controllerSeat);
            else if (trig.scope === 'opponent_noncreature') fires = (evSeat !== controllerSeat && !evIsCreature);
            else if (trig.scope === 'you_any') fires = (evSeat === controllerSeat);
            else if (trig.scope === 'you_noncreature') fires = (evSeat === controllerSeat && !evIsCreature);
            else if (trig.scope === 'you_instant_sorcery') fires = (evSeat === controllerSeat && evIsInstSorc);
            else if (trig.scope === 'you_creature') fires = (evSeat === controllerSeat && evIsCreature);
            else if (trig.scope === 'you_artifact') fires = (evSeat === controllerSeat && evIsArtifact);
            else if (trig.scope === 'you_enchantment') fires = (evSeat === controllerSeat && evIsEnchantment);
            else if (trig.scope === 'any_noncreature') fires = !evIsCreature;
            else if (trig.scope === 'any_any') fires = true;
            break;

          case 'CARD_DRAWN':
            if (trig.scope === 'opponent') fires = (evSeat !== controllerSeat);
            else if (trig.scope === 'you') fires = (evSeat === controllerSeat);
            else if (trig.scope === 'any') fires = true;
            break;

          case 'ATTACKS':
            if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
            else if (trig.scope === 'attached_host') fires = Boolean(evCard && card.attachedTo === evCard.id);
            else if (trig.scope === 'your_creature') fires = (evSeat === controllerSeat);
            break;

          case 'BLOCKS':
            if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
            break;

          case 'COMBAT_DAMAGE_PLAYER':
            if (trig.scope === 'self') fires = Boolean(evCard && evCard.id === card.id);
            else if (trig.scope === 'attached_host') fires = Boolean(evCard && card.attachedTo === evCard.id);
            else if (trig.scope === 'your_creature') fires = (evSeat === controllerSeat);
            break;

          case 'LIFE_GAINED':
            if (trig.scope === 'you') fires = (evSeat === controllerSeat);
            break;

          case 'LIFE_LOST':
            if (trig.scope === 'opponent') fires = (evSeat !== controllerSeat);
            break;

          case 'TOKEN_CREATED':
            if (trig.scope === 'you') fires = (evSeat === controllerSeat);
            break;
        }
      }

      if (fires) {
        matched.push({
          id: `tr_${card.id}_${trig.trigIdx}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          sourceCardId: card.id,
          sourceName: (card.transformed && card.backName) ? card.backName : card.name,
          sourceImg: (card.transformed && card.backImg) ? card.backImg : (card.img || ''),
          controllerSeat,
          eventType: event.type,
          optional: trig.optional,
          fullText: trig.fullText,
          effectText: trig.effectText,
          quickEffects: trig.quickEffects || []
        });
      }
    });
  };

  apnapSeats.forEach(sIdx => {
    const seat = gameState.seats[sIdx];
    if (!seat || !Array.isArray(seat.battlefield)) return;
    seat.battlefield.forEach(card => checkCardTriggers(card, sIdx, false));
    // For DIES / LEAVES_BATTLEFIELD, the dying card already left seat.battlefield — check its own self-trigger too!
    if ((event.type === 'DIES' || event.type === 'LEAVES_BATTLEFIELD') && event.card && event.seatIdx === sIdx) {
      const stillOnBf = seat.battlefield.some(c => c.id === event.card.id);
      if (!stillOnBf) {
        checkCardTriggers(event.card, sIdx, true);
      }
    }
  });

  return matched;
}
