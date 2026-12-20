/**
 * Commander Tabletop Simulator — Event-Sourced Rules Auditor CLI
 *
 * Standalone local CLI wrapping tests/sim/ (botPolicies, invariants) and
 * src/engine/ to audit games step-by-step against CardContracts and MTG rules.
 *
 * Usage:
 *   npx tsx tests/sim/auditor/cli.ts --format=commander --games=5 --check=all
 *   npx tsx tests/sim/auditor/cli.ts --format=60card --seed=42 --check=triggers --report
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createBloodMoon,
  createGalvanicDischarge,
  createGuideOfSouls,
  createOcelotPride,
  createPheliaExuberantShepherd,
  createRestInPeace,
  createWinotaJoinerOfForces,
} from '../../../src/data/cardPrimitives';
import { applyAiSideboardToSession } from '../../../src/engine/ai/sideboard';
import { getEngineConfigOverridesForFormat } from '../../../src/data/formats';
import { parseManaCost } from '../../../src/engine/mana';
import { dispatchAction } from '../../../src/engine/priority';
import { createRngState } from '../../../src/engine/rng';
import { createSideboardSession, validateSideboardSession } from '../../../src/engine/sideboard';
import { createInitialGameState } from '../../../src/engine/state';
import { advanceStep } from '../../../src/engine/turn';
import {
  AbilityKind,
  CardType,
  Color,
  CostComponentKind,
  EffectPrimitiveKind,
  EventType,
  Keyword,
  ManaType,
  Supertype,
  TurnStep,
  Zone,
  type Action,
  type CardCharacteristics,
  type DeckCardEntry,
  type GameState,
  type PlayerDeckInput,
  type PlayerId,
} from '../../../src/engine/types';
import {
  chooseAndDispatchSafeBotAction,
  createHeuristicBot,
  createRandomFuzzBot,
  getPriorityWindowKey,
  type BotPolicy,
} from '../botPolicies';
import { assertSbaQuiescence } from '../invariants';
import type { SimBotMode } from '../runner';
import { loadCardContracts, type CardContractsCache } from './cardContracts';
import {
  parseAuditCheckSelection,
  runAuditChecks,
  type AuditCheckSelection,
  type AuditFormatMode,
  type AuditViolation,
} from './checks';
import { createAuditLedger } from './ledger';
import {
  formatPhoneReadableReport,
  groupViolations,
  saveAuditFailureDump,
  type AuditBatchSummary,
  type DeckCoverageEntry,
} from './report';
import type { SemanticJudgeOptions } from './semanticJudge';

export function normalizeAuditFormat(raw: string): AuditFormatMode | null {
  const val = raw.trim().toLowerCase();
  if (
    val === 'commander' ||
    val === 'edh4' ||
    val === 'cali' ||
    val === 'commander_4p' ||
    val === 'commander_2p'
  ) {
    return 'commander';
  }
  if (val === 'standard' || val === 'standard_2p') return 'standard';
  if (val === 'modern') return 'modern';
  if (val === 'pioneer') return 'pioneer';
  if (val === 'legacy') return 'legacy';
  if (val === '60card' || val === 'duel60') return '60card';
  return null;
}

export interface ParsedAuditorCliArgs {
  readonly format: AuditFormatMode;
  readonly games: number;
  readonly maxTurns: number;
  readonly seed?: number;
  readonly check: AuditCheckSelection;
  readonly reportOnly: boolean;
  readonly bot: SimBotMode;
  readonly failureOutputDir: string;
  readonly bo3?: boolean;
  readonly decks?: readonly PlayerDeckInput[];
  readonly semanticJudge?: boolean;
  readonly semanticJudgeModel?: string;
  readonly semanticJudgeEndpoint?: string;
  readonly semanticJudgeOptions?: SemanticJudgeOptions;
}

export interface CardActivityCounts {
  drawn: number;
  cast: number;
  triggered: number;
  resolved: number;
  unhandledClause: number;
}

export interface AuditedGameResult {
  readonly seed: number;
  readonly turnsPlayed: number;
  readonly actionsExecuted: number;
  readonly winnerId: PlayerId | null;
  readonly violations: readonly AuditViolation[];
  readonly dumpPath?: string;
  readonly finalState?: GameState;
  readonly cardActivity?: Readonly<Record<string, CardActivityCounts>>;
}

export function parseAuditorCliArgs(argv: readonly string[]): ParsedAuditorCliArgs {
  let format: AuditFormatMode = 'commander';
  let games = 10;
  let maxTurns = 120;
  let seed: number | undefined;
  let check: AuditCheckSelection = 'all';
  let reportOnly = false;
  let bot: SimBotMode = 'heuristic';
  let failureOutputDir = path.join('tests', 'sim', 'failures');
  let bo3 = false;
  let semanticJudge = false;
  let semanticJudgeModel: string | undefined;
  let semanticJudgeEndpoint: string | undefined;

  for (const arg of argv) {
    if (arg === '--report') {
      reportOnly = true;
    } else if (arg === '--bo3') {
      bo3 = true;
    } else if (arg === '--semantic-judge') {
      semanticJudge = true;
    } else if (arg.startsWith('--semantic-judge-model=')) {
      const val = arg.slice('--semantic-judge-model='.length).trim();
      if (val) semanticJudgeModel = val;
    } else if (arg.startsWith('--semantic-judge-endpoint=')) {
      const val = arg.slice('--semantic-judge-endpoint='.length).trim();
      if (val) semanticJudgeEndpoint = val;
    } else if (arg.startsWith('--format=')) {
      const normalized = normalizeAuditFormat(arg.slice('--format='.length));
      if (normalized !== null) format = normalized;
    } else if (arg.startsWith('--games=')) {
      const n = Number.parseInt(arg.slice('--games='.length), 10);
      if (Number.isInteger(n) && n > 0) games = n;
    } else if (arg.startsWith('--max-turns=')) {
      const n = Number.parseInt(arg.slice('--max-turns='.length), 10);
      if (Number.isInteger(n) && n > 0) maxTurns = n;
    } else if (arg.startsWith('--seed=')) {
      const n = Number.parseInt(arg.slice('--seed='.length), 10);
      if (Number.isInteger(n)) seed = n;
    } else if (arg.startsWith('--check=')) {
      check = parseAuditCheckSelection(arg.slice('--check='.length));
    } else if (arg.startsWith('--bot=')) {
      const val = arg.slice('--bot='.length);
      if (val === 'heuristic' || val === 'fuzz' || val === 'mixed') bot = val;
    } else if (arg.startsWith('--failures-dir=')) {
      failureOutputDir = arg.slice('--failures-dir='.length);
    }
  }

  return {
    format,
    games,
    maxTurns,
    ...(seed !== undefined ? { seed } : {}),
    check,
    reportOnly,
    bot,
    failureOutputDir,
    bo3,
    semanticJudge,
    ...(semanticJudgeModel !== undefined ? { semanticJudgeModel } : {}),
    ...(semanticJudgeEndpoint !== undefined ? { semanticJudgeEndpoint } : {}),
  };
}

function makeBasicLand(name: string, color: Color, mana: ManaType): CardCharacteristics {
  return {
    name,
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [color],
    supertypes: [Supertype.Basic],
    cardTypes: [CardType.Land],
    subtypes: [name],
    oracleText: `{T}: Add {${mana}}.`,
    abilities: [
      {
        id: `tap_${mana.toLowerCase()}`,
        kind: AbilityKind.Mana,
        text: `{T}: Add {${mana}}.`,
        costs: [{ kind: CostComponentKind.TapSource }],
        produces: { [mana]: 1 },
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

function makeDryadArbor(): CardCharacteristics {
  return {
    name: 'Dryad Arbor',
    manaCost: null,
    manaValue: 0,
    colors: [Color.Green],
    colorIdentity: [Color.Green],
    supertypes: [],
    cardTypes: [CardType.Land, CardType.Creature],
    subtypes: ['Forest', 'Dryad'],
    oracleText: '{T}: Add {G}.',
    abilities: [
      {
        id: 'tap_g',
        kind: AbilityKind.Mana,
        text: '{T}: Add {G}.',
        costs: [{ kind: CostComponentKind.TapSource }],
        produces: { [ManaType.Green]: 1 },
      },
    ],
    keywords: [],
    power: 1,
    toughness: 1,
    loyalty: null,
    defense: null,
  };
}

function makeCreature(
  name: string,
  cost: string,
  color: Color,
  power: number,
  toughness: number,
  keywords: readonly Keyword[] = [],
  isLegendary = false,
): CardCharacteristics {
  const manaCost = parseManaCost(cost);
  return {
    name,
    manaCost,
    manaValue:
      manaCost.generic + manaCost.W + manaCost.U + manaCost.B + manaCost.R + manaCost.G + manaCost.C,
    colors: [color],
    colorIdentity: [color],
    supertypes: isLegendary ? [Supertype.Legendary] : [],
    cardTypes: [CardType.Creature],
    subtypes: ['Soldier'],
    oracleText: keywords.join(', '),
    abilities: [],
    keywords,
    power,
    toughness,
    loyalty: null,
    defense: null,
  };
}

function makeArcSpark(mana: ManaType, color: Color): CardCharacteristics {
  const manaCost = parseManaCost(`{${mana}}`);
  return {
    name: 'Arc Spark',
    manaCost,
    manaValue: 1,
    colors: [color],
    colorIdentity: [color],
    supertypes: [],
    cardTypes: [CardType.Instant],
    subtypes: [],
    oracleText: 'Deal 2 damage to any target.',
    abilities: [
      {
        id: 'arc_spark_spell',
        kind: AbilityKind.Spell,
        text: 'Deal 2 damage to any target.',
        targetSpecs: [
          {
            id: 'any_target',
            allowedKinds: ['PLAYER', 'OBJECT'],
            objectFilter: { zones: [Zone.Battlefield], cardTypes: [CardType.Creature] },
            minTargets: 1,
            maxTargets: 1,
          },
        ],
        effects: [
          {
            kind: EffectPrimitiveKind.DealDamage,
            recipient: { kind: 'TARGET', targetIndex: 0 },
            amount: 2,
          },
        ],
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

/**
 * Builds format-accurate decks exercising Guide of Souls, Phelia, animated creature-lands
 * (Dryad Arbor), instants, creatures, and strict 100-card Commander / 60+15 60-card pools.
 */
export function buildAuditorDecks(format: AuditFormatMode): readonly PlayerDeckInput[] {
  const plains = makeBasicLand('Plains', Color.White, ManaType.White);
  const dryadArbor = makeDryadArbor();
  const guide = createGuideOfSouls();
  const phelia = createPheliaExuberantShepherd();
  const scout = makeCreature('Swift Scout', '{W}', Color.White, 2, 1, [Keyword.Haste]);
  const bear = makeCreature('Stalwart Bear', '{1}{W}', Color.White, 2, 2, []);
  const flyer = makeCreature('Sky Striker', '{2}{W}', Color.White, 3, 2, [Keyword.Flying]);
  const spark = makeArcSpark(ManaType.White, Color.White);

  if (format === 'commander') {
    const mountain = makeBasicLand('Mountain', Color.Red, ManaType.Red);
    const forest = makeBasicLand('Forest', Color.Green, ManaType.Green);
    const island = makeBasicLand('Island', Color.Blue, ManaType.Blue);

    const buildSingletonCommander = (
      id: PlayerId,
      name: string,
      commanderName: string,
      color: Color,
      land: CardCharacteristics,
      mana: ManaType,
      commanderKeywords: readonly Keyword[],
      subtypes: readonly string[],
      signatureCards: readonly CardCharacteristics[],
    ): PlayerDeckInput => {
      const cmd: DeckCardEntry = {
        cardDefId: `${id}_cmd`,
        base: {
          ...makeCreature(commanderName, `{2}{${mana}}`, color, 4, 4, commanderKeywords, true),
          subtypes: [...subtypes],
        },
      };
      const lib: DeckCardEntry[] = [];
      for (let i = 0; i < 37; i += 1) {
        lib.push({ cardDefId: `${id}_land_${i}`, base: land });
      }
      for (let i = 0; i < signatureCards.length; i += 1) {
        lib.push({ cardDefId: `${id}_sig_${i}`, base: signatureCards[i]! });
      }
      // Fill remaining slots up to 99 with distinct singleton cards
      let fillIdx = 1;
      while (lib.length < 99) {
        const mv = (fillIdx % 5) + 1;
        const cost = mv <= 1 ? `{${mana}}` : `{${mv - 1}}{${mana}}`;
        const isSpell = fillIdx % 4 === 0;
        lib.push({
          cardDefId: `${id}_card_${fillIdx}`,
          base: isSpell
            ? makeArcSpark(mana, color)
            : {
                ...makeCreature(
                  `${name} Recruit #${fillIdx}`,
                  cost,
                  color,
                  Math.max(1, mv),
                  Math.max(1, mv),
                  fillIdx % 3 === 0 ? [Keyword.Haste] : [],
                ),
                subtypes: [...subtypes],
              },
        });
        fillIdx += 1;
      }
      return {
        playerId: id,
        name,
        commanders: [cmd],
        library: lib,
        sideboard: [],
      };
    };

    return [
      buildSingletonCommander(
        'p1',
        'Krenko, Mob Boss (Goblins)',
        'Krenko, Mob Boss',
        Color.Red,
        mountain,
        ManaType.Red,
        [Keyword.Haste],
        ['Goblin', 'Warrior'],
        [makeArcSpark(ManaType.Red, Color.Red)],
      ),
      buildSingletonCommander(
        'p2',
        'Lathril, Blade of the Elves',
        'Lathril, Blade of the Elves',
        Color.Green,
        forest,
        ManaType.Green,
        [Keyword.Menace],
        ['Elf', 'Noble'],
        [dryadArbor],
      ),
      buildSingletonCommander(
        'p3',
        'Winota, Joiner of Forces',
        'Winota, Joiner of Forces',
        Color.White,
        plains,
        ManaType.White,
        [Keyword.Vigilance],
        ['Human', 'Warrior'],
        [guide, phelia, scout, bear, flyer],
      ),
      buildSingletonCommander(
        'p4',
        'Talrand, Sky Summoner',
        'Talrand, Sky Summoner',
        Color.Blue,
        island,
        ManaType.Blue,
        [Keyword.Flying],
        ['Merfolk', 'Wizard'],
        [makeArcSpark(ManaType.Blue, Color.Blue)],
      ),
    ];
  }

  // 60-card + 15-card sideboard format (Boros Energy Modern pool with Ocelot Pride, Rest in Peace, Blood Moon, Winota, Galvanic Discharge)
  const mountain = makeBasicLand('Mountain', Color.Red, ManaType.Red);
  const ocelotPride = createOcelotPride();
  const restInPeace = createRestInPeace();
  const winota = createWinotaJoinerOfForces();
  const bloodMoon = createBloodMoon();
  const galvanicDischarge = createGalvanicDischarge();

  const make60Deck = (id: PlayerId, name: string): PlayerDeckInput => {
    const lib: DeckCardEntry[] = [];
    for (let i = 0; i < 14; i += 1) lib.push({ cardDefId: `${id}_plains_${i}`, base: plains });
    for (let i = 0; i < 8; i += 1) lib.push({ cardDefId: `${id}_mountain_${i}`, base: mountain });
    for (let i = 0; i < 2; i += 1) lib.push({ cardDefId: `${id}_arbor_${i}`, base: dryadArbor });
    for (let i = 0; i < 4; i += 1) lib.push({ cardDefId: `${id}_guide_${i}`, base: guide });
    for (let i = 0; i < 4; i += 1) lib.push({ cardDefId: `${id}_phelia_${i}`, base: phelia });
    for (let i = 0; i < 4; i += 1) lib.push({ cardDefId: `${id}_ocelot_${i}`, base: ocelotPride });
    for (let i = 0; i < 4; i += 1) lib.push({ cardDefId: `${id}_galvanic_${i}`, base: galvanicDischarge });
    for (let i = 0; i < 6; i += 1) lib.push({ cardDefId: `${id}_scout_${i}`, base: scout });
    for (let i = 0; i < 4; i += 1) lib.push({ cardDefId: `${id}_bear_${i}`, base: bear });
    for (let i = 0; i < 4; i += 1) lib.push({ cardDefId: `${id}_flyer_${i}`, base: flyer });
    for (let i = 0; i < 2; i += 1) lib.push({ cardDefId: `${id}_rip_${i}`, base: restInPeace });
    for (let i = 0; i < 2; i += 1) lib.push({ cardDefId: `${id}_bm_${i}`, base: bloodMoon });
    for (let i = 0; i < 2; i += 1) lib.push({ cardDefId: `${id}_winota_${i}`, base: winota });

    const sb: DeckCardEntry[] = [];
    for (let i = 0; i < 15; i += 1) {
      sb.push({
        cardDefId: `${id}_sb_hate_${i}`,
        base: makeCreature(`Sideboard Tech ${i}`, '{1}{W}', Color.White, 2, 2, []),
      });
    }
    return { playerId: id, name, commanders: [], library: lib, sideboard: sb };
  };

  if (format === 'standard') {
    const makeStandardDeck = (
      id: PlayerId,
      name: string,
      threat: CardCharacteristics,
    ): PlayerDeckInput => {
      const lib: DeckCardEntry[] = [];
      for (let i = 0; i < 24; i += 1) lib.push({ cardDefId: `${id}_plains_${i}`, base: plains });
      for (let i = 0; i < 12; i += 1) lib.push({ cardDefId: `${id}_scout_${i}`, base: scout });
      for (let i = 0; i < 10; i += 1) lib.push({ cardDefId: `${id}_bear_${i}`, base: bear });
      for (let i = 0; i < 8; i += 1) lib.push({ cardDefId: `${id}_threat_${i}`, base: threat });
      for (let i = 0; i < 6; i += 1) lib.push({ cardDefId: `${id}_spark_${i}`, base: spark });
      const sb: DeckCardEntry[] = Array.from({ length: 15 }, (_, i) => ({
        cardDefId: `${id}_sb_${i}`,
        base: makeCreature(`Standard Sideboard ${i}`, '{1}{W}', Color.White, 2, 2, []),
      }));
      return { playerId: id, name, commanders: [], library: lib, sideboard: sb };
    };

    return [
      makeStandardDeck('p1', 'Standard Mono-White Aggro', flyer),
      makeStandardDeck(
        'p2',
        'Standard Boros Tokens',
        makeCreature('Resolute Reinforcements', '{1}{W}', Color.White, 2, 2, [Keyword.Flash]),
      ),
      makeStandardDeck(
        'p3',
        'Standard Azorius Tempo',
        makeCreature('Spyglass Siren', '{W}', Color.White, 2, 1, [Keyword.Flying]),
      ),
    ];
  }

  if (format === 'pioneer') {
    const makePioneerDeck = (
      id: PlayerId,
      name: string,
      threat: CardCharacteristics,
    ): PlayerDeckInput => {
      const lib: DeckCardEntry[] = [];
      for (let i = 0; i < 24; i += 1) lib.push({ cardDefId: `${id}_plains_${i}`, base: plains });
      for (let i = 0; i < 12; i += 1) lib.push({ cardDefId: `${id}_scout_${i}`, base: scout });
      for (let i = 0; i < 10; i += 1) lib.push({ cardDefId: `${id}_bear_${i}`, base: bear });
      for (let i = 0; i < 8; i += 1) lib.push({ cardDefId: `${id}_threat_${i}`, base: threat });
      for (let i = 0; i < 6; i += 1) lib.push({ cardDefId: `${id}_spark_${i}`, base: spark });
      const sb: DeckCardEntry[] = Array.from({ length: 15 }, (_, i) => ({
        cardDefId: `${id}_sb_${i}`,
        base: makeCreature(`Pioneer Sideboard ${i}`, '{1}{W}', Color.White, 2, 2, []),
      }));
      return { playerId: id, name, commanders: [], library: lib, sideboard: sb };
    };

    return [
      makePioneerDeck('p1', 'Pioneer Mono-White Humans', flyer),
      makePioneerDeck(
        'p2',
        'Pioneer Boros Convoke',
        makeCreature('Venerated Loxodon', '{4}{W}', Color.White, 4, 4, [Keyword.Vigilance]),
      ),
      makePioneerDeck(
        'p3',
        'Pioneer Azorius Spirits',
        makeCreature('Spell Queller', '{1}{W}', Color.White, 2, 3, [Keyword.Flying, Keyword.Flash]),
      ),
    ];
  }

  if (format === 'legacy') {
    const makeLegacyDeck = (
      id: PlayerId,
      name: string,
      threat: CardCharacteristics,
    ): PlayerDeckInput => {
      const lib: DeckCardEntry[] = [];
      for (let i = 0; i < 22; i += 1) lib.push({ cardDefId: `${id}_plains_${i}`, base: plains });
      for (let i = 0; i < 2; i += 1) lib.push({ cardDefId: `${id}_arbor_${i}`, base: dryadArbor });
      for (let i = 0; i < 12; i += 1) lib.push({ cardDefId: `${id}_scout_${i}`, base: scout });
      for (let i = 0; i < 10; i += 1) lib.push({ cardDefId: `${id}_bear_${i}`, base: bear });
      for (let i = 0; i < 8; i += 1) lib.push({ cardDefId: `${id}_threat_${i}`, base: threat });
      for (let i = 0; i < 6; i += 1) lib.push({ cardDefId: `${id}_spark_${i}`, base: spark });
      const sb: DeckCardEntry[] = Array.from({ length: 15 }, (_, i) => ({
        cardDefId: `${id}_sb_${i}`,
        base: makeCreature(`Legacy Sideboard ${i}`, '{1}{W}', Color.White, 2, 2, []),
      }));
      return { playerId: id, name, commanders: [], library: lib, sideboard: sb };
    };

    return [
      makeLegacyDeck('p1', 'Legacy Death & Taxes', phelia),
      makeLegacyDeck(
        'p2',
        'Legacy White Stompy',
        makeCreature('Solitude', '{3}{W}{W}', Color.White, 3, 2, [Keyword.Flash, Keyword.Lifelink]),
      ),
    ];
  }

  if (format === 'modern' || format === '60card') {
    return [make60Deck('p1', 'Boros Energy P1'), make60Deck('p2', 'Boros Energy P2')];
  }

  throw new Error(
    `No decks registered for format "${format}". Valid formats with decks: commander, standard, modern, pioneer, legacy, 60card.`,
  );
}

function getActingPlayerId(state: GameState): PlayerId | null {
  if (state.gameOver) return null;
  if (state.pendingChoice !== null) return state.pendingChoice.playerId;
  if (
    state.step === TurnStep.DeclareAttackers &&
    state.combat !== null &&
    !state.combat.attackersDeclared
  ) {
    return state.activePlayerId;
  }
  if (
    state.step === TurnStep.DeclareBlockers &&
    state.combat !== null &&
    state.combat.defendersPendingBlockDeclaration.length > 0
  ) {
    return state.combat.defendersPendingBlockDeclaration[0] ?? null;
  }
  return state.priorityPlayerId;
}

function cloneDeckForSeat(deck: PlayerDeckInput, seatId: PlayerId): PlayerDeckInput {
  return {
    ...deck,
    playerId: seatId,
  };
}

/**
 * Builds a deterministic round-robin matchup schedule across all registered decks
 * so every deck gets balanced representation across `--games`.
 */
export function buildRoundRobinMatchupSchedule(
  decks: readonly PlayerDeckInput[],
  playersPerGame: 2 | 4,
): readonly (readonly PlayerDeckInput[])[] {
  if (decks.length === 0) return [];
  if (playersPerGame === 2) {
    if (decks.length === 1) {
      const d = decks[0]!;
      return [[cloneDeckForSeat(d, 'p1'), cloneDeckForSeat(d, 'p2')]];
    }
    const pairs: (readonly PlayerDeckInput[])[] = [];
    for (let i = 0; i < decks.length; i += 1) {
      for (let j = 0; j < decks.length; j += 1) {
        if (i === j) continue;
        pairs.push([cloneDeckForSeat(decks[i]!, 'p1'), cloneDeckForSeat(decks[j]!, 'p2')]);
      }
    }
    return pairs;
  }

  // 4-player pods: rotate seatings deterministically so every deck appears in every seat evenly
  const seatIds: readonly PlayerId[] = ['p1', 'p2', 'p3', 'p4'];
  const pods: (readonly PlayerDeckInput[])[] = [];
  for (let offset = 0; offset < decks.length; offset += 1) {
    const pod = seatIds.map((seatId, seatIdx) =>
      cloneDeckForSeat(decks[(offset + seatIdx) % decks.length]!, seatId),
    );
    pods.push(pod);
  }
  return pods;
}

export function runAuditedGame(params: {
  readonly format: AuditFormatMode;
  readonly seed: number;
  readonly maxTurns: number;
  readonly check: AuditCheckSelection;
  readonly bot: SimBotMode;
  readonly contracts: CardContractsCache;
  readonly reportOnly: boolean;
  readonly failureOutputDir: string;
  readonly decks?: readonly PlayerDeckInput[];
  readonly semanticJudge?: boolean;
  readonly semanticJudgeOptions?: SemanticJudgeOptions;
}): AuditedGameResult {
  const decks = params.decks ?? buildAuditorDecks(params.format);
  const configOverrides = getEngineConfigOverridesForFormat(
    params.format === 'commander' ? 'EDH4' : 'DUEL60',
  );
  const init = createInitialGameState(decks, params.seed, configOverrides);
  const initialState = init.state;

  const ledger = createAuditLedger();
  ledger.recordEvents(initialState, init.events);

  // Advance out of initial Untap into Turn 1 Upkeep
  const stepped0 = advanceStep(initialState);
  let state = stepped0.nextState;
  ledger.recordEvents(state, stepped0.events);

  let botRng = createRngState((params.seed ^ 0x9e3779b9) >>> 0);
  const heuristicBot = createHeuristicBot();
  const fuzzBot = createRandomFuzzBot();
  const pickPolicy = (idx: number): BotPolicy =>
    params.bot === 'heuristic'
      ? heuristicBot
      : params.bot === 'fuzz'
        ? fuzzBot
        : idx % 2 === 0
          ? heuristicBot
          : fuzzBot;

  const actionTrace: Action[] = [];
  const maxTotalActions = Math.max(params.maxTurns * decks.length * 40, 200);
  let lastPrioWindowKey = '';
  const rejectedActionKeys = new Set<string>();

  for (let i = 0; i < maxTotalActions; i += 1) {
    if (state.gameOver || state.turnNumber > params.maxTurns) {
      break;
    }

    const actor = getActingPlayerId(state);
    if (actor === null) {
      const adv = advanceStep(state);
      state = adv.nextState;
      ledger.recordEvents(state, adv.events);
      continue;
    }

    const prioWindowKey = getPriorityWindowKey(state, actor);
    if (prioWindowKey !== lastPrioWindowKey) {
      lastPrioWindowKey = prioWindowKey;
      rejectedActionKeys.clear();
    }

    const idx = Math.max(0, state.turnOrder.indexOf(actor));
    const safe = chooseAndDispatchSafeBotAction(
      pickPolicy(idx),
      state,
      actor,
      botRng,
      rejectedActionKeys,
    );
    botRng = safe.nextRng;
    if (safe.action === null || safe.result === null) {
      break;
    }

    ledger.recordAction(state, safe.action);
    actionTrace.push(safe.action);

    if (safe.result.errors.length > 0) {
      break;
    }

    state = safe.result.nextState;
    ledger.recordEvents(state, safe.result.events);
    ledger.recordSbaCheck(state, assertSbaQuiescence(state).length);
  }

  ledger.recordLayerEval(state);

  const violations = runAuditChecks(
    {
      seed: params.seed,
      format: params.format,
      ledger,
      contracts: params.contracts,
      initialDecks: decks,
      initialState,
      finalState: state,
      ...(params.semanticJudge !== undefined ? { semanticJudge: params.semanticJudge } : {}),
      ...(params.semanticJudgeOptions !== undefined
        ? { semanticJudgeOptions: params.semanticJudgeOptions }
        : {}),
    },
    params.check,
  );

  let dumpPath: string | undefined;
  if (violations.length > 0 && !params.reportOnly) {
    dumpPath = saveAuditFailureDump(params.failureOutputDir, {
      seed: params.seed,
      format: params.format,
      check: params.check,
      turnsPlayed: state.turnNumber,
      actionsExecuted: actionTrace.length,
      violations,
      ledgerTail: ledger.toSerializableEntries(150),
      actionTraceTail: actionTrace.slice(-80),
      finalState: state,
    });
  }

  const cardActivity: Record<string, CardActivityCounts> = {};
  const unhandledClausesSet = new Set<string>();
  const bumpCard = (name: string | undefined, field: keyof CardActivityCounts): void => {
    if (!name) return;
    const cur = cardActivity[name] ?? {
      drawn: 0,
      cast: 0,
      triggered: 0,
      resolved: 0,
      unhandledClause: 0,
    };
    cur[field] += 1;
    cardActivity[name] = cur;
  };
  const isKeywordOnlyOracleText = (text: string): boolean => {
    const cleaned = text
      .replace(/\([^)]*\)/g, '')
      .replace(/\b(?:flying|first strike|double strike|deathtouch|haste|hexproof|indestructible|lifelink|menace|reach|trample|vigilance|flash|defender|shroud|ward|prowess)\b/gi, '')
      .replace(/[,;.\s]+/g, '');
    return cleaned.length === 0;
  };
  const checkUnhandledObj = (obj: GameState['objects'][string] | undefined): void => {
    if (!obj || obj.isToken) return;
    const text = obj.base.oracleText?.trim();
    if (!text || isKeywordOnlyOracleText(text)) return;
    const hasUnparsed =
      obj.base.compileCoverage === 'PARTIAL' ||
      (obj.base.unparsedClauses?.length ?? 0) > 0 ||
      (obj.base.compileCoverage === undefined && obj.base.abilities.length === 0);
    if (hasUnparsed) {
      bumpCard(obj.base.name, 'unhandledClause');
      const snippet = obj.base.unparsedClauses?.[0] ?? text;
      unhandledClausesSet.add(`${obj.base.name}: ${snippet.slice(0, 80)}`);
    }
  };
  for (const entry of ledger.getEntries()) {
    const ev = entry.event;
    if (!ev) continue;
    const snap = entry.stateSnapshot ?? state;
    if (ev.type === EventType.CardDrawn && ev.objectId) {
      bumpCard(snap.objects[ev.objectId]?.base.name, 'drawn');
    } else if (ev.type === EventType.SpellCast && ev.objectId) {
      const obj = snap.objects[ev.objectId];
      bumpCard(obj?.base.name, 'cast');
      checkUnhandledObj(obj);
    } else if (ev.type === EventType.EntersBattlefield && ev.objectId) {
      checkUnhandledObj(snap.objects[ev.objectId]);
    } else if (ev.type === EventType.TriggerPutOnStack && ev.sourceId) {
      bumpCard(snap.objects[ev.sourceId]?.base.name, 'triggered');
    } else if (ev.type === EventType.StackItemResolved) {
      const obj = ev.sourceId ? snap.objects[ev.sourceId] : undefined;
      const name =
        typeof ev.details?.sourceName === 'string'
          ? ev.details.sourceName
          : obj?.base.name;
      bumpCard(name, 'resolved');
      checkUnhandledObj(obj);
    }
  }

  return {
    seed: params.seed,
    turnsPlayed: state.turnNumber,
    actionsExecuted: actionTrace.length,
    winnerId: state.winnerId,
    violations,
    ...(dumpPath !== undefined ? { dumpPath } : {}),
    finalState: state,
    cardActivity,
  };
}

function collectObservedOpponentCards(
  state: GameState | undefined,
  opponentId: PlayerId,
): readonly CardCharacteristics[] {
  if (!state) return [];
  const observed: CardCharacteristics[] = [];
  const publicZones = new Set([Zone.Battlefield, Zone.Graveyard, Zone.Exile, Zone.Stack]);
  for (const obj of Object.values(state.objects)) {
    if (obj.ownerId === opponentId && publicZones.has(obj.zone)) {
      observed.push(obj.base);
    }
  }
  return observed;
}

export function runBo3AuditedMatch(params: {
  readonly seed: number;
  readonly maxTurns: number;
  readonly check: AuditCheckSelection;
  readonly bot: SimBotMode;
  readonly contracts: CardContractsCache;
  readonly reportOnly: boolean;
  readonly failureOutputDir: string;
  readonly decks: readonly PlayerDeckInput[];
  readonly semanticJudge?: boolean;
  readonly semanticJudgeOptions?: SemanticJudgeOptions;
}): AuditedGameResult {
  let currentDecks = params.decks;
  const wins: Record<string, number> = { p1: 0, p2: 0 };
  const allViolations: AuditViolation[] = [];
  let totalTurns = 0;
  let totalActions = 0;
  let lastWinner: PlayerId | null = null;
  let lastDumpPath: string | undefined;
  const matchCardActivity: Record<string, CardActivityCounts> = {};

  for (let gameIdx = 0; gameIdx < 3; gameIdx += 1) {
    const gameSeed = params.seed * 10 + gameIdx;
    const res = runAuditedGame({
      format: '60card',
      seed: gameSeed,
      maxTurns: params.maxTurns,
      check: params.check,
      bot: params.bot,
      contracts: params.contracts,
      reportOnly: params.reportOnly,
      failureOutputDir: params.failureOutputDir,
      decks: currentDecks,
      ...(params.semanticJudge !== undefined ? { semanticJudge: params.semanticJudge } : {}),
      ...(params.semanticJudgeOptions !== undefined
        ? { semanticJudgeOptions: params.semanticJudgeOptions }
        : {}),
    });

    totalTurns += res.turnsPlayed;
    totalActions += res.actionsExecuted;
    allViolations.push(...res.violations);
    if (res.cardActivity) {
      for (const [name, counts] of Object.entries(res.cardActivity)) {
        const cur = matchCardActivity[name] ?? {
          drawn: 0,
          cast: 0,
          triggered: 0,
          resolved: 0,
          unhandledClause: 0,
        };
        cur.drawn += counts.drawn;
        cur.cast += counts.cast;
        cur.triggered += counts.triggered;
        cur.resolved += counts.resolved;
        cur.unhandledClause += counts.unhandledClause;
        matchCardActivity[name] = cur;
      }
    }
    if (res.dumpPath) lastDumpPath = res.dumpPath;
    if (res.winnerId === 'p1' || res.winnerId === 'p2') {
      wins[res.winnerId] = (wins[res.winnerId] ?? 0) + 1;
      lastWinner = res.winnerId;
    }

    if ((wins.p1 ?? 0) >= 2 || (wins.p2 ?? 0) >= 2 || gameIdx === 2) {
      break;
    }

    // Between-game AI sideboarding + legality & zero-leakage checks
    const p1Deck = currentDecks[0]!;
    const p2Deck = currentDecks[1]!;
    const p1Session = createSideboardSession(p1Deck, { format: 'STANDARD_2P' });
    const p2Session = createSideboardSession(p2Deck, { format: 'STANDARD_2P' });

    const p1Observed = collectObservedOpponentCards(res.finalState, 'p2');
    const p2Observed = collectObservedOpponentCards(res.finalState, 'p1');
    const p1OnPlay = res.winnerId === 'p2';
    const p2OnPlay = res.winnerId === 'p1';

    const p1Boarded = applyAiSideboardToSession(p1Session, p1Observed, p1OnPlay);
    const p2Boarded = applyAiSideboardToSession(p2Session, p2Observed, p2OnPlay);

    for (const [label, session] of [
      ['p1', p1Boarded.session],
      ['p2', p2Boarded.session],
    ] as const) {
      const validation = validateSideboardSession(session);
      if (!validation.valid) {
        allViolations.push({
          checkName: 'format',
          cardNameOrRule: `Bo3 Sideboard Legality (${label})`,
          summary: validation.errors.join('; '),
          seed: gameSeed,
          seq: 0,
          turn: 1,
          step: TurnStep.Untap,
          expected: 'valid >=60 maindeck & <=15 sideboard',
          actual: validation,
        });
      }
    }

    currentDecks = [
      { ...p1Deck, library: p1Boarded.session.maindeck, sideboard: p1Boarded.session.sideboard },
      { ...p2Deck, library: p2Boarded.session.maindeck, sideboard: p2Boarded.session.sideboard },
    ];
  }

  return {
    seed: params.seed,
    turnsPlayed: totalTurns,
    actionsExecuted: totalActions,
    winnerId: (wins.p1 ?? 0) >= 2 ? 'p1' : (wins.p2 ?? 0) >= 2 ? 'p2' : lastWinner,
    violations: allViolations,
    ...(lastDumpPath !== undefined ? { dumpPath: lastDumpPath } : {}),
    cardActivity: matchCardActivity,
  };
}

export function runAuditorBatch(args: ParsedAuditorCliArgs): AuditBatchSummary {
  const contracts = loadCardContracts();
  const registeredDecks = args.decks && args.decks.length > 0 ? args.decks : buildAuditorDecks(args.format);
  const playersPerGame: 2 | 4 = args.format === 'commander' ? 4 : 2;
  const schedule = buildRoundRobinMatchupSchedule(registeredDecks, playersPerGame);

  const coverageWarning =
    args.seed === undefined && args.games < registeredDecks.length
      ? `Warning: --games=${args.games} is smaller than ${registeredDecks.length} registered decks; not all decks will be covered in this run.`
      : undefined;

  const coverageMap = new Map<string, { gamesPlayed: number; violationsFound: number }>();
  const allUniqueCardNames = new Set<string>();
  const aggCardActivity: Record<string, CardActivityCounts> = {};
  for (const d of registeredDecks) {
    coverageMap.set(d.name, { gamesPlayed: 0, violationsFound: 0 });
    for (const c of [...d.commanders, ...d.library, ...(d.sideboard ?? [])]) {
      allUniqueCardNames.add(c.base.name);
    }
  }

  const seeds =
    args.seed !== undefined
      ? [args.seed]
      : Array.from({ length: args.games }, (_, idx) => idx + 1);

  const allViolations: AuditViolation[] = [];
  const dumpPaths: string[] = [];
  let cleanGames = 0;

  const semanticJudgeOptions: SemanticJudgeOptions | undefined =
    args.semanticJudgeOptions ??
    (args.semanticJudge
      ? {
          ...(args.semanticJudgeModel !== undefined ? { model: args.semanticJudgeModel } : {}),
          ...(args.semanticJudgeEndpoint !== undefined
            ? { endpoint: args.semanticJudgeEndpoint }
            : {}),
        }
      : undefined);

  for (let i = 0; i < seeds.length; i += 1) {
    const seed = seeds[i]!;
    const matchupDecks = schedule.length > 0 ? schedule[i % schedule.length] : undefined;
    const res =
      args.bo3 && args.format !== 'commander' && matchupDecks && matchupDecks.length === 2
        ? runBo3AuditedMatch({
            seed,
            maxTurns: args.maxTurns,
            check: args.check,
            bot: args.bot,
            contracts,
            reportOnly: args.reportOnly,
            failureOutputDir: args.failureOutputDir,
            decks: matchupDecks,
            ...(args.semanticJudge !== undefined ? { semanticJudge: args.semanticJudge } : {}),
            ...(semanticJudgeOptions !== undefined ? { semanticJudgeOptions } : {}),
          })
        : runAuditedGame({
            format: args.format,
            seed,
            maxTurns: args.maxTurns,
            check: args.check,
            bot: args.bot,
            contracts,
            reportOnly: args.reportOnly,
            failureOutputDir: args.failureOutputDir,
            ...(matchupDecks !== undefined ? { decks: matchupDecks } : {}),
            ...(args.semanticJudge !== undefined ? { semanticJudge: args.semanticJudge } : {}),
            ...(semanticJudgeOptions !== undefined ? { semanticJudgeOptions } : {}),
          });

    if (matchupDecks) {
      for (const deck of matchupDecks) {
        const cur = coverageMap.get(deck.name) ?? { gamesPlayed: 0, violationsFound: 0 };
        cur.gamesPlayed += 1;
        cur.violationsFound += res.violations.length;
        coverageMap.set(deck.name, cur);
      }
    }

    if (res.cardActivity) {
      for (const [name, counts] of Object.entries(res.cardActivity)) {
        const cur = aggCardActivity[name] ?? {
          drawn: 0,
          cast: 0,
          triggered: 0,
          resolved: 0,
          unhandledClause: 0,
        };
        cur.drawn += counts.drawn;
        cur.cast += counts.cast;
        cur.triggered += counts.triggered;
        cur.resolved += counts.resolved;
        cur.unhandledClause += counts.unhandledClause;
        aggCardActivity[name] = cur;
      }
    }

    if (res.violations.length === 0) {
      cleanGames += 1;
    } else {
      allViolations.push(...res.violations);
      if (res.dumpPath) dumpPaths.push(res.dumpPath);
    }
  }

  const deckCoverage: DeckCoverageEntry[] = [...coverageMap.entries()].map(([deckName, stats]) => ({
    deckName,
    gamesPlayed: stats.gamesPlayed,
    violationsFound: stats.violationsFound,
  }));

  const unexercisedCards = [...allUniqueCardNames]
    .filter((name) => {
      const c = aggCardActivity[name];
      return !c || (c.cast === 0 && c.triggered === 0 && c.resolved === 0);
    })
    .sort((a, b) => a.localeCompare(b));

  const unhandledClauses = [...allUniqueCardNames]
    .filter((name) => (aggCardActivity[name]?.unhandledClause ?? 0) > 0)
    .sort((a, b) => a.localeCompare(b));

  return {
    format: args.format,
    check: args.check,
    gamesRun: seeds.length,
    cleanGames,
    gamesWithViolations: seeds.length - cleanGames,
    totalViolations: allViolations.length,
    grouped: groupViolations(allViolations),
    dumpPaths,
    deckCoverage,
    cardCoverage: {
      totalUniqueCards: allUniqueCardNames.size,
      exercisedCards: allUniqueCardNames.size - unexercisedCards.length,
      unexercisedCards,
      unhandledClauses,
    },
    ...(coverageWarning !== undefined ? { coverageWarning } : {}),
  };
}

function runCli(): void {
  const args = parseAuditorCliArgs(process.argv.slice(2));
  const summary = runAuditorBatch(args);
  console.log(formatPhoneReadableReport(summary));
  process.exitCode = summary.totalViolations > 0 ? 1 : 0;
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  runCli();
}
