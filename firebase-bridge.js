import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js';
import { getDatabase, ref, set, onValue, onDisconnect } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-database.js';

// ============================================================================
// 1. Firebase Configuration & Shared Format / Zone Constants
// ============================================================================
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyD7n9oSkXHWRHBfJsGU28I-Uzpm-oqscdA",
  authDomain: "mtg-tabletop-simulator.firebaseapp.com",
  databaseURL: "https://mtg-tabletop-simulator-default-rtdb.firebaseio.com",
  projectId: "mtg-tabletop-simulator",
  storageBucket: "mtg-tabletop-simulator.firebasestorage.app",
  messagingSenderId: "347882946012",
  appId: "1:347882946012:web:f4debcd538c7bdfeab2319",
  measurementId: "G-E749H3P3LE"
};

export const FIREBASE_FORMAT_RULES = {
  EDH4: { id: 'EDH4', maxSeats: 4, startingLife: 40, hasCommander: true, hasSideboard: false },
  CALI: { id: 'CALI', maxSeats: 2, startingLife: 30, hasCommander: true, hasSideboard: false },
  DUEL60: { id: 'DUEL60', maxSeats: 2, startingLife: 20, hasCommander: false, hasSideboard: true }
};

export const CARD_ZONES = ['library', 'hand', 'battlefield', 'graveyard', 'exile', 'commandZone', 'sideboard'];
export const MANA_TYPES = ['W', 'U', 'B', 'R', 'G', 'C'];
export const DEFAULT_PLAYER_COUNTERS = ['poison', 'energy', 'experience', 'rad', 'storm', 'tickets'];
export const TURN_PHASE_COUNT = 12;

const MAX_ACTIVITY_EVENTS = 50;

// ============================================================================
// 2. State, Card, Mana & Activity Sanitization Helpers
// ============================================================================
function getFormatRules(formatId) {
  return FIREBASE_FORMAT_RULES[formatId] || FIREBASE_FORMAT_RULES.EDH4;
}

function toCleanArray(val) {
  if (Array.isArray(val)) return val.filter(item => item !== undefined && item !== null);
  if (val && typeof val === 'object') {
    return Object.keys(val)
      .sort((a, b) => Number(a) - Number(b))
      .map(k => val[k])
      .filter(item => item !== undefined && item !== null);
  }
  return [];
}

function stripUndefinedDeep(value) {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.filter(item => item !== undefined).map(stripUndefinedDeep);
  }
  const out = {};
  Object.entries(value).forEach(([k, v]) => {
    if (v !== undefined) out[k] = stripUndefinedDeep(v);
  });
  return out;
}

function sanitizeManaPoolForFirebase(pool) {
  const clean = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  if (!pool || typeof pool !== 'object') return clean;
  MANA_TYPES.forEach(k => {
    const n = Number(pool[k]);
    clean[k] = Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
  });
  return clean;
}

function sanitizeFirebaseKey(rawKey) {
  return String(rawKey || '').trim().replace(/[.#$\[\]\/]/g, '').slice(0, 40);
}

function sanitizeCounterMapForFirebase(rawMap) {
  const out = {};
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return out;
  Object.entries(rawMap).forEach(([k, v]) => {
    const cleanKey = sanitizeFirebaseKey(k);
    const n = Number(v);
    if (cleanKey && Number.isFinite(n) && Math.trunc(n) > 0) {
      out[cleanKey] = Math.trunc(n);
    }
  });
  return out;
}

function sanitizePlayerCountersForFirebase(rawCounters) {
  const out = {};
  DEFAULT_PLAYER_COUNTERS.forEach(k => { out[k] = 0; });
  if (!rawCounters || typeof rawCounters !== 'object' || Array.isArray(rawCounters)) return out;
  Object.entries(rawCounters).forEach(([k, v]) => {
    const cleanKey = sanitizeFirebaseKey(k);
    const n = Number(v);
    if (!cleanKey || !Number.isFinite(n)) return;
    const val = Math.max(0, Math.trunc(n));
    if (DEFAULT_PLAYER_COUNTERS.includes(cleanKey) || val > 0) {
      out[cleanKey] = val;
    }
  });
  return out;
}

function sanitizeCombatForFirebase(rawCombat, rules) {
  const clean = { attackers: {}, blockers: {} };
  if (!rawCombat || typeof rawCombat !== 'object') return clean;

  if (rawCombat.attackers && typeof rawCombat.attackers === 'object') {
    Object.entries(rawCombat.attackers).forEach(([cardId, entry]) => {
      const cleanId = sanitizeFirebaseKey(cardId);
      if (!cleanId || !entry || typeof entry !== 'object') return;
      const attackerSeat = Number(entry.attackerSeat);
      const targetSeat = Number(entry.targetSeat);
      if (!Number.isInteger(attackerSeat) || attackerSeat < 0 || attackerSeat >= rules.maxSeats) return;
      const targetType = entry.targetType === 'planeswalker' ? 'planeswalker' : 'player';
      const validTargetSeat = (Number.isInteger(targetSeat) && targetSeat >= 0 && targetSeat < rules.maxSeats) ? targetSeat : null;
      clean.attackers[cleanId] = {
        attackerSeat,
        targetType,
        targetSeat: validTargetSeat,
        targetCardId: entry.targetCardId ? sanitizeFirebaseKey(entry.targetCardId) : null,
        targetName: String(entry.targetName || (validTargetSeat !== null ? `Seat ${validTargetSeat + 1}` : 'Opponent')).slice(0, 60)
      };
    });
  }

  if (rawCombat.blockers && typeof rawCombat.blockers === 'object') {
    Object.entries(rawCombat.blockers).forEach(([blockerCardId, entry]) => {
      const cleanBlockerId = sanitizeFirebaseKey(blockerCardId);
      if (!cleanBlockerId || !entry || typeof entry !== 'object') return;
      const blockerSeat = Number(entry.blockerSeat);
      const attackerSeat = Number(entry.attackerSeat);
      const attackerCardId = sanitizeFirebaseKey(entry.attackerCardId);
      if (!attackerCardId) return;
      if (!Number.isInteger(blockerSeat) || blockerSeat < 0 || blockerSeat >= rules.maxSeats) return;
      if (!Number.isInteger(attackerSeat) || attackerSeat < 0 || attackerSeat >= rules.maxSeats) return;
      clean.blockers[cleanBlockerId] = {
        blockerSeat,
        attackerCardId,
        attackerSeat
      };
    });
  }

  return clean;
}

function sanitizeStackForFirebase(rawStack, rules) {
  return toCleanArray(rawStack)
    .slice(0, 60)
    .map(item => {
      if (!item || typeof item !== 'object') return null;
      const cleanId = sanitizeFirebaseKey(item.id);
      if (!cleanId) return null;
      const ownerSeat = Number.isInteger(item.ownerSeat) && item.ownerSeat >= 0 && item.ownerSeat < rules.maxSeats ? item.ownerSeat : 0;
      const controllerSeat = Number.isInteger(item.controllerSeat) && item.controllerSeat >= 0 && item.controllerSeat < rules.maxSeats ? item.controllerSeat : ownerSeat;
      const img = typeof item.img === 'string' && !item.img.startsWith('data:') ? item.img : '';
      return {
        id: cleanId,
        kind: ['spell', 'ability', 'copy'].includes(item.kind) ? item.kind : 'spell',
        name: String(item.name || 'Spell / Ability').slice(0, 80),
        img,
        meta: typeof item.meta === 'string' ? item.meta.slice(0, 80) : '',
        typeLine: typeof item.typeLine === 'string' ? item.typeLine.slice(0, 100) : '',
        row: typeof item.row === 'string' && item.row ? item.row : 'misc',
        ownerSeat,
        controllerSeat,
        sourceZone: typeof item.sourceZone === 'string' ? item.sourceZone : 'hand',
        targetLabel: typeof item.targetLabel === 'string' ? item.targetLabel.slice(0, 80) : '',
        oracleText: typeof item.oracleText === 'string' ? item.oracleText.slice(0, 500) : '',
        optional: Boolean(item.optional),
        sourceCardId: item.sourceCardId ? sanitizeFirebaseKey(item.sourceCardId) : null,
        quickEffects: toCleanArray(item.quickEffects).slice(0, 6).map(qe => (qe && typeof qe === 'object' ? stripUndefinedDeep(qe) : null)).filter(Boolean),
        card: item.card ? sanitizeCardForFirebase(item.card, rules) : null
      };
    })
    .filter(Boolean);
}

function sanitizeTargetsForFirebase(rawTargets, rules) {
  return toCleanArray(rawTargets)
    .slice(0, 60)
    .map(t => {
      if (!t || typeof t !== 'object') return null;
      const cleanId = sanitizeFirebaseKey(t.id);
      const sourceId = sanitizeFirebaseKey(t.sourceId);
      if (!cleanId || !sourceId) return null;
      const sourceSeat = Number.isInteger(t.sourceSeat) && t.sourceSeat >= 0 && t.sourceSeat < rules.maxSeats ? t.sourceSeat : 0;
      const targetSeat = Number.isInteger(t.targetSeat) && t.targetSeat >= 0 && t.targetSeat < rules.maxSeats ? t.targetSeat : null;
      return {
        id: cleanId,
        sourceType: t.sourceType === 'stack' ? 'stack' : 'card',
        sourceId,
        sourceSeat,
        targetType: t.targetType === 'player' ? 'player' : 'card',
        targetSeat,
        targetCardId: t.targetCardId ? sanitizeFirebaseKey(t.targetCardId) : null,
        label: typeof t.label === 'string' ? t.label.slice(0, 80) : ''
      };
    })
    .filter(Boolean);
}

function sanitizePriorityForFirebase(rawPrio, rules) {
  const holder = rawPrio && Number.isInteger(rawPrio.holderSeat) && rawPrio.holderSeat >= 0 && rawPrio.holderSeat < rules.maxSeats
    ? rawPrio.holderSeat
    : 0;
  const passedSeats = rawPrio
    ? toCleanArray(rawPrio.passedSeats).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < rules.maxSeats)
    : [];
  const yieldedSeats = rawPrio
    ? toCleanArray(rawPrio.yieldedSeats).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < rules.maxSeats)
    : [];
  return { holderSeat: holder, passedSeats, yieldedSeats };
}

function sanitizeLastRevealForFirebase(rawRev, rules) {
  if (!rawRev || typeof rawRev !== 'object' || !rawRev.id || !rawRev.cardName) return null;
  const img = typeof rawRev.cardImg === 'string' && !rawRev.cardImg.startsWith('data:') ? rawRev.cardImg : '';
  return {
    id: sanitizeFirebaseKey(rawRev.id),
    seatIdx: Number.isInteger(rawRev.seatIdx) && rawRev.seatIdx >= 0 && rawRev.seatIdx < rules.maxSeats ? rawRev.seatIdx : 0,
    playerName: String(rawRev.playerName || 'Player').slice(0, 40),
    cardName: String(rawRev.cardName || 'Card').slice(0, 80),
    cardImg: img,
    zone: String(rawRev.zone || 'hand').slice(0, 24),
    ts: Number(rawRev.ts) || 0
  };
}

function sanitizeContinuousEffectsForFirebase(rawEffects, rules) {
  return toCleanArray(rawEffects)
    .slice(0, 40)
    .map(e => {
      if (!e || typeof e !== 'object') return null;
      const id = sanitizeFirebaseKey(e.id);
      if (!id) return null;
      const layer = [4, 5, 6, 7].includes(Number(e.layer)) ? Number(e.layer) : 7;
      return {
        id,
        layer,
        sublayer: typeof e.sublayer === 'string' ? e.sublayer.slice(0, 8) : (layer === 7 ? '7c' : ''),
        scope: typeof e.scope === 'string' ? e.scope.slice(0, 32) : 'your_creatures',
        subtype: e.subtype ? String(e.subtype).slice(0, 28) : null,
        sourceName: String(e.sourceName || 'Continuous Effect').slice(0, 60),
        sourceSeat: Number.isInteger(e.sourceSeat) && e.sourceSeat >= 0 && e.sourceSeat < rules.maxSeats ? e.sourceSeat : 0,
        summary: String(e.summary || '').slice(0, 120),
        duration: e.duration === 'eot' ? 'eot' : 'permanent',
        enabled: e.enabled !== false,
        timestamp: Number(e.timestamp) || 0,
        removeAllAbilities: Boolean(e.removeAllAbilities),
        addKeywords: toCleanArray(e.addKeywords).map(k => String(k).slice(0, 24)).slice(0, 8),
        setPower: Number.isFinite(Number(e.setPower)) ? Math.trunc(Number(e.setPower)) : null,
        setToughness: Number.isFinite(Number(e.setToughness)) ? Math.trunc(Number(e.setToughness)) : null,
        modPower: Number.isFinite(Number(e.modPower)) ? Math.trunc(Number(e.modPower)) : 0,
        modToughness: Number.isFinite(Number(e.modToughness)) ? Math.trunc(Number(e.modToughness)) : 0,
        setSubtype: e.setSubtype ? String(e.setSubtype).slice(0, 24) : null,
        addSubtype: e.addSubtype ? String(e.addSubtype).slice(0, 24) : null,
        addType: e.addType ? String(e.addType).slice(0, 24) : null
      };
    })
    .filter(Boolean);
}

function sanitizeCardForFirebase(card, rules) {
  if (!card || typeof card !== 'object') return null;
  const img = typeof card.img === 'string' && !card.img.startsWith('data:') ? card.img : '';
  const backImg = typeof card.backImg === 'string' && !card.backImg.startsWith('data:') ? card.backImg : '';
  const isToken = Boolean(card.isToken || card.meta === 'Token');
  const counterMap = sanitizeCounterMapForFirebase(card.counterMap);
  const ownerSeat = (typeof card.ownerSeat === 'number' && Number.isInteger(card.ownerSeat) && card.ownerSeat >= 0 && card.ownerSeat < rules.maxSeats)
    ? card.ownerSeat
    : null;
  return {
    id: String(card.id || ''),
    name: String(card.name || 'Card'),
    img,
    backImg,
    backName: typeof card.backName === 'string' ? card.backName.slice(0, 80) : '',
    backTypeLine: typeof card.backTypeLine === 'string' ? card.backTypeLine.slice(0, 100) : '',
    backOracleText: typeof card.backOracleText === 'string' ? card.backOracleText.slice(0, 900) : '',
    backPower: card.backPower !== undefined && card.backPower !== null ? String(card.backPower).slice(0, 8) : '',
    backToughness: card.backToughness !== undefined && card.backToughness !== null ? String(card.backToughness).slice(0, 8) : '',
    oracleText: typeof card.oracleText === 'string' ? card.oracleText.slice(0, 900) : '',
    manaCost: typeof card.manaCost === 'string' ? card.manaCost.slice(0, 40) : '',
    basePower: card.basePower !== undefined && card.basePower !== null ? String(card.basePower).slice(0, 8) : '',
    baseToughness: card.baseToughness !== undefined && card.baseToughness !== null ? String(card.baseToughness).slice(0, 8) : '',
    baseLoyalty: card.baseLoyalty !== undefined && card.baseLoyalty !== null ? String(card.baseLoyalty).slice(0, 8) : '',
    keywords: toCleanArray(card.keywords).map(k => String(k).slice(0, 28)).slice(0, 14),
    colors: toCleanArray(card.colors).map(c => String(c).slice(0, 2)).slice(0, 6),
    transformed: Boolean(card.transformed),
    faceDown: Boolean(card.faceDown),
    faceDownKind: typeof card.faceDownKind === 'string' ? card.faceDownKind.slice(0, 24) : '',
    ownerSeat,
    attachedTo: card.attachedTo ? sanitizeFirebaseKey(card.attachedTo) : null,
    noUntap: Boolean(card.noUntap),
    ptMod: typeof card.ptMod === 'string' ? card.ptMod.slice(0, 32) : '',
    damage: (typeof card.damage === 'number' && Number.isFinite(card.damage)) ? Math.max(0, Math.trunc(card.damage)) : 0,
    meta: typeof card.meta === 'string' ? card.meta : (isToken ? 'Token' : ''),
    typeLine: typeof card.typeLine === 'string' ? card.typeLine : '',
    row: typeof card.row === 'string' && card.row ? card.row : 'misc',
    isCommander: rules.hasCommander ? Boolean(card.isCommander) : false,
    isToken,
    tapped: Boolean(card.tapped),
    counters: (typeof card.counters === 'number' && Number.isFinite(card.counters)) ? Math.max(0, Math.trunc(card.counters)) : 0,
    counterMap
  };
}

export function sanitizeGameStateForFirebase(payload, fallbackFormat = 'EDH4') {
  if (!payload || typeof payload !== 'object') return null;
  const rules = getFormatRules(payload.format || fallbackFormat);
  const rawSeats = toCleanArray(payload.seats);

  const seats = rawSeats.map((seat, idx) => {
    const s = (seat && typeof seat === 'object') ? seat : {};
    const cmdDmgRaw = toCleanArray(s.cmdDamage);
    const cmdDamage = [0, 1, 2, 3].map(i => {
      const n = Number(cmdDmgRaw[i]);
      return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
    });

    const cleanSeat = {
      id: (typeof s.id === 'number' && Number.isFinite(s.id)) ? s.id : idx,
      name: String(s.name || ('Seat ' + (idx + 1))),
      ownerId: s.ownerId ? String(s.ownerId) : null,
      seatingRoll: (typeof s.seatingRoll === 'number' && Number.isFinite(s.seatingRoll)) ? s.seatingRoll : null,
      life: (typeof s.life === 'number' && Number.isFinite(s.life)) ? Math.trunc(s.life) : rules.startingLife,
      cmdTax: rules.hasCommander && typeof s.cmdTax === 'number' && Number.isFinite(s.cmdTax) ? Math.max(0, Math.trunc(s.cmdTax)) : 0,
      cmdDamage,
      manaPool: sanitizeManaPoolForFirebase(s.manaPool),
      playerCounters: sanitizePlayerCountersForFirebase(s.playerCounters),
      monarch: Boolean(s.monarch),
      initiative: Boolean(s.initiative),
      playWithTopRevealed: Boolean(s.playWithTopRevealed),
      handRevealedToAll: Boolean(s.handRevealedToAll),
      handViewers: toCleanArray(s.handViewers).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < rules.maxSeats),
      deckViewers: toCleanArray(s.deckViewers).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < rules.maxSeats),
      controlledBy: (typeof s.controlledBy === 'number' && Number.isInteger(s.controlledBy) && s.controlledBy >= 0 && s.controlledBy < rules.maxSeats)
        ? s.controlledBy
        : null
    };

    CARD_ZONES.forEach(zone => {
      if ((zone === 'commandZone' && !rules.hasCommander) || (zone === 'sideboard' && !rules.hasSideboard)) {
        cleanSeat[zone] = [];
        return;
      }
      cleanSeat[zone] = toCleanArray(s[zone])
        .map(c => sanitizeCardForFirebase(c, rules))
        .filter(Boolean);
    });

    return cleanSeat;
  });

  const rawPhase = Number(payload.phaseIdx);
  const phaseIdx = (Number.isInteger(rawPhase) && rawPhase >= 0 && rawPhase < TURN_PHASE_COUNT) ? rawPhase : 0;
  const combat = sanitizeCombatForFirebase(payload.combat, rules);
  const stack = sanitizeStackForFirebase(payload.stack, rules);
  const targets = sanitizeTargetsForFirebase(payload.targets, rules);
  const priority = sanitizePriorityForFirebase(payload.priority, rules);
  const lastReveal = sanitizeLastRevealForFirebase(payload.lastReveal, rules);
  const continuousEffects = sanitizeContinuousEffectsForFirebase(payload.continuousEffects, rules);
  const disabledEffectIds = toCleanArray(payload.disabledEffectIds).map(sanitizeFirebaseKey).filter(Boolean).slice(0, 60);

  return { format: rules.id, seats, phaseIdx, combat, stack, targets, priority, lastReveal, continuousEffects, disabledEffectIds };
}

function normalizeTurnValues(turnSeat, turnCount, formatId) {
  const rules = getFormatRules(formatId);
  const rawSeat = Number(turnSeat);
  const cleanSeat = (Number.isInteger(rawSeat) && rawSeat >= 0) ? (rawSeat % rules.maxSeats) : 0;
  const rawCount = Number(turnCount);
  const cleanCount = (Number.isInteger(rawCount) && rawCount >= 1) ? rawCount : 1;
  return { turnSeat: cleanSeat, turnCount: cleanCount };
}

function sanitizeActivityStatusEntry(pid, entry, fallbackCode) {
  if (!entry || typeof entry.statusText !== 'string' || !entry.statusText.trim()) return null;
  return {
    playerId: String(pid),
    playerName: String(entry.playerName || 'Player'),
    statusText: entry.statusText.trim().slice(0, 140),
    roomCode: String(entry.roomCode || fallbackCode),
    sessionGame: Number(entry.sessionGame) || 1,
    updatedAt: Number(entry.updatedAt) || 0
  };
}

function sanitizeActivityEventEntry(ev, fallbackCode, fallbackActorId = '') {
  if (!ev || typeof ev !== 'object' || !ev.id || !ev.text) return null;
  const cleanId = String(ev.id).replace(/[^A-Za-z0-9_-]/g, '');
  if (!cleanId) return null;
  return {
    id: cleanId,
    ts: Number(ev.ts) || 0,
    actorId: String(ev.actorId || fallbackActorId),
    actorName: String(ev.actorName || 'Player'),
    text: String(ev.text).slice(0, 220),
    kind: String(ev.kind || 'play'),
    roomCode: String(ev.roomCode || fallbackCode),
    sessionGame: Number(ev.sessionGame) || 1
  };
}

// ============================================================================
// 3. Realtime Database Room Bridge
// ============================================================================
function getOrInitFirebaseApp() {
  const existing = getApps();
  return (existing && existing.length > 0) ? existing[0] : initializeApp(FIREBASE_CONFIG);
}

export function createFirebaseRoomBridge(code, clientId, handlers = {}) {
  if (!FIREBASE_CONFIG.databaseURL || !code) return null;

  const app = getOrInitFirebaseApp();
  const db = getDatabase(app);
  const roomRef = ref(db, `rooms/${code}`);

  const seenJoins = new Map();
  const seenReady = new Map();
  let lastStagingTs = 0;
  let lastGameSig = '';
  let lastSentGameTs = 0;
  let localGameRev = 0;
  let lastActivityStatusSig = '';
  let lastActivityEventsSig = '';

  const reportError = (err) => {
    if (typeof handlers.onError === 'function') handlers.onError(err);
  };

  const unsubscribe = onValue(roomRef, (snap) => {
    const val = snap.val();
    if (!val) {
      if (typeof handlers.onEmptyRoom === 'function') handlers.onEmptyRoom();
      return;
    }

    if (val.staging && val.staging._sender !== clientId && typeof handlers.onStaging === 'function') {
      const ts = val.staging.updatedAt || 0;
      if (ts !== lastStagingTs) {
        lastStagingTs = ts;
        handlers.onStaging(val.staging);
      }
    }

    if (val.joins && typeof handlers.onPlayerJoin === 'function') {
      Object.entries(val.joins).forEach(([pid, joinEntry]) => {
        if (!joinEntry || !joinEntry.player || joinEntry.player.id === clientId) return;
        const sig = `${joinEntry.updatedAt || 0}:${joinEntry.player.name || ''}:${joinEntry.player.isHost ? 1 : 0}`;
        if (seenJoins.get(pid) !== sig) {
          seenJoins.set(pid, sig);
          handlers.onPlayerJoin(joinEntry.player);
        }
      });
    }

    if (val.readyFlags && typeof handlers.onReadyChange === 'function') {
      Object.entries(val.readyFlags).forEach(([pid, rObj]) => {
        if (!rObj || typeof rObj.ready !== 'boolean') return;
        const sig = `${rObj.updatedAt || 0}:${rObj.ready ? 1 : 0}`;
        if (seenReady.get(pid) !== sig) {
          seenReady.set(pid, sig);
          handlers.onReadyChange(pid, rObj.ready);
        }
      });
    }

    if (val.game && val.game._sender !== clientId && typeof handlers.onGame === 'function') {
      const ts = val.game.updatedAt || 0;
      const rev = val.game.rev || 0;
      const sig = `${ts}:${val.game._sender || ''}:${rev}`;
      if (sig !== lastGameSig) {
        lastGameSig = sig;
        const fallbackFmt = (val.staging && val.staging.format) || val.game.format || 'EDH4';
        const cleanPayload = sanitizeGameStateForFirebase(val.game.payload, fallbackFmt);
        if (!cleanPayload) return;
        const { turnSeat, turnCount } = normalizeTurnValues(val.game.turnSeat, val.game.turnCount, cleanPayload.format);
        handlers.onGame({
          ...val.game,
          format: cleanPayload.format,
          payload: cleanPayload,
          turnSeat,
          turnCount
        });
      }
    }

    if (typeof handlers.onActivityStatus === 'function') {
      const statusMap = {};
      if (val.activityStatus && typeof val.activityStatus === 'object') {
        Object.entries(val.activityStatus).forEach(([pid, entry]) => {
          const clean = sanitizeActivityStatusEntry(pid, entry, code);
          if (clean) statusMap[pid] = clean;
        });
      }
      const sig = JSON.stringify(statusMap);
      if (sig !== lastActivityStatusSig) {
        lastActivityStatusSig = sig;
        handlers.onActivityStatus(statusMap);
      }
    }

    if (typeof handlers.onActivityEvents === 'function') {
      const rawEvents = val.activityEvents ? toCleanArray(Object.values(val.activityEvents)) : [];
      const cleanEvents = rawEvents
        .map(ev => sanitizeActivityEventEntry(ev, code))
        .filter(Boolean)
        .sort((a, b) => b.ts - a.ts)
        .slice(0, MAX_ACTIVITY_EVENTS);
      const sig = cleanEvents.map(e => `${e.id}:${e.ts}`).join('|');
      if (sig !== lastActivityEventsSig) {
        lastActivityEventsSig = sig;
        handlers.onActivityEvents(cleanEvents);
      }
    }
  }, reportError);

  return {
    pushStaging(staging) {
      const cleanStaging = stripUndefinedDeep(staging) || {};
      return set(ref(db, `rooms/${code}/staging`), {
        ...cleanStaging,
        _sender: clientId,
        updatedAt: Date.now()
      }).catch(reportError);
    },

    pushPlayerJoin(player) {
      if (!player || !player.id) return Promise.resolve();
      const cleanPlayer = {
        id: String(player.id),
        peerId: player.peerId ? String(player.peerId) : '',
        name: String(player.name || 'Player'),
        isHost: Boolean(player.isHost),
        ready: Boolean(player.ready),
        roll: (typeof player.roll === 'number' && !Number.isNaN(player.roll)) ? player.roll : null,
        tieBreak: (typeof player.tieBreak === 'number' && !Number.isNaN(player.tieBreak)) ? player.tieBreak : 0,
        assignedSeat: (typeof player.assignedSeat === 'number' && !Number.isNaN(player.assignedSeat)) ? player.assignedSeat : null
      };
      return set(ref(db, `rooms/${code}/joins/${cleanPlayer.id}`), {
        player: cleanPlayer,
        _sender: clientId,
        updatedAt: Date.now()
      }).catch(reportError);
    },

    pushPlayerReady(playerId, ready) {
      if (!playerId) return Promise.resolve();
      return set(ref(db, `rooms/${code}/readyFlags/${playerId}`), {
        ready: Boolean(ready),
        _sender: clientId,
        updatedAt: Date.now()
      }).catch(reportError);
    },

    pushGameState(payload, turnSeat, turnCount, meta = null) {
      const fallbackFmt = (meta && meta.format) || (payload && payload.format) || 'EDH4';
      const cleanPayload = sanitizeGameStateForFirebase(payload, fallbackFmt);
      if (!cleanPayload) return Promise.resolve();
      const normalizedTurn = normalizeTurnValues(turnSeat, turnCount, cleanPayload.format);
      const now = Date.now();
      const updatedAt = now > lastSentGameTs ? now : (lastSentGameTs + 1);
      lastSentGameTs = updatedAt;
      localGameRev += 1;

      const cleanMeta = (meta && typeof meta === 'object')
        ? {
            source: meta.source ? String(meta.source) : 'table',
            action: meta.action ? String(meta.action) : 'stateSync',
            zone: meta.zone ? String(meta.zone) : null,
            seatIdx: (typeof meta.seatIdx === 'number' && Number.isInteger(meta.seatIdx)) ? meta.seatIdx : null
          }
        : null;

      return set(ref(db, `rooms/${code}/game`), {
        format: cleanPayload.format,
        payload: cleanPayload,
        turnSeat: normalizedTurn.turnSeat,
        turnCount: normalizedTurn.turnCount,
        lastAction: cleanMeta,
        rev: localGameRev,
        _sender: clientId,
        updatedAt
      }).catch(reportError);
    },

    pushActivityStatus(playerId, playerName, statusText, sessionGame = 1) {
      if (!playerId) return Promise.resolve();
      const statusRef = ref(db, `rooms/${code}/activityStatus/${playerId}`);
      const clean = sanitizeActivityStatusEntry(playerId, {
        playerName,
        statusText,
        roomCode: code,
        sessionGame,
        updatedAt: Date.now()
      }, code);
      if (!clean) return set(statusRef, null).catch(reportError);
      return set(statusRef, { ...clean, _sender: clientId }).catch(reportError);
    },

    pushActivityEvent(eventObj) {
      const clean = sanitizeActivityEventEntry(eventObj, code, clientId);
      if (!clean) return Promise.resolve();
      return set(ref(db, `rooms/${code}/activityEvents/${clean.id}`), {
        ...clean,
        ts: clean.ts || Date.now(),
        _sender: clientId
      }).catch(reportError);
    },

    clearActivity() {
      return Promise.all([
        set(ref(db, `rooms/${code}/activityStatus`), null).catch(reportError),
        set(ref(db, `rooms/${code}/activityEvents`), null).catch(reportError)
      ]);
    },

    registerDisconnect(playerId) {
      if (!playerId) return;
      const presRef = ref(db, `rooms/${code}/presence/${playerId}`);
      onDisconnect(presRef).remove().catch(reportError);
      set(presRef, { online: true, lastSeen: Date.now() }).catch(reportError);
      const statusRef = ref(db, `rooms/${code}/activityStatus/${playerId}`);
      onDisconnect(statusRef).remove().catch(reportError);
    },

    dispose() {
      if (typeof unsubscribe === 'function') {
        try { unsubscribe(); } catch (e) {}
      }
    }
  };
}
