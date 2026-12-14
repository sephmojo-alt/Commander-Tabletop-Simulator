import { describe, expect, it } from 'vitest';
import { createInitialGameState, reduce } from '../src/index.js';

const baseCard = {
  manaCost: '{1}{G}',
  manaValue: 2,
  colors: ['G' as const],
  colorIdentity: ['G' as const],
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
  faceDownKind: '' as const,
  counters: {},
  damage: 0,
  attachedTo: null,
  noUntap: false,
  ptMod: ''
};

describe('Pipeline 1 (CR 614 Replacements) & Pipeline 3 (CR 704 Iterative SBAs)', () => {
  it('CR 616.1: Hardened Scales + Doubling Season prompts player to order replacements (4 vs 3 counters)', () => {
    let s = createInitialGameState({ format: 'MODERN' });
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: { ...baseCard, name: 'Grizzly Bears', typeLine: 'Creature — Bear', basePower: '2', baseToughness: '2', oracleText: '' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: {
        ...baseCard,
        name: 'Hardened Scales',
        typeLine: 'Enchantment',
        oracleText: 'If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.'
      }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: {
        ...baseCard,
        name: 'Doubling Season',
        typeLine: 'Enchantment',
        oracleText: 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.\nIf an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.'
      }
    }).state;

    const bearId = s.players[0].zones.battlefield[0];
    const prompted = reduce(s, { type: 'ADD_COUNTERS', seatIdx: 0, cardId: bearId, counterType: '+1/+1', amount: 1 }).state;
    expect(prompted.prompts.length).toBe(1);
    expect(prompted.prompts[0].kind).toBe('REPLACEMENT_CHOICE');

    const prompt = prompted.prompts[0];
    if (prompt.kind !== 'REPLACEMENT_CHOICE') throw new Error('Expected REPLACEMENT_CHOICE');
    const scalesId = prompt.candidateEffectIds.find(id => id.includes('scales'))!;
    const seasonId = prompt.candidateEffectIds.find(id => id.includes('ctr2x'))!;

    // Branch A: Choose Hardened Scales first -> (1 + 1) * 2 = 4 counters!
    const sA = reduce(prompted, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: prompt.id, choice: scalesId }).state;
    expect(sA.cards[bearId].counters['+1/+1']).toBe(4);
    expect(sA.derived.byCardId[bearId].power).toBe(6);

    // Branch B: Choose Doubling Season first -> (1 * 2) + 1 = 3 counters!
    const sB = reduce(prompted, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: prompt.id, choice: seasonId }).state;
    expect(sB.cards[bearId].counters['+1/+1']).toBe(3);
    expect(sB.derived.byCardId[bearId].power).toBe(5);
  });

  it('CR 614 Rest in Peace exiles creatures dying to SBA lethal damage & prevents Blood Artist DIES trigger', () => {
    let s = createInitialGameState({ format: 'MODERN' });
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: {
        ...baseCard,
        name: 'Rest in Peace',
        typeLine: 'Enchantment',
        oracleText: 'If a card or token would be put into a graveyard from anywhere, exile it instead.'
      }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: {
        ...baseCard,
        name: 'Blood Artist',
        typeLine: 'Creature — Vampire',
        basePower: '0',
        baseToughness: '1',
        oracleText: 'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.'
      }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 1,
      targetSeat: 1,
      zone: 'battlefield',
      card: { ...baseCard, name: 'Grizzly Bears', typeLine: 'Creature — Bear', basePower: '2', baseToughness: '2', oracleText: '' }
    }).state;

    const bearId = s.players[1].zones.battlefield[0];
    s = reduce(s, {
      type: 'DEAL_DAMAGE',
      seatIdx: 0,
      sourceSeat: 0,
      targetKind: 'card',
      targetCardId: bearId,
      amount: 2
    }).state;

    expect(s.players[1].zones.battlefield).not.toContain(bearId);
    expect(s.players[1].zones.graveyard).not.toContain(bearId);
    expect(s.players[1].zones.exile).toContain(bearId);
    // Because Rest in Peace replaced graveyard with exile, creature did NOT die -> 0 Blood Artist triggers!
    expect(s.triggerQueue.length).toBe(0);
  });

  it('CR 704 Iterative SBA Loop: counter annihilation, Legend Rule prompt, 0-toughness vs Indestructible, unattached Aura', () => {
    let s = createInitialGameState({ format: 'MODERN' });
    // 1. Indestructible 3/3 survives 5 damage, dies to 3 -1/-1 counters (0 toughness)!
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: { ...baseCard, name: 'Darksteel Myr', typeLine: 'Artifact Creature — Myr', basePower: '3', baseToughness: '3', keywords: ['Indestructible'], oracleText: 'Indestructible' }
    }).state;
    const myrId = s.players[0].zones.battlefield[0];
    s = reduce(s, { type: 'DEAL_DAMAGE', seatIdx: 1, sourceSeat: 1, targetKind: 'card', targetCardId: myrId, amount: 5 }).state;
    expect(s.cards[myrId].zone).toBe('battlefield'); // Survived lethal damage!

    // Counter annihilation: +2 (+1/+1) and +1 (-1/-1) -> cancels 1 pair leaving 1 (+1/+1)
    s = reduce(s, { type: 'ADD_COUNTERS', seatIdx: 0, cardId: myrId, counterType: '+1/+1', amount: 2 }).state;
    s = reduce(s, { type: 'ADD_COUNTERS', seatIdx: 0, cardId: myrId, counterType: '-1/-1', amount: 1 }).state;
    expect(s.cards[myrId].counters['+1/+1']).toBe(1);
    expect(s.cards[myrId].counters['-1/-1']).toBeUndefined();

    // Attach an Aura to Myr, then reduce toughness to 0 -> Myr dies AND unattached Aura dies in next SBA loop iteration!
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: { ...baseCard, name: 'Rancor', typeLine: 'Enchantment — Aura', oracleText: 'Enchanted creature gets +2/+0 and has trample.', attachedTo: myrId }
    }).state;
    const auraId = s.players[0].zones.battlefield[1];
    s = reduce(s, { type: 'ADD_COUNTERS', seatIdx: 0, cardId: myrId, counterType: '-1/-1', amount: 4 }).state;
    expect(s.cards[myrId].zone).toBe('graveyard');
    expect(s.cards[auraId].zone).toBe('graveyard');

    // 2. Legend Rule prompt when controlling 2 Ragavans
    const ragavan = { ...baseCard, name: 'Ragavan, Nimble Pilferer', typeLine: 'Legendary Creature — Monkey Pirate', basePower: '2', baseToughness: '1', oracleText: '' };
    s = reduce(s, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield', card: ragavan }).state;
    s = reduce(s, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield', card: ragavan }).state;
    const legPrompt = s.prompts.find(p => p.kind === 'LEGEND_RULE');
    expect(legPrompt).toBeDefined();
    if (legPrompt && legPrompt.kind === 'LEGEND_RULE') {
      const keepId = legPrompt.cardIds[1];
      const dropId = legPrompt.cardIds[0];
      s = reduce(s, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: legPrompt.id, choice: keepId }).state;
      expect(s.cards[keepId].zone).toBe('battlefield');
      expect(s.cards[dropId].zone).toBe('graveyard');
    }
  });

  it('CR 614 Doubling Season doubles tokens & Gisela doubles damage to opponents', () => {
    let s = createInitialGameState({ format: 'COMMANDER_1V1' });
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: {
        ...baseCard,
        name: 'Doubling Season',
        typeLine: 'Enchantment',
        oracleText: 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.'
      }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: {
        ...baseCard,
        name: 'Gisela, Blade of Goldnight',
        typeLine: 'Legendary Creature — Angel',
        basePower: '5',
        baseToughness: '5',
        oracleText: 'If a source would deal damage to an opponent or a permanent an opponent controls, that source deals double that damage to that player or permanent instead.\nIf a source would deal damage to you or a permanent you control, prevent half that damage, rounded up.'
      }
    }).state;

    s = reduce(s, { type: 'CREATE_TOKEN', seatIdx: 0, name: 'Soldier 1/1', typeLine: 'Token Creature — Soldier', power: '1', toughness: '1', count: 2 }).state;
    const soldiers = s.players[0].zones.battlefield.filter(id => s.cards[id].name === 'Soldier 1/1');
    expect(soldiers.length).toBe(4);

    // 3 damage to Seat 1 (opponent of Gisela) -> doubled to 6!
    s = reduce(s, { type: 'DEAL_DAMAGE', seatIdx: 0, sourceSeat: 0, targetKind: 'player', targetSeat: 1, amount: 3 }).state;
    expect(s.players[1].life).toBe(24);

    // 5 damage to Seat 0 (controller of Gisela) -> prevent ceil(5/2)=3 -> takes 2!
    s = reduce(s, { type: 'DEAL_DAMAGE', seatIdx: 1, sourceSeat: 1, targetKind: 'player', targetSeat: 0, amount: 5 }).state;
    expect(s.players[0].life).toBe(28);
  });
});
