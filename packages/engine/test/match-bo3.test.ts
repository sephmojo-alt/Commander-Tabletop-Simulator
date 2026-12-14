import { describe, expect, it } from 'vitest';
import {
  createInitialGameState,
  decideNextAiAction,
  FORMAT_RULES,
  reduce,
  sanitizeStateForViewer,
  validateDeckLegality,
  type CardTemplate,
  type GameFormat
} from '../src/index.js';

function makeBasicDeck(landName: string, count = 12): CardTemplate[] {
  return Array.from({ length: count }, () => ({
    name: landName,
    manaCost: '',
    manaValue: 0,
    typeLine: `Basic Land — ${landName}`,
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
    ptMod: ''
  }));
}

describe('Best-of-3 Match Logic, Draws & Multi-Format 60-Card Selection', () => {
  it('defaults all 60-card 1v1 formats & Limited to Bo3 (first to 2) and enforces Vintage restricted max-1', () => {
    const bo3Formats: GameFormat[] = ['STANDARD', 'PIONEER', 'MODERN', 'LEGACY', 'VINTAGE', 'PREMODERN', 'PAUPER', 'LIMITED'];
    for (const fmt of bo3Formats) {
      expect(FORMAT_RULES[fmt].defaultBestOf).toBe(3);
      const st = createInitialGameState({ format: fmt });
      expect(st.match.bestOf).toBe(3);
      expect(st.match.winsNeeded).toBe(2);
      expect(st.match.status).toBe('IN_GAME');
      expect(st.match.gameNumber).toBe(1);
    }

    const bo1Formats: GameFormat[] = ['COMMANDER_4', 'COMMANDER_1V1', 'CALI_COMMANDER', 'SANDBOX'];
    for (const fmt of bo1Formats) {
      expect(FORMAT_RULES[fmt].defaultBestOf).toBe(1);
      const st = createInitialGameState({ format: fmt });
      expect(st.match.bestOf).toBe(1);
      expect(st.match.winsNeeded).toBe(1);
    }

    // Vintage restricted check: 2 copies of Black Lotus fails legality, 1 copy passes!
    const twoLotus = validateDeckLegality('VINTAGE', [
      { name: 'Black Lotus', quantity: 2, legalities: { vintage: 'restricted' } },
      { name: 'Island', quantity: 58, legalities: { vintage: 'legal' } }
    ]);
    expect(twoLotus.valid).toBe(false);
    expect(twoLotus.errors.some(e => e.includes('restricted'))).toBe(true);

    const oneLotus = validateDeckLegality('VINTAGE', [
      { name: 'Black Lotus', quantity: 1, legalities: { vintage: 'restricted' } },
      { name: 'Island', quantity: 59, legalities: { vintage: 'legal' } }
    ]);
    expect(oneLotus.valid).toBe(true);
  });

  it('plays a full Bo3 Pioneer match: G1 win -> loser chooses Play -> G2 intentional draw -> G3 win (1-1) -> G4 match win (2-1, 1D)', () => {
    let s = createInitialGameState({
      format: 'PIONEER',
      players: [{ name: 'Alice' }, { name: 'Bob' }],
      seed: 9001
    });
    expect(s.match.bestOf).toBe(3);
    expect(s.match.winsNeeded).toBe(2);

    // Load decks for both seats
    s = reduce(s, { type: 'LOAD_DECK', seatIdx: 0, cards: makeBasicDeck('Mountain', 12), startOpeningHand: false }).state;
    s = reduce(s, { type: 'LOAD_DECK', seatIdx: 1, cards: makeBasicDeck('Island', 12), startOpeningHand: false }).state;

    // Anti-cheat sanitizer hides Seat 0's stored match decklist from Seat 1 & spectators!
    const bobView = sanitizeStateForViewer(s, 1);
    expect(bobView.match.deckLists[1]?.length).toBe(12);
    expect(bobView.match.deckLists[0]).toBeUndefined();

    // Game 1: Bob drops to 0 life -> Alice wins G1 (1-0), match pauses BETWEEN_GAMES, Bob chooses Play/Draw!
    s = reduce(s, { type: 'ADJUST_LIFE', seatIdx: 0, targetSeat: 1, delta: -20 }).state;
    expect(s.winnerSeat).toBe(0);
    expect(s.match.status).toBe('BETWEEN_GAMES');
    expect(s.match.wins[0]).toBe(1);
    expect(s.match.wins[1] || 0).toBe(0);
    expect(s.match.playDrawChooserSeat).toBe(1);
    expect(s.match.results.length).toBe(1);

    // In-game actions blocked while BETWEEN_GAMES, and Alice cannot choose Play/Draw for Bob!
    const blockedStep = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 });
    expect(blockedStep.warnings.length).toBeGreaterThan(0);
    const wrongChooser = reduce(s, { type: 'CHOOSE_PLAY_DRAW', seatIdx: 0, play: true });
    expect(wrongChooser.warnings.length).toBeGreaterThan(0);

    // Bob chooses to be ON THE PLAY for Game 2!
    s = reduce(s, { type: 'CHOOSE_PLAY_DRAW', seatIdx: 1, play: true }).state;
    expect(s.match.status).toBe('IN_GAME');
    expect(s.match.gameNumber).toBe(2);
    expect(s.match.startingSeat).toBe(1);
    expect(s.activeSeat).toBe(1);
    expect(s.priority.holderSeat).toBe(1);
    expect(s.players[0].life).toBe(20);
    expect(s.players[1].life).toBe(20);
    expect(s.players[0].zones.hand.length).toBe(7);
    expect(s.players[1].zones.hand.length).toBe(7);

    // Keep both opening hands
    for (const seat of [0, 1]) {
      const mp = s.prompts.find(p => p.kind === 'MULLIGAN_DECISION' && p.seatIdx === seat)!;
      s = reduce(s, { type: 'KEEP_OPENING_HAND', seatIdx: seat, promptId: mp.id, bottomCardIds: [] }).state;
    }

    // Verify Turn 1 wrap with startingSeat = 1: Bob passes turn -> Alice's Turn 1 (turnNumber STILL 1!) and Alice draws!
    const aliceHandBefore = s.players[0].zones.hand.length;
    s = reduce(s, { type: 'PASS_TURN', seatIdx: 1 }).state; // Alice UNTAP (Turn 1!)
    expect(s.activeSeat).toBe(0);
    expect(s.turnNumber).toBe(1);
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // UPKEEP
    s = reduce(s, { type: 'ADVANCE_STEP', seatIdx: 0 }).state; // DRAW (Alice is on the draw -> draws!)
    expect(s.players[0].zones.hand.length).toBe(aliceHandBefore + 1);

    // Game 2 ends in an intentional game draw!
    s = reduce(s, { type: 'OFFER_DRAW', seatIdx: 0, scope: 'game' }).state;
    expect(s.match.drawOffer?.scope).toBe('game');
    s = reduce(s, { type: 'RESPOND_DRAW', seatIdx: 1, accept: true }).state;
    expect(s.gameIsDraw).toBe(true);
    expect(s.match.draws).toBe(1);
    expect(s.match.wins[0]).toBe(1);
    expect(s.match.wins[1] || 0).toBe(0);
    expect(s.match.status).toBe('BETWEEN_GAMES');
    // MTR 2.2: Same chooser (Bob) chooses again after a drawn game!
    expect(s.match.playDrawChooserSeat).toBe(1);

    // Bob chooses to be ON THE DRAW for Game 3 (Alice goes first!)
    s = reduce(s, { type: 'CHOOSE_PLAY_DRAW', seatIdx: 1, play: false }).state;
    expect(s.match.gameNumber).toBe(3);
    expect(s.match.startingSeat).toBe(0);
    expect(s.activeSeat).toBe(0);

    // Alice concedes Game 3 -> score is 1-1 (1D), Alice chooses for Game 4!
    s = reduce(s, { type: 'CONCEDE', seatIdx: 0, scope: 'game' }).state;
    expect(s.match.wins[0]).toBe(1);
    expect(s.match.wins[1]).toBe(1);
    expect(s.match.status).toBe('BETWEEN_GAMES');
    expect(s.match.playDrawChooserSeat).toBe(0);

    // Alice chooses Play for Game 4 -> Bob concedes Game 4 -> Alice hits 2 wins and wins the match!
    s = reduce(s, { type: 'CHOOSE_PLAY_DRAW', seatIdx: 0, play: true }).state;
    expect(s.match.gameNumber).toBe(4);
    s = reduce(s, { type: 'CONCEDE', seatIdx: 1, scope: 'game' }).state;
    expect(s.match.status).toBe('COMPLETE');
    expect(s.match.matchWinnerSeat).toBe(0);
    expect(s.match.matchIsDraw).toBe(false);
    expect(s.match.wins[0]).toBe(2);
    expect(s.match.wins[1]).toBe(1);
    expect(s.match.draws).toBe(1);
    expect(s.match.results.length).toBe(4);
  });

  it('handles simultaneous SBA loss as a drawn game (CR 104.4a), intentional match draws, match concessions & AI between-games choices', () => {
    // 1. Simultaneous loss in Legacy Bo3 -> Game 1 Draw -> AI chooses Play for Game 2!
    let s = createInitialGameState({
      format: 'LEGACY',
      players: [{ name: 'Alice' }, { name: 'AI Bot', isAI: true }]
    });
    // Both players at 0 life simultaneously (simulate simultaneous damage before SBA)
    s.players[0].life = 0;
    s.players[1].life = 0;
    s = reduce(s, { type: 'PASS_PRIORITY', seatIdx: 0 }).state;
    expect(s.gameIsDraw).toBe(true);
    expect(s.winnerSeat).toBeNull();
    expect(s.match.draws).toBe(1);
    expect(s.match.status).toBe('BETWEEN_GAMES');

    // If chooser is AI Seat 1, AI automatically picks Play!
    s.match.playDrawChooserSeat = 1;
    const aiPick = decideNextAiAction(s, 1);
    expect(aiPick).toEqual({ type: 'CHOOSE_PLAY_DRAW', seatIdx: 1, play: true });

    // 2. Intentional Match Draw ends match immediately with matchIsDraw = true
    let s2 = createInitialGameState({
      format: 'STANDARD',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });
    s2 = reduce(s2, { type: 'OFFER_DRAW', seatIdx: 0, scope: 'match' }).state;
    s2 = reduce(s2, { type: 'RESPOND_DRAW', seatIdx: 1, accept: true }).state;
    expect(s2.match.status).toBe('COMPLETE');
    expect(s2.match.matchIsDraw).toBe(true);
    expect(s2.match.matchWinnerSeat).toBeNull();

    // 3. Match Concession awards full match immediately (2-0 in Bo3)
    let s3 = createInitialGameState({
      format: 'PAUPER',
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });
    s3 = reduce(s3, { type: 'CONCEDE', seatIdx: 0, scope: 'match' }).state;
    expect(s3.match.status).toBe('COMPLETE');
    expect(s3.match.matchWinnerSeat).toBe(1);
    expect(s3.match.wins[1]).toBe(2);
  });

  it('waits in PRE_GAME until all decks are loaded, then START_MATCH rolls random first player and deals opening hands', () => {
    let s = createInitialGameState({
      format: 'MODERN',
      preGame: true,
      seed: 12345,
      players: [{ name: 'Alice' }, { name: 'Bob' }]
    });
    expect(s.match.status).toBe('PRE_GAME');

    // Load Seat 0 deck -> NO opening hand yet!
    s = reduce(s, { type: 'LOAD_DECK', seatIdx: 0, cards: makeBasicDeck('Mountain', 60), startOpeningHand: true }).state;
    expect(s.players[0].zones.hand.length).toBe(0);
    expect(s.prompts.length).toBe(0);

    // Trying to START_MATCH before Seat 1 loads a deck fails!
    const earlyStart = reduce(s, { type: 'START_MATCH', seatIdx: 0 });
    expect(earlyStart.warnings.length).toBeGreaterThan(0);
    expect(earlyStart.state.match.status).toBe('PRE_GAME');

    // Load Seat 1 deck -> still waits in PRE_GAME until START_MATCH!
    s = reduce(s, { type: 'LOAD_DECK', seatIdx: 1, cards: makeBasicDeck('Island', 60), startOpeningHand: true }).state;
    expect(s.players[1].zones.hand.length).toBe(0);
    expect(s.prompts.length).toBe(0);

    // START_MATCH -> transitions to IN_GAME, rolls first player, deals 7 to both players & prompts Mulligan!
    s = reduce(s, { type: 'START_MATCH', seatIdx: 0 }).state;
    expect(s.match.status).toBe('IN_GAME');
    expect([0, 1]).toContain(s.match.startingSeat);
    expect(s.activeSeat).toBe(s.match.startingSeat);
    expect(s.priority.holderSeat).toBe(s.match.startingSeat);
    expect(s.players[0].zones.hand.length).toBe(7);
    expect(s.players[1].zones.hand.length).toBe(7);
    expect(s.prompts.filter(p => p.kind === 'MULLIGAN_DECISION').length).toBe(2);

    // Verify different seeds produce both Seat 0 and Seat 1 as starting player
    const starters = new Set<number>();
    for (let seed = 1; seed <= 30; seed++) {
      let g = createInitialGameState({ format: 'MODERN', preGame: true, seed, players: [{ name: 'A' }, { name: 'B' }] });
      g = reduce(g, { type: 'LOAD_DECK', seatIdx: 0, cards: makeBasicDeck('Mountain', 20) }).state;
      g = reduce(g, { type: 'LOAD_DECK', seatIdx: 1, cards: makeBasicDeck('Island', 20) }).state;
      g = reduce(g, { type: 'START_MATCH', seatIdx: 0 }).state;
      starters.add(g.match.startingSeat);
    }
    expect(starters.has(0)).toBe(true);
    expect(starters.has(1)).toBe(true);
  });
});
