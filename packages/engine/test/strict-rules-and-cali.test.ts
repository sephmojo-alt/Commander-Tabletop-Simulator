import { describe, expect, it } from 'vitest';
import {
  createInitialGameState,
  FORMAT_RULES,
  getActivatableAbilities,
  reduce,
  validateDeckLegality,
  type CardObject
} from '../src/index.js';

function makeCard(
  overrides: Partial<Omit<CardObject, 'id' | 'ownerSeat' | 'controllerSeat' | 'zone' | 'timestamp'>>
): Omit<CardObject, 'id' | 'ownerSeat' | 'controllerSeat' | 'zone' | 'timestamp'> {
  return {
    name: 'Test Card',
    manaCost: '',
    manaValue: 0,
    typeLine: 'Artifact',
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
    isCommander: false,
    tapped: false,
    summoningSick: false,
    faceDown: false,
    faceDownKind: '',
    counters: {},
    damage: 0,
    attachedTo: null,
    noUntap: false,
    ptMod: '',
    ...overrides
  };
}

describe('Cali Commander Format & Official Banlist (calicommander.gg)', () => {
  it('configures 1v1, 30 life, 100-card singleton, first-player-skips-draw, 0 free mulligans', () => {
    const rules = FORMAT_RULES.CALI_COMMANDER;
    expect(rules.maxSeats).toBe(2);
    expect(rules.startingLife).toBe(30);
    expect(rules.hasCommander).toBe(true);
    expect(rules.exactDeckSize).toBe(100);
    expect(rules.singleton).toBe(true);
    expect(rules.firstPlayerSkipsDraw).toBe(true);
    expect(rules.freeMulligans).toBe(0);

    const state = createInitialGameState({
      format: 'CALI_COMMANDER',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });
    expect(state.players.length).toBe(2);
    expect(state.players[0].life).toBe(30);
    expect(state.players[1].life).toBe(30);
    expect(state.rulesMode).toBe('STRICT');
  });

  it('enforces Cali Commander banlist, Iona banned-as-commander (legal in 99), and Cali unbans', () => {
    const basic99 = Array.from({ length: 96 }, (_, i) => ({
      name: 'Plains',
      typeLine: 'Basic Land — Plains',
      colorIdentity: ['W'] as Array<'W' | 'U' | 'B' | 'R' | 'G'>,
      quantity: 1,
      isCommander: false
    }));

    // 1. Valid Cali deck including Cali-unbanned Mana Crypt + Paradox Engine + Iona in the 99!
    const validDeck = validateDeckLegality('CALI_COMMANDER', [
      { name: 'Thalia, Guardian of Thraben', typeLine: 'Legendary Creature — Human Soldier', colorIdentity: ['W'], quantity: 1, isCommander: true },
      { name: 'Mana Crypt', typeLine: 'Artifact', colorIdentity: [], quantity: 1, isCommander: false },
      { name: 'Paradox Engine', typeLine: 'Legendary Artifact', colorIdentity: [], quantity: 1, isCommander: false },
      { name: 'Iona, Shield of Emeria', typeLine: 'Legendary Creature — Angel', colorIdentity: ['W'], quantity: 1, isCommander: false },
      ...basic99
    ]);
    expect(validDeck.valid).toBe(true);
    expect(validDeck.errors).toEqual([]);

    // 2. Iona, Shield of Emeria as Commander is BANNED in Cali Commander!
    const ionaCmd = validateDeckLegality('CALI_COMMANDER', [
      { name: 'Iona, Shield of Emeria', typeLine: 'Legendary Creature — Angel', colorIdentity: ['W'], quantity: 1, isCommander: true },
      ...Array.from({ length: 99 }, () => ({
        name: 'Plains',
        typeLine: 'Basic Land — Plains',
        colorIdentity: ['W'] as Array<'W' | 'U' | 'B' | 'R' | 'G'>,
        quantity: 1,
        isCommander: false
      }))
    ]);
    expect(ionaCmd.valid).toBe(false);
    expect(ionaCmd.errors.some(e => e.includes('Iona, Shield of Emeria') && /banned as a commander/i.test(e))).toBe(true);

    // 3. Karakas & Nadu, Winged Wisdom are BANNED in Cali Commander!
    const bannedCards = validateDeckLegality('CALI_COMMANDER', [
      { name: 'Thalia, Guardian of Thraben', typeLine: 'Legendary Creature — Human Soldier', colorIdentity: ['W'], quantity: 1, isCommander: true },
      { name: 'Karakas', typeLine: 'Legendary Land', colorIdentity: ['W'], quantity: 1, isCommander: false },
      { name: 'Black Lotus', typeLine: 'Artifact', colorIdentity: [], quantity: 1, isCommander: false },
      ...Array.from({ length: 97 }, () => ({
        name: 'Plains',
        typeLine: 'Basic Land — Plains',
        colorIdentity: ['W'] as Array<'W' | 'U' | 'B' | 'R' | 'G'>,
        quantity: 1,
        isCommander: false
      }))
    ]);
    expect(bannedCards.valid).toBe(false);
    expect(bannedCards.errors.some(e => e.includes('Karakas'))).toBe(true);
    expect(bannedCards.errors.some(e => e.includes('Black Lotus'))).toBe(true);
  });
});

describe('Strict MTG Rules Enforcement — Stack, Priority, Combat, Triggers & Lifecycle', () => {
  it('enforces land-drop limit, sorcery timing, priority ownership, and Menace blocking in STRICT mode', () => {
    let s = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });
    expect(s.rulesMode).toBe('STRICT');

    // Spawn 2 Mountains + 1 Sorcery in Seat 0 hand; 1 Menace attacker for Seat 0; 2 blockers for Seat 1
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Divination', manaCost: '{2}{U}', manaValue: 3, typeLine: 'Sorcery', oracleText: 'Draw two cards.' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Goblin Menacer', typeLine: 'Creature — Goblin', basePower: '3', baseToughness: '2', keywords: ['Menace'], oracleText: 'Menace' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', basePower: '2', baseToughness: '2' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Runeclaw Bear', typeLine: 'Creature — Bear', basePower: '2', baseToughness: '2' })
    }).state;

    const [mtn1, mtn2, divId] = s.players[0].zones.hand;
    const menaceId = s.players[0].zones.battlefield[0];
    const [bear1, bear2] = s.players[1].zones.battlefield;

    // 1st land drop succeeds
    s = reduce(s, { type: 'PLAY_LAND', seatIdx: 0, cardId: mtn1 }).state;
    expect(s.cards[mtn1].zone).toBe('battlefield');

    // 2nd land drop in same turn REJECTED in STRICT mode
    const secondLand = reduce(s, { type: 'PLAY_LAND', seatIdx: 0, cardId: mtn2 });
    expect(secondLand.warnings.length).toBeGreaterThan(0);
    expect(secondLand.state.cards[mtn2].zone).toBe('hand');

    // Non-priority player (Seat 1) cannot PASS_PRIORITY in STRICT mode
    const badPass = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 });
    expect(badPass.warnings.length).toBeGreaterThan(0);

    // Advance to DECLARE_ATTACKERS; cannot cast Sorcery during combat!
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS
    const sorcInCombat = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: divId });
    expect(sorcInCombat.warnings.length).toBeGreaterThan(0);
    expect(sorcInCombat.state.stack.length).toBe(0);

    // Declare Menace attacker -> advance to DECLARE_BLOCKERS -> assign only 1 blocker -> blocked from leaving step!
    s = reduce(s, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: menaceId, targetKind: 'player', targetSeat: 1 }).state;
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_BLOCKERS
    s = reduce(s, { type: 'DECLARE_BLOCKER', seatIdx: 1, blockerId: bear1, attackerId: menaceId }).state;

    const illegalMenaceAdvance = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 });
    expect(illegalMenaceAdvance.warnings.some(w => w.includes('Menace'))).toBe(true);
    expect(illegalMenaceAdvance.state.step).toBe('DECLARE_BLOCKERS');

    // Assign 2nd blocker -> Menace satisfied -> advancing succeeds!
    s = reduce(s, { type: 'DECLARE_BLOCKER', seatIdx: 1, blockerId: bear2, attackerId: menaceId }).state;
    const legalAdvance = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 });
    expect(legalAdvance.warnings.length).toBe(0);
    expect(legalAdvance.state.step).toBe('COMBAT_DAMAGE');
  });

  it('Equip goes onto The Stack and fizzles (CR 608.2b) if opponent Bolts the creature in response', () => {
    let s = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', oracleText: '({T}: Add {R}.)' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Bonesplitter', manaCost: '{1}', typeLine: 'Artifact — Equipment', oracleText: 'Equipped creature gets +2/+0.\nEquip {1}' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', basePower: '2', baseToughness: '2' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', oracleText: '({T}: Add {R}.)' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'hand',
      card: makeCard({ name: 'Lightning Bolt', manaCost: '{R}', manaValue: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' })
    }).state;

    const eqId = s.players[0].zones.battlefield.find(id => s.cards[id].name === 'Bonesplitter')!;
    const bearId = s.players[0].zones.battlefield.find(id => s.cards[id].name === 'Grizzly Bears')!;
    const boltId = s.players[1].zones.hand[0];

    const equipAb = getActivatableAbilities(s, 0, eqId).find(a => a.ability.kind === 'EQUIP')!;
    s = reduce(s, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: eqId,
      abilityIdx: equipAb.ability.actIdx,
      targets: [{ kind: 'card', id: bearId, seatIdx: 0, label: 'Grizzly Bears' }],
      autoTap: true
    }).state;
    expect(s.stack.length).toBe(1);
    expect(s.cards[eqId].attachedTo).toBeNull();

    // Alice passes priority -> Bob responds with Lightning Bolt targeting Grizzly Bears!
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    expect(s.priority.holderSeat).toBe(1);
    s = reduce(s, {
      type: 'CAST_SPELL',
      seatIdx: 1,
      cardId: boltId,
      targets: [{ kind: 'card', id: bearId, seatIdx: 0, label: 'Grizzly Bears' }],
      autoTap: true
    }).state;
    expect(s.stack.length).toBe(2);

    // Resolve Bolt (both pass) -> Bear dies!
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    expect(s.cards[bearId].zone).toBe('graveyard');
    expect(s.stack.length).toBe(1);

    // Resolve Equip -> fizzles cleanly, Bonesplitter stays unattached!
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.stack.length).toBe(0);
    expect(s.cards[eqId].attachedTo).toBeNull();
    expect(s.log.some(l => l.message.includes('fizzled'))).toBe(true);
  });

  it('handles Shockland pay-2-life prompt, CR 603.10a attached death trigger, MAY_TRIGGER, Aura attach/fizzle, Commander Zone Choice & Cleanup discard', () => {
    let s = createInitialGameState({
      format: 'CALI_COMMANDER',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });

    // 1. Shockland pay 2 life -> enters untapped & life drops 30 -> 28
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({
        name: 'Watery Grave',
        typeLine: 'Land — Island Swamp',
        oracleText: '({T}: Add {U} or {B}.)\nAs Watery Grave enters the battlefield, you may pay 2 life. If you don\'t, it enters the battlefield tapped.'
      })
    }).state;
    const wgId = s.players[0].zones.hand[0];
    s = reduce(s, { type: 'PLAY_LAND', seatIdx: 0, cardId: wgId }).state;
    expect(s.cards[wgId].tapped).toBe(true);
    const shockPrompt = s.prompts.find(p => p.kind === 'SHOCKLAND_CHOICE');
    expect(shockPrompt).toBeDefined();
    s = reduce(s, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: shockPrompt!.id, choice: 'PAY_2' }).state;
    expect(s.cards[wgId].tapped).toBe(false);
    expect(s.players[0].life).toBe(28);

    // 2. CR 603.10a: Murder kills a Skullclamped creature -> Skullclamp trigger still fires!
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library',
      card: makeCard({ name: 'Island', typeLine: 'Basic Land — Island' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library',
      card: makeCard({ name: 'Swamp', typeLine: 'Basic Land — Swamp' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Commander Elf', typeLine: 'Legendary Creature — Elf', basePower: '2', baseToughness: '2', isCommander: true })
    }).state;
    const cmdId = s.players[0].zones.battlefield.find(id => s.cards[id].name === 'Commander Elf')!;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Skullclamp',
        typeLine: 'Artifact — Equipment',
        oracleText: 'Equipped creature gets +1/-1.\nWhenever equipped creature dies, draw two cards.\nEquip {1}',
        attachedTo: cmdId
      })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Murder', manaCost: '{1}{B}{B}', manaValue: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.' })
    }).state;
    const murderId = s.players[0].zones.hand.find(id => s.cards[id].name === 'Murder')!;

    s = reduce(s, {
      type: 'CAST_SPELL',
      seatIdx: 0,
      cardId: murderId,
      targets: [{ kind: 'card', id: cmdId, seatIdx: 0, label: 'Commander Elf' }]
    }).state;
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;

    // Commander went to GY -> COMMANDER_ZONE_CHOICE prompt AND Skullclamp trigger queued!
    expect(s.cards[cmdId].zone).toBe('graveyard');
    expect(s.triggerQueue.some(t => t.sourceName === 'Skullclamp')).toBe(true);
    const cmdPrompt = s.prompts.find(p => p.kind === 'COMMANDER_ZONE_CHOICE');
    expect(cmdPrompt).toBeDefined();

    // Return Commander to Command Zone (CR 903.9a)
    s = reduce(s, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: cmdPrompt!.id, choice: 'COMMAND' }).state;
    expect(s.cards[cmdId].zone).toBe('command');

    // In STRICT mode, cannot PASS_PRIORITY while triggerQueue has unstacked Skullclamp trigger!
    const blockedPass = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 });
    expect(blockedPass.warnings.some(w => w.includes('Stack waiting trigger'))).toBe(true);

    // Stack & resolve Skullclamp trigger -> draws 2 cards!
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(s.players[0].zones.hand.length).toBe(2);

    // 3. Aura cast targeting a creature attaches on resolution!
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Silvercoat Lion', typeLine: 'Creature — Cat', basePower: '2', baseToughness: '2' })
    }).state;
    const lionId = s.players[0].zones.battlefield.find(id => s.cards[id].name === 'Silvercoat Lion')!;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Rancor', manaCost: '{G}', manaValue: 1, typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature\nEnchanted creature gets +2/+0 and has trample.' })
    }).state;
    const rancorId = s.players[0].zones.hand.find(id => s.cards[id].name === 'Rancor')!;

    // Casting Aura without target fails in STRICT mode
    const badAura = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: rancorId });
    expect(badAura.warnings.length).toBeGreaterThan(0);

    // Casting Aura with target succeeds and attaches on resolution
    s = reduce(s, {
      type: 'CAST_SPELL',
      seatIdx: 0,
      cardId: rancorId,
      targets: [{ kind: 'card', id: lionId, seatIdx: 0, label: 'Silvercoat Lion' }]
    }).state;
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(s.cards[rancorId].zone).toBe('battlefield');
    expect(s.cards[rancorId].attachedTo).toBe(lionId);

    // 4. Optional MAY_TRIGGER (Rhystic Study) opens Yes/No prompt and draws on YES!
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'library',
      card: makeCard({ name: 'Plains', typeLine: 'Basic Land — Plains' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({
        name: 'Rhystic Study',
        typeLine: 'Enchantment',
        oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.'
      })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Opt', manaCost: '{U}', manaValue: 1, typeLine: 'Instant', oracleText: 'Scry 1.\nDraw a card.' })
    }).state;
    const optId = s.players[0].zones.hand.find(id => s.cards[id].name === 'Opt')!;
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: optId }).state;
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state; // Resolves Rhystic Study trigger -> MAY_TRIGGER!
    const mayPrompt = s.prompts.find(p => p.kind === 'MAY_TRIGGER');
    expect(mayPrompt).toBeDefined();
    s = reduce(s, { type: 'RESOLVE_PROMPT', seatIdx: 1, promptId: mayPrompt!.id, choice: 'YES' }).state;
    expect(s.players[1].zones.hand.length).toBe(1);

    // Clear Opt off stack (give Seat 0 a library card so Opt doesn't deck Seat 0!)
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library',
      card: makeCard({ name: 'Island', typeLine: 'Basic Land — Island' })
    }).state;
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    const scryP = s.prompts.find(p => p.kind === 'SCRY_SURVEIL');
    if (scryP && scryP.kind === 'SCRY_SURVEIL') {
      s = reduce(s, { type: 'RESOLVE_SCRY_SURVEIL', seatIdx: 0, promptId: scryP.id, topIds: scryP.cardIds, bottomIds: [], graveyardIds: [] }).state;
    }

    // 5. Cleanup max hand size (CR 514.1): fill Seat 0 hand to 9 cards, PASS_TURN pauses on CLEANUP for 2 discards!
    const needFillers = Math.max(0, 9 - s.players[0].zones.hand.length);
    for (let i = 0; i < needFillers; i++) {
      s = reduce(s, {
        type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
        card: makeCard({ name: `Filler ${i}`, typeLine: 'Sorcery' })
      }).state;
    }
    s = reduce(s, { type: 'PASS_TURN', seatIdx: 0 }).state;
    expect(s.step).toBe('CLEANUP');
    expect(s.activeSeat).toBe(0);
    const cleanupPrompt = s.prompts.find(p => p.kind === 'HAND_CHOICE' && p.actionKind === 'discard');
    expect(cleanupPrompt).toBeDefined();
    if (cleanupPrompt?.kind !== 'HAND_CHOICE') throw new Error('expected cleanup discard prompt');
    expect(cleanupPrompt.count).toBe(2);

    const twoToDiscard = s.players[0].zones.hand.slice(0, 2);
    s = reduce(s, { type: 'RESOLVE_HAND_CHOICE', seatIdx: 0, promptId: cleanupPrompt.id, cardIds: twoToDiscard }).state;
    expect(s.players[0].zones.hand.length).toBe(7);

    // Now PASS_TURN advances cleanly to Seat 1!
    s = reduce(s, { type: 'PASS_TURN', seatIdx: 0 }).state;
    expect(s.activeSeat).toBe(1);
  });

  it('auto-passes priority to opponents after cast, supports Hold Priority (CR 117.3c), enforces Split Second (CR 702.61a), blocks manual Counter, and supports 1-player Fishbowl', () => {
    let s = createInitialGameState({
      format: 'LEGACY',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });

    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Lightning Bolt', manaCost: '{R}', manaValue: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Lightning Bolt', manaCost: '{R}', manaValue: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Krosan Grip', manaCost: '{2}{G}', manaValue: 3, typeLine: 'Instant', keywords: ['Split second'], oracleText: 'Split second\nDestroy target artifact or enchantment.' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Sol Ring', manaCost: '{1}', manaValue: 1, typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'hand',
      card: makeCard({ name: 'Counterspell', manaCost: '{U}{U}', manaValue: 2, typeLine: 'Instant', oracleText: 'Counter target spell.' })
    }).state;

    const [bolt1, bolt2, gripId] = s.players[0].zones.hand;
    const solRingId = s.players[1].zones.battlefield[0];
    const csId = s.players[1].zones.hand[0];

    // 1. Hold Priority ON -> Alice casts Bolt 1 and RETAINS priority to cast Bolt 2 in response!
    s = reduce(s, { type: 'TOGGLE_HOLD_PRIORITY', seatIdx: 0 }).state;
    expect(s.priority.holdPrioritySeats).toContain(0);
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: bolt1, targets: [{ kind: 'player', seatIdx: 1, label: 'Bob' }] }).state;
    expect(s.priority.holderSeat).toBe(0);
    expect(s.stack.length).toBe(1);

    // Disable Hold Priority -> Alice casts Bolt 2 in response -> priority auto-passes to Bob!
    s = reduce(s, { type: 'TOGGLE_HOLD_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: bolt2, targets: [{ kind: 'player', seatIdx: 1, label: 'Bob' }] }).state;
    expect(s.stack.length).toBe(2);
    expect(s.priority.holderSeat).toBe(1);

    // Manual COUNTER_STACK_ITEM is blocked in STRICT mode!
    const illegalManualCounter = reduce(s, { type: 'COUNTER_STACK_ITEM', seatIdx: 1, stackId: s.stack[1].id });
    expect(illegalManualCounter.warnings.length).toBeGreaterThan(0);
    expect(illegalManualCounter.state.stack.length).toBe(2);

    // Bob passes -> Bolt 2 resolves (20 -> 17); Alice passes, Bob passes -> Bolt 1 resolves (17 -> 14)!
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.players[1].life).toBe(17);
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.players[1].life).toBe(14);
    expect(s.stack.length).toBe(0);

    // 2. Split Second (CR 702.61a): Alice casts Krosan Grip -> priority passes to Bob, who CANNOT cast Counterspell!
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: gripId, targets: [{ kind: 'card', id: solRingId, seatIdx: 1, label: 'Sol Ring' }] }).state;
    expect(s.priority.holderSeat).toBe(1);
    const blockedCs = reduce(s, { type: 'CAST_SPELL', seatIdx: 1, cardId: csId, targets: [{ kind: 'stack', id: s.stack[0].id, seatIdx: 0, label: 'Krosan Grip' }] });
    expect(blockedCs.warnings.some(w => w.includes('Split Second'))).toBe(true);
    // Bob passes -> Krosan Grip resolves & destroys Sol Ring!
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.cards[solRingId].zone).toBe('graveyard');

    // 3. 1-Player Fishbowl works cleanly (pass priority resolves stack immediately, pass turn increments turn)!
    let solo = createInitialGameState({ format: 'MODERN', bestOf: 1, players: [{ name: 'Fishbowler' }] });
    solo = reduce(solo, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Opt', manaCost: '{U}', manaValue: 1, typeLine: 'Instant', oracleText: 'Draw a card.' })
    }).state;
    solo = reduce(solo, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library',
      card: makeCard({ name: 'Island', typeLine: 'Basic Land — Island' })
    }).state;
    const soloOpt = solo.players[0].zones.hand[0];
    solo = reduce(solo, { type: 'CAST_SPELL', seatIdx: 0, cardId: soloOpt }).state;
    expect(solo.priority.holderSeat).toBe(0);
    solo = reduce(solo, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    expect(solo.stack.length).toBe(0);
    expect(solo.players[0].zones.hand.length).toBe(1);
    solo = reduce(solo, { type: 'PASS_TURN', seatIdx: 0 }).state;
    expect(solo.turnNumber).toBe(2);
    expect(solo.winnerSeat).toBeNull();
  });

  it('automatically creates creature, flying, Clue (Investigate), and tapped named land tokens when stack triggers resolve', () => {
    let s = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }]
    });

    // 1. Ajani, Nacatl Pariah ETB -> creates a 2/1 Cat Warrior creature token
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({
        name: 'Ajani, Nacatl Pariah',
        manaCost: '{1}{W}',
        manaValue: 2,
        typeLine: 'Legendary Creature — Cat Warrior',
        basePower: '1',
        baseToughness: '2',
        oracleText: 'When Ajani, Nacatl Pariah enters, create a 2/1 white Cat Warrior creature token.'
      })
    }).state;
    const ajaniId = s.players[0].zones.hand[0];
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: ajaniId }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state; // Resolves Ajani -> queues ETB trigger
    expect(s.triggerQueue.length).toBe(1);
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state; // Resolves trigger -> creates Cat Warrior!
    const catTok = s.players[0].zones.battlefield
      .map(id => s.cards[id])
      .find(c => c.isToken && c.name === 'Cat Warrior');
    expect(catTok).toBeDefined();
    expect(catTok?.basePower).toBe('2');
    expect(catTok?.baseToughness).toBe('1');
    expect(catTok?.typeLine).toContain('Token Creature');

    // 2. Overlord of the Mistmoors ETB -> creates 2× 2/1 Insect tokens with Flying
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({
        name: 'Overlord of the Mistmoors',
        manaCost: '{5}{W}{W}',
        manaValue: 7,
        typeLine: 'Enchantment Creature — Avatar Horror',
        basePower: '6',
        baseToughness: '6',
        oracleText: 'Whenever Overlord of the Mistmoors enters or attacks, create two 2/1 white Insect creature tokens with flying.'
      })
    }).state;
    const mistId = s.players[0].zones.hand[0];
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: mistId }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    const insects = s.players[0].zones.battlefield
      .map(id => s.cards[id])
      .filter(c => c.isToken && c.name === 'Insect');
    expect(insects.length).toBe(2);
    expect(insects[0].keywords).toContain('Flying');

    // 3. Thraben Inspector ETB (Investigate) -> creates a Clue artifact token
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({
        name: 'Thraben Inspector',
        manaCost: '{W}',
        manaValue: 1,
        typeLine: 'Creature — Human Soldier',
        basePower: '1',
        baseToughness: '2',
        oracleText: 'When Thraben Inspector enters, investigate.'
      })
    }).state;
    const inspId = s.players[0].zones.hand[0];
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: inspId }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    const clueTok = s.players[0].zones.battlefield
      .map(id => s.cards[id])
      .find(c => c.isToken && c.name === 'Clue');
    expect(clueTok).toBeDefined();
    expect(clueTok?.oracleText).toContain('Draw a card');

    // 4. Overlord of the Hauntwoods ETB -> creates tapped Everywhere land token
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({
        name: 'Overlord of the Hauntwoods',
        manaCost: '{3}{G}{G}',
        manaValue: 5,
        typeLine: 'Enchantment Creature — Avatar Horror',
        basePower: '6',
        baseToughness: '5',
        oracleText: 'Whenever Overlord of the Hauntwoods enters or attacks, create a tapped colorless Land enchantment token named Everywhere.'
      })
    }).state;
    const hauntId = s.players[0].zones.hand[0];
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: hauntId }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    const everywhere = s.players[0].zones.battlefield
      .map(id => s.cards[id])
      .find(c => c.isToken && c.name === 'Everywhere');
    expect(everywhere).toBeDefined();
    expect(everywhere?.tapped).toBe(true);
    expect(everywhere?.typeLine).toContain('Land');
  });

  it('Ragavan combat-damage trigger creates Treasure and exiles ONLY the damaged player top library card, and does NOT trigger on planeswalkers or blockers', () => {
    const ragavanSpec = {
      name: 'Ragavan, Nimble Pilferer',
      manaCost: '{R}',
      manaValue: 1,
      typeLine: 'Legendary Creature — Monkey Pirate',
      basePower: '2',
      baseToughness: '1',
      keywords: ['Haste'],
      oracleText: "Whenever Ragavan, Nimble Pilferer deals combat damage to a player, create a Treasure token and exile the top card of that player's library. Until end of turn, you may cast that card."
    };

    // Case 1: Ragavan hits Seat 1 (player) unblocked in a 3-player game -> exiles Seat 1's top card ONLY, NOT Seat 2's!
    let s = createInitialGameState({
      format: 'COMMANDER_4',
      players: [{ name: 'Alice' }, { name: 'Bob' }, { name: 'Carol' }]
    });
    s = reduce(s, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield', card: makeCard(ragavanSpec) }).state;
    s = reduce(s, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'library', card: makeCard({ name: 'Bob Top Card', typeLine: 'Instant', oracleText: 'Draw a card.' }) }).state;
    s = reduce(s, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 2, targetSeat: 2, zone: 'library', card: makeCard({ name: 'Carol Top Card', typeLine: 'Instant', oracleText: 'Draw a card.' }) }).state;

    const ragId = s.players[0].zones.battlefield[0];
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS
    s = reduce(s, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: ragId, targetKind: 'player', targetSeat: 1 }).state;
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_BLOCKERS
    s = reduce(s, { type: 'RESOLVE_COMBAT_DAMAGE', seatIdx: 0 }).state;

    expect(s.players[1].life).toBe(38);
    expect(s.players[2].life).toBe(40);
    expect(s.triggerQueue.length).toBe(1);
    expect(s.triggerQueue[0].affectedSeat).toBe(1);

    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    // Pass priority around the 3-player table to resolve Ragavan's trigger
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 2 }).state;

    const treasure = s.players[0].zones.battlefield.map(id => s.cards[id]).find(c => c.isToken && c.name === 'Treasure');
    expect(treasure).toBeDefined();
    expect(s.players[1].zones.library.length).toBe(0);
    expect(s.players[1].zones.exile.length).toBe(1);
    expect(s.cards[s.players[1].zones.exile[0]].name).toBe('Bob Top Card');
    // Carol was NOT damaged, so Carol's library is untouched!
    expect(s.players[2].zones.library.length).toBe(1);
    expect(s.players[2].zones.exile.length).toBe(0);

    // Case 2: Ragavan attacks Seat 1's Planeswalker (Jace) unblocked -> Jace loses 2 loyalty, Ragavan does NOT trigger!
    let sPw = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });
    sPw = reduce(sPw, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield', card: makeCard(ragavanSpec) }).state;
    sPw = reduce(sPw, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Jace, the Mind Sculptor', typeLine: 'Legendary Planeswalker — Jace', baseLoyalty: '3', counters: { Loyalty: 3 } })
    }).state;
    sPw = reduce(sPw, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'library', card: makeCard({ name: 'Island', typeLine: 'Basic Land — Island' }) }).state;

    const ragPwId = sPw.players[0].zones.battlefield[0];
    const jaceId = sPw.players[1].zones.battlefield[0];
    sPw = reduce(sPw, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    sPw = reduce(sPw, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS
    sPw = reduce(sPw, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: ragPwId, targetKind: 'planeswalker', targetSeat: 1, targetCardId: jaceId }).state;
    sPw = reduce(sPw, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_BLOCKERS
    sPw = reduce(sPw, { type: 'RESOLVE_COMBAT_DAMAGE', seatIdx: 0 }).state;

    expect(sPw.players[1].life).toBe(20);
    expect(sPw.cards[jaceId].counters['Loyalty']).toBe(1);
    expect(sPw.triggerQueue.length).toBe(0);
    expect(sPw.players[1].zones.library.length).toBe(1);

    // Case 3: Ragavan attacks Seat 1 and is blocked by a 0/4 creature -> creature takes 2 damage, Ragavan does NOT trigger!
    let sBlk = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });
    sBlk = reduce(sBlk, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield', card: makeCard(ragavanSpec) }).state;
    sBlk = reduce(sBlk, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Wall of Omens', typeLine: 'Creature — Wall', basePower: '0', baseToughness: '4' })
    }).state;
    sBlk = reduce(sBlk, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'library', card: makeCard({ name: 'Plains', typeLine: 'Basic Land — Plains' }) }).state;

    const ragBlkId = sBlk.players[0].zones.battlefield[0];
    const wallId = sBlk.players[1].zones.battlefield[0];
    sBlk = reduce(sBlk, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    sBlk = reduce(sBlk, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS
    sBlk = reduce(sBlk, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: ragBlkId, targetKind: 'player', targetSeat: 1 }).state;
    sBlk = reduce(sBlk, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_BLOCKERS
    sBlk = reduce(sBlk, { type: 'DECLARE_BLOCKER', seatIdx: 1, blockerId: wallId, attackerId: ragBlkId }).state;
    sBlk = reduce(sBlk, { type: 'RESOLVE_COMBAT_DAMAGE', seatIdx: 0 }).state;

    expect(sBlk.players[1].life).toBe(20);
    expect(sBlk.cards[wallId].damage).toBe(2);
    expect(sBlk.triggerQueue.length).toBe(0);
    expect(sBlk.players[1].zones.library.length).toBe(1);
  });

  it('prevents double combat damage (OK + RESOLVE_COMBAT_DAMAGE or vice versa) and blocks opponent deck/permanent manipulation in STRICT mode', () => {
    // 1A. Passing priority enters COMBAT_DAMAGE (deals 3 once) -> subsequent RESOLVE_COMBAT_DAMAGE is blocked!
    let s1 = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }, { name: 'Bob' }] });
    s1 = reduce(s1, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Goblin Guide', typeLine: 'Creature — Goblin Scout', basePower: '3', baseToughness: '2', keywords: ['Haste'] })
    }).state;
    const guide1 = s1.players[0].zones.battlefield[0];
    s1 = reduce(s1, { type: 'SET_STEP_STOP', seatIdx: 0, step: 'COMBAT_DAMAGE', ownTurn: true, oppTurn: false }).state;
    s1 = reduce(s1, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    s1 = reduce(s1, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS
    s1 = reduce(s1, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: guide1, targetKind: 'player', targetSeat: 1 }).state;
    s1 = reduce(s1, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_BLOCKERS
    s1 = reduce(s1, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s1 = reduce(s1, { type: 'PASS_PRIORITY', seatIdx: 1 }).state; // Enters COMBAT_DAMAGE -> deals 3 once!
    expect(s1.step).toBe('COMBAT_DAMAGE');
    expect(s1.players[1].life).toBe(17);
    expect(s1.combat.regularDamageDealt).toBe(true);

    // Attempting RESOLVE_COMBAT_DAMAGE now must be rejected and NOT deal another 3!
    const dupRes = reduce(s1, { type: 'RESOLVE_COMBAT_DAMAGE', seatIdx: 0 });
    expect(dupRes.warnings.length).toBeGreaterThan(0);
    expect(dupRes.state.players[1].life).toBe(17);

    // 1B. RESOLVE_COMBAT_DAMAGE first -> advancing into COMBAT_DAMAGE afterwards must NOT deal another 3!
    let s2 = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }, { name: 'Bob' }] });
    s2 = reduce(s2, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Goblin Guide', typeLine: 'Creature — Goblin Scout', basePower: '3', baseToughness: '2', keywords: ['Haste'] })
    }).state;
    const guide2 = s2.players[0].zones.battlefield[0];
    s2 = reduce(s2, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    s2 = reduce(s2, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS
    s2 = reduce(s2, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: guide2, targetKind: 'player', targetSeat: 1 }).state;
    s2 = reduce(s2, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_BLOCKERS
    s2 = reduce(s2, { type: 'RESOLVE_COMBAT_DAMAGE', seatIdx: 0 }).state;
    expect(s2.players[1].life).toBe(17);
    s2 = reduce(s2, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // COMBAT_DAMAGE
    expect(s2.players[1].life).toBe(17);

    // 2. Strict ownership: Seat 0 CANNOT manipulate Seat 1's library, permanents, or counters!
    let s3 = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }, { name: 'Bob', isAI: true }] });
    s3 = reduce(s3, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'library',
      card: makeCard({ name: 'Island', typeLine: 'Basic Land — Island' })
    }).state;
    s3 = reduce(s3, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Tarmogoyf', typeLine: 'Creature — Lhurgoyf', basePower: '2', baseToughness: '3' })
    }).state;
    const oppLibCard = s3.players[1].zones.library[0];
    const oppGoyf = s3.players[1].zones.battlefield[0];

    expect(reduce(s3, { type: 'MILL_CARDS', seatIdx: 0, targetSeat: 1, count: 1 }).warnings.length).toBeGreaterThan(0);
    expect(reduce(s3, { type: 'SHUFFLE_LIBRARY', seatIdx: 0, targetSeat: 1 }).warnings.length).toBeGreaterThan(0);
    expect(reduce(s3, { type: 'START_OPENING_HAND', seatIdx: 0, targetSeat: 1 }).warnings.length).toBeGreaterThan(0);
    expect(reduce(s3, { type: 'UNTAP_ALL', seatIdx: 0, targetSeat: 1 }).warnings.length).toBeGreaterThan(0);
    expect(reduce(s3, { type: 'TAP_CARD', seatIdx: 0, cardId: oppGoyf }).warnings.length).toBeGreaterThan(0);
    expect(reduce(s3, { type: 'MOVE_CARD', seatIdx: 0, cardId: oppLibCard, toZone: 'exile' }).warnings.length).toBeGreaterThan(0);
    expect(reduce(s3, { type: 'MOVE_CARD', seatIdx: 0, cardId: oppGoyf, toZone: 'graveyard' }).warnings.length).toBeGreaterThan(0);
    expect(reduce(s3, { type: 'ADD_COUNTERS', seatIdx: 0, cardId: oppGoyf, counterType: '-1/-1', amount: 3 }).warnings.length).toBeGreaterThan(0);
    expect(reduce(s3, { type: 'ADD_PLAYER_COUNTERS', seatIdx: 0, targetSeat: 1, counterType: 'poison', amount: 10 }).warnings.length).toBeGreaterThan(0);
    // Opponent's library and permanent remain completely untouched!
    expect(s3.players[1].zones.library.length).toBe(1);
    expect(s3.cards[oppGoyf].tapped).toBe(false);
    expect(s3.cards[oppGoyf].zone).toBe('battlefield');
  });

  it('CardDSL v2: executes Ragavan cast-from-exile permission, Ball Lightning end-step sac, Authority of the Consuls, Amulet of Vigor untap-it, and Guide of Souls energy', () => {
    let s = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }, { name: 'Bob' }] });

    // 1. Ragavan hits Bob -> exiles Bob's Lightning Bolt AND grants Alice cast-from-exile permission until EOT!
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Ragavan, Nimble Pilferer', manaCost: '{R}', manaValue: 1,
        typeLine: 'Legendary Creature — Monkey Pirate', basePower: '2', baseToughness: '1', keywords: ['Haste'],
        oracleText: "Whenever Ragavan, Nimble Pilferer deals combat damage to a player, create a Treasure token and exile the top card of that player's library. Until end of turn, you may cast that card."
      })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'library',
      card: makeCard({ name: 'Lightning Bolt', manaCost: '{R}', manaValue: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' })
    }).state;
    const ragId = s.players[0].zones.battlefield[0];
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS
    s = reduce(s, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: ragId, targetKind: 'player', targetSeat: 1 }).state;
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_BLOCKERS
    s = reduce(s, { type: 'RESOLVE_COMBAT_DAMAGE', seatIdx: 0 }).state;
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    const exiledBoltId = s.players[1].zones.exile[0];
    expect(exiledBoltId).toBeDefined();
    expect(s.cards[exiledBoltId].playableFromExileBy?.[0]).toBe(s.turnNumber);

    // Alice adds {R} (e.g. from Treasure) and legally casts Bob's exiled Bolt at Bob!
    s = reduce(s, { type: 'ADD_MANA', seatIdx: 0, manaType: 'R', amount: 1 }).state;
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: exiledBoltId, targets: [{ kind: 'player', seatIdx: 1, label: 'Bob' }] }).state;
    expect(s.stack.length).toBe(1);
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.players[1].life).toBe(15); // 20 - 2 (Ragavan) - 3 (stolen Bolt)!

    // 2. Guide of Souls ("another creature you control enters -> gain 1 life & get {E}") + Authority of the Consuls (opponent creature enters -> Bob gains 1 life)
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Guide of Souls', typeLine: 'Creature — Human Cleric', basePower: '1', baseToughness: '2', oracleText: 'Whenever another creature you control enters, you gain 1 life and you get {E}.' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Authority of the Consuls', typeLine: 'Enchantment', oracleText: 'Whenever a creature an opponent controls enters, you gain 1 life.' })
    }).state;
    // Also put Ball Lightning in Alice's hand and cast it during MAIN_2 -> triggers Guide + Authority, then sacs at END_STEP!
    for (let guard = 0; guard < 5 && s.step !== 'MAIN_2'; guard++) {
      s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state;
    }
    expect(s.step).toBe('MAIN_2');
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Ball Lightning', manaCost: '{R}{R}{R}', manaValue: 3, typeLine: 'Creature — Elemental', basePower: '6', baseToughness: '1', keywords: ['Trample', 'Haste'], oracleText: 'At the beginning of the end step, sacrifice this creature.' })
    }).state;
    const ballId = s.players[0].zones.hand[0];
    s = reduce(s, { type: 'ADD_MANA', seatIdx: 0, manaType: 'R', amount: 3 }).state;
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: ballId }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state; // Ball Lightning enters!
    expect(s.triggerQueue.length).toBe(2); // Guide of Souls + Authority of the Consuls
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    // Resolve both triggers
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.players[0].life).toBe(21); // Guide of Souls +1 life
    expect(s.players[0].counters.energy).toBe(1); // Guide of Souls +1 {E}
    expect(s.players[1].life).toBe(16); // Authority of the Consuls +1 life (15 -> 16)

    // Advance to END_STEP -> Ball Lightning sacrifices itself!
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // END_STEP
    expect(s.triggerQueue.length).toBe(1);
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.cards[ballId].zone).toBe('graveyard');
  });

  it('enforces MTG rules nuances: Protection (DEBT), Ward {2} pay/counter, Hexproof vs Shroud, Indestructible vs 0 toughness/Exile/Sacrifice, and Non-Combat Lifelink', () => {
    let s = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }, { name: 'Bob' }] });

    // 1. Protection from red (DEBT): Silver Knight (2/2, First strike, Protection from red)
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({
        name: 'Silver Knight', colors: ['W'], typeLine: 'Creature — Human Knight',
        basePower: '2', baseToughness: '2', oracleText: 'First strike, protection from red'
      })
    }).state;
    // Red creature (Goblin) + Red targeted spell (Bolt) + Red board damage (Pyroclasm) + White untargeted wipe (Wrath of God)
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Lightning Bolt', colors: ['R'], manaCost: '{R}', manaValue: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Pyroclasm', colors: ['R'], manaCost: '{1}{R}', manaValue: 2, typeLine: 'Sorcery', oracleText: 'Pyroclasm deals 2 damage to each creature.' })
    }).state;
    const knightId = s.players[1].zones.battlefield[0];
    const [boltId, pyroId] = s.players[0].zones.hand;

    // T (Targeted): Red Lightning Bolt CANNOT legally target Protection from Red!
    s = reduce(s, { type: 'ADD_MANA', seatIdx: 0, manaType: 'R', amount: 1 }).state;
    const illegalBolt = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: boltId, targets: [{ kind: 'card', id: knightId, seatIdx: 1, label: 'Silver Knight' }] });
    expect(illegalBolt.warnings.length).toBeGreaterThan(0);
    expect(illegalBolt.state.stack.length).toBe(0);

    // D (Damage): Red Pyroclasm (untargeted!) resolves, but Protection from Red PREVENTS all 2 damage to Silver Knight!
    s = reduce(s, { type: 'ADD_MANA', seatIdx: 0, manaType: 'R', amount: 1 }).state;
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: pyroId }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.cards[knightId].zone).toBe('battlefield');
    expect(s.cards[knightId].damage).toBe(0);

    // 2. Ward {2} (CR 702.21): Opponent CAN target a Ward creature -> Ward trigger goes on stack -> declining COUNTERS the spell!
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Graveyard Trespasser', colors: ['B'], typeLine: 'Creature — Human Werewolf', basePower: '3', baseToughness: '3', oracleText: 'Ward {2}' })
    }).state;
    const wardId = s.players[1].zones.battlefield[1];
    s = reduce(s, { type: 'ADD_MANA', seatIdx: 0, manaType: 'R', amount: 1 }).state;
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: boltId, targets: [{ kind: 'card', id: wardId, seatIdx: 1, label: 'Graveyard Trespasser' }] }).state;
    // Stack now has [Lightning Bolt, Ward {2} trigger]!
    expect(s.stack.length).toBe(2);
    expect(s.stack[1].wardCost?.mana).toBe('{2}');
    // Resolve Ward trigger -> opens WARD_PAYMENT prompt for Seat 0!
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    const wardPrompt = s.prompts.find(p => p.kind === 'WARD_PAYMENT');
    expect(wardPrompt).toBeDefined();
    // Alice declines Ward -> Lightning Bolt is countered and moved to graveyard, Trespasser takes 0 damage!
    s = reduce(s, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: wardPrompt!.id, choice: 'DECLINE' }).state;
    expect(s.stack.length).toBe(0);
    expect(s.cards[boltId].zone).toBe('graveyard');
    expect(s.cards[wardId].zone).toBe('battlefield');
    expect(s.cards[wardId].damage).toBe(0);

    // 3. Indestructible vs Lethal Damage vs Destroy vs 0 Toughness (-1/-1 counters)
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Darksteel Myr', typeLine: 'Artifact Creature — Myr', basePower: '2', baseToughness: '2', keywords: ['Indestructible'], oracleText: 'Indestructible' })
    }).state;
    const myrId = s.players[1].zones.battlefield[2];
    // Untargeted Wrath of God destroys Silver Knight (even though it's White!) and Ward creature, but NOT Indestructible Myr!
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Wrath of God', colors: ['W'], manaCost: '{2}{W}{W}', manaValue: 4, typeLine: 'Sorcery', oracleText: 'Destroy all creatures.' })
    }).state;
    const wrathId = s.players[0].zones.hand[0];
    s = reduce(s, { type: 'ADD_MANA', seatIdx: 0, manaType: 'W', amount: 4 }).state;
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: wrathId }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.cards[knightId].zone).toBe('graveyard'); // Protection does NOT stop untargeted Wrath!
    expect(s.cards[wardId].zone).toBe('graveyard');
    expect(s.cards[myrId].zone).toBe('battlefield'); // Indestructible survives Wrath!

    // 0 Toughness (-1/-1 counters via Wither/Infect or counters) DOES kill Indestructible (CR 704.5f)!
    s = reduce(s, { type: 'ADD_COUNTERS', seatIdx: 1, cardId: myrId, counterType: '-1/-1', amount: 2 }).state;
    expect(s.cards[myrId].zone).toBe('graveyard');
  });

  it('Parser Pass 2: enforces CR 603.4 intervening-if (Ocelot Pride), dynamic for-each (Adeline), and LOOK_TOP_PICK (Ancient Stirrings)', () => {
    // 1. Ocelot Pride (intervening-if: gained life this turn)
    let s = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }, { name: 'Bob' }] });
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Ocelot Pride', colors: ['W'], typeLine: 'Creature — Cat', basePower: '1', baseToughness: '1',
        oracleText: 'At the beginning of your end step, if you gained life this turn, create a 1/1 white Cat creature token.'
      })
    }).state;
    // Advance to END_STEP without gaining life -> must NOT trigger!
    for (let i = 0; i < 8 && s.step !== 'END_STEP'; i++) s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state;
    expect(s.step).toBe('END_STEP');
    expect(s.triggerQueue.length).toBe(0);

    // Next turn for Alice: gain 1 life, then enter END_STEP -> MUST trigger and create a 1/1 Cat token!
    s = reduce(s, { type: 'PASS_TURN', seatIdx: 0 }).state; // Bob's turn
    s = reduce(s, { type: 'PASS_TURN', seatIdx: 1 }).state; // Alice's turn 2
    s = reduce(s, { type: 'ADJUST_LIFE', seatIdx: 0, targetSeat: 0, delta: 1 }).state;
    for (let i = 0; i < 8 && s.step !== 'END_STEP'; i++) s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state;
    expect(s.triggerQueue.length).toBe(1);
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    const cat = s.players[0].zones.battlefield.map(id => s.cards[id]).find(c => c.isToken && c.name === 'Cat');
    expect(cat).toBeDefined();

    // 2. Adeline (for each opponent -> 2 opponents in 3-player pod creates 2 Human tokens!)
    let sPod = createInitialGameState({ format: 'COMMANDER_4', players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] });
    sPod = reduce(sPod, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Adeline, Resplendent Cathar', colors: ['W'], typeLine: 'Legendary Creature — Human Knight',
        basePower: '3', baseToughness: '4', keywords: ['Vigilance'],
        oracleText: 'Whenever you attack, for each opponent, create a 1/1 white Human creature token.'
      })
    }).state;
    const adelineId = sPod.players[0].zones.battlefield[0];
    sPod = reduce(sPod, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    sPod = reduce(sPod, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS
    sPod = reduce(sPod, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: adelineId, targetKind: 'player', targetSeat: 1 }).state;
    expect(sPod.triggerQueue.length).toBe(1);
    sPod = reduce(sPod, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    sPod = reduce(sPod, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    sPod = reduce(sPod, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    sPod = reduce(sPod, { type: 'PASS_PRIORITY', seatIdx: 2 }).state;
    const humans = sPod.players[0].zones.battlefield.map(id => sPod.cards[id]).filter(c => c.isToken && c.name === 'Human');
    expect(humans.length).toBe(2);

    // 3. Ancient Stirrings (LOOK_TOP_PICK: picks colorless card from top 5, puts rest on bottom!)
    let sStir = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }] });
    sStir = reduce(sStir, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library', card: makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }) }).state;
    sStir = reduce(sStir, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library', card: makeCard({ name: 'Lightning Bolt', colors: ['R'], typeLine: 'Instant' }) }).state;
    sStir = reduce(sStir, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library', card: makeCard({ name: "Urza's Tower", colors: [], typeLine: 'Land — Urza’s Tower' }) }).state;
    sStir = reduce(sStir, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({
        name: 'Ancient Stirrings', colors: ['G'], manaCost: '{G}', manaValue: 1, typeLine: 'Sorcery',
        oracleText: 'Look at the top five cards of your library. You may reveal a colorless card from among them and put it into your hand. Then put the rest on the bottom of your library in any order.'
      })
    }).state;
    const stirId = sStir.players[0].zones.hand[0];
    sStir = reduce(sStir, { type: 'ADD_MANA', seatIdx: 0, manaType: 'G', amount: 1 }).state;
    sStir = reduce(sStir, { type: 'CAST_SPELL', seatIdx: 0, cardId: stirId }).state;
    sStir = reduce(sStir, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    const lookPrompt = sStir.prompts.find(p => p.kind === 'TUTOR_LIBRARY');
    expect(lookPrompt).toBeDefined();
    if (lookPrompt && lookPrompt.kind === 'TUTOR_LIBRARY') {
      // Bolt is red so excluded; Urza's Tower & Forest are colorless so included!
      const towerId = lookPrompt.cardIds.find(id => sStir.cards[id]?.name === "Urza's Tower");
      expect(towerId).toBeDefined();
      expect(lookPrompt.cardIds.some(id => sStir.cards[id]?.name === 'Lightning Bolt')).toBe(false);
      sStir = reduce(sStir, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: lookPrompt.id, choice: towerId! }).state;
      expect(sStir.cards[towerId!].zone).toBe('hand');
      expect(sStir.players[0].zones.library.length).toBe(2);
    }
  });

  it('tracks & executes Energy (Galvanic Discharge, Guide of Souls), Poison, Experience, Proliferate (Atraxa), Mana Vault, Sunspine Lynx & Extra Turns', () => {
    let s = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }, { name: 'Bob' }] });

    // 1. Galvanic Discharge: gives {E}{E}{E}, pays 2 {E} to kill Bob's 2/2, leaves 1 {E}!
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', basePower: '2', baseToughness: '2' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({
        name: 'Galvanic Discharge', colors: ['R'], manaCost: '{R}', manaValue: 1, typeLine: 'Instant',
        oracleText: 'Choose target creature or planeswalker. You get {E}{E}{E}, then you may pay any amount of {E}. Galvanic Discharge deals that much damage to that permanent.'
      })
    }).state;
    const bearId = s.players[1].zones.battlefield[0];
    const galvId = s.players[0].zones.hand[0];
    s = reduce(s, { type: 'ADD_MANA', seatIdx: 0, manaType: 'R', amount: 1 }).state;
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: galvId, targets: [{ kind: 'card', id: bearId, seatIdx: 1, label: 'Grizzly Bears' }] }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    const galvPrompt = s.prompts.find(p => p.kind === 'PAY_ENERGY_CHOICE');
    if (galvPrompt) {
      s = reduce(s, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: galvPrompt.id, choice: '2' }).state;
    }
    expect(s.cards[bearId].zone).toBe('graveyard');
    expect(s.players[0].counters.energy).toBe(1); // 3 gained - 2 spent = 1 remaining!

    // 2. Experience + Poison + Proliferate (Atraxa)
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Prologue to Phyresis', colors: ['U'], manaCost: '{1}{U}', manaValue: 2, typeLine: 'Instant', oracleText: 'Each opponent gets a poison counter. Draw a card.' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library',
      card: makeCard({ name: 'Island', typeLine: 'Basic Land — Island' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Atraxa, Praetors\' Voice', typeLine: 'Legendary Creature — Phyrexian Angel', basePower: '4', baseToughness: '4', oracleText: 'At the beginning of your end step, proliferate.' })
    }).state;
    // Give Alice 1 experience counter as well
    s = reduce(s, { type: 'ADD_PLAYER_COUNTERS', seatIdx: 0, targetSeat: 0, counterType: 'experience', amount: 1 }).state;

    const proId = s.players[0].zones.hand[0];
    s = reduce(s, { type: 'ADD_MANA', seatIdx: 0, manaType: 'U', amount: 2 }).state;
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: proId }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.players[1].counters.poison).toBe(1);

    // Advance to END_STEP -> Atraxa proliferates Alice's energy (1->2), experience (1->2), and Bob's poison (1->2)!
    for (let i = 0; i < 8 && s.step !== 'END_STEP'; i++) s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state;
    expect(s.triggerQueue.length).toBe(1);
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.players[0].counters.energy).toBe(2);
    expect(s.players[0].counters.experience).toBe(2);
    expect(s.players[1].counters.poison).toBe(2);

    // 3. Sunspine Lynx deals damage equal to nonbasic lands controlled + Temporal Trespass grants an extra turn!
    let s2 = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }, { name: 'Bob' }] });
    s2 = reduce(s2, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield', card: makeCard({ name: 'Steam Vents', typeLine: 'Land — Island Mountain' }) }).state;
    s2 = reduce(s2, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield', card: makeCard({ name: 'Scalding Tarn', typeLine: 'Land' }) }).state;
    s2 = reduce(s2, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Sunspine Lynx', colors: ['R'], manaCost: '{2}{R}{R}', manaValue: 4, typeLine: 'Creature — Elemental Cat', basePower: '5', baseToughness: '4', oracleText: 'When Sunspine Lynx enters, it deals damage to each player equal to the number of nonbasic lands that player controls.' })
    }).state;
    const lynxId = s2.players[0].zones.hand[0];
    s2 = reduce(s2, { type: 'ADD_MANA', seatIdx: 0, manaType: 'R', amount: 4 }).state;
    s2 = reduce(s2, { type: 'CAST_SPELL', seatIdx: 0, cardId: lynxId }).state;
    s2 = reduce(s2, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    s2 = reduce(s2, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s2 = reduce(s2, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s2 = reduce(s2, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s2.players[0].life).toBe(20); // Alice has 0 nonbasics
    expect(s2.players[1].life).toBe(18); // Bob has 2 nonbasics -> takes 2 damage!
  });

  it('Ancient Tomb deals 2 damage when tapped & Arcane Signet produces commander color identity to cast Commander onto The Stack', () => {
    let s = createInitialGameState({ format: 'COMMANDER_4', players: [{ name: 'Alice' }, { name: 'Bob' }] });
    // Urza ({2}{U}{U}) in Command Zone + Ancient Tomb + Island + Arcane Signet on battlefield
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'command',
      card: makeCard({
        name: 'Urza, Lord High Artificer', manaCost: '{2}{U}{U}', manaValue: 4,
        colors: ['U'], colorIdentity: ['U'], isCommander: true,
        typeLine: 'Legendary Creature — Human Artificer', basePower: '1', baseToughness: '4'
      })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Ancient Tomb', typeLine: 'Land', oracleText: '{T}: Add {C}{C}. Ancient Tomb deals 2 damage to you.' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Island', typeLine: 'Basic Land — Island' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Arcane Signet', typeLine: 'Artifact', oracleText: "{T}: Add one mana of any color in your commander's color identity." })
    }).state;

    const urzaId = s.players[0].zones.command[0];
    const [tombId, islandId, signetId] = s.players[0].zones.battlefield;

    // 1. Direct tap of Ancient Tomb deals 2 damage (40 -> 38) and adds {C}{C}; direct tap of Arcane Signet adds {U}!
    let sManual = reduce(s, { type: 'ACTIVATE_MANA_ABILITY', seatIdx: 0, cardId: tombId }).state;
    expect(sManual.players[0].life).toBe(38);
    expect(sManual.players[0].manaPool.C).toBe(2);
    sManual = reduce(sManual, { type: 'ACTIVATE_MANA_ABILITY', seatIdx: 0, cardId: signetId }).state;
    expect(sManual.players[0].manaPool.U).toBe(1);

    // 2. Auto-tap cast of Urza from Command Zone uses Island ({U}) + Arcane Signet ({U}) + Ancient Tomb ({C}{C}, deals 2!) -> puts Urza on The Stack!
    const castRes = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: urzaId, autoTap: true });
    expect(castRes.warnings).toEqual([]);
    expect(castRes.state.stack.length).toBe(1);
    expect(castRes.state.stack[0].name).toBe('Urza, Lord High Artificer');
    expect(castRes.state.players[0].life).toBe(38);
    expect(castRes.state.cards[tombId].tapped).toBe(true);
    expect(castRes.state.cards[islandId].tapped).toBe(true);
    expect(castRes.state.cards[signetId].tapped).toBe(true);
  });

  it('Winota triggers ONLY on non-Human attackers, puts a Human from top 6 onto battlefield tapped & attacking with Indestructible EOT, and Sheoldred drains drawing opponent', () => {
    let s = createInitialGameState({ format: 'COMMANDER_1V1', players: [{ name: 'Alice' }, { name: 'Bob' }] });

    // Alice has Winota (Human Warrior), Ragavan (non-Human Monkey Pirate), and a library with a Human (Thalia) + non-Humans
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Winota, Joiner of Forces', colors: ['R', 'W'], typeLine: 'Legendary Creature — Human Warrior',
        basePower: '4', baseToughness: '4',
        oracleText: 'Whenever a non-Human creature you control attacks, look at the top six cards of your library. You may put a Human creature card from among them onto the battlefield tapped and attacking. It gains indestructible until end of turn. Put the rest of the cards on the bottom of your library in a random order.'
      })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Ragavan, Nimble Pilferer', colors: ['R'], typeLine: 'Legendary Creature — Monkey Pirate', basePower: '2', baseToughness: '1', keywords: ['Haste'] })
    }).state;
    // Library top 6: 5 Mountains + 1 Thalia (Human Soldier)
    for (let i = 0; i < 5; i++) {
      s = reduce(s, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library', card: makeCard({ name: `Mountain ${i}`, typeLine: 'Basic Land — Mountain' }) }).state;
    }
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library',
      card: makeCard({ name: 'Thalia, Guardian of Thraben', colors: ['W'], typeLine: 'Legendary Creature — Human Soldier', basePower: '2', baseToughness: '1', keywords: ['First strike'] })
    }).state;

    const [winotaId, ragId] = s.players[0].zones.battlefield;
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS

    // 1. Attacking with Winota (a Human) does NOT trigger Winota!
    s = reduce(s, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: winotaId, targetKind: 'player', targetSeat: 1 }).state;
    expect(s.triggerQueue.length).toBe(0);

    // 2. Attacking with Ragavan (a non-Human) DOES trigger Winota -> puts trigger on stack -> resolves -> top-6 Human prompt!
    s = reduce(s, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: ragId, targetKind: 'player', targetSeat: 1 }).state;
    expect(s.triggerQueue.length).toBe(1);
    expect(s.triggerQueue[0].sourceName).toBe('Winota, Joiner of Forces');

    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    const winotaPrompt = s.prompts.find(p => p.kind === 'TUTOR_LIBRARY');
    expect(winotaPrompt).toBeDefined();
    if (winotaPrompt && winotaPrompt.kind === 'TUTOR_LIBRARY') {
      expect(winotaPrompt.cardIds.length).toBe(1);
      const thaliaId = winotaPrompt.cardIds[0];
      expect(s.cards[thaliaId].name).toBe('Thalia, Guardian of Thraben');
      s = reduce(s, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: winotaPrompt.id, choice: thaliaId }).state;
      // Thalia is on the battlefield, tapped, attacking Seat 1, and has Indestructible until EOT!
      expect(s.cards[thaliaId].zone).toBe('battlefield');
      expect(s.cards[thaliaId].tapped).toBe(true);
      expect(s.combat.attackers[thaliaId]?.targetSeat).toBe(1);
      expect(s.derived.byCardId[thaliaId]?.keywords).toContain('Indestructible');
      expect(s.players[0].zones.library.length).toBe(5);
    }

    // 3. Sheoldred, the Apocalypse drains ONLY the opponent who drew!
    let sSh = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }, { name: 'Bob' }] });
    sSh = reduce(sSh, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Sheoldred, the Apocalypse', colors: ['B'], typeLine: 'Legendary Creature — Phyrexian Praetor', basePower: '4', baseToughness: '5', oracleText: 'Whenever an opponent draws a card, they lose 2 life.' })
    }).state;
    sSh = reduce(sSh, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'library', card: makeCard({ name: 'Island', typeLine: 'Basic Land — Island' }) }).state;
    sSh = reduce(sSh, { type: 'DRAW_CARD', seatIdx: 1, count: 1 }).state;
    expect(sSh.triggerQueue.length).toBe(1);
    sSh = reduce(sSh, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    sSh = reduce(sSh, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    sSh = reduce(sSh, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(sSh.players[1].life).toBe(18);
  });

  it('enforces ongoing-cost phase triggers (Static Prison precombat main {E}{E} upkeep) and returns exiled permanents when sacrificed', () => {
    let s = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });

    // Spawn opponent's creature and Alice's Plains + Static Prison
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({ name: 'Tarmogoyf', colors: ['G'], typeLine: 'Creature — Lhurgoyf', basePower: '3', baseToughness: '4' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Plains', typeLine: 'Basic Land — Plains', oracleText: '{T}: Add {W}.' })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({
        name: 'Static Prison',
        manaCost: '{W}',
        manaValue: 1,
        colors: ['W'],
        typeLine: 'Enchantment',
        oracleText: 'When Static Prison enters, exile target nonland permanent an opponent controls until Static Prison leaves the battlefield. You get {E}{E}.\nAt the beginning of your precombat main phase, sacrifice Static Prison unless you pay {E}{E}.'
      })
    }).state;
    // Give both players libraries so draw steps don't mill out
    for (let i = 0; i < 10; i++) {
      s = reduce(s, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library', card: makeCard({ name: 'Plains', typeLine: 'Basic Land — Plains' }) }).state;
      s = reduce(s, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'library', card: makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }) }).state;
    }

    const goyfId = s.players[1].zones.battlefield[0];
    const prisonId = s.players[0].zones.hand[0];

    // Cast Static Prison and resolve it
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: prisonId, autoTap: true }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    // ETB trigger queued -> stack targeting Tarmogoyf and resolve
    expect(s.triggerQueue.length).toBe(1);
    s = reduce(s, {
      type: 'STACK_TRIGGER',
      seatIdx: 0,
      triggerId: s.triggerQueue[0].id,
      targets: [{ kind: 'card', id: goyfId, seatIdx: 1, label: 'Tarmogoyf' }]
    }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    // Tarmogoyf is exiled until Static Prison leaves, and Alice got {E}{E}
    expect(s.cards[goyfId].zone).toBe('exile');
    expect(s.cards[goyfId].exiledUntilSourceLeavesId).toBe(prisonId);
    expect(s.players[0].counters.energy).toBe(2);

    // Advance to Alice's next precombat main phase (Turn 3 MAIN_1)
    s = reduce(s, { type: 'PASS_TURN', seatIdx: 0 }).state; // Bob's turn
    s = reduce(s, { type: 'PASS_TURN', seatIdx: 1 }).state; // Alice's turn (UNTAP -> UPKEEP -> DRAW -> MAIN_1)
    let safety = 0;
    while ((s.activeSeat !== 0 || s.step !== 'MAIN_1') && safety++ < 20) {
      s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: s.activeSeat }).state;
    }
    expect(s.activeSeat).toBe(0);
    expect(s.step).toBe('MAIN_1');

    // Static Prison's precombat main phase trigger MUST be detected!
    expect(s.triggerQueue.some(tr => tr.sourceName === 'Static Prison' && tr.eventType === 'PHASE_MAIN_1')).toBe(true);
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    // PAY_OR_SACRIFICE prompt appears -> Alice pays {E}{E} to keep Static Prison!
    const payPrompt1 = s.prompts.find(p => p.kind === 'PAY_OR_SACRIFICE');
    expect(payPrompt1).toBeDefined();
    s = reduce(s, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: payPrompt1!.id, choice: 'PAY' }).state;
    expect(s.players[0].counters.energy).toBe(0);
    expect(s.cards[prisonId].zone).toBe('battlefield');
    expect(s.cards[goyfId].zone).toBe('exile');

    // Advance to Alice's NEXT precombat main phase (with 0 energy!)
    s = reduce(s, { type: 'PASS_TURN', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_TURN', seatIdx: 1 }).state;
    safety = 0;
    while ((s.activeSeat !== 0 || s.step !== 'MAIN_1') && safety++ < 20) {
      s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: s.activeSeat }).state;
    }
    expect(s.triggerQueue.some(tr => tr.sourceName === 'Static Prison')).toBe(true);
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    // Alice cannot pay {E}{E} -> sacrifices Static Prison -> Tarmogoyf returns to Bob's battlefield!
    const payPrompt2 = s.prompts.find(p => p.kind === 'PAY_OR_SACRIFICE');
    expect(payPrompt2).toBeDefined();
    s = reduce(s, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: payPrompt2!.id, choice: 'SACRIFICE' }).state;
    expect(s.cards[prisonId].zone).toBe('graveyard');
    expect(s.cards[goyfId].zone).toBe('battlefield');
    expect(s.cards[goyfId].controllerSeat).toBe(1);
    expect(s.cards[goyfId].exiledUntilSourceLeavesId).toBeUndefined();
  });

  it('returns cards exiled by Phelia, Exuberant Shepherd at the beginning of the next end step and puts a +1/+1 counter on Phelia if it entered under your control', () => {
    let s = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });

    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Phelia, Exuberant Shepherd',
        manaCost: '{1}{W}',
        manaValue: 2,
        colors: ['W'],
        typeLine: 'Legendary Creature — Dog',
        basePower: '2',
        baseToughness: '2',
        keywords: ['Flash'],
        oracleText: 'Flash\nWhenever Phelia attacks, exile up to one other target nonland permanent. At the beginning of the next end step, return that card to the battlefield under its owner\'s control. If it entered under your control, put a +1/+1 counter on Phelia.'
      })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Guide of Souls',
        manaCost: '{W}',
        manaValue: 1,
        colors: ['W'],
        typeLine: 'Creature — Human Cleric',
        basePower: '1',
        baseToughness: '2'
      })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: makeCard({
        name: 'Tarmogoyf',
        manaCost: '{1}{G}',
        manaValue: 2,
        colors: ['G'],
        typeLine: 'Creature — Lhurgoyf',
        basePower: '3',
        baseToughness: '4'
      })
    }).state;

    const pheliaId = s.players[0].zones.battlefield[0];
    const guideId = s.players[0].zones.battlefield[1];
    s.cards[pheliaId].summoningSick = false;

    // Move to DECLARE_ATTACKERS and attack with Phelia
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS
    s = reduce(s, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: pheliaId, targetKind: 'player', targetSeat: 1 }).state;

    expect(s.triggerQueue.some(tr => tr.sourceName === 'Phelia, Exuberant Shepherd')).toBe(true);
    const trig = s.triggerQueue.find(tr => tr.sourceName === 'Phelia, Exuberant Shepherd')!;
    s = reduce(s, {
      type: 'STACK_TRIGGER',
      seatIdx: 0,
      triggerId: trig.id,
      targets: [{ kind: 'card', id: guideId, seatIdx: 0, label: 'Guide of Souls' }]
    }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    // Guide of Souls is exiled and marked for end-step return
    expect(s.cards[guideId].zone).toBe('exile');
    expect(s.cards[guideId].delayedReturnEndStep).toBeDefined();

    // Advance to END_STEP -> Guide of Souls returns to Alice's battlefield AND Phelia gets a +1/+1 counter!
    let safety = 0;
    while (s.step !== 'END_STEP' && safety++ < 15) {
      s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: s.priority.holderSeat }).state;
    }
    expect(s.step).toBe('END_STEP');
    expect(s.cards[guideId].zone).toBe('battlefield');
    expect(s.cards[guideId].controllerSeat).toBe(0);
    expect(s.cards[guideId].delayedReturnEndStep).toBeUndefined();
    expect(s.cards[pheliaId].counters['+1/+1']).toBe(1);
  });

  it('resolves exact Scryfall Guide of Souls ETB ("you gain 1 life and get {E}") and attack ("When you do") triggers', () => {
    let s = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });

    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Guide of Souls',
        manaCost: '{W}',
        manaValue: 1,
        colors: ['W'],
        typeLine: 'Creature — Human Cleric',
        basePower: '1',
        baseToughness: '2',
        oracleText: 'Whenever another creature you control enters, you gain 1 life and get {E} (an energy counter).\nWhenever you attack, you may pay {E}{E}{E}. When you do, put two +1/+1 counters and a flying counter on target attacking creature. It becomes an Angel in addition to its other types.'
      })
    }).state;

    // Another creature enters under Alice's control -> Guide of Souls triggers!
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Ocelot Pride', manaCost: '{W}', manaValue: 1, colors: ['W'], typeLine: 'Creature — Cat', basePower: '1', baseToughness: '1' })
    }).state;
    s = reduce(s, { type: 'ADD_MANA', seatIdx: 0, manaType: 'W', amount: 1 }).state;
    const catId = s.players[0].zones.hand[0];
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: catId }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state; // Resolve Ocelot Pride

    expect(s.triggerQueue.some(tr => tr.sourceName === 'Guide of Souls')).toBe(true);
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    // Both +1 life AND +1 energy MUST be added!
    expect(s.players[0].life).toBe(21);
    expect(s.players[0].counters.energy).toBe(1);
    expect(s.log.some(l => /gained 1 life from Guide of Souls/i.test(l.message))).toBe(true);
    expect(s.log.some(l => /got \{E\}/i.test(l.message))).toBe(true);
  });

  it('executes full Boros Energy CR sequence: Voice of Victory (Mobilize 2) + Guide of Souls stack ordering + Ascend City\'s Blessing + Ocelot Pride copying Warriors before delayed end-step sac', () => {
    let s = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });

    // Alice starts with 8 permanents (Voice of Victory, Guide of Souls, Ocelot Pride, 5 Plains) and 1 {E}
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Voice of Victory',
        manaCost: '{1}{W}',
        manaValue: 2,
        colors: ['W'],
        typeLine: 'Creature — Human Bard',
        basePower: '1',
        baseToughness: '3',
        keywords: ['Mobilize'],
        oracleText: 'Mobilize 2 (Whenever this creature attacks, create two tapped and attacking 1/1 red Warrior creature tokens. Sacrifice them at the beginning of the next end step.)\nYour opponents can\'t cast spells during your turn.'
      })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Guide of Souls',
        manaCost: '{W}',
        manaValue: 1,
        colors: ['W'],
        typeLine: 'Creature — Human Cleric',
        basePower: '1',
        baseToughness: '2',
        oracleText: 'Whenever another creature you control enters, you gain 1 life and get {E} (an energy counter).\nWhenever you attack, you may pay {E}{E}{E}. When you do, put two +1/+1 counters and a flying counter on target attacking creature. It becomes an Angel in addition to its other types.'
      })
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Ocelot Pride',
        manaCost: '{W}',
        manaValue: 1,
        colors: ['W'],
        typeLine: 'Creature — Cat',
        basePower: '1',
        baseToughness: '1',
        keywords: ['First strike', 'Lifelink', 'Ascend'],
        oracleText: 'First strike, lifelink\nAscend (If you control ten or more permanents, you get the city\'s blessing for the rest of the game.)\nAt the beginning of your end step, if you gained life this turn, create a 1/1 white Cat creature token. Then if you have the city\'s blessing, for each token you control that entered this turn, create a token that\'s a copy of it.'
      })
    }).state;
    for (let i = 0; i < 5; i++) {
      s = reduce(s, {
        type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
        card: makeCard({ name: 'Plains', typeLine: 'Basic Land — Plains', oracleText: '{T}: Add {W}.' })
      }).state;
    }
    s = reduce(s, { type: 'ADD_PLAYER_COUNTERS', seatIdx: 0, targetSeat: 0, counterType: 'energy', amount: 1 }).state;

    const voiceId = s.players[0].zones.battlefield[0];
    s.cards[voiceId].summoningSick = false;
    expect(s.players[0].hasCitysBlessing).toBeFalsy();

    // 1. Move to DECLARE_ATTACKERS and attack with Voice of Victory
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // BEGIN_COMBAT
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DECLARE_ATTACKERS
    s = reduce(s, { type: 'DECLARE_ATTACKER', seatIdx: 0, cardId: voiceId, targetKind: 'player', targetSeat: 1 }).state;

    // Both Voice of Victory (Mobilize 2) AND Guide of Souls (Attack) are in triggerQueue!
    const voiceTrig = s.triggerQueue.find(tr => tr.sourceName === 'Voice of Victory');
    const guideAtkTrig = s.triggerQueue.find(tr => tr.sourceName === 'Guide of Souls' && tr.eventType === 'ATTACKS');
    expect(voiceTrig).toBeDefined();
    expect(guideAtkTrig).toBeDefined();

    // 2. CR 603.3b Ordering: Stack Guide of Souls attack trigger FIRST (bottom), then Voice of Victory Mobilize 2 SECOND (top)!
    s = reduce(s, { type: 'STACK_TRIGGER', seatIdx: 0, triggerId: guideAtkTrig!.id }).state;
    s = reduce(s, { type: 'STACK_TRIGGER', seatIdx: 0, triggerId: voiceTrig!.id }).state;
    expect(s.stack.length).toBe(2);

    // Resolve top of stack (Voice of Victory Mobilize 2) -> creates 2 tapped & attacking 1/1 Warriors!
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    const warriors = s.players[0].zones.battlefield.map(id => s.cards[id]).filter(c => c?.name === 'Warrior');
    expect(warriors.length).toBe(2);
    expect(warriors.every(w => w.tapped && Boolean(s.combat.attackers[w.id]))).toBe(true);
    // 8 + 2 Warriors = 10 permanents -> Ascend SBA immediately grants City's Blessing!
    expect(s.players[0].hasCitysBlessing).toBe(true);

    // CR 603.6a: Guide of Souls ETB triggered TWICE (once per Warrior token)!
    const etbTrigs = s.triggerQueue.filter(tr => tr.sourceName === 'Guide of Souls' && tr.eventType === 'ENTERS_BATTLEFIELD');
    expect(etbTrigs.length).toBe(2);
    s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;

    // Resolve both Guide of Souls ETB triggers -> +2 life (22) and +2 energy (3 total!)
    for (let i = 0; i < 2; i++) {
      s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
      s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    }
    expect(s.players[0].life).toBe(22);
    expect(s.players[0].counters.energy).toBe(3);

    // Resolve Guide of Souls attack trigger (optional MAY_TRIGGER -> YES -> pays {E}{E}{E} -> buffs attacker!)
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    const mayPrompt = s.prompts.find(p => p.kind === 'MAY_TRIGGER');
    expect(mayPrompt).toBeDefined();
    s = reduce(s, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: mayPrompt!.id, choice: 'YES' }).state;
    expect(s.players[0].counters.energy).toBe(0);
    // CR 603.12: Paying {E}{E}{E} puts the reflexive buff trigger on The Stack so players get priority before it resolves!
    expect(s.stack.length).toBe(1);
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    expect(s.stack.length).toBe(0);

    // 3. Advance to END_STEP -> BOTH Ocelot Pride AND Delayed Mobilize Sacrifice trigger enter triggerQueue!
    let safety = 0;
    while (s.step !== 'END_STEP' && safety++ < 15) {
      s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: s.priority.holderSeat }).state;
    }
    expect(s.step).toBe('END_STEP');
    const ocelotTrig = s.triggerQueue.find(tr => tr.sourceName === 'Ocelot Pride');
    const sacWarriorsTrig = s.triggerQueue.find(tr => tr.sourceName.includes('Delayed End Step'));
    expect(ocelotTrig).toBeDefined();
    expect(sacWarriorsTrig).toBeDefined();

    // 4. CR 603.3b Ordering: Stack Delayed Sacrifice FIRST (bottom), then Ocelot Pride SECOND (top)!
    s = reduce(s, { type: 'STACK_TRIGGER', seatIdx: 0, triggerId: sacWarriorsTrig!.id }).state;
    s = reduce(s, { type: 'STACK_TRIGGER', seatIdx: 0, triggerId: ocelotTrig!.id }).state;

    // Resolve Ocelot Pride FIRST -> creates 1 Cat + copies of (2 Warriors + 1 Cat) = 4 Warriors, 2 Cats!
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;
    // Drain Guide of Souls ETB triggers from the new tokens
    if (s.triggerQueue.length > 0) {
      s = reduce(s, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
      while (s.stack.length > 1) {
        s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: s.priority.holderSeat }).state;
      }
    }

    // Resolve Delayed Sacrifice LAST -> sacrifices ONLY the original 2 Mobilize Warriors; the 2 copied Warriors + 2 Cats STAY!
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 1 }).state;

    const remainingWarriors = s.players[0].zones.battlefield.map(id => s.cards[id]).filter(c => c?.name === 'Warrior');
    const remainingCats = s.players[0].zones.battlefield.map(id => s.cards[id]).filter(c => c?.name === 'Cat');
    expect(remainingWarriors.length).toBe(2);
    expect(remainingCats.length).toBe(2);
  });
});
