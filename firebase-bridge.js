import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js';
import { getDatabase, ref, set, update, onValue, onDisconnect } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-database.js';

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

export function createFirebaseRoomBridge(code, clientId, handlers = {}) {
  if (!FIREBASE_CONFIG.databaseURL || !code) return null;

  const app = initializeApp(FIREBASE_CONFIG);
  const db = getDatabase(app);
  const roomRef = ref(db, `rooms/${code}`);

  onValue(roomRef, (snap) => {
    const val = snap.val();
    if (!val) return;

    if (val.staging && val.staging._sender !== clientId && typeof handlers.onStaging === 'function') {
      handlers.onStaging(val.staging);
    }

    if (val.joins && typeof handlers.onPlayerJoin === 'function') {
      Object.values(val.joins).forEach((joinEntry) => {
        if (joinEntry && joinEntry.player && joinEntry.player.id !== clientId) {
          handlers.onPlayerJoin(joinEntry.player);
        }
      });
    }

    if (val.readyFlags && typeof handlers.onReadyChange === 'function') {
      Object.entries(val.readyFlags).forEach(([pid, rObj]) => {
        if (pid !== clientId && rObj && typeof rObj.ready === 'boolean') {
          handlers.onReadyChange(pid, rObj.ready);
        }
      });
    }

    if (val.game && val.game._sender !== clientId && typeof handlers.onGame === 'function') {
      handlers.onGame(val.game);
    }
  });

  return {
    pushStaging(staging) {
      set(ref(db, `rooms/${code}/staging`), {
        ...staging,
        _sender: clientId,
        updatedAt: Date.now()
      }).catch(() => {});
    },
    pushPlayerJoin(player) {
      if (!player || !player.id) return;
      set(ref(db, `rooms/${code}/joins/${player.id}`), {
        player,
        _sender: clientId,
        updatedAt: Date.now()
      }).catch(() => {});
    },
    pushPlayerReady(playerId, ready) {
      if (!playerId) return;
      set(ref(db, `rooms/${code}/readyFlags/${playerId}`), {
        ready: Boolean(ready),
        _sender: clientId,
        updatedAt: Date.now()
      }).catch(() => {});
    },
    pushGameState(payload, turnSeat, turnCount) {
      set(ref(db, `rooms/${code}/game`), {
        payload,
        turnSeat,
        turnCount,
        _sender: clientId,
        updatedAt: Date.now()
      }).catch(() => {});
    },
    registerDisconnect(playerId) {
      if (!playerId) return;
      const presRef = ref(db, `rooms/${code}/presence/${playerId}`);
      onDisconnect(presRef).remove().catch(() => {});
      set(ref(db, `rooms/${code}/presence/${playerId}`), { online: true, lastSeen: Date.now() }).catch(() => {});
    }
  };
}
