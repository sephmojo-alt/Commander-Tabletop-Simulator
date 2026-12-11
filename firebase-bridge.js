import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js';
import { getDatabase, ref, set, onValue, onDisconnect } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-database.js';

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

function getOrInitFirebaseApp() {
  const existing = getApps();
  if (existing && existing.length > 0) return existing[0];
  return initializeApp(FIREBASE_CONFIG);
}

export function createFirebaseRoomBridge(code, clientId, handlers = {}) {
  if (!FIREBASE_CONFIG.databaseURL || !code) return null;

  const app = getOrInitFirebaseApp();
  const db = getDatabase(app);
  const roomRef = ref(db, `rooms/${code}`);

  const seenJoins = new Map();
  const seenReady = new Map();
  let lastStagingTs = 0;
  let lastGameTs = 0;

  const reportError = (err) => {
    if (typeof handlers.onError === 'function') {
      handlers.onError(err);
    }
  };

  onValue(roomRef, (snap) => {
    const val = snap.val();
    if (!val) return;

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
      if (ts !== lastGameTs) {
        lastGameTs = ts;
        handlers.onGame(val.game);
      }
    }
  }, reportError);

  return {
    pushStaging(staging) {
      return set(ref(db, `rooms/${code}/staging`), {
        ...staging,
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
    pushGameState(payload, turnSeat, turnCount) {
      return set(ref(db, `rooms/${code}/game`), {
        payload,
        turnSeat,
        turnCount,
        _sender: clientId,
        updatedAt: Date.now()
      }).catch(reportError);
    },
    registerDisconnect(playerId) {
      if (!playerId) return;
      const presRef = ref(db, `rooms/${code}/presence/${playerId}`);
      onDisconnect(presRef).remove().catch(reportError);
      set(ref(db, `rooms/${code}/presence/${playerId}`), { online: true, lastSeen: Date.now() }).catch(reportError);
    }
  };
}
