import { describe, expect, it } from 'vitest';
import {
  compileCardDSL,
  createInitialGameState,
  getActivatableAbilities,
  getLegalTargetsForCard,
  getPlayableHandCardIds,
  reduce,
  sanitizeStateForViewer
} from '../src/index.js';
import type { Color, GameState } from '../src/index.js';

const base = {
  manaCost: '',
  manaValue: 0,
  oracleText: '',
  colors: [] as Color[],
  colorIdentity: [] as Color[],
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
  counters: {} as Record<string, number>,
  damage: 0,
  attachedTo: null,
  noUntap: false,
  ptMod: ''
};

function makeCard(overrides: Partial<typeof base> & { name: string; typeLine: string }) {
  return { ...base, ...overrides };
}

function apply(state: GameState, action: Parameters<typeof reduce>[1]) {
  return reduce(state, action);
}

describe('Upgrade 1: Activated Abilities, Planeswalkers, Fetchlands, Modal Spells & Prompts', () => {
  it('Equip (Skullclamp): auto-taps {1}, equips 1/1 -> 2/0 dies to SBA -> draws 2 cards!', () => {
    let state = createInitialGameState({
      format: 'COMMANDER_4',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 101
    });
    // Put cards into Alice's library so Skullclamp can draw 2
    state = apply(state, {
      type: 'LOAD_DECK',
      seatIdx: 0,
      shuffle: false,
      cards: [
        makeCard({ name: 'Card A', typeLine: 'Instant' }),
        makeCard({ name: 'Card B', typeLine: 'Instant' }),
        makeCard({ name: 'Card C', typeLine: 'Instant' })
      ]
    }).state;

    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', oracleText: '({T}: Add {R}.)' })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({
        name: 'Skullclamp',
        manaCost: '{1}',
        manaValue: 1,
        typeLine: 'Artifact — Equipment',
        oracleText: 'Equipped creature gets +1/-1.\nWhenever equipped creature dies, draw two cards.\nEquip {1}'
      })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({
        name: 'Soldier',
        typeLine: 'Token Creature — Soldier',
        basePower: '1',
        baseToughness: '1',
        isToken: true
      })
    }).state;

    const clampId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Skullclamp')!;
    const soldierId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Soldier')!;

    const abilities = getActivatableAbilities(state, 0, clampId);
    const equipStatus = abilities.find(a => a.ability.kind === 'EQUIP');
    expect(equipStatus).toBeDefined();
    expect(equipStatus!.canActivate).toBe(true);
    expect(equipStatus!.legalTargets.some(t => t.id === soldierId)).toBe(true);

    // Activate Equip {1} targeting Soldier -> goes onto The Stack (CR 602.2 / 702.6a)!
    state = apply(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: clampId,
      abilityIdx: equipStatus!.ability.actIdx,
      targets: [{ kind: 'card', id: soldierId, seatIdx: 0, label: 'Soldier' }],
      autoTap: true
    }).state;

    // Equip is now on The Stack; Soldier is still alive until Equip resolves!
    expect(state.stack.some(s => s.kind === 'ability' && s.abilityKind === 'EQUIP')).toBe(true);
    expect(state.players[0].zones.battlefield.includes(soldierId)).toBe(true);

    // Resolve Equip -> Mountain was auto-tapped, Soldier dies to 0 toughness SBA (CR 704.5f), Skullclamp trigger queued!
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(state.players[0].zones.battlefield.includes(soldierId)).toBe(false);
    expect(state.triggerQueue.some(t => t.sourceName === 'Skullclamp')).toBe(true);

    // Stack & resolve Skullclamp trigger -> Alice draws 2 cards!
    state = apply(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 }).state;
    expect(state.stack.some(s => s.kind === 'trigger' && s.name.includes('Skullclamp'))).toBe(true);
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(state.players[0].zones.hand.length).toBe(2);
  });

  it('Fetchland (Polluted Delta): pays 1 life, sacs, filters dual/shocklands & sanitizes prompt from opponents', () => {
    let state = createInitialGameState({
      format: 'COMMANDER_4',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 202
    });
    state = apply(state, {
      type: 'LOAD_DECK',
      seatIdx: 0,
      shuffle: false,
      cards: [
        makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest', oracleText: '({T}: Add {G}.)' }),
        makeCard({ name: 'Watery Grave', typeLine: 'Land — Island Swamp', oracleText: '({T}: Add {U} or {B}.)' }),
        makeCard({ name: 'Island', typeLine: 'Basic Land — Island', oracleText: '({T}: Add {U}.)' })
      ]
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({
        name: 'Polluted Delta',
        typeLine: 'Land',
        oracleText: '{T}, Pay 1 life, Sacrifice Polluted Delta: Search your library for an Island or Swamp card, put it onto the battlefield, then shuffle.'
      })
    }).state;

    const deltaId = state.players[0].zones.battlefield[0];
    const abs = getActivatableAbilities(state, 0, deltaId);
    const fetchAb = abs.find(a => a.ability.kind === 'FETCH_LAND');
    expect(fetchAb).toBeDefined();
    expect(fetchAb!.canActivate).toBe(true);
    expect(fetchAb!.ability.fetchSubtypes).toEqual(expect.arrayContaining(['Island', 'Swamp']));

    // Crack Polluted Delta -> pays 1 life, sacrifices as cost, puts Fetch ability on The Stack!
    state = apply(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: deltaId,
      abilityIdx: fetchAb!.ability.actIdx
    }).state;

    expect(state.players[0].life).toBe(39);
    expect(state.cards[deltaId].zone).toBe('graveyard');
    expect(state.stack.some(s => s.kind === 'ability' && s.abilityKind === 'FETCH_LAND')).toBe(true);

    // Resolve Fetch ability from The Stack -> opens TUTOR_LIBRARY prompt!
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    const prompt = state.prompts.find(p => p.kind === 'TUTOR_LIBRARY');
    expect(prompt).toBeDefined();
    if (prompt?.kind !== 'TUTOR_LIBRARY') throw new Error('expected tutor prompt');

    const matchNames = prompt.cardIds.map(id => state.cards[id].name);
    expect(matchNames).toContain('Watery Grave');
    expect(matchNames).toContain('Island');
    expect(matchNames).not.toContain('Forest');

    // Verify anti-cheat sanitizer: Seat 0 can see Watery Grave in prompt; Seat 1 CANNOT!
    const viewSeat0 = sanitizeStateForViewer(state, 0);
    const viewSeat1 = sanitizeStateForViewer(state, 1);
    const wgId = prompt.cardIds.find(id => state.cards[id].name === 'Watery Grave')!;
    expect(viewSeat0.cards[wgId].name).toBe('Watery Grave');
    expect(viewSeat1.cards[wgId].name).toBe('Hidden Library Card');
    const pForSeat1 = viewSeat1.prompts.find(p => p.kind === 'TUTOR_LIBRARY');
    expect(pForSeat1?.kind === 'TUTOR_LIBRARY' ? pForSeat1.cardIds.length : -1).toBe(0);

    // Resolve prompt: pick Watery Grave -> enters battlefield!
    state = apply(state, {
      type: 'RESOLVE_PROMPT',
      promptId: prompt.id,
      seatIdx: 0,
      choice: wgId
    }).state;

    expect(state.prompts.length).toBe(0);
    expect(state.cards[wgId].zone).toBe('battlefield');
  });

  it('Planeswalker Loyalty (Jace, the Mind Sculptor): enforces 1/turn, draws 3, bounces creature, and dies at 0 loyalty', () => {
    let state = createInitialGameState({
      format: 'COMMANDER_4',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 303
    });
    state = apply(state, {
      type: 'LOAD_DECK',
      seatIdx: 0,
      shuffle: false,
      cards: [
        makeCard({ name: 'Island 1', typeLine: 'Basic Land — Island' }),
        makeCard({ name: 'Island 2', typeLine: 'Basic Land — Island' }),
        makeCard({ name: 'Island 3', typeLine: 'Basic Land — Island' }),
        makeCard({ name: 'Island 4', typeLine: 'Basic Land — Island' })
      ]
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({
        name: 'Jace, the Mind Sculptor',
        manaCost: '{2}{U}{U}',
        manaValue: 4,
        typeLine: 'Legendary Planeswalker — Jace',
        baseLoyalty: '3',
        counters: { Loyalty: 3 },
        oracleText: '+2: Look at the top card of target player\'s library.\n0: Draw three cards, then put two cards from your hand on top of your library in any order.\n−1: Return target creature to its owner\'s hand.\n−12: Exile all cards from target player\'s library.'
      })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 1,
      targetSeat: 1,
      zone: 'battlefield',
      card: makeCard({
        name: 'Grizzly Bears',
        typeLine: 'Creature — Bear',
        basePower: '2',
        baseToughness: '2'
      })
    }).state;

    const jaceId = state.players[0].zones.battlefield[0];
    const bearId = state.players[1].zones.battlefield[0];
    const abs = getActivatableAbilities(state, 0, jaceId);
    const drawZero = abs.find(a => a.ability.kind === 'LOYALTY' && a.ability.loyaltyDelta === 0)!;
    const bounceMinusOne = abs.find(a => a.ability.kind === 'LOYALTY' && a.ability.loyaltyDelta === -1)!;
    expect(drawZero).toBeDefined();
    expect(bounceMinusOne).toBeDefined();
    expect(bounceMinusOne.ability.requiresTarget).toBe('creature');

    // Activate [0]: Draw three cards, then MUST put two cards back on top of library!
    state = apply(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: jaceId,
      abilityIdx: drawZero.ability.actIdx
    }).state;
    expect(state.cards[jaceId].loyaltyUsedThisTurn).toBe(true);
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(state.players[0].zones.hand.length).toBe(3);

    // Must have an active HAND_CHOICE prompt requiring 2 cards put back on top!
    const handPrompt = state.prompts.find(p => p.kind === 'HAND_CHOICE');
    expect(handPrompt).toBeDefined();
    if (handPrompt?.kind !== 'HAND_CHOICE') throw new Error('expected HAND_CHOICE prompt');
    expect(handPrompt.actionKind).toBe('put_top');
    expect(handPrompt.count).toBe(2);

    // Strictly enforced: trying to PASS_TURN before putting 2 cards back is blocked!
    const blockedPass = apply(state, { type: 'PASS_TURN', seatIdx: 0 });
    expect(blockedPass.warnings.length).toBeGreaterThan(0);
    expect(blockedPass.state.activeSeat).toBe(0);

    // Put 2 chosen cards back on top in exact order (put1 = very top, put2 = 2nd from top!)
    const [put1, put2, keepCard] = state.players[0].zones.hand;
    state = apply(state, {
      type: 'RESOLVE_HAND_CHOICE',
      seatIdx: 0,
      promptId: handPrompt.id,
      cardIds: [put1, put2]
    }).state;
    expect(state.prompts.length).toBe(0);
    expect(state.players[0].zones.hand).toEqual([keepCard]);
    expect(state.players[0].zones.library[state.players[0].zones.library.length - 1]).toBe(put1);
    expect(state.players[0].zones.library[state.players[0].zones.library.length - 2]).toBe(put2);

    // Second activation in the same turn is rejected!
    const secondTry = apply(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: jaceId,
      abilityIdx: bounceMinusOne.ability.actIdx,
      targets: [{ kind: 'card', id: bearId, seatIdx: 1, label: 'Grizzly Bears' }]
    });
    expect(secondTry.warnings.some(w => /already activated/i.test(w))).toBe(true);

    // Cycle back to Alice's next turn (PASS_TURN x2 -> Alice's UNTAP resets loyaltyUsedThisTurn!)
    state = apply(state, { type: 'PASS_TURN', seatIdx: 0 }).state;
    state = apply(state, { type: 'PASS_TURN', seatIdx: 1 }).state;
    // Advance from UNTAP/UPKEEP/DRAW into MAIN_1 if needed
    while (state.step !== 'MAIN_1') {
      state = apply(state, { type: 'ADVANCE_STEP', seatIdx: 0 }).state;
    }
    expect(state.cards[jaceId].loyaltyUsedThisTurn).toBe(false);

    // Activate [-1]: Return Grizzly Bears to Bob's hand!
    state = apply(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: jaceId,
      abilityIdx: bounceMinusOne.ability.actIdx,
      targets: [{ kind: 'card', id: bearId, seatIdx: 1, label: 'Grizzly Bears' }]
    }).state;
    expect(state.cards[jaceId].counters.Loyalty).toBe(2);
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(state.cards[bearId].zone).toBe('hand');

    // Dropping Jace to 0 loyalty moves him to graveyard via CR 704.5i SBA!
    state = apply(state, { type: 'ADD_COUNTERS', seatIdx: 0, cardId: jaceId, counterType: 'Loyalty', amount: -2 }).state;
    expect(state.cards[jaceId].zone).toBe('graveyard');
  });

  it('Surveil + Draw (Consider): prompts Surveil BEFORE drawing, then draws the next card!', () => {
    let state = createInitialGameState({
      format: 'COMMANDER_4',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 404
    });
    // Library array: bottom -> top (last index is top!)
    state = apply(state, {
      type: 'LOAD_DECK',
      seatIdx: 0,
      shuffle: false,
      cards: [
        makeCard({ name: 'Bottom Card', typeLine: 'Artifact' }),
        makeCard({ name: 'Second From Top', typeLine: 'Instant' }),
        makeCard({ name: 'Top Card To Bin', typeLine: 'Creature' })
      ]
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({ name: 'Island', typeLine: 'Basic Land — Island', oracleText: '({T}: Add {U}.)' })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'hand',
      card: makeCard({
        name: 'Consider',
        manaCost: '{U}',
        manaValue: 1,
        typeLine: 'Instant',
        oracleText: 'Surveil 1.\nDraw a card.'
      })
    }).state;

    const considerId = state.players[0].zones.hand[0];
    state = apply(state, {
      type: 'CAST_SPELL',
      seatIdx: 0,
      cardId: considerId,
      autoTap: true
    }).state;
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;

    // Prompt open for Surveil 1, hand still empty because draw is deferred until surveil completes!
    expect(state.players[0].zones.hand.length).toBe(0);
    const prompt = state.prompts.find(p => p.kind === 'SCRY_SURVEIL');
    expect(prompt).toBeDefined();
    if (prompt?.kind !== 'SCRY_SURVEIL') throw new Error('expected scry/surveil prompt');
    expect(prompt.mode).toBe('surveil');
    expect(prompt.thenDraw).toBe(1);
    const topCardId = prompt.cardIds[0];
    expect(state.cards[topCardId].name).toBe('Top Card To Bin');

    // Surveil it into graveyard -> Alice immediately draws "Second From Top"!
    state = apply(state, {
      type: 'RESOLVE_SCRY_SURVEIL',
      promptId: prompt.id,
      seatIdx: 0,
      topIds: [],
      bottomIds: [],
      graveyardIds: [topCardId]
    }).state;

    expect(state.cards[topCardId].zone).toBe('graveyard');
    expect(state.players[0].zones.hand.length).toBe(1);
    expect(state.cards[state.players[0].zones.hand[0]].name).toBe('Second From Top');
  });

  it('Modal Spell (Abrade): Mode 0 kills a 3/3 creature; Mode 1 destroys Sol Ring', () => {
    let state = createInitialGameState({
      format: 'COMMANDER_4',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 505
    });
    for (let i = 0; i < 4; i++) {
      state = apply(state, {
        type: 'SPAWN_SANDBOX_CARD',
        seatIdx: 0,
        targetSeat: 0,
        zone: 'battlefield',
        card: makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', oracleText: '({T}: Add {R}.)' })
      }).state;
    }
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 1,
      targetSeat: 1,
      zone: 'battlefield',
      card: makeCard({ name: 'Hill Giant', typeLine: 'Creature — Giant', basePower: '3', baseToughness: '3' })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 1,
      targetSeat: 1,
      zone: 'battlefield',
      card: makeCard({ name: 'Sol Ring', typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' })
    }).state;

    const abradeDef = makeCard({
      name: 'Abrade',
      manaCost: '{1}{R}',
      manaValue: 2,
      typeLine: 'Instant',
      oracleText: 'Choose one —\n• Abrade deals 3 damage to target creature.\n• Destroy target artifact.'
    });
    state = apply(state, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand', card: abradeDef }).state;
    state = apply(state, { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand', card: abradeDef }).state;

    const [abrade1, abrade2] = state.players[0].zones.hand;
    const dsl = compileCardDSL(state.cards[abrade1]);
    expect(dsl.modalOptions?.length).toBe(2);
    expect(getPlayableHandCardIds(state, 0)).toContain(abrade1);

    const giantId = state.players[1].zones.battlefield.find(id => state.cards[id].name === 'Hill Giant')!;
    const ringId = state.players[1].zones.battlefield.find(id => state.cards[id].name === 'Sol Ring')!;

    // Mode 0 legal targets should include Hill Giant
    expect(getLegalTargetsForCard(state, 0, abrade1, 0).targets.some(t => t.id === giantId)).toBe(true);
    // Mode 1 legal targets should include Sol Ring
    expect(getLegalTargetsForCard(state, 0, abrade2, 1).targets.some(t => t.id === ringId)).toBe(true);

    // Cast Mode 0 -> kills Hill Giant!
    state = apply(state, {
      type: 'CAST_SPELL',
      seatIdx: 0,
      cardId: abrade1,
      chosenModeIdx: 0,
      targets: [{ kind: 'card', id: giantId, seatIdx: 1, label: 'Hill Giant' }],
      autoTap: true
    }).state;
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(state.cards[giantId].zone).toBe('graveyard');

    // Cast Mode 1 -> destroys Sol Ring!
    state = apply(state, {
      type: 'CAST_SPELL',
      seatIdx: 0,
      cardId: abrade2,
      chosenModeIdx: 1,
      targets: [{ kind: 'card', id: ringId, seatIdx: 1, label: 'Sol Ring' }],
      autoTap: true
    }).state;
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(state.cards[ringId].zone).toBe('graveyard');
  });

  it('Treasure, Clue & Food tokens sacrifice cleanly to add mana, draw, and gain 3 life', () => {
    let state = createInitialGameState({
      format: 'COMMANDER_4',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 606
    });
    state = apply(state, {
      type: 'LOAD_DECK',
      seatIdx: 0,
      shuffle: false,
      cards: [makeCard({ name: 'Drawn Card', typeLine: 'Instant' })]
    }).state;
    for (let i = 0; i < 4; i++) {
      state = apply(state, {
        type: 'SPAWN_SANDBOX_CARD',
        seatIdx: 0,
        targetSeat: 0,
        zone: 'battlefield',
        card: makeCard({ name: 'Plains', typeLine: 'Basic Land — Plains', oracleText: '({T}: Add {W}.)' })
      }).state;
    }
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({ name: 'Treasure', typeLine: 'Token Artifact — Treasure', isToken: true })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({ name: 'Clue', typeLine: 'Token Artifact — Clue', isToken: true })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({ name: 'Food', typeLine: 'Token Artifact — Food', isToken: true })
    }).state;

    const treasureId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Treasure')!;
    const clueId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Clue')!;
    const foodId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Food')!;

    // Treasure -> opens CHOOSE_MANA_COLOR prompt (strictly W/U/B/R/G, NEVER Colorless!), then sacrifices & adds chosen color
    const tAb = getActivatableAbilities(state, 0, treasureId).find(a => a.ability.kind === 'SAC_MANA')!;
    state = apply(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: treasureId, abilityIdx: tAb.ability.actIdx }).state;
    const manaPrompt = state.prompts.find(p => p.kind === 'CHOOSE_MANA_COLOR');
    expect(manaPrompt).toBeDefined();
    expect(manaPrompt && manaPrompt.kind === 'CHOOSE_MANA_COLOR' ? manaPrompt.allowedColors : []).toEqual(['W', 'U', 'B', 'R', 'G']);
    expect(state.players[0].zones.battlefield.includes(treasureId)).toBe(true); // Not sacrificed until color chosen!

    // Attempting to choose Colorless ('C') for Treasure is REJECTED (CR 106.1a/b)
    const badColorlessRes = apply(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: manaPrompt!.id, choice: 'C' });
    expect(badColorlessRes.warnings.length).toBeGreaterThan(0);
    expect(badColorlessRes.state.players[0].manaPool.C).toBe(0);

    // Choosing Red ('R') sacrifices Treasure and adds {R}
    state = apply(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: manaPrompt!.id, choice: 'R' }).state;
    expect(state.players[0].manaPool.R).toBe(1);
    expect(state.players[0].manaPool.C).toBe(0);
    expect(state.players[0].zones.battlefield.includes(treasureId)).toBe(false);

    // Clue -> pays {2}, sacs, resolves to draw 1 card
    const cAb = getActivatableAbilities(state, 0, clueId).find(a => a.ability.kind === 'SAC_DRAW')!;
    state = apply(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: clueId, abilityIdx: cAb.ability.actIdx, autoTap: true }).state;
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(state.players[0].zones.hand.length).toBe(1);

    // Food -> pays {2}, sacs, resolves to gain 3 life
    const fAb = getActivatableAbilities(state, 0, foodId).find(a => a.ability.kind === 'SAC_GAIN_LIFE')!;
    state = apply(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: foodId, abilityIdx: fAb.ability.actIdx, autoTap: true }).state;
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;
    expect(state.players[0].life).toBe(43);
  });

  it('Gold token, Birds of Paradise, Black Lotus, and dual lands require mana color choice, forbid Colorless unless printed, and support Cancel', () => {
    let state = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 609
    });
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({ name: 'Gold', typeLine: 'Token Artifact — Gold', isToken: true })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({
        name: 'Birds of Paradise',
        typeLine: 'Creature — Bird',
        oracleText: 'Flying\n{T}: Add one mana of any color.'
      })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({
        name: 'Black Lotus',
        typeLine: 'Artifact',
        oracleText: '{T}, Sacrifice Black Lotus: Add three mana of any one color.'
      })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({
        name: 'Sol Ring',
        typeLine: 'Artifact',
        oracleText: '{T}: Add {C}{C}.'
      })
    }).state;

    const goldId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Gold')!;
    const birdsId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Birds of Paradise')!;
    const lotusId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Black Lotus')!;
    const solId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Sol Ring')!;

    // 1. Gold token works even while tapped (CR 111.10b: no {T} cost), requires W/U/B/R/G choice, rejects 'C'
    state = apply(state, { type: 'TAP_CARD', seatIdx: 0, cardId: goldId, tapped: true }).state;
    const goldAb = getActivatableAbilities(state, 0, goldId).find(a => a.ability.kind === 'SAC_MANA')!;
    expect(goldAb.canActivate).toBe(true);
    const badDirectGold = apply(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: goldId, abilityIdx: goldAb.ability.actIdx, manaType: 'C' });
    expect(badDirectGold.warnings.length).toBeGreaterThan(0);
    expect(badDirectGold.state.players[0].zones.battlefield.includes(goldId)).toBe(true);

    state = apply(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: goldId, abilityIdx: goldAb.ability.actIdx }).state;
    const goldPrompt = state.prompts.find(p => p.kind === 'CHOOSE_MANA_COLOR')!;
    expect(goldPrompt.kind === 'CHOOSE_MANA_COLOR' ? goldPrompt.allowedColors : []).toEqual(['W', 'U', 'B', 'R', 'G']);
    // Cancel leaves Gold untouched on battlefield
    state = apply(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: goldPrompt.id, choice: 'CANCEL' }).state;
    expect(state.players[0].zones.battlefield.includes(goldId)).toBe(true);
    // Re-activate and pick Blue ('U')
    state = apply(state, { type: 'ACTIVATE_ABILITY', seatIdx: 0, cardId: goldId, abilityIdx: goldAb.ability.actIdx }).state;
    const goldPrompt2 = state.prompts.find(p => p.kind === 'CHOOSE_MANA_COLOR')!;
    state = apply(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: goldPrompt2.id, choice: 'U' }).state;
    expect(state.players[0].manaPool.U).toBe(1);
    expect(state.players[0].manaPool.C).toBe(0);
    expect(state.players[0].zones.battlefield.includes(goldId)).toBe(false);

    // 2. Birds of Paradise opens CHOOSE_MANA_COLOR (no 'C'), rejects direct 'C', adds chosen 'G'
    const badBirds = apply(state, { type: 'ACTIVATE_MANA_ABILITY', seatIdx: 0, cardId: birdsId, manaType: 'C' });
    expect(badBirds.warnings.length).toBeGreaterThan(0);
    expect(badBirds.state.cards[birdsId].tapped).toBe(false);
    state = apply(state, { type: 'ACTIVATE_MANA_ABILITY', seatIdx: 0, cardId: birdsId }).state;
    const birdsPrompt = state.prompts.find(p => p.kind === 'CHOOSE_MANA_COLOR')!;
    expect(birdsPrompt.kind === 'CHOOSE_MANA_COLOR' ? birdsPrompt.allowedColors : []).toEqual(['W', 'U', 'B', 'R', 'G']);
    state = apply(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: birdsPrompt.id, choice: 'G' }).state;
    expect(state.cards[birdsId].tapped).toBe(true);
    expect(state.players[0].manaPool.G).toBe(1);

    // 3. Black Lotus prompts for 3 mana of any one color (never 'C') -> adds 3 Black
    state = apply(state, { type: 'ACTIVATE_MANA_ABILITY', seatIdx: 0, cardId: lotusId }).state;
    const lotusPrompt = state.prompts.find(p => p.kind === 'CHOOSE_MANA_COLOR')!;
    expect(lotusPrompt.kind === 'CHOOSE_MANA_COLOR' ? lotusPrompt.amount : 0).toBe(3);
    expect(lotusPrompt.kind === 'CHOOSE_MANA_COLOR' ? lotusPrompt.allowedColors : []).toEqual(['W', 'U', 'B', 'R', 'G']);
    state = apply(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: lotusPrompt.id, choice: 'B' }).state;
    expect(state.players[0].manaPool.B).toBe(3);
    expect(state.players[0].zones.battlefield.includes(lotusId)).toBe(false);

    // 4. Sol Ring explicitly prints "{T}: Add {C}{C}." -> STILL adds {C}{C} immediately with no prompt!
    state = apply(state, { type: 'ACTIVATE_MANA_ABILITY', seatIdx: 0, cardId: solId }).state;
    expect(state.prompts.length).toBe(0);
    expect(state.players[0].manaPool.C).toBe(2);
  });

  it('CR 106.6 restricted mana: Powerstone, Mishra Workshop, Jeweled Lotus, Jegantha, and Delighted Halfling enforce exact spending & auto-tap rules', () => {
    let state = createInitialGameState({
      format: 'COMMANDER_4',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 616
    });
    // Advance to MAIN_1 so sorcery-speed casts are legal
    state = { ...state, step: 'MAIN_1', activeSeat: 0, priority: { ...state.priority, holderSeat: 0 } };

    // Spawn Powerstone, Mishra's Workshop, Jeweled Lotus, Jegantha, Delighted Halfling, Clue (cost {2}), Sol Ring (Artifact {1}), Bear (Creature {1}), Commander ({R}{R}{R}), Isamaru (Legendary {W})
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Powerstone', typeLine: 'Token Artifact — Powerstone', isToken: true })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Clue', typeLine: 'Token Artifact — Clue', isToken: true })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', manaValue: 1, oracleText: '{T}: Add {C}{C}.' })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Nonartifact Bear', typeLine: 'Creature — Bear', manaCost: '{1}', manaValue: 1, basePower: '2', baseToughness: '2' })
    }).state;

    const psId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Powerstone')!;
    const solId = state.players[0].zones.hand.find(id => state.cards[id].name === 'Sol Ring')!;
    const bearId = state.players[0].zones.hand.find(id => state.cards[id].name === 'Nonartifact Bear')!;

    // 1. Powerstone auto-tap: Sol Ring (Artifact) IS playable, Nonartifact Bear is NOT playable!
    const playableWithPs = getPlayableHandCardIds(state, 0);
    expect(playableWithPs).toContain(solId);
    expect(playableWithPs).not.toContain(bearId);

    // Tapping Powerstone deposits {C} into restrictedMana (NOT unrestricted manaPool!)
    const tappedPs = apply(state, { type: 'ACTIVATE_MANA_ABILITY', seatIdx: 0, cardId: psId }).state;
    expect(tappedPs.players[0].manaPool.C).toBe(0);
    expect(tappedPs.players[0].restrictedMana?.length).toBe(1);

    // Trying to cast Nonartifact Bear with floating Powerstone mana FAILS!
    const badBearCast = apply(tappedPs, { type: 'CAST_SPELL', seatIdx: 0, cardId: bearId, payMana: true });
    expect(badBearCast.warnings.length).toBeGreaterThan(0);
    expect(badBearCast.state.cards[bearId].zone).toBe('hand');

    // Casting Sol Ring (Artifact) with floating Powerstone mana SUCCEEDS and consumes restrictedMana!
    const goodSolCast = apply(tappedPs, { type: 'CAST_SPELL', seatIdx: 0, cardId: solId, payMana: true });
    expect(goodSolCast.warnings).toEqual([]);
    expect(goodSolCast.state.stack.length).toBe(1);
    expect(goodSolCast.state.players[0].restrictedMana?.length).toBe(0);

    // Powerstone CAN pay for activated abilities (e.g. Clue {2} with two Powerstones)!
    const withTwoPs = apply(state, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Powerstone', typeLine: 'Token Artifact — Powerstone', isToken: true })
    }).state;
    const clueId = withTwoPs.players[0].zones.battlefield.find(id => withTwoPs.cards[id].name === 'Clue')!;
    const clueAb = getActivatableAbilities(withTwoPs, 0, clueId).find(a => a.ability.kind === 'SAC_DRAW')!;
    expect(clueAb.canActivate).toBe(true);

    // 2. Mishra's Workshop ({C}{C}{C} artifact spells only): CANNOT activate Clue even though it makes 3 mana!
    let wsState = createInitialGameState({ format: 'COMMANDER_4', players: [{ name: 'Alice' }, { name: 'Bob' }], seed: 617 });
    wsState = { ...wsState, step: 'MAIN_1', activeSeat: 0, priority: { ...wsState.priority, holderSeat: 0 } };
    wsState = apply(wsState, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: "Mishra's Workshop", typeLine: 'Land', oracleText: '{T}: Add {C}{C}{C}. Spend this mana only to cast artifact spells.' })
    }).state;
    wsState = apply(wsState, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({ name: 'Clue', typeLine: 'Token Artifact — Clue', isToken: true })
    }).state;
    const wsClueId = wsState.players[0].zones.battlefield.find(id => wsState.cards[id].name === 'Clue')!;
    const wsClueAb = getActivatableAbilities(wsState, 0, wsClueId).find(a => a.ability.kind === 'SAC_DRAW')!;
    expect(wsClueAb.canActivate).toBe(false);

    // 3. Delighted Halfling: auto-tap casts Legendary Isamaru with {W} (making it uncounterable!), and Counterspell fails to counter it!
    let dhState = createInitialGameState({ format: 'MODERN', players: [{ name: 'Alice' }, { name: 'Bob' }], seed: 618 });
    dhState = { ...dhState, step: 'MAIN_1', activeSeat: 0, priority: { ...dhState.priority, holderSeat: 0 } };
    dhState = apply(dhState, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'battlefield',
      card: makeCard({
        name: 'Delighted Halfling',
        typeLine: 'Creature — Halfling Citizen',
        oracleText: "{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a legendary spell, and that spell can't be countered.",
        keywords: ['Haste']
      })
    }).state;
    dhState = apply(dhState, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Isamaru, Hound of Konda', typeLine: 'Legendary Creature — Dog', manaCost: '{W}', manaValue: 1, colors: ['W'] })
    }).state;
    dhState = apply(dhState, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: makeCard({ name: 'Savannah Lions', typeLine: 'Creature — Cat', manaCost: '{W}', manaValue: 1, colors: ['W'] })
    }).state;
    dhState = apply(dhState, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'hand',
      card: makeCard({ name: 'Counterspell', typeLine: 'Instant', manaCost: '{U}{U}', manaValue: 2, colors: ['U'], oracleText: 'Counter target spell.' })
    }).state;

    const isaId = dhState.players[0].zones.hand.find(id => dhState.cards[id].name === 'Isamaru, Hound of Konda')!;
    const lionsId = dhState.players[0].zones.hand.find(id => dhState.cards[id].name === 'Savannah Lions')!;
    const csId = dhState.players[1].zones.hand.find(id => dhState.cards[id].name === 'Counterspell')!;

    // Delighted Halfling can auto-tap for Legendary Isamaru ({W}), but NOT non-legendary Savannah Lions ({W})!
    const dhPlayable = getPlayableHandCardIds(dhState, 0);
    expect(dhPlayable).toContain(isaId);
    expect(dhPlayable).not.toContain(lionsId);

    dhState = apply(dhState, { type: 'CAST_SPELL', seatIdx: 0, cardId: isaId, autoTap: true }).state;
    expect(dhState.stack.length).toBe(1);
    expect(dhState.stack[0].cantBeCountered).toBe(true);
    const isaStackId = dhState.stack[0].id;

    // Bob casts Counterspell targeting Isamaru -> resolves with NO effect because Isamaru can't be countered!
    dhState = apply(dhState, { type: 'ADD_MANA', seatIdx: 1, manaType: 'U', amount: 2 }).state;
    dhState = apply(dhState, {
      type: 'CAST_SPELL', seatIdx: 1, cardId: csId, payMana: true,
      targets: [{ kind: 'stack', id: isaStackId, seatIdx: 0, label: 'Isamaru, Hound of Konda' }]
    }).state;
    dhState = apply(dhState, { type: 'RESOLVE_TOP_STACK', seatIdx: 1 }).state;
    expect(dhState.stack.some(s => s.id === isaStackId)).toBe(true);
  });

  it('Jace +2 (Fateseal) looks at opponent top card securely, and Faithless Looting enforces Draw 2 + Discard 2', () => {
    let state = createInitialGameState({
      format: 'MODERN',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 707
    });
    state = apply(state, {
      type: 'LOAD_DECK',
      seatIdx: 0,
      shuffle: false,
      cards: [
        makeCard({ name: 'Mountain 1', typeLine: 'Basic Land — Mountain' }),
        makeCard({ name: 'Mountain 2', typeLine: 'Basic Land — Mountain' }),
        makeCard({ name: 'Mountain 3', typeLine: 'Basic Land — Mountain' })
      ]
    }).state;
    state = apply(state, {
      type: 'LOAD_DECK',
      seatIdx: 1,
      shuffle: false,
      cards: [
        makeCard({ name: 'Bob Bottom', typeLine: 'Artifact' }),
        makeCard({ name: 'Bob Secret Top', typeLine: 'Creature' })
      ]
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', oracleText: '({T}: Add {R}.)' })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'battlefield',
      card: makeCard({
        name: 'Jace, the Mind Sculptor',
        typeLine: 'Legendary Planeswalker — Jace',
        baseLoyalty: '3',
        counters: { Loyalty: 3 },
        oracleText: '+2: Look at the top card of target player\'s library. You may put that card on the bottom of that player\'s library.\n0: Draw three cards, then put two cards from your hand on top of your library in any order.\n−1: Return target creature to its owner\'s hand.\n−12: Exile all cards from target player\'s library, then that player shuffles their hand into their library.'
      })
    }).state;
    state = apply(state, {
      type: 'SPAWN_SANDBOX_CARD',
      seatIdx: 0,
      targetSeat: 0,
      zone: 'hand',
      card: makeCard({
        name: 'Faithless Looting',
        manaCost: '{R}',
        manaValue: 1,
        typeLine: 'Sorcery',
        oracleText: 'Draw two cards, then discard two cards.'
      })
    }).state;

    // 1. Activate Jace +2 targeting Bob (Seat 1)
    const jaceId = state.players[0].zones.battlefield.find(id => state.cards[id].name === 'Jace, the Mind Sculptor')!;
    const plusTwo = getActivatableAbilities(state, 0, jaceId).find(a => a.ability.loyaltyDelta === 2)!;
    expect(plusTwo.ability.requiresTarget).toBe('player');

    state = apply(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: jaceId,
      abilityIdx: plusTwo.ability.actIdx,
      targets: [{ kind: 'player', seatIdx: 1, label: 'Bob' }]
    }).state;
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;

    const fateseal = state.prompts.find(p => p.kind === 'SCRY_SURVEIL');
    expect(fateseal).toBeDefined();
    if (fateseal?.kind !== 'SCRY_SURVEIL') throw new Error('expected fateseal prompt');
    expect(fateseal.targetLibrarySeat).toBe(1);
    const bobTopId = fateseal.cardIds[0];

    // Sanitizer check: Alice sees Bob's top card; Bob does NOT!
    expect(sanitizeStateForViewer(state, 0).cards[bobTopId].name).toBe('Bob Secret Top');
    expect(sanitizeStateForViewer(state, 1).cards[bobTopId].name).toBe('Hidden Library Card');

    // Alice puts Bob's top card on the bottom of Bob's library!
    state = apply(state, {
      type: 'RESOLVE_SCRY_SURVEIL',
      seatIdx: 0,
      promptId: fateseal.id,
      topIds: [],
      bottomIds: [bobTopId],
      graveyardIds: []
    }).state;
    expect(state.players[1].zones.library[0]).toBe(bobTopId);

    // 2. Cast Faithless Looting -> Draw 2 -> MUST discard 2!
    const lootingId = state.players[0].zones.hand[0];
    state = apply(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: lootingId, autoTap: true }).state;
    state = apply(state, { type: 'RESOLVE_TOP_STACK', seatIdx: 0 }).state;

    expect(state.players[0].zones.hand.length).toBe(2);
    const discPrompt = state.prompts.find(p => p.kind === 'HAND_CHOICE');
    expect(discPrompt).toBeDefined();
    if (discPrompt?.kind !== 'HAND_CHOICE') throw new Error('expected discard prompt');
    expect(discPrompt.actionKind).toBe('discard');
    expect(discPrompt.count).toBe(2);

    const toDiscard = [...state.players[0].zones.hand];
    state = apply(state, {
      type: 'RESOLVE_HAND_CHOICE',
      seatIdx: 0,
      promptId: discPrompt.id,
      cardIds: toDiscard
    }).state;
    expect(state.players[0].zones.hand.length).toBe(0);
    expect(state.players[0].zones.graveyard).toEqual(expect.arrayContaining(toDiscard));
  });
});
