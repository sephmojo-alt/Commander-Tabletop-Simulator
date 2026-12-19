import { describe, expect, it } from 'vitest';
import { computeSideboardPlan } from '../../src/engine/ai/sideboard';
import { CardType, Color, Keyword, Supertype, type CardCharacteristics, type DeckCardEntry } from '../../src/engine/types';

function makeCard(
  name: string,
  opts?: Partial<CardCharacteristics>,
): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 2,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Soldier'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: 2,
    toughness: 2,
    loyalty: null,
    defense: null,
    ...opts,
  };
}

function makePoolEntries(count: number, prefix: string, card: CardCharacteristics): DeckCardEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    cardDefId: `${prefix}_${i}`,
    base: card,
  }));
}

describe('AI Sideboarding Planner (src/engine/ai/sideboard.ts)', () => {
  it('preserves exact card pool and 60-card / 15-card legality while bringing in graveyard hate vs graveyard threats', () => {
    const plains = makeCard('Plains', {
      manaValue: 0,
      colors: [],
      supertypes: [Supertype.Basic],
      cardTypes: [CardType.Land],
      power: null,
      toughness: null,
    });
    const bear = makeCard('Grizzly Bear', { manaValue: 2 });
    const spotRemoval = makeCard('Doom Blade', {
      cardTypes: [CardType.Instant],
      oracleText: 'Destroy target nonblack creature.',
      power: null,
      toughness: null,
    });

    const mainDeck: DeckCardEntry[] = [
      ...makePoolEntries(24, 'land', plains),
      ...makePoolEntries(32, 'bear', bear),
      ...makePoolEntries(4, 'removal', spotRemoval),
    ];

    const rip = makeCard('Rest in Peace', {
      cardTypes: [CardType.Enchantment],
      oracleText: 'When Rest in Peace enters, exile all graveyards.',
      power: null,
      toughness: null,
    });
    const fillerSb = makeCard('Filler Card', { manaValue: 3 });
    const sideboard: DeckCardEntry[] = [
      ...makePoolEntries(2, 'rip', rip),
      ...makePoolEntries(13, 'sb', fillerSb),
    ];

    const opponentObserved: CardCharacteristics[] = [
      makeCard('Dreadhorde Arcanist', {
        oracleText: 'Whenever Dreadhorde Arcanist attacks, you may cast target instant or sorcery card from your graveyard.',
      }),
      makeCard('Faithless Looting', {
        cardTypes: [CardType.Sorcery],
        keywords: [Keyword.Flashback],
        oracleText: 'Draw two cards, then discard two cards. Flashback {2}{R}',
        power: null,
        toughness: null,
      }),
    ];

    const plan = computeSideboardPlan(mainDeck, sideboard, opponentObserved, false);

    expect(plan.newMainDeck.length).toBeGreaterThanOrEqual(60);
    expect(plan.newSideboard.length).toBeLessThanOrEqual(15);
    expect(plan.newMainDeck.length + plan.newSideboard.length).toBe(75);
    expect(plan.inCards.some((c) => c.base.name === 'Rest in Peace')).toBe(true);

    const beforeIds = new Set([...mainDeck, ...sideboard].map((c) => c.cardDefId));
    const afterIds = new Set([...plan.newMainDeck, ...plan.newSideboard].map((c) => c.cardDefId));
    expect(afterIds).toEqual(beforeIds);
  });

  it('brings in lifegain and board wipes while cutting slow high-CMC cards on the draw vs aggro', () => {
    const plains = makeCard('Plains', {
      manaValue: 0,
      colors: [],
      supertypes: [Supertype.Basic],
      cardTypes: [CardType.Land],
      power: null,
      toughness: null,
    });
    const bear = makeCard('Savannah Lions', { manaValue: 1 });
    const slowSixDrop = makeCard('Colossal Angel', { manaValue: 6, power: 6, toughness: 6 });

    const mainDeck: DeckCardEntry[] = [
      ...makePoolEntries(24, 'land', plains),
      ...makePoolEntries(32, 'lion', bear),
      ...makePoolEntries(4, 'slow', slowSixDrop),
    ];

    const wrath = makeCard('Day of Judgment', {
      manaValue: 4,
      cardTypes: [CardType.Sorcery],
      oracleText: 'Destroy all creatures.',
      power: null,
      toughness: null,
    });
    const lifegain = makeCard('Sunset Revelry', {
      manaValue: 2,
      cardTypes: [CardType.Sorcery],
      oracleText: 'You gain 4 life.',
      power: null,
      toughness: null,
    });
    const sideboard: DeckCardEntry[] = [
      ...makePoolEntries(2, 'wrath', wrath),
      ...makePoolEntries(2, 'life', lifegain),
      ...makePoolEntries(11, 'sb', bear),
    ];

    const aggroObserved: CardCharacteristics[] = [
      makeCard('Monastery Swiftspear', { manaValue: 1 }),
      makeCard('Goblin Guide', { manaValue: 1 }),
      makeCard('Eidolon of the Great Revel', { manaValue: 2 }),
      makeCard('Lightning Bolt', {
        manaValue: 1,
        cardTypes: [CardType.Instant],
        oracleText: 'Lightning Bolt deals 3 damage to any target.',
        power: null,
        toughness: null,
      }),
    ];

    const plan = computeSideboardPlan(mainDeck, sideboard, aggroObserved, false);
    expect(plan.inCards.some((c) => c.base.name === 'Day of Judgment' || c.base.name === 'Sunset Revelry')).toBe(true);
    expect(plan.outCards.some((c) => c.base.name === 'Colossal Angel')).toBe(true);
    expect(plan.newMainDeck.length).toBe(60);
    expect(plan.newSideboard.length).toBe(15);
  });

  it('applies explicit matchup plans when opponentArchetype matches', () => {
    const plains = makeCard('Plains', {
      manaValue: 0,
      colors: [],
      supertypes: [Supertype.Basic],
      cardTypes: [CardType.Land],
      power: null,
      toughness: null,
    });
    const bear = makeCard('Grizzly Bear');
    const removal = makeCard('Fatal Push', { cardTypes: [CardType.Instant], oracleText: 'Destroy target creature.' });
    const negate = makeCard('Negate', { cardTypes: [CardType.Instant], oracleText: 'Counter target noncreature spell.' });

    const mainDeck = [
      ...makePoolEntries(24, 'land', plains),
      ...makePoolEntries(34, 'bear', bear),
      ...makePoolEntries(2, 'push', removal),
    ];
    const sideboard = [
      ...makePoolEntries(2, 'negate', negate),
      ...makePoolEntries(13, 'sb', bear),
    ];

    const plan = computeSideboardPlan(mainDeck, sideboard, [], true, {
      opponentArchetype: 'UW Control',
      explicitPlans: [
        {
          opponentArchetype: 'UW Control',
          inCards: ['Negate', 'Negate'],
          outCards: ['Fatal Push', 'Fatal Push'],
          reason: 'Cut dead removal for Negate vs UW Control.',
        },
      ],
    });

    expect(plan.inCards.map((c) => c.base.name)).toEqual(['Negate', 'Negate']);
    expect(plan.outCards.map((c) => c.base.name)).toEqual(['Fatal Push', 'Fatal Push']);
    expect(plan.reasonSummary).toContain('UW Control');
  });
});
