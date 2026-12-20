/**
 * Commander Tabletop Simulator — Initial GameState Factory & Turn Order Helpers
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 */

import { createRngState, shuffleArray } from './rng';
import {
  CardType,
  EventType,
  StackItemKind,
  TurnPhase,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type CardDefId,
  type CardInstanceKey,
  type CardObject,
  type GameConfig,
  type GameEvent,
  type GameFormat,
  type GameState,
  type ManaPool,
  type ObjectId,
  type PlayerDeckInput,
  type PlayerId,
  type PlayerState,
  type StackItem,
  type Timestamp,
} from './types';

export function createDefaultConfig(format: GameFormat): GameConfig {
  const base = {
    startingHandSize: 7,
    defaultMaxHandSize: 7,
    commanderDamageThreshold: 21,
    poisonLossThreshold: 10,
    sandboxModeEnabled: false,
    maxSbaIterations: 100,
    maxActionsPerStep: 500,
  };

  switch (format) {
    case 'COMMANDER_4P':
      return {
        ...base,
        format,
        startingLife: 40,
        skipFirstTurnDrawForStartingPlayer: false,
      };
    case 'COMMANDER_2P':
      return {
        ...base,
        format,
        startingLife: 40,
        skipFirstTurnDrawForStartingPlayer: true,
      };
    case 'STANDARD_2P':
      return {
        ...base,
        format,
        startingLife: 20,
        skipFirstTurnDrawForStartingPlayer: true,
      };
  }
}

export function createEmptyManaPool(): ManaPool {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
}

export function createCardObject(params: {
  readonly id: ObjectId;
  readonly cardInstanceKey: CardInstanceKey;
  readonly cardDefId: CardDefId;
  readonly ownerId: PlayerId;
  readonly zone: Zone;
  readonly base: CardCharacteristics;
  readonly backFace?: CardCharacteristics;
  readonly isCommander?: boolean;
  readonly isToken?: boolean;
  readonly isEmblem?: boolean;
  readonly timestamp: Timestamp;
}): CardObject {
  const obj: CardObject = {
    id: params.id,
    cardInstanceKey: params.cardInstanceKey,
    cardDefId: params.cardDefId,
    ownerId: params.ownerId,
    controllerId: params.ownerId,
    zone: params.zone,
    base: params.base,
    ...(params.backFace !== undefined ? { backFace: params.backFace } : {}),
    isTransformed: false,
    isToken: params.isToken ?? false,
    isEmblem: params.isEmblem ?? false,
    isCommander: params.isCommander ?? false,
    tapped: false,
    flipped: false,
    faceDown: false,
    phasedOut: false,
    summoningSick: false,
    damageMarked: 0,
    deathtouchDamageMarked: false,
    counters: {},
    attachedTo: null,
    attachments: [],
    linkedExileIds: [],
    revealedTo: [],
    timestamp: params.timestamp,
    enteredBattlefieldTurn: params.zone === Zone.Battlefield ? 1 : null,
  };
  return obj;
}

export function createInitialGameState(
  decks: readonly PlayerDeckInput[],
  seed: number,
  configOverrides?: Partial<GameConfig>,
): {
  readonly state: GameState;
  readonly events: readonly GameEvent[];
} {
  if (decks.length < 2) {
    throw new Error('At least 2 players are required to initialize a game');
  }

  const inferredFormat: GameFormat =
    configOverrides?.format ??
    (decks.length >= 3
      ? 'COMMANDER_4P'
      : decks.some((d) => d.commanders.length > 0)
        ? 'COMMANDER_2P'
        : 'STANDARD_2P');

  const config: GameConfig = {
    ...createDefaultConfig(inferredFormat),
    ...configOverrides,
  };

  let rng = createRngState(seed);
  let globalTimestamp = 0;
  let nextObjectSeq = 1;
  let nextEventSeq = 1;

  const objects: Record<ObjectId, CardObject> = {};
  const players: Record<PlayerId, PlayerState> = {};
  const command: ObjectId[] = [];
  const turnOrder: PlayerId[] = decks.map((d) => d.playerId);

  for (const deck of decks) {
    const commanderKeys: CardInstanceKey[] = [];
    const commanderCastsFromCommandZone: Record<CardInstanceKey, number> = {};

    deck.commanders.forEach((cmd, idx) => {
      const id: ObjectId = `obj_${nextObjectSeq}`;
      nextObjectSeq += 1;
      globalTimestamp += 1;
      const cardInstanceKey: CardInstanceKey = `cmd_${deck.playerId}_${idx}`;
      commanderKeys.push(cardInstanceKey);
      commanderCastsFromCommandZone[cardInstanceKey] = 0;

      objects[id] = createCardObject({
        id,
        cardInstanceKey,
        cardDefId: cmd.cardDefId,
        ownerId: deck.playerId,
        zone: Zone.Command,
        base: cmd.base,
        ...(cmd.backFace !== undefined ? { backFace: cmd.backFace } : {}),
        isCommander: true,
        timestamp: globalTimestamp,
      });
      command.push(id);
    });

    const rawLibraryIds: ObjectId[] = [];
    deck.library.forEach((entry, idx) => {
      const id: ObjectId = `obj_${nextObjectSeq}`;
      nextObjectSeq += 1;
      globalTimestamp += 1;
      const cardInstanceKey: CardInstanceKey = `card_${deck.playerId}_${idx}`;

      objects[id] = createCardObject({
        id,
        cardInstanceKey,
        cardDefId: entry.cardDefId,
        ownerId: deck.playerId,
        zone: Zone.Library,
        base: entry.base,
        ...(entry.backFace !== undefined ? { backFace: entry.backFace } : {}),
        timestamp: globalTimestamp,
      });
      rawLibraryIds.push(id);
    });

    const shuffled = shuffleArray(rawLibraryIds, rng);
    rng = shuffled.nextRng;

    const handCount = Math.min(config.startingHandSize, shuffled.items.length);
    const handIds = shuffled.items.slice(0, handCount);
    const libraryIds = shuffled.items.slice(handCount);

    for (const cardId of handIds) {
      const existing = objects[cardId];
      if (existing) {
        globalTimestamp += 1;
        objects[cardId] = {
          ...existing,
          zone: Zone.Hand,
          timestamp: globalTimestamp,
        };
      }
    }

    players[deck.playerId] = {
      id: deck.playerId,
      name: deck.name,
      life: config.startingLife,
      lifeGainedThisTurn: 0,
      poisonCounters: 0,
      energyCounters: 0,
      commanderDamageReceived: {},
      commanderCastsFromCommandZone,
      commanderKeys,
      manaPool: createEmptyManaPool(),
      landsPlayedThisTurn: 0,
      maxLandsPerTurn: 1,
      maxHandSize: config.defaultMaxHandSize,
      hasDrawnFromEmptyLibrary: false,
      hasLost: false,
      autoPassPriority: false,
      library: libraryIds,
      hand: handIds,
      graveyard: [],
    };
  }

  const activePlayerId = turnOrder[0] as PlayerId;

  globalTimestamp += 1;
  const gameStartedEvent: GameEvent = {
    id: `evt_${nextEventSeq}`,
    type: EventType.GameStarted,
    timestamp: globalTimestamp,
    turnNumber: 1,
    step: TurnStep.Untap,
    details: { format: config.format, seed, playerCount: decks.length },
  };
  nextEventSeq += 1;

  globalTimestamp += 1;
  const turnStartedEvent: GameEvent = {
    id: `evt_${nextEventSeq}`,
    type: EventType.TurnStarted,
    timestamp: globalTimestamp,
    turnNumber: 1,
    step: TurnStep.Untap,
    playerId: activePlayerId,
  };
  nextEventSeq += 1;

  const events: readonly GameEvent[] = [gameStartedEvent, turnStartedEvent];

  const state: GameState = {
    config,
    rng,
    globalTimestamp,
    turnNumber: 1,
    turnOrder,
    activePlayerIndex: 0,
    activePlayerId,
    priorityPlayerId: null,
    passedPriorityPlayerIds: [],
    phase: TurnPhase.Beginning,
    step: TurnStep.Untap,
    cleanupRetryNeeded: false,
    actionsTakenThisStep: 0,
    players,
    objects,
    battlefield: [],
    exile: [],
    command,
    stack: [],
    pendingTriggers: [],
    continuousEffects: [],
    replacementEffects: [],
    combat: null,
    pendingChoice: null,
    pendingCast: null,
    nextObjectSeq,
    nextEventSeq,
    nextEffectSeq: 1,
    nextStackSeq: 1,
    nextTriggerSeq: 1,
    nextChoiceSeq: 1,
    eventLog: events,
    winnerId: null,
    isDraw: false,
    gameOver: false,
  };

  return { state, events };
}

export function getActivePlayer(state: GameState): PlayerState {
  const player = state.players[state.activePlayerId];
  if (!player) {
    throw new Error(`Active player "${state.activePlayerId}" not found in GameState`);
  }
  return player;
}

export function getAPNAPOrder(state: GameState): readonly PlayerId[] {
  const count = state.turnOrder.length;
  if (count === 0) {
    return [];
  }
  const result: PlayerId[] = [];
  for (let offset = 0; offset < count; offset += 1) {
    const idx = (state.activePlayerIndex + offset) % count;
    const pid = state.turnOrder[idx];
    if (pid !== undefined && state.players[pid] && !state.players[pid].hasLost) {
      result.push(pid);
    }
  }
  return result;
}

export function getNextLivingPlayerId(
  state: GameState,
  fromPlayerId: PlayerId,
): PlayerId | null {
  const count = state.turnOrder.length;
  const startIdx = state.turnOrder.indexOf(fromPlayerId);
  if (startIdx === -1 || count === 0) {
    return null;
  }
  for (let offset = 1; offset < count; offset += 1) {
    const idx = (startIdx + offset) % count;
    const pid = state.turnOrder[idx];
    if (pid !== undefined && state.players[pid] && !state.players[pid].hasLost) {
      return pid;
    }
  }
  return null;
}

export function getActiveCardCharacteristics(obj: CardObject): CardCharacteristics {
  const activeBase = obj.isTransformed && obj.backFace ? obj.backFace : obj.base;
  return obj.computed?.effective ?? activeBase;
}

export function buildStackItemDetails(
  state: GameState,
  item: StackItem,
  fallbackSource?: CardObject,
): Readonly<Record<string, unknown>> {
  const srcObj = state.objects[item.sourceId] ?? fallbackSource;
  const activeBase = srcObj
    ? srcObj.isTransformed && srcObj.backFace
      ? srcObj.backFace
      : srcObj.base
    : undefined;
  const eff = srcObj ? (srcObj.computed?.effective ?? activeBase) : undefined;
  const matchedAb =
    item.abilityId !== undefined && eff
      ? eff.abilities.find((a) => a.id === item.abilityId)
      : undefined;
  const baseMeta = activeBase as unknown as
    | { compileCoverage?: unknown; unparsedClauses?: unknown }
    | undefined;
  const isTriggeredOrActivated =
    item.kind === StackItemKind.TriggeredAbility ||
    item.kind === StackItemKind.ActivatedAbility;
  const isInstantOrSorcery = eff
    ? eff.cardTypes.includes(CardType.Instant) || eff.cardTypes.includes(CardType.Sorcery)
    : false;
  const isSaga = eff?.subtypes.some((s) => s.toLowerCase() === 'saga') ?? false;
  const oracleText =
    item.oracleText ??
    (isTriggeredOrActivated
      ? (matchedAb?.text ?? (isSaga ? eff?.oracleText : undefined))
      : isInstantOrSorcery
        ? eff?.oracleText
        : undefined);
  const faceKey = srcObj?.isTransformed ? 'BACK' : 'FRONT';
  const isOptional =
    matchedAb !== undefined && 'optional' in matchedAb
      ? Boolean((matchedAb as { optional?: boolean }).optional)
      : false;

  return {
    kind: item.kind,
    controllerId: item.controllerId,
    ...(srcObj?.cardDefId !== undefined
      ? { cardDefId: srcObj.cardDefId }
      : item.sourceCardDefId !== undefined
        ? { cardDefId: item.sourceCardDefId }
        : {}),
    faceKey,
    ...(item.abilityId !== undefined ? { abilityId: item.abilityId } : {}),
    ...(item.activatedFromZone !== undefined ? { activatedFromZone: item.activatedFromZone } : {}),
    sourceId: item.sourceId,
    sourceName: eff?.name ?? item.sourceName ?? item.name.replace(/\s+trigger$/i, ''),
    ...(oracleText !== undefined ? { oracleText } : {}),
    ...(isOptional ? { optional: true } : {}),
    ...(item.wasKicked !== undefined ? { wasKicked: item.wasKicked } : {}),
    ...(baseMeta?.compileCoverage !== undefined ? { compileCoverage: baseMeta.compileCoverage } : {}),
    ...(baseMeta?.unparsedClauses !== undefined ? { unparsedClauses: baseMeta.unparsedClauses } : {}),
    targetIds: item.targets.map((t) => t.id),
    targetKinds: item.targets.map((t) => t.kind),
  };
}
