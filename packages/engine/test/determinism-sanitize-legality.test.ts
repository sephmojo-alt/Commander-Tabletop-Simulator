import { describe, expect, it } from 'vitest';
import {
  createInitialGameState,
  DeterministicTimeline,
  reduce,
  sanitizeStateForViewer,
  validateDeckLegality
} from '../src/index.js';

const sampleCard = (name: string) => ({
  name,
  manaCost: '{1}',
  manaValue: 1,
  typeLine: 'Artifact',
  oracleText: '',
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
});

describe('Deterministic Timeline, Replay, Mutual-Consent Undo, Anti-Cheat Sanitizer & Legality', () => {
  it('replays exported action bundles identically (including deterministic shuffle) and supports solitaire + mutual-consent rollback', () => {
    const initial = createInitialGameState({ format: 'MODERN', seed: 98765 });
    const tl = new DeterministicTimeline(initial, reduce);

    const deck = Array.from({ length: 12 }, (_, i) => sampleCard(`Card ${i + 1}`));
    tl.dispatch({ type: 'LOAD_DECK', seatIdx: 0, cards: deck, shuffle: true });
    tl.dispatch({ type: 'DRAW_CARD', seatIdx: 0, count: 3 });
    const seqAfterDraw = tl.getState().seq;
    const lifeBefore = tl.getState().players[1].life;

    tl.dispatch({ type: 'ADJUST_LIFE', seatIdx: 0, targetSeat: 1, delta: -7 });
    expect(tl.getState().players[1].life).toBe(lifeBefore - 7);

    // Deterministic replay produces identical state
    const replayBundle = tl.exportReplay();
    const replayed = DeterministicTimeline.replay(replayBundle, reduce);
    expect(replayed.players[0].zones.hand).toEqual(tl.getState().players[0].zones.hand);
    expect(replayed.players[1].life).toBe(tl.getState().players[1].life);
    expect(replayed.rngSeed).toBe(tl.getState().rngSeed);

    // Mutual-consent multiplayer rollback: Seat 0 requests rollback to seqAfterDraw
    tl.dispatch({ type: 'REQUEST_ROLLBACK', seatIdx: 0, targetSeq: seqAfterDraw, reason: 'Misclicked life' });
    const rbPrompt = tl.getState().prompts.find(p => p.kind === 'ROLLBACK_VOTE');
    expect(rbPrompt).toBeDefined();

    // Seat 1 approves -> executes exact replay rollback!
    if (rbPrompt) {
      tl.dispatch({ type: 'VOTE_ROLLBACK', seatIdx: 1, promptId: rbPrompt.id, approve: true });
    }
    expect(tl.getState().seq).toBe(seqAfterDraw);
    expect(tl.getState().players[1].life).toBe(lifeBefore);

    // Solitaire undo
    tl.undoSteps(1);
    expect(tl.getState().players[0].zones.hand.length).toBe(0);
  });

  it('strips RNG seed, opponents hands, hidden libraries, sideboards, and face-down cards in sanitizeStateForViewer', () => {
    let s = createInitialGameState({ format: 'MODERN', seed: 424242 });
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand',
      card: sampleCard('Black Lotus')
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'hand',
      card: sampleCard('Force of Will')
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'library',
      card: sampleCard('Secret Topdeck')
    }).state;
    s = reduce(s, {
      type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'battlefield',
      card: { ...sampleCard('Willbender'), faceDown: true, faceDownKind: 'morph' }
    }).state;

    const viewForSeat0 = sanitizeStateForViewer(s, 0);
    expect(viewForSeat0.rngSeed).toBe(0);

    // Seat 0 sees own hand card
    const s0HandId = viewForSeat0.players[0].zones.hand[0];
    expect(viewForSeat0.cards[s0HandId].name).toBe('Black Lotus');

    // Seat 0 CANNOT see Seat 1's hand, library, or morph face-down card!
    const s1HandId = viewForSeat0.players[1].zones.hand[0];
    const s1LibId = viewForSeat0.players[1].zones.library[0];
    const s1MorphId = viewForSeat0.players[1].zones.battlefield[0];
    expect(viewForSeat0.cards[s1HandId].name).toBe('Hidden Hand Card');
    expect(viewForSeat0.cards[s1LibId].name).toBe('Hidden Library Card');
    expect(viewForSeat0.cards[s1MorphId].name).toBe('Face-Down 2/2');

    // Spectator sees NO hands at all
    const specView = sanitizeStateForViewer(s, null);
    expect(specView.cards[s0HandId].name).toBe('Hidden Hand Card');
    expect(specView.cards[s1HandId].name).toBe('Hidden Hand Card');
  });

  it('validates Commander singleton + color identity and Modern 4-of / banned rules', () => {
    const cmdReport = validateDeckLegality('COMMANDER_4', [
      { name: 'Atraxa', quantity: 1, isCommander: true, colorIdentity: ['W', 'U', 'B', 'G'] },
      { name: 'Lightning Bolt', quantity: 1, colorIdentity: ['R'] },
      { name: 'Sol Ring', quantity: 2, colorIdentity: [] },
      { name: 'Forest', quantity: 96, colorIdentity: ['G'] }
    ]);
    expect(cmdReport.valid).toBe(false);
    expect(cmdReport.errors.some(e => e.includes('outside your Commander'))).toBe(true);
    expect(cmdReport.errors.some(e => e.includes('Too many copies'))).toBe(true);

    const modReport = validateDeckLegality('MODERN', [
      { name: 'Lightning Bolt', quantity: 4, legalities: { modern: 'legal' } },
      { name: 'Oko, Thief of Crowns', quantity: 1, legalities: { modern: 'banned' } },
      { name: 'Mountain', quantity: 55 }
    ]);
    expect(modReport.valid).toBe(false);
    expect(modReport.errors.some(e => e.includes('Oko') && e.includes('banned'))).toBe(true);
  });
});
