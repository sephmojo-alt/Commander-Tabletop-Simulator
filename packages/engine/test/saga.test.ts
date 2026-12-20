import { describe, expect, it } from 'vitest';
import {
  compileCardDSL,
  createInitialGameState,
  evaluateLayers,
  getActivatableAbilities,
  getLegalAttackerIds,
  getLegalTargetsForRequirement,
  getPlayableHandCardIds,
  reduce
} from '../src/index.js';
import type { GameState } from '../src/types/index.js';

function makeFableCard() {
  return {
    name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
    manaCost: '{2}{R}',
    manaValue: 3,
    typeLine: 'Enchantment — Saga // Enchantment Creature — Goblin Shaman',
    oracleText:
      '(As this Saga enters and after your draw step, add a lore counter.)\nI — Create a 2/2 red Goblin Shaman creature token with "Whenever this token attacks, create a Treasure token."\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed under your control.',
    colors: ['R' as const],
    colorIdentity: ['R' as const],
    keywords: [],
    faces: [
      {
        name: 'Fable of the Mirror-Breaker',
        manaCost: '{2}{R}',
        typeLine: 'Enchantment — Saga',
        oracleText:
          '(As this Saga enters and after your draw step, add a lore counter.)\nI — Create a 2/2 red Goblin Shaman creature token with "Whenever this token attacks, create a Treasure token."\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed under your control.',
        colors: ['R' as const],
        img: 'https://cards.scryfall.io/normal/front/fable.jpg'
      },
      {
        name: 'Reflection of Kiki-Jiki',
        manaCost: '',
        typeLine: 'Enchantment Creature — Goblin Shaman',
        oracleText: '{1}, {T}: Create a token that\'s a copy of another target nonlegendary creature you control, except it has haste. Sacrifice it at the beginning of the next end step.',
        colors: ['R' as const],
        power: '2',
        toughness: '2',
        img: 'https://cards.scryfall.io/normal/back/reflection.jpg'
      }
    ]
  };
}

function makeElderDragonWarCard() {
  return {
    name: 'The Elder Dragon War',
    manaCost: '{2}{R}{R}',
    manaValue: 4,
    typeLine: 'Enchantment — Saga',
    oracleText:
      'Read ahead (Choose a chapter and start with that many lore counters. Add one after your draw step. Skipped chapters don\'t trigger.)\nI — The Elder Dragon War deals 2 damage to each creature and each opponent.\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Create a 4/4 red Dragon creature token with flying.',
    colors: ['R' as const],
    colorIdentity: ['R' as const],
    keywords: ['Read ahead']
  };
}

function makeNoLoreSagaCard() {
  return {
    name: 'Dormant Chronicle',
    manaCost: '{1}{W}',
    manaValue: 2,
    typeLine: 'Enchantment — Saga',
    oracleText:
      'Dormant Chronicle enters with no lore counters on it.\nI — Create a 1/1 white Soldier creature token.\nII — Draw a card.',
    colors: ['W' as const],
    colorIdentity: ['W' as const],
    keywords: []
  };
}

function initTwoPlayerState(): GameState {
  const state = createInitialGameState({
    format: 'MODERN',
    rulesMode: 'STRICT',
    rngSeed: 714
  });
  state.match.status = 'IN_GAME';
  state.step = 'MAIN_1';
  state.activeSeat = 0;
  state.priority.holderSeat = 0;
  state.priority.passedSeats = [];
  return state;
}

function injectCardIntoHand(state: GameState, seatIdx: number, id: string, raw: ReturnType<typeof makeFableCard> | ReturnType<typeof makeElderDragonWarCard> | ReturnType<typeof makeNoLoreSagaCard>): GameState {
  const next = structuredClone(state);
  next.cards[id] = {
    id,
    name: raw.name,
    manaCost: raw.manaCost,
    manaValue: raw.manaValue,
    typeLine: raw.typeLine,
    oracleText: raw.oracleText,
    colors: [...raw.colors],
    colorIdentity: [...raw.colorIdentity],
    basePower: '',
    baseToughness: '',
    baseLoyalty: '',
    keywords: [...raw.keywords],
    img: '',
    faces: 'faces' in raw ? raw.faces : undefined,
    activeFaceIndex: 0,
    isToken: false,
    isCommander: false,
    ownerSeat: seatIdx,
    controllerSeat: seatIdx,
    zone: 'hand',
    timestamp: next.nextTimestamp++,
    tapped: false,
    summoningSick: false,
    faceDown: false,
    faceDownKind: '',
    counters: {},
    damage: 0,
    attachedTo: null,
    ptMod: '',
    noUntap: false,
    notes: ''
  };
  next.players[seatIdx].zones.hand.push(id);
  return next;
}

describe('CR 714 Sagas & CR 702.155 Read Ahead in @mind-sculptor/engine', () => {
  it('Fable of the Mirror-Breaker enters with 1 Lore counter, triggers Chapter I, creates Goblin Shaman token, rummages on Chapter II, and transforms on Chapter III', () => {
    let state = initTwoPlayerState();
    state = injectCardIntoHand(state, 0, 'fable_1', makeFableCard());
    // Add 3 cards in hand + library for rummage test
    for (let i = 0; i < 4; i++) {
      state = injectCardIntoHand(state, 0, `filler_${i}`, {
        name: `Mountain ${i}`,
        manaCost: '',
        manaValue: 0,
        typeLine: 'Basic Land — Mountain',
        oracleText: '{T}: Add {R}.',
        colors: [],
        colorIdentity: ['R'],
        keywords: []
      });
    }
    state.players[0].zones.library.push('filler_2', 'filler_3');
    state.players[0].zones.hand = state.players[0].zones.hand.filter(id => id !== 'filler_2' && id !== 'filler_3');
    state.cards['filler_2'].zone = 'library';
    state.cards['filler_3'].zone = 'library';
    state.players[0].manaPool.R = 3;

    // Cast Fable
    let res = reduce(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: 'fable_1' });
    state = res.state;
    // Resolve Fable onto battlefield (both pass priority)
    res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
    state = res.state;
    if (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }

    // CR 714.3a: Entered battlefield with 1 Lore counter and Chapter I queued!
    expect(state.cards['fable_1'].zone).toBe('battlefield');
    expect(state.cards['fable_1'].counters.Lore).toBe(1);
    expect(state.triggerQueue.some(t => t.sourceCardId === 'fable_1' && t.eventType === 'SAGA_CHAPTER')).toBe(true);

    // Stack & resolve Chapter I -> creates 2/2 Goblin Shaman token with attack Treasure trigger
    res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }
    const goblin = state.players[0].zones.battlefield
      .map(id => state.cards[id])
      .find(c => c.isToken && /goblin/i.test(c.typeLine));
    expect(goblin).toBeDefined();
    expect(goblin?.basePower).toBe('2');
    expect(goblin?.oracleText).toContain('Treasure');

    // Advance to next Main 1 (CR 714.3b) -> Lore becomes 2, Chapter II rummage triggers!
    state.step = 'DRAW';
    res = reduce(state, { type: 'ADVANCE_STEP', seatIdx: 0 });
    state = res.state;
    expect(state.cards['fable_1'].counters.Lore).toBe(2);
    expect(state.triggerQueue.some(t => t.sourceCardId === 'fable_1' && t.triggerKey.endsWith('::2'))).toBe(true);

    res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }
    const handPrompt = state.prompts.find(p => p.kind === 'HAND_CHOICE');
    expect(handPrompt).toBeDefined();
    if (handPrompt && handPrompt.kind === 'HAND_CHOICE') {
      expect(handPrompt.upTo).toBe(true);
      const handBefore = state.players[0].zones.hand.length;
      res = reduce(state, {
        type: 'RESOLVE_HAND_CHOICE',
        seatIdx: 0,
        promptId: handPrompt.id,
        cardIds: [state.players[0].zones.hand[0]]
      });
      state = res.state;
      // Discarded 1 and drew 1 -> hand size preserved!
      expect(state.players[0].zones.hand.length).toBe(handBefore);
    }

    // Advance to 3rd Main 1 -> Lore becomes 3, Chapter III transforms into Reflection of Kiki-Jiki!
    state.step = 'DRAW';
    res = reduce(state, { type: 'ADVANCE_STEP', seatIdx: 0 });
    state = res.state;
    expect(state.cards['fable_1'].counters.Lore).toBe(3);
    expect(state.triggerQueue.some(t => t.sourceCardId === 'fable_1' && t.triggerKey.endsWith('::3'))).toBe(true);

    res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }
    expect(state.cards['fable_1'].zone).toBe('battlefield');
    expect(state.cards['fable_1'].activeFaceIndex).toBe(1);
    expect(state.cards['fable_1'].img).toBe('https://cards.scryfall.io/normal/back/reflection.jpg');
    expect(state.cards['fable_1'].counters.Lore || 0).toBe(0);
  });

  it('Read ahead Saga prompts to choose starting chapter, skips lower chapters (CR 702.155b), and sacrifices on final chapter SBA (CR 714.4)', () => {
    let state = initTwoPlayerState();
    state = injectCardIntoHand(state, 0, 'edw_1', makeElderDragonWarCard());
    state.players[0].manaPool.R = 4;
    const oppLifeBefore = state.players[1].life;

    let res = reduce(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: 'edw_1' });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }

    // Should prompt READ_AHEAD_CHOICE with 0 lore counters until chosen!
    const raPrompt = state.prompts.find(p => p.kind === 'READ_AHEAD_CHOICE');
    expect(raPrompt).toBeDefined();
    expect(state.cards['edw_1'].counters.Lore || 0).toBe(0);

    // Choose Chapter III!
    res = reduce(state, { type: 'RESOLVE_PROMPT', seatIdx: 0, promptId: raPrompt!.id, choice: '3' });
    state = res.state;
    expect(state.cards['edw_1'].counters.Lore).toBe(3);
    // ONLY Chapter III should be queued — Chapters I & II skipped!
    expect(state.triggerQueue).toHaveLength(1);
    expect(state.triggerQueue[0].triggerKey.endsWith('::3')).toBe(true);

    // Stack & resolve Chapter III -> creates 4/4 Dragon token, opponent took ZERO Chapter I damage,
    // and CR 714.4 SBA sacrifices The Elder Dragon War to graveyard!
    res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }
    expect(state.players[1].life).toBe(oppLifeBefore);
    expect(state.players[0].zones.battlefield.some(id => /dragon/i.test(state.cards[id].typeLine))).toBe(true);
    expect(state.cards['edw_1'].zone).toBe('graveyard');
  });

  it('respects "enters with no lore counters" override on a Saga (0 lore counters, no Chapter I trigger)', () => {
    let state = initTwoPlayerState();
    state = injectCardIntoHand(state, 0, 'dormant_1', makeNoLoreSagaCard());
    state.players[0].manaPool.W = 2;

    let res = reduce(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: 'dormant_1' });
    state = res.state;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }

    expect(state.cards['dormant_1'].zone).toBe('battlefield');
    expect(state.cards['dormant_1'].counters.Lore || 0).toBe(0);
    expect(state.triggerQueue).toHaveLength(0);
    expect(state.prompts).toHaveLength(0);
  });

  it('Scryfall DFC Fable of the Mirror-Breaker // Reflection of Kiki-Jiki: front face is noncreature (no false Guide of Souls ETB, legal Negate target), transforms, and back-face copy-token with haste + delayed end-step sacrifice works', () => {
    let state = initTwoPlayerState();

    // Put Guide of Souls + a legendary creature (Phelia) on seat 0 battlefield, and an opponent creature on seat 1
    state.cards['guide_1'] = {
      id: 'guide_1',
      name: 'Guide of Souls',
      manaCost: '{W}',
      manaValue: 1,
      typeLine: 'Creature — Human Cleric',
      oracleText: 'Whenever another creature you control enters, you gain 1 life and you get {E}.',
      colors: ['W'],
      colorIdentity: ['W'],
      basePower: '1',
      baseToughness: '2',
      baseLoyalty: '',
      keywords: [],
      img: '',
      activeFaceIndex: 0,
      isToken: false,
      isCommander: false,
      ownerSeat: 0,
      controllerSeat: 0,
      zone: 'battlefield',
      timestamp: state.nextTimestamp++,
      tapped: false,
      summoningSick: false,
      faceDown: false,
      faceDownKind: '',
      counters: {},
      damage: 0,
      attachedTo: null,
      ptMod: '',
      noUntap: false,
      notes: ''
    };
    state.players[0].zones.battlefield.push('guide_1');

    state.cards['phelia_1'] = {
      id: 'phelia_1',
      name: 'Phelia, Exuberant Shepherd',
      manaCost: '{1}{W}',
      manaValue: 2,
      typeLine: 'Legendary Creature — Dog',
      oracleText: 'Flash',
      colors: ['W'],
      colorIdentity: ['W'],
      basePower: '2',
      baseToughness: '2',
      baseLoyalty: '',
      keywords: ['Flash'],
      img: '',
      activeFaceIndex: 0,
      isToken: false,
      isCommander: false,
      ownerSeat: 0,
      controllerSeat: 0,
      zone: 'battlefield',
      timestamp: state.nextTimestamp++,
      tapped: false,
      summoningSick: false,
      faceDown: false,
      faceDownKind: '',
      counters: {},
      damage: 0,
      attachedTo: null,
      ptMod: '',
      noUntap: false,
      notes: ''
    };
    state.players[0].zones.battlefield.push('phelia_1');

    state.cards['opp_bear'] = {
      id: 'opp_bear',
      name: 'Grizzly Bears',
      manaCost: '{1}{G}',
      manaValue: 2,
      typeLine: 'Creature — Bear',
      oracleText: '',
      colors: ['G'],
      colorIdentity: ['G'],
      basePower: '2',
      baseToughness: '2',
      baseLoyalty: '',
      keywords: [],
      img: '',
      activeFaceIndex: 0,
      isToken: false,
      isCommander: false,
      ownerSeat: 1,
      controllerSeat: 1,
      zone: 'battlefield',
      timestamp: state.nextTimestamp++,
      tapped: false,
      summoningSick: false,
      faceDown: false,
      faceDownKind: '',
      counters: {},
      damage: 0,
      attachedTo: null,
      ptMod: '',
      noUntap: false,
      notes: ''
    };
    state.players[1].zones.battlefield.push('opp_bear');

    // Exact Scryfall DFC payload (combined oracleText with "\n//\n" and both faces)
    const scryfallFable = makeFableCard();
    scryfallFable.oracleText = `${scryfallFable.faces[0].oracleText}\n//\n${scryfallFable.faces[1].oracleText}`;
    scryfallFable.keywords = ['Transform', 'Treasure'];
    state = injectCardIntoHand(state, 0, 'fable_sc', scryfallFable);
    state.derived = evaluateLayers(state);

    // 1. Front face compiles to FULL with Chapters I-III
    const frontDsl = compileCardDSL(state.cards['fable_sc']);
    expect(frontDsl.compileCoverage).toBe('FULL');
    expect(frontDsl.sagaFinalChapter).toBe(3);
    expect(frontDsl.triggers.filter(t => t.event === 'SAGA_CHAPTER')).toHaveLength(3);

    // 2. Casting Fable onto The Stack: CR 712.8a front face is a NONCREATURE spell (legal for Negate!)
    state.players[0].manaPool.R = 3;
    let res = reduce(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: 'fable_sc' });
    state = res.state;
    const noncreatureStackTargets = getLegalTargetsForRequirement(state, 1, 'noncreature_spell');
    expect(noncreatureStackTargets.some(t => t.kind === 'stack')).toBe(true);

    // 3. Resolve Fable -> enters with 1 Lore counter, queues Chapter I, and MUST NOT trigger Guide of Souls!
    const lifeBefore = state.players[0].life;
    const energyBefore = state.players[0].counters.energy;
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }
    expect(state.cards['fable_sc'].zone).toBe('battlefield');
    expect(state.cards['fable_sc'].counters.Lore).toBe(1);
    expect(state.triggerQueue.some(t => t.sourceCardId === 'guide_1')).toBe(false);
    expect(state.triggerQueue.some(t => t.sourceCardId === 'fable_sc' && t.eventType === 'SAGA_CHAPTER')).toBe(true);

    // 4. Resolve Chapter I -> creates 2/2 Goblin Shaman token, which DOES trigger Guide of Souls!
    res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
    state = res.state;
    while (state.stack.length > 0 || state.triggerQueue.length > 0) {
      if (state.triggerQueue.length > 0) {
        res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
        state = res.state;
      } else {
        res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
        state = res.state;
      }
    }
    const goblinToken = state.players[0].zones.battlefield
      .map(id => state.cards[id])
      .find(c => c.isToken && /goblin/i.test(c.typeLine));
    expect(goblinToken).toBeDefined();
    expect(state.players[0].life).toBe(lifeBefore + 1);
    expect(state.players[0].counters.energy).toBe(energyBefore + 1);

    // 5. Transform Fable on Chapter III -> Reflection of Kiki-Jiki enters as a Creature (triggers Guide of Souls!)
    state.cards['fable_sc'].counters.Lore = 2;
    state.step = 'DRAW';
    res = reduce(state, { type: 'ADVANCE_STEP', seatIdx: 0 });
    state = res.state;
    while (state.stack.length > 0 || state.triggerQueue.length > 0) {
      if (state.triggerQueue.length > 0) {
        res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
        state = res.state;
      } else {
        res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
        state = res.state;
      }
    }
    expect(state.cards['fable_sc'].activeFaceIndex).toBe(1);
    expect(state.derived.byCardId['fable_sc']?.isCreature).toBe(true);
    expect(state.players[0].life).toBe(lifeBefore + 2);
    expect(state.players[0].counters.energy).toBe(energyBefore + 2);

    // 6. Back face (Reflection of Kiki-Jiki) compiles to FULL with CREATE_TOKEN_COPY + Haste + delayed sacrifice
    const backDsl = compileCardDSL(state.cards['fable_sc']);
    expect(backDsl.compileCoverage).toBe('FULL');
    expect(backDsl.activatedAbilities).toHaveLength(1);
    const copyAb = backDsl.activatedAbilities[0];
    expect(copyAb.requiresTarget).toBe('other_your_nonlegendary_creature');
    expect(copyAb.spellEffects?.[0]?.kind).toBe('CREATE_TOKEN_COPY');
    expect(copyAb.spellEffects?.[0]?.keywords).toContain('Haste');
    expect(copyAb.spellEffects?.[0]?.sacrificeAtNextEndStep).toBe(true);

    // 7. CR 302.6: Summoning sickness blocks activating {1}, {T} on the turn Reflection entered!
    state.players[0].manaPool.R = 2;
    const sickStatuses = getActivatableAbilities(state, 0, 'fable_sc');
    expect(sickStatuses[0]?.canActivate).toBe(false);
    expect(sickStatuses[0]?.reason).toMatch(/summoning sick/i);

    // 8. Next turn (no summoning sickness): legal targets include Guide of Souls + Goblin Shaman,
    //    and EXCLUDE Reflection itself, legendary Phelia, and opponent's Grizzly Bears!
    state.cards['fable_sc'].summoningSick = false;
    const readyStatuses = getActivatableAbilities(state, 0, 'fable_sc');
    expect(readyStatuses[0]?.canActivate).toBe(true);
    const legalIds = readyStatuses[0].legalTargets.map(t => t.id);
    expect(legalIds).toContain('guide_1');
    expect(legalIds).toContain(goblinToken!.id);
    expect(legalIds).not.toContain('fable_sc');
    expect(legalIds).not.toContain('phelia_1');
    expect(legalIds).not.toContain('opp_bear');

    // 9. Activate Reflection targeting Goblin Shaman token -> creates copy with Haste + delayed end-step sacrifice!
    res = reduce(state, {
      type: 'ACTIVATE_ABILITY',
      seatIdx: 0,
      cardId: 'fable_sc',
      abilityIdx: copyAb.actIdx,
      targets: [{ kind: 'card', id: goblinToken!.id, seatIdx: 0, label: goblinToken!.name }]
    });
    state = res.state;
    expect(state.cards['fable_sc'].tapped).toBe(true);
    expect(state.stack.length).toBeGreaterThan(0);

    // Resolve ability + resulting Guide of Souls trigger
    while (state.stack.length > 0 || state.triggerQueue.length > 0) {
      if (state.triggerQueue.length > 0) {
        res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
        state = res.state;
      } else {
        res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
        state = res.state;
      }
    }

    const goblinCopies = state.players[0].zones.battlefield
      .map(id => state.cards[id])
      .filter(c => c.isToken && /goblin/i.test(c.typeLine));
    expect(goblinCopies).toHaveLength(2);
    const hastyCopy = goblinCopies.find(c => c.id !== goblinToken!.id)!;
    expect(state.derived.byCardId[hastyCopy.id]?.keywords).toContain('Haste');

    // Haste copy can legally attack immediately during DECLARE_ATTACKERS!
    state.step = 'DECLARE_ATTACKERS';
    expect(getLegalAttackerIds(state, 0)).toContain(hastyCopy.id);

    // 10. Advance into END_STEP -> delayed sacrifice trigger sacrifices ONLY the copy token!
    state.step = 'MAIN_2';
    res = reduce(state, { type: 'ADVANCE_STEP', seatIdx: 0 });
    state = res.state;
    expect(state.step).toBe('END_STEP');
    expect(state.triggerQueue.some(t => t.triggerKey.includes('DELAYED_SAC_END_STEP'))).toBe(true);
    while (state.stack.length > 0 || state.triggerQueue.length > 0) {
      if (state.triggerQueue.length > 0) {
        res = reduce(state, { type: 'STACK_ALL_TRIGGERS', seatIdx: 0 });
        state = res.state;
      } else {
        res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
        state = res.state;
      }
    }
    // CR 704.5d: Sacrificed token leaves battlefield and ceases to exist as an SBA
    expect(state.cards[hastyCopy.id]?.zone).not.toBe('battlefield');
    expect(state.players[0].zones.battlefield).not.toContain(hastyCopy.id);
    expect(state.cards[goblinToken!.id].zone).toBe('battlefield');
  });

  it('MDFC with creature front face and land back face is castable as a spell and does not falsely trigger Landfall', () => {
    let state = initTwoPlayerState();
    // Put a Landfall permanent on battlefield
    state.cards['landfall_1'] = {
      id: 'landfall_1',
      name: 'Steppe Lynx',
      manaCost: '{W}',
      manaValue: 1,
      typeLine: 'Creature — Cat',
      oracleText: 'Landfall — Whenever a land you control enters, Steppe Lynx gets +2/+2 until end of turn.',
      colors: ['W'],
      colorIdentity: ['W'],
      basePower: '0',
      baseToughness: '1',
      baseLoyalty: '',
      keywords: [],
      img: '',
      activeFaceIndex: 0,
      isToken: false,
      isCommander: false,
      ownerSeat: 0,
      controllerSeat: 0,
      zone: 'battlefield',
      timestamp: state.nextTimestamp++,
      tapped: false,
      summoningSick: false,
      faceDown: false,
      faceDownKind: '',
      counters: {},
      damage: 0,
      attachedTo: null,
      ptMod: '',
      noUntap: false,
      notes: ''
    };
    state.players[0].zones.battlefield.push('landfall_1');

    state = injectCardIntoHand(state, 0, 'witch_1', {
      name: 'Witch Enchanter // Witch-Blessed Meadow',
      manaCost: '{3}{W}',
      manaValue: 4,
      typeLine: 'Creature — Human Warlock // Land',
      oracleText: 'When Witch Enchanter enters, destroy target artifact or enchantment an opponent controls.\n//\nAs Witch-Blessed Meadow enters, you may pay 3 life. If you don\'t, it enters tapped.\n{T}: Add {W}.',
      colors: ['W'],
      colorIdentity: ['W'],
      keywords: [],
      faces: [
        {
          name: 'Witch Enchanter',
          manaCost: '{3}{W}',
          typeLine: 'Creature — Human Warlock',
          oracleText: 'When Witch Enchanter enters, destroy target artifact or enchantment an opponent controls.',
          colors: ['W'],
          power: '2',
          toughness: '2',
          img: ''
        },
        {
          name: 'Witch-Blessed Meadow',
          manaCost: '',
          typeLine: 'Land',
          oracleText: 'As Witch-Blessed Meadow enters, you may pay 3 life. If you don\'t, it enters tapped.\n{T}: Add {W}.',
          colors: [],
          img: ''
        }
      ]
    });
    state.players[0].manaPool.W = 4;
    state.derived = evaluateLayers(state);

    // Front face is a Creature (not a Land!) -> playable with 4 mana and castable via CAST_SPELL
    expect(getPlayableHandCardIds(state, 0)).toContain('witch_1');
    let res = reduce(state, { type: 'CAST_SPELL', seatIdx: 0, cardId: 'witch_1' });
    state = res.state;
    expect(res.warnings).toHaveLength(0);
    while (state.stack.length > 0) {
      res = reduce(state, { type: 'PASS_PRIORITY', seatIdx: state.priority.holderSeat });
      state = res.state;
    }
    expect(state.cards['witch_1'].zone).toBe('battlefield');
    expect(state.cards['witch_1'].tapped).toBe(false);
    // MUST NOT have triggered Steppe Lynx Landfall!
    expect(state.triggerQueue.some(t => t.sourceCardId === 'landfall_1')).toBe(false);
  });
});
