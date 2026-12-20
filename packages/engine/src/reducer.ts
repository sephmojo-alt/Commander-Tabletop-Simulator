// ============================================================================
// @mind-sculptor/engine — Pure Deterministic State Machine: (State, Action) => NewState
// Strict 4-Pipeline Evaluation Loop:
//   1. CR 614 Replacement Effects
//   2. CR 613 Continuous Effects & Layers (+ CR 613.8 Dependency Graph)
//   3. CR 704 Iterative SBA Loop (until fixed point)
//   4. APNAP Trigger Queue, Stack & Smart Auto-Pass Priority Manager
// ============================================================================

import {
  applyCombatDamageStep,
  checkAttackLegality,
  checkBlockLegality,
  combatHasFirstOrDoubleStrike
} from './combat.js';
import { compileCardDSL, parseBasePTNumber, parsePtModString } from './dsl/compiler.js';
import { evaluateAmountExpr, evaluateInterveningIf, hasProtectionFrom } from './rules/nuances.js';
import {
  computeAutoTapChoices,
  computeAutoTapPlan,
  getCommanderColorIdentity,
  getLegalTargetsForCard,
  getLegalTargetsForRequirement,
  getUntappedManaSources
} from './targeting.js';
import { evaluateLayers } from './pipeline/layers.js';
import {
  detectApnapTriggers,
  getAliveSeats,
  getNextAliveSeat,
  shouldAutoPassPriority
} from './pipeline/priority.js';
import { runReplacementPipeline } from './pipeline/replacement.js';
import { runSbaLoop } from './pipeline/sba.js';
import {
  buildAbilitySpendContext,
  buildSpellSpendContext,
  cloneGameState,
  createEmptyManaPool,
  createEmptyZones,
  deterministicShuffle,
  FORMAT_RULES,
  getActiveFace,
  getActiveFaceOracleText,
  getActiveFaceTypeLine,
  makeCardObject,
  nextRandom,
  parseManaCost,
  payManaCostForContext
} from './state.js';
import {
  TURN_STEPS,
  type ActivatedAbilitySpec,
  type CardObject,
  type CardTemplate,
  type GameAction,
  type GameState,
  type ManaSpendRestriction,
  type ManaType,
  type QueuedTrigger,
  type ReduceResult,
  type StepId,
  type TriggerEventType,
  type ZoneId
} from './types/index.js';

/** CR 106.1a: The five colors of mana. Colorless ('C') is NOT a color (CR 106.1b). */
const FIVE_MANA_COLORS: ManaType[] = ['W', 'U', 'B', 'R', 'G'];

function depositProducedMana(
  player: GameState['players'][number],
  produced: ManaType[],
  sourceName: string,
  restriction?: ManaSpendRestriction
): void {
  if (restriction) {
    if (!player.restrictedMana) player.restrictedMana = [];
    for (const m of produced) {
      player.restrictedMana.push({ type: m, sourceName, restriction });
    }
  } else {
    for (const m of produced) {
      player.manaPool[m] += 1;
    }
  }
}

function getAllowedColorsForManaAbility(
  state: GameState,
  seatIdx: number,
  ab: ActivatedAbilitySpec
): ManaType[] {
  if (ab.producesCommanderIdentity) {
    return getCommanderColorIdentity(state, seatIdx).filter(c => c !== 'C');
  }
  if (ab.allowedManaTypes?.length) {
    return [...ab.allowedManaTypes];
  }
  if (ab.anyColor) {
    return [...FIVE_MANA_COLORS];
  }
  if (ab.producesMana?.length) {
    return Array.from(new Set(ab.producesMana));
  }
  return [];
}

function appendLog(
  state: GameState,
  seatIdx: number | null,
  kind: GameState['log'][number]['kind'],
  message: string
): void {
  state.log.push({
    seq: state.seq,
    timestamp: state.nextTimestamp++,
    seatIdx,
    kind,
    message
  });
  if (state.log.length > 250) {
    state.log = state.log.slice(state.log.length - 250);
  }
}

function enqueueTriggersForEvent(
  state: GameState,
  type: TriggerEventType,
  seatIdx: number,
  card?: CardObject,
  amount?: number,
  previouslyAttachedIds?: string[],
  affectedSeat?: number,
  extra?: { previousLoreCount?: number; newLoreCount?: number; batchDedup?: Set<string> }
): QueuedTrigger[] {
  // Maintain per-turn history trackers for CR 603.4 intervening-if triggers!
  if (!state.turnHistory) {
    state.turnHistory = { lifeGainedThisTurn: {}, lifeLostThisTurn: {}, spellsCastThisTurn: {}, creaturesDiedThisTurn: 0, attackedThisTurn: {} };
  }
  if (type === 'LIFE_GAINED') {
    state.turnHistory.lifeGainedThisTurn[seatIdx] = (state.turnHistory.lifeGainedThisTurn[seatIdx] || 0) + (amount || 1);
  } else if (type === 'LIFE_LOST') {
    state.turnHistory.lifeLostThisTurn[seatIdx] = (state.turnHistory.lifeLostThisTurn[seatIdx] || 0) + (amount || 1);
  } else if (type === 'SPELL_CAST') {
    state.turnHistory.spellsCastThisTurn[seatIdx] = (state.turnHistory.spellsCastThisTurn[seatIdx] || 0) + 1;
  } else if (type === 'DIES' && card && /\bcreature\b/i.test(card.faces?.[card.activeFaceIndex || 0]?.typeLine || card.typeLine)) {
    state.turnHistory.creaturesDiedThisTurn += 1;
  } else if (type === 'ATTACKS') {
    state.turnHistory.attackedThisTurn[seatIdx] = true;
  }

  const detected = detectApnapTriggers(state, {
    type,
    seatIdx,
    card,
    amount,
    previouslyAttachedIds,
    affectedSeat,
    ...(extra?.previousLoreCount !== undefined ? { previousLoreCount: extra.previousLoreCount } : {}),
    ...(extra?.newLoreCount !== undefined ? { newLoreCount: extra.newLoreCount } : {}),
    ...(extra?.batchDedup ? { batchDedup: extra.batchDedup } : {})
  });
  for (const tr of detected) {
    state.triggerQueue.push(tr);
    appendLog(state, tr.controllerSeat, 'trigger', `Trigger detected: ${tr.sourceName} (${tr.eventType}).`);
  }
  return detected;
}

function removeCardFromCurrentZone(state: GameState, card: CardObject): void {
  if (card.zone === 'stack') return;
  for (const p of state.players) {
    const arr = p.zones[card.zone];
    const idx = arr.indexOf(card.id);
    if (idx !== -1) arr.splice(idx, 1);
  }
}

function resetPriorityToActivePlayer(state: GameState): void {
  const activeLost = state.players[state.activeSeat]?.lost;
  state.priority.holderSeat = activeLost ? getNextAliveSeat(state, state.activeSeat) : state.activeSeat;
  state.priority.passedSeats = [];
}

function hasSplitSecondOnStack(state: GameState): boolean {
  return state.stack.some(item => {
    if (item.kind !== 'spell' || !item.cardId) return false;
    const c = state.cards[item.cardId];
    if (!c) return false;
    return c.keywords.includes('Split second') || /\bsplit second\b/i.test(c.oracleText || '');
  });
}

/**
 * CR 117.3c + MTGO Hold Priority:
 * - If the caster/activator has Hold Priority active (or triggers are waiting, or solo Fishbowl),
 *   they retain priority so they can respond to their own spell/ability.
 * - Otherwise, priority automatically passes to the next opponent so every opponent gets a chance
 *   to respond or pass before the stack item resolves!
 */
function applyPostStackPriority(
  state: GameState,
  actorSeat: number,
  holdPriority: boolean | undefined,
  events: ReduceResult['events']
): boolean {
  const alive = getAliveSeats(state);
  const holding = Boolean(holdPriority || state.priority.holdPrioritySeats.includes(actorSeat));
  if (holding || state.triggerQueue.length > 0 || alive.length <= 1) {
    state.priority.holderSeat = actorSeat;
    state.priority.passedSeats = [];
    if (holding && alive.length > 1) {
      const p = state.players[actorSeat];
      appendLog(state, actorSeat, 'system', `${p?.name || `Seat ${actorSeat + 1}`} is holding priority.`);
    }
    return false;
  }
  state.priority.passedSeats = [actorSeat];
  state.priority.holderSeat = getNextAliveSeat(state, actorSeat);
  runPostActionPipelines(state, events);
  processSmartAutoPass(state, events);
  return true;
}

function shouldIncrementTurnNumber(state: GameState, nextSeat: number): boolean {
  const n = state.players.length;
  if (n <= 1) return true;
  const start = state.match.startingSeat;
  const curOffset = (state.activeSeat - start + n) % n;
  const nextOffset = (nextSeat - start + n) % n;
  return nextOffset <= curOffset;
}

function formatMatchScore(state: GameState): string {
  const parts = state.players.map(p => state.match.wins[p.seatIdx] || 0);
  return state.match.draws > 0 ? `${parts.join('-')} (${state.match.draws}D)` : parts.join('-');
}

function cardObjectToTemplate(card: CardObject): CardTemplate {
  return {
    oracleId: card.oracleId,
    name: card.name,
    manaCost: card.manaCost,
    manaValue: card.manaValue,
    typeLine: card.typeLine,
    oracleText: card.oracleText,
    colors: [...card.colors],
    colorIdentity: [...card.colorIdentity],
    basePower: card.basePower,
    baseToughness: card.baseToughness,
    baseLoyalty: card.baseLoyalty,
    keywords: [...card.keywords],
    img: card.img,
    faces: card.faces ? structuredClone(card.faces) : undefined,
    activeFaceIndex: 0,
    isToken: false,
    isCommander: card.isCommander,
    tapped: false,
    summoningSick: false,
    faceDown: false,
    faceDownKind: '',
    counters: {},
    damage: 0,
    deathtouchDamageReceived: false,
    attachedTo: null,
    noUntap: false,
    ptMod: '',
    dsl: card.dsl ? structuredClone(card.dsl) : undefined,
    rulings: card.rulings ? [...card.rulings] : undefined,
    legalities: card.legalities ? { ...card.legalities } : undefined
  };
}

/**
 * Records a completed game into `state.match` (Best-of-1 / Best-of-3 / Best-of-5),
 * handling wins, simultaneous/intentional draws, MTR 2.2 play/draw chooser, and match completion.
 */
function recordGameOutcomeIfNeeded(
  state: GameState,
  events: ReduceResult['events'],
  explicitReason?: string
): void {
  if (state.match.status !== 'IN_GAME') return;
  if (state.winnerSeat === null && !state.gameIsDraw) return;

  const gameNum = state.match.gameNumber;
  const losingPlayer = state.players.find(p => p.lost);
  const reason =
    explicitReason ||
    (state.gameIsDraw
      ? 'Simultaneous loss (CR 104.4a)'
      : losingPlayer?.lostReason || 'Game won');

  state.match.results.push({
    gameNumber: gameNum,
    winnerSeat: state.winnerSeat,
    isDraw: state.gameIsDraw,
    reason,
    startingSeat: state.match.startingSeat,
    turns: state.turnNumber
  });
  state.match.drawOffer = null;
  state.prompts = [];

  if (state.gameIsDraw) {
    state.match.draws += 1;
    appendLog(state, null, 'system', `Game ${gameNum} ended in a draw (${reason}). Score: ${formatMatchScore(state)}.`);
    events.push({ type: 'GAME_ENDED', detail: { gameNumber: gameNum, winnerSeat: null, isDraw: true, reason } });

    if (state.match.bestOf <= 1) {
      state.match.status = 'COMPLETE';
      state.match.matchWinnerSeat = null;
      state.match.matchIsDraw = true;
      appendLog(state, null, 'system', `Match ended in a draw.`);
      events.push({ type: 'MATCH_ENDED', detail: { matchWinnerSeat: null, matchIsDraw: true } });
    } else {
      // MTR 2.2: After a drawn game in Bo3/Bo5, neither player gets a win and the player who chose first chooses again!
      const chooser = state.match.playDrawChooserSeat ?? state.match.startingSeat;
      state.match.status = 'BETWEEN_GAMES';
      state.match.playDrawChooserSeat = chooser;
      appendLog(
        state,
        chooser,
        'system',
        `${state.players[chooser]?.name || `Seat ${chooser + 1}`} chooses Play or Draw for Game ${gameNum + 1} (first to ${state.match.winsNeeded} wins).`
      );
    }
    return;
  }

  const w = state.winnerSeat!;
  state.match.wins[w] = (state.match.wins[w] || 0) + 1;
  const winnerName = state.players[w]?.name || `Seat ${w + 1}`;
  events.push({ type: 'GAME_ENDED', detail: { gameNumber: gameNum, winnerSeat: w, isDraw: false, reason } });

  if (state.match.wins[w] >= state.match.winsNeeded) {
    state.match.status = 'COMPLETE';
    state.match.matchWinnerSeat = w;
    state.match.matchIsDraw = false;
    appendLog(state, w, 'system', `${winnerName} won Game ${gameNum} and wins the match (${formatMatchScore(state)})!`);
    events.push({ type: 'MATCH_ENDED', detail: { matchWinnerSeat: w, matchIsDraw: false } });
  } else {
    state.match.status = 'BETWEEN_GAMES';
    // MTR 2.2: Loser of the previous game chooses Play or Draw for the next game!
    const loserSeat = state.players.find(p => p.seatIdx !== w)?.seatIdx ?? 0;
    state.match.playDrawChooserSeat = loserSeat;
    appendLog(
      state,
      w,
      'system',
      `${winnerName} won Game ${gameNum} (${formatMatchScore(state)}). ${state.players[loserSeat]?.name || `Seat ${loserSeat + 1}`} chooses Play or Draw for Game ${gameNum + 1}.`
    );
  }
}

/**
 * Resets the tabletop for the next game in a Best-of-3 / Best-of-5 match while preserving match score & decklists.
 */
function startNextMatchGame(
  state: GameState,
  startingSeat: number,
  events: ReduceResult['events']
): void {
  const rules = FORMAT_RULES[state.format];

  // Snapshot any non-token cards for seats that didn't formally run LOAD_DECK
  const perSeatDecks: Record<number, { main: CardTemplate[]; sideboard: CardTemplate[] }> = {};
  for (const p of state.players) {
    const stored = state.match.deckLists[p.seatIdx];
    if (stored && stored.length > 0) {
      perSeatDecks[p.seatIdx] = { main: stored.map(c => structuredClone(c)), sideboard: [] };
    } else {
      const sbIds = new Set(p.zones.sideboard);
      const owned = Object.values(state.cards).filter(c => c.ownerSeat === p.seatIdx && !c.isToken);
      perSeatDecks[p.seatIdx] = {
        main: owned.filter(c => !sbIds.has(c.id)).map(cardObjectToTemplate),
        sideboard: owned.filter(c => sbIds.has(c.id)).map(cardObjectToTemplate)
      };
    }
  }

  state.match.gameNumber += 1;
  state.match.status = 'IN_GAME';
  state.match.startingSeat = startingSeat;
  state.match.drawOffer = null;
  state.winnerSeat = null;
  state.gameIsDraw = false;

  state.turnNumber = 1;
  state.activeSeat = startingSeat;
  state.step = 'MAIN_1';
  state.cards = {};
  state.stack = [];
  state.triggerQueue = [];
  state.prompts = [];
  state.combat = { attackers: {}, blockers: {}, firstStrikeDealt: false, regularDamageDealt: false };
  state.manualContinuousEffects = [];
  state.disabledEffectIds = [];
  state.priority.holderSeat = startingSeat;
  state.priority.passedSeats = [];
  state.priority.yieldedUntilEotSeats = [];

  for (const p of state.players) {
    p.life = rules.startingLife;
    p.lost = false;
    p.lostReason = undefined;
    p.manaPool = createEmptyManaPool();
    p.restrictedMana = [];
    p.counters = { poison: 0, energy: 0, experience: 0, rad: 0, storm: 0 };
    p.commanderTax = 0;
    p.commanderDamageTaken = {};
    p.monarch = false;
    p.initiative = false;
    p.landsPlayedThisTurn = 0;
    p.maxLandsPerTurn = 1;
    p.mulligansTaken = 0;
    p.openingHandKept = false;
    p.zones = createEmptyZones();

    const seatDeck = perSeatDecks[p.seatIdx];
    const libIds: string[] = [];
    seatDeck.main.forEach((raw, idx) => {
      const id = `c_${p.seatIdx}_g${state.match.gameNumber}_${state.seq}_${idx}`;
      const destZone: ZoneId = raw.isCommander && (rules.hasCommander || state.format === 'SANDBOX') ? 'command' : 'library';
      const card = makeCardObject(id, p.seatIdx, destZone, state.nextTimestamp++, raw);
      state.cards[id] = card;
      if (destZone === 'command') p.zones.command.push(id);
      else libIds.push(id);
    });
    seatDeck.sideboard.forEach((raw, idx) => {
      const id = `sb_${p.seatIdx}_g${state.match.gameNumber}_${state.seq}_${idx}`;
      const card = makeCardObject(id, p.seatIdx, 'sideboard', state.nextTimestamp++, raw);
      state.cards[id] = card;
      p.zones.sideboard.push(id);
    });

    if (libIds.length > 0) {
      const shuffled = deterministicShuffle(libIds, state.rngSeed);
      p.zones.library = shuffled.items;
      state.rngSeed = shuffled.seed;

      const drawCount = Math.min(7, p.zones.library.length);
      for (let i = 0; i < drawCount; i++) {
        const cid = p.zones.library.pop();
        if (cid && state.cards[cid]) {
          state.cards[cid].zone = 'hand';
          p.zones.hand.push(cid);
        }
      }
      state.prompts.push({
        id: `mull_g${state.match.gameNumber}_${state.seq}_${p.seatIdx}`,
        kind: 'MULLIGAN_DECISION',
        seatIdx: p.seatIdx,
        mulligansTaken: 0,
        freeMulligans: rules.freeMulligans,
        cardsToBottom: 0,
        phase: 'decide'
      });
    }
  }

  const starterName = state.players[startingSeat]?.name || `Seat ${startingSeat + 1}`;
  appendLog(
    state,
    startingSeat,
    'system',
    `Game ${state.match.gameNumber} started (Best of ${state.match.bestOf}, score ${formatMatchScore(state)}) — ${starterName} is on the play.`
  );
  events.push({ type: 'NEXT_GAME_STARTED', detail: { gameNumber: state.match.gameNumber, startingSeat } });
}

function runPostActionPipelines(
  state: GameState,
  events: ReduceResult['events']
): void {
  // Pipeline 2 + 3: Iterative Layers -> SBA fixed-point loop
  const sbaRes = runSbaLoop(state);
  // CR 603.2c: Share a batch deduplication set across simultaneous SBA deaths ("Whenever one or more ...")
  const sbaBatchDedup = new Set<string>();
  for (const ev of sbaRes.sbaEvents) {
    appendLog(state, ev.seatIdx, 'sba', ev.message);
    events.push({ type: ev.kind, detail: { seatIdx: ev.seatIdx, cardId: ev.cardId, message: ev.message } });
    // Fire DIES / LEAVES_BATTLEFIELD triggers for creatures that died during SBA!
    if (ev.kind === 'CREATURE_DIED' && ev.cardSnapshot) {
      if (ev.destination === 'graveyard') {
        enqueueTriggersForEvent(state, 'DIES', ev.seatIdx, ev.cardSnapshot, undefined, ev.attachedCardIds, undefined, { batchDedup: sbaBatchDedup });
      }
      enqueueTriggersForEvent(state, 'LEAVES_BATTLEFIELD', ev.seatIdx, ev.cardSnapshot, undefined, ev.attachedCardIds, undefined, { batchDedup: sbaBatchDedup });
    }
  }
  recordGameOutcomeIfNeeded(state, events);
}

function executeMoveCardWithReplacement(
  state: GameState,
  card: CardObject,
  requestedZone: ZoneId,
  events: ReduceResult['events'],
  position: 'top' | 'bottom' = 'top',
  chosenReplacementId?: string,
  batchDedup?: Set<string>
): boolean {
  const fromZone = card.zone;
  const repRes = runReplacementPipeline(
    state,
    {
      kind: 'ZONE_CHANGE',
      seatIdx: card.ownerSeat,
      cardId: card.id,
      fromZone,
      toZone: requestedZone,
      appliedReplacementIds: []
    },
    { chosenFirstEffectId: chosenReplacementId }
  );
  repRes.logs.forEach(m => appendLog(state, card.ownerSeat, 'replacement', m));
  if (repRes.prompt) {
    state.prompts.push(repRes.prompt);
    return false;
  }
  if (repRes.event.prevented) return true;

  const finalZone = repRes.event.toZone || requestedZone;
  const snapshot = structuredClone(card);
  const prevController = card.controllerSeat;

  // Before removing from battlefield, capture attached Equipment/Auras (CR 603.10a look-back!)
  const leavingBf = fromZone === 'battlefield' && finalZone !== 'battlefield';
  const previouslyAttachedIds: string[] = [];
  if (leavingBf) {
    for (const p of state.players) {
      for (const bcid of p.zones.battlefield) {
        if (state.cards[bcid]?.attachedTo === card.id) previouslyAttachedIds.push(bcid);
      }
    }
  }

  removeCardFromCurrentZone(state, card);

  if (finalZone === 'battlefield') {
    card.zone = 'battlefield';
    card.timestamp = state.nextTimestamp++;
    card.summoningSick = true;
    // Auto-init Planeswalker starting loyalty (respecting active DFC/MDFC face)
    const activeFace = card.faces?.[card.activeFaceIndex || 0];
    const effTypeLine = activeFace?.typeLine || card.typeLine;
    const startLoy = parseBasePTNumber(activeFace?.loyalty ?? card.baseLoyalty);
    if (/\bplaneswalker\b/i.test(effTypeLine) && startLoy && !card.counters.Loyalty) {
      card.counters.Loyalty = startLoy;
    }
    // ETB tapped & Shocklands (pay 2 life or enters tapped) — strictly uses active DFC/MDFC face
    if (fromZone !== 'battlefield' && /\bland\b/i.test(effTypeLine)) {
      const ot = activeFace ? activeFace.oracleText : (card.oracleText || '');
      if (/as\b[^.]*\benters\b[^.]*\bpay 2 life\.\s*if you don'?t,\s*(?:it|this land)\s+enters(?: the battlefield)? tapped/i.test(ot)) {
        card.tapped = true;
        state.prompts.push({
          id: `shock_${state.seq}_${state.nextTimestamp++}`,
          kind: 'SHOCKLAND_CHOICE',
          seatIdx: card.controllerSeat,
          cardId: card.id,
          cardName: activeFace?.name || card.name,
          lifeCost: 2
        });
      } else if (/\benters(?: the battlefield)? tapped\b/i.test(ot) && !/\bunless\b/i.test(ot)) {
        card.tapped = true;
      }
    }
    state.players[card.controllerSeat]?.zones.battlefield.push(card.id);
  } else {
    // MTG Rule 400.3: card leaving battlefield returns to owner's zone
    card.zone = finalZone;
    card.controllerSeat = card.ownerSeat;
    card.timestamp = state.nextTimestamp++;
    card.tapped = false;
    card.summoningSick = false;
    card.damage = 0;
    card.deathtouchDamageReceived = false;
    card.counters = {};
    card.attachedTo = null;
    card.readAheadEnteredTurn = undefined;
    card.readAheadChapterChosen = undefined;
    card.ptMod = '';
    card.noUntap = false;
    // CR 712.8a: In any zone other than the battlefield, a transforming DFC has only its front-face characteristics
    if (card.faces && card.faces.length > 0) {
      card.activeFaceIndex = 0;
      if (card.faces[0].img) card.img = card.faces[0].img;
    }
    if (finalZone !== 'exile') {
      card.exiledUntilSourceLeavesId = undefined;
      card.delayedReturnEndStep = undefined;
    }
    delete state.combat.attackers[card.id];
    delete state.combat.blockers[card.id];
    const owner = state.players[card.ownerSeat];
    if (owner) {
      if (finalZone === 'library' && position === 'bottom') {
        owner.zones.library.unshift(card.id);
      } else {
        owner.zones[finalZone].push(card.id);
      }
    }
  }

  // Re-evaluate layers immediately so triggers see up-to-date state
  state.derived = evaluateLayers(state);

  if (leavingBf) {
    if (finalZone === 'graveyard') {
      enqueueTriggersForEvent(state, 'DIES', prevController, snapshot, undefined, previouslyAttachedIds, undefined, batchDedup ? { batchDedup } : undefined);
    }
    enqueueTriggersForEvent(state, 'LEAVES_BATTLEFIELD', prevController, snapshot, undefined, previouslyAttachedIds, undefined, batchDedup ? { batchDedup } : undefined);

    // CR 610.3: Return any permanents exiled "until ~ leaves the battlefield" (e.g. Static Prison, Banishing Light, Leyline Binding)!
    for (const pl of state.players) {
      for (const exId of [...pl.zones.exile]) {
        const exCard = state.cards[exId];
        if (exCard && exCard.exiledUntilSourceLeavesId === card.id) {
          exCard.exiledUntilSourceLeavesId = undefined;
          exCard.controllerSeat = exCard.ownerSeat;
          executeMoveCardWithReplacement(state, exCard, 'battlefield', events);
          appendLog(state, exCard.ownerSeat, 'action', `${exCard.name} returned to the battlefield (${card.name} left the battlefield).`);
        }
      }
    }
  } else if (finalZone === 'battlefield' && fromZone !== 'battlefield') {
    const activeFace = card.faces?.[card.activeFaceIndex || 0];
    const effTypeLine = activeFace?.typeLine || card.typeLine;
    const effOracle = activeFace ? activeFace.oracleText : (card.oracleText || '');
    enqueueTriggersForEvent(state, 'ENTERS_BATTLEFIELD', card.controllerSeat, card);
    if (/\bland\b/i.test(effTypeLine)) {
      enqueueTriggersForEvent(state, 'LANDFALL', card.controllerSeat, card);
    }
    // CR 714.3a & CR 702.155a: Sagas enter with 1 lore counter and trigger Chapter I,
    // unless otherwise stated ("enters with no lore counters") or Read ahead (choose chapter 1..N).
    if (/\bsaga\b/i.test(effTypeLine) && !card.faceDown) {
      const suppressesInitialLore = /\b(?:enters\s+with\s+no\s+lore\s+counters|doesn't\s+enter\s+with\s+a\s+lore\s+counter)\b/i.test(effOracle);
      if (!suppressesInitialLore) {
        const dsl = compileCardDSL(card);
        const hasReadAhead = dsl.keywords.includes('Read ahead') || /(?:^|\n)\s*read\s+ahead\b/i.test(effOracle);
        const maxCh = Math.max(1, dsl.sagaFinalChapter || 1);
        if (hasReadAhead && maxCh > 1) {
          const chapterSummaries = dsl.triggers
            .filter(t => t.event === 'SAGA_CHAPTER' && t.sagaChapter !== undefined)
            .sort((a, b) => (a.sagaChapter || 0) - (b.sagaChapter || 0))
            .map(t => ({ chapter: t.sagaChapter!, text: t.effectText }));
          state.prompts.push({
            id: `readahead_${state.seq}_${state.nextTimestamp++}`,
            kind: 'READ_AHEAD_CHOICE',
            seatIdx: card.controllerSeat,
            cardId: card.id,
            cardName: activeFace?.name || card.name,
            maxChapter: maxCh,
            chapterSummaries
          });
          appendLog(state, card.controllerSeat, 'system', `${activeFace?.name || card.name} has Read ahead — choose starting chapter (1–${maxCh}).`);
        } else {
          executeAddCounters(state, card.controllerSeat, card.id, 'Lore', 1, events);
        }
      }
    }
  }

  // CR 903.9a: Commander moving to graveyard or exile prompts owner to return it to Command Zone!
  if (
    card.isCommander &&
    FORMAT_RULES[state.format].hasCommander &&
    (finalZone === 'graveyard' || finalZone === 'exile') &&
    (fromZone === 'battlefield' || fromZone === 'stack')
  ) {
    state.prompts.push({
      id: `cmdz_${state.seq}_${state.nextTimestamp++}`,
      kind: 'COMMANDER_ZONE_CHOICE',
      seatIdx: card.ownerSeat,
      cardId: card.id,
      cardName: card.name,
      fromZone: finalZone
    });
  }

  events.push({ type: 'ZONE_CHANGED', detail: { cardId: card.id, fromZone, toZone: finalZone } });
  return true;
}

function executeDrawCard(
  state: GameState,
  seatIdx: number,
  rawCount: number,
  events: ReduceResult['events'],
  chosenReplacementId?: string
): void {
  const player = state.players[seatIdx];
  if (!player) return;

  const repRes = runReplacementPipeline(
    state,
    {
      kind: 'DRAW',
      seatIdx,
      amount: rawCount,
      appliedReplacementIds: []
    },
    { chosenFirstEffectId: chosenReplacementId }
  );
  repRes.logs.forEach(m => appendLog(state, seatIdx, 'replacement', m));
  if (repRes.prompt) {
    state.prompts.push(repRes.prompt);
    return;
  }
  if (repRes.event.prevented) return;

  const finalCount = Math.max(0, repRes.event.amount ?? rawCount);
  for (let i = 0; i < finalCount; i++) {
    const topId = player.zones.library.pop();
    if (!topId) {
      player.lost = true;
      player.lostReason = 'Attempted to draw from an empty library';
      appendLog(state, seatIdx, 'sba', `${player.name} lost (empty library draw).`);
      break;
    }
    const card = state.cards[topId];
    if (card) {
      card.zone = 'hand';
      card.timestamp = state.nextTimestamp++;
      player.zones.hand.push(card.id);
      enqueueTriggersForEvent(state, 'CARD_DRAWN', seatIdx, card, 1, undefined, seatIdx);
      events.push({ type: 'CARD_DRAWN', detail: { seatIdx, cardId: card.id } });
    }
  }
  appendLog(state, seatIdx, 'action', `${player.name} drew ${finalCount} card(s).`);
}

function executeCreateToken(
  state: GameState,
  seatIdx: number,
  params: {
    name: string;
    typeLine: string;
    power?: string;
    toughness?: string;
    colors?: CardObject['colors'];
    keywords?: string[];
    oracleText?: string;
    img?: string;
    tapped?: boolean;
    attacking?: boolean;
    sacrificeAtNextEndStep?: boolean;
    exileAtNextEndStep?: boolean;
    sourceName?: string;
    sourceCardId?: string;
    count: number;
  },
  events: ReduceResult['events'],
  chosenReplacementId?: string
): CardObject[] {
  const player = state.players[seatIdx];
  if (!player) return [];

  const repRes = runReplacementPipeline(
    state,
    {
      kind: 'CREATE_TOKEN',
      seatIdx,
      tokenName: params.name,
      amount: params.count,
      appliedReplacementIds: []
    },
    { chosenFirstEffectId: chosenReplacementId }
  );
  repRes.logs.forEach(m => appendLog(state, seatIdx, 'replacement', m));
  if (repRes.prompt) {
    state.prompts.push(repRes.prompt);
    return [];
  }
  if (repRes.event.prevented) return [];

  if (!state.turnHistory) {
    state.turnHistory = { lifeGainedThisTurn: {}, lifeLostThisTurn: {}, spellsCastThisTurn: {}, creaturesDiedThisTurn: 0, attackedThisTurn: {}, tokensEnteredThisTurn: {} };
  }
  if (!state.turnHistory.tokensEnteredThisTurn) {
    state.turnHistory.tokensEnteredThisTurn = {};
  }
  if (!state.turnHistory.tokensEnteredThisTurn[seatIdx]) {
    state.turnHistory.tokensEnteredThisTurn[seatIdx] = [];
  }

  const qty = Math.max(0, repRes.event.amount ?? params.count);
  const createdTokens: CardObject[] = [];
  const defSeat = params.attacking
    ? (state.players.find(p => p.seatIdx !== seatIdx && !p.lost)?.seatIdx ?? null)
    : null;

  for (let i = 0; i < qty; i++) {
    const id = `tok_${state.seq}_${state.nextTimestamp}`;
    const tok = makeCardObject(id, seatIdx, 'battlefield', state.nextTimestamp++, {
      name: params.name,
      typeLine: params.typeLine,
      basePower: params.power || '',
      baseToughness: params.toughness || '',
      colors: params.colors || [],
      keywords: params.keywords || [],
      oracleText: params.oracleText || '',
      img: params.img || '',
      isToken: true,
      tapped: Boolean(params.tapped || params.attacking),
      summoningSick: true
    });
    state.cards[id] = tok;
    player.zones.battlefield.push(id);
    state.turnHistory.tokensEnteredThisTurn[seatIdx].push(id);
    if (params.attacking && defSeat !== null) {
      state.combat.attackers[id] = {
        attackerId: id,
        attackerSeat: seatIdx,
        targetKind: 'player',
        targetSeat: defSeat
      };
    }
    createdTokens.push(tok);
  }
  state.derived = evaluateLayers(state);
  if (createdTokens.length > 0) {
    enqueueTriggersForEvent(state, 'TOKEN_CREATED', seatIdx, createdTokens[0], qty);
    // CR 603.6a: Each token entering simultaneously triggers ETB abilities individually!
    for (const tok of createdTokens) {
      enqueueTriggersForEvent(state, 'ENTERS_BATTLEFIELD', seatIdx, tok);
    }
    if (params.sacrificeAtNextEndStep || params.exileAtNextEndStep) {
      if (!state.delayedEndStepTriggers) state.delayedEndStepTriggers = [];
      state.delayedEndStepTriggers.push({
        id: `dly_${state.seq}_${state.nextTimestamp++}`,
        kind: params.exileAtNextEndStep ? 'EXILE_TOKENS' : 'SACRIFICE_TOKENS',
        controllerSeat: seatIdx,
        sourceName: params.sourceName || params.name,
        sourceCardId: params.sourceCardId,
        targetCardIds: createdTokens.map(t => t.id)
      });
    }
    events.push({ type: 'TOKEN_CREATED', detail: { seatIdx, name: params.name, count: qty } });
  }
  appendLog(
    state,
    seatIdx,
    'action',
    `${player.name} created ${qty}× ${params.name} token(s)${params.attacking ? ' tapped and attacking' : ''}.`
  );
  return createdTokens;
}

function executeAddCounters(
  state: GameState,
  seatIdx: number,
  cardId: string,
  counterType: string,
  rawAmount: number,
  events: ReduceResult['events'],
  chosenReplacementId?: string
): void {
  const card = state.cards[cardId];
  if (!card) return;
  if (rawAmount > 0) {
    const repRes = runReplacementPipeline(
      state,
      {
        kind: 'ADD_COUNTERS',
        seatIdx: card.controllerSeat,
        cardId,
        counterType,
        amount: rawAmount,
        appliedReplacementIds: []
      },
      { chosenFirstEffectId: chosenReplacementId }
    );
    repRes.logs.forEach(m => appendLog(state, seatIdx, 'replacement', m));
    if (repRes.prompt) {
      state.prompts.push(repRes.prompt);
      return;
    }
    if (repRes.event.prevented) return;
    const finalAmt = Math.max(0, repRes.event.amount ?? rawAmount);
    const prevLore = counterType === 'Lore' ? (card.counters.Lore || 0) : 0;
    card.counters[counterType] = (card.counters[counterType] || 0) + finalAmt;
    appendLog(state, seatIdx, 'action', `Put ${finalAmt} ${counterType} counter(s) on ${card.name}.`);
    events.push({ type: 'COUNTERS_ADDED', detail: { cardId, counterType, amount: finalAmt } });
    // CR 714.2b: Putting one or more lore counters on a Saga triggers each chapter crossed!
    if (counterType === 'Lore' && finalAmt > 0 && card.zone === 'battlefield' && !card.faceDown) {
      const af = card.faces?.[card.activeFaceIndex || 0];
      const tl = af?.typeLine || card.typeLine;
      if (/\bsaga\b/i.test(tl)) {
        const newLore = card.counters.Lore || 0;
        enqueueTriggersForEvent(state, 'SAGA_CHAPTER', card.controllerSeat, card, finalAmt, undefined, undefined, {
          previousLoreCount: prevLore,
          newLoreCount: newLore
        });
      }
    }
  } else if (rawAmount < 0) {
    const next = Math.max(0, (card.counters[counterType] || 0) + rawAmount);
    if (next === 0 && counterType !== 'Loyalty') delete card.counters[counterType];
    else card.counters[counterType] = next;
    appendLog(state, seatIdx, 'action', `Removed ${Math.abs(rawAmount)} ${counterType} counter(s) from ${card.name}.`);
  }
}

function enterStep(state: GameState, nextStep: StepId, events: ReduceResult['events']): void {
  // Empty floating mana on every step transition (CR 500.4)
  for (const p of state.players) {
    p.manaPool = createEmptyManaPool();
    p.restrictedMana = [];
  }
  state.step = nextStep;
  resetPriorityToActivePlayer(state);

  const activePlayer = state.players[state.activeSeat];
  appendLog(state, state.activeSeat, 'system', `Entered ${nextStep} (Turn ${state.turnNumber}, ${activePlayer?.name || 'Seat'}).`);

  switch (nextStep) {
    case 'UNTAP': {
      state.turnHistory = {
        lifeGainedThisTurn: {},
        lifeLostThisTurn: {},
        spellsCastThisTurn: {},
        creaturesDiedThisTurn: 0,
        attackedThisTurn: {},
        tokensEnteredThisTurn: {}
      };
      if (activePlayer) {
        activePlayer.landsPlayedThisTurn = 0;
        let untappedCount = 0;
        for (const cid of activePlayer.zones.battlefield) {
          const c = state.cards[cid];
          if (!c) continue;
          c.summoningSick = false;
          c.loyaltyUsedThisTurn = false;
          if (c.tapped && !c.noUntap) {
            c.tapped = false;
            untappedCount += 1;
          }
        }
        if (untappedCount > 0) {
          appendLog(state, state.activeSeat, 'action', `${activePlayer.name} untapped ${untappedCount} permanent(s).`);
        }
      }
      break;
    }
    case 'UPKEEP':
      enqueueTriggersForEvent(state, 'PHASE_UPKEEP', state.activeSeat);
      break;
    case 'DRAW': {
      const rules = FORMAT_RULES[state.format];
      const skipFirstDraw = state.turnNumber === 1 && state.activeSeat === state.match.startingSeat && rules.firstPlayerSkipsDraw;
      const hasLoadedDeck = (state.match.deckLists[state.activeSeat]?.length || 0) > 0;
      if (!skipFirstDraw && activePlayer && (activePlayer.zones.library.length > 0 || hasLoadedDeck)) {
        executeDrawCard(state, state.activeSeat, 1, events);
        if (activePlayer.lost) resetPriorityToActivePlayer(state);
      }
      enqueueTriggersForEvent(state, 'PHASE_DRAW', state.activeSeat);
      break;
    }
    case 'MAIN_1': {
      // CR 714.3b: At the beginning of active player's precombat main phase, put a lore counter on each Saga they control
      if (activePlayer) {
        for (const cid of [...activePlayer.zones.battlefield]) {
          const sagaCard = state.cards[cid];
          if (!sagaCard || sagaCard.faceDown) continue;
          const af = sagaCard.faces?.[sagaCard.activeFaceIndex || 0];
          const tl = af?.typeLine || sagaCard.typeLine;
          if (/\bsaga\b/i.test(tl)) {
            executeAddCounters(state, state.activeSeat, sagaCard.id, 'Lore', 1, events);
          }
        }
      }
      enqueueTriggersForEvent(state, 'PHASE_MAIN_1', state.activeSeat);
      break;
    }
    case 'BEGIN_COMBAT':
      enqueueTriggersForEvent(state, 'PHASE_BEGIN_COMBAT', state.activeSeat);
      break;
    case 'FIRST_STRIKE_DAMAGE': {
      if (!state.combat.firstStrikeDealt && combatHasFirstOrDoubleStrike(state)) {
        const res = applyCombatDamageStep(state, true);
        state.combat.firstStrikeDealt = true;
        res.logs.forEach(m => appendLog(state, state.activeSeat, 'combat', m));
        res.combatDamageToPlayerEvents.forEach(ev => {
          const src = state.cards[ev.sourceCardId];
          enqueueTriggersForEvent(state, 'COMBAT_DAMAGE_PLAYER', ev.sourceSeat, src, ev.amount, undefined, ev.targetSeat);
        });
        res.lifeGainSeats.forEach(lg => enqueueTriggersForEvent(state, 'LIFE_GAINED', lg.seatIdx, undefined, lg.amount));
        res.lifeLossSeats.forEach(ll => enqueueTriggersForEvent(state, 'LIFE_LOST', ll.seatIdx, undefined, ll.amount));
      }
      break;
    }
    case 'COMBAT_DAMAGE': {
      if (!state.combat.regularDamageDealt) {
        const res = applyCombatDamageStep(state, false);
        state.combat.regularDamageDealt = true;
        res.logs.forEach(m => appendLog(state, state.activeSeat, 'combat', m));
        res.combatDamageToPlayerEvents.forEach(ev => {
          const src = state.cards[ev.sourceCardId];
          enqueueTriggersForEvent(state, 'COMBAT_DAMAGE_PLAYER', ev.sourceSeat, src, ev.amount, undefined, ev.targetSeat);
        });
        res.lifeGainSeats.forEach(lg => enqueueTriggersForEvent(state, 'LIFE_GAINED', lg.seatIdx, undefined, lg.amount));
        res.lifeLossSeats.forEach(ll => enqueueTriggersForEvent(state, 'LIFE_LOST', ll.seatIdx, undefined, ll.amount));
      }
      break;
    }
    case 'END_COMBAT':
      state.combat = { attackers: {}, blockers: {}, firstStrikeDealt: false, regularDamageDealt: false };
      break;
    case 'MAIN_2':
      enqueueTriggersForEvent(state, 'PHASE_MAIN_2', state.activeSeat);
      break;
    case 'END_STEP':
      // Delayed flicker returns at the beginning of the next end step (e.g., Phelia, Flickerwisp, Yorion)!
      for (const pl of state.players) {
        for (const exId of [...pl.zones.exile]) {
          const exCard = state.cards[exId];
          if (exCard && exCard.delayedReturnEndStep) {
            const info = exCard.delayedReturnEndStep;
            exCard.delayedReturnEndStep = undefined;
            exCard.controllerSeat = exCard.ownerSeat;
            executeMoveCardWithReplacement(state, exCard, 'battlefield', events);
            appendLog(state, exCard.ownerSeat, 'action', `${exCard.name} returned to the battlefield at the beginning of the end step.`);
            if (info.putPlusCounterOnSourceIfOwnControl && exCard.ownerSeat === info.sourceSeat && info.sourceCardId) {
              const srcCard = state.cards[info.sourceCardId];
              if (srcCard && srcCard.zone === 'battlefield') {
                executeAddCounters(state, info.sourceSeat, srcCard.id, '+1/+1', 1, events);
              }
            }
          }
        }
      }
      // CR 603.7: Queue delayed end-step triggers (e.g. Mobilize token sacrifice) onto triggerQueue alongside PHASE_END_STEP triggers so controller orders them (CR 603.3b)!
      if (state.delayedEndStepTriggers && state.delayedEndStepTriggers.length > 0) {
        const pending = state.delayedEndStepTriggers.splice(0, state.delayedEndStepTriggers.length);
        for (const dly of pending) {
          const aliveTargets = dly.targetCardIds.filter(cid => state.cards[cid]?.zone === 'battlefield');
          if (aliveTargets.length === 0) continue;
          const tokNames = aliveTargets.map(cid => state.cards[cid]?.name || 'token').join(', ');
          const isExile = dly.kind === 'EXILE_TOKENS';
          const verb = isExile ? 'exile' : 'sacrifice';
          const capVerb = isExile ? 'Exile' : 'Sacrifice';
          state.triggerQueue.push({
            id: `tr_${state.seq}_${dly.id}`,
            sourceCardId: dly.sourceCardId || aliveTargets[0],
            sourceName: `${dly.sourceName} (Delayed End Step)`,
            sourceImg: dly.sourceCardId ? (state.cards[dly.sourceCardId]?.img || '') : '',
            controllerSeat: dly.controllerSeat,
            triggerKey: `${dly.sourceName.toLowerCase()}::DELAYED_${isExile ? 'EXILE' : 'SAC'}_END_STEP`,
            eventType: 'PHASE_END_STEP',
            optional: false,
            fullText: `At the beginning of the end step, ${verb} ${aliveTargets.length} token(s): ${tokNames}.`,
            effectText: `${capVerb} ${tokNames}.`,
            quickEffects: [],
            spellEffects: [{ kind: isExile ? 'EXILE_SPECIFIC' : 'SACRIFICE_SPECIFIC', specificCardIds: aliveTargets }]
          });
          appendLog(state, dly.controllerSeat, 'trigger', `Delayed end-step trigger queued: ${verb} ${aliveTargets.length}× ${state.cards[aliveTargets[0]]?.name || 'token'} (${dly.sourceName}).`);
        }
      }
      enqueueTriggersForEvent(state, 'PHASE_END_STEP', state.activeSeat);
      break;
    case 'CLEANUP': {
      // CR 514.1: Enforce discarding down to maximum hand size (7) in STRICT mode
      if (state.rulesMode === 'STRICT' && activePlayer && activePlayer.zones.hand.length > 7) {
        const excess = activePlayer.zones.hand.length - 7;
        state.prompts.push({
          id: `cleanup_${state.seq}_${state.nextTimestamp++}`,
          kind: 'HAND_CHOICE',
          seatIdx: activePlayer.seatIdx,
          sourceName: 'Cleanup Step (Max Hand Size 7)',
          actionKind: 'discard',
          count: excess
        });
        appendLog(state, activePlayer.seatIdx, 'action', `${activePlayer.name} must discard ${excess} card(s) to hand size (7).`);
      }
      // Clear damage, temp buffs, EOT continuous effects, and F6 yields
      for (const c of Object.values(state.cards)) {
        c.damage = 0;
        c.deathtouchDamageReceived = false;
        c.ptMod = '';
      }
      state.manualContinuousEffects = state.manualContinuousEffects.filter(e => e.duration !== 'eot');
      state.combat = { attackers: {}, blockers: {}, firstStrikeDealt: false, regularDamageDealt: false };
      state.priority.yieldedUntilEotSeats = [];
      break;
    }
  }
}

function advanceToNextStep(state: GameState, events: ReduceResult['events']): void {
  const curIdx = TURN_STEPS.indexOf(state.step);
  if (curIdx === -1 || curIdx >= TURN_STEPS.length - 1) {
    // Advance to next player's turn (consuming queued Extra Turns first — CR 500.7!)
    let nextSeat: number;
    if (state.extraTurnsQueue && state.extraTurnsQueue.length > 0) {
      const popped = state.extraTurnsQueue.pop()!;
      nextSeat = !state.players[popped]?.lost ? popped : getNextAliveSeat(state, state.activeSeat);
      appendLog(state, nextSeat, 'system', `${state.players[nextSeat]?.name || `Seat ${nextSeat + 1}`} begins an extra turn!`);
    } else {
      nextSeat = getNextAliveSeat(state, state.activeSeat);
    }
    if (shouldIncrementTurnNumber(state, nextSeat)) state.turnNumber += 1;
    state.activeSeat = nextSeat;
    enterStep(state, 'UNTAP', events);
    return;
  }

  let nextStep = TURN_STEPS[curIdx + 1];
  // Skip Declare Blockers / Damage steps if no attackers were declared
  const hasAttackers = Object.keys(state.combat.attackers).length > 0;
  if (!hasAttackers && (nextStep === 'DECLARE_BLOCKERS' || nextStep === 'FIRST_STRIKE_DAMAGE' || nextStep === 'COMBAT_DAMAGE')) {
    nextStep = 'END_COMBAT';
  }
  // Skip First Strike Damage step if no combat participant has First/Double Strike
  if (nextStep === 'FIRST_STRIKE_DAMAGE' && !combatHasFirstOrDoubleStrike(state)) {
    nextStep = 'COMBAT_DAMAGE';
  }

  enterStep(state, nextStep, events);
}

function applyNonCombatDamageInternal(
  state: GameState,
  sourceSeat: number,
  targetKind: 'player' | 'card',
  targetSeat: number,
  targetCardId: string | undefined,
  rawAmount: number,
  events: ReduceResult['events'],
  sourceCard?: CardObject
): void {
  // CR 702.16e: Protection prevents all non-combat damage from matching sources (no Lifelink/Deathtouch/Infect!)
  if (targetKind === 'card' && targetCardId && sourceCard) {
    const tgtD = state.derived.byCardId[targetCardId];
    if (hasProtectionFrom(tgtD, sourceCard)) {
      appendLog(state, sourceSeat, 'replacement', `${sourceCard.name}'s ${rawAmount} damage to ${tgtD?.name || 'target'} was prevented by Protection (CR 702.16e).`);
      return;
    }
  }

  const repRes = runReplacementPipeline(
    state,
    {
      kind: 'DAMAGE',
      seatIdx: targetSeat,
      cardId: targetCardId,
      sourceSeat,
      amount: rawAmount,
      appliedReplacementIds: []
    },
    { autoOrder: true }
  );
  repRes.logs.forEach(m => appendLog(state, sourceSeat, 'replacement', m));
  const dmg = repRes.event.prevented ? 0 : (repRes.event.amount ?? rawAmount);
  if (dmg <= 0) return;

  const srcKws = sourceCard
    ? (state.derived.byCardId[sourceCard.id]?.keywords || compileCardDSL(sourceCard).keywords)
    : [];

  if (srcKws.includes('Lifelink') && state.players[sourceSeat]) {
    state.players[sourceSeat].life += dmg;
    enqueueTriggersForEvent(state, 'LIFE_GAINED', sourceSeat, undefined, dmg);
    appendLog(state, sourceSeat, 'action', `${state.players[sourceSeat].name} gained ${dmg} life (Lifelink).`);
  }

  if (targetKind === 'player') {
    const tgt = state.players[targetSeat];
    if (tgt) {
      if (srcKws.includes('Infect')) {
        tgt.counters.poison = (tgt.counters.poison || 0) + dmg;
        appendLog(state, sourceSeat, 'action', `Dealt ${dmg} Infect damage to ${tgt.name} (${dmg} poison counter(s)).`);
      } else {
        tgt.life -= dmg;
        enqueueTriggersForEvent(state, 'LIFE_LOST', targetSeat, undefined, dmg);
        appendLog(state, sourceSeat, 'action', `Dealt ${dmg} spell damage to ${tgt.name}.`);
      }
    }
  } else if (targetCardId && state.cards[targetCardId]) {
    const tgtCard = state.cards[targetCardId];
    const tgtD = state.derived.byCardId[tgtCard.id];
    if (tgtD?.isPlaneswalker) {
      tgtCard.counters.Loyalty = Math.max(0, (tgtCard.counters.Loyalty ?? tgtD.loyalty) - dmg);
    } else if (srcKws.includes('Infect') || srcKws.includes('Wither')) {
      tgtCard.counters['-1/-1'] = (tgtCard.counters['-1/-1'] || 0) + dmg;
    } else {
      tgtCard.damage += dmg;
    }
    if (srcKws.includes('Deathtouch') && !tgtD?.isPlaneswalker) {
      tgtCard.deathtouchDamageReceived = true;
    }
    appendLog(state, sourceSeat, 'action', `Dealt ${dmg} spell damage to ${tgtCard.name}.`);
  }
  events.push({ type: 'SPELL_DAMAGE', detail: { sourceSeat, targetKind, targetSeat, targetCardId, amount: dmg } });
}

function enqueueWardTriggersForTargets(
  state: GameState,
  targetingItem: GameState['stack'][number],
  targets: GameState['stack'][number]['targets']
): void {
  for (const tgt of targets) {
    if (tgt.kind !== 'card' || !tgt.id) continue;
    const tgtCard = state.cards[tgt.id];
    const tgtD = state.derived.byCardId[tgt.id];
    if (!tgtCard || tgtCard.zone !== 'battlefield' || !tgtD?.wardCost) continue;
    if (tgtD.controllerSeat === targetingItem.controllerSeat) continue;
    state.stack.push({
      id: `ward_${state.seq}_${tgtCard.id}_${state.nextTimestamp++}`,
      kind: 'trigger',
      name: `Ward ${tgtD.wardCost.label} (${tgtD.name})`,
      img: tgtCard.img,
      controllerSeat: tgtD.controllerSeat,
      ownerSeat: tgtD.controllerSeat,
      sourceCardId: tgtCard.id,
      oracleText: `Ward ${tgtD.wardCost.label} — Counter ${targetingItem.name} unless its controller pays ${tgtD.wardCost.label}.`,
      optional: false,
      targets: [{ kind: 'stack', id: targetingItem.id, seatIdx: targetingItem.controllerSeat, label: targetingItem.name }],
      wardCost: tgtD.wardCost,
      wardTargetStackId: targetingItem.id,
      wardPayerSeat: targetingItem.controllerSeat,
      quickEffects: []
    });
    appendLog(state, tgtD.controllerSeat, 'trigger', `Ward ${tgtD.wardCost.label} triggered for ${tgtD.name} against ${targetingItem.name}!`);
  }
}

function executeEffectListInternal(
  state: GameState,
  item: GameState['stack'][number],
  effects: import('./types/index.js').SpellEffectSpec[],
  targetReq: import('./types/index.js').TargetRequirementKind | undefined,
  events: ReduceResult['events']
): void {
  if (!effects.length) return;

  const primaryTarget = item.targets[0];
  const ctrlSeat = item.controllerSeat;
  const ctx = { lastExiledCardIds: [] as string[], lastCreatedTokenCount: null as number | null };

  // Validate primary target still exists if effect required one (CR 608.2b fizzle check!)
  if (targetReq && primaryTarget) {
    if (primaryTarget.kind === 'stack') {
      if (!state.stack.some(s => s.id === primaryTarget.id)) {
        appendLog(state, ctrlSeat, 'system', `${item.name} fizzled (target spell no longer on stack).`);
        return;
      }
    } else if (primaryTarget.kind === 'card' && primaryTarget.id) {
      const tc = state.cards[primaryTarget.id];
      const td = state.derived.byCardId[primaryTarget.id];
      const srcCard = item.cardId ? state.cards[item.cardId] : item.sourceCardId ? state.cards[item.sourceCardId] : undefined;
      if (
        !tc ||
        tc.zone !== 'battlefield' ||
        td?.keywords.includes('Shroud') ||
        (td?.keywords.includes('Hexproof') && td.controllerSeat !== ctrlSeat) ||
        hasProtectionFrom(td, srcCard)
      ) {
        appendLog(state, ctrlSeat, 'system', `${item.name} fizzled (target is no longer legal).`);
        return;
      }
    }
  }

  let deferDrawsToScryPrompt = false;
  let lastScryPrompt: Extract<GameState['prompts'][number], { kind: 'SCRY_SURVEIL' }> | null = null;

  for (const eff of effects) {
    switch (eff.kind) {
      case 'SCRY_SURVEIL': {
        const p = state.players[ctrlSeat];
        if (!p || !p.zones.library.length) break;
        const count = Math.min(eff.count || 1, p.zones.library.length);
        // Top of library is the END of p.zones.library!
        const topSlice = p.zones.library.slice(p.zones.library.length - count).reverse();
        const prompt: Extract<GameState['prompts'][number], { kind: 'SCRY_SURVEIL' }> = {
          id: `scry_${state.seq}_${state.nextTimestamp++}`,
          kind: 'SCRY_SURVEIL',
          seatIdx: ctrlSeat,
          targetLibrarySeat: ctrlSeat,
          mode: eff.scryMode === 'surveil' ? 'surveil' : 'scry',
          sourceName: item.name,
          cardIds: topSlice,
          allowShuffle: eff.allowShuffle
        };
        state.prompts.push(prompt);
        lastScryPrompt = prompt;
        deferDrawsToScryPrompt = true;
        appendLog(state, ctrlSeat, 'action', `${p.name} looks at top ${count} card(s) to ${eff.scryMode || 'scry'} (${item.name}).`);
        break;
      }

      case 'FATESEAL_LOOK_TOP': {
        const tgtSeat =
          eff.target === 'player' && primaryTarget?.kind === 'player' && primaryTarget.seatIdx !== undefined
            ? primaryTarget.seatIdx
            : ctrlSeat;
        const tgtPlayer = state.players[tgtSeat];
        if (!tgtPlayer || !tgtPlayer.zones.library.length) break;
        const count = Math.min(eff.count || 1, tgtPlayer.zones.library.length);
        const topSlice = tgtPlayer.zones.library.slice(tgtPlayer.zones.library.length - count).reverse();
        state.prompts.push({
          id: `scry_${state.seq}_${state.nextTimestamp++}`,
          kind: 'SCRY_SURVEIL',
          seatIdx: ctrlSeat,
          targetLibrarySeat: tgtSeat,
          mode: 'scry',
          sourceName: `${item.name} (${tgtPlayer.name}'s library)`,
          cardIds: topSlice
        });
        appendLog(state, ctrlSeat, 'action', `${state.players[ctrlSeat]?.name} looks at top ${count} card(s) of ${tgtPlayer.name}'s library (${item.name}).`);
        break;
      }

      case 'EXILE_LIBRARY': {
        const tgtSeat =
          eff.target === 'player' && primaryTarget?.kind === 'player' && primaryTarget.seatIdx !== undefined
            ? primaryTarget.seatIdx
            : ctrlSeat;
        const tgtPlayer = state.players[tgtSeat];
        if (!tgtPlayer) break;
        const exiledCount = tgtPlayer.zones.library.length;
        for (const cid of [...tgtPlayer.zones.library]) {
          const c = state.cards[cid];
          if (c) executeMoveCardWithReplacement(state, c, 'exile', events);
        }
        appendLog(state, ctrlSeat, 'action', `${item.name} exiled all ${exiledCount} card(s) from ${tgtPlayer.name}'s library!`);
        if (eff.shuffleHandIntoLibrary && tgtPlayer.zones.hand.length > 0) {
          const handCount = tgtPlayer.zones.hand.length;
          for (const cid of [...tgtPlayer.zones.hand]) {
            const c = state.cards[cid];
            if (c) {
              c.zone = 'library';
              tgtPlayer.zones.library.push(cid);
            }
          }
          tgtPlayer.zones.hand = [];
          const shuffled = deterministicShuffle(tgtPlayer.zones.library, state.rngSeed);
          tgtPlayer.zones.library = shuffled.items;
          state.rngSeed = shuffled.seed;
          appendLog(state, tgtSeat, 'action', `${tgtPlayer.name} shuffled their ${handCount}-card hand into their library.`);
        }
        break;
      }

      case 'TUTOR_LIBRARY': {
        const p = state.players[ctrlSeat];
        if (!p) break;
        const filterSubs = eff.tutorSubtypes;
        const matchingIds = p.zones.library.filter(cid => {
          const c = state.cards[cid];
          if (!c) return false;
          if (!filterSubs || !filterSubs.length) return true;
          return filterSubs.some(sub => new RegExp(`\\b${sub}\\b`, 'i').test(c.typeLine));
        });
        state.prompts.push({
          id: `tutor_${state.seq}_${state.nextTimestamp++}`,
          kind: 'TUTOR_LIBRARY',
          seatIdx: ctrlSeat,
          sourceName: item.name,
          destination: eff.tutorDest || 'hand',
          tapped: eff.tapped,
          filterSubtypes: filterSubs,
          cardIds: matchingIds
        });
        appendLog(state, ctrlSeat, 'action', `${p.name} searches library (${matchingIds.length} match(es)) for ${item.name}.`);
        break;
      }
      case 'COUNTER_SPELL': {
        if (primaryTarget && primaryTarget.kind === 'stack' && primaryTarget.id) {
          const stIdx = state.stack.findIndex(s => s.id === primaryTarget.id);
          if (stIdx !== -1) {
            const targetItem = state.stack[stIdx];
            if (targetItem.cantBeCountered) {
              appendLog(state, ctrlSeat, 'action', `${targetItem.name} can't be countered (${item.name} had no effect).`);
              break;
            }
            const [countered] = state.stack.splice(stIdx, 1);
            if (countered.kind === 'spell' && countered.cardId && state.cards[countered.cardId]) {
              executeMoveCardWithReplacement(state, state.cards[countered.cardId], 'graveyard', events);
            }
            appendLog(state, ctrlSeat, 'action', `${item.name} countered ${countered.name}!`);
          }
        }
        break;
      }

      case 'DEAL_DAMAGE': {
        const srcCard = item.cardId ? state.cards[item.cardId] : item.sourceCardId ? state.cards[item.sourceCardId] : undefined;
        // CR 603.12: "When you do..." reflexive trigger does NOT trigger if the preceding token creation was prevented (0 created)!
        if (eff.reflexiveTarget && !primaryTarget && ctx.lastCreatedTokenCount === 0) {
          appendLog(state, ctrlSeat, 'action', `${item.name}: preceding token creation produced 0 tokens — reflexive trigger skipped.`);
          break;
        }
        // CR 603.4: Optional reflexive / intervening-if condition ("if you control a red permanent other than ~")
        // Checked BOTH when queueing the reflexive trigger AND when the reflexive trigger resolves from The Stack!
        if (eff.conditionOtherColorPermanent) {
          const reqColor = eff.conditionOtherColorPermanent;
          const ctrlPlayer = state.players[ctrlSeat];
          const hasOtherColoredPerm = Boolean(
            ctrlPlayer?.zones.battlefield.some(cid => {
              if (srcCard && cid === srcCard.id) return false;
              const d = state.derived.byCardId[cid];
              return Boolean(d && d.colors.includes(reqColor));
            })
          );
          if (!hasOtherColoredPerm) {
            appendLog(state, ctrlSeat, 'action', `${item.name}: no other ${reqColor} permanent controlled — reflexive damage skipped.`);
            break;
          }
        }

        if (eff.target === 'each_player' && eff.amountExpr === 'nonbasic_lands_controlled') {
          for (const p of state.players) {
            if (p.lost) continue;
            const nonBasics = p.zones.battlefield.filter(cid => {
              const d = state.derived.byCardId[cid];
              return Boolean(d?.isLand && !d.isBasicLand);
            }).length;
            if (nonBasics > 0) {
              applyNonCombatDamageInternal(state, ctrlSeat, 'player', p.seatIdx, undefined, nonBasics, events, srcCard);
            }
          }
          break;
        }

        const amt = eff.amountExpr
          ? evaluateAmountExpr(state, ctrlSeat, eff.amountExpr, eff.amount || 0)
          : (eff.amount || 0);

        if (eff.reflexiveTarget && !primaryTarget) {
          const req: import('./types/index.js').TargetRequirementKind =
            eff.target === 'any_target' || eff.target === 'creature_or_pw' || eff.target === 'creature' || eff.target === 'player'
              ? eff.target
              : 'any_target';
          const legal = getLegalTargetsForRequirement(state, ctrlSeat, req);
          if (legal.length === 0) break;
          const ctrlPlayer = state.players[ctrlSeat];
          if (ctrlPlayer && !ctrlPlayer.isAI) {
            state.prompts.push({
              id: `choose_dmg_${state.seq}_${state.nextTimestamp++}`,
              kind: 'CHOOSE_TARGET_DAMAGE',
              seatIdx: ctrlSeat,
              sourceCardId: srcCard?.id,
              sourceName: item.name,
              amount: amt,
              ...(eff.amountExpr ? { amountExpr: eff.amountExpr } : {}),
              ...(eff.conditionOtherColorPermanent ? { conditionOtherColorPermanent: eff.conditionOtherColorPermanent } : {}),
              targetRequirement: req,
              reason: eff.amountExpr === 'creatures_you_control'
                ? `${item.name} deals damage equal to the number of creatures you control (currently ${amt}) to any target.`
                : `${item.name} deals ${amt} damage to any target.`
            });
            appendLog(state, ctrlSeat, 'action', `${ctrlPlayer.name} must choose a target for ${item.name} (currently ${amt} damage).`);
            break;
          }
          // AI chooses best legal opponent target (planeswalker / killable creature / opponent player)
          const oppTargets = legal.filter(t => t.seatIdx !== ctrlSeat);
          const pick =
            oppTargets.find(t => t.kind === 'card' && t.id && state.derived.byCardId[t.id]?.isPlaneswalker) ||
            oppTargets.find(t => {
              if (t.kind !== 'card' || !t.id) return false;
              const td = state.derived.byCardId[t.id];
              const tc = state.cards[t.id];
              return Boolean(td?.isCreature && (td.toughness ?? 0) - (tc?.damage || 0) <= amt);
            }) ||
            oppTargets.find(t => t.kind === 'player') ||
            oppTargets[0] ||
            legal[0];
          // CR 603.12 / 603.4 / 608.2h / 117.3: Push reflexive triggered ability onto The Stack targeting `pick`
          // preserving `amountExpr` and `conditionOtherColorPermanent` so both are re-evaluated on resolution!
          const srcFace = srcCard?.faces?.[srcCard.activeFaceIndex || 0];
          const reflexiveDmgItem = {
            id: `ref_dmg_${state.seq}_${state.nextTimestamp++}`,
            kind: 'trigger' as const,
            name: `${srcFace?.name || item.name} (reflexive trigger)`,
            img: srcFace?.img || item.img,
            controllerSeat: ctrlSeat,
            ownerSeat: ctrlSeat,
            sourceCardId: srcCard?.id,
            oracleText: eff.amountExpr === 'creatures_you_control'
              ? `Deal damage equal to the number of creatures you control (currently ${amt}) to ${pick.label}.`
              : `Deal ${amt} damage to ${pick.label}.`,
            optional: false,
            targets: [pick],
            targetRequirement: req,
            abilityEffects: [
              {
                kind: 'DEAL_DAMAGE' as const,
                target: req,
                amount: eff.amountExpr ? 0 : amt,
                ...(eff.amountExpr ? { amountExpr: eff.amountExpr } : {}),
                ...(eff.conditionOtherColorPermanent ? { conditionOtherColorPermanent: eff.conditionOtherColorPermanent } : {})
              }
            ],
            quickEffects: []
          };
          state.stack.push(reflexiveDmgItem);
          enqueueWardTriggersForTargets(state, reflexiveDmgItem, [pick]);
          appendLog(state, ctrlSeat, 'trigger', `${reflexiveDmgItem.name} put on The Stack targeting ${pick.label} (${amt} damage).`);
          break;
        }

        if (amt <= 0) break;

        if (eff.target === 'self') {
          applyNonCombatDamageInternal(state, ctrlSeat, 'player', ctrlSeat, undefined, amt, events, srcCard);
        } else if (eff.target === 'all_creatures') {
          for (const p of state.players) {
            for (const cid of [...p.zones.battlefield]) {
              const d = state.derived.byCardId[cid];
              if (d?.isCreature) applyNonCombatDamageInternal(state, ctrlSeat, 'card', p.seatIdx, cid, amt, events, srcCard);
            }
          }
        } else if (eff.target === 'each_opponent') {
          for (const p of state.players) {
            if (p.seatIdx !== ctrlSeat && !p.lost) {
              applyNonCombatDamageInternal(state, ctrlSeat, 'player', p.seatIdx, undefined, amt, events, srcCard);
            }
          }
        } else if (primaryTarget) {
          if (primaryTarget.kind === 'player' && primaryTarget.seatIdx !== undefined) {
            applyNonCombatDamageInternal(state, ctrlSeat, 'player', primaryTarget.seatIdx, undefined, amt, events, srcCard);
          } else if (primaryTarget.kind === 'card' && primaryTarget.id) {
            const tc = state.cards[primaryTarget.id];
            if (tc) applyNonCombatDamageInternal(state, ctrlSeat, 'card', tc.controllerSeat, tc.id, amt, events, srcCard);
          }
        }
        break;
      }

      case 'DESTROY': {
        if (eff.target === 'all_creatures' || eff.target === 'all_nonland' || eff.target === 'all_artifacts_creatures_enchantments') {
          const wipeBatchDedup = new Set<string>();
          for (const p of state.players) {
            for (const cid of [...p.zones.battlefield]) {
              const d = state.derived.byCardId[cid];
              const c = state.cards[cid];
              if (!c || !d || d.keywords.includes('Indestructible')) continue;
              const match =
                eff.target === 'all_creatures'
                  ? d.isCreature
                  : eff.target === 'all_nonland'
                  ? !d.isLand
                  : d.isArtifact || d.isCreature || d.isEnchantment;
              if (match) executeMoveCardWithReplacement(state, c, 'graveyard', events, 'top', undefined, wipeBatchDedup);
            }
          }
          appendLog(state, ctrlSeat, 'action', `${item.name} destroyed matching non-indestructible permanents.`);
        } else if (primaryTarget && primaryTarget.kind === 'card' && primaryTarget.id) {
          const tc = state.cards[primaryTarget.id];
          const td = state.derived.byCardId[primaryTarget.id];
          if (tc && tc.zone === 'battlefield') {
            if (td?.keywords.includes('Indestructible')) {
              appendLog(state, ctrlSeat, 'system', `${tc.name} is Indestructible and survived ${item.name}.`);
            } else {
              executeMoveCardWithReplacement(state, tc, 'graveyard', events);
              appendLog(state, ctrlSeat, 'action', `${item.name} destroyed ${tc.name}.`);
            }
          }
        }
        break;
      }

      case 'EXILE': {
        if (eff.target === 'all_creatures') {
          for (const p of state.players) {
            for (const cid of [...p.zones.battlefield]) {
              const d = state.derived.byCardId[cid];
              const c = state.cards[cid];
              if (c && d?.isCreature) executeMoveCardWithReplacement(state, c, 'exile', events);
            }
          }
          appendLog(state, ctrlSeat, 'action', `${item.name} exiled all creatures.`);
        } else if (primaryTarget && primaryTarget.kind === 'card' && primaryTarget.id) {
          const tc = state.cards[primaryTarget.id];
          const td = state.derived.byCardId[primaryTarget.id];
          if (tc && tc.zone === 'battlefield') {
            const targetCtrl = tc.controllerSeat;
            const targetPow = Math.max(0, td?.power || 0);
            executeMoveCardWithReplacement(state, tc, 'exile', events);
            if (eff.returnImmediately && (tc.zone as ZoneId) === 'exile') {
              tc.controllerSeat = tc.ownerSeat;
              executeMoveCardWithReplacement(state, tc, 'battlefield', events);
              appendLog(state, ctrlSeat, 'action', `${item.name} flickered ${tc.name} (exiled and returned to the battlefield).`);
            } else {
              if (eff.untilSourceLeaves && item.sourceCardId && (tc.zone as ZoneId) === 'exile') {
                tc.exiledUntilSourceLeavesId = item.sourceCardId;
              }
              if (eff.returnAtNextEndStep && (tc.zone as ZoneId) === 'exile') {
                tc.delayedReturnEndStep = {
                  sourceCardId: item.sourceCardId,
                  sourceSeat: ctrlSeat,
                  putPlusCounterOnSourceIfOwnControl: eff.putCounterOnSourceIfOwnReturn
                };
              }
              appendLog(
                state,
                ctrlSeat,
                'action',
                `${item.name} exiled ${tc.name}${eff.untilSourceLeaves ? ` until ${item.name} leaves the battlefield` : eff.returnAtNextEndStep ? ' (returns at the beginning of the next end step)' : ''}.`
              );
            }
            if (eff.grantControllerLifePower && targetPow > 0 && state.players[targetCtrl]) {
              state.players[targetCtrl].life += targetPow;
              enqueueTriggersForEvent(state, 'LIFE_GAINED', targetCtrl, undefined, targetPow);
              appendLog(state, targetCtrl, 'action', `${state.players[targetCtrl].name} gained ${targetPow} life (Swords to Plowshares).`);
            }
            if (eff.grantControllerBasicLand && state.players[targetCtrl]) {
              const p = state.players[targetCtrl];
              const basicId = p.zones.library.find(id => /\bbasic\b.*\bland\b/i.test(state.cards[id]?.typeLine || ''));
              if (basicId && state.cards[basicId]) {
                const land = state.cards[basicId];
                executeMoveCardWithReplacement(state, land, 'battlefield', events);
                land.tapped = true;
                appendLog(state, targetCtrl, 'action', `${p.name} searched a basic land (${land.name}) tapped (Path to Exile).`);
              }
            }
          }
        }
        break;
      }

      case 'BOUNCE': {
        if (eff.target === 'all_creatures') {
          for (const p of state.players) {
            for (const cid of [...p.zones.battlefield]) {
              const d = state.derived.byCardId[cid];
              const c = state.cards[cid];
              if (c && d?.isCreature) executeMoveCardWithReplacement(state, c, 'hand', events);
            }
          }
        } else if (
          eff.target === 'your_land' ||
          eff.target === 'your_creature' ||
          eff.target === 'your_artifact' ||
          eff.target === 'your_enchantment' ||
          eff.target === 'your_permanent'
        ) {
          const p = state.players[ctrlSeat];
          if (!p) break;
          const candidates = p.zones.battlefield
            .map(cid => state.cards[cid])
            .filter((c): c is NonNullable<typeof c> => {
              if (!c || c.zone !== 'battlefield') return false;
              if (eff.excludeSelf && item.cardId && c.id === item.cardId) return false;
              const d = state.derived.byCardId[c.id];
              const tl = (d?.typeLine || c.typeLine || '').toLowerCase();
              if (eff.target === 'your_land') return d?.isLand ?? /\bland\b/.test(tl);
              if (eff.target === 'your_creature') return d?.isCreature ?? /\bcreature\b/.test(tl);
              if (eff.target === 'your_artifact') return d?.isArtifact ?? /\bartifact\b/.test(tl);
              if (eff.target === 'your_enchantment') return d?.isEnchantment ?? /\benchantment\b/.test(tl);
              return true;
            });
          if (candidates.length === 0) break;
          if (candidates.length === 1 || p.isAI) {
            // Single legal permanent or AI: bounce tapped land first (preserving untapped mana), else first candidate
            const chosen =
              candidates.find(c => c.tapped && c.id !== item.cardId) ||
              candidates.find(c => c.id !== item.cardId) ||
              candidates[0]!;
            executeMoveCardWithReplacement(state, chosen, 'hand', events);
            appendLog(state, ctrlSeat, 'action', `${item.name} returned ${chosen.name} to its owner's hand.`);
          } else {
            const labelMap: Record<string, string> = {
              your_land: 'land',
              your_creature: 'creature',
              your_artifact: 'artifact',
              your_enchantment: 'enchantment',
              your_permanent: 'permanent',
            };
            state.prompts.push({
              id: `bounce_own_${state.seq}_${state.nextTimestamp++}`,
              kind: 'BOUNCE_OWN_CHOICE',
              seatIdx: ctrlSeat,
              sourceName: item.name,
              filterLabel: labelMap[eff.target] || 'permanent',
              cardIds: candidates.map(c => c.id),
            });
            appendLog(state, ctrlSeat, 'action', `${p.name} must choose a ${labelMap[eff.target] || 'permanent'} to return to its owner's hand (${item.name}).`);
          }
        } else if (primaryTarget && primaryTarget.kind === 'card' && primaryTarget.id) {
          const tc = state.cards[primaryTarget.id];
          if (tc && tc.zone === 'battlefield') {
            executeMoveCardWithReplacement(state, tc, 'hand', events);
            appendLog(state, ctrlSeat, 'action', `${item.name} returned ${tc.name} to hand.`);
          }
        }
        break;
      }

      case 'PUMP_EOT': {
        const parsed = parsePtModString(eff.ptMod || '+1/+1');
        if (eff.target === 'your_creatures') {
          state.manualContinuousEffects.push({
            id: `spell_${state.seq}_${state.nextTimestamp}`,
            subId: 'spell_pump_team',
            auto: false,
            enabled: true,
            sourceName: item.name,
            sourceSeat: ctrlSeat,
            layer: 7,
            sublayer: '7c',
            scope: 'your_creatures',
            modPower: parsed.modP,
            modToughness: parsed.modT,
            duration: 'eot',
            summary: `${item.name}: Your creatures get ${eff.ptMod} EOT`,
            timestamp: state.nextTimestamp++
          });
          if (eff.keywords?.length) {
            state.manualContinuousEffects.push({
              id: `spellkw_${state.seq}_${state.nextTimestamp}`,
              subId: 'spell_kw_team',
              auto: false,
              enabled: true,
              sourceName: item.name,
              sourceSeat: ctrlSeat,
              layer: 6,
              scope: 'your_creatures',
              addKeywords: eff.keywords,
              duration: 'eot',
              summary: `${item.name}: Your creatures gain ${eff.keywords.join(', ')} EOT`,
              timestamp: state.nextTimestamp++
            });
          }
        } else if (primaryTarget && primaryTarget.kind === 'card' && primaryTarget.id) {
          const tc = state.cards[primaryTarget.id];
          if (tc && tc.zone === 'battlefield') {
            state.manualContinuousEffects.push({
              id: `spell_${state.seq}_${state.nextTimestamp}`,
              subId: 'spell_pump',
              auto: false,
              enabled: true,
              sourceName: item.name,
              sourceSeat: ctrlSeat,
              targetCardId: tc.id,
              layer: 7,
              sublayer: '7c',
              scope: 'specific_card',
              modPower: parsed.modP,
              modToughness: parsed.modT,
              duration: 'eot',
              summary: `${item.name}: ${tc.name} gets ${eff.ptMod} EOT`,
              timestamp: state.nextTimestamp++
            });
            if (eff.keywords?.length) {
              state.manualContinuousEffects.push({
                id: `spellkw_${state.seq}_${state.nextTimestamp}`,
                subId: 'spell_kw',
                auto: false,
                enabled: true,
                sourceName: item.name,
                sourceSeat: ctrlSeat,
                targetCardId: tc.id,
                layer: 6,
                scope: 'specific_card',
                addKeywords: eff.keywords,
                duration: 'eot',
                summary: `${item.name}: ${tc.name} gains ${eff.keywords.join(', ')} EOT`,
                timestamp: state.nextTimestamp++
              });
            }
            appendLog(state, ctrlSeat, 'action', `${tc.name} got ${eff.ptMod} until end of turn.`);
          }
        }
        break;
      }

      case 'RAMP_BASIC_LAND': {
        const p = state.players[ctrlSeat];
        if (!p) break;
        const basicId = p.zones.library.find(id => /\bbasic\b.*\bland\b/i.test(state.cards[id]?.typeLine || ''));
        if (basicId && state.cards[basicId]) {
          const land = state.cards[basicId];
          executeMoveCardWithReplacement(state, land, 'battlefield', events);
          if (eff.tapped) land.tapped = true;
          appendLog(state, ctrlSeat, 'action', `${p.name} ramped ${land.name} onto the battlefield${eff.tapped ? ' tapped' : ''}.`);
        }
        if (eff.extraToHand) {
          const secondBasic = p.zones.library.find(id => /\bbasic\b.*\bland\b/i.test(state.cards[id]?.typeLine || ''));
          if (secondBasic && state.cards[secondBasic]) {
            executeMoveCardWithReplacement(state, state.cards[secondBasic], 'hand', events);
          }
        }
        break;
      }

      case 'DRAW': {
        const drawN = eff.amountExpr
          ? evaluateAmountExpr(state, ctrlSeat, eff.amountExpr, eff.count || 1)
          : (eff.count || 1);
        if (deferDrawsToScryPrompt && lastScryPrompt) {
          lastScryPrompt.thenDraw = (lastScryPrompt.thenDraw || 0) + drawN;
        } else if (drawN > 0) {
          executeDrawCard(state, ctrlSeat, drawN, events);
        }
        break;
      }

      case 'LOOK_TOP_PICK': {
        const p = state.players[ctrlSeat];
        if (!p || !p.zones.library.length) break;
        const n = Math.min(eff.lookTopCount || 4, p.zones.library.length);
        const topIds = p.zones.library.slice(p.zones.library.length - n).reverse();
        const filt = eff.lookTopFilter || 'any';
        const subFilt = eff.lookTopSubtypes;
        const matchingIds = topIds.filter(cid => {
          const c = state.cards[cid];
          if (!c) return false;
          const cType = getActiveFaceTypeLine(c);
          if (subFilt && subFilt.length > 0 && !subFilt.some(s => new RegExp(`\\b${s}\\b`, 'i').test(cType))) {
            return false;
          }
          if (filt === 'any') return true;
          if (filt === 'colorless') return (c.colors || []).length === 0;
          if (filt === 'creature') return /\bcreature\b/i.test(cType);
          if (filt === 'land') return /\bland\b/i.test(cType);
          if (filt === 'instant_or_sorcery') return /\b(instant|sorcery)\b/i.test(cType);
          if (filt === 'permanent') return !/\b(instant|sorcery)\b/i.test(cType);
          return true;
        });
        state.prompts.push({
          id: `look_${state.seq}_${state.nextTimestamp++}`,
          kind: 'TUTOR_LIBRARY',
          seatIdx: ctrlSeat,
          sourceName: `${item.name} (Top ${n})`,
          destination: eff.lookTopDest || 'hand',
          tapped: eff.tapped,
          attacking: eff.attacking,
          grantKeywordsEot: eff.grantKeywordsEot,
          filterSubtypes: subFilt,
          cardIds: matchingIds,
          sourceTopCardIds: topIds
        });
        appendLog(state, ctrlSeat, 'action', `${p.name} looked at the top ${n} card(s) for ${item.name} (${matchingIds.length} match(es)).`);
        break;
      }

      case 'PUT_FROM_HAND_TO_LIBRARY': {
        const p = state.players[ctrlSeat];
        if (!p || p.zones.hand.length === 0) break;
        const need = Math.min(p.zones.hand.length, eff.count || 1);
        state.prompts.push({
          id: `handch_${state.seq}_${state.nextTimestamp++}`,
          kind: 'HAND_CHOICE',
          seatIdx: ctrlSeat,
          sourceName: item.name,
          actionKind: eff.libraryPosition === 'bottom' ? 'put_bottom' : 'put_top',
          count: need
        });
        appendLog(state, ctrlSeat, 'action', `${p.name} must put ${need} card(s) from hand on ${eff.libraryPosition === 'bottom' ? 'bottom' : 'top'} of library (${item.name}).`);
        break;
      }

      case 'DISCARD_CARDS': {
        const tgtSeat =
          eff.target === 'player' && primaryTarget?.kind === 'player' && primaryTarget.seatIdx !== undefined
            ? primaryTarget.seatIdx
            : ctrlSeat;
        const p = state.players[tgtSeat];
        if (!p || p.zones.hand.length === 0) break;
        const need = Math.min(p.zones.hand.length, eff.count || 1);
        state.prompts.push({
          id: `handch_${state.seq}_${state.nextTimestamp++}`,
          kind: 'HAND_CHOICE',
          seatIdx: tgtSeat,
          sourceName: item.name,
          actionKind: 'discard',
          count: need,
          ...(eff.upTo ? { upTo: true } : {}),
          ...(eff.drawEqualToDiscarded ? { drawEqualToDiscarded: true } : {})
        });
        appendLog(state, tgtSeat, 'action', `${p.name} may discard ${eff.upTo ? 'up to ' : ''}${need} card(s) (${item.name}).`);
        break;
      }

      case 'GAIN_LIFE': {
        const gAmt = eff.amountExpr
          ? evaluateAmountExpr(state, ctrlSeat, eff.amountExpr, eff.amount || 1)
          : (eff.amount || 1);
        const p = state.players[ctrlSeat];
        if (p && gAmt > 0) {
          p.life += gAmt;
          appendLog(state, ctrlSeat, 'action', `${p.name} gained ${gAmt} life from ${item.name} (now ${p.life}).`);
          enqueueTriggersForEvent(state, 'LIFE_GAINED', ctrlSeat, undefined, gAmt);
        }
        break;
      }

      case 'SELF_LOSE_LIFE': {
        const p = state.players[ctrlSeat];
        const amt = eff.amount || 1;
        if (p && amt > 0) {
          p.life -= amt;
          appendLog(state, ctrlSeat, 'action', `${p.name} lost ${amt} life from ${item.name} (now ${p.life}).`);
          enqueueTriggersForEvent(state, 'LIFE_LOST', ctrlSeat, undefined, amt);
        }
        break;
      }

      case 'OPPONENTS_LOSE_LIFE': {
        const amt = eff.amount || 1;
        if (eff.target === 'damaged_player' && item.affectedSeat !== undefined && state.players[item.affectedSeat]) {
          const p = state.players[item.affectedSeat];
          if (!p.lost && amt > 0) {
            p.life -= amt;
            appendLog(state, p.seatIdx, 'action', `${p.name} lost ${amt} life from ${item.name} (now ${p.life}).`);
            enqueueTriggersForEvent(state, 'LIFE_LOST', p.seatIdx, undefined, amt);
          }
        } else {
          for (const p of state.players) {
            if (p.seatIdx !== ctrlSeat && !p.lost && amt > 0) {
              p.life -= amt;
              appendLog(state, p.seatIdx, 'action', `${p.name} lost ${amt} life from ${item.name} (now ${p.life}).`);
              enqueueTriggersForEvent(state, 'LIFE_LOST', p.seatIdx, undefined, amt);
            }
          }
        }
        break;
      }

      case 'EXILE_TOP_LIBRARY': {
        const cnt = eff.count || 1;
        const seatsToExile: number[] = [];
        if (eff.target === 'damaged_player') {
          if (item.affectedSeat !== undefined && state.players[item.affectedSeat]) {
            seatsToExile.push(item.affectedSeat);
          }
        } else if (eff.target === 'self') {
          seatsToExile.push(ctrlSeat);
        } else if (eff.target === 'each_opponent') {
          for (const p of state.players) {
            if (p.seatIdx !== ctrlSeat && !p.lost) seatsToExile.push(p.seatIdx);
          }
        } else if (eff.target === 'player' && primaryTarget?.kind === 'player' && primaryTarget.seatIdx !== undefined) {
          seatsToExile.push(primaryTarget.seatIdx);
        }
        for (const sIdx of seatsToExile) {
          const tgtPlayer = state.players[sIdx];
          if (!tgtPlayer) continue;
          const exiledNames: string[] = [];
          for (let i = 0; i < cnt; i++) {
            const topId = tgtPlayer.zones.library[tgtPlayer.zones.library.length - 1];
            const topCard = topId ? state.cards[topId] : undefined;
            if (!topCard) break;
            executeMoveCardWithReplacement(state, topCard, 'exile', events);
            ctx.lastExiledCardIds.push(topCard.id);
            exiledNames.push(topCard.name);
          }
          if (exiledNames.length) {
            appendLog(
              state,
              ctrlSeat,
              'action',
              `${state.players[ctrlSeat]?.name || 'Player'} exiled ${exiledNames.join(', ')} from the top of ${tgtPlayer.name}'s library (${item.name}).`
            );
          }
        }
        break;
      }

      case 'CREATE_TOKEN': {
        const tokCount = eff.amountExpr
          ? evaluateAmountExpr(state, ctrlSeat, eff.amountExpr, eff.count || 1) * (eff.count || 1)
          : (eff.count || 1);
        if (tokCount > 0) {
          const created = executeCreateToken(
            state,
            ctrlSeat,
            {
              name: eff.tokenName || 'Token',
              typeLine: eff.tokenTypeLine || 'Token Creature',
              power: eff.tokenPower,
              toughness: eff.tokenToughness,
              colors: eff.tokenColors?.length
                ? eff.tokenColors
                : (eff.tokenName === 'Warrior' ? ['R'] : eff.tokenName === 'Cat' ? ['W'] : []),
              keywords: eff.keywords,
              oracleText: eff.tokenOracleText,
              tapped: eff.tapped,
              attacking: eff.attacking,
              sacrificeAtNextEndStep: eff.sacrificeAtNextEndStep,
              sourceName: item.name,
              sourceCardId: item.sourceCardId,
              count: tokCount
            },
            events
          );
          ctx.lastCreatedTokenCount = created.length;
        } else {
          ctx.lastCreatedTokenCount = 0;
        }
        break;
      }

      case 'CREATE_TOKEN_COPY': {
        const tgt = primaryTarget?.kind === 'card' && primaryTarget.id ? state.cards[primaryTarget.id] : undefined;
        if (!tgt || tgt.zone !== 'battlefield') {
          ctx.lastCreatedTokenCount = 0;
          break;
        }
        const tFace = getActiveFace(tgt);
        const copyName = tFace?.name || tgt.name;
        let copyType = tFace?.typeLine || tgt.typeLine || 'Creature';
        if (eff.removeLegendary) {
          copyType = copyType.replace(/\bLegendary\s+/gi, '').trim();
        }
        if (!/\bToken\b/i.test(copyType)) {
          copyType = `Token ${copyType}`;
        }
        const baseKws = Array.isArray(tgt.keywords) ? [...tgt.keywords] : [];
        const mergedKws = Array.from(new Set([...baseKws, ...(eff.keywords || [])]));
        const baseOracle = tFace ? tFace.oracleText : (tgt.oracleText || '');
        const extraKwLines = (eff.keywords || []).filter(kw => !new RegExp(`\\b${kw}\\b`, 'i').test(baseOracle));
        const copyOracle = [baseOracle, extraKwLines.join(', ')].filter(Boolean).join('\n');
        const copyColors = tFace?.colors?.length ? [...tFace.colors] : [...tgt.colors];
        const copyPower = tFace?.power !== undefined ? tFace.power : tgt.basePower;
        const copyToughness = tFace?.toughness !== undefined ? tFace.toughness : tgt.baseToughness;
        const copyImg = tFace?.img || tgt.img;
        const tokCount = eff.count || 1;
        const created = executeCreateToken(
          state,
          ctrlSeat,
          {
            name: copyName,
            typeLine: copyType,
            power: copyPower,
            toughness: copyToughness,
            colors: copyColors,
            keywords: mergedKws,
            oracleText: copyOracle,
            img: copyImg,
            tapped: eff.tapped,
            attacking: eff.attacking,
            sacrificeAtNextEndStep: eff.sacrificeAtNextEndStep,
            exileAtNextEndStep: eff.exileAtNextEndStep,
            sourceName: item.name,
            sourceCardId: item.sourceCardId,
            count: tokCount
          },
          events
        );
        ctx.lastCreatedTokenCount = created.length;
        if (created.length > 0) {
          appendLog(
            state,
            ctrlSeat,
            'action',
            `${state.players[ctrlSeat]?.name || 'Player'} created ${created.length}× token copy of ${copyName}${eff.keywords?.length ? ` with ${eff.keywords.join(', ')}` : ''} (${item.name}).`
          );
        }
        break;
      }

      case 'SACRIFICE_SPECIFIC': {
        const ids = eff.specificCardIds || [];
        const sacrificed: string[] = [];
        for (const cid of ids) {
          const c = state.cards[cid];
          if (c && c.zone === 'battlefield') {
            executeMoveCardWithReplacement(state, c, 'graveyard', events);
            sacrificed.push(c.name);
          }
        }
        if (sacrificed.length > 0) {
          appendLog(state, ctrlSeat, 'action', `${state.players[ctrlSeat]?.name || 'Player'} sacrificed ${sacrificed.length}× ${sacrificed[0]} (${item.name}).`);
        }
        break;
      }

      case 'EXILE_SPECIFIC': {
        const ids = eff.specificCardIds || [];
        const exiled: string[] = [];
        for (const cid of ids) {
          const c = state.cards[cid];
          if (c && c.zone === 'battlefield') {
            executeMoveCardWithReplacement(state, c, 'exile', events);
            exiled.push(c.name);
          }
        }
        if (exiled.length > 0) {
          appendLog(state, ctrlSeat, 'action', `${state.players[ctrlSeat]?.name || 'Player'} exiled ${exiled.length}× ${exiled[0]} (${item.name}).`);
        }
        break;
      }

      case 'COPY_TOKENS_ENTERED_THIS_TURN': {
        const p = state.players[ctrlSeat];
        if (!p) break;
        // CR 702.131b: Re-check Ascend right before the "Then if you have the city's blessing" clause!
        if (!p.hasCitysBlessing && p.zones.battlefield.length >= 10) {
          const hasAscend = p.zones.battlefield.some(cid => {
            const c = state.cards[cid];
            const d = state.derived.byCardId[cid];
            return Boolean(d?.keywords.includes('Ascend') || c?.keywords.some(k => /^ascend$/i.test(k)) || /\bascend\b/i.test(c?.oracleText || ''));
          });
          if (hasAscend) {
            p.hasCitysBlessing = true;
            appendLog(state, ctrlSeat, 'sba', `🏛️ ${p.name} gained the City's Blessing (Ascend — ${p.zones.battlefield.length} permanents)!`);
          }
        }
        if (!p.hasCitysBlessing) break;
        const enteredIds = [...(state.turnHistory?.tokensEnteredThisTurn?.[ctrlSeat] || [])];
        const liveTokens = enteredIds
          .map(id => state.cards[id])
          .filter((c): c is CardObject => Boolean(c && c.isToken && c.zone === 'battlefield' && c.controllerSeat === ctrlSeat));
        if (liveTokens.length > 0) {
          for (const orig of liveTokens) {
            executeCreateToken(
              state,
              ctrlSeat,
              {
                name: orig.name,
                typeLine: orig.typeLine,
                power: orig.basePower,
                toughness: orig.baseToughness,
                colors: [...orig.colors],
                keywords: [...orig.keywords],
                oracleText: orig.oracleText,
                img: orig.img,
                tapped: false,
                attacking: false,
                sacrificeAtNextEndStep: false,
                count: 1
              },
              events
            );
          }
          appendLog(state, ctrlSeat, 'action', `${item.name} (City's Blessing) created copies of ${liveTokens.length} token(s) that entered this turn.`);
        }
        break;
      }

      case 'GRANT_PLAY_EXILED': {
        for (const cid of ctx.lastExiledCardIds) {
          const c = state.cards[cid];
          if (c && c.zone === 'exile') {
            c.playableFromExileBy = { ...(c.playableFromExileBy || {}), [ctrlSeat]: state.turnNumber };
            appendLog(state, ctrlSeat, 'action', `${state.players[ctrlSeat]?.name || 'Player'} may cast ${c.name} from exile until end of turn.`);
          }
        }
        break;
      }

      case 'SACRIFICE_SELF': {
        const src = item.sourceCardId ? state.cards[item.sourceCardId] : undefined;
        if (src && src.zone === 'battlefield') {
          executeMoveCardWithReplacement(state, src, 'graveyard', events);
          appendLog(state, ctrlSeat, 'action', `${state.players[ctrlSeat]?.name || 'Player'} sacrificed ${src.name}.`);
        }
        break;
      }

      case 'BOUNCE_SELF': {
        const src = item.sourceCardId ? state.cards[item.sourceCardId] : undefined;
        if (src && src.zone === 'battlefield') {
          executeMoveCardWithReplacement(state, src, 'hand', events);
          appendLog(state, ctrlSeat, 'action', `Returned ${src.name} to its owner's hand.`);
        }
        break;
      }

      case 'SACRIFICE_UNLESS_PAY': {
        const srcCard = item.sourceCardId ? state.cards[item.sourceCardId] : undefined;
        const p = state.players[ctrlSeat];
        if (!srcCard || srcCard.zone !== 'battlefield' || !p || !eff.unlessPayCost) break;
        state.prompts.push({
          id: `payorsac_${state.seq}_${state.nextTimestamp++}`,
          kind: 'PAY_OR_SACRIFICE',
          seatIdx: ctrlSeat,
          sourceCardId: srcCard.id,
          sourceName: srcCard.name,
          cost: eff.unlessPayCost
        });
        appendLog(state, ctrlSeat, 'trigger', `${p.name} must pay ${eff.unlessPayCost.label} or sacrifice ${srcCard.name}.`);
        break;
      }

      case 'EXILE_SELF_TRANSFORM': {
        const src = item.sourceCardId ? state.cards[item.sourceCardId] : undefined;
        if (src && src.zone === 'battlefield' && src.faces && src.faces.length > 1) {
          const oldName = src.faces[src.activeFaceIndex || 0]?.name || src.name;
          const prevController = src.controllerSeat;
          const leaveSnapshot = structuredClone(src);

          // CR 400.7 / CR 701.28: Exile-and-return-transformed is a zone change!
          // Detach Auras/Equipment attached to this permanent, fire LTB, and return cards exiled "until ~ leaves"!
          const previouslyAttachedIds: string[] = [];
          for (const pl of state.players) {
            for (const bcid of pl.zones.battlefield) {
              const bc = state.cards[bcid];
              if (bc && bc.attachedTo === src.id) {
                previouslyAttachedIds.push(bcid);
                bc.attachedTo = null;
              }
            }
          }
          enqueueTriggersForEvent(state, 'LEAVES_BATTLEFIELD', prevController, leaveSnapshot, undefined, previouslyAttachedIds);
          for (const pl of state.players) {
            for (const exId of [...pl.zones.exile]) {
              const exCard = state.cards[exId];
              if (exCard && exCard.exiledUntilSourceLeavesId === src.id) {
                exCard.exiledUntilSourceLeavesId = undefined;
                exCard.controllerSeat = exCard.ownerSeat;
                executeMoveCardWithReplacement(state, exCard, 'battlefield', events);
                appendLog(state, exCard.ownerSeat, 'action', `${exCard.name} returned to the battlefield (${oldName} left the battlefield).`);
              }
            }
          }

          if (src.controllerSeat !== src.ownerSeat) {
            removeCardFromCurrentZone(state, src);
            src.controllerSeat = src.ownerSeat;
            state.players[src.ownerSeat]?.zones.battlefield.push(src.id);
          }
          src.activeFaceIndex = (src.activeFaceIndex + 1) % src.faces.length;
          const backFace = src.faces[src.activeFaceIndex];
          if (backFace.img) src.img = backFace.img;
          src.dsl = undefined;
          src.tapped = false;
          src.damage = 0;
          src.deathtouchDamageReceived = false;
          src.attachedTo = null;
          src.ptMod = '';
          src.noUntap = false;
          src.summoningSick = true;
          src.loyaltyUsedThisTurn = false;
          src.readAheadEnteredTurn = undefined;
          src.readAheadChapterChosen = undefined;
          src.counters = {};
          src.timestamp = state.nextTimestamp++;
          delete state.combat.attackers[src.id];
          delete state.combat.blockers[src.id];
          // CR 306.5b: Planeswalker entering the battlefield gets starting loyalty counters!
          const startLoy = parseBasePTNumber(backFace.loyalty);
          if (/\bplaneswalker\b/i.test(backFace.typeLine) && startLoy) {
            src.counters.Loyalty = startLoy;
          }
          state.derived = evaluateLayers(state);
          enqueueTriggersForEvent(state, 'ENTERS_BATTLEFIELD', src.controllerSeat, src);
          appendLog(
            state,
            ctrlSeat,
            'action',
            `${oldName} exiled and returned transformed as ${backFace.name}${src.counters.Loyalty ? ` (Loyalty ${src.counters.Loyalty})` : ''}!`
          );
        }
        break;
      }

      case 'TAP_UNTAP': {
        const wantUntap = Boolean(eff.untap);
        let tgtCard: CardObject | undefined;
        if (eff.target === 'triggering_card' && item.triggeringCardId) {
          tgtCard = state.cards[item.triggeringCardId];
        } else if (eff.target === 'self' && item.sourceCardId) {
          tgtCard = state.cards[item.sourceCardId];
        } else if (primaryTarget?.kind === 'card' && primaryTarget.id) {
          tgtCard = state.cards[primaryTarget.id];
        }
        if (tgtCard && tgtCard.zone === 'battlefield') {
          tgtCard.tapped = !wantUntap;
          appendLog(state, ctrlSeat, 'action', `${wantUntap ? 'Untapped' : 'Tapped'} ${tgtCard.name} (${item.name}).`);
        }
        break;
      }

      case 'MILL': {
        const cnt = eff.count || 1;
        const seats: number[] = [];
        if (eff.target === 'self') seats.push(ctrlSeat);
        else if (eff.target === 'each_opponent') {
          for (const p of state.players) {
            if (p.seatIdx !== ctrlSeat && !p.lost) seats.push(p.seatIdx);
          }
        } else if (eff.target === 'player' && primaryTarget?.kind === 'player' && primaryTarget.seatIdx !== undefined) {
          seats.push(primaryTarget.seatIdx);
        }
        for (const sIdx of seats) {
          const p = state.players[sIdx];
          if (!p) continue;
          const milled: string[] = [];
          for (let i = 0; i < cnt; i++) {
            const topId = p.zones.library[p.zones.library.length - 1];
            const c = topId ? state.cards[topId] : undefined;
            if (!c) break;
            executeMoveCardWithReplacement(state, c, 'graveyard', events);
            milled.push(c.name);
          }
          if (milled.length) {
            appendLog(state, sIdx, 'action', `${p.name} milled ${milled.length} card(s): ${milled.join(', ')} (${item.name}).`);
          }
        }
        break;
      }

      case 'ADD_ENERGY': {
        const p = state.players[ctrlSeat];
        const cnt = eff.count || 1;
        if (p) {
          p.counters.energy = (p.counters.energy || 0) + cnt;
          appendLog(state, ctrlSeat, 'action', `${p.name} got ${'{E}'.repeat(cnt)} (Energy: ${p.counters.energy}).`);
        }
        break;
      }

      case 'ADD_PLAYER_COUNTER': {
        const cType = eff.counterType || 'poison';
        const cnt = eff.count || 1;
        const seats: number[] = [];
        if (eff.target === 'self') seats.push(ctrlSeat);
        else if (eff.target === 'each_opponent') {
          for (const p of state.players) {
            if (p.seatIdx !== ctrlSeat && !p.lost) seats.push(p.seatIdx);
          }
        } else if (eff.target === 'each_player') {
          for (const p of state.players) {
            if (!p.lost) seats.push(p.seatIdx);
          }
        } else if (primaryTarget?.kind === 'player' && primaryTarget.seatIdx !== undefined) {
          seats.push(primaryTarget.seatIdx);
        }
        for (const sIdx of seats) {
          const p = state.players[sIdx];
          if (!p) continue;
          p.counters[cType] = (p.counters[cType] || 0) + cnt;
          appendLog(state, sIdx, 'action', `${p.name} got +${cnt} ${cType} counter(s) (total: ${p.counters[cType]}).`);
        }
        break;
      }

      case 'PROLIFERATE': {
        // CR 701.27a: Choose any number of permanents/players with counters and give each +1 of each counter they already have.
        // Smart default: increment beneficial counters on controller's permanents & controller (energy/experience) + harmful counters on opponents (poison/rad/-1/-1)!
        let bumped = 0;
        for (const p of state.players) {
          if (p.lost) continue;
          const isMe = p.seatIdx === ctrlSeat;
          for (const [k, v] of Object.entries(p.counters)) {
            if (v <= 0) continue;
            const harmful = k === 'poison' || k === 'rad';
            if ((isMe && !harmful) || (!isMe && harmful)) {
              p.counters[k] = v + 1;
              bumped++;
            }
          }
          for (const cid of p.zones.battlefield) {
            const c = state.cards[cid];
            if (!c) continue;
            for (const [k, v] of Object.entries(c.counters)) {
              if (v <= 0) continue;
              const harmful = k === '-1/-1' || k === 'stun';
              if ((isMe && !harmful) || (!isMe && harmful)) {
                c.counters[k] = v + 1;
                bumped++;
              }
            }
          }
        }
        appendLog(state, ctrlSeat, 'action', `${state.players[ctrlSeat]?.name || 'Player'} proliferated (${bumped} counter stack(s) incremented).`);
        break;
      }

      case 'PAY_ENERGY_DAMAGE': {
        const p = state.players[ctrlSeat];
        const availE = p?.counters.energy || 0;
        if (!p || availE <= 0 || !primaryTarget || primaryTarget.kind !== 'card' || !primaryTarget.id) break;
        const tc = state.cards[primaryTarget.id];
        const td = state.derived.byCardId[primaryTarget.id];
        if (!tc || tc.zone !== 'battlefield') break;
        if (!p.isAI) {
          state.prompts.push({
            id: `pay_energy_${state.seq}_${state.nextTimestamp++}`,
            kind: 'PAY_ENERGY_CHOICE',
            seatIdx: ctrlSeat,
            sourceCardId: item.cardId || item.sourceCardId,
            sourceName: item.name,
            targetCardId: tc.id,
            targetName: tc.name,
            maxEnergy: availE,
          });
          appendLog(state, ctrlSeat, 'action', `${p.name} may pay up to ${availE} {E} for ${item.name} targeting ${tc.name}.`);
          break;
        }
        // AI: Pay just enough Energy to be lethal (or all available energy if target has higher toughness/loyalty)
        const needed = td?.isPlaneswalker
          ? (tc.counters.Loyalty ?? td.loyalty ?? 3)
          : Math.max(1, (td?.toughness ?? 3) - (tc.damage || 0));
        const payE = Math.min(availE, Math.max(1, needed));
        p.counters.energy = availE - payE;
        const srcCard = item.cardId ? state.cards[item.cardId] : item.sourceCardId ? state.cards[item.sourceCardId] : undefined;
        appendLog(state, ctrlSeat, 'action', `${p.name} paid ${payE} {E} (${p.counters.energy} remaining) for ${item.name}.`);
        applyNonCombatDamageInternal(state, ctrlSeat, 'card', tc.controllerSeat, tc.id, payE, events, srcCard);
        break;
      }

      case 'PAY_ENERGY_BUFF': {
        const p = state.players[ctrlSeat];
        const costE = eff.energyCost || 3;
        if (!p || (p.counters.energy || 0) < costE) break;
        // Pick primary target, or controller's highest-power attacking creature (Guide of Souls!)
        let tgtId = primaryTarget?.kind === 'card' ? primaryTarget.id : undefined;
        if (!tgtId) {
          const myAttackers = Object.values(state.combat.attackers)
            .filter(a => a.attackerSeat === ctrlSeat && state.cards[a.attackerId]?.zone === 'battlefield')
            .sort((a, b) => (state.derived.byCardId[b.attackerId]?.power || 0) - (state.derived.byCardId[a.attackerId]?.power || 0));
          tgtId = myAttackers[0]?.attackerId;
        }
        if (tgtId && state.cards[tgtId]) {
          const tgtCard = state.cards[tgtId];
          const tgtD = state.derived.byCardId[tgtId];
          const tgtRef = {
            kind: 'card' as const,
            id: tgtCard.id,
            seatIdx: tgtCard.controllerSeat,
            label: tgtD?.name || tgtCard.name
          };
          p.counters.energy -= costE;
          // CR 603.12 / 117.3: Paying {E} creates a reflexive triggered ability targeting the creature
          // that goes on The Stack so opponents receive priority before the buff resolves!
          const reflexiveBuffItem = {
            id: `ref_buff_${state.seq}_${state.nextTimestamp++}`,
            kind: 'trigger' as const,
            name: `${item.name} (reflexive buff)`,
            img: item.img,
            controllerSeat: ctrlSeat,
            ownerSeat: ctrlSeat,
            sourceCardId: item.sourceCardId,
            oracleText: `Put ${eff.amount || 2} +1/+1 counter(s)${eff.keywords?.length ? ` and ${eff.keywords.join(', ')}` : ''} on ${tgtRef.label}.`,
            optional: false,
            targets: [tgtRef],
            targetRequirement: 'creature' as const,
            abilityEffects: [
              {
                kind: 'ADD_COUNTERS' as const,
                target: 'creature' as const,
                counterType: '+1/+1',
                amount: eff.amount || 2,
                ...(eff.keywords?.length ? { keywords: [...eff.keywords] } : {})
              }
            ],
            quickEffects: []
          };
          state.stack.push(reflexiveBuffItem);
          enqueueWardTriggersForTargets(state, reflexiveBuffItem, [tgtRef]);
          appendLog(
            state,
            ctrlSeat,
            'trigger',
            `${p.name} paid ${costE} {E} -> put reflexive trigger targeting ${tgtRef.label} on The Stack.`
          );
        }
        break;
      }

      case 'EXTRA_TURN': {
        if (!state.extraTurnsQueue) state.extraTurnsQueue = [];
        state.extraTurnsQueue.push(ctrlSeat);
        appendLog(state, ctrlSeat, 'action', `${state.players[ctrlSeat]?.name || 'Player'} will take an extra turn after this one (${item.name})!`);
        break;
      }

      case 'ADD_COUNTERS': {
        const amt = eff.amount || 1;
        const cType = eff.counterType || '+1/+1';
        if (eff.target === 'your_creatures' || eff.target === 'all_creatures') {
          const subRe = eff.subtypeFilter ? new RegExp(`\\b${eff.subtypeFilter}\\b`, 'i') : null;
          let countHit = 0;
          for (const p of state.players) {
            if (p.lost) continue;
            if (eff.target === 'your_creatures' && p.seatIdx !== ctrlSeat) continue;
            for (const cid of [...p.zones.battlefield]) {
              if (eff.excludeSelf && cid === item.sourceCardId) continue;
              const d = state.derived.byCardId[cid];
              if (!d) continue;
              if (!eff.matchAllPermanentTypes && !d.isCreature) continue;
              if (subRe && !subRe.test(d.typeLine)) continue;
              executeAddCounters(state, ctrlSeat, cid, cType, amt, events);
              countHit++;
            }
          }
          state.derived = evaluateLayers(state);
          appendLog(
            state,
            ctrlSeat,
            'action',
            `${item.name} put ${amt} ${cType} counter(s) on ${countHit} ${eff.subtypeFilter ? `${eff.subtypeFilter} ` : ''}${eff.matchAllPermanentTypes ? 'permanent(s)' : 'creature(s)'}.`
          );
          break;
        }
        let tgtCard: CardObject | undefined;
        if (eff.target === 'self' && item.sourceCardId) tgtCard = state.cards[item.sourceCardId];
        else if (primaryTarget?.kind === 'card' && primaryTarget.id) tgtCard = state.cards[primaryTarget.id];
        if (tgtCard && tgtCard.zone === 'battlefield') {
          executeAddCounters(state, ctrlSeat, tgtCard.id, cType, amt, events);
          if (eff.keywords?.length) {
            state.manualContinuousEffects.push({
              id: `ebuff_${state.seq}_${state.nextTimestamp}`,
              subId: 'energy_kw_buff',
              auto: false,
              enabled: true,
              sourceName: item.name,
              sourceSeat: ctrlSeat,
              targetCardId: tgtCard.id,
              layer: 6,
              scope: 'specific_card',
              addKeywords: [...eff.keywords],
              duration: 'static',
              summary: `${item.name}: ${eff.keywords.join(', ')} counter`,
              timestamp: state.nextTimestamp++
            });
          }
        }
        break;
      }

      case 'EXILE_GRAVEYARD': {
        const seats: number[] = [];
        if (eff.target === 'all_graveyards') {
          for (const p of state.players) seats.push(p.seatIdx);
        } else if (primaryTarget?.kind === 'player' && primaryTarget.seatIdx !== undefined) {
          seats.push(primaryTarget.seatIdx);
        }
        for (const sIdx of seats) {
          const p = state.players[sIdx];
          if (!p) continue;
          const n = p.zones.graveyard.length;
          for (const cid of [...p.zones.graveyard]) {
            const c = state.cards[cid];
            if (c) executeMoveCardWithReplacement(state, c, 'exile', events);
          }
          appendLog(state, ctrlSeat, 'action', `${item.name} exiled ${n} card(s) from ${p.name}'s graveyard.`);
        }
        break;
      }

      case 'SACRIFICE_PLAYER': {
        const seats: number[] = [];
        if (eff.target === 'each_opponent') {
          for (const p of state.players) {
            if (p.seatIdx !== ctrlSeat && !p.lost) seats.push(p.seatIdx);
          }
        } else if (primaryTarget?.kind === 'player' && primaryTarget.seatIdx !== undefined) {
          seats.push(primaryTarget.seatIdx);
        }
        for (const sIdx of seats) {
          const p = state.players[sIdx];
          if (!p) continue;
          const creId = p.zones.battlefield.find(cid => state.derived.byCardId[cid]?.isCreature);
          if (creId && state.cards[creId]) {
            executeMoveCardWithReplacement(state, state.cards[creId], 'graveyard', events);
            appendLog(state, sIdx, 'action', `${p.name} sacrificed ${state.cards[creId].name} (${item.name}).`);
          }
        }
        break;
      }

      case 'SACRIFICE_KEEP_ONE_PER_TYPE': {
        // Ajani, Nacatl Avenger -4 / Cataclysm style: each opponent chooses an artifact, creature, enchantment, and planeswalker from among nonland permanents they control, then sacrifices the rest.
        const scoreKeep = (cid: string): number => {
          const c = state.cards[cid];
          const d = state.derived.byCardId[cid];
          return (c?.manaValue || 0) * 10 + (d?.power || 0) * 2 + (d?.loyalty || 0) * 3;
        };
        for (const p of state.players) {
          if (p.seatIdx === ctrlSeat || p.lost) continue;
          const allNonlandIds = p.zones.battlefield.filter(cid => {
            const d = state.derived.byCardId[cid];
            return Boolean(d && !d.isLand);
          });
          if (allNonlandIds.length === 0) continue;
          const artifactIds = allNonlandIds.filter(cid => state.derived.byCardId[cid]?.isArtifact);
          const creatureIds = allNonlandIds.filter(cid => state.derived.byCardId[cid]?.isCreature);
          const enchantmentIds = allNonlandIds.filter(cid => state.derived.byCardId[cid]?.isEnchantment);
          const planeswalkerIds = allNonlandIds.filter(cid => state.derived.byCardId[cid]?.isPlaneswalker);

          const hasRealChoice =
            artifactIds.length > 1 ||
            creatureIds.length > 1 ||
            enchantmentIds.length > 1 ||
            planeswalkerIds.length > 1;

          if (!p.isAI && hasRealChoice) {
            state.prompts.push({
              id: `keep_type_${state.seq}_${state.nextTimestamp++}`,
              kind: 'KEEP_PER_TYPE_CHOICE',
              seatIdx: p.seatIdx,
              sourceName: item.name,
              artifactIds,
              creatureIds,
              enchantmentIds,
              planeswalkerIds,
              allNonlandIds
            });
            appendLog(state, p.seatIdx, 'action', `${p.name} must choose up to 1 artifact, creature, enchantment, and planeswalker to keep (${item.name}).`);
            continue;
          }

          const keepSet = new Set<string>();
          for (const bucket of [planeswalkerIds, creatureIds, artifactIds, enchantmentIds]) {
            const sorted = [...bucket].sort((a, b) => scoreKeep(b) - scoreKeep(a));
            const best = sorted.find(id => !keepSet.has(id)) || sorted[0];
            if (best) keepSet.add(best);
          }
          const sacBatchDedup = new Set<string>();
          const sacrificed: string[] = [];
          for (const cid of allNonlandIds) {
            if (keepSet.has(cid)) continue;
            const c = state.cards[cid];
            if (c && c.zone === 'battlefield') {
              sacrificed.push(state.derived.byCardId[cid]?.name || c.name);
              executeMoveCardWithReplacement(state, c, 'graveyard', events, 'top', undefined, sacBatchDedup);
            }
          }
          appendLog(
            state,
            p.seatIdx,
            'action',
            sacrificed.length > 0
              ? `${p.name} kept ${keepSet.size} nonland permanent(s) and sacrificed ${sacrificed.join(', ')} (${item.name}).`
              : `${p.name} kept all ${keepSet.size} nonland permanent(s) (${item.name}).`
          );
        }
        break;
      }

      case 'REANIMATE': {
        const p = state.players[ctrlSeat];
        if (!p) break;
        const dest: ZoneId = eff.reanimateDest === 'hand' ? 'hand' : 'battlefield';
        const candId = [...p.zones.graveyard].reverse().find(cid => {
          const c = state.cards[cid];
          return c && (dest === 'hand' || /\bcreature\b/i.test(getActiveFaceTypeLine(c)));
        });
        if (candId && state.cards[candId]) {
          executeMoveCardWithReplacement(state, state.cards[candId], dest, events);
          appendLog(state, ctrlSeat, 'action', `${p.name} returned ${state.cards[candId].name} from graveyard to ${dest} (${item.name}).`);
        }
        break;
      }
    }
  }
}

function executeSpellEffectsInternal(
  state: GameState,
  item: GameState['stack'][number],
  card: CardObject,
  events: ReduceResult['events']
): void {
  const dsl = compileCardDSL(card);
  if (item.chosenModeIdx !== undefined && dsl.modalOptions?.[item.chosenModeIdx]) {
    const mode = dsl.modalOptions[item.chosenModeIdx];
    executeEffectListInternal(state, item, [mode.effect], mode.targetRequirement, events);
    return;
  }
  executeEffectListInternal(state, item, dsl.spellEffects || [], dsl.targetRequirement, events);
}

function executeTriggerBodyInternal(
  state: GameState,
  item: GameState['stack'][number],
  events: ReduceResult['events']
): void {
  const ctrlSeat = item.controllerSeat;
  // Prefer full declarative SpellEffectSpec pipeline when compiled!
  if (item.abilityEffects && item.abilityEffects.length > 0) {
    executeEffectListInternal(state, item, item.abilityEffects, item.targetRequirement, events);
    // Also apply Prowess / tempBuff quickEffects if not covered by spellEffects
    for (const qe of item.quickEffects) {
      if (qe.type === 'tempBuff' && item.sourceCardId && state.cards[item.sourceCardId]?.zone === 'battlefield') {
        const parsed = parsePtModString(qe.ptMod || '+1/+1');
        state.manualContinuousEffects.push({
          id: `trbuff_${state.seq}_${state.nextTimestamp}`,
          subId: 'trigger_buff',
          auto: false,
          enabled: true,
          sourceName: item.name,
          sourceSeat: ctrlSeat,
          targetCardId: item.sourceCardId,
          layer: 7,
          sublayer: '7c',
          scope: 'specific_card',
          modPower: parsed.modP,
          modToughness: parsed.modT,
          duration: 'eot',
          summary: `${item.name} (${qe.ptMod || '+1/+1'} EOT)`,
          timestamp: state.nextTimestamp++
        });
      }
    }
    return;
  }

  for (const qe of item.quickEffects) {
    const amt = qe.count ?? qe.amount ?? 1;
    if (qe.type === 'draw') executeDrawCard(state, ctrlSeat, amt, events);
    else if (qe.type === 'selfLoseLife' && state.players[ctrlSeat]) {
      state.players[ctrlSeat].life -= amt;
      enqueueTriggersForEvent(state, 'LIFE_LOST', ctrlSeat, undefined, amt);
    } else if (qe.type === 'gainLife' && state.players[ctrlSeat]) {
      state.players[ctrlSeat].life += amt;
      enqueueTriggersForEvent(state, 'LIFE_GAINED', ctrlSeat, undefined, amt);
    } else if (qe.type === 'opponentsLoseLife') {
      for (const p of state.players) {
        if (p.seatIdx !== ctrlSeat && !p.lost) {
          p.life -= amt;
          enqueueTriggersForEvent(state, 'LIFE_LOST', p.seatIdx, undefined, amt);
        }
      }
    } else if (qe.type === 'token') {
      const rawName = qe.tokenName || 'Token';
      const ptMatch = rawName.match(/^(.+?)\s+(\d+)\/(\d+)$/);
      executeCreateToken(
        state,
        ctrlSeat,
        ptMatch
          ? { name: ptMatch[1], typeLine: `Token Creature — ${ptMatch[1]}`, power: ptMatch[2], toughness: ptMatch[3], count: amt }
          : { name: rawName, typeLine: `Token Artifact — ${rawName}`, count: amt },
        events
      );
    } else if (qe.type === 'tempBuff' && item.sourceCardId && state.cards[item.sourceCardId]?.zone === 'battlefield') {
      const parsed = parsePtModString(qe.ptMod || '+1/+1');
      state.manualContinuousEffects.push({
        id: `trbuff_${state.seq}_${state.nextTimestamp}`,
        subId: 'trigger_buff',
        auto: false,
        enabled: true,
        sourceName: item.name,
        sourceSeat: ctrlSeat,
        targetCardId: item.sourceCardId,
        layer: 7,
        sublayer: '7c',
        scope: 'specific_card',
        modPower: parsed.modP,
        modToughness: parsed.modT,
        duration: 'eot',
        summary: `${item.name} (${qe.ptMod || '+1/+1'} EOT)`,
        timestamp: state.nextTimestamp++
      });
    }
  }
}

function getMenaceViolations(state: GameState): string[] {
  const errs: string[] = [];
  for (const atk of Object.values(state.combat.attackers)) {
    const atkD = state.derived.byCardId[atk.attackerId];
    if (!atkD || !atkD.keywords.includes('Menace')) continue;
    const blks = Object.values(state.combat.blockers).filter(
      b => b.attackerId === atk.attackerId && state.cards[b.blockerId]?.zone === 'battlefield'
    );
    if (blks.length === 1) {
      errs.push(`${atkD.name} has Menace and cannot be blocked by only 1 creature (assign 2+ blockers or remove the single blocker).`);
    }
  }
  return errs;
}

function resolveTopOfStackInternal(state: GameState, events: ReduceResult['events']): void {
  const item = state.stack.pop();
  if (!item) return;

  if (item.kind === 'spell' && item.cardId) {
    const card = state.cards[item.cardId];
    if (card) {
      const activeSpellType = getActiveFaceTypeLine(card);
      const isInstSorc = /\b(instant|sorcery)\b/i.test(activeSpellType);
      const isAura = /\baura\b/i.test(activeSpellType);
      if (isInstSorc) {
        executeSpellEffectsInternal(state, item, card, events);
        executeMoveCardWithReplacement(state, card, 'graveyard', events);
      } else if (isAura) {
        const tgt = item.targets[0];
        const host = tgt?.kind === 'card' && tgt.id ? state.cards[tgt.id] : null;
        const hostD = host ? state.derived.byCardId[host.id] : undefined;
        const illegal =
          !host ||
          host.zone !== 'battlefield' ||
          hostD?.keywords.includes('Shroud') ||
          (hostD?.keywords.includes('Hexproof') && hostD.controllerSeat !== item.controllerSeat) ||
          hasProtectionFrom(hostD, card);
        if (illegal) {
          appendLog(state, item.controllerSeat, 'system', `${card.name} fizzled (Aura target no longer legal).`);
          executeMoveCardWithReplacement(state, card, 'graveyard', events);
        } else {
          card.attachedTo = host.id;
          executeMoveCardWithReplacement(state, card, 'battlefield', events);
          appendLog(state, item.controllerSeat, 'action', `${card.name} entered attached to ${host.name}.`);
        }
      } else {
        executeMoveCardWithReplacement(state, card, 'battlefield', events);
      }
    }
  } else if (item.kind === 'ability') {
    if (item.abilityKind === 'EQUIP') {
      const equipCard = item.sourceCardId ? state.cards[item.sourceCardId] : null;
      const tgt = item.targets[0];
      const host = tgt?.kind === 'card' && tgt.id ? state.cards[tgt.id] : null;
      const hostD = host ? state.derived.byCardId[host.id] : undefined;
      if (
        !equipCard ||
        equipCard.zone !== 'battlefield' ||
        equipCard.controllerSeat !== item.controllerSeat ||
        !host ||
        host.zone !== 'battlefield' ||
        host.controllerSeat !== item.controllerSeat ||
        !hostD?.isCreature ||
        hostD.keywords.includes('Shroud') ||
        hasProtectionFrom(hostD, equipCard)
      ) {
        appendLog(state, item.controllerSeat, 'system', `${item.name} fizzled (Equip target no longer legal).`);
      } else {
        equipCard.attachedTo = host.id;
        appendLog(state, item.controllerSeat, 'action', `Equipped ${equipCard.name} to ${host.name}.`);
      }
    } else if (item.abilityKind === 'FETCH_LAND') {
      const player = state.players[item.controllerSeat];
      if (player) {
        const subs = item.fetchSubtypes || [];
        const matches = player.zones.library.filter(cid => {
          const c = state.cards[cid];
          return Boolean(c && subs.some(sub => new RegExp(`\\b${sub}\\b`, 'i').test(c.typeLine)));
        });
        state.prompts.push({
          id: `tutor_${state.seq}_${state.nextTimestamp++}`,
          kind: 'TUTOR_LIBRARY',
          seatIdx: item.controllerSeat,
          sourceName: item.name,
          destination: 'battlefield',
          tapped: false,
          filterSubtypes: subs,
          cardIds: matches
        });
        appendLog(state, item.controllerSeat, 'action', `${player.name} is searching their library for ${item.name} (${matches.length} fetchable land(s)).`);
      }
    } else if (item.abilityEffects?.length) {
      const req = item.targetRequirement || (item.targets.length > 0 ? 'permanent' : undefined);
      executeEffectListInternal(state, item, item.abilityEffects, req, events);
    }
  } else if (item.kind === 'trigger') {
    if (item.wardCost && item.wardTargetStackId !== undefined && item.wardPayerSeat !== undefined) {
      const targetStillOnStack = state.stack.find(s => s.id === item.wardTargetStackId);
      if (targetStillOnStack) {
        state.prompts.push({
          id: `ward_${state.seq}_${state.nextTimestamp++}`,
          kind: 'WARD_PAYMENT',
          seatIdx: item.wardPayerSeat,
          sourceName: item.name,
          targetStackId: targetStillOnStack.id,
          targetStackName: targetStillOnStack.name,
          wardCost: item.wardCost
        });
        appendLog(state, item.wardPayerSeat, 'trigger', `${state.players[item.wardPayerSeat]?.name || 'Opponent'} must pay Ward (${item.wardCost.label}) or ${targetStillOnStack.name} is countered.`);
      }
      resetPriorityToActivePlayer(state);
      return;
    }
    // CR 603.4: Re-check intervening-if condition on resolution!
    if (item.interveningIf && !evaluateInterveningIf(state, item.controllerSeat, item.interveningIf, item.sourceCardId)) {
      appendLog(state, item.controllerSeat, 'trigger', `${item.name} did nothing on resolution (intervening-if condition no longer true — CR 603.4).`);
      resetPriorityToActivePlayer(state);
      return;
    }
    const hasEffect = Boolean(item.abilityEffects?.length || item.quickEffects.length);
    if (item.optional && hasEffect) {
      state.prompts.push({
        id: `may_${state.seq}_${state.nextTimestamp++}`,
        kind: 'MAY_TRIGGER',
        seatIdx: item.controllerSeat,
        sourceName: item.name,
        text: item.oracleText,
        stackItem: item
      });
    } else if (hasEffect) {
      executeTriggerBodyInternal(state, item, events);
    }
  }
  appendLog(state, item.controllerSeat, 'action', `Resolved ${item.name}.`);
  events.push({ type: 'STACK_RESOLVED', detail: { stackId: item.id, name: item.name } });
  resetPriorityToActivePlayer(state);
}

function processSmartAutoPass(state: GameState, events: ReduceResult['events']): void {
  let guard = 0;
  while (guard++ < 20) {
    if (state.winnerSeat !== null || state.gameIsDraw || state.match.status !== 'IN_GAME' || state.prompts.length > 0 || state.triggerQueue.length > 0) break;
    const holder = state.priority.holderSeat;
    if (!shouldAutoPassPriority(state, holder)) break;

    if (!state.priority.passedSeats.includes(holder)) {
      state.priority.passedSeats.push(holder);
    }

    const alive = getAliveSeats(state);
    const allPassed = alive.every(s => state.priority.passedSeats.includes(s));
    if (allPassed) {
      if (state.stack.length > 0) {
        resolveTopOfStackInternal(state, events);
        runPostActionPipelines(state, events);
      } else {
        advanceToNextStep(state, events);
        runPostActionPipelines(state, events);
        // Stop auto-advancing once we cycle into active player's MAIN_1 so we never infinite-loop empty games
        if (state.step === 'MAIN_1') break;
      }
    } else {
      state.priority.holderSeat = getNextAliveSeat(state, holder);
    }
  }
}

/**
 * Pure deterministic reducer: (prevState, action) => { state, events, warnings }.
 * Never mutates `prevState`!
 */
export function reduce(prevState: GameState, action: GameAction): ReduceResult {
  const state = cloneGameState(prevState);
  state.seq += 1;
  const events: ReduceResult['events'] = [];
  const warnings: string[] = [];

  // Ensure derived board is always warm before processing the action
  state.derived = evaluateLayers(state);

  // While pre-game, between games, or after a match is complete, block in-game actions cleanly
  const ALLOWED_OUTSIDE_GAME = new Set<GameAction['type']>([
    'START_MATCH',
    'CHOOSE_PLAY_DRAW',
    'CONCEDE',
    'OFFER_DRAW',
    'RESPOND_DRAW',
    'LOAD_DECK',
    'CHAT_MESSAGE',
    'INSPECT_ZONE',
    'REQUEST_ROLLBACK',
    'VOTE_ROLLBACK',
    'SET_RULES_MODE'
  ]);
  if (state.match.status !== 'IN_GAME' && !ALLOWED_OUTSIDE_GAME.has(action.type)) {
    warnings.push(
      state.match.status === 'PRE_GAME'
        ? 'Load decks for all players and click Start Match to begin.'
        : state.match.status === 'BETWEEN_GAMES'
          ? `Game ${state.match.gameNumber} has ended — choose Play or Draw to begin Game ${state.match.gameNumber + 1}.`
          : `Match is complete (${formatMatchScore(state)}).`
    );
    return { state: prevState, events, warnings };
  }

  // Strictly enforce resolving mandatory prompts (e.g. Brainstorm/Jace put-back, Discard, Scry, Tutor, Mulligan)
  // before advancing turns, passing priority, or casting new spells!
  const BLOCKED_WHILE_PROMPTING = new Set<GameAction['type']>([
    'PASS_PRIORITY',
    'ADVANCE_STEP',
    'PASS_TURN',
    'CAST_SPELL',
    'ACTIVATE_ABILITY',
    'PLAY_LAND',
    'DECLARE_ATTACKER',
    'DECLARE_BLOCKER',
    'RESOLVE_TOP_STACK'
  ]);
  if (BLOCKED_WHILE_PROMPTING.has(action.type) && state.prompts.length > 0) {
    const blocking = state.prompts.find(p => p.kind !== 'ROLLBACK_VOTE');
    if (blocking) {
      const label =
        blocking.kind === 'HAND_CHOICE' ? `${blocking.sourceName} (choose ${blocking.count} card(s) from hand)` :
        blocking.kind === 'SCRY_SURVEIL' ? `${blocking.sourceName} (${blocking.mode})` :
        blocking.kind === 'TUTOR_LIBRARY' ? `${blocking.sourceName} (library search)` :
        blocking.kind === 'MULLIGAN_DECISION' ? `Opening Hand Mulligan (Seat ${blocking.seatIdx + 1})` :
        blocking.kind === 'MAY_TRIGGER' ? `${blocking.sourceName} (Yes/No choice)` :
        blocking.kind === 'COMMANDER_ZONE_CHOICE' ? `${blocking.cardName} (Command Zone choice)` :
        blocking.kind === 'SHOCKLAND_CHOICE' ? `${blocking.cardName} (Pay 2 life or enter tapped)` :
        blocking.kind === 'WARD_PAYMENT' ? `Ward ${blocking.wardCost.label} (${blocking.targetStackName})` :
        blocking.kind === 'PAY_OR_SACRIFICE' ? `${blocking.sourceName} (pay ${blocking.cost.label} or sacrifice)` :
        blocking.kind === 'LEGEND_RULE' ? `Legend Rule (${blocking.legendName})` :
        blocking.kind === 'REPLACEMENT_CHOICE' ? `CR 616.1 Replacement Choice` : 'pending prompt';
      warnings.push(`Resolve ${label} before continuing!`);
      return { state: prevState, events, warnings };
    }
  }

  const isStrict = state.rulesMode === 'STRICT';

  // CR 117.5 / CR 603.3: Waiting triggers in triggerQueue must be put onto The Stack before passing/advancing!
  if (
    isStrict &&
    state.triggerQueue.length > 0 &&
    (action.type === 'PASS_PRIORITY' || action.type === 'ADVANCE_STEP' || action.type === 'PASS_TURN' || action.type === 'RESOLVE_TOP_STACK')
  ) {
    warnings.push(`Stack waiting trigger(s) in APNAP order before continuing (${state.triggerQueue.length} waiting).`);
    return { state: prevState, events, warnings };
  }

  switch (action.type) {
    case 'LOAD_DECK': {
      const player = state.players[action.seatIdx];
      if (!player) break;
      // Clear existing cards owned by this seat
      for (const z of Object.keys(player.zones) as ZoneId[]) {
        for (const cid of player.zones[z]) delete state.cards[cid];
        player.zones[z] = [];
      }
      const libIds: string[] = [];
      action.cards.forEach((raw, idx) => {
        const id = `c_${action.seatIdx}_${state.seq}_${idx}`;
        const destZone: ZoneId = raw.isCommander && (FORMAT_RULES[state.format].hasCommander || state.format === 'SANDBOX') ? 'command' : 'library';
        const card = makeCardObject(id, action.seatIdx, destZone, state.nextTimestamp++, raw);
        state.cards[id] = card;
        if (destZone === 'command') player.zones.command.push(id);
        else libIds.push(id);
      });
      if (action.shuffle !== false) {
        const shuffled = deterministicShuffle(libIds, state.rngSeed);
        player.zones.library = shuffled.items;
        state.rngSeed = shuffled.seed;
      } else {
        player.zones.library = libIds;
      }
      player.mulligansTaken = 0;
      player.openingHandKept = false;
      state.match.deckLists[action.seatIdx] = action.cards.map(c => structuredClone(c));
      appendLog(state, action.seatIdx, 'system', `${player.name} loaded a ${action.cards.length}-card deck.`);

      if (action.startOpeningHand && state.match.status === 'IN_GAME' && player.zones.library.length > 0) {
        // Remove any prior mulligan prompt for this seat
        state.prompts = state.prompts.filter(p => !(p.kind === 'MULLIGAN_DECISION' && p.seatIdx === action.seatIdx));
        const drawCount = Math.min(7, player.zones.library.length);
        for (let i = 0; i < drawCount; i++) {
          const cid = player.zones.library.pop();
          if (cid && state.cards[cid]) {
            state.cards[cid].zone = 'hand';
            player.zones.hand.push(cid);
          }
        }
        const freeMulligans = FORMAT_RULES[state.format].freeMulligans;
        state.prompts.push({
          id: `mull_${state.seq}_${action.seatIdx}`,
          kind: 'MULLIGAN_DECISION',
          seatIdx: action.seatIdx,
          mulligansTaken: 0,
          freeMulligans,
          cardsToBottom: 0,
          phase: 'decide'
        });
        appendLog(state, action.seatIdx, 'action', `${player.name} drew an opening hand of ${drawCount} cards.`);
      }
      break;
    }

    case 'START_OPENING_HAND': {
      const seat = action.targetSeat ?? action.seatIdx;
      if (isStrict && seat !== action.seatIdx) {
        warnings.push(`You cannot redraw an opponent's opening hand.`);
        return { state: prevState, events, warnings };
      }
      const player = state.players[seat];
      if (!player) break;
      // Return current hand cards back into library before drawing a fresh 7
      for (const cid of [...player.zones.hand]) {
        const c = state.cards[cid];
        if (c) {
          c.zone = 'library';
          player.zones.library.push(cid);
        }
      }
      player.zones.hand = [];
      if (player.zones.library.length === 0) {
        warnings.push(`${player.name}'s library is empty — load a deck first.`);
        break;
      }
      const shuffled = deterministicShuffle(player.zones.library, state.rngSeed);
      player.zones.library = shuffled.items;
      state.rngSeed = shuffled.seed;

      const drawCount = Math.min(7, player.zones.library.length);
      for (let i = 0; i < drawCount; i++) {
        const cid = player.zones.library.pop();
        if (cid && state.cards[cid]) {
          state.cards[cid].zone = 'hand';
          player.zones.hand.push(cid);
        }
      }
      player.mulligansTaken = 0;
      player.openingHandKept = false;
      state.prompts = state.prompts.filter(p => !(p.kind === 'MULLIGAN_DECISION' && p.seatIdx === seat));
      const freeMulligans = FORMAT_RULES[state.format].freeMulligans;
      state.prompts.push({
        id: `mull_${state.seq}_${seat}`,
        kind: 'MULLIGAN_DECISION',
        seatIdx: seat,
        mulligansTaken: 0,
        freeMulligans,
        cardsToBottom: 0,
        phase: 'decide'
      });
      appendLog(state, seat, 'action', `${player.name} drew a new opening hand of ${drawCount} cards.`);
      break;
    }

    case 'TAKE_MULLIGAN': {
      const pIdx = state.prompts.findIndex(p => p.id === action.promptId && p.kind === 'MULLIGAN_DECISION');
      if (pIdx === -1) break;
      const prompt = state.prompts[pIdx];
      if (prompt.kind !== 'MULLIGAN_DECISION') break;
      if (isStrict && prompt.seatIdx !== action.seatIdx) {
        warnings.push(`Only Seat ${prompt.seatIdx + 1} can decide their mulligan.`);
        return { state: prevState, events, warnings };
      }
      const player = state.players[prompt.seatIdx];
      if (!player) break;

      const freeMulligans = FORMAT_RULES[state.format].freeMulligans;
      const nextMulligans = prompt.mulligansTaken + 1;
      const maxMulligans = 7 + freeMulligans;
      if (nextMulligans > maxMulligans) {
        warnings.push('Cannot mulligan below 0 cards.');
        break;
      }

      // Return all cards in hand to library, shuffle deterministically, draw 7 (London Mulligan CR 103.5!)
      for (const cid of [...player.zones.hand]) {
        const c = state.cards[cid];
        if (c) {
          c.zone = 'library';
          player.zones.library.push(cid);
        }
      }
      player.zones.hand = [];
      const shuffled = deterministicShuffle(player.zones.library, state.rngSeed);
      player.zones.library = shuffled.items;
      state.rngSeed = shuffled.seed;

      const drawCount = Math.min(7, player.zones.library.length);
      for (let i = 0; i < drawCount; i++) {
        const cid = player.zones.library.pop();
        if (cid && state.cards[cid]) {
          state.cards[cid].zone = 'hand';
          player.zones.hand.push(cid);
        }
      }

      const cardsToBottom = Math.min(drawCount, Math.max(0, nextMulligans - freeMulligans));
      player.mulligansTaken = nextMulligans;
      prompt.mulligansTaken = nextMulligans;
      prompt.freeMulligans = freeMulligans;
      prompt.cardsToBottom = cardsToBottom;
      prompt.phase = 'decide';

      const freeNote = nextMulligans <= freeMulligans ? ' (FREE multiplayer mulligan)' : ` (keep requires putting ${cardsToBottom} on bottom)`;
      appendLog(state, prompt.seatIdx, 'action', `${player.name} took Mulligan #${nextMulligans} and drew ${drawCount}${freeNote}.`);
      break;
    }

    case 'KEEP_OPENING_HAND': {
      const pIdx = state.prompts.findIndex(p => p.id === action.promptId && p.kind === 'MULLIGAN_DECISION');
      if (pIdx === -1) break;
      const prompt = state.prompts[pIdx];
      if (prompt.kind !== 'MULLIGAN_DECISION') break;
      if (isStrict && prompt.seatIdx !== action.seatIdx) {
        warnings.push(`Only Seat ${prompt.seatIdx + 1} can keep their opening hand.`);
        return { state: prevState, events, warnings };
      }
      const player = state.players[prompt.seatIdx];
      if (!player) break;

      const required = Math.min(player.zones.hand.length, prompt.cardsToBottom);
      const chosen = Array.from(new Set(action.bottomCardIds || [])).filter(id => player.zones.hand.includes(id));

      if (required > 0 && chosen.length !== required) {
        prompt.phase = 'bottom';
        warnings.push(`Must select exactly ${required} card(s) from your hand to put on the bottom of your library.`);
        break;
      }

      // Move chosen cards to the bottom of the library (index 0 = bottom!) in chosen order
      for (const cid of chosen) {
        const idx = player.zones.hand.indexOf(cid);
        if (idx !== -1) player.zones.hand.splice(idx, 1);
        const c = state.cards[cid];
        if (c) {
          c.zone = 'library';
          player.zones.library.unshift(cid);
        }
      }

      player.openingHandKept = true;
      state.prompts.splice(pIdx, 1);
      appendLog(
        state,
        prompt.seatIdx,
        'action',
        `${player.name} kept ${player.zones.hand.length} card(s)${chosen.length > 0 ? ` (${chosen.length} put on bottom of library)` : ''}.`
      );
      break;
    }

    case 'DRAW_CARD': {
      executeDrawCard(state, action.seatIdx, action.count ?? 1, events);
      break;
    }

    case 'UNTAP_ALL': {
      const seat = action.targetSeat ?? action.seatIdx;
      if (isStrict && seat !== action.seatIdx) {
        warnings.push(`You cannot untap an opponent's permanents.`);
        return { state: prevState, events, warnings };
      }
      const p = state.players[seat];
      if (!p) break;
      let count = 0;
      for (const cid of p.zones.battlefield) {
        const c = state.cards[cid];
        if (c && c.tapped && !c.noUntap) {
          c.tapped = false;
          count += 1;
        }
      }
      appendLog(state, seat, 'action', `${p.name} untapped ${count} permanent(s).`);
      break;
    }

    case 'SHUFFLE_LIBRARY': {
      const seat = action.targetSeat ?? action.seatIdx;
      if (isStrict && seat !== action.seatIdx) {
        warnings.push(`You cannot shuffle an opponent's library.`);
        return { state: prevState, events, warnings };
      }
      const p = state.players[seat];
      if (!p) break;
      const shuffled = deterministicShuffle(p.zones.library, state.rngSeed);
      p.zones.library = shuffled.items;
      state.rngSeed = shuffled.seed;
      appendLog(state, seat, 'action', `${p.name} shuffled their library.`);
      break;
    }

    case 'MILL_CARDS': {
      const seat = action.targetSeat ?? action.seatIdx;
      if (isStrict && seat !== action.seatIdx) {
        warnings.push(`You cannot mill an opponent's library.`);
        return { state: prevState, events, warnings };
      }
      const p = state.players[seat];
      if (!p) break;
      const n = Math.min(Math.max(1, action.count), p.zones.library.length);
      const milledNames: string[] = [];
      for (let i = 0; i < n; i++) {
        const topId = p.zones.library[p.zones.library.length - 1];
        const card = topId ? state.cards[topId] : undefined;
        if (!card) break;
        executeMoveCardWithReplacement(state, card, 'graveyard', events);
        milledNames.push(card.name);
      }
      if (milledNames.length) {
        appendLog(state, seat, 'action', `${p.name} milled ${milledNames.length} card(s): ${milledNames.join(', ')}.`);
      }
      break;
    }

    case 'MANUAL_SCRY_SURVEIL': {
      const p = state.players[action.seatIdx];
      if (!p || !p.zones.library.length) {
        warnings.push('Library is empty.');
        break;
      }
      const count = Math.min(Math.max(1, action.count), p.zones.library.length);
      const topSlice = p.zones.library.slice(p.zones.library.length - count).reverse();
      state.prompts.push({
        id: `scry_${state.seq}_${state.nextTimestamp++}`,
        kind: 'SCRY_SURVEIL',
        seatIdx: action.seatIdx,
        mode: action.mode,
        sourceName: `${action.mode === 'surveil' ? 'Surveil' : 'Scry'} ${count}`,
        cardIds: topSlice
      });
      appendLog(state, action.seatIdx, 'action', `${p.name} initiated ${action.mode} ${count}.`);
      break;
    }

    case 'PLAY_LAND': {
      const player = state.players[action.seatIdx];
      const card = state.cards[action.cardId];
      if (!player || !card || card.ownerSeat !== action.seatIdx) break;
      if (isStrict) {
        if (!/\bland\b/i.test(getActiveFaceTypeLine(card))) {
          warnings.push(`${card.name} is not a land.`);
          return { state: prevState, events, warnings };
        }
        if (card.zone !== 'hand') {
          warnings.push(`${card.name} must be in your hand to play as a land.`);
          return { state: prevState, events, warnings };
        }
        if (state.activeSeat !== action.seatIdx || state.priority.holderSeat !== action.seatIdx) {
          warnings.push(`You can only play a land on your own turn when you have priority.`);
          return { state: prevState, events, warnings };
        }
        if ((state.step !== 'MAIN_1' && state.step !== 'MAIN_2') || state.stack.length > 0) {
          warnings.push(`Lands can only be played during your Main Phase while The Stack is empty.`);
          return { state: prevState, events, warnings };
        }
        if (player.landsPlayedThisTurn >= player.maxLandsPerTurn) {
          warnings.push(`${player.name} already played ${player.landsPlayedThisTurn}/${player.maxLandsPerTurn} land(s) this turn.`);
          return { state: prevState, events, warnings };
        }
      } else if (player.landsPlayedThisTurn >= player.maxLandsPerTurn) {
        warnings.push(`${player.name} already played ${player.landsPlayedThisTurn}/${player.maxLandsPerTurn} land(s) this turn.`);
      }
      player.landsPlayedThisTurn += 1;
      card.controllerSeat = action.seatIdx;
      executeMoveCardWithReplacement(state, card, 'battlefield', events);
      appendLog(state, action.seatIdx, 'action', `${player.name} played land ${card.name}.`);
      resetPriorityToActivePlayer(state);
      break;
    }

    case 'ACTIVATE_MANA_ABILITY': {
      const player = state.players[action.seatIdx];
      const card = state.cards[action.cardId];
      if (!player || !card || card.zone !== 'battlefield') break;
      if (isStrict && card.controllerSeat !== action.seatIdx) {
        warnings.push(`You do not control ${card.name}.`);
        return { state: prevState, events, warnings };
      }
      const d = state.derived.byCardId[card.id];
      if (d?.abilitiesRemoved) {
        // Basic land subtype granted in Layer 4 (like Blood Moon -> Mountain) still grants its basic mana ability!
        const tl = d.typeLine;
        const basicMana =
          /\bMountain\b/i.test(tl) ? 'R' :
          /\bSwamp\b/i.test(tl) ? 'B' :
          /\bIsland\b/i.test(tl) ? 'U' :
          /\bPlains\b/i.test(tl) ? 'W' :
          /\bForest\b/i.test(tl) ? 'G' : null;
        if (basicMana && !card.tapped) {
          card.tapped = true;
          player.manaPool[basicMana] += 1;
          appendLog(state, action.seatIdx, 'action', `${player.name} tapped ${card.name} for {${basicMana}}.`);
        } else {
          warnings.push(`${card.name} has no mana ability available.`);
        }
        break;
      }

      const dsl = compileCardDSL(card);
      const activeFaceName = card.faces?.[card.activeFaceIndex || 0]?.name || card.name;
      const manaAbs = dsl.activatedAbilities.filter(a => a.isManaAbility && !a.sacSelf);

      // If card has no non-sacrifice mana ability but has a SAC_MANA ability (Treasure / Gold / Black Lotus),
      // enforce color choice and never add Colorless!
      if (manaAbs.length === 0) {
        const sacManaAb = dsl.activatedAbilities.find(a => a.kind === 'SAC_MANA');
        if (sacManaAb && (!sacManaAb.tapCost || !card.tapped)) {
          const allowedColors = getAllowedColorsForManaAbility(state, action.seatIdx, sacManaAb);
          const amount = sacManaAb.manaAmount || sacManaAb.producesMana?.length || 1;
          if (allowedColors.length === 0) {
            warnings.push(`${activeFaceName} cannot produce any legal mana colors.`);
            return { state: prevState, events, warnings };
          }
          if (action.manaType) {
            if (!allowedColors.includes(action.manaType)) {
              warnings.push(
                `Cannot choose {${action.manaType}} for ${activeFaceName}; legal choices are ${allowedColors.map(c => `{${c}}`).join(', ')} (Colorless is not a color).`
              );
              return { state: prevState, events, warnings };
            }
            if (sacManaAb.tapCost) card.tapped = true;
            if (sacManaAb.lifeCost && sacManaAb.lifeCost > 0) {
              player.life -= sacManaAb.lifeCost;
              enqueueTriggersForEvent(state, 'LIFE_LOST', action.seatIdx, undefined, sacManaAb.lifeCost);
            }
            if (sacManaAb.sacSelf) {
              executeMoveCardWithReplacement(state, card, 'graveyard', events);
            }
            depositProducedMana(player, Array(amount).fill(action.manaType), activeFaceName, sacManaAb.manaRestriction);
            appendLog(
              state,
              action.seatIdx,
              'action',
              `${player.name} sacrificed ${activeFaceName} for ${Array(amount).fill(`{${action.manaType}}`).join('')}${sacManaAb.manaRestriction ? ` [${sacManaAb.manaRestriction.label}]` : ''}.`
            );
            break;
          }
          if (allowedColors.length > 1) {
            state.prompts.push({
              id: `mana_color_${state.seq}_${card.id}_${state.nextTimestamp++}`,
              kind: 'CHOOSE_MANA_COLOR',
              seatIdx: action.seatIdx,
              cardId: card.id,
              cardName: activeFaceName,
              abilityIdx: sacManaAb.actIdx,
              allowedColors,
              amount,
              tapCost: sacManaAb.tapCost,
              sacSelf: sacManaAb.sacSelf,
              lifeCost: sacManaAb.lifeCost,
              selfDamage: sacManaAb.selfDamage
            });
            break;
          }
          const singleColor = allowedColors[0];
          if (sacManaAb.tapCost) card.tapped = true;
          if (sacManaAb.sacSelf) {
            executeMoveCardWithReplacement(state, card, 'graveyard', events);
          }
          depositProducedMana(player, Array(amount).fill(singleColor), activeFaceName, sacManaAb.manaRestriction);
          appendLog(
            state,
            action.seatIdx,
            'action',
            `${player.name} sacrificed ${activeFaceName} for ${Array(amount).fill(`{${singleColor}}`).join('')}${sacManaAb.manaRestriction ? ` [${sacManaAb.manaRestriction.label}]` : ''}.`
          );
          break;
        }
        warnings.push(`${activeFaceName} cannot be tapped for mana right now.`);
        break;
      }

      const availableManaAbs = manaAbs.filter(a => !a.tapCost || !card.tapped);
      if (availableManaAbs.length === 0) {
        warnings.push(`${activeFaceName} cannot be tapped for mana right now.`);
        break;
      }

      // Compute ordered union of legal mana choices across available mana abilities on this permanent
      const allowedColors: ManaType[] = [];
      for (const ab of availableManaAbs) {
        for (const col of getAllowedColorsForManaAbility(state, action.seatIdx, ab)) {
          if (!allowedColors.includes(col)) allowedColors.push(col);
        }
      }
      if (allowedColors.length === 0) {
        warnings.push(`${activeFaceName} produces no mana (your commander has no color identity).`);
        return { state: prevState, events, warnings };
      }

      const isSingleDeterministicBundle =
        availableManaAbs.length === 1 &&
        !availableManaAbs[0].anyColor &&
        !availableManaAbs[0].producesCommanderIdentity &&
        !(availableManaAbs[0].allowedManaTypes && availableManaAbs[0].allowedManaTypes.length > 1);
      const requiresChoice = !isSingleDeterministicBundle && allowedColors.length > 1;

      if (action.manaType) {
        if (!allowedColors.includes(action.manaType)) {
          warnings.push(
            `Cannot choose {${action.manaType}} for ${activeFaceName}; legal choices are ${allowedColors.map(c => `{${c}}`).join(', ')} (Colorless is not a color).`
          );
          return { state: prevState, events, warnings };
        }
        const chosenAb =
          availableManaAbs.find(a => getAllowedColorsForManaAbility(state, action.seatIdx, a).includes(action.manaType!)) ||
          availableManaAbs[0];
        const amt = chosenAb.manaAmount || (!chosenAb.anyColor && !chosenAb.producesCommanderIdentity && chosenAb.producesMana?.length ? chosenAb.producesMana.length : 1);
        const produced: ManaType[] =
          !chosenAb.anyColor && !chosenAb.producesCommanderIdentity && chosenAb.producesMana && chosenAb.producesMana.length > 1
            ? [...chosenAb.producesMana]
            : Array(amt).fill(action.manaType);
        if (chosenAb.tapCost) card.tapped = true;
        depositProducedMana(player, produced, activeFaceName, chosenAb.manaRestriction);
        if (chosenAb.lifeCost && chosenAb.lifeCost > 0) {
          player.life -= chosenAb.lifeCost;
          enqueueTriggersForEvent(state, 'LIFE_LOST', action.seatIdx, undefined, chosenAb.lifeCost);
        }
        if (chosenAb.selfDamage && chosenAb.selfDamage > 0) {
          applyNonCombatDamageInternal(state, action.seatIdx, 'player', action.seatIdx, undefined, chosenAb.selfDamage, events, card);
        }
        appendLog(
          state,
          action.seatIdx,
          'action',
          `${player.name} tapped ${activeFaceName} for ${produced.map(m => `{${m}}`).join('')}${chosenAb.manaRestriction ? ` [${chosenAb.manaRestriction.label}]` : ''}${chosenAb.lifeCost ? ` (paid ${chosenAb.lifeCost} life -> ${player.life})` : ''}.`
        );
        break;
      }

      if (requiresChoice) {
        const primaryAb = availableManaAbs[0];
        state.prompts.push({
          id: `mana_color_${state.seq}_${card.id}_${state.nextTimestamp++}`,
          kind: 'CHOOSE_MANA_COLOR',
          seatIdx: action.seatIdx,
          cardId: card.id,
          cardName: activeFaceName,
          allowedColors,
          amount: primaryAb.manaAmount || 1,
          tapCost: primaryAb.tapCost,
          sacSelf: false,
          lifeCost: primaryAb.lifeCost,
          selfDamage: primaryAb.selfDamage
        });
        break;
      }

      // Single deterministic mana option (e.g., Mountain -> {R}, Sol Ring -> {C}{C}, mono-color Arcane Signet -> {U})
      const detAb = availableManaAbs[0];
      const detProduced: ManaType[] =
        detAb.anyColor || detAb.producesCommanderIdentity || detAb.allowedManaTypes?.length
          ? Array(detAb.manaAmount || 1).fill(allowedColors[0])
          : (detAb.producesMana?.length ? [...detAb.producesMana] : [allowedColors[0]]);
      if (detAb.tapCost) card.tapped = true;
      depositProducedMana(player, detProduced, activeFaceName, detAb.manaRestriction);
      if (detAb.lifeCost && detAb.lifeCost > 0) {
        player.life -= detAb.lifeCost;
        enqueueTriggersForEvent(state, 'LIFE_LOST', action.seatIdx, undefined, detAb.lifeCost);
      }
      if (detAb.selfDamage && detAb.selfDamage > 0) {
        applyNonCombatDamageInternal(state, action.seatIdx, 'player', action.seatIdx, undefined, detAb.selfDamage, events, card);
      }
      appendLog(
        state,
        action.seatIdx,
        'action',
        `${player.name} tapped ${activeFaceName} for ${detProduced.map(m => `{${m}}`).join('')}${detAb.manaRestriction ? ` [${detAb.manaRestriction.label}]` : ''}${detAb.lifeCost ? ` (paid ${detAb.lifeCost} life -> ${player.life})` : ''}.`
      );
      break;
    }

    case 'ACTIVATE_ABILITY': {
      const player = state.players[action.seatIdx];
      const card = state.cards[action.cardId];
      if (!player || !card || card.zone !== 'battlefield') break;
      if (isStrict && card.controllerSeat !== action.seatIdx) {
        warnings.push(`You do not control ${card.name}.`);
        return { state: prevState, events, warnings };
      }
      const d = state.derived.byCardId[card.id];
      if (d?.abilitiesRemoved) {
        warnings.push(`${card.name} has lost all abilities.`);
        break;
      }
      const dsl = compileCardDSL(card);
      const ab = dsl.activatedAbilities.find(a => a.actIdx === action.abilityIdx);
      if (!ab) {
        warnings.push(`Ability #${action.abilityIdx} not found on ${card.name}.`);
        break;
      }

      if (isStrict) {
        if (ab.kind !== 'SAC_MANA' && hasSplitSecondOnStack(state)) {
          warnings.push(`Cannot activate non-mana abilities while a spell with Split Second is on The Stack (CR 702.61a).`);
          return { state: prevState, events, warnings };
        }
        if (ab.kind !== 'SAC_MANA' && state.priority.holderSeat !== action.seatIdx) {
          warnings.push(`You do not hold priority to activate ${card.name}.`);
          return { state: prevState, events, warnings };
        }
        if ((ab.kind === 'EQUIP' || ab.kind === 'LOYALTY') && (state.activeSeat !== action.seatIdx || (state.step !== 'MAIN_1' && state.step !== 'MAIN_2') || state.stack.length > 0)) {
          warnings.push(`${ab.kind === 'EQUIP' ? 'Equip' : 'Loyalty'} abilities can only be activated at sorcery speed (your Main Phase, empty Stack).`);
          return { state: prevState, events, warnings };
        }
      }

      // Validate target BEFORE paying costs (CR 602.2c)!
      if (ab.kind === 'EQUIP') {
        const tgt = action.targets?.[0];
        const host = tgt?.kind === 'card' && tgt.id ? state.cards[tgt.id] : null;
        const hostD = host ? state.derived.byCardId[host.id] : undefined;
        if (
          !host ||
          host.zone !== 'battlefield' ||
          host.controllerSeat !== action.seatIdx ||
          host.id === card.id ||
          !hostD?.isCreature ||
          hostD.keywords.includes('Shroud') ||
          hasProtectionFrom(hostD, card)
        ) {
          warnings.push(`Choose a legal creature you control to equip ${card.name} to.`);
          return { state: prevState, events, warnings };
        }
      } else if (isStrict && ab.requiresTarget) {
        const legal = getLegalTargetsForRequirement(state, action.seatIdx, ab.requiresTarget, card);
        const chosen = action.targets?.[0];
        const ok = Boolean(
          chosen &&
          legal.some(t => t.kind === chosen.kind && (t.kind === 'player' ? t.seatIdx === chosen.seatIdx : t.id === chosen.id))
        );
        if (!ok) {
          warnings.push(`Choose a legal target for ${card.name} (${ab.costText}).`);
          return { state: prevState, events, warnings };
        }
      }

      // Check tap cost & CR 302.6 summoning sickness on creature {T} abilities
      if (ab.tapCost && card.tapped) {
        warnings.push(`${card.name} is already tapped.`);
        break;
      }
      if (isStrict && ab.tapCost && d?.isCreature && card.summoningSick && !d.keywords.includes('Haste')) {
        warnings.push(`${card.faces?.[card.activeFaceIndex || 0]?.name || card.name} has summoning sickness and cannot activate {T} abilities this turn (CR 302.6).`);
        return { state: prevState, events, warnings };
      }

      // CR 106.1a / 106.1b: Sacrifice mana abilities (Treasure / Gold / Black Lotus) MUST require a color choice
      // (W/U/B/R/G) and NEVER default to or allow Colorless unless explicitly permitted ("any type" / "{C}")!
      let resolvedSacManaColor: ManaType | undefined;
      if (ab.kind === 'SAC_MANA') {
        const sacAllowedColors = getAllowedColorsForManaAbility(state, action.seatIdx, ab);
        const sacAmt = ab.manaAmount || ab.producesMana?.length || 1;
        const sacName = card.faces?.[card.activeFaceIndex || 0]?.name || card.name;
        if (sacAllowedColors.length === 0) {
          warnings.push(`${sacName} cannot produce any legal mana colors.`);
          return { state: prevState, events, warnings };
        }
        if (action.manaType) {
          if (!sacAllowedColors.includes(action.manaType)) {
            warnings.push(
              `Cannot choose {${action.manaType}} for ${sacName}; legal choices are ${sacAllowedColors.map(c => `{${c}}`).join(', ')} (Colorless is not a color).`
            );
            return { state: prevState, events, warnings };
          }
          resolvedSacManaColor = action.manaType;
        } else if (sacAllowedColors.length > 1) {
          // Prompt before paying tap/sacrifice costs so player chooses a color (or cancels safely)
          state.prompts.push({
            id: `mana_color_${state.seq}_${card.id}_${state.nextTimestamp++}`,
            kind: 'CHOOSE_MANA_COLOR',
            seatIdx: action.seatIdx,
            cardId: card.id,
            cardName: sacName,
            abilityIdx: ab.actIdx,
            allowedColors: sacAllowedColors,
            amount: sacAmt,
            tapCost: ab.tapCost,
            sacSelf: ab.sacSelf,
            lifeCost: ab.lifeCost,
            selfDamage: ab.selfDamage
          });
          break;
        } else {
          resolvedSacManaColor = sacAllowedColors[0];
        }
      }

      // Check Planeswalker 1/turn loyalty rules (CR 606.3)
      if (ab.kind === 'LOYALTY') {
        if (card.loyaltyUsedThisTurn) {
          warnings.push(`${card.name} already activated a loyalty ability this turn.`);
          break;
        }
        const curLoy = card.counters.Loyalty ?? d?.loyalty ?? 0;
        const delta = ab.loyaltyDelta || 0;
        if (curLoy + delta < 0) {
          warnings.push(`Not enough loyalty on ${card.name} (${curLoy} < ${Math.abs(delta)}).`);
          break;
        }
      }

      // Pay mana cost (supports autoTap & CR 106.6 restricted mana!)
      if (ab.manaCost) {
        const parsedCost = parseManaCost(ab.manaCost);
        const abSpendCtx = buildAbilitySpendContext(card, d);
        if (action.autoTap !== false) {
          const tapChoices = computeAutoTapChoices(state, action.seatIdx, parsedCost, abSpendCtx);
          if (tapChoices === null) {
            warnings.push(`Not enough mana to activate ${ab.label || ab.costText}.`);
            break;
          }
          for (const ch of tapChoices) {
            const sc = state.cards[ch.cardId];
            if (sc) {
              sc.tapped = true;
              depositProducedMana(player, ch.produced, sc.name, ch.manaRestriction);
              if (ch.lifeCost && ch.lifeCost > 0) {
                player.life -= ch.lifeCost;
                enqueueTriggersForEvent(state, 'LIFE_LOST', action.seatIdx, undefined, ch.lifeCost);
              }
              if (ch.selfDamage && ch.selfDamage > 0) {
                applyNonCombatDamageInternal(state, action.seatIdx, 'player', action.seatIdx, undefined, ch.selfDamage, events, sc);
              }
            }
          }
        }
        const paidResult = payManaCostForContext(player.manaPool, player.restrictedMana, parsedCost, abSpendCtx);
        if (!paidResult) {
          warnings.push(`Insufficient mana in pool for ${ab.label || ab.costText}.`);
          break;
        }
        player.manaPool = paidResult.nextPool;
        player.restrictedMana = paidResult.nextRestrictedMana;
      }

      // Pay life cost
      if (ab.lifeCost && ab.lifeCost > 0) {
        player.life -= ab.lifeCost;
        enqueueTriggersForEvent(state, 'LIFE_LOST', action.seatIdx, undefined, ab.lifeCost);
      }

      // Pay tap cost
      if (ab.tapCost) card.tapped = true;

      // Pay loyalty cost immediately (CR 606.4)
      if (ab.kind === 'LOYALTY') {
        const curLoy = card.counters.Loyalty ?? d?.loyalty ?? 0;
        card.counters.Loyalty = Math.max(0, curLoy + (ab.loyaltyDelta || 0));
        card.loyaltyUsedThisTurn = true;
      }

      // Pay sacrifice cost
      if (ab.sacSelf) {
        executeMoveCardWithReplacement(state, card, 'graveyard', events);
      }

      // Execute ability type — all non-mana activated abilities (including Equip & Fetchlands!) use The Stack (CR 602.2)
      const activeFace = card.faces?.[card.activeFaceIndex || 0];
      const activeCardName = activeFace?.name || card.name;
      const activeCardImg = activeFace?.img || card.img;
      if (ab.kind === 'SAC_MANA') {
        const chosenColor = resolvedSacManaColor || 'W';
        const amt = ab.manaAmount || ab.producesMana?.length || 1;
        depositProducedMana(player, Array(amt).fill(chosenColor), activeCardName, ab.manaRestriction);
        appendLog(
          state,
          action.seatIdx,
          'action',
          `${player.name} sacrificed ${activeCardName} for ${Array(amt).fill(`{${chosenColor}}`).join('')}${ab.manaRestriction ? ` [${ab.manaRestriction.label}]` : ''}.`
        );
      } else if (ab.kind === 'EQUIP') {
        const tgt = action.targets![0];
        const hostName = (tgt.id && state.cards[tgt.id]?.name) || 'creature';
        state.stack.push({
          id: `ab_${state.seq}_${card.id}_${ab.actIdx}`,
          kind: 'ability',
          abilityKind: 'EQUIP',
          name: `${activeCardName}: Equip -> ${hostName}`,
          img: activeCardImg,
          controllerSeat: action.seatIdx,
          ownerSeat: card.ownerSeat,
          sourceCardId: card.id,
          oracleText: ab.effectText || `Attach ${activeCardName} to target creature you control.`,
          optional: false,
          targets: [tgt],
          targetRequirement: 'creature',
          quickEffects: []
        });
        appendLog(state, action.seatIdx, 'action', `${player.name} put Equip (${activeCardName} -> ${hostName}) on The Stack.`);
        if (applyPostStackPriority(state, action.seatIdx, action.holdPriority, events)) {
          return { state, events, warnings };
        }
      } else if (ab.kind === 'FETCH_LAND') {
        state.stack.push({
          id: `ab_${state.seq}_${card.id}_${ab.actIdx}`,
          kind: 'ability',
          abilityKind: 'FETCH_LAND',
          fetchSubtypes: ab.fetchSubtypes ? [...ab.fetchSubtypes] : [],
          name: `${activeCardName}: Fetch (${(ab.fetchSubtypes || []).join('/')})`,
          img: activeCardImg,
          controllerSeat: action.seatIdx,
          ownerSeat: card.ownerSeat,
          sourceCardId: card.id,
          oracleText: ab.effectText,
          optional: false,
          targets: [],
          quickEffects: []
        });
        appendLog(state, action.seatIdx, 'action', `${player.name} activated ${activeCardName} (Fetch ability on The Stack).`);
        if (applyPostStackPriority(state, action.seatIdx, action.holdPriority, events)) {
          return { state, events, warnings };
        }
      } else {
        // Put non-mana activated ability (Loyalty / Clue / Food / Generic) onto The Stack!
        const abilityItem = {
          id: `ab_${state.seq}_${card.id}_${ab.actIdx}`,
          kind: 'ability' as const,
          abilityKind: ab.kind,
          name: `${activeCardName}: ${ab.label || ab.costText}`,
          img: activeCardImg,
          controllerSeat: action.seatIdx,
          ownerSeat: card.ownerSeat,
          sourceCardId: card.id,
          oracleText: ab.effectText,
          optional: false,
          targets: action.targets ? [...action.targets] : [],
          targetRequirement: ab.requiresTarget,
          abilityEffects: ab.spellEffects,
          quickEffects: []
        };
        state.stack.push(abilityItem);
        if (abilityItem.targets.length > 0) {
          enqueueWardTriggersForTargets(state, abilityItem, abilityItem.targets);
        }
        appendLog(state, action.seatIdx, 'action', `${player.name} activated ${activeCardName} (${ab.costText}).`);
        if (applyPostStackPriority(state, action.seatIdx, action.holdPriority, events)) {
          return { state, events, warnings };
        }
      }
      break;
    }

    case 'RESOLVE_SCRY_SURVEIL': {
      const pIdx = state.prompts.findIndex(p => p.id === action.promptId && p.kind === 'SCRY_SURVEIL');
      if (pIdx === -1) break;
      const candidatePrompt = state.prompts[pIdx];
      if (candidatePrompt.kind !== 'SCRY_SURVEIL') break;
      if (isStrict && candidatePrompt.seatIdx !== action.seatIdx) {
        warnings.push(`Only Seat ${candidatePrompt.seatIdx + 1} can resolve this Scry/Surveil prompt.`);
        return { state: prevState, events, warnings };
      }
      const [prompt] = state.prompts.splice(pIdx, 1);
      if (prompt.kind !== 'SCRY_SURVEIL') break;
      const libSeat = prompt.targetLibrarySeat ?? prompt.seatIdx;
      const libPlayer = state.players[libSeat];
      const actor = state.players[prompt.seatIdx];
      if (!libPlayer || !actor) break;

      const handled = new Set(prompt.cardIds);
      libPlayer.zones.library = libPlayer.zones.library.filter(id => !handled.has(id));

      // Graveyard (Surveil)
      for (const cid of action.graveyardIds || []) {
        const c = state.cards[cid];
        if (c) executeMoveCardWithReplacement(state, c, 'graveyard', events);
      }
      // Bottom of library
      for (const cid of action.bottomIds || []) {
        if (state.cards[cid]) {
          state.cards[cid].zone = 'library';
          libPlayer.zones.library.unshift(cid);
        }
      }
      // Top of library (topIds[0] = very top = last element of array)
      const topOrdered = [...(action.topIds || [])].reverse();
      for (const cid of topOrdered) {
        if (state.cards[cid]) {
          state.cards[cid].zone = 'library';
          libPlayer.zones.library.push(cid);
        }
      }
      if (action.shuffleAfter && prompt.allowShuffle) {
        const shuffled = deterministicShuffle(libPlayer.zones.library, state.rngSeed);
        libPlayer.zones.library = shuffled.items;
        state.rngSeed = shuffled.seed;
        appendLog(state, prompt.seatIdx, 'action', `${actor.name} shuffled ${libPlayer.name}'s library (${prompt.sourceName}).`);
      } else {
        appendLog(
          state,
          prompt.seatIdx,
          'action',
          `${actor.name} finished ${prompt.mode}: ${action.topIds.length} top, ${action.bottomIds.length} bottom, ${action.graveyardIds.length} graveyard.`
        );
      }
      if (prompt.thenDraw && prompt.thenDraw > 0) {
        executeDrawCard(state, prompt.seatIdx, prompt.thenDraw, events);
      }
      break;
    }

    case 'RESOLVE_HAND_CHOICE': {
      const pIdx = state.prompts.findIndex(p => p.id === action.promptId && p.kind === 'HAND_CHOICE');
      if (pIdx === -1) break;
      const prompt = state.prompts[pIdx];
      if (prompt.kind !== 'HAND_CHOICE') break;
      if (isStrict && prompt.seatIdx !== action.seatIdx) {
        warnings.push(`Only Seat ${prompt.seatIdx + 1} can resolve this hand choice.`);
        return { state: prevState, events, warnings };
      }
      const player = state.players[prompt.seatIdx];
      if (!player) break;

      const required = Math.min(player.zones.hand.length, prompt.count);
      const chosen = Array.from(new Set(action.cardIds || [])).filter(id => player.zones.hand.includes(id));
      if (prompt.upTo ? chosen.length > required : chosen.length !== required) {
        warnings.push(`Select ${prompt.upTo ? `up to ${required}` : `exactly ${required}`} card(s) from your hand for ${prompt.sourceName}.`);
        break;
      }

      state.prompts.splice(pIdx, 1);

      if (prompt.actionKind === 'put_top') {
        // chosen[0] = very top (last element of library array), chosen[1] = 2nd from top
        for (const cid of [...chosen].reverse()) {
          player.zones.hand = player.zones.hand.filter(id => id !== cid);
          const c = state.cards[cid];
          if (c) {
            c.zone = 'library';
            player.zones.library.push(cid);
          }
        }
        appendLog(state, prompt.seatIdx, 'action', `${player.name} put ${chosen.length} card(s) from hand on top of library (${prompt.sourceName}).`);
      } else if (prompt.actionKind === 'put_bottom') {
        for (const cid of chosen) {
          player.zones.hand = player.zones.hand.filter(id => id !== cid);
          const c = state.cards[cid];
          if (c) {
            c.zone = 'library';
            player.zones.library.unshift(cid);
          }
        }
        appendLog(state, prompt.seatIdx, 'action', `${player.name} put ${chosen.length} card(s) from hand on bottom of library (${prompt.sourceName}).`);
      } else if (prompt.actionKind === 'discard') {
        const names: string[] = [];
        for (const cid of chosen) {
          const c = state.cards[cid];
          if (c) {
            names.push(c.name);
            executeMoveCardWithReplacement(state, c, 'graveyard', events);
          }
        }
        if (names.length > 0) {
          appendLog(state, prompt.seatIdx, 'action', `${player.name} discarded ${names.join(', ')} (${prompt.sourceName}).`);
          if (prompt.drawEqualToDiscarded) {
            executeDrawCard(state, prompt.seatIdx, names.length, events);
          }
        } else {
          appendLog(state, prompt.seatIdx, 'action', `${player.name} chose to discard 0 cards (${prompt.sourceName}).`);
        }
      } else if (prompt.actionKind === 'exile') {
        const names: string[] = [];
        for (const cid of chosen) {
          const c = state.cards[cid];
          if (c) {
            names.push(c.name);
            executeMoveCardWithReplacement(state, c, 'exile', events);
          }
        }
        appendLog(state, prompt.seatIdx, 'action', `${player.name} exiled ${names.join(', ')} from hand (${prompt.sourceName}).`);
      }
      break;
    }

    case 'ADD_MANA': {
      const player = state.players[action.seatIdx];
      if (!player) break;
      const before = player.manaPool[action.manaType];
      const next = Math.max(0, before + action.amount);
      const delta = next - before;
      player.manaPool[action.manaType] = next;
      if (delta > 0) {
        appendLog(state, action.seatIdx, 'action', `${player.name} added ${delta}× {${action.manaType}} to their mana pool.`);
      } else if (delta < 0) {
        appendLog(state, action.seatIdx, 'action', `${player.name} removed ${Math.abs(delta)}× {${action.manaType}} from their mana pool.`);
      }
      break;
    }

    case 'EMPTY_MANA_POOL': {
      const player = state.players[action.seatIdx];
      if (player) {
        const hadMana = Object.values(player.manaPool).some(v => v > 0) || (player.restrictedMana?.length || 0) > 0;
        player.manaPool = createEmptyManaPool();
        player.restrictedMana = [];
        if (hadMana) {
          appendLog(state, action.seatIdx, 'action', `${player.name} emptied their mana pool.`);
        }
      }
      break;
    }

    case 'CAST_SPELL': {
      const player = state.players[action.seatIdx];
      const card = state.cards[action.cardId];
      if (!player || !card) break;

      if (isStrict) {
        if (hasSplitSecondOnStack(state)) {
          warnings.push(`Cannot cast ${card.name} while a spell with Split Second is on The Stack (CR 702.61a).`);
          return { state: prevState, events, warnings };
        }
        // Voice of Victory / Grand Abolisher: "Your opponents can't cast spells during your turn."
        if (action.seatIdx !== state.activeSeat) {
          const activeP = state.players[state.activeSeat];
          const lockCard = activeP?.zones.battlefield
            .map(cid => state.cards[cid])
            .find(c => c && !state.derived.byCardId[c.id]?.abilitiesRemoved && /your opponents can'?t cast spells during your turn/i.test(getActiveFaceOracleText(c)));
          if (lockCard) {
            warnings.push(`Cannot cast ${card.name} during ${activeP.name}'s turn (${lockCard.name}).`);
            return { state: prevState, events, warnings };
          }
        }
        const activeCastType = getActiveFaceTypeLine(card);
        if (/\bland\b/i.test(activeCastType)) {
          warnings.push(`${card.name} is a land and cannot be cast as a spell.`);
          return { state: prevState, events, warnings };
        }
        const canCastFromExile =
          card.zone === 'exile' &&
          card.playableFromExileBy !== undefined &&
          card.playableFromExileBy[action.seatIdx] >= state.turnNumber;
        if (!canCastFromExile && (card.ownerSeat !== action.seatIdx || (card.zone !== 'hand' && card.zone !== 'command'))) {
          warnings.push(`${card.name} must be in your hand or command zone to cast.`);
          return { state: prevState, events, warnings };
        }
        if (state.priority.holderSeat !== action.seatIdx) {
          warnings.push(`You do not hold priority to cast ${card.name}.`);
          return { state: prevState, events, warnings };
        }
        const dsl = compileCardDSL(card);
        const isInstantSpeed = /\binstant\b/i.test(activeCastType) || dsl.keywords.includes('Flash');
        if (!isInstantSpeed) {
          const canSorcery = state.activeSeat === action.seatIdx && (state.step === 'MAIN_1' || state.step === 'MAIN_2') && state.stack.length === 0;
          if (!canSorcery) {
            warnings.push(`${card.name} can only be cast at sorcery speed (your Main Phase while The Stack is empty).`);
            return { state: prevState, events, warnings };
          }
        }
        const tgtInfo = getLegalTargetsForCard(state, action.seatIdx, card.id, action.chosenModeIdx);
        if (tgtInfo.requiresTarget) {
          const chosen = action.targets?.[0];
          const ok = Boolean(
            chosen &&
            tgtInfo.targets.some(t => t.kind === chosen.kind && (t.kind === 'player' ? t.seatIdx === chosen.seatIdx : t.id === chosen.id))
          );
          if (!ok) {
            warnings.push(`${card.name} requires a legal target (${tgtInfo.requirement}).`);
            return { state: prevState, events, warnings };
          }
        }
      }

      let spentCantBeCountered = false;
      if (action.payMana || action.autoTap) {
        const parsedCost = parseManaCost(card.manaCost);
        if (card.zone === 'command' && card.isCommander) {
          parsedCost.generic += player.commanderTax;
        }
        const spellSpendCtx = buildSpellSpendContext(card, state.derived.byCardId[card.id]);
        if (action.autoTap) {
          const tapChoices = computeAutoTapChoices(state, action.seatIdx, parsedCost, spellSpendCtx);
          if (tapChoices === null) {
            warnings.push(`Not enough mana available to cast ${card.name} (${card.manaCost}).`);
            break;
          }
          for (const ch of tapChoices) {
            const srcCard = state.cards[ch.cardId];
            if (srcCard) {
              srcCard.tapped = true;
              depositProducedMana(player, ch.produced, srcCard.name, ch.manaRestriction);
              if (ch.lifeCost && ch.lifeCost > 0) {
                player.life -= ch.lifeCost;
                enqueueTriggersForEvent(state, 'LIFE_LOST', action.seatIdx, undefined, ch.lifeCost);
              }
              if (ch.selfDamage && ch.selfDamage > 0) {
                applyNonCombatDamageInternal(state, action.seatIdx, 'player', action.seatIdx, undefined, ch.selfDamage, events, srcCard);
              }
            }
          }
        }
        const paidResult = payManaCostForContext(player.manaPool, player.restrictedMana, parsedCost, spellSpendCtx);
        if (!paidResult) {
          warnings.push(`Insufficient mana in pool to cast ${card.name} (${card.manaCost}).`);
          break;
        }
        player.manaPool = paidResult.nextPool;
        player.restrictedMana = paidResult.nextRestrictedMana;
        spentCantBeCountered = paidResult.spentCantBeCountered;
      }

      if (card.zone === 'command' && card.isCommander) {
        player.commanderTax += 2;
      }

      removeCardFromCurrentZone(state, card);
      card.zone = 'stack';
      card.controllerSeat = action.seatIdx;
      card.timestamp = state.nextTimestamp++;

      const spellItem = {
        id: `st_${state.seq}_${card.id}`,
        kind: 'spell' as const,
        name: card.name,
        img: card.img,
        controllerSeat: action.seatIdx,
        ownerSeat: card.ownerSeat,
        cardId: card.id,
        chosenModeIdx: action.chosenModeIdx,
        oracleText: card.oracleText,
        optional: false,
        ...(spentCantBeCountered ? { cantBeCountered: true } : {}),
        targets: action.targets ? [...action.targets] : [],
        quickEffects: []
      };
      state.stack.push(spellItem);

      appendLog(state, action.seatIdx, 'action', `${player.name} cast ${card.name}.`);
      enqueueTriggersForEvent(state, 'SPELL_CAST', action.seatIdx, card);
      enqueueWardTriggersForTargets(state, spellItem, spellItem.targets);
      events.push({ type: 'SPELL_CAST', detail: { seatIdx: action.seatIdx, cardId: card.id } });
      if (applyPostStackPriority(state, action.seatIdx, action.holdPriority, events)) {
        return { state, events, warnings };
      }
      break;
    }

    case 'STACK_TRIGGER': {
      const idx = state.triggerQueue.findIndex(t => t.id === action.triggerId);
      if (idx === -1) break;
      const [tr] = state.triggerQueue.splice(idx, 1);
      let chosenTargets = action.targets ? [...action.targets] : [];
      if (isStrict && tr.targetRequirement && chosenTargets.length === 0) {
        const srcCard = tr.sourceCardId ? state.cards[tr.sourceCardId] : undefined;
        const legal = getLegalTargetsForRequirement(state, tr.controllerSeat, tr.targetRequirement, srcCard);
        if (legal.length === 0) {
          appendLog(state, tr.controllerSeat, 'trigger', `${tr.sourceName} trigger removed from queue (no legal targets).`);
          break;
        }
        warnings.push(`Choose a legal target for ${tr.sourceName} trigger (${tr.targetRequirement}).`);
        return { state: prevState, events, warnings };
      }
      const stackedTrig = {
        id: `st_${state.seq}_${tr.id}`,
        kind: 'trigger' as const,
        name: `${tr.sourceName} trigger`,
        img: tr.sourceImg,
        controllerSeat: tr.controllerSeat,
        ownerSeat: tr.controllerSeat,
        sourceCardId: tr.sourceCardId,
        triggerKey: tr.triggerKey,
        oracleText: tr.fullText,
        optional: tr.optional,
        targets: chosenTargets,
        targetRequirement: tr.targetRequirement,
        affectedSeat: tr.affectedSeat,
        triggeringCardId: tr.triggeringCardId,
        interveningIf: tr.interveningIf,
        abilityEffects: tr.spellEffects,
        quickEffects: tr.quickEffects
      };
      state.stack.push(stackedTrig);
      if (chosenTargets.length > 0) {
        enqueueWardTriggersForTargets(state, stackedTrig, chosenTargets);
      }
      resetPriorityToActivePlayer(state);
      appendLog(state, tr.controllerSeat, 'trigger', `Put ${tr.sourceName} trigger on The Stack.`);
      break;
    }

    case 'STACK_ALL_TRIGGERS': {
      const batch = state.triggerQueue.splice(0, state.triggerQueue.length);
      for (const tr of batch) {
        let autoTargets: typeof state.stack[number]['targets'] = [];
        if (tr.targetRequirement) {
          const srcCard = tr.sourceCardId ? state.cards[tr.sourceCardId] : undefined;
          const legal = getLegalTargetsForRequirement(state, tr.controllerSeat, tr.targetRequirement, srcCard);
          if (legal.length === 0) {
            appendLog(state, tr.controllerSeat, 'trigger', `${tr.sourceName} trigger had no legal targets.`);
            continue;
          }
          // Prefer opponent's permanent/player for harmful effects, else first legal target
          const isHarmful = tr.spellEffects?.some(e => e.kind === 'DESTROY' || e.kind === 'EXILE' || e.kind === 'DEAL_DAMAGE' || e.kind === 'BOUNCE');
          const oppTarget = isHarmful ? legal.find(t => t.seatIdx !== tr.controllerSeat) : undefined;
          autoTargets = [oppTarget || legal[0]];
        }
        const stackedTrig = {
          id: `st_${state.seq}_${tr.id}`,
          kind: 'trigger' as const,
          name: `${tr.sourceName} trigger`,
          img: tr.sourceImg,
          controllerSeat: tr.controllerSeat,
          ownerSeat: tr.controllerSeat,
          sourceCardId: tr.sourceCardId,
          triggerKey: tr.triggerKey,
          oracleText: tr.fullText,
          optional: tr.optional,
          targets: autoTargets,
          targetRequirement: tr.targetRequirement,
          affectedSeat: tr.affectedSeat,
          triggeringCardId: tr.triggeringCardId,
          interveningIf: tr.interveningIf,
          abilityEffects: tr.spellEffects,
          quickEffects: tr.quickEffects
        };
        state.stack.push(stackedTrig);
        if (autoTargets.length > 0) {
          enqueueWardTriggersForTargets(state, stackedTrig, autoTargets);
        }
      }
      if (batch.length) {
        resetPriorityToActivePlayer(state);
        appendLog(state, action.seatIdx, 'trigger', `Stacked ${batch.length} trigger(s) in APNAP order.`);
      }
      break;
    }

    case 'DECLINE_TRIGGER': {
      state.triggerQueue = state.triggerQueue.filter(t => t.id !== action.triggerId);
      break;
    }

    case 'RESOLVE_TOP_STACK': {
      resolveTopOfStackInternal(state, events);
      break;
    }

    case 'COUNTER_STACK_ITEM': {
      if (isStrict) {
        warnings.push('Spells can only be countered by card abilities or game rules in Strict mode.');
        return { state: prevState, events, warnings };
      }
      const idx = state.stack.findIndex(s => s.id === action.stackId);
      if (idx === -1) break;
      const [item] = state.stack.splice(idx, 1);
      if (item.kind === 'spell' && item.cardId && state.cards[item.cardId]) {
        executeMoveCardWithReplacement(state, state.cards[item.cardId], action.toExile ? 'exile' : 'graveyard', events);
      }
      appendLog(state, action.seatIdx, 'action', `${action.toExile ? 'Exiled' : 'Countered'} ${item.name} from The Stack.`);
      resetPriorityToActivePlayer(state);
      break;
    }

    case 'PASS_PRIORITY': {
      if (isStrict && state.priority.holderSeat !== action.seatIdx) {
        warnings.push(`Seat ${state.priority.holderSeat + 1} holds priority (not Seat ${action.seatIdx + 1}).`);
        return { state: prevState, events, warnings };
      }
      if (!state.priority.passedSeats.includes(action.seatIdx)) {
        state.priority.passedSeats.push(action.seatIdx);
      }
      const alive = getAliveSeats(state);
      const allPassed = alive.every(s => state.priority.passedSeats.includes(s));
      if (allPassed) {
        if (state.stack.length > 0) {
          resolveTopOfStackInternal(state, events);
        } else {
          if (isStrict && state.step === 'DECLARE_BLOCKERS') {
            const menaceErrs = getMenaceViolations(state);
            if (menaceErrs.length) {
              warnings.push(...menaceErrs);
              return { state: prevState, events, warnings };
            }
          }
          advanceToNextStep(state, events);
        }
      } else {
        state.priority.holderSeat = getNextAliveSeat(state, action.seatIdx);
      }
      runPostActionPipelines(state, events);
      processSmartAutoPass(state, events);
      return { state, events, warnings };
    }

    case 'TOGGLE_HOLD_PRIORITY': {
      const list = state.priority.holdPrioritySeats;
      const idx = list.indexOf(action.seatIdx);
      if (idx !== -1) {
        list.splice(idx, 1);
        appendLog(state, action.seatIdx, 'system', `${state.players[action.seatIdx]?.name || `Seat ${action.seatIdx + 1}`} disabled Hold Priority.`);
      } else {
        list.push(action.seatIdx);
        appendLog(state, action.seatIdx, 'system', `${state.players[action.seatIdx]?.name || `Seat ${action.seatIdx + 1}`} enabled Hold Priority (retains priority after casting/activating).`);
      }
      break;
    }

    case 'TOGGLE_YIELD_TURN': {
      const list = state.priority.yieldedUntilEotSeats;
      const idx = list.indexOf(action.seatIdx);
      if (idx !== -1) list.splice(idx, 1);
      else list.push(action.seatIdx);
      runPostActionPipelines(state, events);
      processSmartAutoPass(state, events);
      return { state, events, warnings };
    }

    case 'TOGGLE_YIELD_TRIGGER': {
      const cur = state.priority.yieldedTriggerKeys[action.seatIdx] || [];
      const idx = cur.indexOf(action.triggerKey);
      if (idx !== -1) cur.splice(idx, 1);
      else cur.push(action.triggerKey);
      state.priority.yieldedTriggerKeys[action.seatIdx] = cur;
      runPostActionPipelines(state, events);
      processSmartAutoPass(state, events);
      return { state, events, warnings };
    }

    case 'SET_STEP_STOP': {
      const seatStops = state.priority.stops[action.seatIdx] || {};
      const existing = seatStops[action.step] || { ownTurn: false, oppTurn: false };
      seatStops[action.step] = {
        ownTurn: action.ownTurn !== undefined ? action.ownTurn : existing.ownTurn,
        oppTurn: action.oppTurn !== undefined ? action.oppTurn : existing.oppTurn
      };
      state.priority.stops[action.seatIdx] = seatStops;
      break;
    }

    case 'ADVANCE_STEP': {
      if (isStrict) {
        if (state.stack.length > 0) {
          warnings.push(`Resolve The Stack (${state.stack.length} item(s)) before advancing steps.`);
          return { state: prevState, events, warnings };
        }
        if (state.step === 'DECLARE_BLOCKERS') {
          const menaceErrs = getMenaceViolations(state);
          if (menaceErrs.length) {
            warnings.push(...menaceErrs);
            return { state: prevState, events, warnings };
          }
        }
      }
      advanceToNextStep(state, events);
      break;
    }

    case 'PASS_TURN': {
      if (isStrict) {
        if (state.stack.length > 0) {
          warnings.push(`Resolve The Stack (${state.stack.length} item(s)) before passing the turn.`);
          return { state: prevState, events, warnings };
        }
        if (state.step === 'DECLARE_BLOCKERS') {
          const menaceErrs = getMenaceViolations(state);
          if (menaceErrs.length) {
            warnings.push(...menaceErrs);
            return { state: prevState, events, warnings };
          }
        }
      }
      enterStep(state, 'CLEANUP', events);
      runPostActionPipelines(state, events);
      // CR 514.1: If Cleanup pushed a max-hand-size discard prompt, pause in CLEANUP until resolved!
      if (state.prompts.length > 0) {
        break;
      }
      const nextSeat = getNextAliveSeat(state, state.activeSeat);
      if (shouldIncrementTurnNumber(state, nextSeat)) state.turnNumber += 1;
      state.activeSeat = nextSeat;
      enterStep(state, 'UNTAP', events);
      break;
    }

    case 'DECLARE_ATTACKER': {
      const card = state.cards[action.cardId];
      const d = state.derived.byCardId[action.cardId];
      if (!card || card.zone !== 'battlefield') break;
      const leg = checkAttackLegality(d);
      if (isStrict) {
        if (state.step !== 'DECLARE_ATTACKERS' || state.activeSeat !== action.seatIdx) {
          warnings.push(`Attackers can only be declared by the active player during Declare Attackers.`);
          return { state: prevState, events, warnings };
        }
        if (card.controllerSeat !== action.seatIdx || !d?.isCreature || !d.hasPT) {
          warnings.push(`${card.name} is not a creature you control.`);
          return { state: prevState, events, warnings };
        }
        if (card.tapped) {
          warnings.push(`${card.name} is tapped and cannot attack.`);
          return { state: prevState, events, warnings };
        }
        if (card.summoningSick && !d.keywords.includes('Haste')) {
          warnings.push(`${card.name} has summoning sickness (needs Haste to attack this turn).`);
          return { state: prevState, events, warnings };
        }
        if (!leg.legal) {
          warnings.push(...leg.warnings);
          return { state: prevState, events, warnings };
        }
      } else {
        warnings.push(...leg.warnings);
      }
      state.combat.attackers[card.id] = {
        attackerId: card.id,
        attackerSeat: action.seatIdx,
        targetKind: action.targetKind,
        targetSeat: action.targetSeat,
        targetCardId: action.targetCardId
      };
      if (!d?.keywords.includes('Vigilance')) {
        card.tapped = true;
      }
      enqueueTriggersForEvent(state, 'ATTACKS', action.seatIdx, card);
      appendLog(state, action.seatIdx, 'combat', `Declared ${card.name} attacking Seat ${action.targetSeat + 1}.`);
      break;
    }

    case 'REMOVE_ATTACKER': {
      const atkCard = state.cards[action.cardId];
      const actor = state.players[action.seatIdx];
      if (state.combat.attackers[action.cardId]) {
        delete state.combat.attackers[action.cardId];
        for (const [bId, b] of Object.entries(state.combat.blockers)) {
          if (b.attackerId === action.cardId) delete state.combat.blockers[bId];
        }
        if (atkCard) {
          appendLog(state, action.seatIdx, 'combat', `${actor?.name || 'Player'} removed ${atkCard.name} from attackers.`);
        }
      }
      break;
    }

    case 'DECLARE_BLOCKER': {
      const blk = state.cards[action.blockerId];
      const blkD = state.derived.byCardId[action.blockerId];
      const atkDecl = state.combat.attackers[action.attackerId];
      const atkD = state.derived.byCardId[action.attackerId];
      if (!blk || blk.zone !== 'battlefield' || !atkDecl) break;
      const leg = checkBlockLegality(atkD, blkD, blk.tapped);
      if (isStrict) {
        if (state.step !== 'DECLARE_BLOCKERS') {
          warnings.push(`Blockers can only be declared during Declare Blockers.`);
          return { state: prevState, events, warnings };
        }
        if (blk.controllerSeat !== action.seatIdx || !blkD?.isCreature || !blkD.hasPT) {
          warnings.push(`${blk.name} is not a creature you control.`);
          return { state: prevState, events, warnings };
        }
        if (atkDecl.targetSeat !== action.seatIdx) {
          warnings.push(`Only the defending player (Seat ${atkDecl.targetSeat + 1}) can block ${atkD?.name || 'this attacker'}.`);
          return { state: prevState, events, warnings };
        }
        if (!leg.legal) {
          warnings.push(...leg.warnings);
          return { state: prevState, events, warnings };
        }
      } else {
        warnings.push(...leg.warnings);
      }
      const existingCount = Object.values(state.combat.blockers).filter(b => b.attackerId === action.attackerId).length;
      state.combat.blockers[blk.id] = {
        blockerId: blk.id,
        blockerSeat: action.seatIdx,
        attackerId: action.attackerId,
        orderIndex: existingCount
      };
      enqueueTriggersForEvent(state, 'BLOCKS', action.seatIdx, blk);
      appendLog(state, action.seatIdx, 'combat', `Declared ${blk.name} blocking ${atkD?.name || 'attacker'}.`);
      break;
    }

    case 'REMOVE_BLOCKER': {
      const blkCard = state.cards[action.blockerId];
      const actor = state.players[action.seatIdx];
      if (state.combat.blockers[action.blockerId]) {
        delete state.combat.blockers[action.blockerId];
        if (blkCard) {
          appendLog(state, action.seatIdx, 'combat', `${actor?.name || 'Player'} removed ${blkCard.name} from blockers.`);
        }
      }
      break;
    }

    case 'RESOLVE_COMBAT_DAMAGE': {
      if (Object.keys(state.combat.attackers).length === 0 || state.combat.regularDamageDealt) {
        warnings.push('Combat damage has already been dealt this combat (or no attackers declared).');
        return { state: prevState, events, warnings };
      }
      if (!state.combat.firstStrikeDealt && combatHasFirstOrDoubleStrike(state)) {
        const fsRes = applyCombatDamageStep(state, true);
        state.combat.firstStrikeDealt = true;
        warnings.push(...fsRes.warnings);
        fsRes.logs.forEach(m => appendLog(state, state.activeSeat, 'combat', m));
        fsRes.combatDamageToPlayerEvents.forEach(ev => {
          enqueueTriggersForEvent(state, 'COMBAT_DAMAGE_PLAYER', ev.sourceSeat, state.cards[ev.sourceCardId], ev.amount, undefined, ev.targetSeat);
        });
        fsRes.lifeGainSeats.forEach(lg => enqueueTriggersForEvent(state, 'LIFE_GAINED', lg.seatIdx, undefined, lg.amount));
        fsRes.lifeLossSeats.forEach(ll => enqueueTriggersForEvent(state, 'LIFE_LOST', ll.seatIdx, undefined, ll.amount));
        // Run SBAs between First Strike and Regular Combat Damage steps (CR 510.4)!
        runPostActionPipelines(state, events);
      }

      if (!state.combat.regularDamageDealt) {
        const regRes = applyCombatDamageStep(state, false);
        state.combat.regularDamageDealt = true;
        warnings.push(...regRes.warnings);
        regRes.logs.forEach(m => appendLog(state, state.activeSeat, 'combat', m));
        regRes.combatDamageToPlayerEvents.forEach(ev => {
          enqueueTriggersForEvent(state, 'COMBAT_DAMAGE_PLAYER', ev.sourceSeat, state.cards[ev.sourceCardId], ev.amount, undefined, ev.targetSeat);
        });
        regRes.lifeGainSeats.forEach(lg => enqueueTriggersForEvent(state, 'LIFE_GAINED', lg.seatIdx, undefined, lg.amount));
        regRes.lifeLossSeats.forEach(ll => enqueueTriggersForEvent(state, 'LIFE_LOST', ll.seatIdx, undefined, ll.amount));
      }

      state.combat = { attackers: {}, blockers: {}, firstStrikeDealt: true, regularDamageDealt: true };
      break;
    }

    case 'TAP_CARD': {
      const card = state.cards[action.cardId];
      if (!card) break;
      if (isStrict && card.controllerSeat !== action.seatIdx) {
        warnings.push(`You can only tap or untap permanents you control.`);
        return { state: prevState, events, warnings };
      }
      const nextTapped = action.tapped !== undefined ? action.tapped : !card.tapped;
      if (card.tapped !== nextTapped) {
        card.tapped = nextTapped;
        const actor = state.players[action.seatIdx];
        appendLog(state, action.seatIdx, 'action', `${actor?.name || 'Player'} ${card.tapped ? 'tapped' : 'untapped'} ${card.name}.`);
      }
      break;
    }

    case 'MOVE_CARD': {
      const card = state.cards[action.cardId];
      if (!card) break;
      if (isStrict && card.controllerSeat !== action.seatIdx && card.ownerSeat !== action.seatIdx) {
        warnings.push(`You cannot move an opponent's card.`);
        return { state: prevState, events, warnings };
      }
      const fromZone = card.zone;
      const moved = executeMoveCardWithReplacement(state, card, action.toZone, events, action.position || 'top');
      if (moved) {
        const actor = state.players[action.seatIdx];
        const destLabel =
          card.zone === 'library'
            ? `library (${action.position || 'top'})`
            : card.zone === 'exile'
            ? 'exile'
            : card.zone === 'command'
            ? 'command zone'
            : card.zone;
        appendLog(state, action.seatIdx, 'action', `${actor?.name || 'Player'} moved ${card.name} from ${fromZone} to ${destLabel}.`);
      }
      break;
    }

    case 'ADJUST_LIFE': {
      const p = state.players[action.targetSeat];
      if (!p || action.delta === 0) break;
      p.life += action.delta;
      appendLog(
        state,
        action.seatIdx,
        'action',
        `${p.name} ${action.delta > 0 ? 'gained' : 'lost'} ${Math.abs(action.delta)} life (now ${p.life}).`
      );
      if (action.delta > 0) enqueueTriggersForEvent(state, 'LIFE_GAINED', action.targetSeat, undefined, action.delta);
      else if (action.delta < 0) enqueueTriggersForEvent(state, 'LIFE_LOST', action.targetSeat, undefined, Math.abs(action.delta));
      break;
    }

    case 'DEAL_DAMAGE': {
      const targetSeat = action.targetKind === 'player'
        ? (action.targetSeat ?? 0)
        : (action.targetCardId ? state.cards[action.targetCardId]?.controllerSeat ?? 0 : 0);

      const repRes = runReplacementPipeline(state, {
        kind: 'DAMAGE',
        seatIdx: targetSeat,
        cardId: action.targetCardId,
        sourceSeat: action.sourceSeat,
        amount: action.amount,
        isCommander: action.isCommander,
        appliedReplacementIds: []
      });
      repRes.logs.forEach(m => appendLog(state, action.seatIdx, 'replacement', m));
      if (repRes.prompt) {
        state.prompts.push(repRes.prompt);
        break;
      }
      const dmg = repRes.event.prevented ? 0 : (repRes.event.amount ?? action.amount);
      if (dmg <= 0) break;

      if (action.isLifelink && state.players[action.sourceSeat]) {
        const srcPlayer = state.players[action.sourceSeat];
        srcPlayer.life += dmg;
        appendLog(state, action.sourceSeat, 'action', `${srcPlayer.name} gained ${dmg} life from lifelink (now ${srcPlayer.life}).`);
        enqueueTriggersForEvent(state, 'LIFE_GAINED', action.sourceSeat, undefined, dmg);
      }

      if (action.targetKind === 'player') {
        const tgt = state.players[targetSeat];
        if (tgt) {
          if (action.isInfect) {
            tgt.counters.poison = (tgt.counters.poison || 0) + dmg;
            appendLog(state, action.sourceSeat, 'action', `Dealt ${dmg} infect damage to ${tgt.name} (poison now ${tgt.counters.poison}).`);
          } else {
            tgt.life -= dmg;
            if (action.isCommander) {
              tgt.commanderDamageTaken[action.sourceSeat] = (tgt.commanderDamageTaken[action.sourceSeat] || 0) + dmg;
            }
            enqueueTriggersForEvent(state, 'LIFE_LOST', targetSeat, undefined, dmg);
            appendLog(state, action.sourceSeat, 'action', `Dealt ${dmg} damage to ${tgt.name} (life now ${tgt.life}).`);
          }
        }
      } else if (action.targetCardId && state.cards[action.targetCardId]) {
        const tgtCard = state.cards[action.targetCardId];
        const tgtD = state.derived.byCardId[tgtCard.id];
        if (tgtD?.isPlaneswalker) {
          tgtCard.counters.Loyalty = Math.max(0, (tgtCard.counters.Loyalty ?? tgtD.loyalty) - dmg);
        } else if (action.isInfect) {
          tgtCard.counters['-1/-1'] = (tgtCard.counters['-1/-1'] || 0) + dmg;
        } else {
          tgtCard.damage += dmg;
          if (action.isDeathtouch) tgtCard.deathtouchDamageReceived = true;
        }
        appendLog(state, action.sourceSeat, 'action', `Dealt ${dmg} damage to ${tgtCard.name}.`);
      }
      break;
    }

    case 'ADD_COUNTERS': {
      const card = state.cards[action.cardId];
      if (isStrict && card && card.controllerSeat !== action.seatIdx) {
        warnings.push(`You cannot manually edit counters on an opponent's permanent.`);
        return { state: prevState, events, warnings };
      }
      executeAddCounters(state, action.seatIdx, action.cardId, action.counterType, action.amount, events);
      break;
    }

    case 'ADD_PLAYER_COUNTERS': {
      if (isStrict && action.targetSeat !== action.seatIdx) {
        warnings.push(`You cannot manually edit an opponent's counters.`);
        return { state: prevState, events, warnings };
      }
      const p = state.players[action.targetSeat];
      if (!p || action.amount === 0) break;
      const before = p.counters[action.counterType] || 0;
      const next = Math.max(0, before + action.amount);
      p.counters[action.counterType] = next;
      const delta = next - before;
      if (delta !== 0) {
        appendLog(
          state,
          action.seatIdx,
          'action',
          `${p.name} ${delta > 0 ? 'gained' : 'lost'} ${Math.abs(delta)} ${action.counterType} counter(s) (now ${next}).`
        );
      }
      break;
    }

    case 'CREATE_TOKEN': {
      executeCreateToken(
        state,
        action.seatIdx,
        {
          name: action.name,
          typeLine: action.typeLine,
          power: action.power,
          toughness: action.toughness,
          colors: action.colors,
          keywords: action.keywords,
          oracleText: action.oracleText,
          img: action.img,
          count: action.count ?? 1
        },
        events
      );
      break;
    }

    case 'ATTACH_CARD': {
      const card = state.cards[action.cardId];
      if (!card) break;
      if (isStrict && card.controllerSeat !== action.seatIdx) {
        warnings.push(`You can only attach permanents you control.`);
        return { state: prevState, events, warnings };
      }
      card.attachedTo = action.hostCardId;
      const actor = state.players[action.seatIdx];
      const host = action.hostCardId ? state.cards[action.hostCardId] : null;
      appendLog(
        state,
        action.seatIdx,
        'action',
        action.hostCardId
          ? `${actor?.name || 'Player'} attached ${card.name} to ${host?.name || 'permanent'}.`
          : `${actor?.name || 'Player'} detached ${card.name}.`
      );
      break;
    }

    case 'TRANSFORM_CARD': {
      const card = state.cards[action.cardId];
      if (isStrict && card && card.controllerSeat !== action.seatIdx) {
        warnings.push(`You can only transform permanents you control.`);
        return { state: prevState, events, warnings };
      }
      if (card && card.faces && card.faces.length > 1) {
        const oldName = card.faces[card.activeFaceIndex || 0]?.name || card.name;
        card.activeFaceIndex = (card.activeFaceIndex + 1) % card.faces.length;
        const face = card.faces[card.activeFaceIndex];
        if (face.img) card.img = face.img;
        card.dsl = undefined;
        const startLoy = parseBasePTNumber(face.loyalty);
        if (/\bplaneswalker\b/i.test(face.typeLine) && startLoy && card.counters.Loyalty === undefined) {
          card.counters.Loyalty = startLoy;
        }
        state.derived = evaluateLayers(state);
        const actor = state.players[action.seatIdx];
        appendLog(state, action.seatIdx, 'action', `${actor?.name || 'Player'} flipped ${oldName} -> ${face.name}.`);
      }
      break;
    }

    case 'ADD_MANUAL_CONTINUOUS_EFFECT': {
      state.manualContinuousEffects.push({
        ...action.effect,
        id: `man_${state.seq}_${state.nextTimestamp}`,
        auto: false,
        timestamp: state.nextTimestamp++
      });
      appendLog(state, action.seatIdx, 'system', `Added continuous effect: ${action.effect.summary}`);
      break;
    }

    case 'TOGGLE_CONTINUOUS_EFFECT': {
      const set = new Set(state.disabledEffectIds);
      if (set.has(action.effectId)) set.delete(action.effectId);
      else set.add(action.effectId);
      state.disabledEffectIds = Array.from(set);
      break;
    }

    case 'REMOVE_MANUAL_CONTINUOUS_EFFECT': {
      state.manualContinuousEffects = state.manualContinuousEffects.filter(e => e.id !== action.effectId);
      state.disabledEffectIds = state.disabledEffectIds.filter(id => id !== action.effectId);
      break;
    }

    case 'RESOLVE_PROMPT': {
      const pIdx = state.prompts.findIndex(p => p.id === action.promptId);
      if (pIdx === -1) break;
      const candidate = state.prompts[pIdx];
      if (isStrict && 'seatIdx' in candidate && candidate.seatIdx !== action.seatIdx) {
        warnings.push(`Only Seat ${candidate.seatIdx + 1} can resolve this prompt.`);
        return { state: prevState, events, warnings };
      }
      const [prompt] = state.prompts.splice(pIdx, 1);

      if (prompt.kind === 'LEGEND_RULE') {
        const keepId = prompt.cardIds.includes(action.choice) ? action.choice : prompt.cardIds[0];
        for (const cid of prompt.cardIds) {
          if (cid === keepId) continue;
          const dupCard = state.cards[cid];
          if (dupCard && dupCard.zone === 'battlefield') {
            executeMoveCardWithReplacement(state, dupCard, 'graveyard', events);
          }
        }
        appendLog(state, prompt.seatIdx, 'sba', `Legend Rule resolved: kept ${state.cards[keepId]?.name || keepId}.`);
      } else if (prompt.kind === 'TUTOR_LIBRARY') {
        const player = state.players[prompt.seatIdx];
        if (player) {
          if (action.choice !== 'DECLINE' && prompt.cardIds.includes(action.choice) && state.cards[action.choice]) {
            const found = state.cards[action.choice];
            executeMoveCardWithReplacement(state, found, prompt.destination, events);
            if (prompt.destination === 'battlefield' && prompt.tapped) {
              found.tapped = true;
            }
            if (prompt.destination === 'battlefield' && prompt.attacking) {
              const defSeat =
                Object.values(state.combat.attackers)[0]?.targetSeat ??
                state.players.find(p => p.seatIdx !== prompt.seatIdx && !p.lost)?.seatIdx ??
                0;
              state.combat.attackers[found.id] = {
                attackerId: found.id,
                attackerSeat: prompt.seatIdx,
                targetKind: 'player',
                targetSeat: defSeat
              };
            }
            if (prompt.destination === 'battlefield' && prompt.grantKeywordsEot?.length) {
              state.manualContinuousEffects.push({
                id: `lookkw_${state.seq}_${state.nextTimestamp}`,
                subId: 'look_grant_kw',
                auto: false,
                enabled: true,
                sourceName: prompt.sourceName,
                sourceSeat: prompt.seatIdx,
                targetCardId: found.id,
                layer: 6,
                scope: 'specific_card',
                addKeywords: prompt.grantKeywordsEot,
                duration: 'eot',
                summary: `${prompt.sourceName}: ${prompt.grantKeywordsEot.join(', ')} EOT`,
                timestamp: state.nextTimestamp++
              });
            }
            appendLog(
              state,
              prompt.seatIdx,
              'action',
              `${player.name} put ${found.name} onto ${prompt.destination}${prompt.attacking ? ' tapped and attacking' : ''}${prompt.grantKeywordsEot?.length ? ` (${prompt.grantKeywordsEot.join(', ')} EOT)` : ''}.`
            );
          } else {
            appendLog(state, prompt.seatIdx, 'action', `${player.name} failed to find / declined tutor (${prompt.sourceName}).`);
          }
          if (prompt.sourceTopCardIds && prompt.sourceTopCardIds.length > 0) {
            // LOOK_TOP_PICK: put the remaining unpicked looked-at cards on the bottom of library (no shuffle!)
            const pickedId = action.choice !== 'DECLINE' && prompt.cardIds.includes(action.choice) ? action.choice : null;
            for (const cid of prompt.sourceTopCardIds) {
              if (cid === pickedId) continue;
              const idx = player.zones.library.indexOf(cid);
              if (idx !== -1) {
                player.zones.library.splice(idx, 1);
                player.zones.library.unshift(cid);
              }
            }
          } else {
            // Deterministic shuffle after searching library!
            const shuffled = deterministicShuffle(player.zones.library, state.rngSeed);
            player.zones.library = shuffled.items;
            state.rngSeed = shuffled.seed;
          }
        }
      } else if (prompt.kind === 'MAY_TRIGGER') {
        const actor = state.players[prompt.seatIdx];
        if (action.choice === 'YES') {
          const stackBefore = state.stack.length;
          executeTriggerBodyInternal(state, prompt.stackItem, events);
          appendLog(state, prompt.seatIdx, 'trigger', `${actor?.name || 'Player'} chose YES for ${prompt.sourceName}.`);
          if (state.stack.length > stackBefore) {
            resetPriorityToActivePlayer(state);
          }
        } else {
          appendLog(state, prompt.seatIdx, 'trigger', `${actor?.name || 'Player'} declined ${prompt.sourceName}.`);
        }
      } else if (prompt.kind === 'COMMANDER_ZONE_CHOICE') {
        const card = state.cards[prompt.cardId];
        const owner = state.players[prompt.seatIdx];
        if (action.choice === 'COMMAND' && card && owner && card.zone === prompt.fromZone) {
          removeCardFromCurrentZone(state, card);
          card.zone = 'command';
          card.tapped = false;
          card.damage = 0;
          card.deathtouchDamageReceived = false;
          card.counters = {};
          card.attachedTo = null;
          owner.zones.command.push(card.id);
          appendLog(state, prompt.seatIdx, 'action', `${card.name} returned to Command Zone (CR 903.9a).`);
        } else {
          appendLog(state, prompt.seatIdx, 'action', `${prompt.cardName} remained in ${prompt.fromZone}.`);
        }
      } else if (prompt.kind === 'READ_AHEAD_CHOICE') {
        const card = state.cards[prompt.cardId];
        const actor = state.players[prompt.seatIdx];
        if (card && card.zone === 'battlefield') {
          const parsedCh = parseInt(action.choice, 10);
          const chosen = Number.isFinite(parsedCh) ? Math.max(1, Math.min(prompt.maxChapter, parsedCh)) : 1;
          card.readAheadEnteredTurn = state.turnNumber;
          card.readAheadChapterChosen = chosen;
          appendLog(state, prompt.seatIdx, 'action', `${actor?.name || 'Player'} chose Read ahead Chapter ${chosen} for ${prompt.cardName}.`);
          executeAddCounters(state, prompt.seatIdx, card.id, 'Lore', chosen, events);
        }
      } else if (prompt.kind === 'SHOCKLAND_CHOICE') {
        const card = state.cards[prompt.cardId];
        const actor = state.players[prompt.seatIdx];
        if (action.choice === 'PAY_2' && actor && actor.life >= 2) {
          actor.life -= 2;
          enqueueTriggersForEvent(state, 'LIFE_LOST', prompt.seatIdx, undefined, 2);
          if (card && card.zone === 'battlefield') card.tapped = false;
          appendLog(state, prompt.seatIdx, 'action', `${actor.name} paid 2 life — ${prompt.cardName} entered untapped.`);
        } else {
          if (card && card.zone === 'battlefield') card.tapped = true;
          appendLog(state, prompt.seatIdx, 'action', `${prompt.cardName} entered tapped.`);
        }
      } else if (prompt.kind === 'WARD_PAYMENT') {
        const payer = state.players[prompt.seatIdx];
        const stIdx = state.stack.findIndex(s => s.id === prompt.targetStackId);
        let paid = false;
        if (action.choice === 'PAY' && payer) {
          if (prompt.wardCost.mana) {
            const parsed = parseManaCost(prompt.wardCost.mana);
            const costCtx = { kind: 'COST_PAYMENT' as const };
            const tapChoices = computeAutoTapChoices(state, prompt.seatIdx, parsed, costCtx);
            if (tapChoices !== null) {
              for (const ch of tapChoices) {
                const sc = state.cards[ch.cardId];
                if (sc) {
                  sc.tapped = true;
                  depositProducedMana(payer, ch.produced, sc.name, ch.manaRestriction);
                  if (ch.lifeCost && ch.lifeCost > 0) {
                    payer.life -= ch.lifeCost;
                    enqueueTriggersForEvent(state, 'LIFE_LOST', prompt.seatIdx, undefined, ch.lifeCost);
                  }
                  if (ch.selfDamage && ch.selfDamage > 0) {
                    applyNonCombatDamageInternal(state, prompt.seatIdx, 'player', prompt.seatIdx, undefined, ch.selfDamage, events, sc);
                  }
                }
              }
              const paidRes = payManaCostForContext(payer.manaPool, payer.restrictedMana, parsed, costCtx);
              if (paidRes) {
                payer.manaPool = paidRes.nextPool;
                payer.restrictedMana = paidRes.nextRestrictedMana;
                paid = true;
              }
            }
          } else if (prompt.wardCost.life !== undefined) {
            if (payer.life >= prompt.wardCost.life) {
              payer.life -= prompt.wardCost.life;
              enqueueTriggersForEvent(state, 'LIFE_LOST', prompt.seatIdx, undefined, prompt.wardCost.life);
              paid = true;
            }
          }
        }
        if (paid) {
          appendLog(state, prompt.seatIdx, 'action', `${payer?.name || 'Player'} paid Ward (${prompt.wardCost.label}) — ${prompt.targetStackName} stays on The Stack.`);
        } else if (stIdx !== -1) {
          const [countered] = state.stack.splice(stIdx, 1);
          if (countered.kind === 'spell' && countered.cardId && state.cards[countered.cardId]) {
            executeMoveCardWithReplacement(state, state.cards[countered.cardId], 'graveyard', events);
          }
          appendLog(state, prompt.seatIdx, 'action', `${prompt.targetStackName} was countered by Ward (${prompt.wardCost.label})!`);
        }
      } else if (prompt.kind === 'PAY_OR_SACRIFICE') {
        const payer = state.players[prompt.seatIdx];
        const srcCard = state.cards[prompt.sourceCardId];
        let paid = false;
        if (action.choice === 'PAY' && payer && srcCard && srcCard.zone === 'battlefield') {
          const needEnergy = prompt.cost.energyCost || 0;
          const needLife = prompt.cost.lifeCost || 0;
          const parsedMana = prompt.cost.manaCost ? parseManaCost(prompt.cost.manaCost) : null;
          const canAffordEnergy = (payer.counters.energy || 0) >= needEnergy;
          const canAffordLife = payer.life >= needLife;
          const costCtx = { kind: 'COST_PAYMENT' as const };
          const tapChoices = parsedMana ? computeAutoTapChoices(state, prompt.seatIdx, parsedMana, costCtx) : [];
          if (canAffordEnergy && canAffordLife && tapChoices !== null) {
            if (needEnergy > 0) {
              payer.counters.energy = (payer.counters.energy || 0) - needEnergy;
            }
            if (needLife > 0) {
              payer.life -= needLife;
              enqueueTriggersForEvent(state, 'LIFE_LOST', prompt.seatIdx, undefined, needLife);
            }
            if (parsedMana && tapChoices.length > 0) {
              for (const ch of tapChoices) {
                const sc = state.cards[ch.cardId];
                if (sc) {
                  sc.tapped = true;
                  depositProducedMana(payer, ch.produced, sc.name, ch.manaRestriction);
                  if (ch.lifeCost && ch.lifeCost > 0) {
                    payer.life -= ch.lifeCost;
                    enqueueTriggersForEvent(state, 'LIFE_LOST', prompt.seatIdx, undefined, ch.lifeCost);
                  }
                  if (ch.selfDamage && ch.selfDamage > 0) {
                    applyNonCombatDamageInternal(state, prompt.seatIdx, 'player', prompt.seatIdx, undefined, ch.selfDamage, events, sc);
                  }
                }
              }
            }
            if (parsedMana) {
              const paidRes = payManaCostForContext(payer.manaPool, payer.restrictedMana, parsedMana, costCtx);
              if (paidRes) {
                payer.manaPool = paidRes.nextPool;
                payer.restrictedMana = paidRes.nextRestrictedMana;
                paid = true;
              }
            } else {
              paid = true;
            }
          }
        }
        if (paid) {
          appendLog(state, prompt.seatIdx, 'action', `${payer?.name || 'Player'} paid ${prompt.cost.label} to keep ${prompt.sourceName}.`);
        } else if (srcCard && srcCard.zone === 'battlefield') {
          executeMoveCardWithReplacement(state, srcCard, 'graveyard', events);
          appendLog(state, prompt.seatIdx, 'action', `${payer?.name || 'Player'} did not pay ${prompt.cost.label} and sacrificed ${prompt.sourceName}.`);
        }
      } else if (prompt.kind === 'REPLACEMENT_CHOICE') {
        const ev = prompt.eventPayload;
        if (ev.kind === 'ADD_COUNTERS' && ev.cardId && ev.counterType && ev.amount !== undefined) {
          executeAddCounters(state, ev.seatIdx, ev.cardId, ev.counterType, ev.amount, events, action.choice);
        } else if (ev.kind === 'CREATE_TOKEN' && ev.tokenName && ev.amount !== undefined) {
          executeCreateToken(
            state,
            ev.seatIdx,
            { name: ev.tokenName, typeLine: 'Token', count: ev.amount },
            events,
            action.choice
          );
        } else if (ev.kind === 'DRAW' && ev.amount !== undefined) {
          executeDrawCard(state, ev.seatIdx, ev.amount, events, action.choice);
        } else if (ev.kind === 'ZONE_CHANGE' && ev.cardId && ev.toZone && state.cards[ev.cardId]) {
          executeMoveCardWithReplacement(state, state.cards[ev.cardId], ev.toZone, events, 'top', action.choice);
        }
      } else if (prompt.kind === 'PAY_ENERGY_CHOICE') {
        const p = state.players[prompt.seatIdx];
        const availE = p?.counters.energy || 0;
        const parsed = Number.parseInt(String(action.choice || '0'), 10);
        const payE = Number.isFinite(parsed) ? Math.max(0, Math.min(availE, prompt.maxEnergy, parsed)) : 0;
        if (p && payE > 0) {
          p.counters.energy = availE - payE;
          const tc = state.cards[prompt.targetCardId];
          const srcCard = prompt.sourceCardId ? state.cards[prompt.sourceCardId] : undefined;
          appendLog(state, prompt.seatIdx, 'action', `${p.name} paid ${payE} {E} (${p.counters.energy} remaining) for ${prompt.sourceName}.`);
          if (tc && tc.zone === 'battlefield') {
            applyNonCombatDamageInternal(state, prompt.seatIdx, 'card', tc.controllerSeat, tc.id, payE, events, srcCard);
          }
        } else if (p) {
          appendLog(state, prompt.seatIdx, 'action', `${p.name} chose to pay 0 {E} for ${prompt.sourceName}.`);
        }
      } else if (prompt.kind === 'BOUNCE_OWN_CHOICE') {
        const chosenId = String(action.choice || '');
        const tc = prompt.cardIds.includes(chosenId) ? state.cards[chosenId] : undefined;
        if (tc && tc.zone === 'battlefield') {
          executeMoveCardWithReplacement(state, tc, 'hand', events);
          appendLog(state, prompt.seatIdx, 'action', `${prompt.sourceName} returned ${tc.name} to its owner's hand.`);
        }
      } else if (prompt.kind === 'CHOOSE_TARGET_DAMAGE') {
        const rawChoice = String(action.choice || '');
        const srcCard = prompt.sourceCardId ? state.cards[prompt.sourceCardId] : undefined;
        const srcFace = srcCard?.faces?.[srcCard.activeFaceIndex || 0];
        let chosenTarget: import('./types/index.js').TargetRef | null = null;
        if (rawChoice.startsWith('player:')) {
          const tgtSeat = Number.parseInt(rawChoice.slice('player:'.length), 10);
          if (Number.isFinite(tgtSeat) && state.players[tgtSeat] && !state.players[tgtSeat].lost) {
            chosenTarget = {
              kind: 'player',
              seatIdx: tgtSeat,
              label: state.players[tgtSeat].name
            };
          }
        } else if (rawChoice.startsWith('card:')) {
          const cid = rawChoice.slice('card:'.length);
          const tc = state.cards[cid];
          if (tc && tc.zone === 'battlefield') {
            chosenTarget = {
              kind: 'card',
              id: tc.id,
              seatIdx: tc.controllerSeat,
              label: state.derived.byCardId[tc.id]?.name || tc.name
            };
          }
        }
        // CR 603.12 / 603.4 / 608.2h / 117.3: Push reflexive triggered ability onto The Stack targeting `chosenTarget`
        // preserving `amountExpr` and `conditionOtherColorPermanent` so both are re-evaluated on resolution,
        // and pass priority so opponents can respond before damage resolves!
        if (chosenTarget) {
          const liveAmt = prompt.amountExpr
            ? evaluateAmountExpr(state, prompt.seatIdx, prompt.amountExpr, prompt.amount)
            : prompt.amount;
          const reflexiveItem = {
            id: `ref_dmg_${state.seq}_${state.nextTimestamp++}`,
            kind: 'trigger' as const,
            name: `${srcFace?.name || prompt.sourceName} (reflexive trigger)`,
            img: srcFace?.img || srcCard?.img || '',
            controllerSeat: prompt.seatIdx,
            ownerSeat: prompt.seatIdx,
            sourceCardId: srcCard?.id,
            oracleText: prompt.amountExpr === 'creatures_you_control'
              ? `Deal damage equal to the number of creatures you control (currently ${liveAmt}) to ${chosenTarget.label}.`
              : `Deal ${liveAmt} damage to ${chosenTarget.label}.`,
            optional: false,
            targets: [chosenTarget],
            targetRequirement: prompt.targetRequirement,
            abilityEffects: [
              {
                kind: 'DEAL_DAMAGE' as const,
                target: prompt.targetRequirement,
                amount: prompt.amountExpr ? 0 : prompt.amount,
                ...(prompt.amountExpr ? { amountExpr: prompt.amountExpr } : {}),
                ...(prompt.conditionOtherColorPermanent ? { conditionOtherColorPermanent: prompt.conditionOtherColorPermanent } : {})
              }
            ],
            quickEffects: []
          };
          state.stack.push(reflexiveItem);
          enqueueWardTriggersForTargets(state, reflexiveItem, [chosenTarget]);
          appendLog(state, prompt.seatIdx, 'trigger', `${reflexiveItem.name} put on The Stack targeting ${chosenTarget.label} (${liveAmt} damage).`);
          if (applyPostStackPriority(state, prompt.seatIdx, false, events)) {
            return { state, events, warnings };
          }
        }
      } else if (prompt.kind === 'KEEP_PER_TYPE_CHOICE') {
        const chosenList = Array.from(
          new Set(
            String(action.choice || '')
              .split(',')
              .map(s => s.trim())
              .filter(cid => cid && prompt.allNonlandIds.includes(cid))
          )
        );
        // Exact 4-bucket bipartite matching so multi-type permanents (e.g. Artifact Creature + Artifact)
        // never fail due to greedy bucket assignment order!
        const allowedBuckets = [prompt.artifactIds, prompt.creatureIds, prompt.enchantmentIds, prompt.planeswalkerIds];
        const bestMatch: string[] = [];
        const matchBuckets = (idx: number, usedMask: number, picked: string[]) => {
          if (picked.length > bestMatch.length) {
            bestMatch.length = 0;
            bestMatch.push(...picked);
          }
          if (idx >= chosenList.length || bestMatch.length === 4 || bestMatch.length === chosenList.length) return;
          const cid = chosenList[idx];
          for (let b = 0; b < allowedBuckets.length; b++) {
            if ((usedMask & (1 << b)) === 0 && allowedBuckets[b].includes(cid)) {
              picked.push(cid);
              matchBuckets(idx + 1, usedMask | (1 << b), picked);
              picked.pop();
            }
          }
          matchBuckets(idx + 1, usedMask, picked);
        };
        matchBuckets(0, 0, []);
        const keepSet = new Set<string>(bestMatch);
        const p = state.players[prompt.seatIdx];
        const sacBatchDedup = new Set<string>();
        const sacrificed: string[] = [];
        for (const cid of prompt.allNonlandIds) {
          if (keepSet.has(cid)) continue;
          const c = state.cards[cid];
          if (c && c.zone === 'battlefield') {
            sacrificed.push(state.derived.byCardId[cid]?.name || c.name);
            executeMoveCardWithReplacement(state, c, 'graveyard', events, 'top', undefined, sacBatchDedup);
          }
        }
        appendLog(
          state,
          prompt.seatIdx,
          'action',
          sacrificed.length > 0
            ? `${p?.name || 'Player'} kept ${keepSet.size} nonland permanent(s) and sacrificed ${sacrificed.join(', ')} (${prompt.sourceName}).`
            : `${p?.name || 'Player'} kept ${keepSet.size} nonland permanent(s) (${prompt.sourceName}).`
        );
      } else if (prompt.kind === 'CHOOSE_MANA_COLOR') {
        if (action.choice === 'CANCEL') {
          break;
        }
        const chosen = action.choice as ManaType;
        if (!prompt.allowedColors.includes(chosen)) {
          warnings.push(
            `Illegal mana choice {${action.choice}} for ${prompt.cardName}; legal choices are ${prompt.allowedColors.map(c => `{${c}}`).join(', ')} (Colorless is not a color).`
          );
          return { state: prevState, events, warnings };
        }
        const player = state.players[prompt.seatIdx];
        const card = state.cards[prompt.cardId];
        if (!player || !card || card.zone !== 'battlefield' || card.controllerSeat !== prompt.seatIdx) {
          warnings.push(`${prompt.cardName} is no longer on the battlefield under your control.`);
          break;
        }
        const dsl = compileCardDSL(card);
        const matchedAb =
          prompt.abilityIdx !== undefined
            ? dsl.activatedAbilities.find(a => a.actIdx === prompt.abilityIdx)
            : dsl.activatedAbilities.find(
                a =>
                  a.isManaAbility &&
                  !a.sacSelf &&
                  getAllowedColorsForManaAbility(state, prompt.seatIdx, a).includes(chosen)
              );
        const tapCost = matchedAb ? matchedAb.tapCost : Boolean(prompt.tapCost);
        const sacSelf = matchedAb ? matchedAb.sacSelf : Boolean(prompt.sacSelf);
        const lifeCost = matchedAb ? (matchedAb.lifeCost || 0) : (prompt.lifeCost || 0);
        const selfDamage = matchedAb ? (matchedAb.selfDamage || 0) : (prompt.selfDamage || 0);
        const amount = matchedAb?.manaAmount || prompt.amount || 1;
        if (tapCost && card.tapped) {
          warnings.push(`${prompt.cardName} is already tapped.`);
          break;
        }
        if (tapCost) card.tapped = true;
        if (lifeCost > 0) {
          player.life -= lifeCost;
          enqueueTriggersForEvent(state, 'LIFE_LOST', prompt.seatIdx, undefined, lifeCost);
        }
        if (selfDamage > 0) {
          applyNonCombatDamageInternal(state, prompt.seatIdx, 'player', prompt.seatIdx, undefined, selfDamage, events, card);
        }
        if (sacSelf) {
          executeMoveCardWithReplacement(state, card, 'graveyard', events);
        }
        depositProducedMana(player, Array(amount).fill(chosen), prompt.cardName, matchedAb?.manaRestriction);
        appendLog(
          state,
          prompt.seatIdx,
          'action',
          `${player.name} ${sacSelf ? 'sacrificed' : 'tapped'} ${prompt.cardName} for ${Array(amount).fill(`{${chosen}}`).join('')}${matchedAb?.manaRestriction ? ` [${matchedAb.manaRestriction.label}]` : ''}${lifeCost ? ` (paid ${lifeCost} life -> ${player.life})` : ''}.`
        );
      }
      break;
    }

    case 'SET_RULES_MODE': {
      state.rulesMode = action.mode;
      appendLog(state, action.seatIdx, 'system', `Rules enforcement mode set to ${action.mode}.`);
      break;
    }

    case 'CONCEDE': {
      if (state.match.status === 'COMPLETE') break;
      const player = state.players[action.seatIdx];
      if (!player) break;

      if (action.scope === 'match') {
        const other = state.players.find(p => p.seatIdx !== action.seatIdx && !p.lost) || state.players.find(p => p.seatIdx !== action.seatIdx);
        player.lost = true;
        player.lostReason = 'Conceded the match';
        if (state.match.status === 'IN_GAME') {
          state.winnerSeat = other ? other.seatIdx : null;
          state.match.results.push({
            gameNumber: state.match.gameNumber,
            winnerSeat: state.winnerSeat,
            isDraw: false,
            reason: `${player.name} conceded the match`,
            startingSeat: state.match.startingSeat,
            turns: state.turnNumber
          });
        }
        if (other) {
          state.match.wins[other.seatIdx] = Math.max(state.match.wins[other.seatIdx] || 0, state.match.winsNeeded);
        }
        state.match.status = 'COMPLETE';
        state.match.matchWinnerSeat = other ? other.seatIdx : null;
        state.match.matchIsDraw = false;
        state.match.drawOffer = null;
        state.prompts = [];
        appendLog(state, action.seatIdx, 'system', `${player.name} conceded the match (${formatMatchScore(state)}).`);
        events.push({ type: 'MATCH_ENDED', detail: { matchWinnerSeat: state.match.matchWinnerSeat, matchIsDraw: false } });
      } else {
        if (state.match.status !== 'IN_GAME' || player.lost) break;
        player.lost = true;
        player.lostReason = 'Conceded the game';
        appendLog(state, action.seatIdx, 'system', `${player.name} conceded Game ${state.match.gameNumber}.`);
      }
      break;
    }

    case 'OFFER_DRAW': {
      if (state.match.status === 'COMPLETE') break;
      const player = state.players[action.seatIdx];
      if (!player) break;
      if (action.scope === 'game' && state.match.status !== 'IN_GAME') {
        warnings.push('No game in progress — offer a Match Draw instead.');
        return { state: prevState, events, warnings };
      }
      const requiredSeats =
        state.match.status === 'IN_GAME'
          ? state.players.filter(p => !p.lost).map(p => p.seatIdx)
          : state.players.map(p => p.seatIdx);

      state.match.drawOffer = {
        fromSeat: action.seatIdx,
        scope: action.scope,
        acceptedSeats: [action.seatIdx]
      };
      appendLog(state, action.seatIdx, 'system', `${player.name} offered an intentional ${action.scope} draw.`);

      // If solitaire / all required seats already accepted, finalize immediately
      if (requiredSeats.every(s => state.match.drawOffer!.acceptedSeats.includes(s))) {
        state.match.drawOffer = null;
        if (action.scope === 'match') {
          if (state.match.status === 'IN_GAME') {
            state.gameIsDraw = true;
            state.winnerSeat = null;
            state.match.draws += 1;
            state.match.results.push({
              gameNumber: state.match.gameNumber,
              winnerSeat: null,
              isDraw: true,
              reason: 'Intentional match draw',
              startingSeat: state.match.startingSeat,
              turns: state.turnNumber
            });
          }
          state.match.status = 'COMPLETE';
          state.match.matchWinnerSeat = null;
          state.match.matchIsDraw = true;
          state.prompts = [];
          appendLog(state, null, 'system', `Match ended in an intentional draw.`);
          events.push({ type: 'MATCH_ENDED', detail: { matchWinnerSeat: null, matchIsDraw: true } });
        } else {
          state.gameIsDraw = true;
          state.winnerSeat = null;
          recordGameOutcomeIfNeeded(state, events, 'Intentional game draw');
        }
      }
      break;
    }

    case 'RESPOND_DRAW': {
      const offer = state.match.drawOffer;
      const player = state.players[action.seatIdx];
      if (!offer || !player) break;
      if (!action.accept) {
        state.match.drawOffer = null;
        appendLog(state, action.seatIdx, 'system', `${player.name} declined the ${offer.scope} draw offer.`);
        break;
      }
      if (!offer.acceptedSeats.includes(action.seatIdx)) {
        offer.acceptedSeats.push(action.seatIdx);
      }
      const requiredSeats =
        state.match.status === 'IN_GAME'
          ? state.players.filter(p => !p.lost).map(p => p.seatIdx)
          : state.players.map(p => p.seatIdx);

      if (requiredSeats.every(s => offer.acceptedSeats.includes(s))) {
        const scope = offer.scope;
        state.match.drawOffer = null;
        if (scope === 'match') {
          if (state.match.status === 'IN_GAME') {
            state.gameIsDraw = true;
            state.winnerSeat = null;
            state.match.draws += 1;
            state.match.results.push({
              gameNumber: state.match.gameNumber,
              winnerSeat: null,
              isDraw: true,
              reason: 'Intentional match draw',
              startingSeat: state.match.startingSeat,
              turns: state.turnNumber
            });
          }
          state.match.status = 'COMPLETE';
          state.match.matchWinnerSeat = null;
          state.match.matchIsDraw = true;
          state.prompts = [];
          appendLog(state, null, 'system', `Match ended in an intentional draw (${formatMatchScore(state)}).`);
          events.push({ type: 'MATCH_ENDED', detail: { matchWinnerSeat: null, matchIsDraw: true } });
        } else {
          state.gameIsDraw = true;
          state.winnerSeat = null;
          recordGameOutcomeIfNeeded(state, events, 'Intentional game draw');
        }
      }
      break;
    }

    case 'CHOOSE_PLAY_DRAW': {
      if (state.match.status !== 'BETWEEN_GAMES') {
        warnings.push('Play/Draw can only be chosen between games.');
        return { state: prevState, events, warnings };
      }
      if (isStrict && state.match.playDrawChooserSeat !== null && state.match.playDrawChooserSeat !== action.seatIdx) {
        warnings.push(`Waiting on Seat ${state.match.playDrawChooserSeat + 1} to choose Play or Draw.`);
        return { state: prevState, events, warnings };
      }
      const otherSeat = state.players.find(p => p.seatIdx !== action.seatIdx)?.seatIdx ?? 0;
      const nextStartingSeat = action.play ? action.seatIdx : otherSeat;
      startNextMatchGame(state, nextStartingSeat, events);
      break;
    }

    case 'INSPECT_ZONE': {
      const actor = state.players[action.seatIdx];
      const target = state.players[action.targetSeat];
      if (!actor || !target) return { state: prevState, events, warnings };
      if (isStrict && (action.zone === 'library' || action.zone === 'hand')) {
        warnings.push('Cannot inspect hidden zones in Strict mode.');
        return { state: prevState, events, warnings };
      }
      const count = target.zones[action.zone]?.length ?? 0;
      const zoneLabel =
        action.zone === 'exile'
          ? 'exile zone'
          : action.zone === 'command'
          ? 'command zone'
          : action.zone;
      const msg =
        action.seatIdx === action.targetSeat
          ? `${actor.name} searched their ${zoneLabel} (${count} card${count === 1 ? '' : 's'}).`
          : `${actor.name} searched ${target.name}'s ${zoneLabel} (${count} card${count === 1 ? '' : 's'}).`;
      appendLog(state, action.seatIdx, 'action', msg);
      events.push({ type: 'ZONE_INSPECTED', detail: { seatIdx: action.seatIdx, targetSeat: action.targetSeat, zone: action.zone } });
      return { state, events, warnings };
    }

    case 'START_MATCH': {
      if (state.match.status !== 'PRE_GAME') {
        warnings.push('Match has already started.');
        return { state: prevState, events, warnings };
      }
      const missingSeats = state.players.filter(
        p => p.zones.library.length + p.zones.command.length + p.zones.hand.length === 0
      );
      if (missingSeats.length > 0) {
        warnings.push(
          `Load decks for all players before starting the match (waiting on: ${missingSeats.map(p => p.name).join(', ')}).`
        );
        return { state: prevState, events, warnings };
      }

      // Deterministic random coin flip / die roll to select starting player!
      const [nextSeed, roll] = nextRandom(state.rngSeed);
      state.rngSeed = nextSeed;
      const startingSeat = Math.floor(roll * state.players.length);

      state.match.status = 'IN_GAME';
      state.match.startingSeat = startingSeat;
      state.activeSeat = startingSeat;
      state.priority.holderSeat = startingSeat;
      state.priority.passedSeats = [];
      state.turnNumber = 1;
      state.step = 'MAIN_1';
      state.prompts = [];

      const rules = FORMAT_RULES[state.format];
      for (const p of state.players) {
        // Ensure any cards in hand are returned to library before shuffling & dealing fresh 7
        for (const cid of [...p.zones.hand]) {
          const c = state.cards[cid];
          if (c) {
            c.zone = 'library';
            p.zones.library.push(cid);
          }
        }
        p.zones.hand = [];
        p.mulligansTaken = 0;
        p.openingHandKept = false;

        if (p.zones.library.length > 0) {
          const shuffled = deterministicShuffle(p.zones.library, state.rngSeed);
          p.zones.library = shuffled.items;
          state.rngSeed = shuffled.seed;

          const drawCount = Math.min(7, p.zones.library.length);
          for (let i = 0; i < drawCount; i++) {
            const cid = p.zones.library.pop();
            if (cid && state.cards[cid]) {
              state.cards[cid].zone = 'hand';
              p.zones.hand.push(cid);
            }
          }
          state.prompts.push({
            id: `mull_g1_${state.seq}_${p.seatIdx}`,
            kind: 'MULLIGAN_DECISION',
            seatIdx: p.seatIdx,
            mulligansTaken: 0,
            freeMulligans: rules.freeMulligans,
            cardsToBottom: 0,
            phase: 'decide'
          });
        }
      }

      const starterName = state.players[startingSeat]?.name || `Seat ${startingSeat + 1}`;
      appendLog(
        state,
        startingSeat,
        'system',
        `🎲 Coin flip: ${starterName} goes first! Opening hands (7) dealt to all players.`
      );
      events.push({ type: 'MATCH_STARTED', detail: { startingSeat } });
      break;
    }

    case 'SPAWN_SANDBOX_CARD': {
      const targetPlayer = state.players[action.targetSeat];
      if (!targetPlayer) break;
      const id = `sbx_${state.seq}_${state.nextTimestamp}`;
      const card = makeCardObject(id, action.targetSeat, action.zone, state.nextTimestamp++, action.card);
      state.cards[id] = card;
      if (action.zone !== 'stack') {
        targetPlayer.zones[action.zone].push(id);
      }
      appendLog(state, action.seatIdx, 'system', `Sandbox spawned ${card.name} into Seat ${action.targetSeat + 1} ${action.zone}.`);
      break;
    }

    case 'CHAT_MESSAGE': {
      const p = state.players[action.seatIdx];
      appendLog(state, action.seatIdx, 'chat', `${p?.name || 'Seat'}: ${action.text}`);
      break;
    }

    case 'REQUEST_ROLLBACK': {
      const alive = getAliveSeats(state);
      state.prompts.push({
        id: `rb_${state.seq}_${action.seatIdx}`,
        kind: 'ROLLBACK_VOTE',
        requesterSeat: action.seatIdx,
        targetSeq: action.targetSeq,
        reason: action.reason || 'Requested rollback',
        approvals: [action.seatIdx],
        requiredSeats: alive
      });
      appendLog(state, action.seatIdx, 'system', `Seat ${action.seatIdx + 1} requested rollback to seq #${action.targetSeq}.`);
      break;
    }

    case 'VOTE_ROLLBACK': {
      const pIdx = state.prompts.findIndex(p => p.id === action.promptId && p.kind === 'ROLLBACK_VOTE');
      if (pIdx === -1) break;
      const prompt = state.prompts[pIdx];
      if (prompt.kind !== 'ROLLBACK_VOTE') break;
      if (!action.approve) {
        state.prompts.splice(pIdx, 1);
        appendLog(state, action.seatIdx, 'system', `Seat ${action.seatIdx + 1} declined the rollback request.`);
      } else {
        if (!prompt.approvals.includes(action.seatIdx)) prompt.approvals.push(action.seatIdx);
        if (prompt.requiredSeats.every(s => prompt.approvals.includes(s))) {
          state.prompts.splice(pIdx, 1);
          events.push({ type: 'ROLLBACK_APPROVED', detail: { targetSeq: prompt.targetSeq } });
        }
      }
      break;
    }
  }

  // Always finish with Pipeline 2 (Layers) + Pipeline 3 (Iterative SBA Loop)
  runPostActionPipelines(state, events);

  return { state, events, warnings };
}
