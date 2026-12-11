import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js';
import { getDatabase, ref, set, onValue, onDisconnect } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-database.js';

// Paste your Firebase Web App config here once created in Firebase Console:
export const FIREBASE_CONFIG = {
  apiKey: "",
  authDomain: "",
  databaseURL: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: ""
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
      set(presRef, { online: true, lastSeen: Date.now() }).catch(() => {});
    }
  };
}
