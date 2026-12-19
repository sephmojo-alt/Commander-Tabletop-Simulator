import { describe, expect, it } from 'vitest';
import { buildPlayerDeckInput, parseDecklistText } from '../../src/data/deckParser';
import {
  applySideboardSwaps,
  createSideboardSession,
  finalizeSideboardDeck,
  moveMainToSideboard,
  moveSideboardToMain,
  resetSideboardToOriginal,
  startNextGameAfterSideboarding,
  validateSideboardSession,
} from '../../src/engine/sideboard';
import { TurnPhase, TurnStep } from '../../src/engine/types';

function makeBorosDeck(playerId: string) {
  const raw = [
    'Deck',
    '4 Guide of Souls',
    '4 Phelia, Exuberant Shepherd',
    '4 Ragavan, Nimble Pilferer',
    '4 Galvanic Discharge',
    '4 Static Prison',
    '40 Plains',
    '',
    'Sideboard',
    '4 Blood Moon',
    '4 Surgical Extraction',
    '4 Wear // Tear',
    '3 Obsidian Charmaw',
  ].join('\n');
  const parsed = parseDecklistText(raw, 'MODERN');
  return buildPlayerDeckInput(parsed, playerId, `Player ${playerId}`);
}

describe('Between-Round Sideboarding for 60-Card Formats', () => {
  it('supports valid 1-for-1 and uneven (60 -> 61) swaps while conserving total card pool', () => {
    const deck = makeBorosDeck('p1');
    const session = createSideboardSession(deck);
    expect(validateSideboardSession(session).valid).toBe(true);

    // Swap out 4 Ragavan, bring in 4 Blood Moon (60/15 -> 60/15)
    const swap1 = applySideboardSwaps(session, {
      moveOut: [{ card: 'Ragavan, Nimble Pilferer', count: 4 }],
      bringIn: [{ card: 'Blood Moon', count: 4 }],
    });
    expect(swap1.errors).toEqual([]);
    const val1 = validateSideboardSession(swap1.session);
    expect(val1.valid).toBe(true);
    expect(val1.maindeckCount).toBe(60);
    expect(val1.sideboardCount).toBe(15);
    expect(val1.totalPoolCount).toBe(75);

    // Uneven legal sideboard: bring in 2 Surgical Extraction without boarding out (60/15 -> 62/13)
    const swap2 = moveSideboardToMain(swap1.session, 'Surgical Extraction', 2);
    expect(swap2.error).toBeUndefined();
    const val2 = validateSideboardSession(swap2.session);
    expect(val2.valid).toBe(true);
    expect(val2.maindeckCount).toBe(62);
    expect(val2.sideboardCount).toBe(13);
    expect(val2.totalPoolCount).toBe(75);

    // Reset restores original 60/15
    const reset = resetSideboardToOriginal(swap2.session);
    expect(reset.maindeck).toHaveLength(60);
    expect(reset.sideboard).toHaveLength(15);
  });

  it('rejects < 60-card maindeck submissions, pool tampering, and Commander format sideboarding', () => {
    const deck = makeBorosDeck('p1');
    const session = createSideboardSession(deck);

    // Move 3 cards out, only bring 2 in -> 59 maindeck (MUST REJECT)
    const under60 = applySideboardSwaps(session, {
      moveOut: [{ card: 'Ragavan, Nimble Pilferer', count: 3 }],
      bringIn: [{ card: 'Blood Moon', count: 2 }],
    });
    expect(under60.errors).toEqual([]);
    const valUnder = validateSideboardSession(under60.session);
    expect(valUnder.valid).toBe(false);
    expect(valUnder.errors.some((e) => e.includes('at least 60'))).toBe(true);

    const finalized = finalizeSideboardDeck(under60.session);
    expect(finalized.ok).toBe(false);

    // Cannot move more copies than exist in maindeck
    const tooMany = moveMainToSideboard(session, 'Ragavan, Nimble Pilferer', 5);
    expect(tooMany.error).toBeDefined();

    // Tampered pool (duplicated card) violates conservation
    const tampered = {
      ...session,
      maindeck: [...session.maindeck, session.maindeck[0]!],
    };
    const valTampered = validateSideboardSession(tampered);
    expect(valTampered.valid).toBe(false);
    expect(valTampered.errors.some((e) => e.includes('conservation violated'))).toBe(true);

    // Commander format rejects sideboarding
    const edhSession = createSideboardSession(deck, { format: 'COMMANDER_4P' });
    expect(validateSideboardSession(edhSession).valid).toBe(false);
  });

  it('resets library, hand, and sideboard cleanly for Game 2 after sideboarding', () => {
    const p1Session0 = createSideboardSession(makeBorosDeck('p1'));
    const p2Session0 = createSideboardSession(makeBorosDeck('p2'));

    // P1 boards out 4 Ragavan, brings in 4 Blood Moon + 2 Surgical Extraction (62 main / 13 sb)
    const p1After = applySideboardSwaps(p1Session0, {
      moveOut: [{ card: 'Ragavan, Nimble Pilferer', count: 4 }],
      bringIn: [
        { card: 'Blood Moon', count: 4 },
        { card: 'Surgical Extraction', count: 2 },
      ],
    });
    expect(p1After.errors).toEqual([]);

    const game2 = startNextGameAfterSideboarding({
      sessions: [p1After.session, p2Session0],
      seed: 2026,
    });
    expect(game2.ok).toBe(true);
    if (!game2.ok) return;

    const { state, updatedDecks } = game2;
    expect(state.turnNumber).toBe(1);
    expect(state.phase).toBe(TurnPhase.Beginning);
    expect(state.step).toBe(TurnStep.Untap);
    expect(state.players['p1']!.life).toBe(20);
    expect(state.players['p2']!.life).toBe(20);
    expect(state.battlefield).toHaveLength(0);
    expect(state.players['p1']!.graveyard).toHaveLength(0);

    // P1 Game 2 library (55) + hand (7) === 62 maindeck cards; sideboard === 13 cards
    expect(state.players['p1']!.hand).toHaveLength(7);
    expect(state.players['p1']!.library).toHaveLength(55);
    expect(updatedDecks[0]!.sideboard).toHaveLength(13);

    const p1Game2Names = [...state.players['p1']!.hand, ...state.players['p1']!.library].map(
      (id) => state.objects[id]!.base.name,
    );
    expect(p1Game2Names.filter((n) => n === 'Blood Moon')).toHaveLength(4);
    expect(p1Game2Names.filter((n) => n === 'Surgical Extraction')).toHaveLength(2);
    expect(p1Game2Names.filter((n) => n === 'Ragavan, Nimble Pilferer')).toHaveLength(0);
    expect(p1Game2Names.filter((n) => n === 'Obsidian Charmaw')).toHaveLength(0);

    // Boarded-out Ragavans are preserved in P1's Game 2 sideboard
    expect(
      updatedDecks[0]!.sideboard!.filter((e) => e.base.name === 'Ragavan, Nimble Pilferer'),
    ).toHaveLength(4);
  });
});
