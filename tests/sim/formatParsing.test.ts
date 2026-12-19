import { describe, expect, it } from 'vitest';
import { createGuideOfSouls, createPheliaExuberantShepherd } from '../../src/data/cardPrimitives';
import {
  buildPlayerDeckInput,
  parseArchidektDeckJson,
  parseDecklistText,
  parseMoxfieldDeckJson,
  validateParsedDeck,
} from '../../src/data/deckParser';
import {
  FORMAT_SPECS,
  getEngineConfigOverridesForFormat,
  type ConfiguredFormatId,
} from '../../src/data/formats';
import { createInitialGameState } from '../../src/engine/state';
import { Zone } from '../../src/engine/types';

function buildCommanderText(partner: boolean): string {
  const lines: string[] = ['COMMANDER:'];
  if (partner) {
    lines.push('1 Tymna the Weaver (CMR) 510 *F*');
    lines.push('1 Kraum, Ludevic\'s Opus (C16) 34');
  } else {
    lines.push('1 Atraxa, Praetors\' Voice (2XM) 190');
  }
  lines.push('');
  lines.push('Deck');
  const libraryCount = partner ? 98 : 99;
  // 38 Plains + remaining unique spells so total is exact
  lines.push('38 Plains (MH3) 310');
  for (let i = 1; i <= libraryCount - 38; i += 1) {
    lines.push(`1 Spell Card ${i} (MH3) ${i}`);
  }
  return lines.join('\n');
}

function buildSixtyCardText(mainCount = 60, sbCount = 15): string {
  const lines: string[] = [
    'Deck',
    '4 Guide of Souls (MH3) 29 *F*',
    '4 Phelia, Exuberant Shepherd (MH3) 40',
    '4 Ocelot Pride (MH3) 38',
    '4 Ajani, Nacatl Pariah (MH3) 237',
    '4 Galvanic Discharge (MH3) 122',
    '4 Static Prison (MH3) 44',
    '4 Phlage, Titan of Fire\'s Fury (MH3) 197',
    '4 Ragavan, Nimble Pilferer (MH2) 138',
    '4 Goblin Bombardment (MH2) 279',
    `24 Plains (MH3) 310`,
  ];
  if (mainCount > 60) {
    lines.push(`${mainCount - 60} Mountain (MH3) 316`);
  } else if (mainCount < 60) {
    // Reduce Plains line
    lines[lines.length - 1] = `${24 - (60 - mainCount)} Plains (MH3) 310`;
  }
  if (sbCount > 0) {
    lines.push('');
    lines.push('Sideboard');
    if (sbCount <= 15) {
      const wearCount = Math.min(4, sbCount);
      lines.push(`${wearCount} Wear // Tear`);
      if (sbCount > 4) {
        lines.push(`${Math.min(4, sbCount - 4)} Blood Moon`);
      }
      if (sbCount > 8) {
        lines.push(`${Math.min(4, sbCount - 8)} Surgical Extraction`);
      }
      if (sbCount > 12) {
        lines.push(`${sbCount - 12} Obsidian Charmaw`);
      }
    } else {
      lines.push(`${sbCount} Surgical Extraction`);
    }
  }
  return lines.join('\n');
}

describe('Format & Decklist Parsing Regression Suite', () => {
  it('loads and validates every configured format cleanly with exact expected card counts', () => {
    const allFormats = Object.keys(FORMAT_SPECS) as ConfiguredFormatId[];
    expect(allFormats).toEqual(
      expect.arrayContaining([
        'EDH4',
        'CALI',
        'DUEL60',
        'COMMANDER_4P',
        'COMMANDER_2P',
        'STANDARD_2P',
        'MODERN',
        'PIONEER',
        'LEGACY',
      ]),
    );

    for (const fmtId of allFormats) {
      const spec = FORMAT_SPECS[fmtId];
      if (spec.hasCommander) {
        const parsed = parseDecklistText(buildCommanderText(false), fmtId);
        const validation = validateParsedDeck(parsed, fmtId);
        expect(validation.valid, `${fmtId} failed: ${validation.errors.join('; ')}`).toBe(true);
        expect(validation.counts).toEqual({
          commanders: 1,
          maindeck: 99,
          sideboard: 0,
          total: 100,
        });
      } else {
        const parsed = parseDecklistText(buildSixtyCardText(60, 15), fmtId);
        const validation = validateParsedDeck(parsed, fmtId);
        expect(validation.valid, `${fmtId} failed: ${validation.errors.join('; ')}`).toBe(true);
        expect(validation.counts).toEqual({
          commanders: 0,
          maindeck: 60,
          sideboard: 15,
          total: 75,
        });
      }
    }
  });

  it('strictly separates Commander(s) into Command Zone and excludes them from the 99/98-card library', () => {
    // Single commander (1 + 99 = 100)
    const singleParsed = parseDecklistText(buildCommanderText(false), 'EDH4');
    expect(validateParsedDeck(singleParsed, 'EDH4').valid).toBe(true);

    // Partner commanders (2 + 98 = 100)
    const partnerParsed = parseDecklistText(buildCommanderText(true), 'CALI');
    const partnerVal = validateParsedDeck(partnerParsed, 'CALI');
    expect(partnerVal.valid).toBe(true);
    expect(partnerVal.counts).toEqual({
      commanders: 2,
      maindeck: 98,
      sideboard: 0,
      total: 100,
    });

    const p1Deck = buildPlayerDeckInput(partnerParsed, 'p1', 'Partner P1');
    const p2Deck = buildPlayerDeckInput(singleParsed, 'p2', 'Single P2');

    expect(p1Deck.commanders).toHaveLength(2);
    expect(p1Deck.library).toHaveLength(98);
    expect(p2Deck.commanders).toHaveLength(1);
    expect(p2Deck.library).toHaveLength(99);

    const { state } = createInitialGameState(
      [p1Deck, p2Deck],
      42,
      getEngineConfigOverridesForFormat('CALI'),
    );

    expect(state.config.startingLife).toBe(30);
    expect(state.command).toHaveLength(3); // 2 for p1 + 1 for p2

    // Verify zero commanders leaked into either player's library or starting hand
    const p1LibraryAndHandNames = [
      ...state.players['p1']!.library,
      ...state.players['p1']!.hand,
    ].map((id) => state.objects[id]!.base.name);
    expect(p1LibraryAndHandNames).toHaveLength(98);
    expect(p1LibraryAndHandNames).not.toContain('Tymna the Weaver');
    expect(p1LibraryAndHandNames).not.toContain('Kraum, Ludevic\'s Opus');

    const p1CommandNames = state.command
      .filter((id) => state.objects[id]?.ownerId === 'p1')
      .map((id) => state.objects[id]!.base.name);
    expect(p1CommandNames).toEqual(['Tymna the Weaver', 'Kraum, Ludevic\'s Opus']);
    for (const id of state.command) {
      expect(state.objects[id]?.zone).toBe(Zone.Command);
    }

    // Also verify Moxfield MTGO bottom-block Commander export parses accurately (99 + blank + 1)
    const bottomCommanderText = [
      '99 Plains',
      '',
      '1 Sol\'kanar the Swamp King',
    ].join('\n');
    const bottomParsed = parseDecklistText(bottomCommanderText, 'EDH4');
    expect(validateParsedDeck(bottomParsed, 'EDH4').valid).toBe(true);
    expect(bottomParsed.commanders[0]?.name).toBe('Sol\'kanar the Swamp King');
    expect(bottomParsed.mainboard[0]?.qty).toBe(99);
  });

  it('strictly separates 60-card maindeck from 0-15 sideboard and never shuffles sideboard into library', () => {
    const catalog = {
      'Guide of Souls': createGuideOfSouls(),
      'Phelia, Exuberant Shepherd': createPheliaExuberantShepherd(),
    };

    const parsed60 = parseDecklistText(buildSixtyCardText(60, 15), 'MODERN');
    const val60 = validateParsedDeck(parsed60, 'MODERN');
    expect(val60.valid).toBe(true);
    expect(val60.counts).toEqual({ commanders: 0, maindeck: 60, sideboard: 15, total: 75 });

    // Also test 0-card sideboard and >60 maindeck (62 + 0)
    const parsed62 = parseDecklistText(buildSixtyCardText(62, 0), 'DUEL60');
    expect(validateParsedDeck(parsed62, 'DUEL60').valid).toBe(true);

    // Reject < 60 maindeck and > 15 sideboard
    expect(validateParsedDeck(parseDecklistText(buildSixtyCardText(59, 15), 'DUEL60'), 'DUEL60').valid).toBe(false);
    expect(validateParsedDeck(parseDecklistText(buildSixtyCardText(60, 16), 'DUEL60'), 'DUEL60').valid).toBe(false);

    const p1Deck = buildPlayerDeckInput(parsed60, 'p1', 'Boros Energy', catalog);
    const p2Deck = buildPlayerDeckInput(parsed60, 'p2', 'Boros Mirror', catalog);

    expect(p1Deck.commanders).toHaveLength(0);
    expect(p1Deck.library).toHaveLength(60);
    expect(p1Deck.sideboard).toHaveLength(15);

    const { state } = createInitialGameState(
      [p1Deck, p2Deck],
      77,
      getEngineConfigOverridesForFormat('MODERN'),
    );

    // Starting hand (7) + library (53) = exact 60 maindeck cards; 0 sideboard cards in game state
    expect(state.players['p1']!.hand).toHaveLength(7);
    expect(state.players['p1']!.library).toHaveLength(53);
    expect(state.command).toHaveLength(0);

    const p1InGameNames = new Set(
      [...state.players['p1']!.hand, ...state.players['p1']!.library].map(
        (id) => state.objects[id]!.base.name,
      ),
    );
    expect(p1InGameNames.has('Guide of Souls')).toBe(true);
    expect(p1InGameNames.has('Phelia, Exuberant Shepherd')).toBe(true);
    expect(p1InGameNames.has('Blood Moon')).toBe(false);
    expect(p1InGameNames.has('Surgical Extraction')).toBe(false);
    expect(p1InGameNames.has('Obsidian Charmaw')).toBe(false);
    expect(p1InGameNames.has('Wear // Tear')).toBe(false);
  });

  it('parses Moxfield and Archidekt JSON payloads with zero dropped or miscounted cards', () => {
    const moxParsed = parseMoxfieldDeckJson({
      name: 'Moxfield Test EDH',
      boards: {
        commanders: { cards: { c1: { quantity: 1, card: { name: 'Kinnan, Bonder Prodigy' } } } },
        mainboard: {
          cards: {
            m1: { quantity: 50, card: { name: 'Forest' } },
            m2: { quantity: 49, card: { name: 'Island' } },
          },
        },
        sideboard: { cards: {} },
      },
    });
    expect(validateParsedDeck(moxParsed, 'EDH4').valid).toBe(true);
    expect(validateParsedDeck(moxParsed, 'EDH4').counts.total).toBe(100);

    const archParsed = parseArchidektDeckJson({
      name: 'Archidekt Modern',
      cards: [
        { quantity: 4, categories: ['Mainboard'], card: { oracleCard: { name: 'Guide of Souls' } } },
        { quantity: 56, categories: ['Lands'], card: { oracleCard: { name: 'Plains' } } },
        { quantity: 15, categories: ['Sideboard'], card: { oracleCard: { name: 'Rest in Peace' } } },
        { quantity: 3, categories: ['Maybeboard'], card: { oracleCard: { name: 'Ignored Card' } } },
      ],
    });
    const archVal = validateParsedDeck(archParsed, 'MODERN');
    expect(archVal.valid).toBe(true);
    expect(archVal.counts).toEqual({ commanders: 0, maindeck: 60, sideboard: 15, total: 75 });
  });
});
