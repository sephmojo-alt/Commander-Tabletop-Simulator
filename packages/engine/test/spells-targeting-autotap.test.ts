import { describe, expect, it } from 'vitest';
import {
  createInitialGameState,
  decideNextAiAction,
  getLegalTargetsForCard,
  getPlayableHandCardIds,
  reduce
} from '../src/index.js';

const base = {
  manaCost: '',
  manaValue: 0,
  colors: [] as Array<'W' | 'U' | 'B' | 'R' | 'G'>,
  colorIdentity: [] as Array<'W' | 'U' | 'B' | 'R' | 'G'>,
  basePower: '',
  baseToughness: '',
  baseLoyalty: '',
  keywords: [] as string[],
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

describe('Automated Spell Execution, Cast-Time Targeting, Auto-Tapper & AI Removal', () => {
  it('auto-taps Mountain to cast Lightning Bolt, deals 3 damage on resolve, and kills 3/3 via CR 704 SBA', () => {
    let s = createInitialGameState({ format: 'MODERN' });
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: { ...base, name: 'Mountain', typeLine: 'Basic Land — Mountain', oracleText: '' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: { ...base, name: 'Lightning Bolt', manaCost: '{R}', manaValue: 1, typeLine: 'Instant', colors: ['R'], oracleText: 'Lightning Bolt deals 3 damage to any target.' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: { ...base, name: 'Centaur Courser', typeLine: 'Creature — Centaur', basePower: '3', baseToughness: '3', oracleText: '' }
    }).state;

    const mtnId = s.players[0].zones.battlefield[0];
    const boltId = s.players[0].zones.hand[0];
    const centaurId = s.players[1].zones.battlefield[0];

    expect(getPlayableHandCardIds(s, 0)).toContain(boltId);
    const { requiresTarget, targets } = getLegalTargetsForCard(s, 0, boltId);
    expect(requiresTarget).toBe(true);
    const centaurTarget = targets.find(t => t.kind === 'card' && t.id === centaurId)!;
    expect(centaurTarget).toBeDefined();

    // Auto-tap cast!
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: boltId, targets: [centaurTarget], autoTap: true }).state;
    expect(s.cards[mtnId].tapped).toBe(true);
    expect(s.stack.length).toBe(1);

    // Resolve Bolt -> 3 damage -> SBA kills Centaur Courser!
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(s.cards[boltId].zone).toBe('graveyard');
    expect(s.cards[centaurId].zone).toBe('graveyard');
  });

  it('auto-taps 2 Islands to Counterspell a spell on The Stack', () => {
    let s = createInitialGameState({ format: 'MODERN' });
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: { ...base, name: 'Serra Angel', manaCost: '{3}{W}{W}', manaValue: 5, typeLine: 'Creature — Angel', basePower: '4', baseToughness: '4', oracleText: 'Flying, vigilance' }
    }).state;
    for (let i = 0; i < 2; i++) {
      s = reduce(s, {
        type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
        card: { ...base, name: 'Island', typeLine: 'Basic Land — Island', oracleText: '' }
      }).state;
    }
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'hand',
      card: { ...base, name: 'Counterspell', manaCost: '{U}{U}', manaValue: 2, typeLine: 'Instant', colors: ['U'], oracleText: 'Counter target spell.' }
    }).state;

    const serraId = s.players[0].zones.hand[0];
    const csId = s.players[1].zones.hand[0];

    // Seat 0 casts Serra Angel, passes priority to Seat 1
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: serraId, payMana: false }).state;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    expect(s.priority.holderSeat).toBe(1);

    // Seat 1 sees Counterspell playable & Serra Angel as legal stack target
    expect(getPlayableHandCardIds(s, 1)).toContain(csId);
    const { targets } = getLegalTargetsForCard(s, 1, csId);
    expect(targets.length).toBe(1);
    expect(targets[0].kind).toBe('stack');

    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 1, cardId: csId, targets: [targets[0]], autoTap: true }).state;
    expect(s.stack.length).toBe(2);
    expect(s.players[1].zones.battlefield.every(id => s.cards[id].tapped)).toBe(true);

    // Resolve Counterspell -> Serra Angel is countered to Seat 0's graveyard!
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 1 }).state;
    expect(s.stack.length).toBe(0);
    expect(s.cards[serraId].zone).toBe('graveyard');
    expect(s.cards[csId].zone).toBe('graveyard');
  });

  it('handles Swords to Plowshares (exile + life gain), Hexproof filtering, Wrath of God vs Indestructible, Giant Growth EOT, and Cultivate', () => {
    let s = createInitialGameState({ format: 'MODERN' });
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: { ...base, name: 'Slippery Bogle', typeLine: 'Creature — Beast', basePower: '1', baseToughness: '1', keywords: ['Hexproof'], oracleText: 'Hexproof' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: { ...base, name: 'Serra Angel', typeLine: 'Creature — Angel', basePower: '4', baseToughness: '4', oracleText: 'Flying' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: { ...base, name: 'Darksteel Myr', typeLine: 'Artifact Creature — Myr', basePower: '0', baseToughness: '1', keywords: ['Indestructible'], oracleText: 'Indestructible' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: { ...base, name: 'Swords to Plowshares', manaCost: '{W}', manaValue: 1, typeLine: 'Instant', colors: ['W'], oracleText: 'Exile target creature. Its controller gains life equal to its power.' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: { ...base, name: 'Wrath of God', manaCost: '{2}{W}{W}', manaValue: 4, typeLine: 'Sorcery', colors: ['W'], oracleText: 'Destroy all creatures. They can\'t be regenerated.' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: { ...base, name: 'Giant Growth', manaCost: '{G}', manaValue: 1, typeLine: 'Instant', colors: ['G'], oracleText: 'Target creature gets +3/+3 until end of turn.' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: { ...base, name: 'Cultivate', manaCost: '{2}{G}', manaValue: 3, typeLine: 'Sorcery', colors: ['G'], oracleText: 'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.' }
    }).state;
    for (let i = 0; i < 2; i++) {
      s = reduce(s, {
        type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'library',
        card: { ...base, name: 'Forest', typeLine: 'Basic Land — Forest', oracleText: '' }
      }).state;
    }

    const [bogleId, serraId, myrId] = s.players[1].zones.battlefield;
    const [stpId, wrathId, growthId, cultId] = s.players[0].zones.hand;

    // Hexproof Bogle is NOT a legal target for Seat 0's Swords to Plowshares!
    const stpTargets = getLegalTargetsForCard(s, 0, stpId).targets;
    expect(stpTargets.some(t => t.id === bogleId)).toBe(false);
    const serraTgt = stpTargets.find(t => t.id === serraId)!;
    expect(serraTgt).toBeDefined();

    // Cast & resolve Swords to Plowshares -> Serra Angel exiled & Seat 1 gains 4 life (20 -> 24)
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: stpId, targets: [serraTgt] }).state;
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(s.cards[serraId].zone).toBe('exile');
    expect(s.players[1].life).toBe(24);

    // Cast & resolve Wrath of God -> destroys Bogle (Hexproof doesn't stop wipes!), Darksteel Myr survives!
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: wrathId }).state;
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(s.cards[bogleId].zone).toBe('graveyard');
    expect(s.cards[myrId].zone).toBe('battlefield');

    // Cast & resolve Giant Growth on Darksteel Myr -> becomes 3/4 EOT, clears on Pass Turn!
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: growthId, targets: [{ kind: 'card', id: myrId, seatIdx: 1, label: 'Darksteel Myr' }] }).state;
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(s.derived.byCardId[myrId].power).toBe(3);
    expect(s.derived.byCardId[myrId].toughness).toBe(4);

    // Cast & resolve Cultivate -> 1 Forest tapped on BF + 1 Forest in hand!
    const handBeforeCult = s.players[0].zones.hand.length;
    s = reduce(s, { type: 'CAST_SPELL', seatIdx: 0, cardId: cultId }).state;
    s = reduce(s, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(s.players[0].zones.battlefield.length).toBe(1);
    expect(s.cards[s.players[0].zones.battlefield[0]].tapped).toBe(true);
    expect(s.players[0].zones.hand.length).toBe(handBeforeCult); // -1 Cultivate +1 Forest

    // Pass Turn clears Giant Growth EOT buff
    s = reduce(s, { type: 'PASS_TURN', seatIdx: 0 }).state;
    expect(s.derived.byCardId[myrId].power).toBe(0);
    expect(s.derived.byCardId[myrId].toughness).toBe(1);
  });

  it('AI opponent auto-taps mana and casts Lightning Bolt targeting the human player creature', () => {
    let s = createInitialGameState({
      format: 'MODERN',
      players: [
        { name: 'AI Burn', isAI: true },
        { name: 'Human', isAI: false }
      ]
    });
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: { ...base, name: 'Mountain', typeLine: 'Basic Land — Mountain', oracleText: '' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: { ...base, name: 'Lightning Bolt', manaCost: '{R}', manaValue: 1, typeLine: 'Instant', colors: ['R'], oracleText: 'Lightning Bolt deals 3 damage to any target.' }
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: { ...base, name: 'Grizzly Bears', typeLine: 'Creature — Bear', basePower: '2', baseToughness: '2', oracleText: '' }
    }).state;

    const boltId = s.players[0].zones.hand[0];
    const bearId = s.players[1].zones.battlefield[0];
    const aiAct = decideNextAiAction(s, 0);
    expect(aiAct?.type).toBe('CAST_SPELL');
    if (aiAct && aiAct.type === 'CAST_SPELL') {
      expect(aiAct.cardId).toBe(boltId);
      expect(aiAct.autoTap).toBe(true);
      expect(aiAct.targets?.[0]?.id).toBe(bearId);
    }
  });
});
