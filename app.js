import {
  createFirebaseRoomBridge,
  CARD_ZONES,
  MANA_TYPES,
  DEFAULT_PLAYER_COUNTERS
} from './firebase-bridge.js?v=46';
import {
  KEYWORD_ICONS,
  evaluateDerivedBoard,
  checkAttackLegality,
  checkBlockLegality,
  computeCombatDamagePlan,
  detectTriggersForEvent,
  parseBasePTNumber,
  parsePtModString,
  extractKeywordsFromClause
} from './rules-engine.js?v=46';

// ============================================================================
// 1. Firebase Bridge Binding & Core Format / App State
// ============================================================================
let __fbRoomBridge = null;
let __fbBoundCode = '';

function __ensureFirebaseBridgeBound() {
  if (typeof roomCode === 'undefined' || !roomCode) return;
  if (__fbBoundCode === roomCode && __fbRoomBridge) return;
  __fbBoundCode = roomCode;
  __fbRoomBridge = createFirebaseRoomBridge(roomCode, localClientId, {
    onError(err) {
      const codeMsg = (err && (err.code || err.message)) || 'Database sync error';
      if (typeof setStagingConnDiag === 'function') {
        setStagingConnDiag(`<span style="color:#fca5a5;">&#9888; Firebase RTDB: ${codeMsg}</span>`, true);
      }
    },
    onStaging(incStaging) {
      if (typeof processRoomMessage === 'function') {
        processRoomMessage({ type: 'STAGING_SYNC', payload: incStaging }, null);
      }
    },
    onPlayerJoin(player) {
      if (typeof processRoomMessage === 'function') {
        processRoomMessage({ type: 'JOIN_STAGING', player }, null);
      }
    },
    onReadyChange(playerId, ready) {
      if (typeof processRoomMessage === 'function') {
        processRoomMessage({ type: 'SET_READY', playerId, ready }, null);
      }
    },
    onGame(incGame) {
      if (typeof processRoomMessage === 'function' && incGame && incGame.payload) {
        processRoomMessage({
          type: 'STATE',
          payload: incGame.payload,
          turnSeat: incGame.turnSeat,
          turnCount: incGame.turnCount
        }, null);
      }
    },
    onActivityStatus(statusMap) {
      if (typeof applyIncomingActivityStatusMap === 'function') {
        applyIncomingActivityStatusMap(statusMap);
      }
    },
    onActivityEvents(eventsList) {
      if (typeof applyIncomingActivityEvents === 'function') {
        applyIncomingActivityEvents(eventsList);
      }
    },
    onEmptyRoom() {
      if (typeof isSpectatorMode === 'function' && isSpectatorMode()) {
        showToast(`Waiting for live session ${roomCode} to start...`);
      }
    }
  });
  if (__fbRoomBridge && typeof __fbRoomBridge.registerDisconnect === 'function' && !isSpectatorMode()) {
    __fbRoomBridge.registerDisconnect(localClientId);
  }
}

window.onerror = function(msg, src, line) {
  var b = document.getElementById('diagBanner');
  if (b) {
    b.style.display = 'block';
    b.textContent = 'Runtime Notice: ' + msg + ' (Line ' + line + ')';
  }
};

const isFinePointer = () => window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

const FORMAT_CONFIGS = {
  EDH4: {
    id: 'EDH4',
    label: 'EDH 4-Pod',
    badgeClass: 'badge',
    maxSeats: 4,
    startingLife: 40,
    hasCommander: true,
    hasSideboard: false,
    firstPlayerSkipsDraw: false
  },
  CALI: {
    id: 'CALI',
    label: 'Cali Commander',
    badgeClass: 'badge cali',
    maxSeats: 2,
    startingLife: 30,
    hasCommander: true,
    hasSideboard: false,
    firstPlayerSkipsDraw: true
  },
  DUEL60: {
    id: 'DUEL60',
    label: '1v1 60-Card',
    badgeClass: 'badge duel',
    maxSeats: 2,
    startingLife: 20,
    hasCommander: false,
    hasSideboard: true,
    firstPlayerSkipsDraw: true
  }
};

const TURN_PHASES = [
  { id: 'untap', label: 'Untap', short: 'Untap', combat: false },
  { id: 'upkeep', label: 'Upkeep', short: 'Upkeep', combat: false },
  { id: 'draw', label: 'Draw', short: 'Draw', combat: false },
  { id: 'main1', label: 'Main Phase 1', short: 'Main 1', combat: false },
  { id: 'beginCombat', label: 'Beginning of Combat', short: 'Combat', combat: true },
  { id: 'attackers', label: 'Declare Attackers', short: 'Attackers', combat: true },
  { id: 'blockers', label: 'Declare Blockers', short: 'Blockers', combat: true },
  { id: 'damage', label: 'Combat Damage', short: 'Damage', combat: true },
  { id: 'endCombat', label: 'End of Combat', short: 'End Cbt', combat: true },
  { id: 'main2', label: 'Main Phase 2', short: 'Main 2', combat: false },
  { id: 'endStep', label: 'End Step', short: 'End', combat: false },
  { id: 'cleanup', label: 'Cleanup Step', short: 'Cleanup', combat: false }
];

const PLAYER_COUNTER_DEFS = [
  { key: 'poison', label: 'Poison', icon: '\u2620\uFE0F', cls: 'pc-poison', lethalAt: 10 },
  { key: 'energy', label: 'Energy', icon: '\u26A1', cls: 'pc-energy' },
  { key: 'experience', label: 'Experience', icon: '\u2B50', cls: 'pc-experience' },
  { key: 'rad', label: 'Rad', icon: '\u2622\uFE0F', cls: 'pc-rad' },
  { key: 'storm', label: 'Storm', icon: '\uD83C\uDF2A\uFE0F', cls: 'pc-storm' },
  { key: 'tickets', label: 'Tickets', icon: '\uD83C\uDF9F\uFE0F', cls: 'pc-custom' }
];

const CARD_COUNTER_PRESETS = [
  { key: '+1/+1', label: '+1/+1', cls: '' },
  { key: '-1/-1', label: '-1/-1', cls: 'ct-minus' },
  { key: 'Loyalty', label: 'Loyalty', cls: 'ct-loyalty' },
  { key: 'Charge', label: 'Charge', cls: 'ct-charge' },
  { key: 'Lore', label: 'Lore', cls: 'ct-lore' },
  { key: 'Shield', label: 'Shield', cls: 'ct-shield' },
  { key: 'Stun', label: 'Stun', cls: 'ct-stun' },
  { key: 'Oil', label: 'Oil', cls: 'ct-custom' },
  { key: 'Time', label: 'Time', cls: 'ct-custom' }
];

let selectedFormat = 'EDH4';
function getFmt() {
  return FORMAT_CONFIGS[selectedFormat] || FORMAT_CONFIGS.EDH4;
}

const localClientId = 'p_' + Math.random().toString(36).slice(2, 10);
let mySeat = 0;
let activeSeat = 0;
let focusedSeat = null;
let turnSeat = 0;
let turnCount = 1;
let roomMode = 'LOCAL'; // 'FISHBOWL' | 'LOCAL' | 'ONLINE' | 'SYNC'
let isRoomHost = false;
let roomCode = '';
let peer = null;
let myPeerId = '';
let connections = [];
let draggedCardInfo = null;
let currentZoneModal = { seatIdx: 0, zone: 'library', limit: null, snapshotIds: null };
let lookTopXModalState = { seatIdx: 0, maxCount: 1, mode: 'look' };
let scrySurveilState = { seatIdx: 0, items: [] };
let tokenModalSeatIdx = 0;
let tokenSearchState = { results: [], selected: null, debounceTimer: null, seq: 0 };
let setTokenCountState = { seatIdx: 0, cardName: '', templateCard: null };
let playerCountersModalSeatIdx = 0;
let cardCountersModalState = { seatIdx: 0, cardId: null };
let cardCombatStatsModalState = { seatIdx: 0, cardId: null };
let lifeEditModalSeatIdx = 0;
let stackPanelForceOpen = false;
let mtgoSidebarOpen = (() => {
  try {
    const saved = localStorage.getItem('cts_mtgo_sidebar');
    if (saved === '0') return false;
    if (saved === '1') return true;
  } catch (e) {}
  return typeof window !== 'undefined' ? window.innerWidth >= 960 : true;
})();
let lastInspectedCard = null;
let edhLayoutMode = (() => {
  try { return localStorage.getItem('cts_edh_layout') === 'grid' ? 'grid' : 'mtgo'; } catch (e) { return 'mtgo'; }
})();
let undoStack = [];
const MAX_UNDO_STEPS = 15;
let soundEnabled = (() => {
  try { return localStorage.getItem('cts_sound_enabled') !== '0'; } catch (e) { return true; }
})();
let autoTriggersEnabled = (() => {
  try { return localStorage.getItem('cts_auto_triggers') !== '0'; } catch (e) { return true; }
})();
let derivedBoardState = { byCardId: new Map(), activeEffects: [] };
let pendingTriggers = [];
let pendingCombatDamagePlan = null;
let localPhaseStops = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem('cts_phase_stops') || 'null');
    if (Array.isArray(saved)) return new Set(saved.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < 12));
  } catch (e) {}
  return new Set([3, 5, 6, 10]); // Default MTGO-style stops: Main 1, Attackers, Blockers, End
})();
let lastShownRevealId = '';
let revealPopupTimer = null;
let audioCtxInstance = null;
let combatUiState = {
  mode: 'idle', // 'idle' | 'attack-select' | 'attack-target' | 'block-select' | 'block-assign' | 'manual-target' | 'attach-target'
  seatIdx: null,
  pendingAttackerCardId: null,
  pendingAttackerCardIds: null,
  pendingAttackerSeatIdx: null,
  pendingBlockerCardId: null,
  pendingBlockerSeatIdx: null,
  targetSourceType: null,
  targetSourceId: null,
  targetSourceSeat: null,
  targetSourceName: '',
  attachCardId: null,
  attachSeatIdx: null,
  attachCardName: ''
};
let appConfirmCallback = null;
let selectedDieSides = 20;
let selectedDieCount = 1;
let activityEvents = [];
let activityStatusMap = {};
let activityBarForceVisible = null;
let lastLocalZoneActivityDesc = '';
let lastLocalZoneWasPrivate = false;
let librarySearchCtxState = {
  open: false,
  mode: 'card',
  seatIdx: 0,
  zone: 'library',
  cardId: null,
  anchorEl: null,
  cardWrapEl: null,
  lastX: 0,
  lastY: 0
};
let suppressNextZoneBackdropClose = false;
let toastTimer = null;

let stagingState = {
  format: 'EDH4',
  started: false,
  isNewGameReset: false,
  gameNumber: 1,
  rolling: false,
  players: [] // [{ id, peerId, name, isHost, ready, roll, tieBreak, assignedSeat }]
};

let lastOrientationIsPortrait = null;
let tableCenterTimer = null;

let touchDrag = {
  active: false,
  moved: false,
  startX: 0,
  startY: 0,
  seatIdx: 0,
  zone: '',
  cardId: '',
  cardObj: null,
  sourceEl: null,
  longPressTimer: null
};

const cardMetaCache = {};

function createEmptyManaPool() {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
}

function normalizeManaPool(pool) {
  const out = createEmptyManaPool();
  if (!pool || typeof pool !== 'object') return out;
  MANA_TYPES.forEach(k => {
    const n = Number(pool[k]);
    out[k] = Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
  });
  return out;
}

function createEmptyPlayerCounters() {
  const out = {};
  DEFAULT_PLAYER_COUNTERS.forEach(k => { out[k] = 0; });
  return out;
}

function normalizePlayerCounters(raw) {
  const out = createEmptyPlayerCounters();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.entries(raw).forEach(([k, v]) => {
    const cleanKey = String(k || '').trim().replace(/[.#$\[\]\/]/g, '').slice(0, 32);
    const n = Number(v);
    if (!cleanKey || !Number.isFinite(n)) return;
    const val = Math.max(0, Math.trunc(n));
    if (DEFAULT_PLAYER_COUNTERS.includes(cleanKey) || val > 0) {
      out[cleanKey] = val;
    }
  });
  return out;
}

function normalizeCardCounterMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.entries(raw).forEach(([k, v]) => {
    const cleanKey = String(k || '').trim().replace(/[.#$\[\]\/]/g, '').slice(0, 28);
    const n = Number(v);
    if (cleanKey && Number.isFinite(n) && Math.trunc(n) > 0) {
      out[cleanKey] = Math.trunc(n);
    }
  });
  return out;
}

function createEmptyCombatState() {
  return { attackers: {}, blockers: {} };
}

function createDefaultPriorityState(holderSeat = 0) {
  return { holderSeat: Number.isInteger(holderSeat) ? holderSeat : 0, passedSeats: [], yieldedSeats: [] };
}

function normalizePriorityState(raw, fallbackSeat = 0) {
  if (!raw || typeof raw !== 'object') return createDefaultPriorityState(fallbackSeat);
  const maxSeats = getFmt().maxSeats;
  const holder = Number.isInteger(raw.holderSeat) && raw.holderSeat >= 0 && raw.holderSeat < maxSeats ? raw.holderSeat : fallbackSeat;
  const passedSeats = Array.isArray(raw.passedSeats) ? [...new Set(raw.passedSeats.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < maxSeats))] : [];
  const yieldedSeats = Array.isArray(raw.yieldedSeats) ? [...new Set(raw.yieldedSeats.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < maxSeats))] : [];
  return { holderSeat: holder, passedSeats, yieldedSeats };
}

function normalizeStackState(raw) {
  return Array.isArray(raw) ? raw.filter(item => item && typeof item === 'object' && item.id) : [];
}

function normalizeTargetsState(raw) {
  return Array.isArray(raw) ? raw.filter(t => t && typeof t === 'object' && t.id && t.sourceId) : [];
}

function normalizeCardObject(c, fallbackOwnerSeat = null) {
  if (!c || typeof c !== 'object') return c;
  return {
    ...c,
    isToken: isTokenCard(c),
    counterMap: normalizeCardCounterMap(c.counterMap),
    backImg: typeof c.backImg === 'string' ? c.backImg : '',
    backName: typeof c.backName === 'string' ? c.backName : '',
    backTypeLine: typeof c.backTypeLine === 'string' ? c.backTypeLine : '',
    backOracleText: typeof c.backOracleText === 'string' ? c.backOracleText : '',
    backPower: c.backPower !== undefined && c.backPower !== null ? String(c.backPower) : '',
    backToughness: c.backToughness !== undefined && c.backToughness !== null ? String(c.backToughness) : '',
    oracleText: typeof c.oracleText === 'string' ? c.oracleText : '',
    manaCost: typeof c.manaCost === 'string' ? c.manaCost : '',
    basePower: c.basePower !== undefined && c.basePower !== null ? String(c.basePower) : '',
    baseToughness: c.baseToughness !== undefined && c.baseToughness !== null ? String(c.baseToughness) : '',
    baseLoyalty: c.baseLoyalty !== undefined && c.baseLoyalty !== null ? String(c.baseLoyalty) : '',
    keywords: Array.isArray(c.keywords) ? c.keywords : [],
    colors: Array.isArray(c.colors) ? c.colors : [],
    transformed: Boolean(c.transformed),
    faceDown: Boolean(c.faceDown),
    faceDownKind: typeof c.faceDownKind === 'string' ? c.faceDownKind : '',
    ownerSeat: Number.isInteger(c.ownerSeat) ? c.ownerSeat : fallbackOwnerSeat,
    attachedTo: c.attachedTo ? String(c.attachedTo) : null,
    noUntap: Boolean(c.noUntap),
    ptMod: typeof c.ptMod === 'string' ? c.ptMod : '',
    damage: Number.isFinite(Number(c.damage)) ? Math.max(0, Math.trunc(Number(c.damage))) : 0
  };
}

function getCardDisplayInfo(card, seatIdx) {
  if (!card) return { img: '', name: 'Card', typeLine: '', isSecretFaceDown: false, isPeekFaceDown: false };
  if (card.faceDown) {
    const canPeek = canControlSeat(seatIdx) || (isMultiplayerLockedMode() && seatIdx === mySeat);
    const fdLabel = card.faceDownKind === 'foretell'
      ? 'Foretold'
      : (card.faceDownKind === 'morph' ? 'Face-Down 2/2' : 'Face-Down');
    if (!canPeek) {
      return {
        img: '',
        name: fdLabel,
        typeLine: card.faceDownKind === 'morph' ? 'Creature (2/2)' : 'Face-Down Card',
        isSecretFaceDown: true,
        isPeekFaceDown: false,
        fdLabel
      };
    }
    return {
      img: card.img,
      name: `${card.name} (${fdLabel})`,
      typeLine: card.typeLine || '',
      isSecretFaceDown: false,
      isPeekFaceDown: true,
      fdLabel
    };
  }
  if (card.transformed && card.backImg) {
    return {
      img: card.backImg,
      name: card.backName || card.name,
      typeLine: card.backTypeLine || card.typeLine || '',
      isSecretFaceDown: false,
      isPeekFaceDown: false
    };
  }
  return {
    img: card.img,
    name: card.name,
    typeLine: card.typeLine || '',
    isSecretFaceDown: false,
    isPeekFaceDown: false
  };
}

/* Subtle Web Audio MTGO Sound Cues (Zero External Files) */
function playTableSound(kind) {
  if (!soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioCtxInstance) audioCtxInstance = new AudioCtx();
    if (audioCtxInstance.state === 'suspended') audioCtxInstance.resume().catch(() => {});
    const ctx = audioCtxInstance;
    const now = ctx.currentTime;
    const playTone = (freq, startOffset, dur, gainVal = 0.05, type = 'sine') => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(gainVal, now + startOffset + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur + 0.02);
    };
    if (kind === 'turn') {
      playTone(523.25, 0, 0.14, 0.055, 'triangle');
      playTone(659.25, 0.09, 0.18, 0.055, 'triangle');
    } else if (kind === 'stack') {
      playTone(587.33, 0, 0.1, 0.045, 'sine');
      playTone(880, 0.06, 0.12, 0.04, 'sine');
    } else if (kind === 'attack') {
      playTone(220, 0, 0.12, 0.06, 'sawtooth');
      playTone(174.6, 0.07, 0.14, 0.05, 'triangle');
    } else if (kind === 'priority') {
      playTone(440, 0, 0.08, 0.035, 'sine');
    } else if (kind === 'draw') {
      playTone(340, 0, 0.05, 0.025, 'triangle');
    } else if (kind === 'reveal') {
      playTone(493.88, 0, 0.11, 0.045, 'triangle');
      playTone(739.99, 0.08, 0.15, 0.045, 'triangle');
    } else if (kind === 'dice') {
      playTone(620, 0, 0.05, 0.03, 'square');
      playTone(760, 0.05, 0.06, 0.03, 'square');
    }
  } catch (e) {}
}

function updateSoundToggleUi() {
  const meta = document.getElementById('soundToggleMeta');
  if (meta) meta.textContent = soundEnabled ? 'On' : 'Muted';
  const trigMeta = document.getElementById('autoTriggersMeta');
  if (trigMeta) trigMeta.textContent = autoTriggersEnabled ? 'On' : 'Off';
}

function toggleAutoTriggersEnabled() {
  autoTriggersEnabled = !autoTriggersEnabled;
  try { localStorage.setItem('cts_auto_triggers', autoTriggersEnabled ? '1' : '0'); } catch (e) {}
  if (!autoTriggersEnabled) {
    pendingTriggers = [];
    renderTriggerQueuePanel();
  }
  updateSoundToggleUi();
  showToast(autoTriggersEnabled ? '\uD83E\uDD16 Auto-Trigger detection enabled.' : '\uD83E\uDD16 Auto-Trigger detection paused (manual mode).');
}

function toggleSoundEnabled() {
  soundEnabled = !soundEnabled;
  try { localStorage.setItem('cts_sound_enabled', soundEnabled ? '1' : '0'); } catch (e) {}
  updateSoundToggleUi();
  if (soundEnabled) playTableSound('priority');
  showToast(soundEnabled ? '\uD83D\uDD0A Sound cues enabled.' : '\uD83D\uDD07 Sound cues muted.');
}

/* Undo History (Ctrl+Z) */
function updateUndoButton() {
  const btn = document.getElementById('btnUndo');
  if (!btn) return;
  btn.disabled = isSpectatorMode() || undoStack.length === 0;
  const top = undoStack[undoStack.length - 1];
  btn.title = top ? `Undo: ${top.label} (Ctrl+Z)` : 'Undo last action (Ctrl+Z)';
}

function pushUndoSnapshot(label) {
  if (isSpectatorMode()) return;
  try {
    const snap = {
      label: String(label || 'Last action'),
      seats: JSON.parse(JSON.stringify(gameState.seats)),
      phaseIdx: gameState.phaseIdx || 0,
      combat: JSON.parse(JSON.stringify(gameState.combat || createEmptyCombatState())),
      stack: JSON.parse(JSON.stringify(gameState.stack || [])),
      targets: JSON.parse(JSON.stringify(gameState.targets || [])),
      priority: JSON.parse(JSON.stringify(gameState.priority || createDefaultPriorityState(turnSeat))),
      continuousEffects: JSON.parse(JSON.stringify(gameState.continuousEffects || [])),
      disabledEffectIds: JSON.parse(JSON.stringify(gameState.disabledEffectIds || [])),
      turnSeat,
      turnCount
    };
    undoStack.push(snap);
    if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
    updateUndoButton();
  } catch (e) {}
}

function performUndo() {
  if (isSpectatorMode() || !undoStack.length) {
    showToast('Nothing to undo.');
    return;
  }
  const snap = undoStack.pop();
  if (isMultiplayerLockedMode()) {
    // Only restore seats the local player controls plus shared turn/stack/combat state
    snap.seats.forEach((s, idx) => {
      if (canControlSeat(idx)) {
        gameState.seats[idx] = s;
      }
    });
  } else {
    gameState.seats = snap.seats;
  }
  gameState.phaseIdx = snap.phaseIdx;
  gameState.combat = normalizeCombatState(snap.combat);
  gameState.stack = normalizeStackState(snap.stack);
  gameState.targets = normalizeTargetsState(snap.targets);
  gameState.priority = normalizePriorityState(snap.priority, snap.turnSeat);
  gameState.continuousEffects = Array.isArray(snap.continuousEffects) ? snap.continuousEffects : [];
  gameState.disabledEffectIds = Array.isArray(snap.disabledEffectIds) ? snap.disabledEffectIds : [];
  if (!isMultiplayerLockedMode() || canControlSeat(snap.turnSeat)) {
    turnSeat = snap.turnSeat;
    turnCount = snap.turnCount;
  }
  resetCombatUiState();
  updateUndoButton();
  applyModeChrome();
  renderAll();
  broadcastState({ source: 'undo', action: 'undo' });
  recordTableAction(`undid: ${snap.label}`, 'system');
  showToast(`\u21A9 Undid: ${snap.label}`);
}

function normalizeCombatState(raw) {
  const out = createEmptyCombatState();
  if (!raw || typeof raw !== 'object') return out;
  if (raw.attackers && typeof raw.attackers === 'object') {
    Object.entries(raw.attackers).forEach(([cardId, info]) => {
      if (!cardId || !info || typeof info !== 'object') return;
      out.attackers[cardId] = {
        attackerSeat: Number.isInteger(info.attackerSeat) ? info.attackerSeat : 0,
        targetType: info.targetType === 'planeswalker' ? 'planeswalker' : 'player',
        targetSeat: Number.isInteger(info.targetSeat) ? info.targetSeat : null,
        targetCardId: info.targetCardId ? String(info.targetCardId) : null,
        targetName: String(info.targetName || 'Opponent')
      };
    });
  }
  if (raw.blockers && typeof raw.blockers === 'object') {
    Object.entries(raw.blockers).forEach(([blockerCardId, info]) => {
      if (!blockerCardId || !info || typeof info !== 'object' || !info.attackerCardId) return;
      out.blockers[blockerCardId] = {
        blockerSeat: Number.isInteger(info.blockerSeat) ? info.blockerSeat : 0,
        attackerCardId: String(info.attackerCardId),
        attackerSeat: Number.isInteger(info.attackerSeat) ? info.attackerSeat : 0
      };
    });
  }
  return out;
}

function isTokenCard(card) {
  return Boolean(card && (card.isToken || card.meta === 'Token' || /\btoken\b/i.test(card.typeLine || '')));
}

function isPlaneswalkerCard(card) {
  return Boolean(card && /\bplaneswalker\b/i.test((card.typeLine || '') + ' ' + (card.meta || '')));
}

function isCreatureCard(card) {
  if (!card) return false;
  if (card.row === 'creatures') return true;
  return /\bcreature\b/i.test((card.typeLine || '') + ' ' + (card.meta || ''));
}

function createDefaultSeat(idx, name, ownerId) {
  const fmt = getFmt();
  return {
    id: idx,
    name: name || ('Seat ' + (idx + 1)),
    ownerId: ownerId || null,
    seatingRoll: null,
    life: fmt.startingLife,
    cmdTax: 0,
    cmdDamage: [0, 1, 2, 3].map(() => 0),
    manaPool: createEmptyManaPool(),
    playerCounters: createEmptyPlayerCounters(),
    monarch: false,
    initiative: false,
    playWithTopRevealed: false,
    handRevealedToAll: false,
    controlledBy: null,
    handViewers: [],
    deckViewers: [],
    library: [],
    hand: [],
    battlefield: [],
    graveyard: [],
    exile: [],
    commandZone: [],
    sideboard: []
  };
}

let gameState = {
  format: 'EDH4',
  phaseIdx: 0,
  combat: createEmptyCombatState(),
  stack: [],
  targets: [],
  priority: createDefaultPriorityState(0),
  lastReveal: null,
  continuousEffects: [],
  disabledEffectIds: [],
  seats: [
    createDefaultSeat(0, 'Seat 1'),
    createDefaultSeat(1, 'Seat 2'),
    createDefaultSeat(2, 'Seat 3'),
    createDefaultSeat(3, 'Seat 4')
  ]
};

function selectFormat(fmtKey) {
  if (!FORMAT_CONFIGS[fmtKey]) return;
  selectedFormat = fmtKey;
  const fmt = getFmt();

  document.querySelectorAll('.fmt-card').forEach(card => {
    card.classList.toggle('selected', card.getAttribute('data-format') === fmtKey);
  });

  const seatSel = document.getElementById('seatSelect');
  Array.from(seatSel.options).forEach((opt, i) => {
    opt.disabled = i >= fmt.maxSeats;
  });
  if (parseInt(seatSel.value, 10) >= fmt.maxSeats) {
    seatSel.value = '0';
  }

  const localDesc = document.getElementById('localModeDesc');
  const localBtn = document.getElementById('btnLaunchLocal');
  if (fmt.maxSeats === 2) {
    localDesc.textContent = `Control both ${fmt.label} seats (${fmt.startingLife} starting life) on one device.`;
    localBtn.textContent = `Launch Local 1v1 (${fmt.label})`;
  } else {
    localDesc.textContent = 'Pass-and-play or solo multi-deck testing on one device with full access to all 4 seats.';
    localBtn.textContent = 'Launch Local 4-Seat Pod';
  }
}

function showToast(msg) {
  const t = document.getElementById('toastBanner');
  if (!t) return;
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.style.display = 'none'; }, 3000);
}

/* Live Multiplayer Activity Status & Anti-Cheat Action Log */
// ============================================================================
// 2. Live Activity & Anti-Cheat Log
// ============================================================================
function getLocalActorName() {
  const idx = isMultiplayerLockedMode() ? mySeat : activeSeat;
  const seat = gameState.seats && gameState.seats[idx];
  if (seat && seat.name) return seat.name;
  const inp = document.getElementById('playerNameInput');
  return (inp && inp.value.trim()) || 'Player';
}

function getTargetSeatPossessive(seatIdx) {
  const actorIdx = isMultiplayerLockedMode() ? mySeat : activeSeat;
  const target = gameState.seats && gameState.seats[seatIdx];
  if (!target) return '';
  return seatIdx === actorIdx ? 'their ' : `${target.name}'s `;
}

function formatActivityTime(ts) {
  const d = new Date(ts || Date.now());
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatZoneName(z) {
  const map = {
    library: 'Library',
    libraryTop: 'Top of Library',
    libraryBottom: 'Bottom of Library',
    hand: 'Hand',
    battlefield: 'Battlefield',
    graveyard: 'Graveyard',
    exile: 'Exile',
    commandZone: 'Command Zone',
    sideboard: 'Sideboard'
  };
  return map[z] || z;
}

function isPublicZone(z) {
  return z === 'battlefield' || z === 'graveyard' || z === 'exile' || z === 'commandZone';
}

function isInActiveMultiplayerSession() {
  return (isMultiplayerLockedMode() || isSpectatorMode()) && Boolean(roomCode);
}

function getCurrentSessionGameNum() {
  return Math.max(1, Number(stagingState && stagingState.gameNumber) || 1);
}

function isSessionParticipant(playerId) {
  if (!playerId) return false;
  if (playerId === localClientId) return true;
  if (gameState && Array.isArray(gameState.seats) && gameState.seats.some(s => s && s.ownerId === playerId)) {
    return true;
  }
  if (stagingState && Array.isArray(stagingState.players) && stagingState.players.some(p => p && p.id === playerId)) {
    return true;
  }
  return false;
}

function getCurrentActivityScopeKey() {
  if (isInActiveMultiplayerSession()) return String(roomCode);
  return `LOCAL:${roomMode || 'LOCAL'}`;
}

function shouldShowActivityBar() {
  if (activityBarForceVisible !== null) return activityBarForceVisible;
  return true;
}

function renderActivityBar() {
  const bar = document.getElementById('tableActivityBar');
  const topBtn = document.getElementById('btnToggleActivityBar');
  const inMultiSession = isInActiveMultiplayerSession();
  const scopeKey = getCurrentActivityScopeKey();
  const isDockedInRail = Boolean(bar && bar.closest('#mtgoSidebar'));
  const showBar = isDockedInRail ? true : shouldShowActivityBar();

  if (topBtn) {
    topBtn.style.display = (isDockedInRail || isSpectatorMode()) ? 'none' : 'inline-flex';
    topBtn.classList.toggle('active-pill', showBar);
  }
  if (!bar) return;
  bar.style.display = showBar ? 'flex' : 'none';
  if (!showBar) {
    const drawer = document.getElementById('activityLogDrawer');
    if (drawer) drawer.style.display = 'none';
    return;
  }
  if (isDockedInRail) {
    const drawer = document.getElementById('activityLogDrawer');
    if (drawer) drawer.style.display = 'flex';
  }

  const now = Date.now();
  const curGame = getCurrentSessionGameNum();
  const activeStatuses = Object.values(activityStatusMap).filter(
    st => st
      && st.statusText
      && (!st.roomCode || st.roomCode === scopeKey)
      && (!inMultiSession || !st.sessionGame || st.sessionGame === curGame)
      && (!inMultiSession || isSessionParticipant(st.playerId))
      && (!st.updatedAt || (now - st.updatedAt) < 1000 * 60 * 15)
  );
  const sessionEvents = activityEvents.filter(
    ev => ev
      && (!ev.roomCode || ev.roomCode === scopeKey)
      && (!inMultiSession || !ev.sessionGame || ev.sessionGame === curGame)
      && (!inMultiSession || isSessionParticipant(ev.actorId))
  );

  bar.classList.toggle('has-active-inspect', activeStatuses.length > 0);

  const chipsWrap = document.getElementById('activityLiveStatusWrap');
  if (chipsWrap) {
    chipsWrap.innerHTML = '';
    if (activeStatuses.length > 0) {
      chipsWrap.style.display = 'flex';
      activeStatuses.forEach(st => {
        const chip = document.createElement('span');
        chip.className = 'activity-status-chip';
        chip.textContent = `\uD83D\uDC41 ${st.playerName} ${st.statusText}`;
        chipsWrap.appendChild(chip);
      });
    } else {
      chipsWrap.style.display = 'none';
    }
  }

  const latestEl = document.getElementById('activityLatestText');
  if (latestEl) {
    if (sessionEvents.length > 0) {
      const top = sessionEvents[0];
      latestEl.innerHTML = `<span style="color:#64748b;margin-right:6px;">${formatActivityTime(top.ts)}</span><strong>${escapeHtmlStr(top.actorName)}</strong> ${escapeHtmlStr(top.text)}`;
    } else {
      latestEl.textContent = inMultiSession
        ? `Session ${roomCode} activity log active — library searches and player actions appear here.`
        : 'Table activity log active — library searches and actions appear here.';
    }
  }

  const toggleBtn = document.getElementById('btnToggleActivityDrawer');
  const drawer = document.getElementById('activityLogDrawer');
  if (toggleBtn) {
    const isOpen = Boolean(drawer && drawer.style.display !== 'none');
    toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    toggleBtn.innerHTML = `History (${sessionEvents.length}) ${isOpen ? '&#9652;' : '&#9662;'}`;
  }

  const listEl = document.getElementById('activityLogList');
  if (listEl) {
    listEl.innerHTML = '';
    if (!sessionEvents.length) {
      listEl.innerHTML = '<div class="activity-log-row">No actions logged yet.</div>';
    } else {
      sessionEvents.slice(0, 40).forEach(ev => {
        const row = document.createElement('div');
        row.className = `activity-log-row kind-${ev.kind || 'play'}`;
        row.innerHTML = `<span class="activity-log-time">${formatActivityTime(ev.ts)}</span><span><strong>${escapeHtmlStr(ev.actorName)}</strong> ${escapeHtmlStr(ev.text)}</span>`;
        listEl.appendChild(row);
      });
    }
  }
}

function mergeActivityEvents(incomingList) {
  if (!Array.isArray(incomingList)) return;
  const scopeKey = getCurrentActivityScopeKey();
  const inMultiSession = isInActiveMultiplayerSession();
  const curGame = getCurrentSessionGameNum();
  const byId = new Map();
  activityEvents.forEach(ev => {
    if (ev && ev.id && (!ev.roomCode || ev.roomCode === scopeKey) && (!inMultiSession || !ev.sessionGame || ev.sessionGame === curGame)) {
      byId.set(ev.id, ev);
    }
  });
  incomingList.forEach(ev => {
    if (!ev || !ev.id || !ev.text) return;
    if (ev.roomCode && ev.roomCode !== scopeKey) return;
    if (inMultiSession && ev.sessionGame && ev.sessionGame !== curGame) return;
    if (!byId.has(ev.id)) {
      byId.set(ev.id, {
        id: String(ev.id),
        ts: Number(ev.ts) || Date.now(),
        actorId: String(ev.actorId || ''),
        actorName: String(ev.actorName || 'Player'),
        text: String(ev.text),
        kind: String(ev.kind || 'play'),
        roomCode: String(ev.roomCode || scopeKey),
        sessionGame: Number(ev.sessionGame) || curGame
      });
    }
  });
  activityEvents = Array.from(byId.values())
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 50);
  renderActivityBar();
}

function applyIncomingActivityStatusMap(statusMap) {
  if (!isInActiveMultiplayerSession()) return;
  const curGame = getCurrentSessionGameNum();
  const next = {};
  if (statusMap && typeof statusMap === 'object') {
    Object.entries(statusMap).forEach(([pid, entry]) => {
      if (!entry || !entry.statusText) return;
      if (entry.roomCode && entry.roomCode !== roomCode) return;
      if (entry.sessionGame && entry.sessionGame !== curGame) return;
      next[pid] = entry;
    });
  }
  if (activityStatusMap[localClientId] && activityStatusMap[localClientId].statusText) {
    next[localClientId] = activityStatusMap[localClientId];
  }
  activityStatusMap = next;
  renderActivityBar();
}

function applyIncomingActivityEvents(eventsList) {
  if (!isInActiveMultiplayerSession()) return;
  if (Array.isArray(eventsList) && eventsList.length === 0) {
    activityEvents = [];
    renderActivityBar();
    return;
  }
  mergeActivityEvents(eventsList);
}

function setMyActivityStatus(statusText) {
  if (isSpectatorMode()) return;
  const clean = String(statusText || '').trim();
  const actorName = getLocalActorName();
  const scopeKey = getCurrentActivityScopeKey();
  const curGame = getCurrentSessionGameNum();
  if (clean) {
    activityStatusMap[localClientId] = {
      playerId: localClientId,
      playerName: actorName,
      statusText: clean,
      roomCode: scopeKey,
      sessionGame: curGame,
      updatedAt: Date.now()
    };
  } else {
    delete activityStatusMap[localClientId];
  }
  renderActivityBar();

  if (!isInActiveMultiplayerSession()) return;
  if (typeof __ensureFirebaseBridgeBound === 'function') __ensureFirebaseBridgeBound();
  if (__fbRoomBridge && typeof __fbRoomBridge.pushActivityStatus === 'function') {
    __fbRoomBridge.pushActivityStatus(localClientId, actorName, clean, curGame);
  }
  const msg = {
    type: 'ACTIVITY_STATUS',
    roomCode,
    sessionGame: curGame,
    playerId: localClientId,
    playerName: actorName,
    statusText: clean,
    updatedAt: Date.now()
  };
  publishRoomRelayMessage(msg);
  if (roomMode === 'ONLINE' && connections.length) {
    connections.forEach(c => { if (c.open) c.send(msg); });
  }
}

function recordTableAction(text, kind = 'play') {
  if (isSpectatorMode()) return;
  const cleanText = String(text || '').trim();
  if (!cleanText) return;
  const scopeKey = getCurrentActivityScopeKey();
  const curGame = getCurrentSessionGameNum();
  const ev = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ts: Date.now(),
    actorId: localClientId,
    actorName: getLocalActorName(),
    text: cleanText,
    kind,
    roomCode: scopeKey,
    sessionGame: curGame
  };
  mergeActivityEvents([ev]);

  if (!isInActiveMultiplayerSession()) return;
  if (typeof __ensureFirebaseBridgeBound === 'function') __ensureFirebaseBridgeBound();
  if (__fbRoomBridge && typeof __fbRoomBridge.pushActivityEvent === 'function') {
    __fbRoomBridge.pushActivityEvent(ev);
  }
  const msg = { type: 'ACTIVITY_EVENT', roomCode, sessionGame: curGame, event: ev };
  publishRoomRelayMessage(msg);
  if (roomMode === 'ONLINE' && connections.length) {
    connections.forEach(c => { if (c.open) c.send(msg); });
  }
}

/* Fullscreen, Orientation Centering & Tabletop Drag Panning */
// ============================================================================
// 3. Fullscreen, Table Gear Menu & Responsive Device / Orientation Layout
// ============================================================================
function isAppFullscreen() {
  return Boolean(
    document.fullscreenElement ||
    document.webkitFullscreenElement ||
    document.msFullscreenElement
  );
}

function updateFullscreenUI() {
  const active = isAppFullscreen();
  document.body.classList.toggle('is-fullscreen', active);
  const lobbyBtn = document.getElementById('btnLobbyFullscreen');
  if (lobbyBtn) {
    lobbyBtn.classList.toggle('active-pill', active);
    lobbyBtn.textContent = active ? '\u2715 Exit Full' : '\u26F6 Fullscreen';
    lobbyBtn.title = active ? 'Exit Fullscreen Mode' : 'Enter Fullscreen Mode';
  }
  const menuBtn = document.getElementById('btnFullscreenToggle');
  if (menuBtn) {
    menuBtn.classList.toggle('is-active', active);
    menuBtn.innerHTML = active
      ? '<span>\u2715 Exit Fullscreen</span><span class="lib-ctx-meta">Active</span>'
      : '<span>\u26F6 Enter Fullscreen</span><span class="lib-ctx-meta">View</span>';
    menuBtn.title = active ? 'Exit Fullscreen Mode' : 'Enter Fullscreen Mode';
  }
}

function closeTableSettingsMenu(restoreFocus = false) {
  const menu = document.getElementById('tableSettingsMenu');
  const trigger = document.getElementById('btnSettingsMenu');
  const wasOpen = Boolean(menu && menu.style.display !== 'none');
  if (menu) {
    menu.style.display = 'none';
    menu.setAttribute('aria-hidden', 'true');
  }
  if (trigger) {
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus && wasOpen && typeof trigger.focus === 'function') {
      trigger.focus();
    }
  }
}

function openTableSettingsMenu() {
  if (isSpectatorMode()) return;
  const menu = document.getElementById('tableSettingsMenu');
  const trigger = document.getElementById('btnSettingsMenu');
  if (!menu || !trigger) return;
  hidePreview();
  closeLibrarySearchContextMenu(false);
  const tableCtx = document.getElementById('ctxMenu');
  if (tableCtx) tableCtx.style.display = 'none';

  updateFullscreenUI();
  const rect = trigger.getBoundingClientRect();
  menu.setAttribute('aria-hidden', 'false');
  trigger.setAttribute('aria-expanded', 'true');
  clampContextMenuToViewport(menu, rect.right, rect.bottom + 6, 8);
}

function toggleTableSettingsMenu() {
  const menu = document.getElementById('tableSettingsMenu');
  if (menu && menu.style.display !== 'none') {
    closeTableSettingsMenu(false);
  } else {
    openTableSettingsMenu();
  }
}

async function requestAppFullscreen(silent = false) {
  if (isAppFullscreen()) {
    updateFullscreenUI();
    return true;
  }
  const target = document.documentElement;
  const req = target && (target.requestFullscreen || target.webkitRequestFullscreen || target.msRequestFullscreen);
  if (typeof req !== 'function') {
    if (!silent) {
      showToast('Fullscreen is restricted by this browser. On iOS, use Share -> Add to Home Screen.');
    }
    return false;
  }
  try {
    const result = req.call(target, { navigationUI: 'hide' });
    if (result && typeof result.then === 'function') await result;
    updateFullscreenUI();
    scheduleCenterTableViewport(false);
    return true;
  } catch (err) {
    try {
      const fallback = req.call(target);
      if (fallback && typeof fallback.then === 'function') await fallback;
      updateFullscreenUI();
      scheduleCenterTableViewport(false);
      return true;
    } catch (e) {
      if (!silent) {
        showToast('Could not enter fullscreen. Tap Fullscreen again or use Add to Home Screen.');
      }
      return false;
    }
  }
}

async function exitAppFullscreen() {
  if (!isAppFullscreen()) {
    updateFullscreenUI();
    return;
  }
  const exitFn = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
  if (typeof exitFn !== 'function') return;
  try {
    const res = exitFn.call(document);
    if (res && typeof res.then === 'function') await res;
  } catch (e) {}
  updateFullscreenUI();
  scheduleCenterTableViewport(false);
}

function toggleFullscreen() {
  if (isAppFullscreen()) exitAppFullscreen();
  else requestAppFullscreen(false);
}

function getViewportDimensions() {
  const vv = window.visualViewport;
  const width = (vv && vv.width) ? vv.width : (window.innerWidth || document.documentElement.clientWidth || 1024);
  const height = (vv && vv.height) ? vv.height : (window.innerHeight || document.documentElement.clientHeight || 768);
  return { width, height };
}

function detectDeviceLayoutProfile() {
  const { width, height } = getViewportDimensions();
  const finePointer = isFinePointer();
  const coarsePointer = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const uaMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || '');
  const touchCapable = (navigator.maxTouchPoints || 0) > 0 || coarsePointer;
  const minDim = Math.min(width, height);

  let device = 'desktop';
  if ((uaMobile || coarsePointer) && minDim < 680) {
    device = 'mobile';
  } else if (width < 680 || (touchCapable && height <= 500)) {
    device = 'mobile';
  } else if (width < 1024 || (touchCapable && !finePointer && width < 1200)) {
    device = 'tablet';
  } else {
    device = 'desktop';
  }

  let screenTier = 'lg';
  if (width < 720) screenTier = 'sm';
  else if (width < 1180) screenTier = 'md';
  else if (width < 1560) screenTier = 'lg';
  else screenTier = 'xl';

  return { device, screenTier, width, height, portrait: height >= width };
}

function applyDeviceLayoutProfile() {
  const profile = detectDeviceLayoutProfile();
  const root = document.documentElement;
  const targets = [root, document.body].filter(Boolean);
  targets.forEach(el => {
    el.classList.remove('device-mobile', 'device-tablet', 'device-desktop', 'screen-sm', 'screen-md', 'screen-lg', 'screen-xl');
    el.classList.add(`device-${profile.device}`, `screen-${profile.screenTier}`);
    el.setAttribute('data-device', profile.device);
    el.setAttribute('data-screen', profile.screenTier);
  });

  if (root) {
    if (profile.device === 'desktop') {
      const scaleW = profile.width / 1180;
      const scaleH = profile.height / 680;
      const uiScale = Math.max(1.05, Math.min(2.45, Math.min(scaleW, scaleH)));
      const handCardH = Math.round(Math.max(118, Math.min(230, profile.height * 0.145)));
      const bfCardH = Math.round(Math.max(96, Math.min(210, profile.height * 0.115)));
      const dockW = Math.round(Math.max(106, Math.min(195, 96 * uiScale)));
      const manaW = Math.round(Math.max(360, Math.min(620, 320 * uiScale)));
      const previewW = Math.round(Math.max(255, Math.min(460, 225 * uiScale)));

      root.style.setProperty('--ui-scale', uiScale.toFixed(3));
      root.style.setProperty('--desktop-card-h', `${bfCardH}px`);
      root.style.setProperty('--desktop-hand-card-h', `${handCardH}px`);
      root.style.setProperty('--desktop-dock-w', `${dockW}px`);
      root.style.setProperty('--desktop-mana-w', `${manaW}px`);
      root.style.setProperty('--desktop-preview-w', `${previewW}px`);
    } else {
      root.style.setProperty('--ui-scale', '1');
      root.style.removeProperty('--desktop-card-h');
      root.style.removeProperty('--desktop-hand-card-h');
      root.style.removeProperty('--desktop-dock-w');
      root.style.removeProperty('--desktop-mana-w');
      root.style.removeProperty('--desktop-preview-w');
    }
  }

  const badge = document.getElementById('deviceProfileBadge');
  if (badge) {
    const labelMap = {
      desktop: `Desktop (${Math.round(profile.width)}×${Math.round(profile.height)})`,
      tablet: 'Tablet View',
      mobile: 'Mobile View'
    };
    badge.textContent = labelMap[profile.device] || 'Desktop View';
    badge.style.display = 'inline-flex';
  }
  return profile;
}

function isPortraitOrientation() {
  const { width, height } = getViewportDimensions();
  return height >= width;
}

function updateTablePanOverlayState() {
  const profile = applyDeviceLayoutProfile();
  const stage = document.getElementById('tableStage');
  const vp = document.getElementById('tableViewport');
  const portrait = profile.portrait;
  const landscape = !portrait;

  if (stage) {
    stage.classList.toggle('is-portrait', portrait);
    stage.classList.toggle('is-landscape', landscape);
  }
  document.body.classList.toggle('is-portrait', portrait);
  document.body.classList.toggle('is-landscape', landscape);

  if (vp && vp.scrollLeft !== 0) {
    vp.scrollLeft = 0;
  }
}

function centerTableViewport(smooth = false, resetTop = false) {
  const vp = document.getElementById('tableViewport');
  if (!vp) return;
  const maxTop = Math.max(0, vp.scrollHeight - vp.clientHeight);
  const targetTop = resetTop ? 0 : Math.max(0, Math.min(vp.scrollTop, maxTop));
  if (typeof vp.scrollTo === 'function') {
    vp.scrollTo({ left: 0, top: targetTop, behavior: smooth ? 'smooth' : 'auto' });
  } else {
    vp.scrollLeft = 0;
    vp.scrollTop = targetTop;
  }
  updateTablePanOverlayState();
}

function scheduleCenterTableViewport(smooth = false) {
  if (window.scrollX !== 0 || window.scrollY !== 0) {
    window.scrollTo(0, 0);
  }
  updateTablePanOverlayState();
  requestAnimationFrame(() => {
    centerTableViewport(smooth, true);
    clearTimeout(tableCenterTimer);
    tableCenterTimer = setTimeout(() => {
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
      updateTablePanOverlayState();
      centerTableViewport(false, false);
    }, 180);
  });
}

function handleViewportOrientationChange(forceReflow = false) {
  const nowPortrait = isPortraitOrientation();
  const changed = lastOrientationIsPortrait !== null && lastOrientationIsPortrait !== nowPortrait;
  lastOrientationIsPortrait = nowPortrait;
  updateTablePanOverlayState();
  if (forceReflow || changed) {
    scheduleCenterTableViewport(false);
    setTimeout(() => {
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
      updateTablePanOverlayState();
      centerTableViewport(false, false);
    }, 340);
  }
}

function initTableViewportDragPan() {
  const vp = document.getElementById('tableViewport');
  if (!vp) return;

  const INTERACTIVE_SEL = '.card, button, input, select, textarea, label, a, .zone-pile, .zone-open, .pill, .life-btn, .scroll-nav-btn';
  let panState = {
    active: false,
    dragging: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    startLeft: 0,
    startTop: 0
  };

  const endPan = () => {
    if (!panState.active) return;
    if (panState.pointerId !== null && vp.hasPointerCapture && vp.hasPointerCapture(panState.pointerId)) {
      try { vp.releasePointerCapture(panState.pointerId); } catch (e) {}
    }
    panState.active = false;
    panState.dragging = false;
    panState.pointerId = null;
    vp.classList.remove('is-panning');
    updateTablePanOverlayState();
  };

  vp.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') return;
    if (e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest(INTERACTIVE_SEL)) return;
    panState = {
      active: true,
      dragging: false,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: vp.scrollLeft,
      startTop: vp.scrollTop
    };
  });

  vp.addEventListener('pointermove', (e) => {
    if (!panState.active || e.pointerId !== panState.pointerId) return;
    const dx = e.clientX - panState.startX;
    const dy = e.clientY - panState.startY;
    if (!panState.dragging && Math.hypot(dx, dy) > 4) {
      panState.dragging = true;
      vp.classList.add('is-panning');
      if (vp.setPointerCapture) {
        try { vp.setPointerCapture(e.pointerId); } catch (err) {}
      }
    }
    if (panState.dragging) {
      e.preventDefault();
      vp.scrollLeft = panState.startLeft - dx;
      vp.scrollTop = panState.startTop - dy;
      updateTablePanOverlayState();
    }
  });

  vp.addEventListener('pointerup', endPan);
  vp.addEventListener('pointercancel', endPan);
  vp.addEventListener('scroll', () => {
    updateTablePanOverlayState();
    requestAnimationFrame(renderTableArrows);
  }, { passive: true });
}

/* Invite Code & URL Deep-Link Helpers */
// ============================================================================
// 4. Invites, Staging Lobby, Seating Roll & Permissions
// ============================================================================
function buildInviteUrl() {
  const url = new URL(window.location.href.split('#')[0]);
  url.searchParams.set('room', roomCode);
  url.searchParams.set('fmt', selectedFormat);
  return url.toString();
}

function copyInviteCodeOnly() {
  if (!roomCode) return;
  navigator.clipboard && navigator.clipboard.writeText(roomCode);
  showToast('Copied invite code: ' + roomCode);
}

function copyInviteLink() {
  if (!roomCode) return;
  const link = buildInviteUrl();
  navigator.clipboard && navigator.clipboard.writeText(link);
  showToast('Copied invite link for ' + getFmt().label + ' (' + roomCode + ').');
}

function syncLobbyInviteUiState() {
  const codeVal = (document.getElementById('roomCodeInput').value || '').trim().toUpperCase();
  const joinBtn = document.getElementById('btnJoinRoom');
  const specBtn = document.getElementById('btnSpectateRoom');
  const hostBtn = document.getElementById('btnHostRoom');
  if (!joinBtn || !hostBtn) return;
  if (codeVal.length >= 4) {
    joinBtn.textContent = `Join ${codeVal}`;
    if (specBtn) specBtn.textContent = `\uD83D\uDC41 Spectate ${codeVal}`;
    hostBtn.textContent = '+ Host Separate New Room';
    hostBtn.style.opacity = '0.72';
  } else {
    joinBtn.textContent = 'Join Room';
    if (specBtn) specBtn.textContent = '\uD83D\uDC41 Spectate';
    hostBtn.textContent = '+ Host New Room';
    hostBtn.style.opacity = '1';
  }
}

function checkUrlInviteParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    const fmtParam = (params.get('fmt') || '').toUpperCase();
    const roomParam = (params.get('room') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (fmtParam && FORMAT_CONFIGS[fmtParam]) {
      selectFormat(fmtParam);
    }
    if (roomParam) {
      const cleanCode = roomParam.slice(0, 6);
      document.getElementById('roomCodeInput').value = cleanCode;
      syncLobbyInviteUiState();
      showNetBanner(`Invite link for <strong>${getFmt().label}</strong> room <strong>${cleanCode}</strong> ready! Enter your Display Name above and click <strong>Join ${cleanCode}</strong>.`);
      const nameInput = document.getElementById('playerNameInput');
      if (nameInput) nameInput.focus();
    }
  } catch (e) {}
}

/* Full-Table & Ready-Check Gated High-Roll Seating Assignment */
function rollDieValue(sides) {
  const max = Math.max(2, Math.min(1000, Math.trunc(Number(sides) || 20)));
  if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    return (arr[0] % max) + 1;
  }
  return Math.floor(Math.random() * max) + 1;
}

function rollD20Value() {
  return rollDieValue(20);
}

function isTableFull() {
  const fmt = getFmt();
  return stagingState.players.length >= fmt.maxSeats;
}

function areAllPlayersReady() {
  return isTableFull() && stagingState.players.every(p => Boolean(p.ready));
}

function setLocalPlayerReady(isReady) {
  const me = stagingState.players.find(p => p.id === localClientId);
  if (!me || stagingState.rolling) return;
  me.ready = Boolean(isReady);
  renderStagingLobby();
  __ensureFirebaseBridgeBound();

  if (__fbRoomBridge && typeof __fbRoomBridge.pushPlayerReady === 'function') {
    __fbRoomBridge.pushPlayerReady(localClientId, me.ready);
  }
  publishRoomRelayMessage({ type: 'SET_READY', playerId: localClientId, ready: me.ready });
  connections.forEach(c => {
    if (c.open) c.send({ type: 'SET_READY', playerId: localClientId, ready: me.ready });
  });
  if (isRoomHost) {
    broadcastStaging();
  }
}

function openAppConfirmModal({ title, message, confirmLabel = 'Confirm', confirmClass = 'danger', onConfirm }) {
  hidePreview();
  closeLibrarySearchContextMenu(false);
  appConfirmCallback = typeof onConfirm === 'function' ? onConfirm : null;
  const titleEl = document.getElementById('appConfirmTitle');
  const msgEl = document.getElementById('appConfirmMessage');
  const okBtn = document.getElementById('btnAppConfirmOk');
  if (titleEl) titleEl.textContent = title || 'Confirm Action';
  if (msgEl) msgEl.textContent = message || '';
  if (okBtn) {
    okBtn.textContent = confirmLabel;
    okBtn.className = confirmClass;
  }
  const modal = document.getElementById('appConfirmModal');
  if (modal) modal.style.display = 'flex';
}

function executeHostNewGameReset() {
  const fmt = getFmt();
  if (!stagingState.players.length) {
    gameState.seats.slice(0, fmt.maxSeats).forEach((s, idx) => {
      if (s.ownerId) {
        stagingState.players.push({
          id: s.ownerId,
          peerId: s.ownerId === localClientId ? myPeerId : null,
          name: s.name,
          isHost: s.ownerId === localClientId,
          ready: false,
          roll: null,
          tieBreak: 0,
          assignedSeat: idx
        });
      }
    });
  } else {
    stagingState.players.forEach(p => {
      p.ready = false;
      p.roll = null;
      p.tieBreak = 0;
      p.assignedSeat = null;
    });
  }

  stagingState.format = selectedFormat;
  stagingState.started = false;
  stagingState.isNewGameReset = true;
  stagingState.gameNumber = (stagingState.gameNumber || 1) + 1;
  stagingState.rolling = false;

  gameState.format = selectedFormat;
  gameState.phaseIdx = 0;
  gameState.combat = createEmptyCombatState();
  gameState.stack = [];
  gameState.targets = [];
  gameState.priority = createDefaultPriorityState(0);
  gameState.lastReveal = null;
  gameState.continuousEffects = [];
  gameState.disabledEffectIds = [];
  pendingTriggers = [];
  undoStack = [];
  updateUndoButton();
  resetCombatUiState();
  gameState.seats = [0, 1, 2, 3].map(i => createDefaultSeat(i, `Seat ${i + 1} (Pending)`));
  turnSeat = 0;
  turnCount = 1;
  focusedSeat = null;
  activityEvents = [];
  activityStatusMap = {};
  lastLocalZoneActivityDesc = '';
  lastLocalZoneWasPrivate = false;
  if (__fbRoomBridge && typeof __fbRoomBridge.clearActivity === 'function') {
    __fbRoomBridge.clearActivity();
  }

  openStagingLobby();
  broadcastStaging();
}

function hostStartNewGameReset() {
  if (!isMultiplayerLockedMode()) return;
  if (roomMode === 'ONLINE' && !isRoomHost) {
    showToast('Only the room host can initiate a New Game seating reset.');
    return;
  }
  const fmt = getFmt();
  openAppConfirmModal({
    title: `New ${fmt.label} Game`,
    message: `Start a new ${fmt.label} game? All boards will reset to ${fmt.startingLife} life and every player must check Ready before seating & turn order are re-randomized.`,
    confirmLabel: 'Start New Game',
    confirmClass: 'warning',
    onConfirm: executeHostNewGameReset
  });
}

function computeSeatingFromRolls(playersList) {
  const rolled = playersList.map(p => ({
    ...p,
    roll: rollD20Value(),
    tieBreak: Math.floor(Math.random() * 10000)
  }));

  rolled.sort((a, b) => (b.roll - a.roll) || (b.tieBreak - a.tieBreak));
  rolled.forEach((p, idx) => {
    p.assignedSeat = idx;
  });
  return rolled;
}

function applySeatingToTable(seatedPlayers) {
  const fmt = getFmt();
  const newSeats = [0, 1, 2, 3].map(i => createDefaultSeat(i, `Seat ${i + 1} (Open)`));

  seatedPlayers.forEach((p, idx) => {
    if (idx < fmt.maxSeats) {
      newSeats[idx] = createDefaultSeat(idx, p.name, p.id);
      newSeats[idx].seatingRoll = p.roll;
      if (p.id === localClientId) {
        mySeat = idx;
        activeSeat = idx;
      }
    }
  });

  gameState.format = selectedFormat;
  gameState.phaseIdx = 0;
  gameState.combat = createEmptyCombatState();
  gameState.stack = [];
  gameState.targets = [];
  gameState.priority = createDefaultPriorityState(0);
  gameState.lastReveal = null;
  gameState.continuousEffects = [];
  gameState.disabledEffectIds = [];
  pendingTriggers = [];
  undoStack = [];
  updateUndoButton();
  resetCombatUiState();
  gameState.seats = newSeats;
  turnSeat = 0;
  turnCount = 1;
  stagingState.started = true;
}

function openStagingLobby() {
  hidePreview();
  document.getElementById('lobby').style.display = 'none';
  document.getElementById('app').style.display = 'none';
  document.getElementById('stagingModal').style.display = 'flex';
  renderStagingLobby();
}

function renderStagingLobby() {
  const fmt = getFmt();
  const requiredSeats = fmt.maxSeats; // 2 for Cali Commander & 1v1 60-Card; 4 for Commander 4-Pod
  const joinedCount = Math.min(requiredSeats, stagingState.players.length);
  const tableFull = stagingState.players.length >= requiredSeats;
  const readyCount = stagingState.players.filter(p => p.ready).length;
  const allReady = tableFull && stagingState.players.slice(0, requiredSeats).every(p => Boolean(p.ready));

  const titleEl = document.getElementById('stagingModalTitle');
  titleEl.textContent = stagingState.isNewGameReset
    ? `New Game #${stagingState.gameNumber} — Ready Check & Re-Seating`
    : `${fmt.label} — Pod Lobby & Seating Roll`;

  const fmtBadge = document.getElementById('stagingFormatBadge');
  fmtBadge.textContent = `${fmt.label} (${fmt.startingLife} Life • ${requiredSeats}P)`;
  fmtBadge.className = fmt.badgeClass;

  const fillBadge = document.getElementById('stagingSeatFillBadge');
  fillBadge.textContent = `${joinedCount} / ${requiredSeats} Players`;
  fillBadge.className = tableFull ? 'badge live' : 'badge';

  const readyBadge = document.getElementById('stagingReadyCountBadge');
  readyBadge.textContent = `${readyCount} / ${requiredSeats} Ready`;
  readyBadge.className = allReady ? 'badge live' : 'badge';

  document.getElementById('stagingInviteCode').textContent = roomCode;
  const statusBadge = document.getElementById('stagingRoomStatus');
  statusBadge.textContent = roomMode === 'ONLINE' ? 'LIVE' : 'SYNC';
  statusBadge.className = roomMode === 'ONLINE' ? 'badge live' : 'badge';

  const sub = document.getElementById('stagingSubText');
  const rollBtn = document.getElementById('btnRollAndSeatNow');
  const needText = requiredSeats === 2 ? '2 players (1v1)' : '4 players (4-Pod)';

  if (roomMode === 'ONLINE' && !isRoomHost) {
    if (!tableFull) {
      sub.innerHTML = `This format needs <strong>${needText}</strong> (${joinedCount}/${requiredSeats} joined). Check your <strong>Ready</strong> box while waiting for the remaining player${requiredSeats - joinedCount === 1 ? '' : 's'}.`;
      rollBtn.disabled = true;
      rollBtn.textContent = `Waiting for Players (${joinedCount}/${requiredSeats})`;
    } else if (!allReady) {
      sub.innerHTML = `All ${requiredSeats} players joined (${joinedCount}/${requiredSeats})! Check your <strong>Ready</strong> box (${readyCount}/${requiredSeats} Ready) so the host can roll for seating.`;
      rollBtn.disabled = true;
      rollBtn.textContent = `Waiting for Ready (${readyCount}/${requiredSeats})`;
    } else {
      sub.innerHTML = `All ${requiredSeats} players are in and Ready! Waiting for the host to roll d20s for seating &amp; turn order.`;
      rollBtn.disabled = true;
      rollBtn.textContent = `All Ready (${readyCount}/${requiredSeats}) — Host Rolling...`;
    }
  } else {
    if (!tableFull) {
      sub.innerHTML = `This format needs <strong>${needText}</strong> (${joinedCount}/${requiredSeats} joined). Share invite code <strong>${roomCode}</strong> until all ${requiredSeats} players join and check <strong>Ready</strong> (${readyCount}/${requiredSeats}).`;
      rollBtn.disabled = true;
      rollBtn.textContent = `🎲 Waiting for Players (${joinedCount}/${requiredSeats})`;
    } else if (!allReady) {
      sub.innerHTML = `All ${requiredSeats} players joined (${joinedCount}/${requiredSeats})! Waiting for everyone to check Ready (${readyCount}/${requiredSeats} Ready).`;
      rollBtn.disabled = true;
      rollBtn.textContent = `🎲 Waiting for Ready (${readyCount}/${requiredSeats})`;
    } else {
      sub.innerHTML = `All ${requiredSeats} players are in and Ready! Click below to roll d20s for Seats 1–${requiredSeats} and turn order.`;
      rollBtn.disabled = stagingState.rolling;
      rollBtn.textContent = stagingState.rolling
        ? 'Rolling d20s...'
        : (stagingState.isNewGameReset ? `🎲 Randomize New Seating (${requiredSeats}P)` : `🎲 Roll for Seating (${requiredSeats}P)`);
    }
  }

  const list = document.getElementById('stagingPlayersList');
  list.innerHTML = '';

  // Render all required seat slots (1..maxSeats) so empty open slots are clearly visible
  for (let slot = 0; slot < requiredSeats; slot++) {
    const p = stagingState.players[slot];
    if (!p) {
      const emptyRow = document.createElement('div');
      emptyRow.className = 'staging-player-row empty-slot';
      emptyRow.innerHTML = `
        <div style="display:flex; align-items:center; gap:8px;">
          <span style="color:var(--muted); font-weight:700;">Player Slot ${slot + 1}</span>
          <span class="badge lock">Open Seat</span>
        </div>
        <span style="font-size:11px; color:var(--muted);">Waiting for player to join with code <strong>${roomCode}</strong>...</span>
      `;
      list.appendChild(emptyRow);
      continue;
    }

    const isMe = p.id === localClientId;

    const row = document.createElement('div');
    row.className = 'staging-player-row' + (p.ready ? ' is-ready' : '');

    const leftHtml = `
      <div style="display:flex; align-items:center; gap:8px;">
        <strong>${p.name}</strong>
        ${isMe ? '<span class="badge">YOU</span>' : ''}
        ${p.isHost ? '<span class="badge live">HOST</span>' : ''}
      </div>
    `;

    const rightWrap = document.createElement('div');
    rightWrap.style.cssText = 'display:flex; align-items:center; gap:8px; flex-wrap:wrap;';

    const validRoll = (typeof p.roll === 'number' && !Number.isNaN(p.roll)) ? p.roll : null;
    const validSeat = (typeof p.assignedSeat === 'number' && !Number.isNaN(p.assignedSeat)) ? p.assignedSeat : null;
    if (validRoll !== null) {
      const dPill = document.createElement('span');
      dPill.className = 'dice-pill' + (stagingState.rolling ? ' rolling' : '');
      dPill.innerHTML = `🎲 Rolled: ${validRoll}${validSeat !== null && !stagingState.rolling ? ` &rarr; Seat ${validSeat + 1}` : ''}`;
      rightWrap.appendChild(dPill);
    }

    if (isMe) {
      const label = document.createElement('label');
      label.className = 'ready-check-label' + (p.ready ? ' checked' : '');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(p.ready);
      cb.disabled = stagingState.rolling;
      cb.addEventListener('change', () => setLocalPlayerReady(cb.checked));
      const span = document.createElement('span');
      span.textContent = p.ready ? 'Ready!' : 'Check Ready';
      label.appendChild(cb);
      label.appendChild(span);
      rightWrap.appendChild(label);
    } else {
      const statusTag = document.createElement('span');
      statusTag.className = 'ready-status-tag ' + (p.ready ? 'yes' : 'no');
      statusTag.textContent = p.ready ? '✓ Ready' : 'Not Ready';
      rightWrap.appendChild(statusTag);
    }

    row.innerHTML = leftHtml;
    row.appendChild(rightWrap);
    list.appendChild(row);
  }
}

function executeMultiplayerSeatingRoll() {
  if (stagingState.rolling) return;
  if (roomMode === 'ONLINE' && !isRoomHost) {
    showToast('Only the host can roll for seating.');
    return;
  }
  if (!isTableFull()) {
    showToast(`Waiting for all ${getFmt().maxSeats} players to join before rolling.`);
    return;
  }
  if (!areAllPlayersReady()) {
    showToast('All players must check Ready before rolling for seating.');
    return;
  }

  stagingState.rolling = true;
  renderStagingLobby();
  broadcastStaging();

  let ticks = 0;
  const anim = setInterval(() => {
    ticks++;
    stagingState.players.forEach(p => { p.roll = rollD20Value(); });
    renderStagingLobby();
    if (ticks >= 6) {
      clearInterval(anim);
      stagingState.rolling = false;
      const finalOrder = computeSeatingFromRolls(stagingState.players);
      stagingState.players = finalOrder;
      applySeatingToTable(finalOrder);
      renderStagingLobby();
      broadcastStaging();

      setTimeout(() => {
        document.getElementById('stagingModal').style.display = 'none';
        applyModeChrome();
        showTableScreen();
        renderAll();
        broadcastState();
        const fmt = getFmt();
        const seat1 = gameState.seats[0];
        const skipNote = fmt.firstPlayerSkipsDraw ? ' (1st player skips Turn 1 draw step)' : '';
        showToast(`${seat1.name} rolled highest (${seat1.seatingRoll}) and takes Seat 1${skipNote}.`);
      }, 950);
    }
  }, 110);
}

/* Exclusive Seat Control & Temporary Delegation Helpers */
function isSpectatorMode() {
  return roomMode === 'SPECTATE';
}

function isMultiplayerLockedMode() {
  return roomMode === 'ONLINE' || roomMode === 'SYNC';
}

function getEffectiveController(seatIdx) {
  const seat = gameState.seats[seatIdx];
  if (!seat) return seatIdx;
  return (seat.controlledBy !== null && seat.controlledBy !== undefined) ? seat.controlledBy : seatIdx;
}

function resetCombatUiState() {
  combatUiState = {
    mode: 'idle',
    seatIdx: null,
    pendingAttackerCardId: null,
    pendingAttackerCardIds: null,
    pendingAttackerSeatIdx: null,
    pendingBlockerCardId: null,
    pendingBlockerSeatIdx: null,
    targetSourceType: null,
    targetSourceId: null,
    targetSourceSeat: null,
    targetSourceName: '',
    attachCardId: null,
    attachSeatIdx: null,
    attachCardName: ''
  };
}

function canControlSeat(seatIdx) {
  if (isSpectatorMode()) return false;
  if (roomMode === 'FISHBOWL') return seatIdx === 0;
  if (!isMultiplayerLockedMode()) return true;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat) return false;
  return getEffectiveController(seatIdx) === mySeat;
}

function canViewHand(seatIdx) {
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat) return false;
  if (isSpectatorMode()) return Boolean(seat.handRevealedToAll);
  if (roomMode === 'FISHBOWL') return seatIdx === 0;
  if (!isMultiplayerLockedMode()) return true;
  if (seatIdx === mySeat) return true;
  if (canControlSeat(seatIdx)) return true;
  if (seat.handRevealedToAll) return true;
  return Array.isArray(seat.handViewers) && seat.handViewers.includes(mySeat);
}

function canViewDeck(seatIdx) {
  if (isSpectatorMode()) return false;
  if (roomMode === 'FISHBOWL') return seatIdx === 0;
  if (!isMultiplayerLockedMode()) return true;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat) return false;
  if (canControlSeat(seatIdx)) return true;
  return Array.isArray(seat.deckViewers) && seat.deckViewers.includes(mySeat);
}

function canViewSideboard(seatIdx) {
  if (isSpectatorMode()) return false;
  if (roomMode === 'FISHBOWL') return seatIdx === 0;
  if (!isMultiplayerLockedMode()) return true;
  return canControlSeat(seatIdx) || seatIdx === mySeat;
}

function getActionSeat() {
  if (roomMode === 'FISHBOWL') return 0;
  if (isMultiplayerLockedMode()) {
    if (canControlSeat(activeSeat)) return activeSeat;
    if (canControlSeat(mySeat)) return mySeat;
    return mySeat;
  }
  return activeSeat;
}

function assertSeatControl(seatIdx) {
  if (canControlSeat(seatIdx)) return true;
  if (isSpectatorMode()) {
    showToast('Spectator mode is read-only.');
    return false;
  }
  const seat = gameState.seats && gameState.seats[seatIdx];
  const ctrlIdx = getEffectiveController(seatIdx);
  const ctrlSeat = gameState.seats && gameState.seats[ctrlIdx];
  const ctrlName = ctrlSeat ? ctrlSeat.name : `Seat ${ctrlIdx + 1}`;
  showToast(`\uD83D\uDD12 ${seat ? seat.name : 'That seat'} is controlled by ${ctrlName}.`);
  return false;
}

function grantTemporaryControlTo(targetSeatIdx) {
  const mine = gameState.seats[mySeat];
  if (!mine || targetSeatIdx === mySeat) return;
  mine.controlledBy = targetSeatIdx;
  const targetName = gameState.seats[targetSeatIdx] ? gameState.seats[targetSeatIdx].name : ('Seat ' + (targetSeatIdx + 1));
  renderAll();
  broadcastState();
  showToast(`Granted temporary control of your board & zones to ${targetName}.`);
}

function returnControlOfSeat(seatIdx) {
  const seat = gameState.seats[seatIdx];
  if (!seat) return;
  if (seat.controlledBy !== mySeat && seatIdx !== mySeat) return;
  const wasReclaimed = seatIdx === mySeat;
  seat.controlledBy = null;
  if (activeSeat === seatIdx && !wasReclaimed) {
    activeSeat = mySeat;
  }
  renderAll();
  broadcastState();
  showToast(wasReclaimed
    ? 'Reclaimed full control of your board and zones.'
    : `Returned control of ${seat.name}'s board and zones.`);
}

function uid() {
  return 'c_' + Math.random().toString(36).slice(2, 10);
}

function classifyBoardRow(typeLine, name, meta) {
  const combined = ((typeLine || '') + ' ' + (meta || '') + ' ' + (name || '')).toLowerCase();
  if (/\bcreature\b/.test(combined)) return 'creatures';
  if (/\bland\b/.test(combined) || /\b(island|plains|swamp|mountain|forest|wastes|command tower|cradle|tropical|volcanic|taiga|tundra|underground|badlands|bayou|plateau|savannah|scrubland|fetch|spire|confluence|orchard)\b/.test(combined)) {
    return 'lands';
  }
  return 'misc';
}

/* Smooth & Hold-to-Scroll Helper for Floating Left/Right Buttons */
function bindScrollButton(btn, getTargetEl, direction) {
  if (!btn) return;
  let holdTimer = null;
  let holdInterval = null;

  const stepScroll = () => {
    const el = typeof getTargetEl === 'function' ? getTargetEl() : getTargetEl;
    if (!el) return;
    const step = Math.max(180, Math.round(el.clientWidth * 0.65));
    el.scrollBy({ left: direction * step, behavior: 'smooth' });
  };

  const stopHold = () => {
    clearTimeout(holdTimer);
    clearInterval(holdInterval);
    holdTimer = null;
    holdInterval = null;
  };

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    stepScroll();
  });

  btn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    stopHold();
    holdTimer = setTimeout(() => {
      holdInterval = setInterval(() => {
        const el = typeof getTargetEl === 'function' ? getTargetEl() : getTargetEl;
        if (el) el.scrollLeft += direction * 28;
      }, 24);
    }, 260);
  });

  btn.addEventListener('pointerup', stopHold);
  btn.addEventListener('pointerleave', stopHold);
  btn.addEventListener('pointercancel', stopHold);
}

// ============================================================================
// 5. Mode Launchers, Multiplayer Transport (Firebase + PeerJS + Relay) & Sync
// ============================================================================
function showTableScreen() {
  hidePreview();
  document.getElementById('lobby').style.display = 'none';
  document.getElementById('stagingModal').style.display = 'none';
  document.getElementById('app').style.display = 'flex';
  scheduleCenterTableViewport(false);
}

function getPrimarySeatIdx() {
  const fmt = getFmt();
  if (roomMode === 'FISHBOWL' || isSpectatorMode()) return 0;
  const raw = isMultiplayerLockedMode() ? mySeat : activeSeat;
  return (Number.isInteger(raw) && raw >= 0 && raw < fmt.maxSeats) ? raw : 0;
}

function toggleEdhBoardLayout() {
  edhLayoutMode = edhLayoutMode === 'mtgo' ? 'grid' : 'mtgo';
  try { localStorage.setItem('cts_edh_layout', edhLayoutMode); } catch (e) {}
  applyModeChrome();
  renderAll();
  showToast(edhLayoutMode === 'mtgo' ? 'Switched to MTGO Primary Board layout.' : 'Switched to 2\u00D72 Equal Grid layout.');
}

function applyModeChrome() {
  const fmt = getFmt();
  const isFish = roomMode === 'FISHBOWL';
  const isSpec = isSpectatorMode();
  const isMulti = isMultiplayerLockedMode();
  const canHostNewGame = isMulti && (roomMode === 'SYNC' || isRoomHost);

  document.body.classList.toggle('is-spectator', isSpec);

  const fBadge = document.getElementById('formatBadge');
  fBadge.textContent = `${fmt.label} (${fmt.startingLife})`;
  fBadge.className = fmt.badgeClass;

  document.getElementById('podViewControls').style.display = (isFish || isSpec) ? 'none' : 'flex';
  const layoutBtn = document.getElementById('btnToggleBoardLayout');
  if (layoutBtn) {
    const showLayoutToggle = !isFish && !isSpec && fmt.maxSeats > 2;
    layoutBtn.style.display = showLayoutToggle ? 'inline-flex' : 'none';
    layoutBtn.classList.toggle('active-pill', edhLayoutMode === 'mtgo');
    layoutBtn.innerHTML = edhLayoutMode === 'mtgo' ? '&#9707; MTGO View' : '&#8862; 2&times;2 Grid';
  }
  document.getElementById('seatSwitchWrap').style.display = (isFish || isSpec) ? 'none' : 'flex';
  document.getElementById('btnCmdDmg').style.display = (!isFish && !isSpec && fmt.hasCommander) ? 'inline-block' : 'none';
  document.getElementById('btnPermissions').style.display = (isMulti && !isSpec) ? 'flex' : 'none';
  document.getElementById('btnRevealMyHandAll').style.display = (isMulti && !isSpec) ? 'inline-block' : 'none';
  document.getElementById('btnNewGameReRoll').style.display = (canHostNewGame && !isSpec) ? 'flex' : 'none';

  const leaveSpecBtn = document.getElementById('btnLeaveSpectate');
  if (leaveSpecBtn) leaveSpecBtn.style.display = isSpec ? 'inline-flex' : 'none';
  const handDrawerEl = document.getElementById('handDrawer');
  if (handDrawerEl) handDrawerEl.style.display = isSpec ? 'none' : '';

  updateFullscreenUI();

  if (isMulti && !canViewHand(activeSeat)) {
    activeSeat = mySeat;
  }

  document.querySelectorAll('.focus-seat-btn').forEach(btn => {
    const s = parseInt(btn.getAttribute('data-seat'), 10);
    btn.style.display = s < fmt.maxSeats ? 'inline-block' : 'none';
  });
  document.querySelectorAll('.view-seat-btn').forEach(btn => {
    const s = parseInt(btn.getAttribute('data-seat'), 10);
    btn.style.display = s < fmt.maxSeats ? 'inline-block' : 'none';
    if (isMulti && s < fmt.maxSeats) {
      const viewable = canViewHand(s);
      btn.textContent = viewable ? `S${s + 1}` : `S${s + 1} \uD83D\uDD12`;
      btn.disabled = !viewable;
      btn.title = viewable ? `View Seat ${s + 1} hand` : `Seat ${s + 1}'s hand is hidden`;
    } else {
      btn.textContent = `S${s + 1}`;
      btn.disabled = false;
      btn.title = `Switch hand to Seat ${s + 1}`;
    }
  });

  const passTurnBtn = document.getElementById('btnNextTurn');
  if (passTurnBtn) {
    const canPass = !isSpec && (!isMulti || canControlSeat(turnSeat));
    passTurnBtn.disabled = !canPass;
    const turnOwner = gameState.seats && gameState.seats[turnSeat] ? gameState.seats[turnSeat].name : `Seat ${turnSeat + 1}`;
    passTurnBtn.title = canPass
      ? 'Pass turn to the next player'
      : `Waiting for ${turnOwner} to pass their turn`;
  }

  const myBadge = document.getElementById('mySeatBadge');
  if (isMulti) {
    myBadge.style.display = 'inline-block';
    const rollInfo = gameState.seats[mySeat] && gameState.seats[mySeat].seatingRoll
      ? ` (🎲${gameState.seats[mySeat].seatingRoll})`
      : '';
    myBadge.textContent = `You: S${mySeat + 1}${rollInfo}`;
  } else {
    myBadge.style.display = 'none';
  }
  const curPhase = TURN_PHASES[gameState.phaseIdx || 0] || TURN_PHASES[0];
  document.getElementById('turnCounterBadge').textContent = `Turn ${turnCount} • ${curPhase.short}`;
  updateControlAlertBar();
  renderActivityBar();
}

function updateControlAlertBar() {
  const bar = document.getElementById('controlAlertBar');
  const txt = document.getElementById('controlAlertText');
  const btn = document.getElementById('btnControlAlertAction');
  if (!isMultiplayerLockedMode()) {
    bar.style.display = 'none';
    return;
  }

  const controlledByMeIdx = gameState.seats.findIndex((s, i) => i !== mySeat && s.controlledBy === mySeat);
  if (controlledByMeIdx !== -1) {
    const targetSeat = gameState.seats[controlledByMeIdx];
    bar.style.display = 'flex';
    txt.innerHTML = `<strong>Temporary Control Active:</strong> You currently control <strong>${targetSeat.name}</strong> (Seat ${controlledByMeIdx + 1})'s board and all zones.`;
    btn.className = 'success';
    btn.textContent = `Return Control to ${targetSeat.name}`;
    btn.onclick = () => returnControlOfSeat(controlledByMeIdx);
    return;
  }

  const mySeatObj = gameState.seats[mySeat];
  if (mySeatObj && mySeatObj.controlledBy !== null && mySeatObj.controlledBy !== mySeat) {
    const holder = gameState.seats[mySeatObj.controlledBy];
    const holderName = holder ? holder.name : ('Seat ' + (mySeatObj.controlledBy + 1));
    bar.style.display = 'flex';
    txt.innerHTML = `<strong>Seat Delegated:</strong> <strong>${holderName}</strong> temporarily controls your board and zones until they return control.`;
    btn.className = 'warning';
    btn.textContent = 'Reclaim My Control';
    btn.onclick = () => returnControlOfSeat(mySeat);
    return;
  }

  bar.style.display = 'none';
}

function launchFishbowl() {
  if (!isFinePointer()) requestAppFullscreen(true);
  const nameEl = document.getElementById('playerNameInput');
  const customName = nameEl ? nameEl.value.trim() : '';
  mySeat = 0;
  activeSeat = 0;
  focusedSeat = 0;
  turnSeat = 0;
  turnCount = 1;
  gameState.format = selectedFormat;
  gameState.phaseIdx = 0;
  gameState.combat = createEmptyCombatState();
  gameState.stack = [];
  gameState.targets = [];
  gameState.priority = createDefaultPriorityState(0);
  gameState.lastReveal = null;
  gameState.continuousEffects = [];
  gameState.disabledEffectIds = [];
  pendingTriggers = [];
  undoStack = [];
  updateUndoButton();
  resetCombatUiState();
  gameState.seats = [0, 1, 2, 3].map(i => createDefaultSeat(i, i === 0 ? (customName || 'Fishbowl Pilot') : `Seat ${i + 1}`));
  roomMode = 'FISHBOWL';
  roomCode = '';
  activityEvents = [];
  activityStatusMap = {};
  activityBarForceVisible = null;
  const badge = document.getElementById('roomBadge');
  badge.textContent = 'FISH BOWL';
  badge.className = 'badge fish';
  applyModeChrome();
  showTableScreen();
  renderAll();
  openImportModal();
}

function launchLocalPod() {
  if (!isFinePointer()) requestAppFullscreen(true);
  const fmt = getFmt();
  const nameEl = document.getElementById('playerNameInput');
  const seatEl = document.getElementById('seatSelect');
  const customName = nameEl ? nameEl.value.trim() : '';
  mySeat = Math.min(fmt.maxSeats - 1, seatEl ? (parseInt(seatEl.value, 10) || 0) : 0);
  activeSeat = mySeat;
  focusedSeat = null;
  turnSeat = 0;
  turnCount = 1;
  gameState.format = selectedFormat;
  gameState.phaseIdx = 0;
  gameState.combat = createEmptyCombatState();
  gameState.stack = [];
  gameState.targets = [];
  gameState.priority = createDefaultPriorityState(0);
  gameState.lastReveal = null;
  gameState.continuousEffects = [];
  gameState.disabledEffectIds = [];
  pendingTriggers = [];
  undoStack = [];
  updateUndoButton();
  resetCombatUiState();
  gameState.seats = [0, 1, 2, 3].map(i => createDefaultSeat(i, i === mySeat && customName ? customName : `Seat ${i + 1}`));
  roomMode = 'LOCAL';
  roomCode = '';
  activityEvents = [];
  activityStatusMap = {};
  activityBarForceVisible = null;
  const badge = document.getElementById('roomBadge');
  badge.textContent = fmt.maxSeats === 2 ? 'LOCAL 1v1' : 'LOCAL POD';
  badge.className = 'badge';
  applyModeChrome();
  showTableScreen();
  renderAll();
}

function showNetBanner(msg) {
  const b = document.getElementById('netBanner');
  b.style.display = 'block';
  b.innerHTML = msg;
}

let localBroadcastChannel = null;
let joinHandshakeTimer = null;
let hostConnectedConfirmed = false;
let relayPollTimer = null;
let relayEventSource = null;
const seenRelayMsgIds = new Set();

function getRelayTopic(code) {
  return 'mtgpod-' + String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function publishRoomRelayMessage(msg) {
  if (isSpectatorMode() || !roomCode || !msg) return;
  const wrapped = {
    _mid: localClientId + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
    _sender: localClientId,
    _ts: Date.now(),
    ...msg
  };
  seenRelayMsgIds.add(wrapped._mid);

  if (localBroadcastChannel) {
    try { localBroadcastChannel.postMessage(wrapped); } catch (e) {}
  }

  const topic = getRelayTopic(roomCode);
  try {
    await fetch('https://ntfy.sh/' + encodeURIComponent(topic), {
      method: 'POST',
      body: JSON.stringify(wrapped)
    });
  } catch (e) {}
}

function handleRelayIncomingEnvelope(rawObj) {
  if (!rawObj || typeof rawObj !== 'object') return;
  if (rawObj._sender === localClientId) return;
  if (rawObj._mid && seenRelayMsgIds.has(rawObj._mid)) return;
  if (rawObj._mid) seenRelayMsgIds.add(rawObj._mid);
  processRoomMessage(rawObj, null);
}

function startRoomRelayLoop(code, localName) {
  stopRoomRelayLoop();
  const topic = getRelayTopic(code);
  const sinceSeconds = 120;

  // 1. Live SSE stream from ntfy.sh
  try {
    if (typeof EventSource !== 'undefined') {
      const es = new EventSource(`https://ntfy.sh/${encodeURIComponent(topic)}/sse?since=${sinceSeconds}s`);
      es.onmessage = (ev) => {
        if (!ev || !ev.data) return;
        try {
          const outer = JSON.parse(ev.data);
          const payloadStr = (outer && typeof outer.message === 'string') ? outer.message : ev.data;
          const inner = JSON.parse(payloadStr);
          handleRelayIncomingEnvelope(inner);
        } catch (err) {}
      };
      relayEventSource = es;
    }
  } catch (e) {}

  // 2. Periodic JSON poll fallback every 1.4s in case SSE is blocked by a mobile carrier/proxy
  const pollOnce = async () => {
    if (!roomCode || roomMode === 'LOCAL' || roomMode === 'FISHBOWL') return;
    try {
      const resp = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}/json?since=${sinceSeconds}s&poll=1`);
      if (!resp.ok) return;
      const text = await resp.text();
      const lines = text.split(/\r?\n/).filter(Boolean);
      for (const ln of lines) {
        try {
          const outer = JSON.parse(ln);
          const payloadStr = (outer && typeof outer.message === 'string') ? outer.message : ln;
          const inner = JSON.parse(payloadStr);
          handleRelayIncomingEnvelope(inner);
        } catch (err) {}
      }
    } catch (err) {}
  };

  pollOnce();
  relayPollTimer = setInterval(pollOnce, 1400);

  if (!isRoomHost) {
    publishRoomRelayMessage({
      type: 'JOIN_STAGING',
      player: {
        id: localClientId,
        peerId: myPeerId,
        name: localName,
        isHost: false,
        ready: false,
        roll: null,
        tieBreak: 0,
        assignedSeat: null
      }
    });
  } else {
    publishRoomRelayMessage({ type: 'STAGING_SYNC', payload: stagingState });
  }
}

function stopRoomRelayLoop() {
  clearInterval(relayPollTimer);
  relayPollTimer = null;
  if (relayEventSource) {
    try { relayEventSource.close(); } catch (e) {}
    relayEventSource = null;
  }
}

function setStagingConnDiag(msg, showRetry) {
  const el = document.getElementById('stagingConnDiagText');
  const btn = document.getElementById('btnRetryPeerConn');
  if (el) el.innerHTML = msg;
  if (btn) btn.style.display = showRetry ? 'inline-block' : 'none';
}

function teardownNetworkConnections() {
  if (__fbRoomBridge && typeof __fbRoomBridge.pushActivityStatus === 'function') {
    __fbRoomBridge.pushActivityStatus(localClientId, getLocalActorName(), '');
  }
  if (__fbRoomBridge && typeof __fbRoomBridge.dispose === 'function') {
    __fbRoomBridge.dispose();
  }
  __fbBoundCode = '';
  __fbRoomBridge = null;
  activityEvents = [];
  activityStatusMap = {};
  activityBarForceVisible = null;
  lastLocalZoneActivityDesc = '';
  lastLocalZoneWasPrivate = false;
  clearInterval(joinHandshakeTimer);
  joinHandshakeTimer = null;
  stopRoomRelayLoop();
  hostConnectedConfirmed = false;
  connections.forEach(c => { try { c.close(); } catch (e) {} });
  connections = [];
  if (peer) {
    try { peer.destroy(); } catch (e) {}
    peer = null;
  }
  if (localBroadcastChannel) {
    try { localBroadcastChannel.close(); } catch (e) {}
    localBroadcastChannel = null;
  }
}

function initLocalTabChannel(code, localName) {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    if (localBroadcastChannel) localBroadcastChannel.close();
    localBroadcastChannel = new BroadcastChannel('EDH-TAB-ROOM-' + code);
    localBroadcastChannel.onmessage = (ev) => {
      handleRelayIncomingEnvelope(ev.data);
    };
  } catch (e) {}
}

function applyIncomingStagingPayload(payload) {
  if (!payload || !Array.isArray(payload.players)) return;
  const prevPlayers = Array.isArray(stagingState.players) ? stagingState.players : [];
  const prevMe = prevPlayers.find(p => p.id === localClientId);
  stagingState = {
    ...payload,
    rolling: Boolean(payload.rolling && Array.isArray(payload.players) && payload.players.some(pl => typeof pl.roll === 'number' && !Number.isNaN(pl.roll))),
    players: payload.players.map(pl => {
      const prior = prevPlayers.find(pp => pp && pl && pp.id === pl.id);
      return {
        ...prior,
        ...pl,
        ready: Boolean((pl && pl.ready) || (!payload.started && !payload.isNewGameReset && prior && prior.ready)),
        roll: (pl && typeof pl.roll === 'number' && !Number.isNaN(pl.roll)) ? pl.roll : ((prior && typeof prior.roll === 'number' && !Number.isNaN(prior.roll)) ? prior.roll : null),
        assignedSeat: (pl && typeof pl.assignedSeat === 'number' && !Number.isNaN(pl.assignedSeat)) ? pl.assignedSeat : ((prior && typeof prior.assignedSeat === 'number' && !Number.isNaN(prior.assignedSeat)) ? prior.assignedSeat : null)
      };
    })
  };
  if (prevMe && !stagingState.rolling && !stagingState.started) {
    const incMe = stagingState.players.find(p => p.id === localClientId);
    if (incMe && typeof prevMe.ready === 'boolean' && incMe.ready !== prevMe.ready) {
      incMe.ready = prevMe.ready;
    }
  }
  if (stagingState.format && FORMAT_CONFIGS[stagingState.format]) {
    selectedFormat = stagingState.format;
    gameState.format = selectedFormat;
  }
  if (isSpectatorMode()) {
    if (stagingState.started) {
      stagingState.rolling = false;
      const seated = stagingState.players.filter(p => typeof p.assignedSeat === 'number');
      seated.forEach(p => {
        if (gameState.seats[p.assignedSeat]) {
          gameState.seats[p.assignedSeat].name = p.name;
          gameState.seats[p.assignedSeat].ownerId = p.id;
        }
      });
    }
    applyModeChrome();
    showTableScreen();
    renderAll();
    return;
  }
  if (stagingState.started) {
    stagingState.rolling = false;
    applySeatingToTable(stagingState.players);
    const stgEl = document.getElementById('stagingModal');
    if (stgEl) stgEl.style.display = 'none';
    applyModeChrome();
    showTableScreen();
    renderAll();
  } else {
    openStagingLobby();
  }
}

function applyIncomingGameState(msg) {
  if (!msg || !msg.payload || !Array.isArray(msg.payload.seats)) return;
  const prevTurnSeat = turnSeat;
  restoreImagesAfterSync(msg.payload);
  if (msg.payload.format && FORMAT_CONFIGS[msg.payload.format]) {
    selectedFormat = msg.payload.format;
    gameState.format = selectedFormat;
  }
  msg.payload.seats.forEach((inc, i) => {
    if (!inc || typeof inc !== 'object') return;
    CARD_ZONES.forEach(z => {
      inc[z] = Array.isArray(inc[z]) ? inc[z].map(c => normalizeCardObject(c, i)) : [];
    });
    inc.cmdDamage = Array.isArray(inc.cmdDamage) ? inc.cmdDamage : [0, 0, 0, 0];
    inc.manaPool = normalizeManaPool(inc.manaPool);
    inc.playerCounters = normalizePlayerCounters(inc.playerCounters);
    inc.monarch = Boolean(inc.monarch);
    inc.initiative = Boolean(inc.initiative);
    inc.handViewers = Array.isArray(inc.handViewers) ? inc.handViewers : [];
    inc.deckViewers = Array.isArray(inc.deckViewers) ? inc.deckViewers : [];
    if (inc.controlledBy === undefined) inc.controlledBy = null;

    if (!isSpectatorMode() && inc.ownerId === localClientId) {
      mySeat = i;
    }

    if (isSpectatorMode() || i !== mySeat) {
      gameState.seats[i] = inc;
    } else {
      if (gameState.seats[mySeat].controlledBy !== null) {
        gameState.seats[mySeat] = inc;
      } else {
        gameState.seats[mySeat].cmdDamage = inc.cmdDamage;
      }
    }
  });
  if (typeof msg.payload.phaseIdx === 'number' && Number.isInteger(msg.payload.phaseIdx)) {
    gameState.phaseIdx = Math.max(0, Math.min(TURN_PHASES.length - 1, msg.payload.phaseIdx));
  }
  if (msg.payload.combat && typeof msg.payload.combat === 'object') {
    gameState.combat = normalizeCombatState(msg.payload.combat);
  }
  if (Array.isArray(msg.payload.stack)) {
    gameState.stack = normalizeStackState(msg.payload.stack);
  }
  if (Array.isArray(msg.payload.targets)) {
    gameState.targets = normalizeTargetsState(msg.payload.targets);
  }
  if (msg.payload.priority && typeof msg.payload.priority === 'object') {
    gameState.priority = normalizePriorityState(msg.payload.priority, turnSeat);
  }
  if (msg.payload.lastReveal && typeof msg.payload.lastReveal === 'object') {
    gameState.lastReveal = msg.payload.lastReveal;
    maybeShowIncomingRevealPopup(gameState.lastReveal);
  }
  if (Array.isArray(msg.payload.continuousEffects)) {
    gameState.continuousEffects = msg.payload.continuousEffects;
  }
  if (Array.isArray(msg.payload.disabledEffectIds)) {
    gameState.disabledEffectIds = msg.payload.disabledEffectIds;
  }
  if (msg.turnSeat !== undefined) turnSeat = msg.turnSeat;
  if (msg.turnCount !== undefined) turnCount = msg.turnCount;
  pruneInvalidCombatEntries();
  pruneInvalidAttachmentsAndTargets();
  if (isMultiplayerLockedMode() && !canViewHand(activeSeat)) {
    activeSeat = mySeat;
  }
  const hasAssignedOwners = Array.isArray(msg.payload.seats) && msg.payload.seats.some(s => Boolean(s && s.ownerId));
  if (hasAssignedOwners) {
    stagingState.started = true;
    stagingState.rolling = false;
    const stgEl = document.getElementById('stagingModal');
    if (stgEl) stgEl.style.display = 'none';
    showTableScreen();
  }
  if (isMultiplayerLockedMode() && prevTurnSeat !== mySeat && turnSeat === mySeat) {
    playTableSound('turn');
    showToast(`\uD83C\uDFAF It's your turn! (Turn ${turnCount})`);
  }
  applyModeChrome();
  renderAll();
  refreshZoneModalIfOpen();
}

function processRoomMessage(msg, sourceConn) {
  if (!msg) return;

  if (msg.type === 'ACTIVITY_STATUS' && msg.playerId) {
    if (!isInActiveMultiplayerSession()) return;
    if (msg.roomCode && msg.roomCode !== roomCode) return;
    if (msg.sessionGame && msg.sessionGame !== getCurrentSessionGameNum()) return;
    if (msg.statusText && String(msg.statusText).trim()) {
      activityStatusMap[msg.playerId] = {
        playerId: String(msg.playerId),
        playerName: String(msg.playerName || 'Player'),
        statusText: String(msg.statusText).trim(),
        roomCode: String(msg.roomCode || roomCode),
        sessionGame: Number(msg.sessionGame) || getCurrentSessionGameNum(),
        updatedAt: Number(msg.updatedAt) || Date.now()
      };
    } else {
      delete activityStatusMap[msg.playerId];
    }
    renderActivityBar();
    return;
  }

  if (msg.type === 'ACTIVITY_EVENT' && msg.event) {
    if (!isInActiveMultiplayerSession()) return;
    if (msg.roomCode && msg.roomCode !== roomCode) return;
    mergeActivityEvents([msg.event]);
    return;
  }

  if (msg.type === 'JOIN_STAGING' && msg.player && msg.player.id) {
    const maxP = getFmt().maxSeats;
    if (!Array.isArray(stagingState.players)) stagingState.players = [];
    const existingIdx = stagingState.players.findIndex(p => p.id === msg.player.id);
    const cleanIncoming = {
      ...msg.player,
      ready: Boolean(msg.player.ready),
      roll: (typeof msg.player.roll === 'number' && !Number.isNaN(msg.player.roll)) ? msg.player.roll : null,
      tieBreak: (typeof msg.player.tieBreak === 'number' && !Number.isNaN(msg.player.tieBreak)) ? msg.player.tieBreak : 0,
      assignedSeat: (typeof msg.player.assignedSeat === 'number' && !Number.isNaN(msg.player.assignedSeat)) ? msg.player.assignedSeat : null
    };
    if (existingIdx !== -1) {
      const prevP = stagingState.players[existingIdx];
      stagingState.players[existingIdx] = {
        ...prevP,
        ...cleanIncoming,
        ready: Boolean(cleanIncoming.ready || prevP.ready),
        roll: cleanIncoming.roll !== null ? cleanIncoming.roll : ((typeof prevP.roll === 'number' && !Number.isNaN(prevP.roll)) ? prevP.roll : null),
        assignedSeat: cleanIncoming.assignedSeat !== null ? cleanIncoming.assignedSeat : ((typeof prevP.assignedSeat === 'number' && !Number.isNaN(prevP.assignedSeat)) ? prevP.assignedSeat : null)
      };
    } else if (stagingState.players.length < maxP) {
      stagingState.players.push(cleanIncoming);
    }
    setStagingConnDiag(`<span style="color:#6ee7b7;">&#9679; Room Live — ${Math.min(maxP, stagingState.players.length)}/${maxP} player(s) in lobby</span>`, false);
    renderStagingLobby();
    if (isRoomHost) {
      broadcastStaging();
    }
    return;
  }

  if (msg.type === 'SET_READY' && msg.playerId) {
    const target = Array.isArray(stagingState.players)
      ? stagingState.players.find(p => p.id === msg.playerId)
      : null;
    if (target && !stagingState.rolling) {
      target.ready = Boolean(msg.ready);
      renderStagingLobby();
      if (isRoomHost) {
        broadcastStaging();
      }
    }
    return;
  }

  if (msg.type === 'STAGING_SYNC' && msg.payload) {
    const maxP = getFmt().maxSeats;
    const playersArr = Array.isArray(msg.payload.players) ? [...msg.payload.players] : [];
    const hasMe = playersArr.some(p => p.id === localClientId);
    if (!isRoomHost && !hasMe) {
      const myName = (document.getElementById('playerNameInput') && document.getElementById('playerNameInput').value.trim()) || 'Guest';
      const selfEntry = {
        id: localClientId,
        peerId: myPeerId,
        name: myName,
        isHost: false,
        ready: false,
        roll: null,
        tieBreak: 0,
        assignedSeat: null
      };
      if (playersArr.length < maxP) {
        playersArr.push(selfEntry);
      }
      __ensureFirebaseBridgeBound();
      if (__fbRoomBridge && typeof __fbRoomBridge.pushPlayerJoin === 'function') {
        __fbRoomBridge.pushPlayerJoin(selfEntry);
      }
      publishRoomRelayMessage({
        type: 'JOIN_STAGING',
        player: selfEntry
      });
      connections.forEach(c => {
        if (c.open) c.send({ type: 'JOIN_STAGING', player: selfEntry });
      });
    }
    const mergedPayload = { ...msg.payload, players: playersArr };
    hostConnectedConfirmed = true;
    clearInterval(joinHandshakeTimer);
    setStagingConnDiag(`<span style="color:#6ee7b7;">&#9679; Connected to Room Lobby (${roomCode})</span>`, false);
    applyIncomingStagingPayload(mergedPayload);
    return;
  }

  if (msg.type === 'STATE' && msg.payload) {
    applyIncomingGameState(msg);
    if (isRoomHost && connections.length) {
      connections.forEach(c => {
        if (c !== sourceConn && c.open) c.send(msg);
      });
    }
  }
}

function loadPeerJsScript() {
  return new Promise((resolve, reject) => {
    if (typeof Peer !== 'undefined') return resolve();
    const existing = document.querySelector('script[data-peerjs]');
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('PeerJS load failed')));
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
    script.setAttribute('data-peerjs', '1');
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('PeerJS CDN unreachable'));
    document.head.appendChild(script);
  });
}

function connectClientToHostPeer(hostPeerId, customName) {
  if (!peer || peer.destroyed) return;
  let attempts = 0;

  const tryConnect = () => {
    if (hostConnectedConfirmed || !peer || peer.destroyed) return;
    attempts++;
    const conn = peer.connect(hostPeerId, { reliable: true, serialization: 'json' });
    setupPeerConn(conn, customName);
  };

  tryConnect();
  clearInterval(joinHandshakeTimer);
  joinHandshakeTimer = setInterval(() => {
    if (hostConnectedConfirmed) {
      clearInterval(joinHandshakeTimer);
      return;
    }
    if (!isRoomHost && customName) {
      publishRoomRelayMessage({
        type: 'JOIN_STAGING',
        player: {
          id: localClientId,
          peerId: myPeerId,
          name: customName,
          isHost: false,
          ready: false,
          roll: null,
          tieBreak: 0,
          assignedSeat: null
        }
      });
    }
    if (attempts < 6) tryConnect();
  }, 2400);
}

function spectateRoom() {
  const codeInput = document.getElementById('roomCodeInput');
  const code = (codeInput ? codeInput.value : '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code || code.length < 4) {
    showToast('Enter a valid session invite code to spectate.');
    return;
  }

  teardownNetworkConnections();
  roomCode = code;
  roomMode = 'SPECTATE';
  isRoomHost = false;
  mySeat = -1;
  activeSeat = 0;
  focusedSeat = null;
  turnSeat = 0;
  turnCount = 1;

  stagingState = {
    format: selectedFormat,
    started: false,
    isNewGameReset: false,
    gameNumber: 1,
    rolling: false,
    players: []
  };
  gameState = {
    format: selectedFormat,
    phaseIdx: 0,
    combat: createEmptyCombatState(),
    stack: [],
    targets: [],
    priority: createDefaultPriorityState(0),
    lastReveal: null,
    continuousEffects: [],
    disabledEffectIds: [],
    seats: [0, 1, 2, 3].map(i => createDefaultSeat(i, `Seat ${i + 1}`))
  };
  pendingTriggers = [];
  undoStack = [];
  updateUndoButton();
  resetCombatUiState();

  const rBadge = document.getElementById('roomBadge');
  if (rBadge) {
    rBadge.textContent = '\uD83D\uDC41 SPECTATING: ' + roomCode;
    rBadge.className = 'badge spectator';
  }

  initLocalTabChannel(roomCode, 'Spectator');
  __ensureFirebaseBridgeBound();
  applyModeChrome();
  showTableScreen();
  renderAll();
  showToast(`Spectating session ${roomCode} (read-only).`);
}

function executeReturnToMainMenu(toastMsg = 'Returned to Main Menu.') {
  ['zoneModal', 'importModal', 'permModal', 'cmdDmgModal', 'syncModal', 'lookTopXModal', 'scrySurveilModal', 'tokenModal', 'setTokenCountModal', 'playerCountersModal', 'cardCountersModal', 'stackAbilityModal', 'cardCombatStatsModal', 'lifeEditModal', 'combatDamageModal', 'continuousEffectsModal', 'diceModal', 'appConfirmModal'].forEach(closeModal);
  pendingTriggers = [];
  undoStack = [];
  updateUndoButton();
  stackPanelForceOpen = false;
  resetCombatUiState();
  closeCardZoom();
  closeLibrarySearchContextMenu(false);
  closeTableSettingsMenu(false);
  const ctxMenu = document.getElementById('ctxMenu');
  if (ctxMenu) ctxMenu.style.display = 'none';

  teardownNetworkConnections();
  roomMode = 'LOCAL';
  roomCode = '';
  isRoomHost = false;
  mySeat = 0;
  activeSeat = 0;
  focusedSeat = null;
  document.body.classList.remove('is-spectator');
  const handDrawerEl = document.getElementById('handDrawer');
  if (handDrawerEl) handDrawerEl.style.display = '';
  document.getElementById('app').style.display = 'none';
  document.getElementById('stagingModal').style.display = 'none';
  document.getElementById('lobby').style.display = 'flex';
  syncLobbyInviteUiState();
  applyDeviceLayoutProfile();
  renderActivityBar();
  showToast(toastMsg);
}

function leaveSpectatorMode() {
  executeReturnToMainMenu('Left spectator view.');
}

function leaveTableToLobby() {
  closeTableSettingsMenu(false);
  if (isSpectatorMode()) {
    leaveSpectatorMode();
    return;
  }
  const msg = isMultiplayerLockedMode()
    ? `Leave online session ${roomCode} and return to the main menu?`
    : 'Leave the current table and return to the main menu?';
  openAppConfirmModal({
    title: 'Leave Table',
    message: msg,
    confirmLabel: 'Leave Table',
    confirmClass: 'danger',
    onConfirm: () => executeReturnToMainMenu('Returned to Main Menu.')
  });
}

async function joinOrHostRoom(isHost, brokerIdx = 0) {
  const customName = document.getElementById('playerNameInput').value.trim();
  if (!customName) {
    showNetBanner('Please enter your <strong>Display Name</strong> above before hosting or joining a multiplayer room.');
    document.getElementById('playerNameInput').focus();
    return;
  }

  teardownNetworkConnections();

  isRoomHost = isHost;
  let code = document.getElementById('roomCodeInput').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

  if (!isHost && code.length < 4) {
    showNetBanner('Enter the 6-character <strong>Invite Code</strong> from the host first, then click <strong>Join Room</strong>.');
    document.getElementById('roomCodeInput').focus();
    return;
  }

  if (isHost && !code) {
    code = Math.random().toString(36).substring(2, 8).toUpperCase();
    document.getElementById('roomCodeInput').value = code;
  }
  roomCode = code;
  focusedSeat = null;

  const localPlayerEntry = {
    id: localClientId,
    peerId: '',
    name: customName,
    isHost: Boolean(isHost),
    ready: false,
    roll: null,
    tieBreak: 0,
    assignedSeat: null
  };

  stagingState = {
    format: selectedFormat,
    started: false,
    isNewGameReset: false,
    gameNumber: 1,
    rolling: false,
    players: [localPlayerEntry]
  };

  roomMode = 'ONLINE';
  const rBadge = document.getElementById('roomBadge');
  rBadge.textContent = 'CODE: ' + roomCode;
  rBadge.className = 'badge live';

  initLocalTabChannel(roomCode, customName);
  __ensureFirebaseBridgeBound();
  if (__fbRoomBridge) {
    if (isRoomHost) {
      if (typeof __fbRoomBridge.clearActivity === 'function') {
        __fbRoomBridge.clearActivity();
      }
      __fbRoomBridge.pushStaging(stagingState);
    } else if (typeof __fbRoomBridge.pushPlayerJoin === 'function') {
      __fbRoomBridge.pushPlayerJoin(localPlayerEntry);
    }
  }
  openStagingLobby();
  startRoomRelayLoop(roomCode, customName);

  if (isHost) {
    hostConnectedConfirmed = true;
    setStagingConnDiag(`<span style="color:#6ee7b7;">&#9679; Room <strong>${roomCode}</strong> Live — Waiting for players to join</span>`, false);
  } else {
    setStagingConnDiag(`Connecting to room <strong>${roomCode}</strong> via Firebase RTDB...`, true);
    setTimeout(() => {
      if (!hostConnectedConfirmed && roomCode === code) {
        setStagingConnDiag(`Waiting for host in room <strong>${roomCode}</strong> (or tap Retry if code/rules changed)`, true);
      }
    }, 2500);
  }

  try {
    await loadPeerJsScript();
    if (typeof Peer === 'undefined') return;

    const PEER_BROKERS_LIST = [
      { options: { host: '0.peerjs.com', port: 443, path: '/', secure: true } }
    ];
    const RTC_ICE_CFG = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
      ]
    };
    const hostPeerId = 'EDH-POD-' + roomCode;
    const broker = PEER_BROKERS_LIST[brokerIdx] || PEER_BROKERS_LIST[0];
    peer = new Peer(isHost ? hostPeerId : undefined, {
      ...broker.options,
      config: RTC_ICE_CFG
    });

    peer.on('open', (assignedPeerId) => {
      myPeerId = assignedPeerId || '';
      if (isHost && stagingState.players[0]) {
        stagingState.players[0].peerId = myPeerId;
        broadcastStaging();
      } else if (!isHost) {
        connectClientToHostPeer(hostPeerId, customName);
      }
    });

    peer.on('connection', (conn) => setupPeerConn(conn, customName));

    peer.on('error', (err) => {
      const errType = (err && err.type) || '';
      if (errType === 'unavailable-id' && isHost) {
        // Keep Firebase RTDB + relay room active without wiping the host's roster
        __ensureFirebaseBridgeBound();
        if (__fbRoomBridge) __fbRoomBridge.pushStaging(stagingState);
        startRoomRelayLoop(roomCode, customName);
      }
    });
  } catch (err) {}
}

function setupPeerConn(conn, localName) {
  if (!conn) return;
  connections.push(conn);

  const sendHello = () => {
    if (!conn.open) return;
    if (!isRoomHost) {
      hostConnectedConfirmed = true;
      clearInterval(joinHandshakeTimer);
      setStagingConnDiag(`<span style="color:#6ee7b7;">&#9679; Connected to Host Lobby (${roomCode})</span>`, false);
      conn.send({
        type: 'JOIN_STAGING',
        player: { id: localClientId, peerId: myPeerId, name: localName, isHost: false, ready: false, roll: null, tieBreak: 0, assignedSeat: null }
      });
    } else {
      const openCount = connections.filter(c => c.open).length;
      setStagingConnDiag(`<span style="color:#6ee7b7;">&#9679; Host Live — ${openCount} peer(s) connected</span>`, false);
      conn.send({ type: 'STAGING_SYNC', payload: stagingState });
      if (stagingState.started) {
        conn.send({ type: 'STATE', payload: stripImagesForSync(gameState), turnSeat, turnCount });
      }
    }
  };

  if (conn.open) sendHello();
  conn.on('open', sendHello);

  conn.on('close', () => {
    connections = connections.filter(c => c !== conn);
  });

  conn.on('data', (msg) => {
    processRoomMessage(msg, conn);
  });
}

function broadcastStaging() {
  if (isSpectatorMode()) return;
  if (typeof __ensureFirebaseBridgeBound === 'function') __ensureFirebaseBridgeBound();
  if (typeof __fbRoomBridge !== 'undefined' && __fbRoomBridge && typeof stagingState !== 'undefined') {
    __fbRoomBridge.pushStaging(stagingState);
  }
  publishRoomRelayMessage({ type: 'STAGING_SYNC', payload: stagingState });
  if (roomMode !== 'ONLINE' || !connections.length) return;
  connections.forEach(c => { if (c.open) c.send({ type: 'STAGING_SYNC', payload: stagingState }); });
}

function broadcastState(syncMeta = null) {
  if (isSpectatorMode()) return;
  const slim = stripImagesForSync(gameState);
  const metaWithFmt = syncMeta
    ? { ...syncMeta, format: syncMeta.format || selectedFormat }
    : { source: 'table', action: 'stateSync', format: selectedFormat };
  if (typeof __ensureFirebaseBridgeBound === 'function') __ensureFirebaseBridgeBound();
  if (typeof __fbRoomBridge !== 'undefined' && __fbRoomBridge && typeof stripImagesForSync === 'function') {
    __fbRoomBridge.pushGameState(slim, turnSeat, turnCount, metaWithFmt);
  }
  publishRoomRelayMessage({ type: 'STATE', payload: slim, turnSeat, turnCount });
  if (roomMode !== 'ONLINE' || !connections.length) return;
  connections.forEach(c => { if (c.open) c.send({ type: 'STATE', payload: slim, turnSeat, turnCount }); });
}

function stripImagesForSync(state) {
  const copy = JSON.parse(JSON.stringify(state));
  copy.seats.forEach(s => {
    CARD_ZONES.forEach(z => {
      (s[z] || []).forEach(c => {
        if (c.img && c.img.startsWith('data:')) c.img = '';
      });
    });
  });
  return copy;
}

function restoreImagesAfterSync(state) {
  state.seats.forEach(s => {
    CARD_ZONES.forEach(z => {
      (s[z] || []).forEach(c => {
        if (!c.img) {
          const cached = cardMetaCache[c.name.toLowerCase()];
          c.img = (cached && cached.img) || generateProxyCardDataUrl(c.name, c.meta || '');
        }
      });
    });
  });
}

/* Custom Canvas Proxy Renderer */
// ============================================================================
// 6. Deck URL Importer, Decklist Parser & Scryfall Metadata Fetching
// ============================================================================
function generateProxyCardDataUrl(name, meta) {
  const key = name.toLowerCase();
  if (cardMetaCache[key] && cardMetaCache[key].img) return cardMetaCache[key].img;

  const canvas = document.createElement('canvas');
  canvas.width = 300;
  canvas.height = 420;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 300, 420);

  const grad = ctx.createLinearGradient(0, 0, 300, 420);
  grad.addColorStop(0, '#1e3a8a');
  grad.addColorStop(0.5, '#0f766e');
  grad.addColorStop(1, '#7c2d12');
  ctx.strokeStyle = grad;
  ctx.lineWidth = 14;
  ctx.strokeRect(7, 7, 286, 406);

  ctx.fillStyle = '#1e293b';
  ctx.fillRect(22, 22, 256, 38);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 15px sans-serif';
  ctx.fillText(name.slice(0, 28), 30, 46);

  ctx.fillStyle = '#090d16';
  ctx.fillRect(22, 68, 256, 175);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  ctx.strokeRect(22, 68, 256, 175);

  ctx.fillStyle = '#38bdf8';
  ctx.font = 'bold 14px monospace';
  ctx.fillText('CUSTOM / PROXY FRAME', 56, 152);

  ctx.fillStyle = '#1e293b';
  ctx.fillRect(22, 252, 256, 144);
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '12px sans-serif';
  const lines = (meta || 'Custom card or offline fallback frame.').match(/.{1,36}/g) || [];
  lines.slice(0, 6).forEach((ln, i) => ctx.fillText(ln, 30, 276 + i * 19));

  const url = canvas.toDataURL('image/png');
  cardMetaCache[key] = {
    img: url,
    typeLine: meta || '',
    row: classifyBoardRow(meta || '', name, meta || '')
  };
  return url;
}

/* External Deck URL Importer (Archidekt, Moxfield, Scryfall, MTGGoldfish, Raw Text) */
function escapeHtmlStr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setDeckUrlStatus(kind, htmlMsg) {
  const el = document.getElementById('deckUrlStatus');
  if (!el) return;
  if (!htmlMsg) {
    el.style.display = 'none';
    el.className = 'deck-url-status';
    el.innerHTML = '';
    return;
  }
  el.style.display = 'block';
  el.className = 'deck-url-status' + (kind ? ` is-${kind}` : '');
  el.innerHTML = htmlMsg;
}

function detectDeckUrlProvider(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  let parsed;
  try {
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : ('https://' + trimmed);
    parsed = new URL(normalized);
  } catch (e) {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname || '';

  if (host === 'archidekt.com') {
    const m = path.match(/\/decks\/(\d+)/i);
    if (!m) return null;
    const id = m[1];
    return {
      provider: 'archidekt',
      label: 'Archidekt',
      id,
      canonicalUrl: parsed.href,
      expectJson: true,
      fetchUrls: [
        `https://archidekt.com/api/decks/${id}/`,
        `https://archidekt.com/api/decks/${id}/small/`
      ]
    };
  }

  if (host === 'moxfield.com' || host === 'api2.moxfield.com') {
    const m = path.match(/\/decks\/(?:all\/)?([A-Za-z0-9_-]+)/i);
    if (!m) return null;
    const id = m[1];
    return {
      provider: 'moxfield',
      label: 'Moxfield',
      id,
      canonicalUrl: `https://www.moxfield.com/decks/${id}`,
      expectJson: true,
      fetchUrls: [
        `https://api2.moxfield.com/v3/decks/all/${encodeURIComponent(id)}`,
        `https://api2.moxfield.com/v2/decks/all/${encodeURIComponent(id)}`
      ]
    };
  }

  if (host === 'scryfall.com' || host === 'api.scryfall.com') {
    const m = path.match(/\/decks\/([0-9a-f-]{8,})/i);
    if (!m) return null;
    const id = m[1];
    return {
      provider: 'scryfall',
      label: 'Scryfall',
      id,
      canonicalUrl: parsed.href,
      expectJson: false,
      fetchUrls: [
        `https://api.scryfall.com/decks/${encodeURIComponent(id)}/export/text`
      ]
    };
  }

  if (host === 'mtggoldfish.com') {
    const m = path.match(/\/deck\/(?:download\/)?(\d+)/i);
    if (!m) return null;
    const id = m[1];
    return {
      provider: 'mtggoldfish',
      label: 'MTGGoldfish',
      id,
      canonicalUrl: parsed.href,
      expectJson: false,
      fetchUrls: [
        `https://www.mtggoldfish.com/deck/download/${id}`
      ]
    };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return {
      provider: 'raw',
      label: parsed.hostname,
      id: '',
      canonicalUrl: parsed.href,
      expectJson: false,
      fetchUrls: [parsed.href]
    };
  }
  return null;
}

function isLikelyHtmlOrChallenge(text) {
  const head = String(text || '').trim().slice(0, 320).toLowerCase();
  return head.startsWith('<!doctype') || head.startsWith('<html') || head.includes('just a moment') || head.includes('cf-browser-verification');
}

async function fetchTextWithTimeout(url, timeoutMs = 10000) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const resp = await fetch(url, {
      method: 'GET',
      signal: controller ? controller.signal : undefined,
      headers: { Accept: 'application/json, text/plain, */*' }
    });
    const text = await resp.text();
    return { ok: resp.ok, status: resp.status, text };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchDeckResource(targetUrl, expectJson) {
  const attempts = [
    { url: targetUrl, viaProxy: false },
    { url: 'https://corsproxy.io/?url=' + encodeURIComponent(targetUrl), viaProxy: true },
    { url: 'https://api.allorigins.win/raw?url=' + encodeURIComponent(targetUrl), viaProxy: true }
  ];

  let lastBlocked = false;
  let lastStatus = 0;

  for (const att of attempts) {
    try {
      const res = await fetchTextWithTimeout(att.url, 10000);
      lastStatus = res.status;
      if (res.status === 403 || res.status === 429) {
        lastBlocked = true;
        continue;
      }
      if (!res.ok || !res.text) continue;
      if (isLikelyHtmlOrChallenge(res.text)) {
        lastBlocked = true;
        continue;
      }
      if (expectJson) {
        try {
          const data = JSON.parse(res.text);
          if (data && typeof data === 'object') {
            return { ok: true, data };
          }
        } catch (e) {
          continue;
        }
      } else {
        return { ok: true, text: res.text };
      }
    } catch (e) {
      // Network or CORS rejection; try next fallback
    }
  }
  return { ok: false, blocked: lastBlocked, status: lastStatus };
}

function parseArchidektDeckJson(data) {
  const deckName = (data && data.name) ? String(data.name) : 'Archidekt Deck';
  const catMeta = new Map();
  if (Array.isArray(data && data.categories)) {
    data.categories.forEach(cat => {
      if (!cat || !cat.name) return;
      catMeta.set(String(cat.name).toLowerCase(), {
        includedInDeck: cat.includedInDeck !== false,
        isPremier: Boolean(cat.isPremier)
      });
    });
  }

  let cardEntries = Array.isArray(data && data.cards) ? data.cards : [];
  if (!cardEntries.length && Array.isArray(data && data.categories)) {
    data.categories.forEach(cat => {
      if (Array.isArray(cat && cat.cards)) {
        cat.cards.forEach(entry => {
          cardEntries.push({
            ...entry,
            categories: Array.isArray(entry.categories) && entry.categories.length ? entry.categories : [cat.name]
          });
        });
      }
    });
  }

  const commanders = [];
  const mainboard = [];
  const sideboard = [];

  cardEntries.forEach(entry => {
    if (!entry || typeof entry !== 'object') return;
    const qty = Math.max(1, parseInt(entry.quantity, 10) || 1);
    const cardObj = entry.card || {};
    const oracle = cardObj.oracleCard || cardObj;
    const name = String(oracle.name || cardObj.name || entry.name || '').trim();
    if (!name) return;

    const cats = (Array.isArray(entry.categories) ? entry.categories : [])
      .map(c => (typeof c === 'string' ? c : (c && c.name) || ''))
      .filter(Boolean)
      .map(c => c.toLowerCase());

    const isCommander = cats.some(c => c === 'commander' || (catMeta.get(c) && catMeta.get(c).isPremier));
    if (isCommander) {
      commanders.push({ name, qty });
      return;
    }

    const isSideboard = cats.includes('sideboard');
    if (isSideboard) {
      sideboard.push({ name, qty });
      return;
    }

    if (entry.includedInDeck === false) return;
    if (cats.some(c => c === 'maybeboard' || c === 'considering')) return;
    if (cats.length > 0 && cats.every(c => catMeta.has(c) && !catMeta.get(c).includedInDeck)) return;

    mainboard.push({ name, qty });
  });

  return { deckName, commanders, mainboard, sideboard };
}

function parseMoxfieldDeckJson(data) {
  const deckName = (data && data.name) ? String(data.name) : 'Moxfield Deck';
  const extractBoard = (boardObj) => {
    if (!boardObj || typeof boardObj !== 'object') return [];
    const cardsMap = (boardObj.cards && typeof boardObj.cards === 'object') ? boardObj.cards : boardObj;
    const list = Array.isArray(cardsMap) ? cardsMap : Object.values(cardsMap);
    const out = [];
    list.forEach(entry => {
      if (!entry || typeof entry !== 'object') return;
      const qty = Math.max(1, parseInt(entry.quantity, 10) || 1);
      const name = String((entry.card && entry.card.name) || entry.name || '').trim();
      if (name) out.push({ name, qty });
    });
    return out;
  };

  const boards = (data && data.boards && typeof data.boards === 'object') ? data.boards : data;
  const commanders = extractBoard(boards && boards.commanders);
  const mainboard = extractBoard(boards && boards.mainboard);
  const sideboard = extractBoard(boards && boards.sideboard);
  return { deckName, commanders, mainboard, sideboard };
}

function formatParsedDeckToText({ commanders, mainboard, sideboard }) {
  const lines = [];
  if (commanders && commanders.length) {
    lines.push('COMMANDER:');
    commanders.forEach(c => lines.push(`${c.qty || 1} ${c.name}`));
    lines.push('');
  }
  if (mainboard && mainboard.length) {
    lines.push('Deck');
    mainboard.forEach(c => lines.push(`${c.qty || 1} ${c.name}`));
  }
  if (sideboard && sideboard.length) {
    lines.push('');
    lines.push('Sideboard');
    sideboard.forEach(c => lines.push(`${c.qty || 1} ${c.name}`));
  }
  return lines.join('\n').trim();
}

async function loadDeckFromUrl(rawUrl) {
  const info = detectDeckUrlProvider(rawUrl);
  if (!info) {
    setDeckUrlStatus('error', 'Enter a valid deck link from <strong>Archidekt</strong>, <strong>Moxfield</strong>, <strong>Scryfall</strong>, or <strong>MTGGoldfish</strong>.');
    return null;
  }

  const loadBtn = document.getElementById('btnFetchDeckUrl');
  const submitBtn = document.getElementById('importSubmitBtn');
  if (loadBtn) loadBtn.disabled = true;
  if (submitBtn) submitBtn.disabled = true;
  setDeckUrlStatus('loading', `Fetching deck from <strong>${escapeHtmlStr(info.label)}</strong>...`);

  try {
    let fetched = null;
    let wasBlocked = false;
    for (const url of info.fetchUrls) {
      const res = await fetchDeckResource(url, info.expectJson);
      if (res.ok) {
        fetched = res;
        break;
      }
      if (res.blocked) wasBlocked = true;
    }

    if (!fetched) {
      const safeLink = escapeHtmlStr(info.canonicalUrl);
      const exportHint = info.provider === 'moxfield'
        ? 'Open the deck, click <strong>More &rarr; Export &rarr; Copy for MTGO / Text</strong>, then paste below.'
        : (info.provider === 'archidekt'
          ? 'Make sure the deck is set to <strong>Public</strong>, or open it and use <strong>Extras &rarr; Export Deck</strong>, then paste below.'
          : 'Make sure the deck link is public, or copy its text export and paste below.');
      setDeckUrlStatus(
        'error',
        `Could not fetch directly from <strong>${escapeHtmlStr(info.label)}</strong>${wasBlocked ? ' (blocked by site CORS/anti-bot protection)' : ''}. ` +
        `<a href="${safeLink}" target="_blank" rel="noopener noreferrer">Open Deck &nearr;</a> — ${exportHint}`
      );
      return null;
    }

    let formattedText = '';
    let summaryLabel = info.label;
    let totalCount = 0;

    if (info.provider === 'archidekt') {
      const parsed = parseArchidektDeckJson(fetched.data);
      formattedText = formatParsedDeckToText(parsed);
      summaryLabel = `${parsed.deckName} (${info.label})`;
      totalCount = [...parsed.commanders, ...parsed.mainboard, ...parsed.sideboard].reduce((sum, c) => sum + (c.qty || 1), 0);
    } else if (info.provider === 'moxfield') {
      const parsed = parseMoxfieldDeckJson(fetched.data);
      formattedText = formatParsedDeckToText(parsed);
      summaryLabel = `${parsed.deckName} (${info.label})`;
      totalCount = [...parsed.commanders, ...parsed.mainboard, ...parsed.sideboard].reduce((sum, c) => sum + (c.qty || 1), 0);
    } else {
      formattedText = String(fetched.text || '').trim();
      const parsedCount = parseDecklist(formattedText);
      totalCount = [...parsedCount.commanders, ...parsedCount.mainboard, ...parsedCount.sideboard].reduce((sum, c) => sum + (c.qty || 1), 0);
    }

    if (!formattedText || totalCount === 0) {
      setDeckUrlStatus('error', `Loaded response from <strong>${escapeHtmlStr(info.label)}</strong>, but no playable cards were found. Verify the deck is public and non-empty.`);
      return null;
    }

    const inputEl = document.getElementById('decklistInput');
    if (inputEl) inputEl.value = formattedText;
    setDeckUrlStatus('success', `&#10003; Loaded <strong>${escapeHtmlStr(summaryLabel)}</strong> — ${totalCount} card(s) ready to import.`);
    showToast(`Loaded ${totalCount} cards from ${info.label}.`);
    return formattedText;
  } finally {
    if (loadBtn) loadBtn.disabled = false;
    if (submitBtn) submitBtn.disabled = false;
  }
}

/* Deck Parsing (Supports Commander formats + 60-Card Mainboard/Sideboard formats) */
function parseDecklist(raw) {
  const fmt = getFmt();
  const lines = raw.split(/\r?\n/);
  const commanders = [];
  const mainboard = [];
  const sideboard = [];
  let seenBlankAfterCards = false;
  let section = 'auto';

  for (let line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (commanders.length > 0 || mainboard.length > 0) seenBlankAfterCards = true;
      continue;
    }
    if (/^\/\/|^#/.test(trimmed)) {
      if (/sideboard/i.test(trimmed)) section = 'sideboard';
      else if (/commander/i.test(trimmed)) section = 'commander';
      else if (/deck|main/i.test(trimmed)) section = 'main';
      continue;
    }
    if (/^commander:?$/i.test(trimmed)) { section = 'commander'; continue; }
    if (/^(deck|mainboard):?$/i.test(trimmed)) { section = 'main'; continue; }
    if (/^sideboard:?$/i.test(trimmed)) { section = 'sideboard'; continue; }

    let isCmd = section === 'commander';
    let isSb = section === 'sideboard';
    let clean = trimmed;

    if (/^commander:\s*/i.test(clean)) {
      isCmd = true;
      clean = clean.replace(/^commander:\s*/i, '');
    } else if (/^sb:\s*/i.test(clean)) {
      isSb = true;
      clean = clean.replace(/^sb:\s*/i, '');
    }

    let meta = '';
    const metaMatch = clean.match(/\[(.*?)\]/);
    if (metaMatch) {
      meta = metaMatch[1];
      clean = clean.replace(/\[.*?\]/, '').trim();
    }

    clean = clean.replace(/\s+\([A-Z0-9]{2,5}\)\s*\d*.*$/i, '').trim();
    const m = clean.match(/^(\d+)x?\s+(.+)$/i);
    const qty = m ? parseInt(m[1], 10) : 1;
    const cardName = (m ? m[2] : clean).trim();
    if (!cardName) continue;

    if (!fmt.hasCommander) {
      if (isSb || (section === 'auto' && seenBlankAfterCards)) {
        sideboard.push({ name: cardName, qty, meta, isCommander: false });
      } else {
        mainboard.push({ name: cardName, qty, meta, isCommander: false });
      }
    } else {
      if (!seenBlankAfterCards && section === 'auto' && commanders.length < 2 && qty === 1 && lines.some(l => l.trim() === '')) {
        commanders.push({ name: cardName, qty: 1, meta, isCommander: true });
      } else if (isCmd) {
        commanders.push({ name: cardName, qty: 1, meta, isCommander: true });
      } else if (isSb) {
        sideboard.push({ name: cardName, qty, meta, isCommander: false });
      } else {
        mainboard.push({ name: cardName, qty, meta, isCommander: false });
      }
    }
  }

  if (fmt.hasCommander && commanders.length === 0 && mainboard.length > 0) {
    const first = mainboard.shift();
    first.isCommander = true;
    commanders.push(first);
  }
  return { commanders, mainboard, sideboard };
}

function storeScryfallCard(queryName, c) {
  const f0 = c.card_faces && c.card_faces[0];
  const f1 = c.card_faces && c.card_faces[1];
  const img = c.image_uris
    ? c.image_uris.normal
    : (f0 && f0.image_uris ? f0.image_uris.normal : '');
  const backImg = (f1 && f1.image_uris && f1.image_uris.normal) ? f1.image_uris.normal : '';
  const backName = (f1 && f1.name) ? f1.name : '';
  const backTypeLine = (f1 && f1.type_line) ? f1.type_line : '';
  const backOracleText = (f1 && f1.oracle_text) ? f1.oracle_text : '';
  const backPower = (f1 && f1.power !== undefined) ? String(f1.power) : '';
  const backToughness = (f1 && f1.toughness !== undefined) ? String(f1.toughness) : '';
  const typeLine = c.type_line || (f0 && f0.type_line) || '';
  const oracleText = c.oracle_text !== undefined ? c.oracle_text : ((f0 && f0.oracle_text) || '');
  const manaCost = c.mana_cost || (f0 && f0.mana_cost) || '';
  const basePower = c.power !== undefined ? String(c.power) : ((f0 && f0.power !== undefined) ? String(f0.power) : '');
  const baseToughness = c.toughness !== undefined ? String(c.toughness) : ((f0 && f0.toughness !== undefined) ? String(f0.toughness) : '');
  const baseLoyalty = c.loyalty !== undefined ? String(c.loyalty) : ((f0 && f0.loyalty !== undefined) ? String(f0.loyalty) : '');
  const keywords = Array.isArray(c.keywords) ? c.keywords : [];
  const colors = Array.isArray(c.colors) ? c.colors : ((f0 && Array.isArray(f0.colors)) ? f0.colors : []);
  const row = classifyBoardRow(typeLine, c.name || queryName, '');
  const entry = {
    img, backImg, backName, backTypeLine, backOracleText, backPower, backToughness,
    typeLine, oracleText, manaCost, basePower, baseToughness, baseLoyalty, keywords, colors, row
  };
  if (c.name) cardMetaCache[c.name.toLowerCase()] = entry;
  if (queryName) cardMetaCache[queryName.toLowerCase()] = entry;
  return entry;
}

async function fetchScryfallMetadata(uniqueNames, onProgress) {
  const results = {};
  const chunks = [];
  for (let i = 0; i < uniqueNames.length; i += 75) {
    chunks.push(uniqueNames.slice(i, i + 75));
  }

  let processed = 0;
  for (const chunk of chunks) {
    try {
      const resp = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk.map(name => ({ name })) })
      });
      if (resp.ok) {
        const data = await resp.json();
        (data.data || []).forEach(c => {
          const entry = storeScryfallCard(c.name, c);
          if (entry.img) results[c.name.toLowerCase()] = entry;
        });
      }
    } catch (e) {}
    processed += chunk.length;
    if (onProgress) onProgress(Math.min(80, Math.round((processed / uniqueNames.length) * 80)));
  }

  const misses = uniqueNames.filter(n => !results[n.toLowerCase()]);
  for (let i = 0; i < misses.length; i++) {
    const name = misses[i];
    try {
      const resp = await fetch('https://api.scryfall.com/cards/named?fuzzy=' + encodeURIComponent(name));
      if (resp.ok) {
        const c = await resp.json();
        const entry = storeScryfallCard(name, c);
        if (entry.img) results[name.toLowerCase()] = entry;
      }
    } catch (e) {}
    if (onProgress) onProgress(80 + Math.round(((i + 1) / Math.max(1, misses.length)) * 20));
    await new Promise(r => setTimeout(r, 85));
  }
  return results;
}

async function importDeckFromModal() {
  const urlInputEl = document.getElementById('deckUrlInput');
  const deckInputEl = document.getElementById('decklistInput');
  let raw = deckInputEl ? deckInputEl.value.trim() : '';
  const suppliedUrl = urlInputEl ? urlInputEl.value.trim() : '';

  if ((!raw && suppliedUrl) || (raw && !raw.includes('\n') && detectDeckUrlProvider(raw))) {
    const targetUrl = raw && detectDeckUrlProvider(raw) ? raw : suppliedUrl;
    if (urlInputEl && !suppliedUrl) urlInputEl.value = targetUrl;
    const loaded = await loadDeckFromUrl(targetUrl);
    if (!loaded) return;
    raw = loaded.trim();
  }
  if (!raw) return;
  const fmt = getFmt();
  const seatIdx = roomMode === 'FISHBOWL'
    ? 0
    : (isMultiplayerLockedMode() ? mySeat : (parseInt(document.getElementById('importSeatSelect').value, 10) || 0));
  if (!assertSeatControl(seatIdx)) return;

  const btn = document.getElementById('importSubmitBtn');
  const pWrap = document.getElementById('progressWrap');
  const pFill = document.getElementById('progressFill');
  const pText = document.getElementById('progressText');

  btn.disabled = true;
  pWrap.style.display = 'block';
  pFill.style.width = '10%';

  const { commanders, mainboard, sideboard } = parseDecklist(raw);
  const uniqueNames = [...new Set([...commanders, ...mainboard, ...sideboard].map(x => x.name))];
  const metaMap = await fetchScryfallMetadata(uniqueNames, (pct) => {
    pFill.style.width = pct + '%';
    pText.textContent = 'Fetching Scryfall metadata (' + pct + '%)...';
  });

  const seat = gameState.seats[seatIdx];
  seat.library = [];
  seat.hand = [];
  seat.battlefield = [];
  seat.graveyard = [];
  seat.exile = [];
  seat.commandZone = [];
  seat.sideboard = [];
  seat.cmdTax = 0;
  seat.life = fmt.startingLife;
  seat.playWithTopRevealed = false;
  seat.handRevealedToAll = false;

  const buildImportedCard = (entry, isCmd) => {
    const found = metaMap[entry.name.toLowerCase()];
    const img = (found && found.img) || generateProxyCardDataUrl(entry.name, entry.meta);
    const typeLine = (found && found.typeLine) || entry.meta || '';
    const row = (found && found.row) || classifyBoardRow(typeLine, entry.name, entry.meta);
    return normalizeCardObject({
      id: uid(),
      name: entry.name,
      img,
      backImg: (found && found.backImg) || '',
      backName: (found && found.backName) || '',
      backTypeLine: (found && found.backTypeLine) || '',
      backOracleText: (found && found.backOracleText) || '',
      backPower: (found && found.backPower) || '',
      backToughness: (found && found.backToughness) || '',
      oracleText: (found && found.oracleText) || '',
      manaCost: (found && found.manaCost) || '',
      basePower: (found && found.basePower) || '',
      baseToughness: (found && found.baseToughness) || '',
      baseLoyalty: (found && found.baseLoyalty) || '',
      keywords: (found && found.keywords) || [],
      colors: (found && found.colors) || [],
      meta: entry.meta,
      typeLine,
      row,
      isCommander: Boolean(isCmd),
      tapped: false,
      counters: 0
    }, seatIdx);
  };

  commanders.forEach(c => {
    seat.commandZone.push(buildImportedCard(c, true));
  });

  mainboard.forEach(entry => {
    for (let i = 0; i < entry.qty; i++) {
      seat.library.push(buildImportedCard(entry, false));
    }
  });

  sideboard.forEach(entry => {
    for (let i = 0; i < entry.qty; i++) {
      seat.sideboard.push(buildImportedCard(entry, false));
    }
  });

  shuffleArray(seat.library);
  for (let i = 0; i < 7 && seat.library.length > 0; i++) {
    seat.hand.push(seat.library.pop());
  }

  activeSeat = seatIdx;
  if (focusedSeat !== null) focusedSeat = seatIdx;
  btn.disabled = false;
  pWrap.style.display = 'none';
  closeModal('importModal');
  applyModeChrome();
  renderAll();
  broadcastState();
  const importedTotal = commanders.length
    + mainboard.reduce((sum, e) => sum + (e.qty || 1), 0)
    + sideboard.reduce((sum, e) => sum + (e.qty || 1), 0);
  recordTableAction(`imported a deck (${importedTotal} cards) & drew 7`, 'system');
}

function handleDeckTxtFileUpload(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    document.getElementById('decklistInput').value = String(ev.target.result || '');
    showToast(`Loaded ${file.name} into deck importer.`);
  };
  reader.readAsText(file);
  e.target.value = '';
}

// ============================================================================
// 7. Gameplay Actions (Draw, Zones, Mana, Tokens, Look Top X, Scry & Dice)
// ============================================================================
function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

/* Focus & Seat View Controls */
function setBoardFocus(seatIdx) {
  if (roomMode === 'FISHBOWL') return;
  focusedSeat = seatIdx;
  // Never switch hand/activeSeat to an opponent when focusing their board in multiplayer
  if (seatIdx !== null && !isMultiplayerLockedMode()) {
    activeSeat = seatIdx;
  }
  renderAll();
  scheduleCenterTableViewport(false);
}

function toggleSeatFocus(seatIdx) {
  if (roomMode === 'FISHBOWL') return;
  if (focusedSeat === seatIdx) setBoardFocus(null);
  else setBoardFocus(seatIdx);
}

function updateFocusButtons() {
  const allBtn = document.getElementById('btnViewAll');
  if (allBtn) allBtn.classList.toggle('active-pill', focusedSeat === null);
  document.querySelectorAll('.focus-seat-btn').forEach(btn => {
    const s = parseInt(btn.getAttribute('data-seat'), 10);
    btn.classList.toggle('active-pill', focusedSeat === s);
  });
  document.querySelectorAll('.view-seat-btn').forEach(btn => {
    const s = parseInt(btn.getAttribute('data-seat'), 10);
    btn.classList.toggle('active-pill', activeSeat === s);
  });
}

/* Gameplay & Zone Actions (Enforcing Exclusive Seat Control) */
function refreshZoneModalIfOpen() {
  const modal = document.getElementById('zoneModal');
  if (!modal || modal.style.display !== 'flex') return;
  if (librarySearchCtxState.open && librarySearchCtxState.mode === 'card') {
    const s = gameState.seats[librarySearchCtxState.seatIdx];
    const zArr = (s && Array.isArray(s[librarySearchCtxState.zone])) ? s[librarySearchCtxState.zone] : [];
    if (!zArr.some(c => c.id === librarySearchCtxState.cardId)) {
      closeLibrarySearchContextMenu(false);
    }
  }
  renderZoneModalList();
}

function drawCard(seatIdx, syncMeta = null) {
  if (!assertSeatControl(seatIdx)) return;
  const s = gameState.seats[seatIdx];
  if (!s || !s.library.length) return;
  pushUndoSnapshot(`Draw card (${s.name})`);
  const drawnCard = s.library.pop();
  s.hand.push(drawnCard);
  playTableSound('draw');
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState(syncMeta || { source: 'table', action: 'drawCard', zone: 'hand', seatIdx });
  recordTableAction(`drew a card (${getTargetSeatPossessive(seatIdx)}library: ${s.library.length} left)`, 'library');
  emitGameEvent('CARD_DRAWN', { seatIdx, card: drawnCard });
}

function exileTopCards(seatIdx, count, syncMeta = null) {
  if (!assertSeatControl(seatIdx)) return;
  const s = gameState.seats[seatIdx];
  if (!s) return;
  const exiledNames = [];
  for (let i = 0; i < count && s.library.length; i++) {
    const c = s.library.pop();
    s.exile.push(c);
    if (c && c.name) exiledNames.push(c.name);
  }
  if (!exiledNames.length) return;
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState(syncMeta || { source: 'table', action: 'exileTopCards', zone: 'exile', seatIdx });
  recordTableAction(`exiled top ${exiledNames.length} (${exiledNames.join(', ')})`, 'library');
}

function millCards(seatIdx, count, syncMeta = null) {
  if (!assertSeatControl(seatIdx)) return;
  const s = gameState.seats[seatIdx];
  if (!s) return;
  const milledNames = [];
  for (let i = 0; i < count && s.library.length; i++) {
    const c = s.library.pop();
    s.graveyard.push(c);
    if (c && c.name) milledNames.push(c.name);
  }
  if (!milledNames.length) return;
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState(syncMeta || { source: 'table', action: 'millCards', zone: 'graveyard', seatIdx });
  recordTableAction(`milled ${milledNames.length} (${milledNames.join(', ')})`, 'library');
}

function shuffleLibrary(seatIdx, syncMeta = null) {
  if (!assertSeatControl(seatIdx)) return;
  const s = gameState.seats[seatIdx];
  if (!s) return;
  shuffleArray(s.library);
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState(syncMeta || { source: 'table', action: 'shuffleLibrary', zone: 'library', seatIdx });
  recordTableAction(`shuffled ${getTargetSeatPossessive(seatIdx)}library`, 'library');
}

function mulliganHand(seatIdx) {
  if (!assertSeatControl(seatIdx)) return;
  const s = gameState.seats[seatIdx];
  if (!s) return;
  s.library.push(...s.hand);
  s.hand = [];
  shuffleArray(s.library);
  for (let i = 0; i < 7 && s.library.length; i++) s.hand.push(s.library.pop());
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState({ source: 'table', action: 'mulliganHand', zone: 'hand', seatIdx });
  recordTableAction(`mulliganed to ${s.hand.length}`, 'library');
}

function discardRandomFromHand(seatIdx) {
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  const s = gameState.seats[seatIdx];
  if (!s || !Array.isArray(s.hand) || s.hand.length === 0) {
    showToast(`${s ? s.name : 'Seat'}'s hand is empty.`);
    return;
  }
  const pickIdx = s.hand.length === 1 ? 0 : (rollDieValue(s.hand.length) - 1);
  const [card] = s.hand.splice(pickIdx, 1);
  if (!card) return;
  card.tapped = false;
  card.counters = 0;
  s.graveyard.push(card);
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState({ source: 'hand-bar', action: 'randomDiscard', zone: 'graveyard', seatIdx });
  recordTableAction(`discarded ${card.name} at random`, 'play');
  showToast(`Discarded ${card.name} at random to Graveyard.`);
}

function untapAll(seatIdx) {
  if (!assertSeatControl(seatIdx)) return;
  const s = gameState.seats[seatIdx];
  if (!s) return;
  pushUndoSnapshot(`Untap all (${s.name})`);
  let skipped = 0;
  s.battlefield.forEach(c => {
    if (c.noUntap) {
      if (c.tapped) skipped++;
    } else {
      c.tapped = false;
    }
  });
  renderAll();
  broadcastState();
  if (skipped > 0) {
    showToast(`Untapped permanents (${skipped} locked/frozen stayed tapped).`);
  }
}

function clearTemporaryTurnEffects() {
  (gameState.seats || []).forEach(seat => {
    if (!seat || !Array.isArray(seat.battlefield)) return;
    seat.battlefield.forEach(c => {
      c.ptMod = '';
      c.damage = 0;
    });
  });
  gameState.continuousEffects = (Array.isArray(gameState.continuousEffects) ? gameState.continuousEffects : [])
    .filter(e => e && e.duration !== 'eot');
}

function passTurn() {
  if (isSpectatorMode()) return;
  const fmt = getFmt();
  const seatsInGame = Math.max(1, roomMode === 'FISHBOWL' ? 1 : fmt.maxSeats);
  if (typeof turnSeat !== 'number' || Number.isNaN(turnSeat) || turnSeat < 0) turnSeat = 0;
  if (typeof turnCount !== 'number' || Number.isNaN(turnCount) || turnCount < 1) turnCount = 1;

  if (isMultiplayerLockedMode() && !canControlSeat(turnSeat)) {
    const curName = gameState.seats[turnSeat] ? gameState.seats[turnSeat].name : `Seat ${turnSeat + 1}`;
    showToast(`\uD83D\uDD12 It is currently ${curName}'s turn. Wait for them to pass.`);
    return;
  }

  pushUndoSnapshot('Pass Turn');
  // Clear combat targets, manual target arrows, temp buffs/damage, and empty outgoing turn player's floating mana
  clearCombatTargets(false, true);
  clearTemporaryTurnEffects();
  if (gameState.seats[turnSeat]) {
    gameState.seats[turnSeat].manaPool = createEmptyManaPool();
  }
  gameState.phaseIdx = 0;

  if (roomMode === 'FISHBOWL') {
    turnCount += 1;
    gameState.priority = createDefaultPriorityState(0);
    untapAll(0);
    drawCard(0);
  } else if (isMultiplayerLockedMode()) {
    turnSeat = (turnSeat + 1) % seatsInGame;
    if (turnSeat === 0) turnCount += 1;
    gameState.priority = createDefaultPriorityState(turnSeat);
    // Never switch focus or activeSeat to an opponent, and never draw/untap for an opponent
    if (canControlSeat(turnSeat)) {
      const nextSeatObj = gameState.seats[turnSeat];
      if (nextSeatObj) nextSeatObj.battlefield.forEach(c => { if (!c.noUntap) c.tapped = false; });
    }
    renderAll();
    broadcastState({ source: 'turn', action: 'passTurn', seatIdx: turnSeat });
  } else {
    turnSeat = (turnSeat + 1) % seatsInGame;
    if (turnSeat === 0) turnCount += 1;
    gameState.priority = createDefaultPriorityState(turnSeat);
    const nextSeatObj = gameState.seats[turnSeat];
    if (nextSeatObj) {
      nextSeatObj.battlefield.forEach(c => { if (!c.noUntap) c.tapped = false; });
      if (nextSeatObj.library.length) nextSeatObj.hand.push(nextSeatObj.library.pop());
    }
    renderAll();
    broadcastState({ source: 'turn', action: 'passTurn', seatIdx: turnSeat });
  }
  playTableSound('turn');
  applyModeChrome();
  const curTurnName = gameState.seats[turnSeat] ? gameState.seats[turnSeat].name : `Seat ${turnSeat + 1}`;
  recordTableAction(`passed the turn \u2192 Turn ${turnCount} (${curTurnName})`, 'system');
  showToast(`Passed turn \u2192 ${curTurnName} (Turn ${turnCount})`);
}

/* Steps & Phases + Interactive Combat Engine */
function hasActiveCombat() {
  const c = gameState.combat;
  if (!c) return false;
  return Object.keys(c.attackers || {}).length > 0 || Object.keys(c.blockers || {}).length > 0;
}

function findBattlefieldCard(seatIdx, cardId) {
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat || !Array.isArray(seat.battlefield)) return null;
  return seat.battlefield.find(c => c.id === cardId) || null;
}

function pruneInvalidCombatEntries() {
  gameState.combat = normalizeCombatState(gameState.combat);
  const { attackers, blockers } = gameState.combat;
  Object.entries(attackers).forEach(([cardId, info]) => {
    const atkCard = findBattlefieldCard(info.attackerSeat, cardId);
    if (!atkCard) {
      delete attackers[cardId];
      return;
    }
    if (info.targetType === 'planeswalker' && info.targetCardId) {
      const pwCard = findBattlefieldCard(info.targetSeat, info.targetCardId);
      if (!pwCard) {
        delete attackers[cardId];
      }
    }
  });
  Object.entries(blockers).forEach(([blockerCardId, info]) => {
    const blkCard = findBattlefieldCard(info.blockerSeat, blockerCardId);
    if (!blkCard || !attackers[info.attackerCardId]) {
      delete blockers[blockerCardId];
    }
  });
  if (combatUiState.pendingAttackerCardId && !findBattlefieldCard(combatUiState.pendingAttackerSeatIdx, combatUiState.pendingAttackerCardId)) {
    resetCombatUiState();
  }
  if (combatUiState.pendingBlockerCardId && !findBattlefieldCard(combatUiState.pendingBlockerSeatIdx, combatUiState.pendingBlockerCardId)) {
    resetCombatUiState();
  }
}

function hasActiveTargets() {
  return Array.isArray(gameState.targets) && gameState.targets.length > 0;
}

function pruneInvalidAttachmentsAndTargets() {
  const bfCardIds = new Set();
  (gameState.seats || []).forEach(seat => {
    if (!seat || !Array.isArray(seat.battlefield)) return;
    seat.battlefield.forEach(c => { if (c && c.id) bfCardIds.add(c.id); });
  });
  (gameState.seats || []).forEach(seat => {
    if (!seat || !Array.isArray(seat.battlefield)) return;
    seat.battlefield.forEach(c => {
      if (c && c.attachedTo && (!bfCardIds.has(c.attachedTo) || c.attachedTo === c.id)) {
        c.attachedTo = null;
      }
    });
  });
  const stackIds = new Set((gameState.stack || []).map(s => s.id));
  gameState.targets = normalizeTargetsState(gameState.targets).filter(t => {
    const srcOk = t.sourceType === 'stack' ? stackIds.has(t.sourceId) : bfCardIds.has(t.sourceId);
    const tgtOk = t.targetType === 'player' ? true : (t.targetCardId && bfCardIds.has(t.targetCardId));
    return srcOk && tgtOk;
  });
}

function clearCombatTargets(shouldBroadcast = true, silent = false) {
  const hadAnything = hasActiveCombat() || hasActiveTargets();
  if (shouldBroadcast && hadAnything) pushUndoSnapshot('Clear Combat & Targets');
  gameState.combat = createEmptyCombatState();
  gameState.targets = [];
  resetCombatUiState();
  if (shouldBroadcast) {
    renderAll();
    broadcastState({ source: 'combat', action: 'clearCombat' });
  }
  if (hadAnything && !silent) {
    recordTableAction('cleared combat & target arrows (Cleanup)', 'system');
    showToast('Cleared all combat & target arrows.');
  }
}

function setGamePhase(nextIdx) {
  if (isSpectatorMode()) return;
  const clamped = Math.max(0, Math.min(TURN_PHASES.length - 1, Number(nextIdx) || 0));
  if (isMultiplayerLockedMode() && !canControlSeat(turnSeat)) {
    const turnOwner = gameState.seats[turnSeat] ? gameState.seats[turnSeat].name : `Seat ${turnSeat + 1}`;
    showToast(`\uD83D\uDD12 Only ${turnOwner} can advance phases during their turn.`);
    return;
  }
  gameState.phaseIdx = clamped;
  gameState.priority = normalizePriorityState(gameState.priority, turnSeat);
  gameState.priority.holderSeat = turnSeat;
  gameState.priority.passedSeats = [];
  // Auto-cleanup combat targets when leaving combat into Main 2 / End Step / Cleanup
  if ((clamped === 9 || clamped === 10 || clamped === 11) && (hasActiveCombat() || hasActiveTargets())) {
    clearCombatTargets(false, false);
  } else {
    resetCombatUiState();
  }
  if (clamped === 11) {
    clearTemporaryTurnEffects();
  }
  applyModeChrome();
  renderAll();
  broadcastState({ source: 'phase', action: 'setPhase', seatIdx: turnSeat });
  const phaseObj = TURN_PHASES[clamped];
  recordTableAction(`entered ${phaseObj.label}`, 'system');
  const PHASE_TRIGGER_EVENTS = {
    1: 'PHASE_UPKEEP',
    2: 'PHASE_DRAW',
    4: 'PHASE_BEGIN_COMBAT',
    10: 'PHASE_END_STEP'
  };
  if (PHASE_TRIGGER_EVENTS[clamped]) {
    emitGameEvent(PHASE_TRIGGER_EVENTS[clamped], { seatIdx: turnSeat });
  }
}

function advanceGamePhase() {
  if (isSpectatorMode()) return;
  if (isMultiplayerLockedMode() && !canControlSeat(turnSeat)) {
    const turnOwner = gameState.seats[turnSeat] ? gameState.seats[turnSeat].name : `Seat ${turnSeat + 1}`;
    showToast(`\uD83D\uDD12 Only ${turnOwner} can step phases during their turn.`);
    return;
  }
  const cur = Number.isInteger(gameState.phaseIdx) ? gameState.phaseIdx : 0;
  if (cur >= TURN_PHASES.length - 1) {
    passTurn();
  } else {
    setGamePhase(cur + 1);
  }
}

function getValidAttackTargets(attackerSeatIdx) {
  const fmt = getFmt();
  if (roomMode === 'FISHBOWL') {
    return [{ targetType: 'player', targetSeat: null, targetCardId: null, targetName: 'Goldfish Opponent' }];
  }
  const targets = [];
  gameState.seats.slice(0, fmt.maxSeats).forEach((seat, idx) => {
    if (!seat || idx === attackerSeatIdx) return;
    targets.push({
      targetType: 'player',
      targetSeat: idx,
      targetCardId: null,
      targetName: seat.name
    });
    (seat.battlefield || []).forEach(c => {
      if (isPlaneswalkerCard(c)) {
        targets.push({
          targetType: 'planeswalker',
          targetSeat: idx,
          targetCardId: c.id,
          targetName: `${c.name} (${seat.name})`
        });
      }
    });
  });
  return targets;
}

function getIncomingAttackersForSeat(defenderSeatIdx) {
  pruneInvalidCombatEntries();
  const list = [];
  Object.entries(gameState.combat.attackers || {}).forEach(([cardId, info]) => {
    if (info.targetSeat === defenderSeatIdx) {
      const card = findBattlefieldCard(info.attackerSeat, cardId);
      if (card) list.push({ cardId, card, info });
    }
  });
  return list;
}

function toggleAttackMode(seatIdx) {
  if (!assertSeatControl(seatIdx)) return;
  if (combatUiState.mode === 'attack-select' && combatUiState.seatIdx === seatIdx) {
    resetCombatUiState();
  } else {
    combatUiState = {
      mode: 'attack-select',
      seatIdx,
      pendingAttackerCardId: null,
      pendingAttackerSeatIdx: null,
      pendingBlockerCardId: null,
      pendingBlockerSeatIdx: null
    };
    if ((gameState.phaseIdx || 0) < 5 && (!isMultiplayerLockedMode() || canControlSeat(turnSeat))) {
      gameState.phaseIdx = 5;
      broadcastState({ source: 'phase', action: 'setPhase', seatIdx: turnSeat });
    }
  }
  applyModeChrome();
  renderAll();
}

function toggleBlockMode(seatIdx) {
  if (!assertSeatControl(seatIdx)) return;
  const incoming = getIncomingAttackersForSeat(seatIdx);
  if (!incoming.length) {
    showToast('No incoming attackers targeting you or your planeswalkers.');
    return;
  }
  if ((combatUiState.mode === 'block-select' || combatUiState.mode === 'block-assign') && combatUiState.seatIdx === seatIdx) {
    resetCombatUiState();
  } else {
    combatUiState = {
      mode: 'block-select',
      seatIdx,
      pendingAttackerCardId: null,
      pendingAttackerSeatIdx: null,
      pendingBlockerCardId: null,
      pendingBlockerSeatIdx: null
    };
  }
  renderAll();
}

function removeAttacker(cardId, shouldBroadcast = true) {
  if (!gameState.combat || !gameState.combat.attackers[cardId]) return;
  const info = gameState.combat.attackers[cardId];
  if (!assertSeatControl(info.attackerSeat)) return;
  const card = findBattlefieldCard(info.attackerSeat, cardId);
  delete gameState.combat.attackers[cardId];
  Object.entries(gameState.combat.blockers).forEach(([blkId, bInfo]) => {
    if (bInfo.attackerCardId === cardId) delete gameState.combat.blockers[blkId];
  });
  if (combatUiState.pendingAttackerCardId === cardId) {
    combatUiState.mode = 'attack-select';
    combatUiState.pendingAttackerCardId = null;
  }
  if (shouldBroadcast) {
    renderAll();
    broadcastState({ source: 'combat', action: 'removeAttacker', seatIdx: info.attackerSeat });
    if (card) recordTableAction(`removed ${card.name} from combat`, 'play');
  }
}

function assignAttackerTarget(attackerSeat, cardId, targetType, targetSeat, targetCardId, targetName) {
  if (!assertSeatControl(attackerSeat)) return;
  const card = findBattlefieldCard(attackerSeat, cardId);
  if (!card) return;
  derivedBoardState = evaluateDerivedBoard(gameState);
  const atkDerived = derivedBoardState.byCardId.get(cardId);
  const legCheck = checkAttackLegality(atkDerived);
  if (!legCheck.legal && legCheck.warnings.length) {
    showToast(`\u26A0\uFE0F ${legCheck.warnings[0]} (override allowed)`);
  }
  gameState.combat = normalizeCombatState(gameState.combat);
  gameState.combat.attackers[cardId] = {
    attackerSeat,
    targetType: targetType === 'planeswalker' ? 'planeswalker' : 'player',
    targetSeat: Number.isInteger(targetSeat) ? targetSeat : null,
    targetCardId: targetCardId || null,
    targetName: String(targetName || 'Opponent')
  };
  const hasVigilance = Boolean(atkDerived && atkDerived.keywords.includes('Vigilance'));
  if (!hasVigilance) {
    card.tapped = true;
  }
  if ((gameState.phaseIdx || 0) < 5 && (!isMultiplayerLockedMode() || canControlSeat(turnSeat))) {
    gameState.phaseIdx = 5;
  }
  // Stay in attack-select mode so player can quickly click additional attackers
  combatUiState = {
    mode: 'attack-select',
    seatIdx: attackerSeat,
    pendingAttackerCardId: null,
    pendingAttackerSeatIdx: null,
    pendingBlockerCardId: null,
    pendingBlockerSeatIdx: null
  };
  applyModeChrome();
  renderAll();
  broadcastState({ source: 'combat', action: 'declareAttacker', seatIdx: attackerSeat });
  recordTableAction(`declared ${card.name} attacking ${targetName}${hasVigilance ? ' (Vigilance)' : ''}`, 'play');
  emitGameEvent('ATTACKS', { seatIdx: attackerSeat, card });
}

function handleCreatureAttackClick(seatIdx, card) {
  if (!assertSeatControl(seatIdx)) return;
  gameState.combat = normalizeCombatState(gameState.combat);
  if (gameState.combat.attackers[card.id]) {
    removeAttacker(card.id, true);
    return;
  }
  const targets = getValidAttackTargets(seatIdx);
  if (!targets.length) {
    showToast('No valid attack targets available.');
    return;
  }
  if (targets.length === 1) {
    const t = targets[0];
    assignAttackerTarget(seatIdx, card.id, t.targetType, t.targetSeat, t.targetCardId, t.targetName);
    return;
  }
  combatUiState = {
    mode: 'attack-target',
    seatIdx,
    pendingAttackerCardId: card.id,
    pendingAttackerSeatIdx: seatIdx,
    pendingBlockerCardId: null,
    pendingBlockerSeatIdx: null
  };
  renderAll();
}

function removeBlocker(blockerCardId, shouldBroadcast = true) {
  if (!gameState.combat || !gameState.combat.blockers[blockerCardId]) return;
  const info = gameState.combat.blockers[blockerCardId];
  if (!assertSeatControl(info.blockerSeat)) return;
  const card = findBattlefieldCard(info.blockerSeat, blockerCardId);
  delete gameState.combat.blockers[blockerCardId];
  if (shouldBroadcast) {
    renderAll();
    broadcastState({ source: 'combat', action: 'removeBlocker', seatIdx: info.blockerSeat });
    if (card) recordTableAction(`removed ${card.name} from blocking`, 'play');
  }
}

function assignBlockerToAttacker(blockerSeat, blockerCardId, attackerCardId) {
  if (!assertSeatControl(blockerSeat)) return;
  gameState.combat = normalizeCombatState(gameState.combat);
  const atkInfo = gameState.combat.attackers[attackerCardId];
  if (!atkInfo || atkInfo.targetSeat !== blockerSeat) {
    showToast('You can only block creatures attacking you or your planeswalkers.');
    return;
  }
  const blkCard = findBattlefieldCard(blockerSeat, blockerCardId);
  const atkCard = findBattlefieldCard(atkInfo.attackerSeat, attackerCardId);
  if (!blkCard || !atkCard) return;
  derivedBoardState = evaluateDerivedBoard(gameState);
  const atkDerived = derivedBoardState.byCardId.get(attackerCardId);
  const blkDerived = derivedBoardState.byCardId.get(blockerCardId);
  const blkCheck = checkBlockLegality(atkDerived, blkDerived, blkCard);
  if (!blkCheck.legal && blkCheck.warnings.length) {
    showToast(`\u26A0\uFE0F ${blkCheck.warnings[0]} (override allowed)`);
  }
  gameState.combat.blockers[blockerCardId] = {
    blockerSeat,
    attackerCardId,
    attackerSeat: atkInfo.attackerSeat
  };
  combatUiState = {
    mode: 'block-select',
    seatIdx: blockerSeat,
    pendingAttackerCardId: null,
    pendingAttackerSeatIdx: null,
    pendingBlockerCardId: null,
    pendingBlockerSeatIdx: null
  };
  renderAll();
  broadcastState({ source: 'combat', action: 'declareBlocker', seatIdx: blockerSeat });
  recordTableAction(`assigned ${blkCard.name} to block ${atkCard.name}`, 'play');
  emitGameEvent('BLOCKS', { seatIdx: blockerSeat, card: blkCard });
}

function handleCreatureBlockClick(seatIdx, card) {
  if (!assertSeatControl(seatIdx)) return;
  gameState.combat = normalizeCombatState(gameState.combat);
  if (gameState.combat.blockers[card.id]) {
    removeBlocker(card.id, true);
    return;
  }
  const incoming = getIncomingAttackersForSeat(seatIdx);
  if (!incoming.length) {
    showToast('No incoming attackers targeting you or your planeswalkers.');
    return;
  }
  if (incoming.length === 1) {
    assignBlockerToAttacker(seatIdx, card.id, incoming[0].cardId);
    return;
  }
  combatUiState = {
    mode: 'block-assign',
    seatIdx,
    pendingAttackerCardId: null,
    pendingAttackerSeatIdx: null,
    pendingBlockerCardId: card.id,
    pendingBlockerSeatIdx: seatIdx
  };
  renderAll();
}

function togglePhaseStop(phaseIdx) {
  if (isSpectatorMode()) return;
  const p = Number(phaseIdx);
  if (!Number.isInteger(p) || p < 0 || p >= TURN_PHASES.length) return;
  if (localPhaseStops.has(p)) localPhaseStops.delete(p);
  else localPhaseStops.add(p);
  try { localStorage.setItem('cts_phase_stops', JSON.stringify(Array.from(localPhaseStops))); } catch (e) {}
  renderPhaseBar();
  showToast(`${localPhaseStops.has(p) ? 'Set' : 'Removed'} stop on ${TURN_PHASES[p].label}.`);
}

function passPriority() {
  if (isSpectatorMode()) return;
  const fmt = getFmt();
  const seatsInGame = Math.max(1, roomMode === 'FISHBOWL' ? 1 : fmt.maxSeats);
  gameState.priority = normalizePriorityState(gameState.priority, turnSeat);
  const actorSeat = isMultiplayerLockedMode() ? mySeat : gameState.priority.holderSeat;

  if (!gameState.priority.passedSeats.includes(actorSeat)) {
    gameState.priority.passedSeats.push(actorSeat);
  }
  const yieldedSet = new Set(gameState.priority.yieldedSeats);
  const passedSet = new Set(gameState.priority.passedSeats);

  let nextHolder = null;
  for (let offset = 1; offset <= seatsInGame; offset++) {
    const cand = (actorSeat + offset) % seatsInGame;
    if (!yieldedSet.has(cand) && !passedSet.has(cand)) {
      nextHolder = cand;
      break;
    }
  }

  playTableSound('priority');
  if (nextHolder === null) {
    // Everyone passed priority!
    gameState.priority.holderSeat = turnSeat;
    gameState.priority.passedSeats = [];
    if ((gameState.stack || []).length > 0 && (!isMultiplayerLockedMode() || canControlSeat(turnSeat))) {
      showToast('\u2713 All players passed priority — click Resolve Top on The Stack.');
    } else if (!isMultiplayerLockedMode() || canControlSeat(turnSeat)) {
      advanceGamePhase();
      return;
    } else {
      showToast('\u2713 All players passed priority.');
    }
  } else {
    gameState.priority.holderSeat = nextHolder;
    const nextName = gameState.seats[nextHolder] ? gameState.seats[nextHolder].name : `Seat ${nextHolder + 1}`;
    showToast(`Passed priority \u2192 ${nextName}`);
  }
  renderPhaseBar();
  broadcastState({ source: 'priority', action: 'passPriority', seatIdx: actorSeat });
  recordTableAction('passed priority (F2)', 'system');
}

function toggleYieldTurn() {
  if (isSpectatorMode()) return;
  const actorSeat = isMultiplayerLockedMode() ? mySeat : getActionSeat();
  gameState.priority = normalizePriorityState(gameState.priority, turnSeat);
  const idx = gameState.priority.yieldedSeats.indexOf(actorSeat);
  const isNowYielded = idx === -1;
  if (isNowYielded) {
    gameState.priority.yieldedSeats.push(actorSeat);
    if (gameState.priority.holderSeat === actorSeat) {
      passPriority();
      return;
    }
  } else {
    gameState.priority.yieldedSeats.splice(idx, 1);
  }
  renderAll();
  broadcastState({ source: 'priority', action: 'toggleYield', seatIdx: actorSeat });
  recordTableAction(isNowYielded ? 'yielded until end of turn (F6)' : 'cancelled F6 yield', 'system');
  showToast(isNowYielded ? 'F6 Yield active until end of turn.' : 'F6 Yield cancelled.');
}

function renderPhaseBar() {
  const bar = document.getElementById('phaseBar');
  if (!bar) return;
  const curIdx = Math.max(0, Math.min(TURN_PHASES.length - 1, Number(gameState.phaseIdx) || 0));
  const turnOwner = gameState.seats && gameState.seats[turnSeat] ? gameState.seats[turnSeat].name : `Seat ${turnSeat + 1}`;
  const canStep = !isSpectatorMode() && (!isMultiplayerLockedMode() || canControlSeat(turnSeat));
  gameState.priority = normalizePriorityState(gameState.priority, turnSeat);
  const prioSeat = gameState.priority.holderSeat;
  const prioName = gameState.seats && gameState.seats[prioSeat] ? gameState.seats[prioSeat].name : `Seat ${prioSeat + 1}`;
  const myActor = isMultiplayerLockedMode() ? mySeat : getActionSeat();
  const isMyPrio = !isSpectatorMode() && (!isMultiplayerLockedMode() || prioSeat === mySeat);
  const isMyYield = gameState.priority.yieldedSeats.includes(myActor);

  const labelEl = document.getElementById('phaseTurnLabel');
  if (labelEl) {
    labelEl.textContent = `T${turnCount} \u2022 ${turnOwner}`;
  }
  const prioBadge = document.getElementById('phasePriorityBadge');
  if (prioBadge) {
    prioBadge.textContent = `Prio: ${prioName}`;
    prioBadge.classList.toggle('is-my-priority', isMyPrio);
  }

  document.querySelectorAll('#phaseStepsTrack .phase-step-btn').forEach(btn => {
    const idx = parseInt(btn.getAttribute('data-phase'), 10);
    btn.classList.toggle('is-current', idx === curIdx);
    btn.classList.toggle('is-passed', idx < curIdx);
    btn.classList.toggle('has-stop', localPhaseStops.has(idx));
    btn.disabled = !canStep;
  });

  const passPrioBtn = document.getElementById('btnPassPriority');
  if (passPrioBtn) {
    passPrioBtn.disabled = isSpectatorMode();
    passPrioBtn.classList.toggle('is-my-priority', isMyPrio);
  }
  const yieldBtn = document.getElementById('btnYieldTurn');
  if (yieldBtn) {
    yieldBtn.disabled = isSpectatorMode();
    yieldBtn.classList.toggle('is-yielded', isMyYield);
    yieldBtn.textContent = isMyYield ? '✓ F6 Yielded' : 'F6 Yield';
  }

  const nextBtn = document.getElementById('btnNextPhase');
  if (nextBtn) {
    nextBtn.disabled = !canStep;
    nextBtn.textContent = curIdx >= TURN_PHASES.length - 1 ? 'End Turn \u2192' : 'Step \u2192';
  }

  const cleanupBtn = document.getElementById('btnCleanupCombat');
  if (cleanupBtn) {
    const active = hasActiveCombat() || hasActiveTargets();
    cleanupBtn.style.display = (active && !isSpectatorMode()) ? 'inline-flex' : 'none';
    cleanupBtn.disabled = isMultiplayerLockedMode() && !canControlSeat(turnSeat) && !hasActiveTargets();
  }
}

/* Docked MTGO Stack Panel (LIFO) + Workspace SVG Arrow Renderer */
function applyMtgoSidebarUi() {
  const ws = document.getElementById('tableWorkspace');
  const btn = document.getElementById('btnToggleMtgoSidebar');
  if (ws) ws.classList.toggle('is-sidebar-collapsed', !mtgoSidebarOpen);
  if (btn) {
    btn.classList.toggle('active-pill', mtgoSidebarOpen);
    btn.innerHTML = mtgoSidebarOpen ? '&#9707; Rail' : '&#9707; Show Rail';
  }
  if (mtgoSidebarOpen) hidePreview();
  requestAnimationFrame(renderTableArrows);
}

function toggleMtgoSidebar(explicitState = null) {
  mtgoSidebarOpen = explicitState !== null ? Boolean(explicitState) : !mtgoSidebarOpen;
  try { localStorage.setItem('cts_mtgo_sidebar', mtgoSidebarOpen ? '1' : '0'); } catch (e) {}
  applyMtgoSidebarUi();
}

function renderStackPanel() {
  const stack = normalizeStackState(gameState.stack);
  gameState.stack = stack;
  const toggleBtn = document.getElementById('btnToggleStack');
  if (toggleBtn) {
    toggleBtn.textContent = `\uD83D\uDCDA Stack (${stack.length})`;
    toggleBtn.classList.toggle('active-pill', stack.length > 0);
  }
  const panel = document.getElementById('stackPanel');
  const titleEl = document.getElementById('stackPanelTitle');
  const listEl = document.getElementById('stackList');
  const resolveTopBtn = document.getElementById('btnResolveTopStack');
  if (!panel || !listEl) return;

  const isDocked = panel.classList.contains('is-docked');
  const shouldShow = isDocked ? true : (stack.length > 0 || stackPanelForceOpen);
  panel.style.display = shouldShow ? 'flex' : 'none';
  panel.classList.toggle('is-empty', stack.length === 0);
  if (titleEl) titleEl.textContent = `The Stack (${stack.length})`;
  if (resolveTopBtn) resolveTopBtn.disabled = isSpectatorMode() || stack.length === 0;
  if (!shouldShow) return;

  listEl.innerHTML = '';
  if (!stack.length) {
    listEl.innerHTML = '<div style="font-size:10.5px;color:var(--muted);text-align:center;padding:4px 2px;">Empty &mdash; right-click any card &rarr; <strong>Put on Stack</strong>.</div>';
    return;
  }

  // LIFO order: top of stack (last element) renders first
  [...stack].reverse().forEach((item, revIdx) => {
    const isTop = revIdx === 0;
    const ctrlSeat = gameState.seats[item.controllerSeat];
    const ctrlName = ctrlSeat ? ctrlSeat.name : `S${item.controllerSeat + 1}`;
    const canAct = !isSpectatorMode();

    const row = document.createElement('div');
    row.className = 'stack-item' + (isTop ? ' is-top' : '');
    row.setAttribute('data-stack-id', item.id);

    const thumbHtml = item.img
      ? `<img class="stack-item-thumb" src="${item.img}" alt="${escapeHtmlStr(item.name)}" />`
      : `<div class="stack-item-ability-icon">${item.kind === 'copy' ? '\u29C9' : '\u26A1'}</div>`;

    const kindBadge = isTop ? '#1 TOP' : `#${revIdx + 1}`;
    const targetSub = item.targetLabel ? ` &bull; \uD83C\uDFAF ${escapeHtmlStr(item.targetLabel)}` : '';
    const oracleHtml = item.oracleText
      ? `<div class="stack-item-oracle">${item.optional ? '<strong>[May]</strong> ' : ''}${escapeHtmlStr(item.oracleText)}</div>`
      : '';
    const quickEffects = Array.isArray(item.quickEffects) ? item.quickEffects : [];
    const quickBtnsHtml = quickEffects.map((qe, qi) =>
      `<button type="button" class="pill stack-quick-btn" data-qe-idx="${qi}" ${canAct ? '' : 'disabled'} title="1-click quick action for this trigger">\u26A1 ${escapeHtmlStr(qe.label || qe.type)}</button>`
    ).join('');

    row.innerHTML = `
      ${thumbHtml}
      <div class="stack-item-body">
        <div class="stack-item-title">${escapeHtmlStr(item.name)}</div>
        <div class="stack-item-meta">${kindBadge} &bull; ${escapeHtmlStr(ctrlName)} (${item.kind})${targetSub}</div>
        ${oracleHtml}
        <div class="stack-item-actions">
          <button type="button" class="success stack-act-resolve" ${canAct ? '' : 'disabled'}>Resolve</button>
          ${quickBtnsHtml}
          <button type="button" class="danger stack-act-counter" ${canAct ? '' : 'disabled'}>Counter</button>
          <button type="button" class="pill stack-act-exile" ${canAct ? '' : 'disabled'}>Exile</button>
          <button type="button" class="pill stack-act-copy" ${canAct ? '' : 'disabled'}>Copy</button>
          <button type="button" class="pill stack-act-target" ${canAct ? '' : 'disabled'}>\uD83C\uDFAF Target</button>
        </div>
      </div>
    `;

    const thumb = row.querySelector('.stack-item-thumb');
    if (thumb && item.img) {
      thumb.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse' && isFinePointer()) showPreview(item.img, item.card || null, item.controllerSeat); });
      thumb.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hidePreview(); });
      thumb.addEventListener('click', () => openCardZoom(item.img));
    }
    row.querySelector('.stack-act-resolve').addEventListener('click', () => resolveStackItem(item.id));
    row.querySelectorAll('.stack-quick-btn').forEach(btn => {
      const qi = parseInt(btn.getAttribute('data-qe-idx'), 10);
      if (Number.isInteger(qi) && quickEffects[qi]) {
        btn.addEventListener('click', () => executeStackQuickEffect(item, quickEffects[qi]));
      }
    });
    row.querySelector('.stack-act-counter').addEventListener('click', () => counterStackItem(item.id, false));
    row.querySelector('.stack-act-exile').addEventListener('click', () => counterStackItem(item.id, true));
    row.querySelector('.stack-act-copy').addEventListener('click', () => copyStackItem(item.id));
    row.querySelector('.stack-act-target').addEventListener('click', () => startManualTargetMode('stack', item.id, item.controllerSeat, item.name));

    listEl.appendChild(row);
  });
}

function addAbilityToStack(seatIdx, name, targetLabel = '', sourceCard = null) {
  if (!assertSeatControl(seatIdx)) return;
  const cleanName = String(name || '').trim();
  if (!cleanName) return;
  pushUndoSnapshot(`Put ability on Stack (${cleanName})`);
  gameState.stack = normalizeStackState(gameState.stack);
  gameState.stack.push({
    id: uid(),
    kind: 'ability',
    name: cleanName,
    img: (sourceCard && sourceCard.img) || '',
    meta: 'Trigger / Ability',
    typeLine: 'Triggered / Activated Ability',
    row: 'misc',
    ownerSeat: seatIdx,
    controllerSeat: seatIdx,
    sourceZone: 'battlefield',
    targetLabel: String(targetLabel || '').trim(),
    card: null
  });
  gameState.priority = normalizePriorityState(gameState.priority, turnSeat);
  gameState.priority.holderSeat = seatIdx;
  gameState.priority.passedSeats = [];
  playTableSound('stack');
  renderAll();
  broadcastState({ source: 'stack', action: 'addAbility', seatIdx });
  recordTableAction(`put "${cleanName}" on The Stack${targetLabel ? ` (target: ${targetLabel})` : ''}`, 'play');
  showToast(`Put "${cleanName}" on The Stack.`);
}

function resolveStackItem(stackId) {
  if (isSpectatorMode()) return;
  gameState.stack = normalizeStackState(gameState.stack);
  const idx = gameState.stack.findIndex(s => s.id === stackId);
  if (idx === -1) return;
  pushUndoSnapshot(`Resolve ${gameState.stack[idx].name}`);
  const [item] = gameState.stack.splice(idx, 1);

  let enteredBfCard = null;
  let enteredBfSeat = item.controllerSeat;
  if (item.kind === 'spell' && item.card) {
    const isInstSorc = /\b(instant|sorcery)\b/i.test(item.card.typeLine || item.typeLine || '');
    const destSeatIdx = isInstSorc ? item.ownerSeat : item.controllerSeat;
    const destSeat = gameState.seats[destSeatIdx] || gameState.seats[0];
    if (destSeat) {
      const resolvedCard = normalizeCardObject(item.card, item.ownerSeat);
      resolvedCard.tapped = false;
      if (isInstSorc) {
        resolvedCard.counters = 0;
        resolvedCard.counterMap = {};
        destSeat.graveyard.push(resolvedCard);
      } else {
        resolvedCard.row = resolvedCard.row || classifyBoardRow(resolvedCard.typeLine, resolvedCard.name, resolvedCard.meta);
        if (isPlaneswalkerCard(resolvedCard) && resolvedCard.baseLoyalty && !(resolvedCard.counterMap && resolvedCard.counterMap.Loyalty)) {
          const startLoy = parseBasePTNumber(resolvedCard.baseLoyalty);
          if (startLoy !== null && startLoy > 0) {
            resolvedCard.counterMap = { ...(resolvedCard.counterMap || {}), Loyalty: startLoy };
          }
        }
        destSeat.battlefield.push(resolvedCard);
        enteredBfCard = resolvedCard;
        enteredBfSeat = destSeatIdx;
      }
    }
  }

  gameState.priority = normalizePriorityState(gameState.priority, turnSeat);
  gameState.priority.holderSeat = turnSeat;
  gameState.priority.passedSeats = [];
  pruneInvalidAttachmentsAndTargets();
  renderAll();
  broadcastState({ source: 'stack', action: 'resolveStack', seatIdx: item.controllerSeat });
  recordTableAction(`resolved ${item.name}`, 'play');
  showToast(`Resolved ${item.name}.`);
  if (enteredBfCard) {
    emitGameEvent('ENTERS_BATTLEFIELD', { seatIdx: enteredBfSeat, card: enteredBfCard });
    if (/\bland\b/i.test(enteredBfCard.typeLine || '') || enteredBfCard.row === 'lands') {
      emitGameEvent('LANDFALL', { seatIdx: enteredBfSeat, card: enteredBfCard });
    }
  }
}

// ============================================================================
// Hybrid MTG Rules Engine Integration:
//   - Milestone A: Combat Damage Resolver
//   - Milestone B: Event Bus, APNAP Trigger Queue & Stack Quick-Actions
//   - Milestone C: CR 613 Continuous Effects & Layers Modal
// ============================================================================
function emitGameEvent(type, detail = {}) {
  if (!autoTriggersEnabled || isSpectatorMode()) return;
  derivedBoardState = evaluateDerivedBoard(gameState);
  const detected = detectTriggersForEvent(gameState, derivedBoardState, {
    type,
    turnSeat,
    ...detail
  });
  if (!detected.length) return;
  let added = 0;
  detected.forEach(tr => {
    const dup = pendingTriggers.some(existing =>
      existing.sourceCardId === tr.sourceCardId &&
      existing.eventType === tr.eventType &&
      existing.fullText === tr.fullText
    );
    if (!dup) {
      pendingTriggers.push(tr);
      added++;
    }
  });
  if (added > 0) {
    playTableSound('stack');
    if (!mtgoSidebarOpen && window.innerWidth >= 960) {
      toggleMtgoSidebar(true);
    }
    renderTriggerQueuePanel();
    showToast(`\u26A1 ${added} trigger${added === 1 ? '' : 's'} detected — review APNAP tray.`);
  }
}

function renderTriggerQueuePanel() {
  const panel = document.getElementById('triggerQueuePanel');
  const titleEl = document.getElementById('triggerQueueTitle');
  const listEl = document.getElementById('triggerQueueList');
  if (!panel || !listEl) return;

  if (!pendingTriggers.length || isSpectatorMode()) {
    panel.style.display = 'none';
    return;
  }
  panel.style.display = 'flex';
  if (titleEl) titleEl.textContent = `\u26A1 Triggers Detected (${pendingTriggers.length})`;
  listEl.innerHTML = '';

  pendingTriggers.forEach((tr, idx) => {
    const seat = gameState.seats[tr.controllerSeat];
    const seatName = seat ? seat.name : `Seat ${tr.controllerSeat + 1}`;
    const isActive = tr.controllerSeat === turnSeat;
    const item = document.createElement('div');
    item.className = 'trigger-queue-item';
    item.innerHTML = `
      <div class="trigger-queue-item-head">
        <span>${escapeHtmlStr(tr.sourceName)}</span>
        <span class="badge ${isActive ? 'live' : ''}" style="font-size:9.5px;padding:1px 6px;">${escapeHtmlStr(seatName)}${isActive ? ' (AP)' : ' (NAP)'}</span>
      </div>
      <div class="trigger-queue-item-text">${tr.optional ? '<strong>[May]</strong> ' : ''}${escapeHtmlStr(tr.fullText)}</div>
      <div class="trigger-queue-item-actions">
        <button type="button" class="primary tr-act-stack">Put on Stack</button>
        ${idx > 0 ? '<button type="button" class="pill tr-act-up" title="Move earlier (resolves later)">\u2191</button>' : ''}
        ${idx < pendingTriggers.length - 1 ? '<button type="button" class="pill tr-act-down" title="Move later (resolves first)">\u2193</button>' : ''}
        <button type="button" class="pill tr-act-dismiss">${tr.optional ? 'Decline' : 'Dismiss'}</button>
      </div>
    `;
    item.querySelector('.tr-act-stack').addEventListener('click', () => stackSingleTrigger(tr.id));
    const upBtn = item.querySelector('.tr-act-up');
    if (upBtn) upBtn.addEventListener('click', () => movePendingTriggerOrder(idx, -1));
    const dnBtn = item.querySelector('.tr-act-down');
    if (dnBtn) dnBtn.addEventListener('click', () => movePendingTriggerOrder(idx, 1));
    item.querySelector('.tr-act-dismiss').addEventListener('click', () => dismissPendingTrigger(tr.id));
    listEl.appendChild(item);
  });
}

function movePendingTriggerOrder(idx, dir) {
  const nextIdx = idx + dir;
  if (idx < 0 || nextIdx < 0 || nextIdx >= pendingTriggers.length) return;
  const [moved] = pendingTriggers.splice(idx, 1);
  pendingTriggers.splice(nextIdx, 0, moved);
  renderTriggerQueuePanel();
}

function pushTriggerToStackInternal(tr) {
  gameState.stack = normalizeStackState(gameState.stack);
  gameState.stack.push({
    id: uid(),
    kind: 'ability',
    name: `${tr.sourceName} trigger`,
    img: tr.sourceImg || '',
    meta: 'Triggered Ability',
    typeLine: 'Triggered Ability',
    row: 'misc',
    ownerSeat: tr.controllerSeat,
    controllerSeat: tr.controllerSeat,
    sourceZone: 'battlefield',
    targetLabel: '',
    oracleText: tr.fullText || '',
    optional: Boolean(tr.optional),
    sourceCardId: tr.sourceCardId || '',
    quickEffects: Array.isArray(tr.quickEffects) ? tr.quickEffects : [],
    card: null
  });
}

function stackSingleTrigger(trigId) {
  if (isSpectatorMode()) return;
  const idx = pendingTriggers.findIndex(t => t.id === trigId);
  if (idx === -1) return;
  const [tr] = pendingTriggers.splice(idx, 1);
  pushUndoSnapshot(`Stack ${tr.sourceName} trigger`);
  pushTriggerToStackInternal(tr);
  gameState.priority = normalizePriorityState(gameState.priority, turnSeat);
  gameState.priority.holderSeat = turnSeat;
  gameState.priority.passedSeats = [];
  playTableSound('stack');
  renderAll();
  broadcastState({ source: 'stack', action: 'stackTrigger', seatIdx: tr.controllerSeat });
  recordTableAction(`put ${tr.sourceName} trigger on The Stack`, 'play');
}

function stackAllPendingTriggers() {
  if (isSpectatorMode() || !pendingTriggers.length) return;
  const batch = pendingTriggers.splice(0, pendingTriggers.length);
  pushUndoSnapshot(`Stack ${batch.length} triggers (APNAP)`);
  batch.forEach(tr => pushTriggerToStackInternal(tr));
  gameState.priority = normalizePriorityState(gameState.priority, turnSeat);
  gameState.priority.holderSeat = turnSeat;
  gameState.priority.passedSeats = [];
  playTableSound('stack');
  renderAll();
  broadcastState({ source: 'stack', action: 'stackAllTriggers', seatIdx: turnSeat });
  recordTableAction(`stacked ${batch.length} trigger${batch.length === 1 ? '' : 's'} in APNAP order`, 'play');
  showToast(`Stacked ${batch.length} trigger${batch.length === 1 ? '' : 's'} in APNAP order.`);
}

function dismissPendingTrigger(trigId) {
  pendingTriggers = pendingTriggers.filter(t => t.id !== trigId);
  renderTriggerQueuePanel();
}

function dismissAllPendingTriggers() {
  pendingTriggers = [];
  renderTriggerQueuePanel();
}

function executeStackQuickEffect(stackItem, qEff) {
  if (isSpectatorMode() || !stackItem || !qEff) return;
  const ctrlSeat = Number.isInteger(stackItem.controllerSeat) ? stackItem.controllerSeat : getActionSeat();
  if (!assertSeatControl(ctrlSeat)) return;
  const fmt = getFmt();
  const seat = gameState.seats[ctrlSeat];
  if (!seat) return;

  const qtyNum = Math.max(1, Number(qEff.count ?? qEff.amount) || 1);

  switch (qEff.type) {
    case 'draw': {
      const n = Math.max(1, Math.min(20, qtyNum));
      pushUndoSnapshot(`Trigger Draw ${n} (${seat.name})`);
      let drawn = 0;
      let lastCard = null;
      for (let i = 0; i < n && seat.library.length; i++) {
        lastCard = seat.library.pop();
        seat.hand.push(lastCard);
        drawn++;
      }
      playTableSound('draw');
      renderAll();
      broadcastState({ source: 'stack-quick', action: 'draw', seatIdx: ctrlSeat });
      recordTableAction(`resolved ${stackItem.name}: drew ${drawn} card${drawn === 1 ? '' : 's'}`, 'library');
      showToast(`${seat.name} drew ${drawn} card${drawn === 1 ? '' : 's'}.`);
      if (drawn > 0 && lastCard) emitGameEvent('CARD_DRAWN', { seatIdx: ctrlSeat, card: lastCard });
      break;
    }
    case 'token': {
      const qty = Math.max(1, Math.min(50, qtyNum));
      const tName = String(qEff.tokenName || 'Token').trim();
      const prevModalSeat = tokenModalSeatIdx;
      tokenModalSeatIdx = ctrlSeat;
      submitTokenCreation(tName, qty);
      tokenModalSeatIdx = prevModalSeat;
      break;
    }
    case 'gainLife': {
      adjustLife(ctrlSeat, qtyNum);
      break;
    }
    case 'selfLoseLife': {
      adjustLife(ctrlSeat, -qtyNum);
      break;
    }
    case 'opponentsLoseLife': {
      const amt = qtyNum;
      pushUndoSnapshot(`Opponents -${amt} life (${stackItem.name})`);
      const oppSeats = [];
      for (let i = 0; i < fmt.maxSeats; i++) {
        if (i !== ctrlSeat && gameState.seats[i]) {
          gameState.seats[i].life -= amt;
          oppSeats.push(i);
        }
      }
      renderAll();
      broadcastState({ source: 'stack-quick', action: 'opponentsLoseLife', seatIdx: ctrlSeat });
      recordTableAction(`resolved ${stackItem.name}: each opponent lost ${amt} life`, 'system');
      showToast(`Each opponent lost ${amt} life.`);
      oppSeats.forEach(os => emitGameEvent('LIFE_LOST', { seatIdx: os, amount: amt }));
      break;
    }
    case 'plusCounter': {
      const amt = qtyNum;
      const srcCard = stackItem.sourceCardId ? findBattlefieldCard(ctrlSeat, stackItem.sourceCardId) : null;
      if (srcCard) {
        adjustCounters(ctrlSeat, srcCard.id, amt);
      } else {
        showToast('Source permanent is no longer on the battlefield — adjust counters manually.');
      }
      break;
    }
    case 'scrySurveil': {
      const n = Math.max(1, Math.min(10, qtyNum));
      lookAtTopXCards(ctrlSeat, n, 'scry');
      break;
    }
    case 'mill': {
      const n = Math.max(1, Math.min(20, qtyNum));
      millCards(ctrlSeat, n);
      break;
    }
    case 'energy': {
      adjustPlayerCounter(ctrlSeat, 'energy', qtyNum);
      break;
    }
    case 'tempBuff': {
      const ptMod = String(qEff.ptMod || '+1/+1');
      const srcCard = stackItem.sourceCardId ? findBattlefieldCard(ctrlSeat, stackItem.sourceCardId) : null;
      if (srcCard) {
        pushUndoSnapshot(`${srcCard.name} ${ptMod} EOT`);
        const curParsed = parsePtModString(srcCard.ptMod || '');
        const addParsed = parsePtModString(ptMod);
        const totP = (curParsed.modP || 0) + (addParsed.modP || 0);
        const totT = (curParsed.modT || 0) + (addParsed.modT || 0);
        srcCard.ptMod = `${totP >= 0 ? '+' : ''}${totP}/${totT >= 0 ? '+' : ''}${totT}`;
        renderAll();
        broadcastState({ source: 'stack-quick', action: 'tempBuff', seatIdx: ctrlSeat });
        showToast(`${srcCard.name} gets ${ptMod} until end of turn (${srcCard.ptMod}).`);
      } else {
        showToast('Source creature not found — use Buff P/T menu manually.');
      }
      break;
    }
  }
}

function openCombatDamageModal() {
  if (isSpectatorMode()) return;
  pruneInvalidCombatEntries();
  derivedBoardState = evaluateDerivedBoard(gameState);
  const plan = computeCombatDamagePlan(gameState, derivedBoardState);
  pendingCombatDamagePlan = plan;

  const warnEl = document.getElementById('combatDamageWarnings');
  const prevEl = document.getElementById('combatDamagePreview');
  const applyBtn = document.getElementById('btnApplyCombatDamage');
  if (!prevEl) return;

  if (warnEl) {
    if (plan.warnings.length) {
      warnEl.style.display = 'block';
      warnEl.innerHTML = plan.warnings.map(w => `<div>\u26A0\uFE0F ${escapeHtmlStr(w)}</div>`).join('');
    } else {
      warnEl.style.display = 'none';
      warnEl.innerHTML = '';
    }
  }

  const sections = [];
  if (plan.entries.length) {
    sections.push('<div class="combat-dmg-section-title">Combat Damage Breakdown</div>');
    plan.entries.forEach(line => {
      sections.push(`<div class="combat-dmg-line">${escapeHtmlStr(line)}</div>`);
    });
  } else {
    sections.push('<div class="combat-dmg-line">No combat damage will be dealt (0 power or no attackers).</div>');
  }

  const lifeEntries = Object.entries(plan.lifeChanges).filter(([, d]) => d !== 0);
  const poisonEntries = Object.entries(plan.poisonChanges).filter(([, d]) => d > 0);
  if (lifeEntries.length || poisonEntries.length || plan.cmdDamageChanges.length || plan.pwLoyaltyChanges.length) {
    sections.push('<div class="combat-dmg-section-title">Life, Poison, Commander &amp; Loyalty Changes</div>');
    lifeEntries.forEach(([sIdx, delta]) => {
      const s = gameState.seats[Number(sIdx)];
      const cur = s ? s.life : 0;
      const cls = delta > 0 ? 'combat-dmg-line is-life' : 'combat-dmg-line';
      sections.push(`<div class="${cls}">${escapeHtmlStr(s ? s.name : 'Seat')}: ${delta > 0 ? '+' : ''}${delta} life (${cur} &rarr; ${cur + delta})</div>`);
    });
    poisonEntries.forEach(([sIdx, delta]) => {
      const s = gameState.seats[Number(sIdx)];
      const cur = (s && s.playerCounters && s.playerCounters.poison) || 0;
      sections.push(`<div class="combat-dmg-line is-death">\u2623\uFE0F ${escapeHtmlStr(s ? s.name : 'Seat')}: +${delta} Poison (${cur} &rarr; ${cur + delta})</div>`);
    });
    plan.cmdDamageChanges.forEach(ch => {
      const tgt = gameState.seats[ch.targetSeat];
      const src = gameState.seats[ch.sourceSeat];
      sections.push(`<div class="combat-dmg-line">\u2694\uFE0F ${escapeHtmlStr(tgt ? tgt.name : 'Seat')} takes +${ch.amount} Commander Damage from ${escapeHtmlStr(src ? src.name : 'Seat')}</div>`);
    });
    plan.pwLoyaltyChanges.forEach(ch => {
      sections.push(`<div class="combat-dmg-line">\uD83D\uDD2E ${escapeHtmlStr(ch.name)}: ${ch.delta} Loyalty</div>`);
    });
  }

  if (plan.dyingCards.length) {
    sections.push('<div class="combat-dmg-section-title">State-Based Actions (Dying Permanents)</div>');
    plan.dyingCards.forEach(dc => {
      const s = gameState.seats[dc.seatIdx];
      sections.push(`<div class="combat-dmg-line is-death">\u2620\uFE0F ${escapeHtmlStr(dc.name)} (${escapeHtmlStr(s ? s.name : 'Seat')}) dies &mdash; ${escapeHtmlStr(dc.reason)}</div>`);
    });
  }

  prevEl.innerHTML = sections.join('');
  if (applyBtn) applyBtn.disabled = false;
  document.getElementById('combatDamageModal').style.display = 'flex';
}

function applyCombatDamageResolution() {
  if (isSpectatorMode() || !pendingCombatDamagePlan) return;
  const plan = pendingCombatDamagePlan;
  pendingCombatDamagePlan = null;
  pushUndoSnapshot('Resolve Combat Damage');

  // 1. Life changes
  const lifeEvents = [];
  Object.entries(plan.lifeChanges).forEach(([sIdxStr, delta]) => {
    const sIdx = Number(sIdxStr);
    const s = gameState.seats[sIdx];
    if (s && delta !== 0) {
      s.life += delta;
      lifeEvents.push({ seatIdx: sIdx, delta });
    }
  });

  // 2. Poison changes
  Object.entries(plan.poisonChanges).forEach(([sIdxStr, delta]) => {
    const sIdx = Number(sIdxStr);
    const s = gameState.seats[sIdx];
    if (s && delta > 0) {
      s.playerCounters = normalizePlayerCounters(s.playerCounters);
      s.playerCounters.poison = (s.playerCounters.poison || 0) + delta;
    }
  });

  // 3. Commander damage tracking (life was already adjusted in lifeChanges!)
  plan.cmdDamageChanges.forEach(ch => {
    const tgt = gameState.seats[ch.targetSeat];
    if (tgt) {
      if (!tgt.cmdDamage || typeof tgt.cmdDamage !== 'object') tgt.cmdDamage = { 0: 0, 1: 0, 2: 0, 3: 0 };
      tgt.cmdDamage[ch.sourceSeat] = (Number(tgt.cmdDamage[ch.sourceSeat]) || 0) + ch.amount;
    }
  });

  // 4. Planeswalker loyalty loss
  plan.pwLoyaltyChanges.forEach(ch => {
    const pw = findBattlefieldCard(ch.seatIdx, ch.cardId);
    if (pw) {
      pw.counterMap = normalizeCardCounterMap(pw.counterMap);
      const baseLoy = pw.counterMap.Loyalty !== undefined ? Number(pw.counterMap.Loyalty) : (parseBasePTNumber(pw.baseLoyalty) || 0);
      const nextLoy = Math.max(0, baseLoy + ch.delta);
      if (nextLoy > 0) pw.counterMap.Loyalty = nextLoy;
      else delete pw.counterMap.Loyalty;
    }
  });

  // 5. Marked damage & -1/-1 counters on surviving creatures
  const dyingIds = new Set(plan.dyingCards.map(d => d.cardId));
  Object.entries(plan.creatureDamageAdds).forEach(([cid, amt]) => {
    if (dyingIds.has(cid)) return;
    gameState.seats.forEach(s => {
      const c = (s.battlefield || []).find(x => x.id === cid);
      if (c) c.damage = (Number(c.damage) || 0) + amt;
    });
  });
  Object.entries(plan.creatureMinusAdds).forEach(([cid, amt]) => {
    if (dyingIds.has(cid)) return;
    gameState.seats.forEach(s => {
      const c = (s.battlefield || []).find(x => x.id === cid);
      if (c) {
        c.counterMap = normalizeCardCounterMap(c.counterMap);
        c.counterMap.minus1 = (Number(c.counterMap.minus1) || 0) + amt;
      }
    });
  });

  // 6. State-Based Actions: move dying permanents to owner's graveyard (or delete tokens)
  const diedEvents = [];
  plan.dyingCards.forEach(dc => {
    const s = gameState.seats[dc.seatIdx];
    if (!s || !Array.isArray(s.battlefield)) return;
    const idx = s.battlefield.findIndex(c => c.id === dc.cardId);
    if (idx === -1) return;
    const [card] = s.battlefield.splice(idx, 1);
    diedEvents.push({ seatIdx: dc.seatIdx, card });
    if (!isTokenCard(card)) {
      const ownerSeatIdx = (Number.isInteger(card.ownerSeat) && gameState.seats[card.ownerSeat]) ? card.ownerSeat : dc.seatIdx;
      card.tapped = false;
      card.counters = 0;
      card.counterMap = {};
      card.attachedTo = null;
      card.noUntap = false;
      card.ptMod = '';
      card.damage = 0;
      card.transformed = false;
      gameState.seats[ownerSeatIdx].graveyard.push(card);
    }
  });

  // Emit DIES triggers BEFORE pruning attachments so Equipment/Aura death triggers fire!
  diedEvents.forEach(ev => {
    emitGameEvent('DIES', ev);
    emitGameEvent('LEAVES_BATTLEFIELD', ev);
  });

  // Clear combat & advance to End of Combat if currently in Attackers/Blockers/Damage
  clearCombatTargets(false, true);
  if ((gameState.phaseIdx || 0) >= 5 && (gameState.phaseIdx || 0) <= 7) {
    gameState.phaseIdx = 8;
  }
  closeModal('combatDamageModal');
  renderAll();
  broadcastState({ source: 'combat', action: 'resolveCombatDamage', seatIdx: turnSeat });
  recordTableAction(`resolved combat damage (${plan.dyingCards.length} died)`, 'play');
  showToast(`Resolved combat damage${plan.dyingCards.length ? ` — ${plan.dyingCards.length} permanent${plan.dyingCards.length === 1 ? '' : 's'} died` : ''}.`);

  // Emit combat damage & life change triggers
  plan.combatDamageEvents.forEach(ev => {
    if (ev.isPlayer && ev.sourceCard) {
      emitGameEvent('COMBAT_DAMAGE_PLAYER', { seatIdx: ev.sourceSeat, card: ev.sourceCard, targetSeat: ev.targetSeat, amount: ev.amount });
    }
  });
  lifeEvents.forEach(le => {
    if (le.delta > 0) emitGameEvent('LIFE_GAINED', { seatIdx: le.seatIdx, amount: le.delta });
    else if (le.delta < 0) emitGameEvent('LIFE_LOST', { seatIdx: le.seatIdx, amount: Math.abs(le.delta) });
  });
}

function updateLayersButtonUi() {
  const btn = document.getElementById('btnOpenLayers');
  if (!btn) return;
  const activeCount = (derivedBoardState && Array.isArray(derivedBoardState.activeEffects))
    ? derivedBoardState.activeEffects.filter(e => e.enabled).length
    : 0;
  btn.textContent = `\u2728 Layers (${activeCount})`;
  btn.classList.toggle('active-pill', activeCount > 0);
}

function openLayersModal() {
  hidePreview();
  derivedBoardState = evaluateDerivedBoard(gameState);
  renderLayersModal();
  document.getElementById('continuousEffectsModal').style.display = 'flex';
}

function renderLayersModal() {
  const listEl = document.getElementById('layersEffectsList');
  if (!listEl) return;
  const effects = (derivedBoardState && Array.isArray(derivedBoardState.activeEffects)) ? derivedBoardState.activeEffects : [];
  listEl.innerHTML = '';
  if (!effects.length) {
    listEl.innerHTML = '<div style="font-size:11.5px;color:var(--muted);text-align:center;padding:12px 6px;">No active continuous effects on the battlefield. Play cards like <em>Glorious Anthem</em>, <em>Humility</em>, <em>Blood Moon</em>, or Equipment, or add a manual effect below.</div>';
    return;
  }
  const sorted = [...effects].sort((a, b) => (a.layer - b.layer) || (a.timestamp - b.timestamp));
  sorted.forEach(eff => {
    const row = document.createElement('div');
    row.className = 'layer-effect-row' + (eff.enabled ? '' : ' is-disabled');
    const layerLbl = eff.sublayer ? `L${eff.sublayer}` : `L${eff.layer}`;
    const srcSeat = Number.isInteger(eff.sourceSeat) && gameState.seats[eff.sourceSeat] ? gameState.seats[eff.sourceSeat].name : '';
    const tagStr = eff.auto ? 'Auto' : (eff.duration === 'eot' ? 'Manual EOT' : 'Manual');
    row.innerHTML = `
      <div style="display:flex;align-items:center;gap:7px;min-width:0;">
        <span class="layer-badge">${escapeHtmlStr(layerLbl)}</span>
        <div style="min-width:0;">
          <div style="font-weight:700;color:var(--text);">${escapeHtmlStr(eff.sourceName || 'Manual Effect')} <span style="font-weight:500;color:var(--muted);font-size:10px;">(${escapeHtmlStr(tagStr)}${srcSeat ? ' &bull; ' + escapeHtmlStr(srcSeat) : ''})</span></div>
          <div style="font-size:10.5px;color:#cbd5e1;">${escapeHtmlStr(eff.summary || '')}</div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
        <button type="button" class="pill layer-toggle-btn" ${isSpectatorMode() ? 'disabled' : ''}>${eff.enabled ? 'On' : 'Off'}</button>
        ${!eff.auto ? `<button type="button" class="danger layer-del-btn" ${isSpectatorMode() ? 'disabled' : ''} title="Remove manual effect">&times;</button>` : ''}
      </div>
    `;
    row.querySelector('.layer-toggle-btn').addEventListener('click', () => toggleLayerEffectEnabled(eff.id));
    const delBtn = row.querySelector('.layer-del-btn');
    if (delBtn) delBtn.addEventListener('click', () => deleteManualLayerEffect(eff.id));
    listEl.appendChild(row);
  });
}

function toggleLayerEffectEnabled(effectId) {
  if (isSpectatorMode() || !effectId) return;
  pushUndoSnapshot('Toggle Continuous Effect');
  const set = new Set(Array.isArray(gameState.disabledEffectIds) ? gameState.disabledEffectIds : []);
  if (set.has(effectId)) set.delete(effectId);
  else set.add(effectId);
  gameState.disabledEffectIds = Array.from(set);
  renderAll();
  renderLayersModal();
  broadcastState({ source: 'layers', action: 'toggleEffect' });
}

function addManualLayerEffect() {
  if (isSpectatorMode()) return;
  const kind = document.getElementById('layerEffectKindSelect')?.value || 'l7c_mod';
  const scope = document.getElementById('layerEffectScopeSelect')?.value || 'your_creatures';
  const valRaw = String(document.getElementById('layerEffectValueInput')?.value || '').trim();
  const subRaw = String(document.getElementById('layerEffectSubtypeInput')?.value || '').trim().toLowerCase() || null;
  const duration = document.getElementById('layerEffectDurationSelect')?.value || 'eot';
  const srcSeat = getActionSeat();

  const eff = {
    id: `man_${uid()}`,
    sourceName: 'Manual Effect',
    sourceSeat: srcSeat,
    scope,
    subtype: subRaw,
    duration,
    enabled: true,
    timestamp: Date.now()
  };

  if (kind === 'l7c_mod') {
    const p = parsePtModString(valRaw || '+1/+1');
    eff.layer = 7;
    eff.sublayer = '7c';
    eff.modPower = p.modP || 0;
    eff.modToughness = p.modT || 0;
    if (eff.modPower === 0 && eff.modToughness === 0) {
      showToast('Enter a P/T modifier like +2/+2 or -1/-1.');
      return;
    }
    const sp = eff.modPower >= 0 ? `+${eff.modPower}` : `${eff.modPower}`;
    const st = eff.modToughness >= 0 ? `+${eff.modToughness}` : `${eff.modToughness}`;
    eff.summary = `${scope.replace(/_/g, ' ')} get ${sp}/${st}${subRaw ? ` (${subRaw})` : ''}`;
  } else if (kind === 'l7b_set') {
    const m = valRaw.match(/(\d+)\s*\/\s*(\d+)/);
    if (!m) { showToast('Enter base P/T like 1/1 or 4/4.'); return; }
    eff.layer = 7;
    eff.sublayer = '7b';
    eff.setPower = parseInt(m[1], 10);
    eff.setToughness = parseInt(m[2], 10);
    eff.summary = `${scope.replace(/_/g, ' ')} base P/T ${eff.setPower}/${eff.setToughness}`;
  } else if (kind === 'l6_kw') {
    const kws = extractKeywordsFromClause(valRaw);
    if (!kws.length) { showToast('Enter keywords like Flying, Haste, Trample, Lifelink.'); return; }
    eff.layer = 6;
    eff.addKeywords = kws;
    eff.summary = `${scope.replace(/_/g, ' ')} have ${kws.join(', ')}`;
  } else if (kind === 'l6_lose') {
    eff.layer = 6;
    eff.removeAllAbilities = true;
    eff.summary = `${scope.replace(/_/g, ' ')} lose all abilities`;
  } else if (kind === 'l4_moon') {
    eff.layer = 4;
    eff.scope = 'nonbasic_lands';
    eff.setSubtype = 'Mountain';
    eff.removeLandAbilities = true;
    eff.summary = 'Nonbasic lands are Mountains';
  } else if (kind === 'l7d_switch') {
    eff.layer = 7;
    eff.sublayer = '7d';
    eff.summary = `${scope.replace(/_/g, ' ')} switch P/T`;
  }

  pushUndoSnapshot(`Add Layer Effect (${eff.summary})`);
  if (!Array.isArray(gameState.continuousEffects)) gameState.continuousEffects = [];
  gameState.continuousEffects.push(eff);
  renderAll();
  renderLayersModal();
  broadcastState({ source: 'layers', action: 'addEffect' });
  recordTableAction(`added continuous effect: ${eff.summary}`, 'system');
  showToast(`Added ${eff.summary}.`);
}

function deleteManualLayerEffect(effectId) {
  if (isSpectatorMode() || !effectId) return;
  pushUndoSnapshot('Remove Manual Continuous Effect');
  gameState.continuousEffects = (Array.isArray(gameState.continuousEffects) ? gameState.continuousEffects : [])
    .filter(e => e && e.id !== effectId);
  gameState.disabledEffectIds = (Array.isArray(gameState.disabledEffectIds) ? gameState.disabledEffectIds : [])
    .filter(id => id !== effectId);
  renderAll();
  renderLayersModal();
  broadcastState({ source: 'layers', action: 'deleteEffect' });
}

function resolveTopStack() {
  const stack = normalizeStackState(gameState.stack);
  if (!stack.length) return;
  resolveStackItem(stack[stack.length - 1].id);
}

function counterStackItem(stackId, toExile = false) {
  if (isSpectatorMode()) return;
  gameState.stack = normalizeStackState(gameState.stack);
  const idx = gameState.stack.findIndex(s => s.id === stackId);
  if (idx === -1) return;
  pushUndoSnapshot(`${toExile ? 'Exile' : 'Counter'} ${gameState.stack[idx].name}`);
  const [item] = gameState.stack.splice(idx, 1);

  if (item.kind === 'spell' && item.card) {
    const ownerSeat = gameState.seats[item.ownerSeat] || gameState.seats[item.controllerSeat];
    if (ownerSeat) {
      const c = normalizeCardObject(item.card, item.ownerSeat);
      c.tapped = false;
      c.counters = 0;
      c.counterMap = {};
      if (toExile) ownerSeat.exile.push(c);
      else ownerSeat.graveyard.push(c);
    }
  }

  pruneInvalidAttachmentsAndTargets();
  renderAll();
  broadcastState({ source: 'stack', action: toExile ? 'exileStack' : 'counterStack' });
  recordTableAction(`${toExile ? 'exiled' : 'countered'} ${item.name} from The Stack`, 'play');
  showToast(`${toExile ? 'Exiled' : 'Countered'} ${item.name}.`);
}

function copyStackItem(stackId) {
  if (isSpectatorMode()) return;
  gameState.stack = normalizeStackState(gameState.stack);
  const orig = gameState.stack.find(s => s.id === stackId);
  if (!orig) return;
  const actorSeat = isMultiplayerLockedMode() ? mySeat : getActionSeat();
  pushUndoSnapshot(`Copy ${orig.name}`);
  gameState.stack.push({
    ...orig,
    id: uid(),
    kind: 'copy',
    name: orig.name.endsWith('(Copy)') ? orig.name : `${orig.name} (Copy)`,
    controllerSeat: actorSeat,
    card: null
  });
  playTableSound('stack');
  renderAll();
  broadcastState({ source: 'stack', action: 'copyStack', seatIdx: actorSeat });
  recordTableAction(`copied ${orig.name} on The Stack`, 'play');
  showToast(`Copied ${orig.name} onto The Stack.`);
}

function startManualTargetMode(sourceType, sourceId, sourceSeat, sourceName) {
  if (isSpectatorMode()) return;
  combatUiState = {
    mode: 'manual-target',
    seatIdx: sourceSeat,
    pendingAttackerCardId: null,
    pendingAttackerCardIds: null,
    pendingAttackerSeatIdx: null,
    pendingBlockerCardId: null,
    pendingBlockerSeatIdx: null,
    targetSourceType: sourceType,
    targetSourceId: sourceId,
    targetSourceSeat: sourceSeat,
    targetSourceName: sourceName || 'Source',
    attachCardId: null,
    attachSeatIdx: null,
    attachCardName: ''
  };
  renderAll();
}

function addManualTargetArrow(targetType, targetSeat, targetCardId, targetLabel) {
  if (combatUiState.mode !== 'manual-target' || !combatUiState.targetSourceId) return;
  pushUndoSnapshot('Add Target Arrow');
  gameState.targets = normalizeTargetsState(gameState.targets);
  gameState.targets.push({
    id: uid(),
    sourceType: combatUiState.targetSourceType,
    sourceId: combatUiState.targetSourceId,
    sourceSeat: combatUiState.targetSourceSeat,
    targetType: targetType === 'player' ? 'player' : 'card',
    targetSeat: Number.isInteger(targetSeat) ? targetSeat : null,
    targetCardId: targetCardId || null,
    label: String(targetLabel || '')
  });
  if (combatUiState.targetSourceType === 'stack') {
    const sItem = (gameState.stack || []).find(s => s.id === combatUiState.targetSourceId);
    if (sItem) sItem.targetLabel = String(targetLabel || '');
  }
  const srcName = combatUiState.targetSourceName;
  resetCombatUiState();
  renderAll();
  broadcastState({ source: 'targets', action: 'addTarget' });
  recordTableAction(`targeted ${targetLabel} with ${srcName}`, 'play');
  showToast(`\uD83C\uDFAF ${srcName} \u2192 ${targetLabel}`);
}

function renderTableArrows() {
  const svg = document.getElementById('tableArrowsSvg');
  const workspace = document.getElementById('tableWorkspace') || document.getElementById('tableStage');
  if (!svg || !workspace) return;
  // Keep <defs> and clear old <path> elements
  svg.querySelectorAll('path.arrow-path').forEach(p => p.remove());

  const stageRect = workspace.getBoundingClientRect();
  if (!stageRect.width || !stageRect.height) return;

  const getCenter = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return {
      x: (r.left - stageRect.left) + r.width / 2,
      y: (r.top - stageRect.top) + r.height / 2
    };
  };

  const drawCurve = (p1, p2, cls, markerId) => {
    if (!p1 || !p2) return;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 6) return;
    const bend = Math.min(55, dist * 0.2);
    const mx = (p1.x + p2.x) / 2 - (dy / dist) * bend;
    const my = (p1.y + p2.y) / 2 + (dx / dist) * bend;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', `arrow-path ${cls}`);
    path.setAttribute('d', `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`);
    path.setAttribute('marker-end', `url(#${markerId})`);
    svg.appendChild(path);
  };

  // 1. Attack arrows (red)
  Object.entries((gameState.combat && gameState.combat.attackers) || {}).forEach(([cardId, info]) => {
    const srcEl = workspace.querySelector(`.card[data-card-id="${cardId}"]`);
    const tgtEl = info.targetType === 'planeswalker' && info.targetCardId
      ? workspace.querySelector(`.card[data-card-id="${info.targetCardId}"]`)
      : workspace.querySelector(`.seat-header[data-seat-header="${info.targetSeat}"]`);
    drawCurve(getCenter(srcEl), getCenter(tgtEl), 'is-attack', 'arrowHeadAttack');
  });

  // 2. Block arrows (blue)
  Object.entries((gameState.combat && gameState.combat.blockers) || {}).forEach(([blockerCardId, info]) => {
    const srcEl = workspace.querySelector(`.card[data-card-id="${blockerCardId}"]`);
    const tgtEl = workspace.querySelector(`.card[data-card-id="${info.attackerCardId}"]`);
    drawCurve(getCenter(srcEl), getCenter(tgtEl), 'is-block', 'arrowHeadBlock');
  });

  // 3. Manual target arrows (amber) — draws smoothly from docked Stack rail to battlefield targets!
  (gameState.targets || []).forEach(t => {
    const srcEl = t.sourceType === 'stack'
      ? workspace.querySelector(`.stack-item[data-stack-id="${t.sourceId}"]`)
      : workspace.querySelector(`.card[data-card-id="${t.sourceId}"]`);
    const tgtEl = t.targetType === 'player'
      ? workspace.querySelector(`.seat-header[data-seat-header="${t.targetSeat}"]`)
      : workspace.querySelector(`.card[data-card-id="${t.targetCardId}"]`);
    drawCurve(getCenter(srcEl), getCenter(tgtEl), 'is-target', 'arrowHeadTarget');
  });
}

/* DFC Transform, Face-Down, Attach, Steal, Reveal, Lock Untap, Buffs/Damage, Fast Life & Chat */
function transformCard(seatIdx, zone, cardId) {
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat || !Array.isArray(seat[zone])) return;
  const card = seat[zone].find(c => c.id === cardId);
  if (!card || !card.backImg) return;
  pushUndoSnapshot(`Transform ${card.name}`);
  card.transformed = !card.transformed;
  if (zone === 'battlefield') {
    const activeType = card.transformed ? (card.backTypeLine || card.typeLine) : card.typeLine;
    card.row = classifyBoardRow(activeType, card.transformed ? (card.backName || card.name) : card.name, card.meta);
  }
  renderAll();
  broadcastState({ source: 'card', action: 'transformCard', seatIdx });
  const shown = card.transformed ? (card.backName || card.name) : card.name;
  recordTableAction(`transformed ${card.name} \u2192 ${shown}`, 'play');
  showToast(`Transformed \u2192 ${shown}`);
}

function playCardFaceDown(seatIdx, fromZone, cardId, kind = 'morph') {
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat || !Array.isArray(seat[fromZone])) return;
  const idx = seat[fromZone].findIndex(c => c.id === cardId);
  if (idx === -1) return;
  pushUndoSnapshot(`Play face-down (${kind})`);
  const [card] = seat[fromZone].splice(idx, 1);
  card.tapped = false;
  card.counters = 0;
  card.counterMap = {};
  card.faceDown = true;
  card.faceDownKind = kind;
  if (kind === 'foretell') {
    seat.exile.push(card);
  } else {
    card.row = 'creatures';
    seat.battlefield.push(card);
  }
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState({ source: 'card', action: 'playFaceDown', seatIdx });
  recordTableAction(kind === 'foretell' ? 'foretold / exiled a card face-down' : 'played a face-down 2/2 creature', 'play');
  showToast(kind === 'foretell' ? 'Exiled card face-down (Foretell).' : 'Played card face-down (2/2 Morph/Manifest).');
}

function toggleCardFaceDown(seatIdx, zone, cardId) {
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat || !Array.isArray(seat[zone])) return;
  const card = seat[zone].find(c => c.id === cardId);
  if (!card) return;
  pushUndoSnapshot(card.faceDown ? `Flip ${card.name} face-up` : `Turn ${card.name} face-down`);
  card.faceDown = !card.faceDown;
  if (card.faceDown) {
    card.faceDownKind = card.faceDownKind || (zone === 'exile' ? 'foretell' : 'morph');
  } else {
    card.faceDownKind = '';
    if (zone === 'battlefield') {
      card.row = classifyBoardRow(card.typeLine, card.name, card.meta);
    }
  }
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState({ source: 'card', action: 'toggleFaceDown', seatIdx });
  recordTableAction(card.faceDown ? 'turned a card face-down' : `flipped ${card.name} face-up`, 'play');
  showToast(card.faceDown ? 'Turned card face-down.' : `Flipped ${card.name} face-up.`);
}

function startAttachMode(seatIdx, card) {
  if (!assertSeatControl(seatIdx) || !card) return;
  combatUiState = {
    mode: 'attach-target',
    seatIdx,
    pendingAttackerCardId: null,
    pendingAttackerCardIds: null,
    pendingAttackerSeatIdx: null,
    pendingBlockerCardId: null,
    pendingBlockerSeatIdx: null,
    targetSourceType: null,
    targetSourceId: null,
    targetSourceSeat: null,
    targetSourceName: '',
    attachCardId: card.id,
    attachSeatIdx: seatIdx,
    attachCardName: card.name
  };
  renderAll();
}

function attachCardToHost(attachSeatIdx, attachCardId, hostSeatIdx, hostCardId) {
  if (!assertSeatControl(attachSeatIdx)) return;
  if (attachCardId === hostCardId) return;
  const srcSeat = gameState.seats[attachSeatIdx];
  const hostSeat = gameState.seats[hostSeatIdx];
  if (!srcSeat || !hostSeat) return;
  const card = srcSeat.battlefield.find(c => c.id === attachCardId);
  const host = hostSeat.battlefield.find(c => c.id === hostCardId);
  if (!card || !host) return;
  pushUndoSnapshot(`Attach ${card.name} to ${host.name}`);
  // If attaching to a permanent on another seat (e.g. Pacifism on opponent's creature), keep on host's seat visually?
  // Better: keep on controller's seat if same seat; if different seat, keep ownerSeat and move into host's battlefield or link via target arrow!
  if (attachSeatIdx === hostSeatIdx) {
    card.attachedTo = host.id;
    card.row = host.row || 'creatures';
  } else {
    // Aura attached to opponent's permanent: draw a persistent target arrow & note!
    gameState.targets = normalizeTargetsState(gameState.targets);
    gameState.targets.push({
      id: uid(),
      sourceType: 'card',
      sourceId: card.id,
      sourceSeat: attachSeatIdx,
      targetType: 'card',
      targetSeat: hostSeatIdx,
      targetCardId: host.id,
      label: `Attached to ${host.name}`
    });
  }
  resetCombatUiState();
  renderAll();
  broadcastState({ source: 'attach', action: 'attachCard', seatIdx: attachSeatIdx });
  recordTableAction(`attached ${card.name} to ${host.name}`, 'play');
  showToast(`Attached ${card.name} to ${host.name}.`);
}

function detachCard(seatIdx, cardId) {
  if (!assertSeatControl(seatIdx)) return;
  const card = findBattlefieldCard(seatIdx, cardId);
  if (!card || !card.attachedTo) return;
  pushUndoSnapshot(`Detach ${card.name}`);
  card.attachedTo = null;
  card.row = classifyBoardRow(card.typeLine, card.name, card.meta);
  renderAll();
  broadcastState({ source: 'attach', action: 'detachCard', seatIdx });
  recordTableAction(`detached ${card.name}`, 'play');
  showToast(`Detached ${card.name}.`);
}

function transferPermanentControl(fromSeatIdx, cardId, toSeatIdx) {
  if (isSpectatorMode() || fromSeatIdx === toSeatIdx) return;
  const fromSeat = gameState.seats[fromSeatIdx];
  const toSeat = gameState.seats[toSeatIdx];
  if (!fromSeat || !toSeat) return;
  const idx = fromSeat.battlefield.findIndex(c => c.id === cardId);
  if (idx === -1) return;
  pushUndoSnapshot(`Transfer control of ${fromSeat.battlefield[idx].name}`);
  const [card] = fromSeat.battlefield.splice(idx, 1);
  if (!Number.isInteger(card.ownerSeat)) card.ownerSeat = fromSeatIdx;
  card.attachedTo = null;
  toSeat.battlefield.push(card);
  pruneInvalidCombatEntries();
  pruneInvalidAttachmentsAndTargets();
  renderAll();
  broadcastState({ source: 'control', action: 'transferPermanent', seatIdx: toSeatIdx });
  recordTableAction(`transferred control of ${card.name} (${fromSeat.name} \u2192 ${toSeat.name})`, 'play');
  showToast(`${toSeat.name} now controls ${card.name}.`);
}

function toggleNoUntap(seatIdx, cardId) {
  if (!assertSeatControl(seatIdx)) return;
  const card = findBattlefieldCard(seatIdx, cardId);
  if (!card) return;
  pushUndoSnapshot(`Toggle freeze on ${card.name}`);
  card.noUntap = !card.noUntap;
  renderAll();
  broadcastState({ source: 'card', action: 'toggleNoUntap', seatIdx });
  recordTableAction(card.noUntap ? `locked ${card.name} (doesn't untap)` : `unlocked untap on ${card.name}`, 'play');
  showToast(card.noUntap ? `\u2744\uFE0F ${card.name} will skip Untap All.` : `${card.name} will untap normally.`);
}

function revealSingleCardToTable(seatIdx, zone, cardId) {
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats[seatIdx];
  if (!seat || !Array.isArray(seat[zone])) return;
  const card = seat[zone].find(c => c.id === cardId);
  if (!card) return;
  const rev = {
    id: uid(),
    seatIdx,
    playerName: seat.name,
    cardName: card.name,
    cardImg: card.img,
    zone: formatZoneName(zone),
    ts: Date.now()
  };
  gameState.lastReveal = rev;
  maybeShowIncomingRevealPopup(rev);
  broadcastState({ source: 'reveal', action: 'revealCard', seatIdx });
  recordTableAction(`revealed ${card.name} (from ${formatZoneName(zone)})`, 'inspect');
}

function maybeShowIncomingRevealPopup(rev) {
  if (!rev || !rev.id || rev.id === lastShownRevealId) return;
  if (rev.ts && (Date.now() - rev.ts) > 15000) return;
  lastShownRevealId = rev.id;
  playTableSound('reveal');
  const box = document.getElementById('cardRevealPopup');
  if (!box) return;
  box.innerHTML = `
    ${rev.cardImg ? `<img src="${rev.cardImg}" alt="${escapeHtmlStr(rev.cardName)}" />` : ''}
    <div class="card-reveal-info">
      <strong style="color:#fde68a;">\uD83D\uDC41 Card Revealed</strong>
      <span><strong>${escapeHtmlStr(rev.playerName)}</strong> revealed <strong>${escapeHtmlStr(rev.cardName)}</strong></span>
      <span style="font-size:10.5px;color:var(--muted);">From ${escapeHtmlStr(rev.zone || 'Hand')} &bull; Click to dismiss</span>
    </div>
  `;
  const img = box.querySelector('img');
  if (img && rev.cardImg) {
    img.addEventListener('click', (e) => { e.stopPropagation(); openCardZoom(rev.cardImg); });
  }
  box.onclick = () => { box.style.display = 'none'; };
  box.style.display = 'flex';
  clearTimeout(revealPopupTimer);
  revealPopupTimer = setTimeout(() => { box.style.display = 'none'; }, 6500);
}

function openCardCombatStatsModal(seatIdx, cardId) {
  if (!assertSeatControl(seatIdx)) return;
  const card = findBattlefieldCard(seatIdx, cardId);
  if (!card) return;
  hidePreview();
  cardCombatStatsModalState = { seatIdx, cardId };
  const titleEl = document.getElementById('cardCombatStatsTitle');
  const ptInp = document.getElementById('cardPtModInput');
  const dmgInp = document.getElementById('cardDamageInput');
  if (titleEl) titleEl.textContent = `${card.name} — Buffs & Damage`;
  if (ptInp) ptInp.value = card.ptMod || '';
  if (dmgInp) dmgInp.value = String(card.damage || 0);
  const modal = document.getElementById('cardCombatStatsModal');
  if (modal) modal.style.display = 'flex';
}

function saveCardCombatStats() {
  const { seatIdx, cardId } = cardCombatStatsModalState;
  if (!assertSeatControl(seatIdx)) return;
  const card = findBattlefieldCard(seatIdx, cardId);
  if (!card) { closeModal('cardCombatStatsModal'); return; }
  const ptInp = document.getElementById('cardPtModInput');
  const dmgInp = document.getElementById('cardDamageInput');
  pushUndoSnapshot(`Update stats on ${card.name}`);
  card.ptMod = String(ptInp ? ptInp.value : '').trim().slice(0, 32);
  const rawDmg = parseInt(dmgInp ? dmgInp.value : '0', 10);
  card.damage = Math.max(0, Math.min(999, Number.isFinite(rawDmg) ? rawDmg : 0));
  closeModal('cardCombatStatsModal');
  renderAll();
  broadcastState({ source: 'card', action: 'combatStats', seatIdx });
  const notes = [];
  if (card.ptMod) notes.push(`buff ${card.ptMod}`);
  if (card.damage > 0) notes.push(`${card.damage} dmg`);
  recordTableAction(`updated ${card.name} (${notes.length ? notes.join(', ') : 'cleared buff/damage'})`, 'play');
}

function openLifeEditModal(seatIdx) {
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats[seatIdx];
  if (!seat) return;
  lifeEditModalSeatIdx = seatIdx;
  const titleEl = document.getElementById('lifeEditTitle');
  const inp = document.getElementById('lifeEditInput');
  if (titleEl) titleEl.textContent = `${seat.name} — Set Life Total`;
  if (inp) inp.value = String(seat.life);
  const modal = document.getElementById('lifeEditModal');
  if (modal) {
    modal.style.display = 'flex';
    if (inp) requestAnimationFrame(() => { inp.focus(); inp.select(); });
  }
}

function saveLifeEditModal() {
  const seatIdx = lifeEditModalSeatIdx;
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats[seatIdx];
  const inp = document.getElementById('lifeEditInput');
  const nextLife = parseInt(inp ? inp.value : '', 10);
  if (!seat || !Number.isFinite(nextLife)) return;
  const delta = nextLife - seat.life;
  closeModal('lifeEditModal');
  if (delta !== 0) adjustLife(seatIdx, delta);
}

function sendTableChat() {
  if (isSpectatorMode()) return;
  const inp = document.getElementById('tableChatInput');
  const text = String(inp ? inp.value : '').trim();
  if (!text) return;
  if (inp) inp.value = '';
  recordTableAction(`: ${text}`, 'chat');
}

function renderCombatBanner() {
  const banner = document.getElementById('combatBanner');
  const textEl = document.getElementById('combatBannerText');
  const actionsEl = document.getElementById('combatBannerActions');
  const chipsEl = document.getElementById('combatSummaryChips');
  if (!banner || !textEl || !actionsEl || !chipsEl) return;

  pruneInvalidCombatEntries();
  const attackers = gameState.combat.attackers || {};
  const blockers = gameState.combat.blockers || {};
  const atkEntries = Object.entries(attackers);
  const manualTargets = normalizeTargetsState(gameState.targets);
  const inUiMode = combatUiState.mode !== 'idle';

  if (!inUiMode && atkEntries.length === 0 && manualTargets.length === 0) {
    banner.style.display = 'none';
    return;
  }

  banner.style.display = 'flex';
  banner.classList.toggle('is-blocking-mode', combatUiState.mode === 'block-select' || combatUiState.mode === 'block-assign' || combatUiState.mode === 'attach-target');
  actionsEl.innerHTML = '';
  chipsEl.innerHTML = '';

  const mkActionBtn = (label, cls, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    return b;
  };

  if (combatUiState.mode === 'manual-target') {
    textEl.innerHTML = `\uD83C\uDFAF <strong>Targeting (${escapeHtmlStr(combatUiState.targetSourceName)}):</strong> Click any card on the battlefield or any player's header to draw a target arrow.`;
    actionsEl.appendChild(mkActionBtn('Cancel Target', 'pill', () => { resetCombatUiState(); renderAll(); }));
  } else if (combatUiState.mode === 'attach-target') {
    textEl.innerHTML = `\uD83D\uDD17 <strong>Attach ${escapeHtmlStr(combatUiState.attachCardName)}:</strong> Click any permanent on the battlefield to attach it to.`;
    actionsEl.appendChild(mkActionBtn('Cancel Attach', 'pill', () => { resetCombatUiState(); renderAll(); }));
  } else if (combatUiState.mode === 'attack-target') {
    const atkCard = findBattlefieldCard(combatUiState.pendingAttackerSeatIdx, combatUiState.pendingAttackerCardId);
    const pendingCount = (Array.isArray(combatUiState.pendingAttackerCardIds) && combatUiState.pendingAttackerCardIds.length > 1)
      ? combatUiState.pendingAttackerCardIds.length
      : 1;
    const atkLabel = pendingCount > 1
      ? `${pendingCount}x ${atkCard ? atkCard.name : 'Creatures'}`
      : (atkCard ? atkCard.name : 'Creature');
    const targets = getValidAttackTargets(combatUiState.pendingAttackerSeatIdx);
    textEl.innerHTML = `\u2694\uFE0F Choose target for <strong>${escapeHtmlStr(atkLabel)}</strong> — click a glowing player or planeswalker, or pick here:`;
    targets.forEach(t => {
      const icon = t.targetType === 'planeswalker' ? '\uD83D\uDD2E ' : '\uD83C\uDFAF ';
      actionsEl.appendChild(mkActionBtn(`${icon}${t.targetName}`, 'pill primary', () => {
        assignPendingAttackersToTarget(t.targetType, t.targetSeat, t.targetCardId, t.targetName);
      }));
    });
    actionsEl.appendChild(mkActionBtn('Cancel', 'pill', () => {
      combatUiState.mode = 'attack-select';
      combatUiState.pendingAttackerCardId = null;
      combatUiState.pendingAttackerCardIds = null;
      renderAll();
    }));
  } else if (combatUiState.mode === 'attack-select') {
    textEl.innerHTML = '\u2694\uFE0F <strong>Attack Mode:</strong> Click your creatures to declare or remove attackers.';
    actionsEl.appendChild(mkActionBtn('Done Attacking', 'success', () => { resetCombatUiState(); renderAll(); }));
  } else if (combatUiState.mode === 'block-assign') {
    const blkCard = findBattlefieldCard(combatUiState.pendingBlockerSeatIdx, combatUiState.pendingBlockerCardId);
    const incoming = getIncomingAttackersForSeat(combatUiState.pendingBlockerSeatIdx);
    textEl.innerHTML = `\uD83D\uDEE1\uFE0F Choose which attacker <strong>${escapeHtmlStr(blkCard ? blkCard.name : 'Creature')}</strong> blocks — click a glowing attacker or pick here:`;
    incoming.forEach(({ cardId, card }) => {
      actionsEl.appendChild(mkActionBtn(`\u2694\uFE0F ${card.name}`, 'pill primary', () => {
        assignBlockerToAttacker(combatUiState.pendingBlockerSeatIdx, combatUiState.pendingBlockerCardId, cardId);
      }));
    });
    actionsEl.appendChild(mkActionBtn('Cancel', 'pill', () => {
      combatUiState.mode = 'block-select';
      combatUiState.pendingBlockerCardId = null;
      renderAll();
    }));
  } else if (combatUiState.mode === 'block-select') {
    textEl.innerHTML = '\uD83D\uDEE1\uFE0F <strong>Block Mode:</strong> Click your creatures to assign or remove blockers.';
    actionsEl.appendChild(mkActionBtn('Done Blocking', 'success', () => { resetCombatUiState(); renderAll(); }));
  } else if (atkEntries.length > 0) {
    textEl.innerHTML = `\u2694\uFE0F <strong>Combat Active:</strong> ${atkEntries.length} attacker${atkEntries.length === 1 ? '' : 's'} declared.`;
    // Offer Block button if current player is being attacked
    const myIncoming = isMultiplayerLockedMode() ? getIncomingAttackersForSeat(mySeat) : [];
    if (myIncoming.length > 0 && canControlSeat(mySeat)) {
      actionsEl.appendChild(mkActionBtn('\uD83D\uDEE1\uFE0F Assign Blockers', 'primary', () => toggleBlockMode(mySeat)));
    }
  } else {
    textEl.innerHTML = `\uD83C\uDFAF <strong>Active Targets:</strong> ${manualTargets.length} target arrow${manualTargets.length === 1 ? '' : 's'} shown on table.`;
  }

  if (atkEntries.length > 0 && !isSpectatorMode()) {
    actionsEl.appendChild(mkActionBtn('\uD83D\uDCA5 Resolve Damage', 'danger', () => openCombatDamageModal()));
  }
  if ((atkEntries.length > 0 || manualTargets.length > 0) && !isSpectatorMode() && (!isMultiplayerLockedMode() || canControlSeat(turnSeat) || manualTargets.length > 0)) {
    actionsEl.appendChild(mkActionBtn('\uD83E\uDDF9 Cleanup Targets', 'pill combat-cleanup-btn', () => clearCombatTargets(true, false)));
  }

  if (atkEntries.length > 0) {
    chipsEl.style.display = 'flex';
    atkEntries.forEach(([cardId, info]) => {
      const atkCard = findBattlefieldCard(info.attackerSeat, cardId);
      if (!atkCard) return;
      const myBlockers = Object.entries(blockers)
        .filter(([, b]) => b.attackerCardId === cardId)
        .map(([bId, b]) => findBattlefieldCard(b.blockerSeat, bId))
        .filter(Boolean);
      const chip = document.createElement('span');
      chip.className = 'combat-matchup-chip' + (myBlockers.length ? ' is-blocked' : '');
      const blkText = myBlockers.length ? ` | \uD83D\uDEE1\uFE0F ${myBlockers.map(c => c.name).join(', ')}` : ' | Unblocked';
      chip.textContent = `\u2694\uFE0F ${atkCard.name} \u2192 ${info.targetName}${blkText}`;
      chipsEl.appendChild(chip);
    });
  } else {
    chipsEl.style.display = 'none';
  }
}

function adjustLife(seatIdx, delta) {
  if (!assertSeatControl(seatIdx)) return;
  pushUndoSnapshot(`Life ${delta > 0 ? '+' : ''}${delta} (${gameState.seats[seatIdx].name})`);
  gameState.seats[seatIdx].life += delta;
  renderAll();
  broadcastState();
  recordTableAction(`adjusted ${getTargetSeatPossessive(seatIdx)}life (${delta > 0 ? '+' : ''}${delta} -> ${gameState.seats[seatIdx].life})`, 'system');
  if (delta > 0) emitGameEvent('LIFE_GAINED', { seatIdx, amount: delta });
  else if (delta < 0) emitGameEvent('LIFE_LOST', { seatIdx, amount: Math.abs(delta) });
}

function adjustFloatingMana(seatIdx, manaType, delta) {
  if (!MANA_TYPES.includes(manaType)) return;
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats[seatIdx];
  if (!seat) return;
  seat.manaPool = normalizeManaPool(seat.manaPool);
  const nextVal = Math.max(0, (seat.manaPool[manaType] || 0) + delta);
  if (nextVal === seat.manaPool[manaType]) return;
  seat.manaPool[manaType] = nextVal;
  renderHand();
  broadcastState({
    source: 'mana-pool',
    action: delta > 0 ? 'addMana' : 'subMana',
    zone: 'hand',
    seatIdx
  });
}

function clearFloatingMana(seatIdx) {
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats[seatIdx];
  if (!seat) return;
  seat.manaPool = createEmptyManaPool();
  renderHand();
  broadcastState({
    source: 'mana-pool',
    action: 'clearMana',
    zone: 'hand',
    seatIdx
  });
}

function placeOnStack(seatIdx, fromZone, cardId, syncMeta = null) {
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  const s = gameState.seats[seatIdx];
  if (!s || !s[fromZone]) return;
  const idx = s[fromZone].findIndex(c => c.id === cardId);
  if (idx === -1) return;
  pushUndoSnapshot(`Put ${s[fromZone][idx].name} on Stack`);
  const [card] = s[fromZone].splice(idx, 1);
  const fmt = getFmt();
  if (fmt.hasCommander && fromZone === 'commandZone') {
    s.cmdTax += 2;
  }
  const ownerSeat = Number.isInteger(card.ownerSeat) ? card.ownerSeat : seatIdx;
  card.ownerSeat = ownerSeat;
  card.tapped = false;
  card.counters = 0;
  card.counterMap = {};
  card.faceDown = false;
  card.faceDownKind = '';
  card.attachedTo = null;
  card.noUntap = false;
  card.ptMod = '';
  card.damage = 0;
  card.row = card.row || classifyBoardRow(card.typeLine, card.name, card.meta);

  gameState.stack = normalizeStackState(gameState.stack);
  gameState.stack.push({
    id: uid(),
    kind: 'spell',
    name: card.name,
    img: card.img,
    meta: card.meta || '',
    typeLine: card.typeLine || '',
    row: card.row,
    ownerSeat,
    controllerSeat: seatIdx,
    sourceZone: fromZone,
    targetLabel: '',
    oracleText: card.oracleText || '',
    card
  });
  gameState.priority = normalizePriorityState(gameState.priority, turnSeat);
  gameState.priority.holderSeat = seatIdx;
  gameState.priority.passedSeats = [];

  playTableSound('stack');
  pruneInvalidCombatEntries();
  pruneInvalidAttachmentsAndTargets();
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState(syncMeta || { source: 'stack', action: 'placeOnStack', zone: 'stack', seatIdx });
  recordTableAction(`cast / put ${card.name} on The Stack (from ${formatZoneName(fromZone)})`, 'play');
  showToast(`Put ${card.name} on The Stack.`);
  emitGameEvent('SPELL_CAST', { seatIdx, card });
}

function moveCard(seatIdx, fromZone, cardId, toZone, targetRow, syncMeta = null) {
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  const fmt = getFmt();
  if (toZone === 'sideboard' && !fmt.hasSideboard) {
    showToast(`Sideboard is disabled in ${fmt.label}.`);
    return;
  }
  if (toZone === 'commandZone' && !fmt.hasCommander) {
    showToast(`Command Zone is disabled in ${fmt.label}.`);
    return;
  }
  const s = gameState.seats[seatIdx];
  if (!s || !s[fromZone]) return;
  const idx = s[fromZone].findIndex(c => c.id === cardId);
  if (idx === -1) return;
  if (toZone === 'commandZone' && !s[fromZone][idx].isCommander) {
    showToast('Only designated commanders can be sent to the Command Zone.');
    return;
  }
  pushUndoSnapshot(`Move ${s[fromZone][idx].name} to ${formatZoneName(toZone)}`);
  const [card] = s[fromZone].splice(idx, 1);

  if (fmt.hasCommander && fromZone === 'commandZone' && toZone === 'battlefield') {
    s.cmdTax += 2;
  }

  // MTG Rule 400.3: if a stolen permanent leaves the battlefield, return it to its original owner's zone!
  let destSeatIdx = seatIdx;
  if (fromZone === 'battlefield' && toZone !== 'battlefield' && Number.isInteger(card.ownerSeat) && card.ownerSeat !== seatIdx && gameState.seats[card.ownerSeat]) {
    destSeatIdx = card.ownerSeat;
  }
  const destSeat = gameState.seats[destSeatIdx] || s;

  if (toZone === 'battlefield') {
    if (targetRow) {
      card.row = targetRow;
    } else if (!card.row) {
      card.row = classifyBoardRow(card.typeLine, card.name, card.meta);
    }
    if (!Number.isInteger(card.ownerSeat)) card.ownerSeat = seatIdx;
    card.faceDown = false;
    card.faceDownKind = '';
    if (isPlaneswalkerCard(card) && card.baseLoyalty && !(card.counterMap && card.counterMap.Loyalty)) {
      const startLoy = parseBasePTNumber(card.baseLoyalty);
      if (startLoy !== null && startLoy > 0) {
        card.counterMap = { ...(card.counterMap || {}), Loyalty: startLoy };
      }
    }
  } else {
    card.tapped = false;
    card.counters = 0;
    card.counterMap = {};
    card.attachedTo = null;
    card.noUntap = false;
    card.ptMod = '';
    card.damage = 0;
    card.transformed = false;
    if (toZone !== 'exile') {
      card.faceDown = false;
      card.faceDownKind = '';
    }
  }

  if (toZone === 'libraryTop') {
    destSeat.library.push(card);
  } else if (toZone === 'libraryBottom') {
    destSeat.library.unshift(card);
  } else if (Array.isArray(destSeat[toZone])) {
    destSeat[toZone].push(card);
  } else {
    s[fromZone].splice(idx, 0, card);
    return;
  }

  // Never auto-reveal the next unseen card when moving a card out of a Top-X library snapshot
  if (
    fromZone === 'library' &&
    toZone !== 'libraryTop' &&
    currentZoneModal &&
    currentZoneModal.seatIdx === seatIdx &&
    currentZoneModal.zone === 'library' &&
    Array.isArray(currentZoneModal.snapshotIds)
  ) {
    currentZoneModal.snapshotIds = currentZoneModal.snapshotIds.filter(id => id !== card.id);
  }

  // Emit DIES / LEAVES_BATTLEFIELD before pruning attachments so Equipment/Aura death triggers detect attached host
  if (fromZone === 'battlefield' && toZone !== 'battlefield') {
    if (toZone === 'graveyard') {
      emitGameEvent('DIES', { seatIdx, card });
    }
    emitGameEvent('LEAVES_BATTLEFIELD', { seatIdx, card });
  }

  pruneInvalidCombatEntries();
  pruneInvalidAttachmentsAndTargets();
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState(syncMeta || { source: 'table', action: 'moveCard', zone: toZone, seatIdx: destSeatIdx });
  if (toZone === 'battlefield' && fromZone !== 'battlefield') {
    emitGameEvent('ENTERS_BATTLEFIELD', { seatIdx: destSeatIdx, card });
    if (/\bland\b/i.test(card.typeLine || '') || card.row === 'lands') {
      emitGameEvent('LANDFALL', { seatIdx: destSeatIdx, card });
    }
  }
  const cardLabel = (isPublicZone(fromZone) || isPublicZone(toZone)) ? card.name : 'a card';
  const ownerNote = destSeatIdx !== seatIdx ? ` (returned to ${destSeat.name})` : '';
  recordTableAction(
    `moved ${cardLabel} (${formatZoneName(fromZone)} -> ${formatZoneName(toZone)})${ownerNote}`,
    isPublicZone(toZone) ? 'play' : 'library'
  );
  if (destSeatIdx !== seatIdx) {
    showToast(`Returned ${card.name} to owner ${destSeat.name}'s ${formatZoneName(toZone)}.`);
  }
}

function tutorCardFromLibrary(seatIdx, cardId, toZone, targetRow = null, shuffleAfter = true) {
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  const fmt = getFmt();
  if (toZone === 'sideboard' && !fmt.hasSideboard) {
    showToast(`Sideboard is disabled in ${fmt.label}.`);
    return;
  }
  if (toZone === 'commandZone' && !fmt.hasCommander) {
    showToast(`Command Zone is disabled in ${fmt.label}.`);
    return;
  }
  const s = gameState.seats[seatIdx];
  if (!s || !Array.isArray(s.library)) return;
  const idx = s.library.findIndex(c => c.id === cardId);
  if (idx === -1) return;
  if (toZone === 'commandZone' && !s.library[idx].isCommander) {
    showToast('Only designated commanders can be sent to the Command Zone.');
    return;
  }
  const [card] = s.library.splice(idx, 1);

  if (toZone === 'battlefield') {
    card.row = targetRow || card.row || classifyBoardRow(card.typeLine, card.name, card.meta);
  } else {
    card.tapped = false;
    card.counters = 0;
  }

  if (toZone === 'libraryTop') {
    if (shuffleAfter) shuffleArray(s.library);
    s.library.push(card);
  } else if (toZone === 'libraryBottom') {
    if (shuffleAfter) shuffleArray(s.library);
    s.library.unshift(card);
  } else if (Array.isArray(s[toZone])) {
    s[toZone].push(card);
    if (shuffleAfter) shuffleArray(s.library);
  } else {
    s.library.splice(idx, 0, card);
    return;
  }

  if (
    toZone !== 'libraryTop' &&
    currentZoneModal &&
    currentZoneModal.seatIdx === seatIdx &&
    currentZoneModal.zone === 'library' &&
    Array.isArray(currentZoneModal.snapshotIds)
  ) {
    currentZoneModal.snapshotIds = currentZoneModal.snapshotIds.filter(id => id !== card.id);
  }

  renderAll();
  refreshZoneModalIfOpen();
  broadcastState({
    source: 'library-search-ctx',
    action: shuffleAfter ? 'tutorAndShuffle' : 'tutorCard',
    zone: toZone,
    seatIdx,
    format: fmt.id
  });
  const destLabel = formatZoneName(toZone);
  const publicTutor = isPublicZone(toZone);
  recordTableAction(
    `tutored ${publicTutor ? card.name : 'a card'} (Library -> ${destLabel})${shuffleAfter ? ' & shuffled' : ''}`,
    publicTutor ? 'play' : 'library'
  );
  showToast(`Tutored ${card.name} to ${destLabel}${shuffleAfter ? ' & shuffled library' : ''}.`);
}

function setCardBoardRow(seatIdx, cardId, newRow) {
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  const c = gameState.seats[seatIdx].battlefield.find(x => x.id === cardId);
  if (c) {
    c.row = newRow;
    renderAll();
    broadcastState();
  }
}

function toggleTap(seatIdx, cardId) {
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  const c = gameState.seats[seatIdx].battlefield.find(x => x.id === cardId);
  if (c) {
    pushUndoSnapshot(`${c.tapped ? 'Untap' : 'Tap'} ${c.name}`);
    c.tapped = !c.tapped;
    renderAll();
    broadcastState();
  }
}

function adjustCounters(seatIdx, cardId, delta) {
  if (!assertSeatControl(seatIdx)) return;
  const c = gameState.seats[seatIdx].battlefield.find(x => x.id === cardId);
  if (c) {
    c.counters = Math.max(0, (c.counters || 0) + delta);
    renderAll();
    broadcastState();
  }
}

function getCardCounterEntries(card) {
  const entries = [];
  if (!card) return entries;
  if ((card.counters || 0) > 0) {
    entries.push({ key: '+1/+1', count: card.counters, label: `+${card.counters}`, cls: '' });
  }
  const map = normalizeCardCounterMap(card.counterMap);
  Object.entries(map).forEach(([k, val]) => {
    if (val <= 0) return;
    if (k === '+1/+1' || k === '+1+1') return;
    const lower = k.toLowerCase();
    let cls = 'ct-custom';
    let label = `${k} ${val}`;
    if (k === '-1/-1' || k === '-1-1' || lower === 'minus1') { cls = 'ct-minus'; label = `-${val}`; }
    else if (lower === 'loyalty') { cls = 'ct-loyalty'; label = `\uD83D\uDEE1\uFE0F ${val}`; }
    else if (lower === 'charge') { cls = 'ct-charge'; label = `\u26A1${val}`; }
    else if (lower === 'lore') { cls = 'ct-lore'; label = `\uD83D\uDCD6${val}`; }
    else if (lower === 'shield') { cls = 'ct-shield'; label = `Shld ${val}`; }
    else if (lower === 'stun') { cls = 'ct-stun'; label = `\u2744\uFE0F${val}`; }
    entries.push({ key: k, count: val, label, cls });
  });
  return entries;
}

function adjustCardCounter(seatIdx, cardId, counterKey, delta) {
  if (!assertSeatControl(seatIdx)) return;
  const c = findBattlefieldCard(seatIdx, cardId);
  if (!c) return;
  if (counterKey === '+1/+1') {
    c.counters = Math.max(0, (c.counters || 0) + delta);
  } else {
    const cleanKey = counterKey === '-1/-1'
      ? 'minus1'
      : String(counterKey || '').trim().replace(/[.#$\[\]\/]/g, '').slice(0, 28);
    if (!cleanKey) return;
    c.counterMap = normalizeCardCounterMap(c.counterMap);
    const next = Math.max(0, (c.counterMap[cleanKey] || 0) + delta);
    if (next > 0) c.counterMap[cleanKey] = next;
    else delete c.counterMap[cleanKey];
  }
  renderAll();
  if (document.getElementById('cardCountersModal') && document.getElementById('cardCountersModal').style.display === 'flex') {
    renderCardCountersModal();
  }
  broadcastState({ source: 'counters', action: 'adjustCardCounter', seatIdx });
}

function openCardCountersModal(seatIdx, cardId) {
  if (!assertSeatControl(seatIdx)) return;
  const c = findBattlefieldCard(seatIdx, cardId);
  if (!c) return;
  hidePreview();
  cardCountersModalState = { seatIdx, cardId };
  renderCardCountersModal();
  const modal = document.getElementById('cardCountersModal');
  if (modal) modal.style.display = 'flex';
}

function renderCardCountersModal() {
  const { seatIdx, cardId } = cardCountersModalState;
  const c = findBattlefieldCard(seatIdx, cardId);
  if (!c) {
    closeModal('cardCountersModal');
    return;
  }
  const titleEl = document.getElementById('cardCountersTitle');
  const subEl = document.getElementById('cardCountersSub');
  const grid = document.getElementById('cardCountersGrid');
  if (titleEl) titleEl.textContent = `${c.name} — Counters`;
  if (subEl) subEl.textContent = c.typeLine || 'Adjust +1/+1, -1/-1, Loyalty, Charge, Lore, Shield, Stun, or custom counters.';
  if (!grid) return;
  grid.innerHTML = '';

  c.counterMap = normalizeCardCounterMap(c.counterMap);
  const allKeys = CARD_COUNTER_PRESETS.map(p => p.key);
  Object.keys(c.counterMap).forEach(k => {
    if (k === 'minus1' || k === '-1-1') return;
    if (!allKeys.includes(k)) allKeys.push(k);
  });

  allKeys.forEach(key => {
    const val = key === '+1/+1'
      ? (c.counters || 0)
      : (key === '-1/-1' ? (c.counterMap.minus1 || c.counterMap['-1-1'] || 0) : (c.counterMap[key] || 0));
    const row = document.createElement('div');
    row.className = 'counter-editor-row';
    row.innerHTML = `
      <span class="counter-editor-label">${escapeHtmlStr(key)}</span>
      <div class="counter-editor-controls">
        <button type="button" class="life-btn cc-dec" ${val <= 0 ? 'disabled' : ''}>-</button>
        <span class="counter-editor-val">${val}</span>
        <button type="button" class="life-btn cc-inc">+</button>
      </div>
    `;
    row.querySelector('.cc-dec').addEventListener('click', () => adjustCardCounter(seatIdx, cardId, key, -1));
    row.querySelector('.cc-inc').addEventListener('click', () => adjustCardCounter(seatIdx, cardId, key, 1));
    grid.appendChild(row);
  });
}

function addCustomCardCounter() {
  const inp = document.getElementById('customCardCounterInput');
  const name = (inp ? inp.value : '').trim().replace(/[.#$\[\]\/]/g, '').slice(0, 24);
  if (!name) return;
  if (inp) inp.value = '';
  adjustCardCounter(cardCountersModalState.seatIdx, cardCountersModalState.cardId, name, 1);
}

/* Player Counters (Poison, Energy, Experience, Rad, Storm, Tickets, Monarch, Initiative, Custom) */
function openPlayerCountersModal(seatIdx) {
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat) return;
  hidePreview();
  playerCountersModalSeatIdx = seatIdx;
  renderPlayerCountersModal();
  const modal = document.getElementById('playerCountersModal');
  if (modal) modal.style.display = 'flex';
}

function adjustPlayerCounter(seatIdx, counterKey, delta) {
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat) return;
  const cleanKey = String(counterKey || '').trim().replace(/[.#$\[\]\/]/g, '').slice(0, 28);
  if (!cleanKey) return;
  seat.playerCounters = normalizePlayerCounters(seat.playerCounters);
  const nextVal = Math.max(0, (seat.playerCounters[cleanKey] || 0) + delta);
  if (DEFAULT_PLAYER_COUNTERS.includes(cleanKey) || nextVal > 0) {
    seat.playerCounters[cleanKey] = nextVal;
  } else {
    delete seat.playerCounters[cleanKey];
  }
  renderAll();
  if (document.getElementById('playerCountersModal') && document.getElementById('playerCountersModal').style.display === 'flex') {
    renderPlayerCountersModal();
  }
  broadcastState({ source: 'player-counters', action: 'adjustPlayerCounter', seatIdx });
  recordTableAction(`adjusted ${getTargetSeatPossessive(seatIdx)}${cleanKey} counters (${delta > 0 ? '+' : ''}${delta} \u2192 ${nextVal})`, 'system');
}

function toggleSeatStatusFlag(seatIdx, flagKey) {
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat) return;
  seat[flagKey] = !Boolean(seat[flagKey]);
  renderAll();
  if (document.getElementById('playerCountersModal') && document.getElementById('playerCountersModal').style.display === 'flex') {
    renderPlayerCountersModal();
  }
  broadcastState({ source: 'player-counters', action: 'toggleSeatFlag', seatIdx });
  const label = flagKey === 'monarch' ? 'the Monarch' : 'the Initiative';
  recordTableAction(seat[flagKey] ? `claimed ${label}` : `lost ${label}`, 'system');
}

function renderPlayerCountersModal() {
  const seatIdx = playerCountersModalSeatIdx;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat) return;
  seat.playerCounters = normalizePlayerCounters(seat.playerCounters);
  const hasCtrl = canControlSeat(seatIdx);

  const titleEl = document.getElementById('playerCountersTitle');
  const subEl = document.getElementById('playerCountersSub');
  const addRow = document.getElementById('playerCountersAddRow');
  const grid = document.getElementById('playerCountersGrid');
  if (titleEl) titleEl.textContent = `${seat.name} — Player Counters${hasCtrl ? '' : ' (View Only)'}`;
  if (subEl) subEl.textContent = hasCtrl
    ? 'Track Poison (10 lethal), Energy, Experience, Rad, Storm, Tickets, Monarch, Initiative, or custom counters.'
    : `Viewing ${seat.name}'s counters (read-only).`;
  if (addRow) addRow.style.display = hasCtrl ? 'flex' : 'none';
  if (!grid) return;
  grid.innerHTML = '';

  const builtInKeys = PLAYER_COUNTER_DEFS.map(d => d.key);
  const customKeys = Object.keys(seat.playerCounters).filter(k => !builtInKeys.includes(k) && seat.playerCounters[k] > 0);

  PLAYER_COUNTER_DEFS.forEach(def => {
    const val = seat.playerCounters[def.key] || 0;
    const row = document.createElement('div');
    row.className = 'counter-editor-row';
    row.innerHTML = `
      <span class="counter-editor-label"><span>${def.icon}</span><span>${def.label}${def.lethalAt && val >= def.lethalAt ? ' (LETHAL)' : ''}</span></span>
      <div class="counter-editor-controls">
        <button type="button" class="life-btn pc-dec" ${(!hasCtrl || val <= 0) ? 'disabled' : ''}>-</button>
        <span class="counter-editor-val">${val}</span>
        <button type="button" class="life-btn pc-inc" ${!hasCtrl ? 'disabled' : ''}>+</button>
      </div>
    `;
    row.querySelector('.pc-dec').addEventListener('click', () => adjustPlayerCounter(seatIdx, def.key, -1));
    row.querySelector('.pc-inc').addEventListener('click', () => adjustPlayerCounter(seatIdx, def.key, 1));
    grid.appendChild(row);
  });

  customKeys.forEach(k => {
    const val = seat.playerCounters[k] || 0;
    const row = document.createElement('div');
    row.className = 'counter-editor-row';
    row.innerHTML = `
      <span class="counter-editor-label"><span>\uD83D\uDD22</span><span>${escapeHtmlStr(k)}</span></span>
      <div class="counter-editor-controls">
        <button type="button" class="life-btn pc-dec" ${(!hasCtrl || val <= 0) ? 'disabled' : ''}>-</button>
        <span class="counter-editor-val">${val}</span>
        <button type="button" class="life-btn pc-inc" ${!hasCtrl ? 'disabled' : ''}>+</button>
      </div>
    `;
    row.querySelector('.pc-dec').addEventListener('click', () => adjustPlayerCounter(seatIdx, k, -1));
    row.querySelector('.pc-inc').addEventListener('click', () => adjustPlayerCounter(seatIdx, k, 1));
    grid.appendChild(row);
  });

  // Monarch & Initiative toggles
  [
    { key: 'monarch', label: '\uD83D\uDC51 The Monarch' },
    { key: 'initiative', label: '\uD83C\uDFDB\uFE0F The Initiative' }
  ].forEach(flag => {
    const active = Boolean(seat[flag.key]);
    const row = document.createElement('div');
    row.className = 'counter-editor-row';
    row.innerHTML = `
      <span class="counter-editor-label">${flag.label}</span>
      <div class="counter-editor-controls">
        <button type="button" class="pill ${active ? 'active-pill' : ''}" ${!hasCtrl ? 'disabled' : ''}>${active ? '\u2713 Active' : 'Claim'}</button>
      </div>
    `;
    row.querySelector('button').addEventListener('click', () => toggleSeatStatusFlag(seatIdx, flag.key));
    grid.appendChild(row);
  });
}

function addCustomPlayerCounter() {
  const inp = document.getElementById('customPlayerCounterInput');
  const name = (inp ? inp.value : '').trim().replace(/[.#$\[\]\/]/g, '').slice(0, 28);
  if (!name) return;
  if (inp) inp.value = '';
  adjustPlayerCounter(playerCountersModalSeatIdx, name, 1);
}

/* Token Search (Scryfall), Creation, Deletion & Set Token Count */
function createToken(seatIdx) {
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  closeLibrarySearchContextMenu(false);
  tokenModalSeatIdx = seatIdx;
  tokenSearchState.selected = null;
  const seat = gameState.seats[seatIdx];
  const titleEl = document.getElementById('tokenModalTitle');
  const searchInput = document.getElementById('tokenSearchInput');
  const nameInput = document.getElementById('tokenNameInput');
  const qtyInput = document.getElementById('tokenQtyInput');
  const statusEl = document.getElementById('tokenSearchStatus');
  const resultsEl = document.getElementById('tokenSearchResults');
  if (titleEl) titleEl.textContent = `${seat ? seat.name : 'Seat'} — Create or Search Token`;
  if (searchInput) searchInput.value = '';
  if (nameInput) nameInput.value = '';
  if (qtyInput) qtyInput.value = '1';
  if (statusEl) { statusEl.style.display = 'none'; statusEl.textContent = ''; }
  if (resultsEl) { resultsEl.style.display = 'none'; resultsEl.innerHTML = ''; }
  const modal = document.getElementById('tokenModal');
  if (modal) {
    modal.style.display = 'flex';
    if (searchInput) {
      requestAnimationFrame(() => searchInput.focus());
    }
  }
}

async function searchScryfallTokens(rawQuery) {
  const query = String(rawQuery || '').trim();
  const statusEl = document.getElementById('tokenSearchStatus');
  const resultsEl = document.getElementById('tokenSearchResults');
  if (!statusEl || !resultsEl) return;

  if (!query) {
    statusEl.style.display = 'none';
    resultsEl.style.display = 'none';
    resultsEl.innerHTML = '';
    tokenSearchState.results = [];
    return;
  }

  const reqSeq = ++tokenSearchState.seq;
  statusEl.style.display = 'block';
  statusEl.textContent = `Searching Scryfall tokens for "${query}"...`;

  const ptMatch = query.match(/(\d+|\*)\s*\/\s*(\d+|\*)/);
  const nameOnly = query.replace(/(\d+|\*)\s*\/\s*(\d+|\*)/g, '').trim();
  const queries = [];
  if (ptMatch && nameOnly) {
    queries.push(`is:token "${nameOnly}" pow=${ptMatch[1]} tou=${ptMatch[2]}`);
  } else if (ptMatch) {
    queries.push(`is:token pow=${ptMatch[1]} tou=${ptMatch[2]}`);
  }
  queries.push(`is:token ${query}`);
  queries.push(`t:token ${query}`);

  let hits = [];
  for (const q of queries) {
    try {
      const resp = await fetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&order=released`);
      if (reqSeq !== tokenSearchState.seq) return;
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data && data.data) && data.data.length) {
          hits = data.data;
          break;
        }
      }
    } catch (e) {}
  }

  if (reqSeq !== tokenSearchState.seq) return;

  // Deduplicate by (name + power/toughness + type_line + colors) while preserving best art
  const seen = new Set();
  const normalized = [];
  hits.forEach(c => {
    const face = c.card_faces && c.card_faces[0];
    const img = (c.image_uris && c.image_uris.normal) || (face && face.image_uris && face.image_uris.normal) || '';
    if (!img) return;
    const baseName = c.name || (face && face.name) || 'Token';
    const typeLine = c.type_line || (face && face.type_line) || 'Token';
    const pt = (c.power !== undefined && c.toughness !== undefined)
      ? `${c.power}/${c.toughness}`
      : ((face && face.power !== undefined && face.toughness !== undefined) ? `${face.power}/${face.toughness}` : '');
    const colors = Array.isArray(c.colors) ? c.colors.join('') : '';
    const dedupeKey = `${baseName.toLowerCase()}|${pt}|${typeLine.toLowerCase()}|${colors}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    const displayName = pt && !baseName.includes(pt) ? `${baseName} ${pt}` : baseName;
    const row = classifyBoardRow(typeLine, displayName, '');
    const oracleText = (typeof c.oracle_text === 'string' ? c.oracle_text : (face && typeof face.oracle_text === 'string' ? face.oracle_text : '')) || '';
    const basePower = c.power !== undefined ? String(c.power) : (face && face.power !== undefined ? String(face.power) : '');
    const baseToughness = c.toughness !== undefined ? String(c.toughness) : (face && face.toughness !== undefined ? String(face.toughness) : '');
    const keywords = Array.isArray(c.keywords) ? c.keywords : [];
    const colorArr = Array.isArray(c.colors) ? c.colors : (face && Array.isArray(face.colors) ? face.colors : []);
    normalized.push({
      id: c.id,
      displayName,
      baseName,
      pt,
      typeLine,
      row,
      img,
      oracleText,
      basePower,
      baseToughness,
      keywords,
      colors: colorArr,
      set: (c.set || '').toUpperCase()
    });
  });

  tokenSearchState.results = normalized.slice(0, 36);
  renderTokenSearchResults(query);
}

function renderTokenSearchResults(query) {
  const statusEl = document.getElementById('tokenSearchStatus');
  const resultsEl = document.getElementById('tokenSearchResults');
  if (!statusEl || !resultsEl) return;

  const list = tokenSearchState.results || [];
  if (!list.length) {
    statusEl.style.display = 'block';
    statusEl.textContent = `No official Scryfall tokens matched "${query}". You can still create a custom token below.`;
    resultsEl.style.display = 'none';
    resultsEl.innerHTML = '';
    return;
  }

  statusEl.style.display = 'block';
  statusEl.textContent = `Found ${list.length} token${list.length === 1 ? '' : 's'} — click to select (or double-click to create).`;
  resultsEl.style.display = 'grid';
  resultsEl.innerHTML = '';

  list.forEach(item => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'token-result-card' + (tokenSearchState.selected && tokenSearchState.selected.id === item.id ? ' is-selected' : '');
    btn.innerHTML = `
      <img src="${item.img}" alt="${escapeHtmlStr(item.displayName)}" loading="lazy" />
      <span class="token-result-name">${escapeHtmlStr(item.displayName)}</span>
      <span class="token-result-meta">${escapeHtmlStr(item.typeLine)}${item.set ? ' • ' + item.set : ''}</span>
    `;
    btn.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse' && isFinePointer()) showPreview(item.img);
    });
    btn.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') hidePreview();
    });
    btn.addEventListener('click', () => {
      tokenSearchState.selected = item;
      const nameInput = document.getElementById('tokenNameInput');
      if (nameInput) nameInput.value = item.displayName;
      resultsEl.querySelectorAll('.token-result-card').forEach(el => el.classList.remove('is-selected'));
      btn.classList.add('is-selected');
    });
    btn.addEventListener('dblclick', () => {
      tokenSearchState.selected = item;
      const nameInput = document.getElementById('tokenNameInput');
      if (nameInput) nameInput.value = item.displayName;
      submitTokenCreation(item.displayName);
    });
    resultsEl.appendChild(btn);
  });
}

async function fetchScryfallTokenArt(rawTokenName) {
  const cleaned = String(rawTokenName || '').trim();
  if (!cleaned) return null;
  const cacheKey = 'token:' + cleaned.toLowerCase();
  if (cardMetaCache[cacheKey] && cardMetaCache[cacheKey].img) {
    return cardMetaCache[cacheKey];
  }

  const ptMatch = cleaned.match(/(\d+|\*)\s*\/\s*(\d+|\*)/);
  const power = ptMatch ? ptMatch[1] : null;
  const toughness = ptMatch ? ptMatch[2] : null;
  const baseName = cleaned
    .replace(/(\d+|\*)\s*\/\s*(\d+|\*)/g, '')
    .replace(/\btoken\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim() || cleaned;

  const searchUrls = [];
  if (power !== null && toughness !== null) {
    searchUrls.push(
      `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`t:token !"${baseName}" pow=${power} tou=${toughness}`)}&order=released`
    );
  }
  searchUrls.push(
    `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`t:token !"${baseName}"`)}&order=released`
  );
  searchUrls.push(
    `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`t:token name:"${baseName}"`)}&order=released`
  );

  for (const url of searchUrls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await fetch(url);
        if (resp.status === 429 && attempt === 0) {
          await new Promise(r => setTimeout(r, 250));
          continue;
        }
        if (resp.ok) {
          const data = await resp.json();
          const hit = Array.isArray(data && data.data)
            ? data.data.find(c => (c.image_uris && c.image_uris.normal) || (c.card_faces && c.card_faces[0] && c.card_faces[0].image_uris && c.card_faces[0].image_uris.normal))
            : null;
          if (hit) {
            const entry = storeScryfallCard(cleaned, hit);
            if (entry && entry.img) {
              cardMetaCache[cacheKey] = entry;
              return entry;
            }
          }
        }
        break;
      } catch (e) {
        if (attempt === 0) await new Promise(r => setTimeout(r, 200));
      }
    }
  }

  try {
    const fallback = await fetchScryfallMetadata([baseName]);
    const hit = fallback[baseName.toLowerCase()];
    if (hit && hit.img) {
      cardMetaCache[cacheKey] = hit;
      cardMetaCache[cleaned.toLowerCase()] = hit;
      return hit;
    }
  } catch (e) {}

  return null;
}

async function resolveAndApplyTokenArt(seatIdx, tokenIds, tokenName) {
  const entry = await fetchScryfallTokenArt(tokenName);
  if (!entry || !entry.img) return;
  const seat = gameState.seats[seatIdx];
  if (!seat) return;
  const idSet = new Set(tokenIds);
  let updated = false;
  CARD_ZONES.forEach(z => {
    (seat[z] || []).forEach(c => {
      if (idSet.has(c.id)) {
        c.img = entry.img;
        if (entry.typeLine) c.typeLine = entry.typeLine;
        if (entry.row) c.row = entry.row;
        if (entry.oracleText && !c.oracleText) c.oracleText = entry.oracleText;
        if (entry.basePower && !c.basePower) c.basePower = entry.basePower;
        if (entry.baseToughness && !c.baseToughness) c.baseToughness = entry.baseToughness;
        if (Array.isArray(entry.keywords) && entry.keywords.length && (!c.keywords || !c.keywords.length)) c.keywords = entry.keywords;
        if (Array.isArray(entry.colors) && entry.colors.length && (!c.colors || !c.colors.length)) c.colors = entry.colors;
        updated = true;
      }
    });
  });
  if (updated) {
    renderAll();
    refreshZoneModalIfOpen();
    broadcastState({ source: 'token-art-sync', action: 'refreshTokenArt', zone: 'battlefield', seatIdx });
  }
}

function submitTokenCreation(explicitName = null, explicitQty = null) {
  const seatIdx = tokenModalSeatIdx;
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  const nameInput = document.getElementById('tokenNameInput');
  const qtyInput = document.getElementById('tokenQtyInput');
  const name = String(explicitName !== null ? explicitName : (nameInput ? nameInput.value : '')).trim();
  if (!name) {
    showToast('Search for a token or enter a custom token name.');
    return;
  }
  const rawQty = explicitQty !== null ? explicitQty : (qtyInput ? parseInt(qtyInput.value, 10) : 1);
  const qty = Math.max(1, Math.min(999, Number.isFinite(rawQty) ? rawQty : 1));
  const sel = tokenSearchState.selected && tokenSearchState.selected.displayName === name ? tokenSearchState.selected : null;
  const isArtifact = /\b(treasure|clue|food|blood|map|powerstone|thopter|servo|construct|golem|myr)\b/i.test(name);
  const isCreature = /\d+\/\d+/.test(name) || /\b(token|saproling|goblin|elf|zombie|soldier|spirit|angel|dragon|beast|bird|human|knight|wizard|thopter|servo|construct|golem|myr)\b/i.test(name);
  const cached = sel || cardMetaCache['token:' + name.toLowerCase()];
  const row = (cached && cached.row) || (isCreature ? 'creatures' : (isArtifact ? 'misc' : 'creatures'));
  const typeLine = (cached && cached.typeLine) || (isCreature ? 'Token Creature' : 'Token Artifact');
  const img = (cached && cached.img) || generateProxyCardDataUrl(name, isCreature ? 'Creature Token' : 'Artifact Token');
  if (sel && sel.img) {
    cardMetaCache['token:' + name.toLowerCase()] = {
      img: sel.img,
      typeLine: sel.typeLine,
      row: sel.row,
      oracleText: sel.oracleText || '',
      basePower: sel.basePower || '',
      baseToughness: sel.baseToughness || '',
      keywords: Array.isArray(sel.keywords) ? sel.keywords : [],
      colors: Array.isArray(sel.colors) ? sel.colors : []
    };
  }
  const namePt = name.match(/\b(\d+)\s*\/\s*(\d+)\b/);
  const tokPower = (cached && cached.basePower) || (namePt ? namePt[1] : '');
  const tokToughness = (cached && cached.baseToughness) || (namePt ? namePt[2] : '');
  const tokOracle = (cached && cached.oracleText) || '';
  const tokKeywords = (cached && Array.isArray(cached.keywords)) ? [...cached.keywords] : [];
  const tokColors = (cached && Array.isArray(cached.colors)) ? [...cached.colors] : [];
  const createdIds = [];
  let firstCreatedToken = null;
  for (let i = 0; i < qty; i++) {
    const tokenId = uid();
    createdIds.push(tokenId);
    const tokObj = {
      id: tokenId, name, img, meta: 'Token', typeLine,
      oracleText: tokOracle, basePower: tokPower, baseToughness: tokToughness,
      keywords: [...tokKeywords], colors: [...tokColors],
      row, isCommander: false, isToken: true, tapped: false, counters: 0, counterMap: {},
      ownerSeat: seatIdx
    };
    if (!firstCreatedToken) firstCreatedToken = tokObj;
    gameState.seats[seatIdx].battlefield.push(tokObj);
  }
  tokenSearchState.selected = null;
  closeModal('tokenModal');
  renderAll();
  broadcastState({ source: 'token-modal', action: 'createToken', zone: 'battlefield', seatIdx });
  recordTableAction(`created ${qty > 1 ? qty + 'x ' : ''}${name} token${qty > 1 ? 's' : ''}`, 'play');
  showToast(`Created ${qty > 1 ? qty + '\u00D7 ' : ''}${name} token${qty > 1 ? 's' : ''}.`);
  if (!cached || !cached.img) {
    resolveAndApplyTokenArt(seatIdx, createdIds, name);
  }
  if (firstCreatedToken) {
    emitGameEvent('TOKEN_CREATED', { seatIdx, card: firstCreatedToken, count: qty });
    emitGameEvent('ENTERS_BATTLEFIELD', { seatIdx, card: firstCreatedToken });
  }
}

function deleteToken(seatIdx, zone, cardId) {
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat || !Array.isArray(seat[zone])) return;
  const idx = seat[zone].findIndex(c => c.id === cardId);
  if (idx === -1) return;
  const [removed] = seat[zone].splice(idx, 1);
  pruneInvalidCombatEntries();
  renderAll();
  refreshZoneModalIfOpen();
  broadcastState({ source: 'token', action: 'deleteToken', zone, seatIdx });
  recordTableAction(`deleted ${removed.name} token`, 'play');
  showToast(`Deleted ${removed.name} token.`);
}

function deleteAllMatchingTokens(seatIdx, tokenName) {
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat || !Array.isArray(seat.battlefield)) return;
  const key = String(tokenName || '').trim().toLowerCase();
  const before = seat.battlefield.length;
  seat.battlefield = seat.battlefield.filter(c => !(isTokenCard(c) && c.name.trim().toLowerCase() === key));
  const removedCount = before - seat.battlefield.length;
  if (!removedCount) return;
  pruneInvalidCombatEntries();
  renderAll();
  broadcastState({ source: 'token', action: 'deleteAllTokens', zone: 'battlefield', seatIdx });
  recordTableAction(`deleted all ${removedCount}x ${tokenName} tokens`, 'play');
  showToast(`Deleted ${removedCount}\u00D7 ${tokenName} token${removedCount === 1 ? '' : 's'}.`);
}

function openSetTokenCountModal(seatIdx, card) {
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat || !card) return;
  hidePreview();
  const key = card.name.trim().toLowerCase();
  const currentCount = seat.battlefield.filter(c => isTokenCard(c) && c.name.trim().toLowerCase() === key).length;
  setTokenCountState = { seatIdx, cardName: card.name, templateCard: { ...card } };

  const titleEl = document.getElementById('setTokenCountTitle');
  const subEl = document.getElementById('setTokenCountSub');
  const inp = document.getElementById('setTokenCountInput');
  if (titleEl) titleEl.textContent = `Set "${card.name}" Count`;
  if (subEl) subEl.textContent = `Currently ${currentCount} on battlefield. Enter desired total (0 deletes all, up to 999).`;
  if (inp) inp.value = String(currentCount);

  const modal = document.getElementById('setTokenCountModal');
  if (modal) {
    modal.style.display = 'flex';
    if (inp) {
      requestAnimationFrame(() => { inp.focus(); inp.select(); });
    }
  }
}

function applySetTokenCount() {
  const { seatIdx, cardName, templateCard } = setTokenCountState;
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat || !templateCard) return;
  const inp = document.getElementById('setTokenCountInput');
  const raw = parseInt(inp ? inp.value : '0', 10);
  const targetCount = Math.max(0, Math.min(999, Number.isFinite(raw) ? raw : 0));

  const key = cardName.trim().toLowerCase();
  const matching = seat.battlefield.filter(c => isTokenCard(c) && c.name.trim().toLowerCase() === key);
  const curCount = matching.length;

  if (targetCount === 0) {
    seat.battlefield = seat.battlefield.filter(c => !(isTokenCard(c) && c.name.trim().toLowerCase() === key));
  } else if (targetCount > curCount) {
    const toAdd = targetCount - curCount;
    for (let i = 0; i < toAdd; i++) {
      seat.battlefield.push({
        id: uid(),
        name: templateCard.name,
        img: templateCard.img,
        meta: 'Token',
        typeLine: templateCard.typeLine || 'Token',
        row: templateCard.row || classifyBoardRow(templateCard.typeLine, templateCard.name, 'Token'),
        isCommander: false,
        isToken: true,
        tapped: false,
        counters: 0,
        counterMap: {}
      });
    }
  } else if (targetCount < curCount) {
    let toRemove = curCount - targetCount;
    // Prefer removing untapped, non-combat, unbuffed copies first
    const ranked = [...matching].sort((a, b) => {
      const score = (c) => (c.tapped ? 2 : 0) + ((c.counters || 0) > 0 ? 4 : 0) + (gameState.combat && (gameState.combat.attackers[c.id] || gameState.combat.blockers[c.id]) ? 8 : 0);
      return score(a) - score(b);
    });
    const removeIds = new Set(ranked.slice(0, toRemove).map(c => c.id));
    seat.battlefield = seat.battlefield.filter(c => !removeIds.has(c.id));
  }

  pruneInvalidCombatEntries();
  closeModal('setTokenCountModal');
  renderAll();
  broadcastState({ source: 'token', action: 'setTokenCount', zone: 'battlefield', seatIdx });
  recordTableAction(`set ${cardName} token count to ${targetCount}`, 'play');
  showToast(targetCount === 0 ? `Deleted all ${cardName} tokens.` : `Set ${cardName} count to ${targetCount}.`);
}

function syncLookTopXButtonLabel() {
  const input = document.getElementById('lookTopXInput');
  const confirmBtn = document.getElementById('btnLookTopConfirm');
  const decBtn = document.getElementById('btnLookTopDec');
  const incBtn = document.getElementById('btnLookTopInc');
  if (!input) return;
  const max = Math.max(1, lookTopXModalState.maxCount || 1);
  const isScry = lookTopXModalState.mode === 'scry';
  let val = parseInt(input.value, 10);
  if (!Number.isFinite(val)) val = 1;
  const clamped = Math.max(1, Math.min(max, val));
  if (confirmBtn) {
    if (isScry) confirmBtn.textContent = `Scry / Surveil ${clamped}`;
    else confirmBtn.textContent = clamped === 1 ? 'Look at Top Card' : `Look at Top ${clamped}`;
  }
  if (decBtn) decBtn.disabled = clamped <= 1;
  if (incBtn) incBtn.disabled = clamped >= max;
}

function lookAtTopXCards(seatIdx, defaultCount = 5, mode = 'look') {
  hidePreview();
  closeLibrarySearchContextMenu(false);
  if (!canViewDeck(seatIdx)) {
    const s = gameState.seats[seatIdx];
    showToast(`🔒 ${s ? s.name : 'This seat'}'s library is private unless they grant visibility or temporary control.`);
    return;
  }
  const seat = gameState.seats[seatIdx];
  if (!seat || !seat.library.length) {
    showToast(`${seat ? seat.name : 'Seat'}'s library is empty.`);
    return;
  }

  const isScry = mode === 'scry';
  const maxCount = seat.library.length;
  const initial = Math.max(1, Math.min(defaultCount, maxCount));
  lookTopXModalState = { seatIdx, maxCount, mode: isScry ? 'scry' : 'look' };

  const titleEl = document.getElementById('lookTopXTitle');
  const subEl = document.getElementById('lookTopXSub');
  const input = document.getElementById('lookTopXInput');
  if (titleEl) {
    titleEl.textContent = isScry
      ? `${seat.name} — Scry / Surveil X`
      : `${seat.name} — Look at Top X Cards`;
  }
  if (subEl) {
    subEl.textContent = isScry
      ? `Library has ${maxCount} card${maxCount === 1 ? '' : 's'}. Pick how many cards to Scry / Surveil (send each to Top, Bottom, or Graveyard).`
      : `Library has ${maxCount} card${maxCount === 1 ? '' : 's'}. Pick a quick preset or enter any number (1–${maxCount}).`;
  }
  if (input) {
    input.min = '1';
    input.max = String(maxCount);
    input.value = String(initial);
  }
  const presetValues = isScry ? [1, 2, 3, 4, 5, 7] : [1, 3, 4, 5, 7, 10];
  document.querySelectorAll('.look-top-preset-btn').forEach((btn, idx) => {
    const c = presetValues[idx] || parseInt(btn.getAttribute('data-top-count'), 10) || 1;
    btn.setAttribute('data-top-count', String(c));
    btn.textContent = isScry ? `Scry/Surv ${c}` : `Top ${c}`;
    btn.disabled = c > maxCount;
    btn.classList.toggle('active-pill', c === initial);
  });
  syncLookTopXButtonLabel();

  const modal = document.getElementById('lookTopXModal');
  if (modal) {
    modal.style.display = 'flex';
    if (input) {
      requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
    }
  }
}

function confirmLookTopX(explicitCount = null) {
  const { seatIdx, maxCount, mode } = lookTopXModalState;
  const input = document.getElementById('lookTopXInput');
  const rawVal = explicitCount !== null ? explicitCount : (input ? parseInt(input.value, 10) : 1);
  if (!Number.isFinite(rawVal) || rawVal < 1) {
    showToast('Enter a valid number of cards (1 or more).');
    return;
  }
  const seat = gameState.seats[seatIdx];
  const liveMax = (seat && Array.isArray(seat.library)) ? seat.library.length : maxCount;
  if (!liveMax) {
    closeModal('lookTopXModal');
    showToast(`${seat ? seat.name : 'Seat'}'s library is empty.`);
    return;
  }
  const count = Math.max(1, Math.min(rawVal, liveMax));
  closeModal('lookTopXModal');
  if (mode === 'scry') {
    openScrySurveilModal(seatIdx, count);
  } else {
    openZoneModal(seatIdx, 'library', count);
  }
}

function openScrySurveilModal(seatIdx, count) {
  if (!assertSeatControl(seatIdx)) return;
  hidePreview();
  closeLibrarySearchContextMenu(false);
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat || !Array.isArray(seat.library) || !seat.library.length) {
    showToast(`${seat ? seat.name : 'Seat'}'s library is empty.`);
    return;
  }
  const actualCount = Math.max(1, Math.min(count, seat.library.length));
  // Snapshot exact top N cards (index 0 = very top of library)
  const topSlice = seat.library.slice(seat.library.length - actualCount).reverse();
  scrySurveilState = {
    seatIdx,
    items: topSlice.map(card => ({ card, dest: 'top' }))
  };

  renderScrySurveilModal();
  const modal = document.getElementById('scrySurveilModal');
  if (modal) modal.style.display = 'flex';

  if (!isSpectatorMode()) {
    const desc = `scrying / surveiling Top ${actualCount} of ${getTargetSeatPossessive(seatIdx)}library`;
    lastLocalZoneActivityDesc = desc;
    lastLocalZoneWasPrivate = true;
    setMyActivityStatus(`is ${desc}`);
    recordTableAction(`is ${desc}`, 'inspect');
  }
}

function moveScryTopOrder(itemIdx, direction) {
  const items = scrySurveilState.items;
  if (!items[itemIdx] || items[itemIdx].dest !== 'top') return;
  const topIndices = items.map((it, idx) => (it.dest === 'top' ? idx : -1)).filter(i => i !== -1);
  const posInTop = topIndices.indexOf(itemIdx);
  const swapPos = posInTop + direction;
  if (swapPos < 0 || swapPos >= topIndices.length) return;
  const targetIdx = topIndices[swapPos];
  const tmp = items[itemIdx];
  items[itemIdx] = items[targetIdx];
  items[targetIdx] = tmp;
  renderScrySurveilModal();
}

function renderScrySurveilModal() {
  const { seatIdx, items } = scrySurveilState;
  const seat = gameState.seats && gameState.seats[seatIdx];
  const titleEl = document.getElementById('scrySurveilTitle');
  const cardsEl = document.getElementById('scrySurveilCards');
  const summaryEl = document.getElementById('scrySurveilSummary');
  if (titleEl) {
    titleEl.textContent = `${seat ? seat.name : 'Seat'} — Scry / Surveil ${items.length}`;
  }
  if (!cardsEl) return;
  cardsEl.innerHTML = '';

  const topIndices = items.map((it, idx) => (it.dest === 'top' ? idx : -1)).filter(i => i !== -1);
  let topCount = 0;
  let botCount = 0;
  let gyCount = 0;

  items.forEach((item, idx) => {
    if (item.dest === 'top') topCount++;
    else if (item.dest === 'bottom') botCount++;
    else if (item.dest === 'graveyard') gyCount++;

    const slot = document.createElement('div');
    slot.className = `scry-card-slot dest-${item.dest}`;

    const topRank = topIndices.indexOf(idx);
    let badgeText = 'Bottom';
    if (item.dest === 'top') badgeText = topRank === 0 ? '#1 Top' : `#${topRank + 1} Top`;
    else if (item.dest === 'graveyard') badgeText = 'Graveyard';

    const showArrows = item.dest === 'top' && topIndices.length > 1;
    const arrowsHtml = showArrows ? `
      <div class="scry-order-arrows">
        <button type="button" class="scry-order-btn scry-move-left" title="Move closer to top of library" ${topRank <= 0 ? 'disabled' : ''}>&larr;</button>
        <button type="button" class="scry-order-btn scry-move-right" title="Move lower on top of library" ${topRank >= topIndices.length - 1 ? 'disabled' : ''}>&rarr;</button>
      </div>
    ` : '';

    slot.innerHTML = `
      <div class="scry-card-order-row">
        <span class="scry-order-badge">${badgeText}</span>
        ${arrowsHtml}
      </div>
      <img class="scry-card-img" src="${item.card.img}" alt="${escapeHtmlStr(item.card.name)}" />
      <div class="scry-card-name" title="${escapeHtmlStr(item.card.name)}">${escapeHtmlStr(item.card.name)}</div>
      <div class="scry-dest-btns">
        <button type="button" class="scry-dest-btn btn-top ${item.dest === 'top' ? 'is-active' : ''}" data-dest="top">&uarr; Top</button>
        <button type="button" class="scry-dest-btn btn-bottom ${item.dest === 'bottom' ? 'is-active' : ''}" data-dest="bottom">&darr; Bot</button>
        <button type="button" class="scry-dest-btn btn-graveyard ${item.dest === 'graveyard' ? 'is-active' : ''}" data-dest="graveyard">GY</button>
      </div>
    `;

    const imgEl = slot.querySelector('.scry-card-img');
    if (imgEl) {
      imgEl.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse' && isFinePointer()) showPreview(item.card.img);
      });
      imgEl.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'mouse') hidePreview();
      });
      imgEl.addEventListener('click', () => openCardZoom(item.card.img));
    }

    const leftBtn = slot.querySelector('.scry-move-left');
    const rightBtn = slot.querySelector('.scry-move-right');
    if (leftBtn) leftBtn.addEventListener('click', () => moveScryTopOrder(idx, -1));
    if (rightBtn) rightBtn.addEventListener('click', () => moveScryTopOrder(idx, 1));

    slot.querySelectorAll('.scry-dest-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        item.dest = btn.getAttribute('data-dest') || 'top';
        renderScrySurveilModal();
      });
    });

    cardsEl.appendChild(slot);
  });

  if (summaryEl) {
    const parts = [];
    if (topCount > 0) parts.push(`<strong>${topCount}</strong> to Top of Library`);
    if (botCount > 0) parts.push(`<strong>${botCount}</strong> to Bottom of Library`);
    if (gyCount > 0) parts.push(`<strong>${gyCount}</strong> to Graveyard`);
    summaryEl.innerHTML = parts.join(' &bull; ');
  }
}

function applyScrySurveil() {
  const { seatIdx, items } = scrySurveilState;
  if (!assertSeatControl(seatIdx)) return;
  const seat = gameState.seats && gameState.seats[seatIdx];
  if (!seat || !Array.isArray(items) || !items.length) {
    closeModal('scrySurveilModal');
    return;
  }

  const snappedIds = new Set(items.map(it => it.card.id));
  const pulledById = new Map();
  seat.library = seat.library.filter(c => {
    if (snappedIds.has(c.id)) {
      pulledById.set(c.id, c);
      return false;
    }
    return true;
  });

  const topCards = [];
  const bottomCards = [];
  const gyCards = [];

  items.forEach(it => {
    const liveCard = pulledById.get(it.card.id);
    if (!liveCard) return;
    if (it.dest === 'bottom') bottomCards.push(liveCard);
    else if (it.dest === 'graveyard') gyCards.push(liveCard);
    else topCards.push(liveCard);
  });

  // Bottom cards go to index 0 (bottom of library)
  bottomCards.forEach(c => {
    c.tapped = false;
    c.counters = 0;
    c.counterMap = {};
    seat.library.unshift(c);
  });

  // Graveyard cards (Surveil)
  gyCards.forEach(c => {
    c.tapped = false;
    c.counters = 0;
    c.counterMap = {};
    seat.graveyard.push(c);
  });

  // Top cards pushed in reverse so topCards[0] (#1 Top) is at library[length - 1]
  [...topCards].reverse().forEach(c => {
    c.tapped = false;
    c.counters = 0;
    c.counterMap = {};
    seat.library.push(c);
  });

  // Clear live inspecting status without double-logging a generic "finished" line
  lastLocalZoneActivityDesc = '';
  lastLocalZoneWasPrivate = false;
  setMyActivityStatus('');
  scrySurveilState = { seatIdx: 0, items: [] };

  closeModal('scrySurveilModal');
  renderAll();
  broadcastState({ source: 'scry-surveil', action: 'scrySurveil', zone: 'library', seatIdx });

  const logParts = [];
  if (topCards.length) logParts.push(`${topCards.length} top`);
  if (bottomCards.length) logParts.push(`${bottomCards.length} bottom`);
  if (gyCards.length) logParts.push(`${gyCards.length} graveyard (${gyCards.map(c => c.name).join(', ')})`);
  recordTableAction(`scry/surveiled ${items.length} (${logParts.join(', ')})`, gyCards.length ? 'play' : 'library');
  showToast(`Scry / Surveil applied: ${logParts.join(', ')}.`);
}

function scryTopCards() {
  const target = getActionSeat();
  if (!assertSeatControl(target)) return;
  lookAtTopXCards(target, 3, 'scry');
}

function getDieLabel(sides, count = 1) {
  if (sides === 2) return count > 1 ? `${count} Coins` : 'Coin';
  return count > 1 ? `${count}d${sides}` : `d${sides}`;
}

function syncDiceUiControls() {
  const topBtn = document.getElementById('btnRollDice');
  if (topBtn) {
    topBtn.textContent = selectedDieSides === 2
      ? `\uD83E\uDE99 ${getDieLabel(2, selectedDieCount)}`
      : `\uD83C\uDFB2 ${getDieLabel(selectedDieSides, selectedDieCount)}`;
  }
  const rollNowBtn = document.getElementById('btnDiceRollNow');
  if (rollNowBtn) {
    rollNowBtn.textContent = selectedDieSides === 2
      ? `Flip ${getDieLabel(2, selectedDieCount)}`
      : `Roll ${getDieLabel(selectedDieSides, selectedDieCount)}`;
  }
  document.querySelectorAll('.dice-type-btn').forEach(btn => {
    const s = parseInt(btn.getAttribute('data-sides'), 10);
    btn.classList.toggle('active-pill', s === selectedDieSides);
  });
}

function openDiceModal() {
  if (isSpectatorMode()) return;
  hidePreview();
  closeLibrarySearchContextMenu(false);
  const countInp = document.getElementById('diceCountInput');
  const sidesInp = document.getElementById('diceSidesInput');
  if (countInp) countInp.value = String(selectedDieCount);
  if (sidesInp) sidesInp.value = String(selectedDieSides);
  syncDiceUiControls();
  const modal = document.getElementById('diceModal');
  if (modal) modal.style.display = 'flex';
}

function rollDice(overrideSides = null, overrideCount = null) {
  if (isSpectatorMode()) return;
  const countInp = document.getElementById('diceCountInput');
  const sidesInp = document.getElementById('diceSidesInput');

  const rawSides = overrideSides !== null ? overrideSides : (sidesInp ? parseInt(sidesInp.value, 10) : selectedDieSides);
  const rawCount = overrideCount !== null ? overrideCount : (countInp ? parseInt(countInp.value, 10) : selectedDieCount);
  const sides = Math.max(2, Math.min(1000, Number.isFinite(rawSides) ? rawSides : 20));
  const count = Math.max(1, Math.min(10, Number.isFinite(rawCount) ? rawCount : 1));

  selectedDieSides = sides;
  selectedDieCount = count;
  if (sidesInp) sidesInp.value = String(sides);
  if (countInp) countInp.value = String(count);
  syncDiceUiControls();

  const rolls = [];
  for (let i = 0; i < count; i++) rolls.push(rollDieValue(sides));

  const seat = gameState.seats[isMultiplayerLockedMode() ? mySeat : activeSeat] || gameState.seats[0];
  const actor = seat ? seat.name : 'Player';

  let bigDisplay = '';
  let detailText = '';
  let actionText = '';
  let toastText = '';

  if (sides === 2) {
    const faces = rolls.map(r => (r === 1 ? 'Heads' : 'Tails'));
    if (count === 1) {
      bigDisplay = faces[0];
      detailText = `${actor} flipped a coin`;
      actionText = `flipped a coin: ${faces[0]}`;
      toastText = `\uD83E\uDE99 ${actor} flipped a coin: ${faces[0]}`;
    } else {
      const heads = faces.filter(f => f === 'Heads').length;
      bigDisplay = `${heads}H / ${count - heads}T`;
      detailText = faces.join(', ');
      actionText = `flipped ${count} coins: ${faces.join(', ')}`;
      toastText = `\uD83E\uDE99 ${actor} flipped ${count} coins: ${faces.join(', ')}`;
    }
  } else {
    const total = rolls.reduce((a, b) => a + b, 0);
    bigDisplay = String(total);
    if (count === 1) {
      detailText = `${actor} rolled d${sides}`;
      actionText = `rolled a d${sides}: ${total}`;
      toastText = `\uD83C\uDFB2 ${actor} rolled a d${sides}: ${total}`;
    } else {
      detailText = `${count}d${sides} = [${rolls.join(', ')}]`;
      actionText = `rolled ${count}d${sides}: ${total} (${rolls.join(', ')})`;
      toastText = `\uD83C\uDFB2 ${actor} rolled ${count}d${sides}: ${total} (${rolls.join(', ')})`;
    }
  }

  const valEl = document.getElementById('diceResultValue');
  const metaEl = document.getElementById('diceResultMeta');
  if (valEl) valEl.textContent = bigDisplay;
  if (metaEl) metaEl.textContent = detailText;

  playTableSound('dice');
  recordTableAction(actionText, 'system');
  showToast(toastText);
}

/* Control Delegation & Visibility Manager Modal (Owned by mySeat) */
function openPermissionsModal() {
  const fmt = getFmt();
  const owner = gameState.seats[mySeat];
  document.getElementById('permModalTitle').textContent = `${owner.name} (Seat ${mySeat + 1}) — Temporary Control & Visibility`;

  const delBox = document.getElementById('activeDelegationBox');
  const delLabel = document.getElementById('activeDelegationLabel');
  if (owner.controlledBy !== null && owner.controlledBy !== mySeat) {
    const holder = gameState.seats[owner.controlledBy];
    delBox.style.display = 'flex';
    delLabel.textContent = `Temporary control is currently held by ${holder ? holder.name : ('Seat ' + (owner.controlledBy + 1))}.`;
  } else {
    delBox.style.display = 'none';
  }

  const btnHandAll = document.getElementById('btnToggleTableHandReveal');
  const btnTopAll = document.getElementById('btnToggleTableTopReveal');
  btnHandAll.classList.toggle('active-pill', Boolean(owner.handRevealedToAll));
  btnHandAll.textContent = owner.handRevealedToAll ? '✓ Hand Revealed to All' : 'Reveal My Hand to All Seats';
  btnTopAll.classList.toggle('active-pill', Boolean(owner.playWithTopRevealed));
  btnTopAll.textContent = owner.playWithTopRevealed ? '✓ Top of Library Revealed' : 'Reveal Top of My Library to All';

  const list = document.getElementById('permSeatsList');
  list.innerHTML = '';

  gameState.seats.slice(0, fmt.maxSeats).forEach((other, idx) => {
    if (idx === mySeat) return;
    const canHand = owner.handViewers.includes(idx);
    const canDeck = owner.deckViewers.includes(idx);
    const isTempController = owner.controlledBy === idx;

    const row = document.createElement('div');
    row.className = 'perm-row';
    row.innerHTML = `
      <div>
        <strong>${other.name}</strong> <span style="color:var(--muted); font-size:11px;">(Seat ${idx + 1})</span>
      </div>
      <div class="perm-toggles">
        <button type="button" class="perm-toggle-btn ${isTempController ? 'ctrl-on' : ''}" data-action="tempCtrl">
          ${isTempController ? '✓ Holds Temp Control' : 'Grant Temp Control'}
        </button>
        <button type="button" class="perm-toggle-btn ${canHand ? 'on' : ''}" data-perm="handViewers">
          ${canHand ? '✓ Can See Hand' : 'View Hand Only'}
        </button>
        <button type="button" class="perm-toggle-btn ${canDeck ? 'on' : ''}" data-perm="deckViewers">
          ${canDeck ? '✓ Can See Library' : 'View Library Only'}
        </button>
      </div>
    `;

    row.querySelector('[data-action="tempCtrl"]').addEventListener('click', () => {
      if (owner.controlledBy === idx) {
        returnControlOfSeat(mySeat);
      } else {
        grantTemporaryControlTo(idx);
      }
      openPermissionsModal();
    });

    row.querySelectorAll('.perm-toggle-btn[data-perm]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-perm');
        const arr = owner[key];
        const pos = arr.indexOf(idx);
        if (pos === -1) arr.push(idx);
        else arr.splice(pos, 1);
        openPermissionsModal();
        renderAll();
        broadcastState();
      });
    });

    list.appendChild(row);
  });

  document.getElementById('permModal').style.display = 'flex';
}

/* MTGO / Arena Style Pile Quick-Action Menu */
function openZonePileMenu(x, y, seatIdx, zone) {
  if (isSpectatorMode()) return;
  hidePreview();
  const seat = gameState.seats[seatIdx];
  const hasCtrl = canControlSeat(seatIdx);
  const menu = document.getElementById('ctxMenu');
  const items = [];

  if (zone === 'library') {
    if (hasCtrl) {
      items.push({ label: 'Draw 1 Card', fn: () => drawCard(seatIdx) });
    }
    if (canViewDeck(seatIdx)) {
      items.push({ label: 'Search / View Entire Library', fn: () => openZoneModal(seatIdx, 'library') });
      items.push({ label: 'Look at Top X Cards...', fn: () => lookAtTopXCards(seatIdx, 5) });
      if (hasCtrl) {
        items.push({ label: 'Scry / Surveil Top 3', fn: () => openScrySurveilModal(seatIdx, 3) });
        items.push({ label: 'Scry / Surveil X...', fn: () => lookAtTopXCards(seatIdx, 3, 'scry') });
        items.push({ label: 'Look at Top Card', fn: () => openZoneModal(seatIdx, 'library', 1) });
      }
    } else {
      items.push({ label: '🔒 Library Private (Permission Required)', fn: () => showToast(`${seat.name} has not granted library visibility or control.`) });
    }
    if (hasCtrl) {
      items.push({ sep: true });
      items.push({ label: 'Mill 1 Card', fn: () => millCards(seatIdx, 1) });
      items.push({ label: 'Mill 3 Cards', fn: () => millCards(seatIdx, 3) });
      items.push({ label: 'Exile Top Card (Impulse)', fn: () => exileTopCards(seatIdx, 1) });
      items.push({ sep: true });
      items.push({
        label: seat.playWithTopRevealed ? '✓ Hide Top Card (Courser/Oracle)' : 'Reveal Top Card to Table',
        fn: () => {
          seat.playWithTopRevealed = !seat.playWithTopRevealed;
          renderAll();
          broadcastState();
          recordTableAction(seat.playWithTopRevealed ? `revealed top of ${getTargetSeatPossessive(seatIdx)}library` : `hid top of ${getTargetSeatPossessive(seatIdx)}library`, 'inspect');
        }
      });
      items.push({ label: 'Shuffle Library', fn: () => shuffleLibrary(seatIdx) });
    }
  } else if (zone === 'commandZone') {
    items.push({ label: 'Open Command Zone', fn: () => openZoneModal(seatIdx, 'commandZone') });
    if (hasCtrl && seat.commandZone.length > 0) {
      const cmd = seat.commandZone[0];
      items.push({ label: `Place on Stack: ${cmd.name} (+${seat.cmdTax} tax)`, fn: () => moveCard(seatIdx, 'commandZone', cmd.id, 'battlefield') });
      items.push({ label: `Put ${cmd.name} into Hand`, fn: () => moveCard(seatIdx, 'commandZone', cmd.id, 'hand') });
    }
  } else if (zone === 'sideboard') {
    if (canViewSideboard(seatIdx)) {
      items.push({ label: `Browse Sideboard (${seat.sideboard.length})`, fn: () => openZoneModal(seatIdx, 'sideboard') });
    } else {
      items.push({ label: '🔒 Sideboard Private', fn: () => showToast(`${seat.name}'s sideboard is private.`) });
    }
  } else if (zone === 'graveyard') {
    items.push({ label: `Browse Public Graveyard (${seat.graveyard.length})`, fn: () => openZoneModal(seatIdx, 'graveyard') });
    if (seat.graveyard.length > 0) {
      const topGY = seat.graveyard[seat.graveyard.length - 1];
      items.push({ label: `Inspect Top: ${topGY.name}`, fn: () => openCardZoom(topGY.img) });
      if (hasCtrl) {
        items.push({ label: `Return Top to Hand (${topGY.name})`, fn: () => moveCard(seatIdx, 'graveyard', topGY.id, 'hand') });
        items.push({ label: `Play Top to Field (${topGY.name})`, fn: () => moveCard(seatIdx, 'graveyard', topGY.id, 'battlefield') });
      }
    }
  } else if (zone === 'exile') {
    items.push({ label: `Browse Public Exile (${seat.exile.length})`, fn: () => openZoneModal(seatIdx, 'exile') });
    if (seat.exile.length > 0) {
      const topEx = seat.exile[seat.exile.length - 1];
      items.push({ label: `Inspect Top: ${topEx.name}`, fn: () => openCardZoom(topEx.img) });
      if (hasCtrl) {
        items.push({ label: `Play Top from Exile (${topEx.name})`, fn: () => moveCard(seatIdx, 'exile', topEx.id, 'battlefield') });
        items.push({ label: `Return Top to Hand (${topEx.name})`, fn: () => moveCard(seatIdx, 'exile', topEx.id, 'hand') });
      }
    }
  }

  const titleMap = { library: 'Library', commandZone: 'Command Zone', sideboard: 'Sideboard', graveyard: 'Graveyard', exile: 'Exile' };
  menu.innerHTML = `<div class="ctx-title"><span>${seat.name}: ${titleMap[zone] || zone}${hasCtrl ? '' : ' (View Only)'}</span><span style="cursor:pointer;padding:0 4px;" id="ctxCloseBtn">&times;</span></div>`;
  menu.querySelector('#ctxCloseBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    menu.style.display = 'none';
  });

  items.forEach(it => {
    if (it.sep) {
      const s = document.createElement('div');
      s.className = 'ctx-sep';
      menu.appendChild(s);
      return;
    }
    const row = document.createElement('div');
    row.className = 'ctx-item';
    row.textContent = it.label;
    row.addEventListener('click', () => { menu.style.display = 'none'; it.fn(); });
    menu.appendChild(row);
  });

  menu.style.display = 'block';
  clampContextMenuToViewport(menu, x, y, 8);
}

/* Unified Drop Handler */
// ============================================================================
// 8. Drag & Drop, Touch Drag & Core Tabletop / Hand Rendering
// ============================================================================
function handleCardDropOnTarget(targetEl, seatIdx, fromZone, cardId) {
  if (!targetEl) return;
  if (!assertSeatControl(seatIdx)) return;

  const handEl = targetEl.closest('#handDrawer');
  if (handEl) {
    if (fromZone !== 'hand') {
      moveCard(seatIdx, fromZone, cardId, 'hand');
    }
    return;
  }

  const laneEl = targetEl.closest('.bf-lane, .bf-lane-wrap');
  if (laneEl) {
    const lane = laneEl.classList.contains('bf-lane') ? laneEl : laneEl.querySelector('.bf-lane');
    const targetSeat = parseInt(lane.getAttribute('data-seat'), 10);
    const targetRow = lane.getAttribute('data-row');
    if (targetSeat === seatIdx) {
      if (fromZone === 'battlefield') {
        setCardBoardRow(seatIdx, cardId, targetRow);
      } else {
        moveCard(seatIdx, fromZone, cardId, 'battlefield', targetRow);
      }
    } else {
      showToast('You can only move cards within the seat you currently control.');
    }
    return;
  }

  const zoneTargetEl = targetEl.closest('.zone-pile[data-zone], .pill[data-zone]');
  if (zoneTargetEl) {
    const targetSeat = parseInt(zoneTargetEl.getAttribute('data-seat'), 10);
    const targetZone = zoneTargetEl.getAttribute('data-zone');
    if (targetSeat === seatIdx && targetZone && targetZone !== fromZone) {
      if (targetZone === 'library') {
        moveCard(seatIdx, fromZone, cardId, 'libraryTop');
      } else {
        moveCard(seatIdx, fromZone, cardId, targetZone);
      }
    }
  }
}

/* Touch Drag-and-Drop Engine for Mobile */
function clearDropHighlights() {
  document.querySelectorAll('.drop-active, .drag-over').forEach(el => {
    el.classList.remove('drop-active', 'drag-over');
  });
}

function highlightDropUnderPoint(x, y) {
  clearDropHighlights();
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const zoneTarget = el.closest('.bf-lane, #handDrawer, .zone-pile[data-zone], .pill[data-zone]');
  if (zoneTarget) zoneTarget.classList.add('drop-active');
  return zoneTarget;
}

function initTouchDrag(card, seatIdx, zone, cardEl) {
  const hasCtrl = canControlSeat(seatIdx);

  cardEl.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    hidePreview();
    const t = e.touches[0];
    touchDrag.active = true;
    touchDrag.moved = false;
    touchDrag.startX = t.clientX;
    touchDrag.startY = t.clientY;
    touchDrag.seatIdx = seatIdx;
    touchDrag.zone = zone;
    touchDrag.cardId = card.id;
    touchDrag.cardObj = card;
    touchDrag.sourceEl = cardEl;

    clearTimeout(touchDrag.longPressTimer);
    touchDrag.longPressTimer = setTimeout(() => {
      if (touchDrag.active && !touchDrag.moved) {
        touchDrag.active = false;
        openContextMenu(t.clientX, t.clientY, seatIdx, zone, card);
      }
    }, 450);
  }, { passive: true });

  cardEl.addEventListener('touchmove', (e) => {
    if (!touchDrag.active || e.touches.length !== 1) return;
    if (!hasCtrl) return;
    const t = e.touches[0];
    const dx = t.clientX - touchDrag.startX;
    const dy = t.clientY - touchDrag.startY;
    if (!touchDrag.moved && Math.hypot(dx, dy) > 10) {
      touchDrag.moved = true;
      clearTimeout(touchDrag.longPressTimer);
      cardEl.classList.add('dragging-source');
      const ghost = document.getElementById('dragGhost');
      document.getElementById('dragGhostImg').src = card.img;
      ghost.style.display = 'block';
    }
    if (touchDrag.moved) {
      e.preventDefault();
      const ghost = document.getElementById('dragGhost');
      ghost.style.left = t.clientX + 'px';
      ghost.style.top = t.clientY + 'px';
      highlightDropUnderPoint(t.clientX, t.clientY);
    }
  }, { passive: false });

  cardEl.addEventListener('touchend', (e) => {
    clearTimeout(touchDrag.longPressTimer);
    if (!touchDrag.active) return;
    const wasMoved = touchDrag.moved;
    touchDrag.active = false;
    touchDrag.moved = false;
    if (touchDrag.sourceEl) touchDrag.sourceEl.classList.remove('dragging-source');
    document.getElementById('dragGhost').style.display = 'none';
    clearDropHighlights();

    if (wasMoved && hasCtrl && e.changedTouches && e.changedTouches.length) {
      e.preventDefault();
      const t = e.changedTouches[0];
      const targetEl = document.elementFromPoint(t.clientX, t.clientY);
      handleCardDropOnTarget(targetEl, seatIdx, zone, card.id);
    }
  });

  cardEl.addEventListener('touchcancel', () => {
    clearTimeout(touchDrag.longPressTimer);
    touchDrag.active = false;
    touchDrag.moved = false;
    if (touchDrag.sourceEl) touchDrag.sourceEl.classList.remove('dragging-source');
    document.getElementById('dragGhost').style.display = 'none';
    clearDropHighlights();
  });
}

/* Rendering */
function renderAll() {
  hidePreview();
  pruneInvalidCombatEntries();
  pruneInvalidAttachmentsAndTargets();
  derivedBoardState = evaluateDerivedBoard(gameState);
  updateControlAlertBar();
  updateFocusButtons();
  updateUndoButton();
  updateSoundToggleUi();
  updateLayersButtonUi();
  renderCombatBanner();
  renderPod();
  renderStackPanel();
  renderTriggerQueuePanel();
  renderPhaseBar();
  renderHand();
  if (mtgoSidebarOpen && lastInspectedCard && lastInspectedCard.cardObj) {
    updateDockedInspector(lastInspectedCard.src, lastInspectedCard.cardObj, lastInspectedCard.seatIdx);
  }
  requestAnimationFrame(renderTableArrows);
}

function getBattlefieldCardStackKey(card, seatIdx, hasAttachedChildren = false) {
  if (hasAttachedChildren || card.attachedTo || card.faceDown || card.transformed || card.noUntap || card.ptMod || (card.damage || 0) > 0) {
    return `solo:${card.id}`;
  }
  const nameKey = String(card.name || '').trim().toLowerCase();
  const tappedKey = card.tapped ? '1' : '0';
  const counterEntries = getCardCounterEntries(card).map(e => `${e.key}:${e.count}`).join(',');
  const atk = gameState.combat && gameState.combat.attackers && gameState.combat.attackers[card.id];
  const blk = gameState.combat && gameState.combat.blockers && gameState.combat.blockers[card.id];
  const isPending = combatUiState.pendingAttackerCardId === card.id || combatUiState.pendingBlockerCardId === card.id;
  const isPwTargeted = Object.values((gameState.combat && gameState.combat.attackers) || {}).some(a => a.targetType === 'planeswalker' && a.targetCardId === card.id);
  const combatKey = isPending
    ? `pending:${card.id}`
    : (atk ? `atk:${atk.targetType}:${atk.targetSeat}:${atk.targetCardId || ''}`
      : (blk ? `blk:${blk.attackerCardId}` : (isPwTargeted ? `pw:${card.id}` : 'none')));
  return `${nameKey}|${tappedKey}|${counterEntries}|${combatKey}`;
}

function renderGroupedLaneCards(laneEl, cards, seatIdx, attachedByHostMap = null) {
  if (!laneEl || !Array.isArray(cards) || !cards.length) return;

  // Exclude cards currently attached to a host on this seat (they render tucked behind their host!)
  const visibleCards = cards.filter(c => !(c.attachedTo && attachedByHostMap && attachedByHostMap.has(c.attachedTo)));
  if (!visibleCards.length) return;

  // Preserve first-seen name order so same-name tapped/untapped stacks stay adjacent
  const nameOrder = [];
  const nameBuckets = new Map();
  visibleCards.forEach(card => {
    const nameKey = String(card.name || '').trim().toLowerCase();
    if (!nameBuckets.has(nameKey)) {
      nameBuckets.set(nameKey, []);
      nameOrder.push(nameKey);
    }
    nameBuckets.get(nameKey).push(card);
  });

  const groups = [];
  nameOrder.forEach(nameKey => {
    const bucket = nameBuckets.get(nameKey);
    const subOrder = [];
    const subMap = new Map();
    bucket.forEach(card => {
      const hasKids = Boolean(attachedByHostMap && attachedByHostMap.has(card.id) && attachedByHostMap.get(card.id).length > 0);
      const sk = getBattlefieldCardStackKey(card, seatIdx, hasKids);
      if (!subMap.has(sk)) {
        subMap.set(sk, []);
        subOrder.push(sk);
      }
      subMap.get(sk).push(card);
    });
    subOrder.forEach(sk => groups.push(subMap.get(sk)));
  });

  const MAX_VISIBLE_BEHIND = 6;
  groups.forEach(group => {
    const hostCard = group[0];
    const attachedKids = (attachedByHostMap && attachedByHostMap.get(hostCard.id)) || [];

    if (group.length === 1 && attachedKids.length > 0) {
      const attachWrap = document.createElement('div');
      attachWrap.className = 'card-attach-group';
      attachWrap.style.setProperty('--attach-count', String(Math.min(attachedKids.length, 4)));
      attachedKids.slice(0, 4).forEach((kid, kIdx) => {
        const kidEl = createCardEl(kid, seatIdx, 'battlefield', true, { stackGroup: [kid] });
        kidEl.classList.add('attach-child');
        kidEl.style.setProperty('--attach-idx', String(kIdx));
        kidEl.style.zIndex = String(10 + kIdx);
        attachWrap.appendChild(kidEl);
      });
      const hostEl = createCardEl(hostCard, seatIdx, 'battlefield', true, { stackGroup: group });
      hostEl.classList.add('attach-host');
      attachWrap.appendChild(hostEl);
      laneEl.appendChild(attachWrap);
      return;
    }

    if (group.length === 1) {
      const cardEl = createCardEl(group[0], seatIdx, 'battlefield', true, { stackGroup: group });
      laneEl.appendChild(cardEl);
      return;
    }

    const stackEl = document.createElement('div');
    const visibleBehind = Math.min(group.length - 1, MAX_VISIBLE_BEHIND);
    stackEl.className = 'card-stack' + (group[0].tapped ? ' is-tapped-stack' : '');
    stackEl.style.setProperty('--stack-extra', String(visibleBehind));

    // Front card (index 0) shows fully with ×N badge
    const frontEl = createCardEl(group[0], seatIdx, 'battlefield', true, {
      stackGroup: group,
      stackCount: group.length
    });
    frontEl.classList.add('stack-front');
    stackEl.appendChild(frontEl);

    // Additional copies stacked slightly to the right behind the front card
    for (let i = 1; i <= visibleBehind; i++) {
      const behindCard = group[i];
      const behindEl = createCardEl(behindCard, seatIdx, 'battlefield', true, {
        stackGroup: group
      });
      behindEl.classList.add('stack-member-behind');
      behindEl.style.setProperty('--stack-idx', String(i));
      behindEl.style.zIndex = String(20 - i);
      stackEl.appendChild(behindEl);
    }

    laneEl.appendChild(stackEl);
  });
}

function renderPod() {
  const fmt = getFmt();
  const grid = document.getElementById('podGrid');
  if (!grid) return;
  const effectiveFocus = roomMode === 'FISHBOWL' ? 0 : focusedSeat;
  const primaryIdx = getPrimarySeatIdx();
  const use1v1Mtgo = effectiveFocus === null && fmt.maxSeats === 2;
  const use4PodMtgo = effectiveFocus === null && fmt.maxSeats > 2 && edhLayoutMode === 'mtgo' && !isSpectatorMode();

  grid.classList.toggle('focus-mode', effectiveFocus !== null);
  grid.classList.toggle('pod-1v1', use1v1Mtgo);
  grid.classList.toggle('pod-1v1-mtgo', use1v1Mtgo);
  grid.classList.toggle('pod-4', effectiveFocus === null && fmt.maxSeats > 2 && !use4PodMtgo);
  grid.classList.toggle('pod-4-mtgo', use4PodMtgo);
  grid.innerHTML = '';

  const allAttackers = (gameState.combat && gameState.combat.attackers) || {};

  // Determine MTGO display order:
  // - Focus / Fishbowl: only the focused seat
  // - 1v1: Opponent full-width on top, Primary seat full-width on bottom
  // - 4-Pod MTGO: 3 opponents across the top in clockwise turn order, Primary seat full-width on bottom
  // - 4-Pod Grid / Spectator: classic 0..3 order
  let renderOrder = [];
  if (effectiveFocus !== null) {
    renderOrder = [effectiveFocus];
  } else if (use1v1Mtgo) {
    const oppIdx = (primaryIdx + 1) % 2;
    renderOrder = [oppIdx, primaryIdx];
  } else if (use4PodMtgo) {
    renderOrder = [
      (primaryIdx + 1) % fmt.maxSeats,
      (primaryIdx + 2) % fmt.maxSeats,
      (primaryIdx + 3) % fmt.maxSeats,
      primaryIdx
    ];
  } else {
    for (let i = 0; i < fmt.maxSeats; i++) renderOrder.push(i);
  }

  renderOrder.forEach((idx) => {
    const seat = gameState.seats[idx];
    if (!seat) return;
    seat.library = Array.isArray(seat.library) ? seat.library : [];
    seat.hand = Array.isArray(seat.hand) ? seat.hand : [];
    seat.battlefield = Array.isArray(seat.battlefield) ? seat.battlefield : [];
    seat.graveyard = Array.isArray(seat.graveyard) ? seat.graveyard : [];
    seat.exile = Array.isArray(seat.exile) ? seat.exile : [];
    seat.commandZone = Array.isArray(seat.commandZone) ? seat.commandZone : [];
    seat.sideboard = Array.isArray(seat.sideboard) ? seat.sideboard : [];
    seat.playerCounters = normalizePlayerCounters(seat.playerCounters);

    const isFocused = effectiveFocus === idx;
    const isPrimarySeat = (use1v1Mtgo || use4PodMtgo) && idx === primaryIdx;
    const isOpponentTop1v1 = use1v1Mtgo && idx !== primaryIdx;
    const isOpponentMini4 = use4PodMtgo && idx !== primaryIdx;
    const hasCtrl = canControlSeat(idx);
    const controllerIdx = getEffectiveController(idx);
    const controllerName = gameState.seats[controllerIdx] ? gameState.seats[controllerIdx].name : ('S' + (controllerIdx + 1));

    const isMine = isMultiplayerLockedMode() && idx === mySeat;
    const isTempControlledByMe = isMultiplayerLockedMode() && idx !== mySeat && seat.controlledBy === mySeat;
    const isMySeatDelegatedOut = isMine && seat.controlledBy !== null && seat.controlledBy !== mySeat;

    const isAttackTargetCandidate = (combatUiState.mode === 'attack-target' && combatUiState.pendingAttackerSeatIdx !== idx)
      || combatUiState.mode === 'manual-target';
    const incomingToSeat = getIncomingAttackersForSeat(idx);
    const directPlayerAttacks = Object.values(allAttackers).filter(a => a.targetType === 'player' && a.targetSeat === idx).length;
    const isYieldedSeat = gameState.priority && Array.isArray(gameState.priority.yieldedSeats) && gameState.priority.yieldedSeats.includes(idx);

    const el = document.createElement('div');
    el.className = 'seat'
      + (turnSeat === idx ? ' active-turn' : '')
      + (isFocused ? ' focused-seat' : '')
      + (isPrimarySeat ? ' is-primary-seat' : '')
      + (use1v1Mtgo && isPrimarySeat ? ' is-primary-1v1' : '')
      + (isOpponentTop1v1 ? ' is-opponent-top' : '')
      + (isOpponentMini4 ? ' is-opponent-mini' : '')
      + (isTempControlledByMe ? ' controlled-temp' : '')
      + (!hasCtrl ? ' seat-locked' : '')
      + (isAttackTargetCandidate ? ' is-attack-target-candidate' : '')
      + (incomingToSeat.length > 0 ? ' is-under-attack' : '');

    const focusBtnHtml = roomMode === 'FISHBOWL'
      ? ''
      : `<span class="pill focus-btn ${isFocused ? 'active' : ''}" data-seat="${idx}" title="Expand or exit single-player board view">
           ${isFocused ? (fmt.maxSeats === 2 ? '&#8617; 1v1' : '&#8617; All 4') : '&#9974; Focus'}
         </span>`;

    const rollTagHtml = (isMultiplayerLockedMode() && seat.seatingRoll)
      ? `<span style="font-size:10px; color:#fde047;" title="Seating High Roll">&#127922;${seat.seatingRoll}</span>`
      : '';

    let statusBadgeHtml = '';
    if (isMultiplayerLockedMode()) {
      if (isMine && !isMySeatDelegatedOut) {
        statusBadgeHtml = `<span class="badge">YOU</span>`;
      } else if (isMySeatDelegatedOut) {
        statusBadgeHtml = `<span class="badge delegated">CTRL &rarr; ${controllerName}</span>`;
      } else if (isTempControlledByMe) {
        statusBadgeHtml = `<span class="badge perm">TEMP CONTROL</span>`;
      } else if (seat.controlledBy !== null) {
        statusBadgeHtml = `<span class="badge lock">&#128274; ${controllerName}</span>`;
      } else {
        statusBadgeHtml = `<span class="badge lock">&#128274;</span>`;
      }
    }

    let actionPillHtml = '';
    if (isMultiplayerLockedMode()) {
      if (isTempControlledByMe) {
        actionPillHtml = `<span class="pill return-btn" data-return-seat="${idx}" title="Return temporary control back to ${seat.name}">Return Control</span>`;
      } else if (isMine) {
        actionPillHtml = `<span class="pill perm-btn" data-seat="${idx}" title="Grant temporary control or visibility of your seat to another player">Control / Share</span>`;
      }
    }

    // Inline player counters chips (Poison, Energy, Experience, Rad, Storm, Monarch, Initiative, Custom)
    const counterChipsParts = [];
    PLAYER_COUNTER_DEFS.forEach(def => {
      const val = seat.playerCounters[def.key] || 0;
      if (val > 0) {
        const lethalCls = (def.lethalAt && val >= def.lethalAt) ? ' is-lethal' : '';
        counterChipsParts.push(`<span class="player-counter-pill ${def.cls}${lethalCls} open-player-counters" data-seat="${idx}" title="${def.label}: ${val}">${def.icon} ${val}</span>`);
      }
    });
    const builtInKeys = PLAYER_COUNTER_DEFS.map(d => d.key);
    Object.entries(seat.playerCounters).forEach(([k, val]) => {
      if (!builtInKeys.includes(k) && val > 0) {
        counterChipsParts.push(`<span class="player-counter-pill open-player-counters" data-seat="${idx}" title="${escapeHtmlStr(k)}: ${val}">${escapeHtmlStr(k)}: ${val}</span>`);
      }
    });
    if (seat.monarch) {
      counterChipsParts.push(`<span class="player-counter-pill pc-monarch open-player-counters" data-seat="${idx}" title="The Monarch">&#128081; Monarch</span>`);
    }
    if (seat.initiative) {
      counterChipsParts.push(`<span class="player-counter-pill pc-initiative open-player-counters" data-seat="${idx}" title="The Initiative">&#127963; Initiative</span>`);
    }
    const countersInlineHtml = `
      <div class="seat-counters-inline">
        ${counterChipsParts.join('')}
        <button type="button" class="pill open-player-counters" data-seat="${idx}" title="Manage Poison, Energy, Experience, Rad, Storm &amp; custom counters">&#9889; Ctr</button>
      </div>
    `;

    const attackTargetBadgeHtml = directPlayerAttacks > 0
      ? `<span class="badge lock" title="Attackers targeting ${escapeHtmlStr(seat.name)}">&#127919; Attacked (${directPlayerAttacks})</span>`
      : '';

    const topCmd = seat.commandZone.length ? seat.commandZone[seat.commandZone.length - 1] : null;
    const topLib = seat.library.length ? seat.library[seat.library.length - 1] : null;
    const topGY = seat.graveyard.length ? seat.graveyard[seat.graveyard.length - 1] : null;
    const topExile = seat.exile.length ? seat.exile[seat.exile.length - 1] : null;

    const sbViewable = canViewSideboard(idx);
    const secondHeaderPillHtml = fmt.hasCommander
      ? `<span class="pill cmd-pill zone-open" data-seat="${idx}" data-zone="commandZone">Tax: +${seat.cmdTax}</span>`
      : `<span class="pill sb-pill zone-open" data-seat="${idx}" data-zone="sideboard">SB: ${(seat.sideboard || []).length}${sbViewable ? '' : ' &#128274;'}</span>`;

    const topDockPileHtml = fmt.hasCommander
      ? `<div class="zone-pile cmd-pile" data-seat="${idx}" data-zone="commandZone">
           ${topCmd ? `<img class="zone-pile-bg" src="${topCmd.img}" alt="" style="opacity:0.75;" />` : ''}
           <div class="zone-pile-info">
             <span class="zone-pile-title">Cmd (+${seat.cmdTax})</span>
             <span class="zone-pile-count">${seat.commandZone.length}</span>
           </div>
         </div>`
      : `<div class="zone-pile sb-pile" data-seat="${idx}" data-zone="sideboard">
           <div class="zone-pile-info">
             <span class="zone-pile-title">${sbViewable ? 'Sideboard' : 'Sideboard &#128274;'}</span>
             <span class="zone-pile-count">${(seat.sideboard || []).length}</span>
           </div>
         </div>`;

    const isAttackModeHere = (combatUiState.mode === 'attack-select' || combatUiState.mode === 'attack-target') && combatUiState.seatIdx === idx;
    const isBlockModeHere = (combatUiState.mode === 'block-select' || combatUiState.mode === 'block-assign') && combatUiState.seatIdx === idx;
    const creatureToolsHtml = hasCtrl ? `
      <div class="bf-lane-header-tools">
        <button type="button" class="lane-combat-btn is-attack-btn ${isAttackModeHere ? 'is-active' : ''}" data-seat="${idx}" title="Click to toggle Attack Mode, then click creatures to declare attackers">&#9876;&#65039; ${isAttackModeHere ? 'Attacking...' : 'Attack'}</button>
        ${incomingToSeat.length > 0 ? `<button type="button" class="lane-combat-btn is-block-btn ${isBlockModeHere ? 'is-active' : ''}" data-seat="${idx}" title="Click to toggle Block Mode, then click your creatures to block incoming attackers">&#128737;&#65039; ${isBlockModeHere ? 'Blocking...' : `Block (${incomingToSeat.length})`}</button>` : ''}
      </div>
    ` : '';

    el.innerHTML = `
      <div class="seat-header" data-seat-header="${idx}">
        <div class="seat-name">
          <span>S${idx + 1}: ${seat.name}</span>
          ${rollTagHtml}
          ${statusBadgeHtml}
          ${turnSeat === idx ? '<span class="badge live">TURN</span>' : ''}
          ${isYieldedSeat ? '<span class="badge cali" title="Yielded until end of turn (F6)">F6</span>' : ''}
          ${attackTargetBadgeHtml}
          ${focusBtnHtml}
          ${actionPillHtml}
        </div>
        <div class="life-ctrl">
          <button type="button" class="life-btn life-step5 life-dec5" ${hasCtrl ? '' : 'disabled'} title="Subtract 5 life">-5</button>
          <button type="button" class="life-btn life-dec" ${hasCtrl ? '' : 'disabled'}>-</button>
          <span class="life-val" title="${hasCtrl ? 'Click to set exact life total' : ''}">${seat.life}</span>
          <button type="button" class="life-btn life-inc" ${hasCtrl ? '' : 'disabled'}>+</button>
          <button type="button" class="life-btn life-step5 life-inc5" ${hasCtrl ? '' : 'disabled'} title="Add 5 life">+5</button>
        </div>
        ${countersInlineHtml}
        <div class="zone-pills">
          <span class="pill zone-open" data-seat="${idx}" data-zone="hand">Hand: ${seat.hand.length}${canViewHand(idx) ? '' : ' &#128274;'}</span>
          ${secondHeaderPillHtml}
        </div>
      </div>

      <div class="seat-board-body">
        <div class="battlefield-structured">
          <div class="bf-lane-wrap">
            <button type="button" class="scroll-nav-btn left lane-scroll-left" aria-label="Scroll Creatures Left">&lsaquo;</button>
            <div class="bf-lane" data-row="creatures" data-seat="${idx}">
              <span class="bf-lane-label">Front &bull; Creatures</span>
              ${creatureToolsHtml}
            </div>
            <button type="button" class="scroll-nav-btn right lane-scroll-right" aria-label="Scroll Creatures Right">&rsaquo;</button>
          </div>
          <div class="bf-lane-wrap">
            <button type="button" class="scroll-nav-btn left lane-scroll-left" aria-label="Scroll Misc Left">&lsaquo;</button>
            <div class="bf-lane" data-row="misc" data-seat="${idx}">
              <span class="bf-lane-label">Misc &bull; Artifacts / Enchantments / Walkers</span>
            </div>
            <button type="button" class="scroll-nav-btn right lane-scroll-right" aria-label="Scroll Misc Right">&rsaquo;</button>
          </div>
          <div class="bf-lane-wrap">
            <button type="button" class="scroll-nav-btn left lane-scroll-left" aria-label="Scroll Lands Left">&lsaquo;</button>
            <div class="bf-lane" data-row="lands" data-seat="${idx}">
              <span class="bf-lane-label">Bottom &bull; Lands</span>
            </div>
            <button type="button" class="scroll-nav-btn right lane-scroll-right" aria-label="Scroll Lands Right">&rsaquo;</button>
          </div>
        </div>

        <!-- On-Field Interactive Zone Stack Dock -->
        <div class="field-zone-dock">
          ${topDockPileHtml}

          <div class="zone-pile lib-pile ${seat.playWithTopRevealed ? 'reveal-top' : ''}" data-seat="${idx}" data-zone="library" title="${hasCtrl ? 'Click to Draw 1 • Right-click for Library Menu' : 'Right-click for Library options'}">
            ${seat.playWithTopRevealed && topLib
              ? `<img class="zone-pile-bg" src="${topLib.img}" alt="" />`
              : `<div class="lib-card-back"></div>`}
            <div class="zone-pile-info">
              <span class="zone-pile-title">${seat.playWithTopRevealed ? 'Library (Top)' : (canViewDeck(idx) ? 'Library' : 'Library &#128274;')}</span>
              <span class="zone-pile-count">${seat.library.length}</span>
            </div>
          </div>

          <div class="zone-pile gy-pile" data-seat="${idx}" data-zone="graveyard">
            ${topGY ? `<img class="zone-pile-bg" src="${topGY.img}" alt="" style="opacity:0.65;" />` : ''}
            <div class="zone-pile-info">
              <span class="zone-pile-title">Graveyard</span>
              <span class="zone-pile-count">${seat.graveyard.length}</span>
            </div>
          </div>

          <div class="zone-pile exile-pile" data-seat="${idx}" data-zone="exile">
            ${topExile ? `<img class="zone-pile-bg" src="${topExile.img}" alt="" style="opacity:0.65;" />` : ''}
            <div class="zone-pile-info">
              <span class="zone-pile-title">Exile</span>
              <span class="zone-pile-count">${seat.exile.length}</span>
            </div>
          </div>
        </div>
      </div>
    `;

    // Allow clicking glowing seat header to assign attack target OR manual target arrow
    if (isAttackTargetCandidate) {
      const headerEl = el.querySelector('.seat-header');
      if (headerEl) {
        headerEl.addEventListener('click', (e) => {
          if (e.target.closest('button, .pill')) return;
          e.stopPropagation();
          if (combatUiState.mode === 'manual-target') {
            addManualTargetArrow('player', idx, null, seat.name);
          } else {
            assignPendingAttackersToTarget('player', idx, null, seat.name);
          }
        });
      }
    }

    const atkModeBtn = el.querySelector('.is-attack-btn');
    if (atkModeBtn) {
      atkModeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleAttackMode(idx);
      });
    }
    const blkModeBtn = el.querySelector('.is-block-btn');
    if (blkModeBtn) {
      blkModeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleBlockMode(idx);
      });
    }
    el.querySelectorAll('.open-player-counters').forEach(ctrEl => {
      ctrEl.addEventListener('click', (e) => {
        e.stopPropagation();
        openPlayerCountersModal(idx);
      });
    });

    const fBtn = el.querySelector('.focus-btn');
    if (fBtn) {
      fBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleSeatFocus(idx);
      });
    }
    const permBtn = el.querySelector('.perm-btn');
    if (permBtn) {
      permBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openPermissionsModal();
      });
    }
    const returnBtn = el.querySelector('.return-btn');
    if (returnBtn) {
      returnBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        returnControlOfSeat(idx);
      });
    }
    el.querySelector('.life-dec5').addEventListener('click', () => adjustLife(idx, -5));
    el.querySelector('.life-dec').addEventListener('click', () => adjustLife(idx, -1));
    el.querySelector('.life-inc').addEventListener('click', () => adjustLife(idx, 1));
    el.querySelector('.life-inc5').addEventListener('click', () => adjustLife(idx, 5));
    const lifeValEl = el.querySelector('.life-val');
    if (lifeValEl && hasCtrl) {
      lifeValEl.addEventListener('click', (e) => {
        e.stopPropagation();
        openLifeEditModal(idx);
      });
    }

    el.querySelectorAll('.zone-open').forEach(p => {
      const zName = p.getAttribute('data-zone');
      p.addEventListener('click', () => {
        if (isSpectatorMode()) {
          if (zName === 'commandZone') openZoneModal(idx, zName);
          return;
        }
        if (zName === 'hand') {
          switchViewingSeat(idx);
        } else {
          openZoneModal(idx, zName);
        }
      });
      p.addEventListener('dragover', (e) => {
        if (!hasCtrl) return;
        e.preventDefault();
        p.classList.add('drop-active');
      });
      p.addEventListener('dragleave', () => p.classList.remove('drop-active'));
      p.addEventListener('drop', (e) => {
        e.preventDefault();
        p.classList.remove('drop-active');
        if (!draggedCardInfo) return;
        handleCardDropOnTarget(p, draggedCardInfo.seatIdx, draggedCardInfo.zone, draggedCardInfo.cardId);
        draggedCardInfo = null;
      });
    });

    el.querySelectorAll('.zone-pile').forEach(pile => {
      const zName = pile.getAttribute('data-zone');
      let pilePressTimer = null;
      let pileLongPressed = false;

      pile.addEventListener('click', (e) => {
        e.stopPropagation();
        if (pileLongPressed) {
          pileLongPressed = false;
          return;
        }
        if (isSpectatorMode()) {
          if (zName === 'graveyard' || zName === 'exile' || zName === 'commandZone') {
            openZoneModal(idx, zName);
          }
          return;
        }
        if (zName === 'library') {
          if (!assertSeatControl(idx)) return;
          if (!seat.library.length) {
            showToast(`${seat.name}'s library is empty.`);
            return;
          }
          drawCard(idx, { source: 'library-pile', action: 'drawCard', zone: 'hand', seatIdx: idx });
          return;
        }
        if (zName === 'sideboard' && !canViewSideboard(idx)) {
          showToast(`\uD83D\uDD12 ${seat.name}'s sideboard is private.`);
          return;
        }
        openZoneModal(idx, zName);
      });

      pile.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isSpectatorMode()) return;
        openZonePileMenu(e.clientX, e.clientY, idx, zName);
      });

      pile.addEventListener('touchstart', (e) => {
        if (isSpectatorMode() || e.touches.length !== 1) return;
        const t = e.touches[0];
        pileLongPressed = false;
        clearTimeout(pilePressTimer);
        pilePressTimer = setTimeout(() => {
          pileLongPressed = true;
          openZonePileMenu(t.clientX, t.clientY, idx, zName);
        }, 420);
      }, { passive: true });
      pile.addEventListener('touchend', () => clearTimeout(pilePressTimer));
      pile.addEventListener('touchmove', () => clearTimeout(pilePressTimer));

      pile.addEventListener('dragover', (e) => {
        if (!hasCtrl) return;
        e.preventDefault();
        pile.classList.add('drop-active');
      });
      pile.addEventListener('dragleave', () => pile.classList.remove('drop-active'));
      pile.addEventListener('drop', (e) => {
        e.preventDefault();
        pile.classList.remove('drop-active');
        if (!draggedCardInfo) return;
        handleCardDropOnTarget(pile, draggedCardInfo.seatIdx, draggedCardInfo.zone, draggedCardInfo.cardId);
        draggedCardInfo = null;
      });
    });

    el.querySelectorAll('.bf-lane-wrap').forEach(wrap => {
      const lane = wrap.querySelector('.bf-lane');
      const leftBtn = wrap.querySelector('.lane-scroll-left');
      const rightBtn = wrap.querySelector('.lane-scroll-right');
      bindScrollButton(leftBtn, lane, -1);
      bindScrollButton(rightBtn, lane, 1);

      lane.addEventListener('dragover', (e) => {
        if (!hasCtrl) return;
        e.preventDefault();
        lane.classList.add('drag-over');
      });
      lane.addEventListener('dragleave', () => lane.classList.remove('drag-over'));
      lane.addEventListener('drop', (e) => {
        e.preventDefault();
        lane.classList.remove('drag-over');
        if (!draggedCardInfo) return;
        handleCardDropOnTarget(lane, draggedCardInfo.seatIdx, draggedCardInfo.zone, draggedCardInfo.cardId);
        draggedCardInfo = null;
      });
    });

    grid.appendChild(el);

    const creatureLane = el.querySelector('.bf-lane[data-row="creatures"]');
    const miscLane = el.querySelector('.bf-lane[data-row="misc"]');
    const landLane = el.querySelector('.bf-lane[data-row="lands"]');

    // Build map of hostCardId -> attached child cards on this seat's battlefield
    const seatCardIds = new Set(seat.battlefield.map(c => c.id));
    const attachedByHost = new Map();
    seat.battlefield.forEach(c => {
      if (c.attachedTo && seatCardIds.has(c.attachedTo) && c.attachedTo !== c.id) {
        if (!attachedByHost.has(c.attachedTo)) attachedByHost.set(c.attachedTo, []);
        attachedByHost.get(c.attachedTo).push(c);
      }
    });

    const creatureCards = [];
    const miscCards = [];
    const landCards = [];

    seat.battlefield.forEach(card => {
      const row = card.row || classifyBoardRow(card.typeLine, card.name, card.meta);
      if (row === 'creatures') creatureCards.push(card);
      else if (row === 'lands') landCards.push(card);
      else miscCards.push(card);
    });

    renderGroupedLaneCards(creatureLane, creatureCards, idx, attachedByHost);
    renderGroupedLaneCards(miscLane, miscCards, idx, attachedByHost);
    renderGroupedLaneCards(landLane, landCards, idx, attachedByHost);
  });
  updateTablePanOverlayState();
}

function renderFloatingMana(seat, controllable) {
  const panel = document.getElementById('floatingManaPanel');
  if (!panel || !seat) return;
  seat.manaPool = normalizeManaPool(seat.manaPool);
  let total = 0;

  MANA_TYPES.forEach(type => {
    const val = seat.manaPool[type] || 0;
    total += val;
    const chip = panel.querySelector(`.mana-chip[data-mana="${type}"]`);
    if (!chip) return;
    chip.classList.toggle('has-mana', val > 0);
    const countEl = chip.querySelector(`[data-mana-count="${type}"]`);
    if (countEl) countEl.textContent = String(val);
    const decBtn = chip.querySelector('.mana-dec');
    const incBtn = chip.querySelector('.mana-inc');
    const symBtn = chip.querySelector('.mana-symbol-btn');
    if (decBtn) decBtn.disabled = !controllable || val <= 0;
    if (incBtn) incBtn.disabled = !controllable;
    if (symBtn) symBtn.disabled = !controllable;
  });

  const totalEl = document.getElementById('floatingManaTotal');
  if (totalEl) totalEl.textContent = String(total);
  const clearBtn = document.getElementById('btnClearManaPool');
  if (clearBtn) clearBtn.disabled = !controllable || total === 0;
}

function renderHand() {
  const seat = gameState.seats[activeSeat];
  if (!seat) return;
  seat.hand = Array.isArray(seat.hand) ? seat.hand : [];
  seat.library = Array.isArray(seat.library) ? seat.library : [];
  seat.handViewers = Array.isArray(seat.handViewers) ? seat.handViewers : [];
  seat.deckViewers = Array.isArray(seat.deckViewers) ? seat.deckViewers : [];
  seat.manaPool = normalizeManaPool(seat.manaPool);
  const visible = canViewHand(activeSeat);
  const controllable = canControlSeat(activeSeat);
  renderFloatingMana(seat, controllable);

  document.getElementById('handOwnerLabel').textContent = seat.name + ' Hand';
  document.getElementById('handCountLabel').textContent = '(' + seat.hand.length + ')';

  const privBadge = document.getElementById('handPrivacyBadge');
  if (isMultiplayerLockedMode()) {
    privBadge.style.display = 'inline-block';
    if (activeSeat === mySeat && controllable) {
      privBadge.className = seat.handRevealedToAll || seat.handViewers.length ? 'badge perm' : 'badge';
      privBadge.textContent = seat.handRevealedToAll
        ? 'Revealed to Table'
        : (seat.handViewers.length ? `Shared (${seat.handViewers.length})` : 'Private (Yours)');
    } else if (activeSeat !== mySeat && controllable) {
      privBadge.className = 'badge perm';
      privBadge.textContent = 'Temp Control';
    } else if (visible) {
      privBadge.className = 'badge perm';
      privBadge.textContent = 'Revealed to You';
    } else {
      privBadge.className = 'badge lock';
      privBadge.textContent = '🔒 Hidden';
    }
  } else {
    privBadge.style.display = 'none';
  }

  ['btnShuffleHand', 'btnMillTopHand', 'btnMulliganHand'].forEach(id => {
    const b = document.getElementById(id);
    if (b) b.disabled = !controllable;
  });
  const randDiscBtn = document.getElementById('btnRandomDiscardHand');
  if (randDiscBtn) randDiscBtn.disabled = !controllable || seat.hand.length === 0;
  const searchBtn = document.getElementById('btnSearchLibHand');
  if (searchBtn) searchBtn.disabled = !canViewDeck(activeSeat);

  const revealHandBtn = document.getElementById('btnRevealMyHandAll');
  if (revealHandBtn && isMultiplayerLockedMode()) {
    const mine = gameState.seats[mySeat];
    revealHandBtn.classList.toggle('active-pill', Boolean(mine.handRevealedToAll));
    revealHandBtn.textContent = mine.handRevealedToAll ? '✓ Hand Revealed' : 'Reveal Hand';
  }

  const container = document.getElementById('handCards');
  container.innerHTML = '';

  if (!visible) {
    for (let i = 0; i < seat.hand.length; i++) {
      const back = document.createElement('div');
      back.className = 'card hidden-card';
      back.innerHTML = '<span class="hidden-card-emblem">HIDDEN</span>';
      back.addEventListener('click', () => {
        showToast(`🔒 ${seat.name}'s hand is private until they reveal it or grant control.`);
      });
      container.appendChild(back);
    }
    return;
  }

  seat.hand.forEach(card => {
    container.appendChild(createCardEl(card, activeSeat, 'hand', true));
  });
}

function createCardEl(card, seatIdx, zone, enableTouchDrag, options = {}) {
  const hasCtrl = canControlSeat(seatIdx);
  const inZoneModal = Boolean(options && options.inZoneModal);
  const onOpenContextMenu = (options && typeof options.onOpenContextMenu === 'function') ? options.onOpenContextMenu : null;
  const stackGroup = (options && Array.isArray(options.stackGroup)) ? options.stackGroup : null;
  const stackCount = (options && typeof options.stackCount === 'number') ? options.stackCount : 1;

  const disp = getCardDisplayInfo(card, seatIdx);
  const isBf = zone === 'battlefield' && !inZoneModal;
  const atkMap = (gameState.combat && gameState.combat.attackers) || {};
  const blkMap = (gameState.combat && gameState.combat.blockers) || {};
  const atkInfo = isBf ? atkMap[card.id] : null;
  const blkInfo = isBf ? blkMap[card.id] : null;
  const blockersOnThis = isBf && atkInfo
    ? Object.values(blkMap).filter(b => b.attackerCardId === card.id).length
    : 0;
  const pwAttackCount = isBf && isPlaneswalkerCard(card)
    ? Object.values(atkMap).filter(a => a.targetType === 'planeswalker' && a.targetCardId === card.id).length
    : 0;

  const isPendingCombat = isBf && (
    combatUiState.pendingAttackerCardId === card.id ||
    (Array.isArray(combatUiState.pendingAttackerCardIds) && combatUiState.pendingAttackerCardIds.includes(card.id)) ||
    combatUiState.pendingBlockerCardId === card.id ||
    combatUiState.targetSourceId === card.id ||
    combatUiState.attachCardId === card.id
  );
  const isValidPwTarget = isBf && combatUiState.mode === 'attack-target' && isPlaneswalkerCard(card) && seatIdx !== combatUiState.pendingAttackerSeatIdx;
  const isValidBlockTarget = isBf && combatUiState.mode === 'block-assign' && Boolean(atkInfo) && atkInfo.targetSeat === combatUiState.pendingBlockerSeatIdx;
  const isValidManualTarget = isBf && combatUiState.mode === 'manual-target' && card.id !== combatUiState.targetSourceId;
  const isValidAttachHost = isBf && combatUiState.mode === 'attach-target' && card.id !== combatUiState.attachCardId;

  const div = document.createElement('div');
  div.setAttribute('data-card-id', card.id);
  div.className = 'card'
    + (card.tapped ? ' tapped' : '')
    + (card.isCommander ? ' commander-badge' : '')
    + (isTokenCard(card) ? ' token-card' : '')
    + (card.faceDown ? ' is-face-down' : '')
    + (disp.isSecretFaceDown ? ' face-down-secret' : '')
    + (disp.isPeekFaceDown ? ' face-down-peek' : '')
    + (!hasCtrl ? ' read-only-card' : '')
    + (atkInfo ? ' is-attacking' : '')
    + (blkInfo ? ' is-blocking' : '')
    + (pwAttackCount > 0 ? ' is-attacked-pw' : '')
    + (isPendingCombat ? ' is-combat-pending' : '')
    + ((isValidPwTarget || isValidBlockTarget || isValidManualTarget || isValidAttachHost) ? ' is-valid-combat-target' : '');
  div.draggable = hasCtrl && !inZoneModal;

  const counterEntries = getCardCounterEntries(card);
  const countersHtml = counterEntries.length
    ? `<div class="card-counters">${counterEntries.map(e => `<span class="counter-chip ${e.cls}" title="${escapeHtmlStr(e.key)}: ${e.count}">${escapeHtmlStr(e.label)}</span>`).join('')}</div>`
    : '';
  const stackBadgeHtml = stackCount > 1
    ? `<span class="stack-count-badge" title="${stackCount} copies in this stack">&times;${stackCount}</span>`
    : '';

  const miniTags = [];
  if (isBf && card.noUntap) miniTags.push('<span class="card-mini-tag tag-freeze" title="Locked (skips Untap All)">&#10052;&#65039;</span>');
  if (isBf && card.backImg && !card.faceDown) miniTags.push(`<span class="card-mini-tag tag-dfc" title="Double-Faced Card (Right-click to Transform)">&#128260;${card.transformed ? 'B' : 'A'}</span>`);
  if (isBf && Number.isInteger(card.ownerSeat) && card.ownerSeat !== seatIdx) {
    const ownerObj = gameState.seats && gameState.seats[card.ownerSeat];
    miniTags.push(`<span class="card-mini-tag tag-stolen" title="Owned by ${escapeHtmlStr(ownerObj ? ownerObj.name : 'S' + (card.ownerSeat + 1))}">Own:S${card.ownerSeat + 1}</span>`);
  }
  if (isBf && card.ptMod) miniTags.push(`<span class="card-mini-tag tag-pt" title="Temporary buff">${escapeHtmlStr(card.ptMod)}</span>`);
  if (isBf && (card.damage || 0) > 0) miniTags.push(`<span class="card-mini-tag tag-dmg" title="Marked damage">&#128165;${card.damage}</span>`);
  const miniTagsHtml = miniTags.length
    ? `<div class="card-state-badges-top" style="${stackCount > 1 ? 'top:22px;' : ''}">${miniTags.join('')}</div>`
    : '';

  let combatBadgesHtml = '';
  if (atkInfo) {
    combatBadgesHtml += `<span class="combat-card-badge atk" title="Attacking ${escapeHtmlStr(atkInfo.targetName)}">&#9876;&#65039; &rarr; ${escapeHtmlStr(atkInfo.targetName)}</span>`;
    if (blockersOnThis > 0) {
      combatBadgesHtml += `<span class="combat-card-badge blocked-tag" title="Blocked by ${blockersOnThis} creature(s)">&#128737;&#65039; Blk (${blockersOnThis})</span>`;
    }
  } else if (blkInfo) {
    const atkCard = findBattlefieldCard(blkInfo.attackerSeat, blkInfo.attackerCardId);
    const atkName = atkCard ? atkCard.name : 'Attacker';
    combatBadgesHtml += `<span class="combat-card-badge blk" title="Blocking ${escapeHtmlStr(atkName)}">&#128737;&#65039; &rarr; ${escapeHtmlStr(atkName)}</span>`;
  } else if (pwAttackCount > 0) {
    combatBadgesHtml += `<span class="combat-card-badge pw-target" title="Attacked by ${pwAttackCount} creature(s)">&#127919; Atk (${pwAttackCount})</span>`;
  }

  const artHtml = disp.isSecretFaceDown
    ? `<div class="face-down-overlay"><span>&#127183;</span><span>${escapeHtmlStr(disp.fdLabel || 'FACE DOWN')}</span></div>`
    : `<img src="${disp.img}" alt="${escapeHtmlStr(disp.name)}" />${disp.isPeekFaceDown ? `<div class="face-down-overlay"><span>${escapeHtmlStr(disp.fdLabel)}</span><span style="font-size:8px;opacity:0.85;">(Only You See)</span></div>` : ''}`;

  let derivedOverlayHtml = '';
  if (isBf && !disp.isSecretFaceDown && derivedBoardState && derivedBoardState.byCardId) {
    const derived = derivedBoardState.byCardId.get(card.id);
    if (derived) {
      if (derived.keywords && derived.keywords.length) {
        const kwIcons = derived.keywords.slice(0, 5).map(kw =>
          `<span class="card-kw-pip" title="${escapeHtmlStr(kw)}">${KEYWORD_ICONS[kw] || escapeHtmlStr(kw.slice(0, 3))}</span>`
        ).join('');
        derivedOverlayHtml += `<div class="card-kw-strip" title="${escapeHtmlStr(derived.keywords.join(', '))}">${kwIcons}</div>`;
      }
      if (derived.hasPT) {
        const isBuffed = (derived.basePower !== null && derived.power > derived.basePower) || (derived.baseToughness !== null && derived.toughness > derived.baseToughness);
        const isDebuffed = (derived.basePower !== null && derived.power < derived.basePower) || (derived.baseToughness !== null && derived.toughness < derived.baseToughness) || (derived.damage > 0);
        const ptCls = isDebuffed ? ' is-debuffed' : (isBuffed ? ' is-buffed' : '');
        const dmgSuffix = derived.damage > 0 ? ` (-${derived.damage})` : '';
        derivedOverlayHtml += `<span class="card-pt-box${ptCls}" title="Derived P/T${derived.appliedEffects.length ? ' • ' + escapeHtmlStr(derived.appliedEffects.join(' | ')) : ''}">${derived.power}/${derived.toughness}${dmgSuffix}</span>`;
      }
    }
  }

  div.innerHTML = `${artHtml}${stackBadgeHtml}${miniTagsHtml}${combatBadgesHtml}${derivedOverlayHtml}${countersHtml}`;

  if (hasCtrl && !inZoneModal) {
    div.addEventListener('dragstart', () => {
      hidePreview();
      draggedCardInfo = { seatIdx, zone, cardId: card.id };
    });
    div.addEventListener('dragend', () => {
      draggedCardInfo = null;
      clearDropHighlights();
    });
  }

  if (enableTouchDrag) {
    initTouchDrag(card, seatIdx, zone, div);
  } else if (inZoneModal && onOpenContextMenu) {
    let modalLongPressTimer = null;
    div.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      clearTimeout(modalLongPressTimer);
      modalLongPressTimer = setTimeout(() => {
        onOpenContextMenu(t.clientX, t.clientY, div);
      }, 420);
    }, { passive: true });
    div.addEventListener('touchend', () => clearTimeout(modalLongPressTimer));
    div.addEventListener('touchmove', () => clearTimeout(modalLongPressTimer));
    div.addEventListener('touchcancel', () => clearTimeout(modalLongPressTimer));
  }

  div.addEventListener('pointerenter', (e) => {
    if (!disp.isSecretFaceDown && disp.img && e.pointerType === 'mouse' && isFinePointer()) showPreview(disp.img, card, seatIdx);
  });
  div.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse') hidePreview();
  });

  div.addEventListener('click', (e) => {
    e.stopPropagation();
    hidePreview();
    if (isSpectatorMode()) {
      if (!disp.isSecretFaceDown && disp.img) openCardZoom(disp.img);
      return;
    }
    if (inZoneModal && onOpenContextMenu) {
      const rect = div.getBoundingClientRect();
      const px = e.clientX || (rect.right + 6);
      const py = e.clientY || rect.top;
      onOpenContextMenu(px, py, div);
      return;
    }
    if (isValidManualTarget) {
      addManualTargetArrow('card', seatIdx, card.id, disp.name);
      return;
    }
    if (isValidAttachHost) {
      attachCardToHost(combatUiState.attachSeatIdx, combatUiState.attachCardId, seatIdx, card.id);
      return;
    }
    if (isValidPwTarget) {
      const pwOwner = gameState.seats[seatIdx];
      const tName = `${disp.name} (${pwOwner ? pwOwner.name : 'S' + (seatIdx + 1)})`;
      assignPendingAttackersToTarget('planeswalker', seatIdx, card.id, tName);
      return;
    }
    if (isValidBlockTarget) {
      assignBlockerToAttacker(combatUiState.pendingBlockerSeatIdx, combatUiState.pendingBlockerCardId, card.id);
      return;
    }
    // Alt+Click shortcut on battlefield cards to draw a manual target arrow!
    if (isBf && e.altKey) {
      startManualTargetMode('card', card.id, seatIdx, disp.name);
      return;
    }
    if (!hasCtrl) {
      if (!disp.isSecretFaceDown && disp.img) openCardZoom(disp.img);
      else showToast('\uD83C\uDCA0 This card is face-down.');
      return;
    }
    if (isBf && isCreatureCard(card)) {
      if ((combatUiState.mode === 'attack-select' || combatUiState.mode === 'attack-target') && combatUiState.seatIdx === seatIdx) {
        handleCreatureAttackClick(seatIdx, card);
        return;
      }
      if ((combatUiState.mode === 'block-select' || combatUiState.mode === 'block-assign') && combatUiState.seatIdx === seatIdx) {
        handleCreatureBlockClick(seatIdx, card);
        return;
      }
    }
    if (zone === 'hand') {
      moveCard(seatIdx, 'hand', card.id, 'battlefield');
    } else if (zone === 'battlefield') {
      toggleTap(seatIdx, card.id);
    } else if (zone === 'commandZone') {
      moveCard(seatIdx, 'commandZone', card.id, 'battlefield');
    } else {
      openContextMenu(e.clientX || window.innerWidth / 2, e.clientY || window.innerHeight / 2, seatIdx, zone, card, stackGroup);
    }
  });

  div.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    hidePreview();
    if (isSpectatorMode()) return;
    if (inZoneModal && onOpenContextMenu) {
      onOpenContextMenu(e.clientX, e.clientY, div);
      return;
    }
    openContextMenu(e.clientX, e.clientY, seatIdx, zone, card, stackGroup);
  });
  return div;
}

// ============================================================================
// 9. Context Menus (Library Search & Tabletop) and Modals
// ============================================================================
function clampContextMenuToViewport(menuEl, x, y, margin = 8) {
  if (!menuEl) return;
  const prevVis = menuEl.style.visibility;
  menuEl.style.visibility = 'hidden';
  menuEl.style.display = 'block';
  menuEl.style.left = '0px';
  menuEl.style.top = '0px';

  const rect = menuEl.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement.clientHeight || 768;

  let left = Number.isFinite(x) ? x : margin;
  let top = Number.isFinite(y) ? y : margin;

  if (left + rect.width + margin > vw && (x - rect.width) >= margin) {
    left = x - rect.width;
  }
  if (top + rect.height + margin > vh && (y - rect.height) >= margin) {
    top = y - rect.height;
  }

  left = Math.max(margin, Math.min(Math.max(margin, vw - rect.width - margin), left));
  top = Math.max(margin, Math.min(Math.max(margin, vh - rect.height - margin), top));

  menuEl.style.left = Math.round(left) + 'px';
  menuEl.style.top = Math.round(top) + 'px';
  menuEl.style.visibility = prevVis || 'visible';
}

function closeLibrarySearchContextMenu(restoreFocus = false) {
  const menu = document.getElementById('librarySearchCtxMenu');
  const prevAnchor = librarySearchCtxState.anchorEl;
  if (menu) {
    menu.style.display = 'none';
    menu.setAttribute('aria-hidden', 'true');
    menu.innerHTML = '';
  }
  if (librarySearchCtxState.cardWrapEl) {
    librarySearchCtxState.cardWrapEl.classList.remove('ctx-selected');
  }
  document.querySelectorAll('.zone-card-wrap.ctx-selected').forEach(el => el.classList.remove('ctx-selected'));
  document.querySelectorAll('.zone-card-menu-btn[aria-expanded="true"]').forEach(el => el.setAttribute('aria-expanded', 'false'));
  const zoneTrigger = document.getElementById('btnZoneMenuTrigger');
  if (zoneTrigger) zoneTrigger.setAttribute('aria-expanded', 'false');

  const wasOpen = librarySearchCtxState.open;
  librarySearchCtxState = {
    open: false,
    mode: 'card',
    seatIdx: 0,
    zone: 'library',
    cardId: null,
    anchorEl: null,
    cardWrapEl: null,
    lastX: 0,
    lastY: 0
  };

  if (restoreFocus && wasOpen && prevAnchor && document.contains(prevAnchor) && typeof prevAnchor.focus === 'function') {
    prevAnchor.focus();
  }
}

function getEnabledLibrarySearchMenuItems(menu) {
  if (!menu) return [];
  return Array.from(menu.querySelectorAll('button.lib-ctx-item:not(:disabled)'));
}

function focusLibrarySearchMenuItem(menu, index) {
  const btns = getEnabledLibrarySearchMenuItems(menu);
  if (!btns.length) return;
  const normalized = ((index % btns.length) + btns.length) % btns.length;
  btns.forEach((b, i) => b.classList.toggle('is-active', i === normalized));
  btns[normalized].focus();
}

function renderLibrarySearchContextMenu(cfg) {
  const menu = document.getElementById('librarySearchCtxMenu');
  if (!menu) return;
  hidePreview();
  const tableMenu = document.getElementById('ctxMenu');
  if (tableMenu) tableMenu.style.display = 'none';
  closeLibrarySearchContextMenu(false);

  menu.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'lib-ctx-header';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'lib-ctx-title-wrap';
  const titleEl = document.createElement('div');
  titleEl.className = 'lib-ctx-title';
  titleEl.textContent = cfg.title || 'Card Actions';
  titleWrap.appendChild(titleEl);
  if (cfg.subtitle) {
    const subEl = document.createElement('div');
    subEl.className = 'lib-ctx-sub';
    subEl.textContent = cfg.subtitle;
    titleWrap.appendChild(subEl);
  }
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'lib-ctx-close';
  closeBtn.setAttribute('aria-label', 'Close context menu');
  closeBtn.innerHTML = '&times;';
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeLibrarySearchContextMenu(true);
  });
  header.appendChild(titleWrap);
  header.appendChild(closeBtn);
  menu.appendChild(header);

  (cfg.items || []).forEach(item => {
    if (item.sep) {
      const sep = document.createElement('div');
      sep.className = 'lib-ctx-sep';
      sep.setAttribute('role', 'separator');
      menu.appendChild(sep);
      return;
    }
    if (item.group) {
      const grp = document.createElement('div');
      grp.className = 'lib-ctx-group-label';
      grp.textContent = item.group;
      menu.appendChild(grp);
      return;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lib-ctx-item'
      + (item.variant === 'primary' ? ' is-primary' : '')
      + (item.variant === 'danger' ? ' is-danger' : '');
    btn.setAttribute('role', 'menuitem');
    if (item.disabled) btn.disabled = true;

    const labelSpan = document.createElement('span');
    labelSpan.textContent = item.label;
    btn.appendChild(labelSpan);

    if (item.meta) {
      const metaSpan = document.createElement('span');
      metaSpan.className = 'lib-ctx-meta';
      metaSpan.textContent = item.meta;
      btn.appendChild(metaSpan);
    }

    btn.addEventListener('pointerenter', () => {
      if (btn.disabled) return;
      getEnabledLibrarySearchMenuItems(menu).forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
    });

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      closeLibrarySearchContextMenu(false);
      if (typeof item.fn === 'function') item.fn();
    });

    menu.appendChild(btn);
  });

  if (cfg.cardWrapEl) {
    cfg.cardWrapEl.classList.add('ctx-selected');
  }
  if (cfg.anchorEl && cfg.anchorEl.hasAttribute('aria-expanded')) {
    cfg.anchorEl.setAttribute('aria-expanded', 'true');
  }

  menu.setAttribute('aria-hidden', 'false');
  clampContextMenuToViewport(menu, cfg.x, cfg.y, 8);

  librarySearchCtxState = {
    open: true,
    mode: cfg.mode || 'card',
    seatIdx: cfg.seatIdx,
    zone: cfg.zone,
    cardId: cfg.cardId || null,
    anchorEl: cfg.anchorEl || null,
    cardWrapEl: cfg.cardWrapEl || null,
    lastX: cfg.x,
    lastY: cfg.y
  };

  const enabled = getEnabledLibrarySearchMenuItems(menu);
  if (enabled.length) {
    enabled[0].classList.add('is-active');
    enabled[0].focus({ preventScroll: true });
  }
}

function openLibrarySearchCardMenu(x, y, seatIdx, zone, card, opts = {}) {
  if (isSpectatorMode()) return;
  const fmt = getFmt();
  const hasCtrl = canControlSeat(seatIdx);
  const controllerIdx = getEffectiveController(seatIdx);
  const controllerName = gameState.seats[controllerIdx] ? gameState.seats[controllerIdx].name : ('Seat ' + (controllerIdx + 1));
  const ctxMeta = (action, targetZone) => ({
    source: 'library-search-ctx',
    action,
    zone: targetZone || zone,
    seatIdx,
    format: fmt.id
  });

  const posLabel = (zone === 'library' && typeof opts.deckPosition === 'number')
    ? `#${opts.deckPosition}${opts.deckPosition === 1 ? ' (Top)' : ''}`
    : zone.toUpperCase();
  const subtitle = [posLabel, card.typeLine || card.meta || ''].filter(Boolean).join(' • ');

  const items = [];
  items.push({ group: 'Inspect' });
  items.push({
    label: 'Inspect Full Card',
    meta: 'Zoom',
    fn: () => openCardZoom(card.img)
  });

  if (!hasCtrl) {
    items.push({ sep: true });
    items.push({
      label: `Locked • Controlled by ${controllerName}`,
      disabled: true
    });
  } else {
    items.push({ sep: true });
    items.push({ group: 'Cast & Play' });
    items.push({
      label: 'Put on Stack',
      meta: 'Stack',
      variant: 'primary',
      fn: () => placeOnStack(seatIdx, zone, card.id, ctxMeta('placeOnStack', 'battlefield'))
    });
    items.push({
      label: 'Play to Battlefield (Auto)',
      meta: 'Field',
      variant: 'primary',
      fn: () => moveCard(seatIdx, zone, card.id, 'battlefield', null, ctxMeta('playAuto', 'battlefield'))
    });
    items.push({
      label: 'Play to Front (Creatures)',
      fn: () => moveCard(seatIdx, zone, card.id, 'battlefield', 'creatures', ctxMeta('playCreatures', 'battlefield'))
    });
    items.push({
      label: 'Play to Misc (Art/Ench)',
      fn: () => moveCard(seatIdx, zone, card.id, 'battlefield', 'misc', ctxMeta('playMisc', 'battlefield'))
    });
    items.push({
      label: 'Play to Bottom (Lands)',
      fn: () => moveCard(seatIdx, zone, card.id, 'battlefield', 'lands', ctxMeta('playLands', 'battlefield'))
    });

    items.push({ sep: true });
    items.push({ group: 'Move Zone' });
    if (zone !== 'hand') {
      items.push({
        label: 'Move to Hand',
        meta: 'Hand',
        fn: () => moveCard(seatIdx, zone, card.id, 'hand', null, ctxMeta('toHand', 'hand'))
      });
    }
    if (zone === 'library') {
      items.push({
        label: 'Tutor to Hand & Shuffle',
        meta: 'Tutor',
        variant: 'primary',
        fn: () => tutorCardFromLibrary(seatIdx, card.id, 'hand', null, true)
      });
      items.push({
        label: 'Tutor to Battlefield & Shuffle',
        meta: 'Field',
        fn: () => tutorCardFromLibrary(seatIdx, card.id, 'battlefield', null, true)
      });
    }
    if (zone !== 'graveyard') {
      items.push({
        label: 'Move to Graveyard',
        meta: 'GY',
        fn: () => moveCard(seatIdx, zone, card.id, 'graveyard', null, ctxMeta('toGraveyard', 'graveyard'))
      });
    }
    if (zone !== 'exile') {
      items.push({
        label: 'Move to Exile',
        meta: 'Exile',
        variant: 'danger',
        fn: () => moveCard(seatIdx, zone, card.id, 'exile', null, ctxMeta('toExile', 'exile'))
      });
    }
    if (fmt.hasCommander && card.isCommander && zone !== 'commandZone') {
      items.push({
        label: 'Send to Command Zone',
        meta: 'Cmd',
        fn: () => moveCard(seatIdx, zone, card.id, 'commandZone', null, ctxMeta('toCommandZone', 'commandZone'))
      });
    }
    if (fmt.hasSideboard && zone !== 'sideboard') {
      items.push({
        label: 'Move to Sideboard',
        meta: 'SB',
        fn: () => moveCard(seatIdx, zone, card.id, 'sideboard', null, ctxMeta('toSideboard', 'sideboard'))
      });
    }

    items.push({ sep: true });
    items.push({ group: 'Library Order' });
    items.push({
      label: 'Put on Top of Library',
      meta: 'Top',
      fn: () => moveCard(seatIdx, zone, card.id, 'libraryTop', null, ctxMeta('toLibraryTop', 'library'))
    });
    items.push({
      label: 'Put on Bottom of Library',
      meta: 'Bot',
      fn: () => moveCard(seatIdx, zone, card.id, 'libraryBottom', null, ctxMeta('toLibraryBottom', 'library'))
    });

    items.push({ sep: true });
    items.push({
      label: 'Retry Scryfall Art/Type',
      fn: async () => {
        const meta = card.meta === 'Token'
          ? await fetchScryfallTokenArt(card.name)
          : (await fetchScryfallMetadata([card.name]))[card.name.toLowerCase()];
        if (meta) {
          card.img = meta.img;
          card.typeLine = meta.typeLine;
          card.row = meta.row;
          renderAll();
          refreshZoneModalIfOpen();
          broadcastState(ctxMeta('refreshCardMeta', zone));
        }
      }
    });
  }

  renderLibrarySearchContextMenu({
    title: card.name,
    subtitle,
    items,
    x,
    y,
    anchorEl: opts.anchorEl || null,
    cardWrapEl: opts.cardWrapEl || null,
    mode: 'card',
    seatIdx,
    zone,
    cardId: card.id
  });
}

function openLibrarySearchZoneMenu(anchorEl) {
  if (isSpectatorMode()) return;
  if (librarySearchCtxState.open && librarySearchCtxState.mode === 'zone' && librarySearchCtxState.anchorEl === anchorEl) {
    closeLibrarySearchContextMenu(true);
    return;
  }
  const { seatIdx, zone, limit } = currentZoneModal;
  const seat = gameState.seats[seatIdx];
  if (!seat) return;
  const fmt = getFmt();
  const hasCtrl = canControlSeat(seatIdx);
  const ctxMeta = (action, targetZone) => ({
    source: 'library-search-ctx',
    action,
    zone: targetZone || zone,
    seatIdx,
    format: fmt.id
  });

  const rect = anchorEl ? anchorEl.getBoundingClientRect() : { right: window.innerWidth - 20, bottom: 72 };
  const items = [];

  if (zone === 'library') {
    items.push({ group: 'Library View' });
    if (limit) {
      items.push({
        label: 'View Entire Library',
        meta: `${seat.library.length}`,
        variant: 'primary',
        fn: () => openZoneModal(seatIdx, 'library', null)
      });
    } else if (hasCtrl) {
      items.push({
        label: 'Scry / Surveil Top 3',
        meta: 'Top 3',
        fn: () => { closeModal('zoneModal'); openScrySurveilModal(seatIdx, 3); }
      });
    }
    items.push({
      label: 'Look at Top X Cards...',
      meta: 'Top X',
      disabled: seat.library.length === 0,
      fn: () => lookAtTopXCards(seatIdx, 5)
    });
    const filterEl = document.getElementById('zoneFilterInput');
    if (filterEl && filterEl.value.trim()) {
      items.push({
        label: 'Clear Search Filter',
        fn: () => {
          filterEl.value = '';
          renderZoneModalList();
          filterEl.focus();
        }
      });
    }

    if (hasCtrl) {
      items.push({ sep: true });
      items.push({ group: 'Quick Library Actions' });
      items.push({
        label: 'Draw Top Card',
        meta: 'Draw',
        variant: 'primary',
        disabled: seat.library.length === 0,
        fn: () => drawCard(seatIdx, ctxMeta('drawTop', 'hand'))
      });
      items.push({
        label: 'Mill 1 Card',
        meta: 'GY',
        disabled: seat.library.length === 0,
        fn: () => millCards(seatIdx, 1, ctxMeta('mill1', 'graveyard'))
      });
      items.push({
        label: 'Mill 3 Cards',
        meta: 'GY',
        disabled: seat.library.length === 0,
        fn: () => millCards(seatIdx, 3, ctxMeta('mill3', 'graveyard'))
      });
      items.push({
        label: 'Exile Top Card (Impulse)',
        meta: 'Exile',
        variant: 'danger',
        disabled: seat.library.length === 0,
        fn: () => exileTopCards(seatIdx, 1, ctxMeta('exileTop', 'exile'))
      });
      items.push({ sep: true });
      items.push({
        label: seat.playWithTopRevealed ? 'Hide Top Card' : 'Reveal Top Card to Table',
        meta: seat.playWithTopRevealed ? 'On' : 'Off',
        fn: () => {
          seat.playWithTopRevealed = !seat.playWithTopRevealed;
          renderAll();
          refreshZoneModalIfOpen();
          broadcastState(ctxMeta('toggleTopReveal', 'library'));
          recordTableAction(seat.playWithTopRevealed ? `revealed top of ${getTargetSeatPossessive(seatIdx)}library` : `hid top of ${getTargetSeatPossessive(seatIdx)}library`, 'inspect');
        }
      });
      items.push({
        label: 'Shuffle Library',
        meta: 'Shuffle',
        disabled: seat.library.length < 2,
        fn: () => {
          shuffleLibrary(seatIdx, ctxMeta('shuffleLibrary', 'library'));
          showToast(`Shuffled ${seat.name}'s library.`);
        }
      });
    }
  } else {
    items.push({ group: 'Zone Actions' });
    const filterEl = document.getElementById('zoneFilterInput');
    if (filterEl && filterEl.value.trim()) {
      items.push({
        label: 'Clear Search Filter',
        fn: () => {
          filterEl.value = '';
          renderZoneModalList();
          filterEl.focus();
        }
      });
    }
    if (canViewDeck(seatIdx)) {
      items.push({
        label: `Search Library (${seat.library.length})`,
        variant: 'primary',
        fn: () => openZoneModal(seatIdx, 'library', null)
      });
    }
    if (hasCtrl && seat.library.length > 1) {
      items.push({
        label: 'Shuffle Library',
        fn: () => {
          shuffleLibrary(seatIdx, ctxMeta('shuffleLibrary', 'library'));
          showToast(`Shuffled ${seat.name}'s library.`);
        }
      });
    }
  }

  renderLibrarySearchContextMenu({
    title: `${seat.name} — ${zone === 'library' ? 'Library Actions' : 'Zone Actions'}`,
    subtitle: `${fmt.label} • ${(seat[zone] || []).length} card(s)`,
    items,
    x: rect.right,
    y: rect.bottom + 6,
    anchorEl,
    mode: 'zone',
    seatIdx,
    zone
  });
}

function assignPendingAttackersToTarget(targetType, targetSeat, targetCardId, targetName) {
  const seatIdx = combatUiState.pendingAttackerSeatIdx;
  if (!assertSeatControl(seatIdx)) return;
  const ids = (Array.isArray(combatUiState.pendingAttackerCardIds) && combatUiState.pendingAttackerCardIds.length)
    ? combatUiState.pendingAttackerCardIds
    : (combatUiState.pendingAttackerCardId ? [combatUiState.pendingAttackerCardId] : []);
  if (!ids.length) return;

  gameState.combat = normalizeCombatState(gameState.combat);
  derivedBoardState = evaluateDerivedBoard(gameState);
  pushUndoSnapshot('Declare Attackers');
  const names = [];
  const declaredCards = [];
  const warnMsgs = [];
  ids.forEach(cid => {
    const c = findBattlefieldCard(seatIdx, cid);
    if (!c) return;
    const atkD = derivedBoardState.byCardId.get(cid);
    const leg = checkAttackLegality(atkD);
    if (!leg.legal && leg.warnings.length) warnMsgs.push(leg.warnings[0]);
    gameState.combat.attackers[cid] = {
      attackerSeat: seatIdx,
      targetType: targetType === 'planeswalker' ? 'planeswalker' : 'player',
      targetSeat: Number.isInteger(targetSeat) ? targetSeat : null,
      targetCardId: targetCardId || null,
      targetName: String(targetName || 'Opponent')
    };
    const hasVig = Boolean(atkD && atkD.keywords.includes('Vigilance'));
    if (!hasVig) c.tapped = true;
    names.push(c.name);
    declaredCards.push(c);
  });
  if (warnMsgs.length) {
    showToast(`\u26A0\uFE0F ${warnMsgs[0]} (override allowed)`);
  }
  playTableSound('attack');
  if ((gameState.phaseIdx || 0) < 5 && (!isMultiplayerLockedMode() || canControlSeat(turnSeat))) {
    gameState.phaseIdx = 5;
  }
  combatUiState = {
    mode: 'attack-select',
    seatIdx,
    pendingAttackerCardId: null,
    pendingAttackerCardIds: null,
    pendingAttackerSeatIdx: null,
    pendingBlockerCardId: null,
    pendingBlockerSeatIdx: null
  };
  applyModeChrome();
  renderAll();
  broadcastState({ source: 'combat', action: 'declareAttacker', seatIdx });
  if (names.length === 1) {
    recordTableAction(`declared ${names[0]} attacking ${targetName}`, 'play');
  } else if (names.length > 1) {
    recordTableAction(`declared ${names.length}x ${names[0]} attacking ${targetName}`, 'play');
  }
  declaredCards.forEach(c => emitGameEvent('ATTACKS', { seatIdx, card: c }));
}

function attackWithCardGroup(seatIdx, group) {
  if (!assertSeatControl(seatIdx) || !Array.isArray(group) || !group.length) return;
  const targets = getValidAttackTargets(seatIdx);
  if (!targets.length) {
    showToast('No valid attack targets available.');
    return;
  }
  combatUiState = {
    mode: 'attack-target',
    seatIdx,
    pendingAttackerCardId: group[0].id,
    pendingAttackerCardIds: group.map(c => c.id),
    pendingAttackerSeatIdx: seatIdx,
    pendingBlockerCardId: null,
    pendingBlockerSeatIdx: null
  };
  if (targets.length === 1) {
    const t = targets[0];
    assignPendingAttackersToTarget(t.targetType, t.targetSeat, t.targetCardId, t.targetName);
    return;
  }
  renderAll();
}

function setStackTappedState(seatIdx, group, tapped) {
  if (!assertSeatControl(seatIdx) || !Array.isArray(group) || !group.length) return;
  group.forEach(c => { c.tapped = Boolean(tapped); });
  renderAll();
  broadcastState({ source: 'stack', action: tapped ? 'tapStack' : 'untapStack', seatIdx });
}

function openContextMenu(x, y, seatIdx, zone, card, stackGroup = null) {
  if (isSpectatorMode()) return;
  hidePreview();
  closeLibrarySearchContextMenu(false);
  const fmt = getFmt();
  const hasCtrl = canControlSeat(seatIdx);
  const disp = getCardDisplayInfo(card, seatIdx);
  const controllerIdx = getEffectiveController(seatIdx);
  const controllerName = gameState.seats[controllerIdx] ? gameState.seats[controllerIdx].name : ('Seat ' + (controllerIdx + 1));
  const menu = document.getElementById('ctxMenu');
  const items = [];

  if (!disp.isSecretFaceDown && disp.img) {
    items.push({ label: '🔍 Inspect Full Card', fn: () => openCardZoom(disp.img) });
  }

  if (!hasCtrl) {
    if (zone === 'battlefield') {
      const receiverSeat = isMultiplayerLockedMode() ? mySeat : getActionSeat();
      items.push({ sep: true });
      items.push({
        label: '\uD83E\uDDF2 Gain Control (Steal to My Field)',
        fn: () => transferPermanentControl(seatIdx, card.id, receiverSeat)
      });
    }
    items.push({ sep: true });
    items.push({
      label: `🔒 Controlled by ${controllerName}`,
      fn: () => showToast(`Only ${controllerName} can act on ${gameState.seats[seatIdx].name}'s cards right now.`)
    });
  } else {
    items.push({ sep: true });
    const isToken = isTokenCard(card);
    if (zone === 'battlefield') {
      const atkInfo = gameState.combat && gameState.combat.attackers && gameState.combat.attackers[card.id];
      const blkInfo = gameState.combat && gameState.combat.blockers && gameState.combat.blockers[card.id];
      const incoming = getIncomingAttackersForSeat(seatIdx);
      const groupCount = Array.isArray(stackGroup) ? stackGroup.length : 1;

      if (isCreatureCard(card)) {
        if (atkInfo) {
          items.push({ label: '\u21A9 Remove From Attack', fn: () => removeAttacker(card.id, true) });
        } else {
          items.push({ label: '\u2694\uFE0F Attack With Creature', fn: () => handleCreatureAttackClick(seatIdx, card) });
          if (groupCount > 1) {
            items.push({ label: `\u2694\uFE0F Attack With All ${groupCount}`, fn: () => attackWithCardGroup(seatIdx, stackGroup) });
          }
        }
        if (blkInfo) {
          items.push({ label: '\u21A9 Remove Blocker', fn: () => removeBlocker(card.id, true) });
        } else if (incoming.length > 0) {
          items.push({ label: '\uD83D\uDEE1\uFE0F Block Attacker...', fn: () => handleCreatureBlockClick(seatIdx, card) });
        }
        items.push({ label: '\uD83D\uDCAA Buff P/T & Marked Damage...', fn: () => openCardCombatStatsModal(seatIdx, card.id) });
        items.push({ sep: true });
      }

      items.push({ label: '\uD83C\uDFAF Target Card / Player (Alt+Click)', fn: () => startManualTargetMode('card', card.id, seatIdx, disp.name) });
      items.push({ label: '\u26A1 Put Trigger / Ability on Stack', fn: () => addAbilityToStack(seatIdx, `${disp.name} trigger`, '', card) });
      items.push({ sep: true });

      items.push({ label: card.tapped ? 'Untap' : 'Tap', fn: () => toggleTap(seatIdx, card.id) });
      if (groupCount > 1) {
        items.push({ label: card.tapped ? `Untap All ${groupCount}` : `Tap All ${groupCount}`, fn: () => setStackTappedState(seatIdx, stackGroup, !card.tapped) });
      }
      items.push({ label: card.noUntap ? '\uD83D\uDD13 Unlock Untap' : '\u2744\uFE0F Lock Tapped (Doesn\'t Untap)', fn: () => toggleNoUntap(seatIdx, card.id) });
      items.push({ label: '+1/+1 Counter', fn: () => adjustCounters(seatIdx, card.id, 1) });
      items.push({ label: 'Remove +1/+1 Counter', fn: () => adjustCounters(seatIdx, card.id, -1) });
      items.push({ label: '\u26A1 All Counters (Loyalty, -1/-1, Charge...)', fn: () => openCardCountersModal(seatIdx, card.id) });

      items.push({ sep: true });
      if (card.backImg) {
        items.push({ label: `\uD83D\uDD04 Transform / Flip (${card.transformed ? 'Back \u2192 Front' : 'Front \u2192 Back'})`, fn: () => transformCard(seatIdx, zone, card.id) });
      }
      items.push({ label: card.faceDown ? '\uD83D\uDC41 Flip Face-Up' : '\uD83C\uDFAD Turn Face-Down (2/2)', fn: () => toggleCardFaceDown(seatIdx, zone, card.id) });
      if (card.attachedTo) {
        items.push({ label: '\u26D3\uFE0F Detach From Host', fn: () => detachCard(seatIdx, card.id) });
      } else {
        items.push({ label: '\uD83D\uDD17 Attach To Permanent (Aura / Equip)...', fn: () => startAttachMode(seatIdx, card) });
      }

      if (roomMode !== 'FISHBOWL') {
        gameState.seats.slice(0, fmt.maxSeats).forEach((other, oIdx) => {
          if (oIdx === seatIdx || !other) return;
          items.push({ label: `\u27A1\uFE0F Give Control to ${other.name}`, fn: () => transferPermanentControl(seatIdx, card.id, oIdx) });
        });
      }

      if (isToken) {
        const seat = gameState.seats[seatIdx];
        const key = card.name.trim().toLowerCase();
        const totalMatching = seat ? seat.battlefield.filter(c => isTokenCard(c) && c.name.trim().toLowerCase() === key).length : 1;
        items.push({ sep: true });
        items.push({ label: '\uD83D\uDD22 Set Token Count...', fn: () => openSetTokenCountModal(seatIdx, card) });
        items.push({ label: '\uD83D\uDDD1\uFE0F Delete Token', fn: () => deleteToken(seatIdx, zone, card.id) });
        if (totalMatching > 1) {
          items.push({ label: `\uD83D\uDDD1\uFE0F Delete All ${totalMatching} "${card.name}" Tokens`, fn: () => deleteAllMatchingTokens(seatIdx, card.name) });
        }
      }

      items.push({ sep: true });
      items.push({ label: 'Move to Front (Creatures)', fn: () => setCardBoardRow(seatIdx, card.id, 'creatures') });
      items.push({ label: 'Move to Misc (Art/Ench)', fn: () => setCardBoardRow(seatIdx, card.id, 'misc') });
      items.push({ label: 'Move to Bottom (Lands)', fn: () => setCardBoardRow(seatIdx, card.id, 'lands') });
      items.push({ sep: true });
    } else {
      items.push({ label: '\uD83D\uDCDA Cast / Put on Stack', fn: () => placeOnStack(seatIdx, zone, card.id) });
      items.push({ label: 'Play Direct to Battlefield (Auto)', fn: () => moveCard(seatIdx, zone, card.id, 'battlefield') });
      items.push({ label: 'Play Direct to Front (Creatures)', fn: () => moveCard(seatIdx, zone, card.id, 'battlefield', 'creatures') });
      items.push({ label: 'Play Direct to Misc (Art/Ench)', fn: () => moveCard(seatIdx, zone, card.id, 'battlefield', 'misc') });
      items.push({ label: 'Play Direct to Bottom (Lands)', fn: () => moveCard(seatIdx, zone, card.id, 'battlefield', 'lands') });
      items.push({ sep: true });
      items.push({ label: '\uD83C\uDFAD Play Face-Down (2/2 Morph/Manifest)', fn: () => playCardFaceDown(seatIdx, zone, card.id, 'morph') });
      if (zone !== 'exile') {
        items.push({ label: '\uD83C\uDF11 Exile Face-Down (Foretell)', fn: () => playCardFaceDown(seatIdx, zone, card.id, 'foretell') });
      }
      if (zone === 'exile' && card.faceDown) {
        items.push({ label: '\uD83D\uDC41 Flip Face-Up in Exile', fn: () => toggleCardFaceDown(seatIdx, zone, card.id) });
      }
      if (zone === 'hand' || zone === 'library') {
        items.push({ label: '\uD83D\uDC41 Reveal Card to Table', fn: () => revealSingleCardToTable(seatIdx, zone, card.id) });
      }
      if (card.backImg) {
        items.push({ label: '\uD83D\uDD04 Transform / Flip Face', fn: () => transformCard(seatIdx, zone, card.id) });
      }
      if (isToken) {
        items.push({ label: '\uD83D\uDDD1\uFE0F Delete Token', fn: () => deleteToken(seatIdx, zone, card.id) });
      }
      items.push({ sep: true });
    }

    if (zone !== 'hand') items.push({ label: 'Return to Hand', fn: () => moveCard(seatIdx, zone, card.id, 'hand') });
    if (zone !== 'graveyard') items.push({ label: 'Move to Graveyard', fn: () => moveCard(seatIdx, zone, card.id, 'graveyard') });
    if (zone !== 'exile') items.push({ label: 'Move to Exile', fn: () => moveCard(seatIdx, zone, card.id, 'exile') });
    if (fmt.hasCommander && card.isCommander && zone !== 'commandZone') {
      items.push({ label: 'Send to Command Zone', fn: () => moveCard(seatIdx, zone, card.id, 'commandZone') });
    }
    if (fmt.hasSideboard && zone !== 'sideboard') {
      items.push({ label: 'Move to Sideboard', fn: () => moveCard(seatIdx, zone, card.id, 'sideboard') });
    }
    items.push({ label: 'Put on Top of Library', fn: () => moveCard(seatIdx, zone, card.id, 'libraryTop') });
    items.push({ label: 'Put on Bottom of Library', fn: () => moveCard(seatIdx, zone, card.id, 'libraryBottom') });
    items.push({ label: 'Retry Scryfall Fetch', fn: async () => {
      const meta = isToken
        ? await fetchScryfallTokenArt(card.name)
        : (await fetchScryfallMetadata([card.name]))[card.name.toLowerCase()];
      if (meta) {
        card.img = meta.img;
        if (meta.backImg) {
          card.backImg = meta.backImg;
          card.backName = meta.backName || '';
          card.backTypeLine = meta.backTypeLine || '';
          card.backOracleText = meta.backOracleText || '';
          card.backPower = meta.backPower || '';
          card.backToughness = meta.backToughness || '';
        }
        card.typeLine = meta.typeLine;
        card.oracleText = meta.oracleText || '';
        card.manaCost = meta.manaCost || '';
        card.basePower = meta.basePower || '';
        card.baseToughness = meta.baseToughness || '';
        card.baseLoyalty = meta.baseLoyalty || '';
        card.keywords = Array.isArray(meta.keywords) ? [...meta.keywords] : [];
        card.colors = Array.isArray(meta.colors) ? [...meta.colors] : [];
        card.row = meta.row;
        renderAll();
        broadcastState();
      }
    }});
  }

  menu.innerHTML = `<div class="ctx-title"><span>${escapeHtmlStr(disp.name)}</span><span style="cursor:pointer;padding:0 4px;" id="ctxCloseBtn">&times;</span></div>`;
  menu.querySelector('#ctxCloseBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    menu.style.display = 'none';
  });

  items.forEach(it => {
    if (it.sep) {
      const s = document.createElement('div');
      s.className = 'ctx-sep';
      menu.appendChild(s);
      return;
    }
    const row = document.createElement('div');
    row.className = 'ctx-item';
    row.textContent = it.label;
    row.addEventListener('click', () => { menu.style.display = 'none'; it.fn(); });
    menu.appendChild(row);
  });

  menu.style.display = 'block';
  clampContextMenuToViewport(menu, x, y, 8);
}

document.addEventListener('pointerdown', (e) => {
  const settingsMenu = document.getElementById('tableSettingsMenu');
  if (settingsMenu && settingsMenu.style.display !== 'none') {
    const inSettings = settingsMenu.contains(e.target);
    const onSettingsBtn = e.target && e.target.closest && e.target.closest('#btnSettingsMenu');
    if (!inSettings && !onSettingsBtn) {
      closeTableSettingsMenu(false);
    }
  }
  if (!librarySearchCtxState.open) return;
  const libMenu = document.getElementById('librarySearchCtxMenu');
  if (libMenu && libMenu.contains(e.target)) return;
  if (e.target && e.target.closest && e.target.closest('#btnZoneMenuTrigger, .zone-card-menu-btn')) return;
  suppressNextZoneBackdropClose = true;
  setTimeout(() => { suppressNextZoneBackdropClose = false; }, 0);
  closeLibrarySearchContextMenu(false);
});

document.addEventListener('click', (e) => {
  const ctxMenu = document.getElementById('ctxMenu');
  if (ctxMenu) ctxMenu.style.display = 'none';
  const libMenu = document.getElementById('librarySearchCtxMenu');
  if (librarySearchCtxState.open && (!libMenu || !libMenu.contains(e.target))) {
    closeLibrarySearchContextMenu(false);
  }
  const settingsMenu = document.getElementById('tableSettingsMenu');
  if (settingsMenu && settingsMenu.style.display !== 'none' && !settingsMenu.contains(e.target) && !(e.target && e.target.closest && e.target.closest('#btnSettingsMenu'))) {
    closeTableSettingsMenu(false);
  }
  hidePreview();
});

window.addEventListener('resize', () => {
  handleViewportOrientationChange(false);
  requestAnimationFrame(renderTableArrows);
  const settingsMenu = document.getElementById('tableSettingsMenu');
  const settingsBtn = document.getElementById('btnSettingsMenu');
  if (settingsMenu && settingsMenu.style.display !== 'none' && settingsBtn) {
    const r = settingsBtn.getBoundingClientRect();
    clampContextMenuToViewport(settingsMenu, r.right, r.bottom + 6, 8);
  }
  if (!librarySearchCtxState.open) return;
  const libMenu = document.getElementById('librarySearchCtxMenu');
  if (!libMenu || libMenu.style.display === 'none') return;
  clampContextMenuToViewport(libMenu, librarySearchCtxState.lastX, librarySearchCtxState.lastY, 8);
});

window.addEventListener('orientationchange', () => {
  handleViewportOrientationChange(true);
});

if (screen && screen.orientation && typeof screen.orientation.addEventListener === 'function') {
  screen.orientation.addEventListener('change', () => {
    handleViewportOrientationChange(true);
  });
}

if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
  window.visualViewport.addEventListener('resize', () => {
    handleViewportOrientationChange(false);
  });
}

document.addEventListener('fullscreenchange', () => {
  updateFullscreenUI();
  scheduleCenterTableViewport(false);
});
document.addEventListener('webkitfullscreenchange', () => {
  updateFullscreenUI();
  scheduleCenterTableViewport(false);
});

function buildCardPreviewMetaHtml(cardObj) {
  if (!cardObj || typeof cardObj !== 'object' || cardObj.faceDown) return '';
  const derived = (derivedBoardState && derivedBoardState.byCardId && cardObj.id)
    ? derivedBoardState.byCardId.get(cardObj.id)
    : null;
  const dispName = (cardObj.transformed && cardObj.backName) ? cardObj.backName : (cardObj.name || '');
  const dispType = derived ? derived.typeLine : ((cardObj.transformed && cardObj.backTypeLine) ? cardObj.backTypeLine : (cardObj.typeLine || ''));
  const dispOracle = (cardObj.transformed && cardObj.backOracleText) ? cardObj.backOracleText : (cardObj.oracleText || '');
  const ptText = derived && derived.hasPT
    ? `${derived.power}/${derived.toughness}${derived.damage > 0 ? ` (${derived.damage} dmg)` : ''}`
    : ((cardObj.basePower !== '' && cardObj.baseToughness !== '') ? `${cardObj.basePower}/${cardObj.baseToughness}` : '');
  const kws = derived ? derived.keywords : (Array.isArray(cardObj.keywords) ? cardObj.keywords : []);
  const layers = derived && Array.isArray(derived.appliedEffects) ? derived.appliedEffects : [];

  if (!dispOracle && !kws.length && !ptText && !layers.length && !dispName) return '';
  let html = `<div class="pm-head"><span>${escapeHtmlStr(dispName)}</span><span>${escapeHtmlStr(cardObj.manaCost || ptText)}</span></div>`;
  if (dispType || ptText) {
    html += `<div style="font-size:9.5px;color:#94a3b8;margin-bottom:2px;">${escapeHtmlStr(dispType)}${ptText && cardObj.manaCost ? ' &bull; ' + escapeHtmlStr(ptText) : ''}</div>`;
  }
  if (kws.length) {
    html += `<div class="pm-kws">${kws.map(k => `${KEYWORD_ICONS[k] ? KEYWORD_ICONS[k] + ' ' : ''}${escapeHtmlStr(k)}`).join(' &bull; ')}</div>`;
  }
  if (dispOracle) {
    html += `<div class="pm-oracle">${escapeHtmlStr(dispOracle)}</div>`;
  }
  if (layers.length) {
    html += `<div class="pm-layers"><strong>Active CR 613 Layers:</strong> ${escapeHtmlStr(layers.join(' \u2022 '))}</div>`;
  }
  return html;
}

function updateDockedInspector(src, cardObj = null, seatIdx = null) {
  const emptyEl = document.getElementById('mtgoInspectorEmpty');
  const bodyEl = document.getElementById('mtgoInspectorBody');
  const imgEl = document.getElementById('mtgoInspectorImg');
  const metaEl = document.getElementById('mtgoInspectorMeta');
  const statusEl = document.getElementById('mtgoInspectorStatus');
  if (!bodyEl || !imgEl) return;

  lastInspectedCard = { src, cardObj, seatIdx };
  imgEl.src = src || '';
  const metaHtml = buildCardPreviewMetaHtml(cardObj);
  if (metaEl) {
    if (metaHtml) {
      metaEl.innerHTML = metaHtml;
      metaEl.style.display = 'block';
    } else {
      metaEl.innerHTML = '';
      metaEl.style.display = 'none';
    }
  }
  if (emptyEl) emptyEl.style.display = 'none';
  bodyEl.style.display = 'flex';
  if (statusEl) {
    const label = (cardObj && cardObj.name) ? 'Pinned' : 'Preview';
    statusEl.textContent = label;
  }
}

function showPreview(src, cardObj = null, seatIdx = null) {
  if (!isFinePointer()) return;
  const metaHtml = buildCardPreviewMetaHtml(cardObj);

  // Always update the docked MTGO Card Inspector when open — zero floating clutter over the board!
  const appEl = document.getElementById('app');
  const tableVisible = Boolean(appEl && appEl.style.display !== 'none');
  if (tableVisible && mtgoSidebarOpen && document.getElementById('mtgoInspectorSection')) {
    updateDockedInspector(src, cardObj, seatIdx);
    const box = document.getElementById('cardPreview');
    if (box) box.style.display = 'none';
    return;
  }

  // Fallback floating preview (e.g. when MTGO sidebar is collapsed or inside a modal)
  const box = document.getElementById('cardPreview');
  const imgEl = document.getElementById('cardPreviewImg');
  const metaEl = document.getElementById('cardPreviewMeta');
  if (!box || !imgEl) return;
  imgEl.src = src;
  if (metaEl) {
    if (metaHtml) {
      metaEl.innerHTML = metaHtml;
      metaEl.style.display = 'block';
    } else {
      metaEl.style.display = 'none';
    }
  }
  box.style.display = 'block';
}
function hidePreview() {
  const box = document.getElementById('cardPreview');
  if (box) box.style.display = 'none';
}

function openCardZoom(src) {
  hidePreview();
  document.getElementById('cardZoomImg').src = src;
  document.getElementById('cardZoomModal').style.display = 'flex';
}
function closeCardZoom() {
  document.getElementById('cardZoomModal').style.display = 'none';
}

/* Modals */
function openImportModal() {
  hidePreview();
  const fmt = getFmt();
  document.getElementById('importModalTitle').textContent = fmt.hasCommander
    ? `Import 100-Card ${fmt.label} Decklist`
    : 'Import 60-Card Decklist (+ Optional 15-Card Sideboard)';
  document.getElementById('importModalHelp').innerHTML = fmt.hasCommander
    ? 'Paste an <strong>Archidekt</strong>, <strong>Moxfield</strong>, <strong>Scryfall</strong>, or <strong>MTGGoldfish</strong> deck URL above, load a <code>.txt</code> file, or paste your 100-card decklist below (separate <strong>Commander(s)</strong> at the top with a blank line or <code>COMMANDER:</code>).'
    : 'Paste an <strong>Archidekt</strong>, <strong>Moxfield</strong>, <strong>Scryfall</strong>, or <strong>MTGGoldfish</strong> deck URL above, load a <code>.txt</code> file, or paste your 60-card decklist below (separate <strong>Sideboard</strong> with a blank line or <code>Sideboard</code> header).';
  setDeckUrlStatus('', '');

  const sel = document.getElementById('importSeatSelect');
  Array.from(sel.options).forEach((opt, i) => {
    opt.disabled = i >= fmt.maxSeats;
  });
  if (roomMode === 'FISHBOWL') {
    sel.value = '0';
    sel.style.display = 'none';
  } else if (isMultiplayerLockedMode()) {
    sel.value = String(mySeat);
    sel.style.display = 'none';
  } else {
    sel.value = String(Math.min(fmt.maxSeats - 1, activeSeat));
    sel.style.display = 'block';
  }
  document.getElementById('importModal').style.display = 'flex';
}
function closeModal(id) {
  const el = document.getElementById(id);
  const wasOpen = Boolean(el && el.style.display !== 'none');
  if (el) el.style.display = 'none';

  if (id === 'scrySurveilModal' && wasOpen) {
    hidePreview();
    if (lastLocalZoneActivityDesc) {
      const doneDesc = lastLocalZoneActivityDesc;
      lastLocalZoneActivityDesc = '';
      lastLocalZoneWasPrivate = false;
      setMyActivityStatus('');
      recordTableAction(`cancelled ${doneDesc}`, 'inspect');
    }
  }

  if (id === 'zoneModal') {
    closeLibrarySearchContextMenu(false);
    const shouldAutoShuffle = wasOpen
      && !isSpectatorMode()
      && currentZoneModal
      && currentZoneModal.zone === 'library'
      && !currentZoneModal.limit
      && canControlSeat(currentZoneModal.seatIdx);

    if (lastLocalZoneActivityDesc) {
      const doneDesc = lastLocalZoneActivityDesc;
      const wasPrivate = lastLocalZoneWasPrivate;
      lastLocalZoneActivityDesc = '';
      lastLocalZoneWasPrivate = false;
      setMyActivityStatus('');
      if (wasPrivate) {
        recordTableAction(`finished ${doneDesc}`, 'inspect');
      }
    }

    if (shouldAutoShuffle) {
      const s = gameState.seats[currentZoneModal.seatIdx];
      if (s && Array.isArray(s.library) && s.library.length > 1) {
        shuffleLibrary(currentZoneModal.seatIdx, {
          source: 'library-search-autoshuffle',
          action: 'autoShuffleLibrary',
          zone: 'library',
          seatIdx: currentZoneModal.seatIdx,
          format: getFmt().id
        });
        showToast(`Auto-shuffled ${s.name}'s library.`);
      }
    }
  }
}

function openZoneModal(seatIdx, zone, limitTopN) {
  hidePreview();
  closeLibrarySearchContextMenu(false);
  if (isSpectatorMode() && (zone === 'library' || zone === 'hand' || zone === 'sideboard')) {
    return;
  }
  if (zone === 'library' && !canViewDeck(seatIdx)) {
    showToast(`\uD83D\uDD12 ${gameState.seats[seatIdx].name}'s library is private unless they grant visibility or temporary control.`);
    return;
  }
  if (zone === 'sideboard' && !canViewSideboard(seatIdx)) {
    showToast(`\uD83D\uDD12 ${gameState.seats[seatIdx].name}'s sideboard is private.`);
    return;
  }
  if (zone === 'hand' && !canViewHand(seatIdx)) {
    showToast(`🔒 ${gameState.seats[seatIdx].name}'s hand is private unless they reveal it.`);
    return;
  }
  const libArr = (gameState.seats[seatIdx] && Array.isArray(gameState.seats[seatIdx].library))
    ? gameState.seats[seatIdx].library
    : [];
  const snapshotIds = (zone === 'library' && limitTopN)
    ? libArr.slice(-limitTopN).reverse().map(c => c.id)
    : null;
  currentZoneModal = { seatIdx, zone, limit: limitTopN || null, snapshotIds };
  document.getElementById('zoneFilterInput').value = '';
  const hasCtrl = canControlSeat(seatIdx);
  document.getElementById('btnZoneShuffle').style.display = (zone === 'library' && hasCtrl) ? 'inline-block' : 'none';
  const hintEl = document.getElementById('zoneModalHint');
  if (hintEl) {
    if (isSpectatorMode()) {
      hintEl.textContent = 'Spectator View (Read-Only) — click any card to zoom. Press Esc to close.';
    } else if (zone === 'library' && !limitTopN) {
      hintEl.innerHTML = 'Click, right-click, or tap <strong>&#8942;</strong> on any card to cast, tutor, or move. <strong>Library auto-shuffles when closed.</strong>';
    } else if (zone === 'library' && limitTopN) {
      hintEl.innerHTML = `Viewing Top ${limitTopN} — click, right-click, or tap <strong>&#8942;</strong> to reorder or play (order preserved on close).`;
    } else {
      hintEl.innerHTML = 'Click, right-click, or tap <strong>&#8942;</strong> on any card for play &amp; zone actions. Press <code>Esc</code> to dismiss menus.';
    }
  }
  renderZoneModalList();
  document.getElementById('zoneModal').style.display = 'flex';

  if (!isSpectatorMode()) {
    const poss = getTargetSeatPossessive(seatIdx);
    let desc = '';
    if (zone === 'library') {
      desc = limitTopN
        ? `viewing Top ${limitTopN} of ${poss}library`
        : `searching ${poss}library`;
    } else {
      desc = `viewing ${poss}${formatZoneName(zone)}`;
    }
    lastLocalZoneActivityDesc = desc;
    lastLocalZoneWasPrivate = (zone === 'library' || zone === 'sideboard' || zone === 'hand');
    setMyActivityStatus(`is ${desc}`);
    recordTableAction(`is ${desc}`, 'inspect');
  }
}

function renderZoneModalList() {
  const fmt = getFmt();
  const { seatIdx, zone, limit, snapshotIds } = currentZoneModal;
  const seat = gameState.seats[seatIdx];
  const filter = document.getElementById('zoneFilterInput').value.trim().toLowerCase();
  const labelMap = {
    library: limit ? `Top ${limit} of Library` : 'Library (Top to Bottom)',
    hand: 'Hand',
    commandZone: 'Command Zone',
    sideboard: 'Sideboard',
    graveyard: 'Graveyard',
    exile: 'Exile'
  };
  const zoneArr = seat[zone] || [];
  const orderedCards = zone === 'library' ? [...zoneArr].reverse() : [...zoneArr];
  let entries = orderedCards.map((card, i) => ({ card, deckPosition: i + 1 }));
  if (zone === 'library' && Array.isArray(snapshotIds)) {
    const snapSet = new Set(snapshotIds);
    entries = entries.filter(({ card }) => snapSet.has(card.id));
  } else if (limit) {
    entries = entries.slice(0, limit);
  }
  const visibleTotal = entries.length;
  document.getElementById('zoneModalTitle').textContent = (zone === 'library' && limit)
    ? `${seat.name} — ${labelMap.library} (${visibleTotal} remaining)${isSpectatorMode() ? ' • Spectator View' : ''}`
    : `${seat.name} — ${labelMap[zone] || zone.toUpperCase()} (${zoneArr.length})${isSpectatorMode() ? ' • Spectator View' : ''}`;
  const list = document.getElementById('zoneModalList');
  list.innerHTML = '';

  if (filter) {
    entries = entries.filter(({ card }) =>
      card.name.toLowerCase().includes(filter) || (card.typeLine || '').toLowerCase().includes(filter)
    );
  }

  if (!entries.length) {
    list.innerHTML = (zone === 'library' && limit && !filter)
      ? `<span style="color:var(--muted); font-size:13px;">All cards from this Top ${limit} view have been moved. Close this window to return to the table.</span>`
      : '<span style="color:var(--muted); font-size:13px;">No cards in this view.</span>';
    return;
  }

  entries.forEach(({ card: c, deckPosition }, idx) => {
    const wrap = document.createElement('div');
    wrap.className = 'zone-card-wrap stacked-fan-item';
    wrap.style.zIndex = String(idx + 1);
    wrap.setAttribute('data-card-id', c.id);

    const openThisCardMenu = (x, y, anchorEl) => {
      openLibrarySearchCardMenu(x, y, seatIdx, zone, c, {
        anchorEl: anchorEl || wrap,
        cardWrapEl: wrap,
        deckPosition
      });
    };

    const cardEl = createCardEl(c, seatIdx, zone, false, {
      inZoneModal: true,
      onOpenContextMenu: (x, y, el) => openThisCardMenu(x, y, el)
    });
    cardEl.classList.add('stacked-fan-card');
    wrap.appendChild(cardEl);

    wrap.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isSpectatorMode()) return;
      openThisCardMenu(e.clientX, e.clientY, wrap);
    });

    const hasCtrl = canControlSeat(seatIdx);
    if (isSpectatorMode() || !hasCtrl) {
      const nameSpan = document.createElement('div');
      nameSpan.style.cssText = 'font-size:12px; font-weight:700; color:var(--text); padding-left:6px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1; min-width:0;';
      nameSpan.textContent = c.name;
      wrap.appendChild(nameSpan);
      const zBtn = document.createElement('button');
      zBtn.type = 'button';
      zBtn.className = 'pill';
      zBtn.textContent = 'Zoom';
      zBtn.addEventListener('click', (e) => { e.stopPropagation(); openCardZoom(c.img); });
      wrap.appendChild(zBtn);
      list.appendChild(wrap);
      return;
    }

    const actions = document.createElement('div');
    actions.className = 'zone-card-actions stacked-fan-actions';

    const mkBtn = (txt, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = txt;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        closeLibrarySearchContextMenu(false);
        fn();
      });
      return b;
    };

    const quickMeta = (action, targetZone) => ({
      source: 'library-search-modal',
      action,
      zone: targetZone || zone,
      seatIdx,
      format: fmt.id
    });

    actions.appendChild(mkBtn('Stack', () => placeOnStack(seatIdx, zone, c.id, quickMeta('placeOnStack', 'battlefield'))));
    actions.appendChild(mkBtn('Play', () => moveCard(seatIdx, zone, c.id, 'battlefield', null, quickMeta('playAuto', 'battlefield'))));
    if (zone !== 'hand') actions.appendChild(mkBtn('Hand', () => moveCard(seatIdx, zone, c.id, 'hand', null, quickMeta('toHand', 'hand'))));
    if (zone !== 'graveyard') actions.appendChild(mkBtn('GY', () => moveCard(seatIdx, zone, c.id, 'graveyard', null, quickMeta('toGraveyard', 'graveyard'))));
    if (zone !== 'exile') actions.appendChild(mkBtn('Exile', () => moveCard(seatIdx, zone, c.id, 'exile', null, quickMeta('toExile', 'exile'))));
    if (zone === 'library') {
      actions.appendChild(mkBtn('Top', () => moveCard(seatIdx, zone, c.id, 'libraryTop', null, quickMeta('toLibraryTop', 'library'))));
      actions.appendChild(mkBtn('Bot', () => moveCard(seatIdx, zone, c.id, 'libraryBottom', null, quickMeta('toLibraryBottom', 'library'))));
    }
    if (fmt.hasSideboard && zone !== 'sideboard') {
      actions.appendChild(mkBtn('SB', () => moveCard(seatIdx, zone, c.id, 'sideboard', null, quickMeta('toSideboard', 'sideboard'))));
    }
    if (fmt.hasCommander && c.isCommander && zone !== 'commandZone') {
      actions.appendChild(mkBtn('Cmd', () => moveCard(seatIdx, zone, c.id, 'commandZone', null, quickMeta('toCommandZone', 'commandZone'))));
    }
    if (isTokenCard(c)) {
      actions.appendChild(mkBtn('Del', () => deleteToken(seatIdx, zone, c.id)));
    }
    actions.appendChild(mkBtn('Zoom', () => openCardZoom(c.img)));

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'zone-card-menu-btn';
    menuBtn.textContent = '\u22EE';
    menuBtn.title = `More actions for ${c.name}`;
    menuBtn.setAttribute('aria-label', `More actions for ${c.name}`);
    menuBtn.setAttribute('aria-haspopup', 'menu');
    menuBtn.setAttribute('aria-expanded', 'false');
    menuBtn.setAttribute('aria-controls', 'librarySearchCtxMenu');
    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (librarySearchCtxState.open && librarySearchCtxState.mode === 'card' && librarySearchCtxState.cardId === c.id && librarySearchCtxState.anchorEl === menuBtn) {
        closeLibrarySearchContextMenu(true);
        return;
      }
      const rect = menuBtn.getBoundingClientRect();
      openThisCardMenu(rect.right, rect.bottom + 4, menuBtn);
    });
    actions.appendChild(menuBtn);

    wrap.appendChild(actions);
    list.appendChild(wrap);
  });
}

function openCmdDamageModal() {
  const fmt = getFmt();
  const grid = document.getElementById('cmdDmgGrid');
  grid.innerHTML = '';
  gameState.seats.slice(0, fmt.maxSeats).forEach((target, tIdx) => {
    const canEdit = canControlSeat(tIdx);
    const row = document.createElement('div');
    row.style.cssText = 'background:var(--panel-alt); padding:10px; border-radius:8px; border:1px solid var(--border);';
    let html = `<strong>${escapeHtmlStr(target.name)}</strong>${canEdit ? '' : ' <span style="color:var(--muted);font-size:11px;">(View Only)</span>'} took commander damage from:<div style="display:flex; gap:8px; margin-top:6px; flex-wrap:wrap;">`;
    gameState.seats.slice(0, fmt.maxSeats).forEach((src, sIdx) => {
      if (sIdx === tIdx) return;
      html += `<span class="pill">${escapeHtmlStr(src.name)}: <strong>${target.cmdDamage[sIdx]}</strong>
        <button type="button" class="life-btn cmd-inc" data-t="${tIdx}" data-s="${sIdx}" ${canEdit ? '' : 'disabled'}>+</button>
        <button type="button" class="life-btn cmd-dec" data-t="${tIdx}" data-s="${sIdx}" ${canEdit ? '' : 'disabled'}>-</button>
      </span>`;
    });
    html += '</div>';
    row.innerHTML = html;
    row.querySelectorAll('.cmd-inc').forEach(b => b.addEventListener('click', () => adjCmdDmg(+b.dataset.t, +b.dataset.s, 1)));
    row.querySelectorAll('.cmd-dec').forEach(b => b.addEventListener('click', () => adjCmdDmg(+b.dataset.t, +b.dataset.s, -1)));
    grid.appendChild(row);
  });
  document.getElementById('cmdDmgModal').style.display = 'flex';
}

function adjCmdDmg(tIdx, sIdx, delta) {
  if (!assertSeatControl(tIdx)) return;
  gameState.seats[tIdx].cmdDamage[sIdx] = Math.max(0, gameState.seats[tIdx].cmdDamage[sIdx] + delta);
  gameState.seats[tIdx].life -= delta;
  openCmdDamageModal();
  renderPod();
  broadcastState();
  const target = gameState.seats[tIdx];
  const src = gameState.seats[sIdx];
  if (target && src) {
    recordTableAction(`adjusted commander damage on ${target.name} from ${src.name} (${delta > 0 ? '+' : ''}${delta} -> ${target.cmdDamage[sIdx]})`, 'system');
  }
}

function encodeUtf8Base64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function decodeUtf8Base64(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function openSyncModal() {
  const slim = stripImagesForSync(gameState);
  document.getElementById('syncCodeBox').value = 'POD1:' + encodeUtf8Base64(JSON.stringify(slim));
  document.getElementById('syncModal').style.display = 'flex';
}

function copySyncCode() {
  const box = document.getElementById('syncCodeBox');
  box.select();
  navigator.clipboard && navigator.clipboard.writeText(box.value);
  showToast('Copied POD1 state code to clipboard.');
}

function applySyncCode() {
  const raw = document.getElementById('syncCodeBox').value.trim();
  if (!raw.startsWith('POD1:')) {
    showToast('Invalid POD1 state code.');
    return;
  }
  try {
    const parsed = JSON.parse(decodeUtf8Base64(raw.slice(5)));
    restoreImagesAfterSync(parsed);
    if (parsed.format && FORMAT_CONFIGS[parsed.format]) {
      selectedFormat = parsed.format;
    }
    parsed.seats.forEach((s, i) => {
      s.handViewers = s.handViewers || [];
      s.deckViewers = s.deckViewers || [];
      s.sideboard = s.sideboard || [];
      s.manaPool = normalizeManaPool(s.manaPool);
      s.playerCounters = normalizePlayerCounters(s.playerCounters);
      s.monarch = Boolean(s.monarch);
      s.initiative = Boolean(s.initiative);
      if (s.controlledBy === undefined) s.controlledBy = null;
      if (s.ownerId === localClientId) mySeat = i;
    });
    parsed.phaseIdx = Number.isInteger(parsed.phaseIdx) ? parsed.phaseIdx : 0;
    parsed.combat = normalizeCombatState(parsed.combat);
    parsed.stack = normalizeStackState(parsed.stack);
    parsed.targets = normalizeTargetsState(parsed.targets);
    parsed.priority = normalizePriorityState(parsed.priority, 0);
    parsed.lastReveal = parsed.lastReveal || null;
    parsed.continuousEffects = Array.isArray(parsed.continuousEffects) ? parsed.continuousEffects : [];
    parsed.disabledEffectIds = Array.isArray(parsed.disabledEffectIds) ? parsed.disabledEffectIds : [];
    pendingTriggers = [];
    gameState = parsed;
    closeModal('syncModal');
    applyModeChrome();
    renderAll();
    showToast('Loaded POD1 state.');
  } catch (e) {
    showToast('Could not decode state string.');
  }
}

function switchViewingSeat(idx) {
  if (roomMode === 'FISHBOWL') return;
  if (isMultiplayerLockedMode() && !canViewHand(idx)) {
    const seat = gameState.seats && gameState.seats[idx];
    showToast(`\uD83D\uDD12 ${seat ? seat.name : 'That seat'}'s hand is hidden unless they reveal it or grant temporary control.`);
    return;
  }
  activeSeat = idx;
  if (!isMultiplayerLockedMode() && focusedSeat !== null) focusedSeat = idx;
  renderAll();
}

function resetTable() {
  const fmt = getFmt();
  if (isMultiplayerLockedMode()) {
    openAppConfirmModal({
      title: 'Reset Your Seat',
      message: `Reset your seat (${gameState.seats[mySeat].name}) to ${fmt.startingLife} life and empty zones?`,
      confirmLabel: 'Reset Seat',
      confirmClass: 'danger',
      onConfirm: () => {
        const prev = gameState.seats[mySeat];
        const fresh = createDefaultSeat(mySeat, prev.name, prev.ownerId);
        fresh.seatingRoll = prev.seatingRoll;
        gameState.seats[mySeat] = fresh;
        renderAll();
        broadcastState();
        recordTableAction('reset their seat', 'system');
      }
    });
    return;
  }
  const promptMsg = roomMode === 'FISHBOWL'
    ? `Reset your Fishbowl board to ${fmt.startingLife} life and Turn 1?`
    : `Reset all seats to ${fmt.startingLife} life and empty zones?`;
  openAppConfirmModal({
    title: 'Reset Table',
    message: promptMsg,
    confirmLabel: 'Reset Table',
    confirmClass: 'danger',
    onConfirm: () => {
      gameState.seats = gameState.seats.map((s, i) => createDefaultSeat(i, s.name));
      gameState.phaseIdx = 0;
      gameState.combat = createEmptyCombatState();
      gameState.stack = [];
      gameState.targets = [];
      gameState.priority = createDefaultPriorityState(0);
      gameState.lastReveal = null;
      gameState.continuousEffects = [];
      gameState.disabledEffectIds = [];
      pendingTriggers = [];
      undoStack = [];
      updateUndoButton();
      resetCombatUiState();
      turnSeat = 0;
      turnCount = 1;
      applyModeChrome();
      renderAll();
      broadcastState();
      recordTableAction('reset the table', 'system');
    }
  });
}

// ============================================================================
// 10. Control Wiring, Global Keyboard Shortcuts & Initialization
// ============================================================================
function wireControls() {
  const bind = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', fn);
  };

  document.querySelectorAll('.fmt-card').forEach(card => {
    card.addEventListener('click', () => selectFormat(card.getAttribute('data-format')));
  });

  bind('btnLaunchFishbowl', () => launchFishbowl());
  bind('btnLaunchLocal', () => launchLocalPod());
  const rcInput = document.getElementById('roomCodeInput');
  if (rcInput) rcInput.addEventListener('input', syncLobbyInviteUiState);
  bind('btnJoinRoom', () => {
    if (!isFinePointer()) requestAppFullscreen(true);
    joinOrHostRoom(false);
  });
  bind('btnSpectateRoom', () => {
    if (!isFinePointer()) requestAppFullscreen(true);
    spectateRoom();
  });
  bind('btnLeaveSpectate', () => leaveSpectatorMode());
  bind('btnHostRoom', () => {
    if (!isFinePointer()) requestAppFullscreen(true);
    joinOrHostRoom(true);
  });
  bind('btnCopyInviteCode', () => copyInviteCodeOnly());
  bind('btnCopyInviteLink', () => copyInviteLink());
  const settingsBtn = document.getElementById('btnSettingsMenu');
  if (settingsBtn) {
    settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleTableSettingsMenu();
    });
  }
  bind('btnCloseSettingsMenu', () => closeTableSettingsMenu(true));
  const settingsMenuEl = document.getElementById('tableSettingsMenu');
  if (settingsMenuEl) {
    settingsMenuEl.addEventListener('click', (e) => e.stopPropagation());
  }
  bind('btnFullscreenToggle', () => {
    closeTableSettingsMenu(false);
    toggleFullscreen();
  });
  bind('btnToggleSound', () => {
    toggleSoundEnabled();
  });
  bind('btnToggleAutoTriggers', () => {
    toggleAutoTriggersEnabled();
  });
  bind('btnOpenLayers', () => {
    openLayersModal();
  });
  bind('btnAddManualLayerEffect', () => addManualLayerEffect());
  const layerKindSel = document.getElementById('layerEffectKindSelect');
  const layerValInp = document.getElementById('layerEffectValueInput');
  if (layerKindSel && layerValInp) {
    layerKindSel.addEventListener('change', () => {
      const k = layerKindSel.value;
      if (k === 'l7c_mod') { layerValInp.value = '+1/+1'; layerValInp.placeholder = 'e.g. +2/+2, -1/-1'; }
      else if (k === 'l7b_set') { layerValInp.value = '1/1'; layerValInp.placeholder = 'e.g. 1/1, 4/4'; }
      else if (k === 'l6_kw') { layerValInp.value = 'Flying, Haste'; layerValInp.placeholder = 'e.g. Flying, Vigilance, Trample'; }
      else { layerValInp.value = ''; layerValInp.placeholder = '(no value needed)'; }
    });
  }
  bind('btnApplyCombatDamage', () => applyCombatDamageResolution());
  bind('btnStackAllTriggers', () => stackAllPendingTriggers());
  bind('btnDismissAllTriggers', () => dismissAllPendingTriggers());
  bind('btnLobbyFullscreen', () => toggleFullscreen());
  bind('btnLeaveTable', () => leaveTableToLobby());
  bind('roomBadge', () => {
    if (isMultiplayerLockedMode() && roomCode) copyInviteCodeOnly();
  });
  bind('btnRollAndSeatNow', () => {
    if (!isFinePointer()) requestAppFullscreen(true);
    executeMultiplayerSeatingRoll();
  });
  bind('btnNewGameReRoll', () => {
    closeTableSettingsMenu(false);
    hostStartNewGameReset();
  });
  bind('btnRetryPeerConn', () => {
    joinOrHostRoom(isRoomHost);
  });
  bind('btnLeaveStaging', () => {
    teardownNetworkConnections();
    document.getElementById('stagingModal').style.display = 'none';
    document.getElementById('lobby').style.display = 'flex';
  });
  bind('btnToggleBoardLayout', () => toggleEdhBoardLayout());
  bind('btnViewAll', () => setBoardFocus(null));
  bind('btnOpenImport', () => {
    closeTableSettingsMenu(false);
    openImportModal();
  });
  bind('btnDrawTop', () => drawCard(getActionSeat()));
  bind('btnUntapTop', () => untapAll(getActionSeat()));
  bind('btnNextTurn', () => passTurn());
  bind('btnNextPhase', () => advanceGamePhase());
  bind('btnPassPriority', () => passPriority());
  bind('btnYieldTurn', () => toggleYieldTurn());
  bind('btnCleanupCombat', () => clearCombatTargets(true, false));
  bind('btnUndo', () => performUndo());
  bind('btnToggleStack', () => {
    if (!mtgoSidebarOpen) toggleMtgoSidebar(true);
    const panel = document.getElementById('stackPanel');
    if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    renderStackPanel();
    requestAnimationFrame(renderTableArrows);
  });
  bind('btnToggleMtgoSidebar', () => toggleMtgoSidebar());
  const inspImg = document.getElementById('mtgoInspectorImg');
  if (inspImg) {
    inspImg.addEventListener('click', () => {
      if (inspImg.src) openCardZoom(inspImg.src);
    });
  }
  applyMtgoSidebarUi();
  bind('btnCloseStackPanel', () => {
    stackPanelForceOpen = false;
    const panel = document.getElementById('stackPanel');
    if (panel) panel.style.display = 'none';
    const toggleBtn = document.getElementById('btnToggleStack');
    if (toggleBtn) toggleBtn.classList.remove('active-pill');
    requestAnimationFrame(renderTableArrows);
  });
  bind('btnResolveTopStack', () => resolveTopStack());
  bind('btnAddStackAbility', () => {
    if (isSpectatorMode()) return;
    const nInp = document.getElementById('stackAbilityNameInput');
    const tInp = document.getElementById('stackAbilityTargetInput');
    if (nInp) nInp.value = '';
    if (tInp) tInp.value = '';
    const m = document.getElementById('stackAbilityModal');
    if (m) {
      m.style.display = 'flex';
      if (nInp) requestAnimationFrame(() => nInp.focus());
    }
  });
  bind('btnConfirmStackAbility', () => {
    const nInp = document.getElementById('stackAbilityNameInput');
    const tInp = document.getElementById('stackAbilityTargetInput');
    const name = String(nInp ? nInp.value : '').trim();
    const target = String(tInp ? tInp.value : '').trim();
    if (!name) { showToast('Enter an ability or trigger name.'); return; }
    closeModal('stackAbilityModal');
    addAbilityToStack(getActionSeat(), name, target, null);
  });
  const stackAbNameInp = document.getElementById('stackAbilityNameInput');
  if (stackAbNameInp) {
    stackAbNameInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); document.getElementById('btnConfirmStackAbility')?.click(); }
    });
  }
  document.querySelectorAll('#phaseStepsTrack .phase-step-btn').forEach(btn => {
    const pIdx = parseInt(btn.getAttribute('data-phase'), 10);
    btn.addEventListener('click', (e) => {
      if (e.target && e.target.classList && e.target.classList.contains('phase-stop-dot')) {
        e.stopPropagation();
        if (Number.isInteger(pIdx)) togglePhaseStop(pIdx);
        return;
      }
      if (Number.isInteger(pIdx)) setGamePhase(pIdx);
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (Number.isInteger(pIdx)) togglePhaseStop(pIdx);
    });
  });
  bind('btnPermissions', () => {
    closeTableSettingsMenu(false);
    openPermissionsModal();
  });
  bind('btnCreateToken', () => createToken(getActionSeat()));
  bind('btnScryTop', () => {
    const target = getActionSeat();
    if (!assertSeatControl(target)) return;
    lookAtTopXCards(target, 3, 'scry');
  });
  const rollDiceBtn = document.getElementById('btnRollDice');
  if (rollDiceBtn) {
    let dicePressTimer = null;
    let diceLongPressed = false;
    rollDiceBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (diceLongPressed) {
        diceLongPressed = false;
        return;
      }
      rollDice(selectedDieSides, selectedDieCount);
    });
    rollDiceBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDiceModal();
    });
    rollDiceBtn.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      diceLongPressed = false;
      clearTimeout(dicePressTimer);
      dicePressTimer = setTimeout(() => {
        diceLongPressed = true;
        openDiceModal();
      }, 420);
    }, { passive: true });
    rollDiceBtn.addEventListener('touchend', () => clearTimeout(dicePressTimer));
    rollDiceBtn.addEventListener('touchmove', () => clearTimeout(dicePressTimer));
    rollDiceBtn.addEventListener('touchcancel', () => clearTimeout(dicePressTimer));
  }
  document.querySelectorAll('.dice-type-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const s = parseInt(btn.getAttribute('data-sides'), 10) || 20;
      rollDice(s, null);
    });
  });
  const diceCountInp = document.getElementById('diceCountInput');
  const diceSidesInp = document.getElementById('diceSidesInput');
  [diceCountInp, diceSidesInp].forEach(inp => {
    if (!inp) return;
    inp.addEventListener('input', () => {
      const s = parseInt(diceSidesInp ? diceSidesInp.value : '20', 10);
      const c = parseInt(diceCountInp ? diceCountInp.value : '1', 10);
      if (Number.isFinite(s) && s >= 2 && s <= 1000) selectedDieSides = s;
      if (Number.isFinite(c) && c >= 1 && c <= 10) selectedDieCount = c;
      syncDiceUiControls();
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        rollDice();
      }
    });
  });
  bind('btnDiceRollNow', () => rollDice());
  bind('btnCmdDmg', () => openCmdDamageModal());
  bind('btnToggleActivityBar', () => {
    activityBarForceVisible = !shouldShowActivityBar();
    renderActivityBar();
  });
  bind('btnToggleActivityDrawer', () => {
    const drawer = document.getElementById('activityLogDrawer');
    if (!drawer) return;
    drawer.style.display = drawer.style.display === 'none' ? 'block' : 'none';
    renderActivityBar();
  });
  bind('btnSendTableChat', () => sendTableChat());
  const chatInp = document.getElementById('tableChatInput');
  if (chatInp) {
    chatInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); sendTableChat(); }
    });
  }
  bind('btnSyncCode', () => {
    closeTableSettingsMenu(false);
    openSyncModal();
  });
  bind('btnResetTable', () => {
    closeTableSettingsMenu(false);
    resetTable();
  });
  bind('btnSearchLibHand', () => openZoneModal(activeSeat, 'library'));
  const searchLibHandBtn = document.getElementById('btnSearchLibHand');
  if (searchLibHandBtn) {
    searchLibHandBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openZonePileMenu(e.clientX, e.clientY, activeSeat, 'library');
    });
  }
  bind('btnShuffleHand', () => shuffleLibrary(activeSeat));
  bind('btnMillTopHand', () => millCards(activeSeat, 1));
  bind('btnRandomDiscardHand', () => discardRandomFromHand(activeSeat));
  bind('btnMulliganHand', () => mulliganHand(activeSeat));
  bind('btnClearManaPool', () => clearFloatingMana(activeSeat));
  const manaGrid = document.getElementById('floatingManaGrid');
  if (manaGrid) {
    manaGrid.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('button[data-mana][data-delta]') : null;
      if (!btn || btn.disabled) return;
      e.stopPropagation();
      const manaType = btn.getAttribute('data-mana');
      const delta = parseInt(btn.getAttribute('data-delta'), 10);
      if (!manaType || !Number.isFinite(delta)) return;
      adjustFloatingMana(activeSeat, manaType, delta);
    });
  }

  bind('btnFetchDeckUrl', () => {
    const uInput = document.getElementById('deckUrlInput');
    loadDeckFromUrl(uInput ? uInput.value : '');
  });
  const deckUrlInput = document.getElementById('deckUrlInput');
  if (deckUrlInput) {
    deckUrlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadDeckFromUrl(deckUrlInput.value);
      }
    });
  }
  bind('btnImportTxtFile', () => {
    const fInput = document.getElementById('deckFileInput');
    if (fInput) fInput.click();
  });
  const deckFileInput = document.getElementById('deckFileInput');
  if (deckFileInput) deckFileInput.addEventListener('change', handleDeckTxtFileUpload);
  bind('btnClearDeckInput', () => {
    document.getElementById('decklistInput').value = '';
    if (deckUrlInput) deckUrlInput.value = '';
    setDeckUrlStatus('', '');
  });

  bind('importSubmitBtn', () => importDeckFromModal());
  bind('btnCopySync', () => copySyncCode());
  bind('btnApplySync', () => applySyncCode());
  bind('btnZoneShuffle', () => {
    closeLibrarySearchContextMenu(false);
    shuffleLibrary(currentZoneModal.seatIdx, {
      source: 'library-search-modal',
      action: 'shuffleLibrary',
      zone: 'library',
      seatIdx: currentZoneModal.seatIdx,
      format: getFmt().id
    });
    renderZoneModalList();
  });
  const zoneMenuTrigger = document.getElementById('btnZoneMenuTrigger');
  if (zoneMenuTrigger) {
    zoneMenuTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      openLibrarySearchZoneMenu(zoneMenuTrigger);
    });
  }
  const libCtxMenu = document.getElementById('librarySearchCtxMenu');
  if (libCtxMenu) {
    libCtxMenu.addEventListener('click', (e) => e.stopPropagation());
    libCtxMenu.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  const bindModalBackdropClose = (id, onBeforeClose) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', (e) => {
      if (e.target !== el) return;
      if (typeof onBeforeClose === 'function' && onBeforeClose() === false) return;
      closeModal(id);
    });
  };

  bindModalBackdropClose('zoneModal', () => {
    if (suppressNextZoneBackdropClose) {
      suppressNextZoneBackdropClose = false;
      return false;
    }
    return true;
  });
  ['lookTopXModal', 'scrySurveilModal', 'tokenModal', 'setTokenCountModal', 'playerCountersModal', 'cardCountersModal', 'stackAbilityModal', 'cardCombatStatsModal', 'lifeEditModal', 'combatDamageModal', 'continuousEffectsModal', 'diceModal', 'importModal', 'permModal', 'cmdDmgModal', 'syncModal'].forEach(id => {
    bindModalBackdropClose(id);
  });
  bindModalBackdropClose('appConfirmModal', () => { appConfirmCallback = null; });
  const lookTopInput = document.getElementById('lookTopXInput');
  if (lookTopInput) {
    lookTopInput.addEventListener('input', () => {
      const val = parseInt(lookTopInput.value, 10);
      document.querySelectorAll('.look-top-preset-btn').forEach(btn => {
        btn.classList.toggle('active-pill', parseInt(btn.getAttribute('data-top-count'), 10) === val);
      });
      syncLookTopXButtonLabel();
    });
    lookTopInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmLookTopX();
      }
    });
  }
  bind('btnLookTopDec', () => {
    if (!lookTopInput) return;
    const cur = parseInt(lookTopInput.value, 10) || 1;
    lookTopInput.value = String(Math.max(1, cur - 1));
    lookTopInput.dispatchEvent(new Event('input'));
  });
  bind('btnLookTopInc', () => {
    if (!lookTopInput) return;
    const max = Math.max(1, lookTopXModalState.maxCount || 1);
    const cur = parseInt(lookTopInput.value, 10) || 1;
    lookTopInput.value = String(Math.min(max, cur + 1));
    lookTopInput.dispatchEvent(new Event('input'));
  });
  bind('btnLookTopConfirm', () => confirmLookTopX());
  bind('btnApplyScrySurveil', () => applyScrySurveil());
  document.querySelectorAll('.look-top-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const count = parseInt(btn.getAttribute('data-top-count'), 10) || 1;
      confirmLookTopX(count);
    });
  });

  const tokenSearchInput = document.getElementById('tokenSearchInput');
  if (tokenSearchInput) {
    tokenSearchInput.addEventListener('input', () => {
      clearTimeout(tokenSearchState.debounceTimer);
      const q = tokenSearchInput.value.trim();
      if (!q) {
        searchScryfallTokens('');
        return;
      }
      tokenSearchState.debounceTimer = setTimeout(() => searchScryfallTokens(q), 340);
    });
    tokenSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(tokenSearchState.debounceTimer);
        searchScryfallTokens(tokenSearchInput.value);
      }
    });
  }
  bind('btnSearchTokens', () => {
    clearTimeout(tokenSearchState.debounceTimer);
    searchScryfallTokens(tokenSearchInput ? tokenSearchInput.value : '');
  });

  const tokenNameInput = document.getElementById('tokenNameInput');
  const tokenQtyInput = document.getElementById('tokenQtyInput');
  if (tokenNameInput) {
    tokenNameInput.addEventListener('input', () => {
      if (tokenSearchState.selected && tokenSearchState.selected.displayName !== tokenNameInput.value.trim()) {
        tokenSearchState.selected = null;
      }
    });
  }
  [tokenNameInput, tokenQtyInput].forEach(inp => {
    if (!inp) return;
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitTokenCreation();
      }
    });
  });
  bind('btnTokenConfirm', () => submitTokenCreation());
  document.querySelectorAll('.token-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tName = btn.getAttribute('data-token-name') || '';
      tokenSearchState.selected = null;
      if (tokenNameInput) tokenNameInput.value = tName;
      submitTokenCreation(tName);
    });
  });

  /* Set Token Count Modal Wiring */
  const setTokenCountInp = document.getElementById('setTokenCountInput');
  if (setTokenCountInp) {
    setTokenCountInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applySetTokenCount();
      }
    });
  }
  bind('btnTokenCountDec', () => {
    if (!setTokenCountInp) return;
    const cur = parseInt(setTokenCountInp.value, 10) || 0;
    setTokenCountInp.value = String(Math.max(0, cur - 1));
  });
  bind('btnTokenCountInc', () => {
    if (!setTokenCountInp) return;
    const cur = parseInt(setTokenCountInp.value, 10) || 0;
    setTokenCountInp.value = String(Math.min(999, cur + 1));
  });
  document.querySelectorAll('.token-count-delta-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!setTokenCountInp) return;
      const cur = parseInt(setTokenCountInp.value, 10) || 0;
      const d = parseInt(btn.getAttribute('data-delta'), 10) || 0;
      setTokenCountInp.value = String(Math.max(0, Math.min(999, cur + d)));
    });
  });
  document.querySelectorAll('.token-count-set-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!setTokenCountInp) return;
      const v = parseInt(btn.getAttribute('data-val'), 10) || 0;
      setTokenCountInp.value = String(Math.max(0, Math.min(999, v)));
    });
  });
  bind('btnSetTokenCountConfirm', () => applySetTokenCount());

  /* Player Counters & Card Counters Modals Wiring */
  bind('btnAddCustomPlayerCounter', () => addCustomPlayerCounter());
  const customPcInp = document.getElementById('customPlayerCounterInput');
  if (customPcInp) {
    customPcInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addCustomPlayerCounter(); }
    });
  }
  bind('btnAddCustomCardCounter', () => addCustomCardCounter());
  const customCcInp = document.getElementById('customCardCounterInput');
  if (customCcInp) {
    customCcInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addCustomCardCounter(); }
    });
  }

  /* Creature Combat Stats (Buffs & Marked Damage) Modal Wiring */
  document.querySelectorAll('.pt-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const inp = document.getElementById('cardPtModInput');
      if (inp) inp.value = btn.getAttribute('data-pt') || '';
    });
  });
  const cardDmgInp = document.getElementById('cardDamageInput');
  bind('btnCardDmgDec', () => {
    if (!cardDmgInp) return;
    cardDmgInp.value = String(Math.max(0, (parseInt(cardDmgInp.value, 10) || 0) - 1));
  });
  bind('btnCardDmgInc', () => {
    if (!cardDmgInp) return;
    cardDmgInp.value = String(Math.min(999, (parseInt(cardDmgInp.value, 10) || 0) + 1));
  });
  bind('btnSaveCardCombatStats', () => saveCardCombatStats());

  /* Fast Life Editor Modal Wiring */
  const lifeEditInp = document.getElementById('lifeEditInput');
  document.querySelectorAll('.life-delta-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!lifeEditInp) return;
      const cur = parseInt(lifeEditInp.value, 10) || 0;
      const d = parseInt(btn.getAttribute('data-delta'), 10) || 0;
      lifeEditInp.value = String(cur + d);
    });
  });
  bind('btnLifeModalDec', () => {
    if (!lifeEditInp) return;
    lifeEditInp.value = String((parseInt(lifeEditInp.value, 10) || 0) - 1);
  });
  bind('btnLifeModalInc', () => {
    if (!lifeEditInp) return;
    lifeEditInp.value = String((parseInt(lifeEditInp.value, 10) || 0) + 1);
  });
  bind('btnSaveLifeEdit', () => saveLifeEditModal());
  if (lifeEditInp) {
    lifeEditInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); saveLifeEditModal(); }
    });
  }
  updateSoundToggleUi();
  updateUndoButton();

  bind('btnAppConfirmOk', () => {
    const cb = appConfirmCallback;
    appConfirmCallback = null;
    closeModal('appConfirmModal');
    if (typeof cb === 'function') cb();
  });

  bind('btnReclaimOwnSeat', () => {
    returnControlOfSeat(mySeat);
    openPermissionsModal();
  });

  bind('btnRevealMyHandAll', () => {
    const owner = gameState.seats[mySeat];
    owner.handRevealedToAll = !owner.handRevealedToAll;
    renderAll();
    broadcastState();
    recordTableAction(owner.handRevealedToAll ? 'revealed their hand to the table' : 'hid their hand', 'inspect');
    showToast(owner.handRevealedToAll ? 'Your hand is now revealed to the table.' : 'Your hand is now private.');
  });

  bind('btnToggleTableHandReveal', () => {
    const owner = gameState.seats[mySeat];
    owner.handRevealedToAll = !owner.handRevealedToAll;
    openPermissionsModal();
    renderAll();
    broadcastState();
    recordTableAction(owner.handRevealedToAll ? 'revealed their hand to the table' : 'hid their hand', 'inspect');
  });
  bind('btnToggleTableTopReveal', () => {
    const owner = gameState.seats[mySeat];
    owner.playWithTopRevealed = !owner.playWithTopRevealed;
    openPermissionsModal();
    renderAll();
    broadcastState();
    recordTableAction(owner.playWithTopRevealed ? 'revealed top of their library' : 'hid top of their library', 'inspect');
  });
  bind('btnRevokeAllPerms', () => {
    const owner = gameState.seats[mySeat];
    owner.handRevealedToAll = false;
    owner.playWithTopRevealed = false;
    owner.controlledBy = null;
    owner.handViewers = [];
    owner.deckViewers = [];
    openPermissionsModal();
    renderAll();
    broadcastState();
    showToast('Reset all visibility permissions and reclaimed seat control.');
  });

  bindScrollButton(document.getElementById('btnHandScrollLeft'), () => document.getElementById('handCards'), -1);
  bindScrollButton(document.getElementById('btnHandScrollRight'), () => document.getElementById('handCards'), 1);

  initTableViewportDragPan();

  const toggleHandBtn = document.getElementById('btnToggleHandDrawer');
  if (toggleHandBtn) {
    toggleHandBtn.addEventListener('click', () => {
      const drawer = document.getElementById('handDrawer');
      if (!drawer) return;
      const collapsed = drawer.classList.toggle('is-collapsed');
      toggleHandBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      toggleHandBtn.innerHTML = collapsed ? '&#9652;' : '&#9662;';
      updateTablePanOverlayState();
    });
  }

  lastOrientationIsPortrait = isPortraitOrientation();
  updateFullscreenUI();
  updateTablePanOverlayState();

  const handDrawer = document.getElementById('handDrawer');
  if (handDrawer) {
    handDrawer.addEventListener('dragover', (e) => {
      if (!canControlSeat(activeSeat)) return;
      e.preventDefault();
      handDrawer.classList.add('drag-over');
    });
    handDrawer.addEventListener('dragleave', () => handDrawer.classList.remove('drag-over'));
    handDrawer.addEventListener('drop', (e) => {
      e.preventDefault();
      handDrawer.classList.remove('drag-over');
      if (!draggedCardInfo) return;
      handleCardDropOnTarget(handDrawer, draggedCardInfo.seatIdx, draggedCardInfo.zone, draggedCardInfo.cardId);
      draggedCardInfo = null;
    });
  }

  const zoomModal = document.getElementById('cardZoomModal');
  if (zoomModal) {
    zoomModal.addEventListener('click', closeCardZoom);
  }
  bind('btnCloseZoom', closeCardZoom);

  const filterInput = document.getElementById('zoneFilterInput');
  if (filterInput) {
    filterInput.addEventListener('input', () => {
      closeLibrarySearchContextMenu(false);
      renderZoneModalList();
    });
  }
  const zModalList = document.getElementById('zoneModalList');
  if (zModalList) {
    zModalList.addEventListener('scroll', () => {
      if (librarySearchCtxState.open) closeLibrarySearchContextMenu(false);
    }, { passive: true });
  }
  bind('btnZoneScrollUp', () => {
    closeLibrarySearchContextMenu(false);
    const zList = document.getElementById('zoneModalList');
    if (zList) zList.scrollBy({ top: -Math.max(180, Math.round(zList.clientHeight * 0.7)), behavior: 'smooth' });
  });
  bind('btnZoneScrollDown', () => {
    closeLibrarySearchContextMenu(false);
    const zList = document.getElementById('zoneModalList');
    if (zList) zList.scrollBy({ top: Math.max(180, Math.round(zList.clientHeight * 0.7)), behavior: 'smooth' });
  });

  document.querySelectorAll('.focus-seat-btn').forEach(btn => {
    btn.addEventListener('click', () => setBoardFocus(parseInt(btn.getAttribute('data-seat'), 10) || 0));
  });
  document.querySelectorAll('.view-seat-btn').forEach(btn => {
    btn.addEventListener('click', () => switchViewingSeat(parseInt(btn.getAttribute('data-seat'), 10) || 0));
  });
  document.querySelectorAll('.close-modal-btn').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-modal')));
  });

  checkUrlInviteParams();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', wireControls);
} else {
  wireControls();
}

const ESCAPE_MODAL_ORDER = [
  'combatDamageModal',
  'continuousEffectsModal',
  'lifeEditModal',
  'cardCombatStatsModal',
  'stackAbilityModal',
  'setTokenCountModal',
  'cardCountersModal',
  'playerCountersModal',
  'scrySurveilModal',
  'diceModal',
  'appConfirmModal',
  'tokenModal',
  'lookTopXModal',
  'cardZoomModal',
  'zoneModal',
  'importModal',
  'permModal',
  'cmdDmgModal',
  'syncModal'
];

document.addEventListener('keydown', (e) => {
  if (librarySearchCtxState.open) {
    const libMenu = document.getElementById('librarySearchCtxMenu');
    if (e.key === 'Escape') {
      e.preventDefault();
      closeLibrarySearchContextMenu(true);
      return;
    }
    if (e.key === 'Tab') {
      closeLibrarySearchContextMenu(false);
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const items = getEnabledLibrarySearchMenuItems(libMenu);
      if (!items.length) return;
      const curIdx = items.indexOf(document.activeElement);
      if (e.key === 'Home') focusLibrarySearchMenuItem(libMenu, 0);
      else if (e.key === 'End') focusLibrarySearchMenuItem(libMenu, items.length - 1);
      else if (e.key === 'ArrowDown') focusLibrarySearchMenuItem(libMenu, curIdx === -1 ? 0 : curIdx + 1);
      else if (e.key === 'ArrowUp') focusLibrarySearchMenuItem(libMenu, curIdx === -1 ? items.length - 1 : curIdx - 1);
      return;
    }
  }

  if (e.key === 'Escape') {
    const settingsMenu = document.getElementById('tableSettingsMenu');
    if (settingsMenu && settingsMenu.style.display !== 'none') {
      e.preventDefault();
      closeTableSettingsMenu(true);
      return;
    }
    const tableCtx = document.getElementById('ctxMenu');
    if (tableCtx && tableCtx.style.display !== 'none') {
      e.preventDefault();
      tableCtx.style.display = 'none';
      return;
    }
    for (const modalId of ESCAPE_MODAL_ORDER) {
      const mEl = document.getElementById(modalId);
      if (mEl && mEl.style.display === 'flex') {
        e.preventDefault();
        if (modalId === 'appConfirmModal') appConfirmCallback = null;
        if (modalId === 'cardZoomModal') closeCardZoom();
        else closeModal(modalId);
        return;
      }
    }
  }

  if (e.key === 'Escape' && combatUiState.mode !== 'idle') {
    e.preventDefault();
    resetCombatUiState();
    renderAll();
    return;
  }
  if (isSpectatorMode()) return;
  if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    performUndo();
    return;
  }
  if (e.key === 'F2') {
    e.preventDefault();
    passPriority();
    return;
  }
  if (e.key === 'F6') {
    e.preventDefault();
    toggleYieldTurn();
    return;
  }
  const anyModalOpen = ESCAPE_MODAL_ORDER.some(id => {
    const m = document.getElementById(id);
    return m && m.style.display === 'flex';
  });
  if (anyModalOpen) return;
  if (e.key === ' ' && !(document.activeElement && document.activeElement.tagName === 'BUTTON')) {
    e.preventDefault();
    if (Array.isArray(gameState.stack) && gameState.stack.length > 0) {
      resolveTopStack();
    } else {
      advanceGamePhase();
    }
    return;
  }
  if (e.key === ']') {
    e.preventDefault();
    toggleMtgoSidebar();
    return;
  }
  const fmt = getFmt();
  if (e.key.toLowerCase() === 'd') drawCard(getActionSeat());
  if (e.key.toLowerCase() === 'u') untapAll(getActionSeat());
  if (e.key.toLowerCase() === 'f') openZoneModal(getActionSeat(), 'library');
  if (e.key.toLowerCase() === 'l') openLayersModal();
  if (e.key === 'Escape' && roomMode !== 'FISHBOWL') {
    setBoardFocus(null);
  }
  if (roomMode !== 'FISHBOWL') {
    if (e.key === '1' && fmt.maxSeats >= 1) setBoardFocus(0);
    if (e.key === '2' && fmt.maxSeats >= 2) setBoardFocus(1);
    if (e.key === '3' && fmt.maxSeats >= 3) setBoardFocus(2);
    if (e.key === '4' && fmt.maxSeats >= 4) setBoardFocus(3);
    if (e.key === '0') setBoardFocus(null);
  }
});
