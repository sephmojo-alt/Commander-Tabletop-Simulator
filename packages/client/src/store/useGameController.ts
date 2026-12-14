// ============================================================================
// @mind-sculptor/client — Dual-Mode Game Controller (Local Deterministic Engine + WS)
// ============================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createInitialGameState,
  decideNextAiAction,
  DeterministicTimeline,
  reduce,
  type GameAction,
  type GameFormat,
  type GameState
} from '@mind-sculptor/engine';

export type TransportMode = 'LOCAL' | 'WS';

export interface LobbyRoomSummary {
  roomId: string;
  name: string;
  format: GameFormat;
  bracket: string;
  turnTimerSec: number;
  players: Array<{ seatIdx: number; name: string; connected: boolean; isAI: boolean }>;
  maxSeats: number;
  allowSpectators: boolean;
  started: boolean;
}

export interface DraftPodState {
  draftId: string;
  packNumber: number;
  pickNumber: number;
  status: 'lobby' | 'drafting' | 'complete';
  seats: Array<{ seatIdx: number; name: string; pickedCount: number }>;
  currentPack: Array<{ id: string; name: string; manaCost: string; typeLine: string; img: string }>;
  myPool: Array<{ id: string; name: string; manaCost: string; typeLine: string; img: string }>;
  pairings: Array<{ round: number; seatA: number; seatB: number }>;
}

export function useGameController() {
  const [screen, setScreen] = useState<'lobby' | 'table' | 'draft'>('lobby');
  const [mode, setMode] = useState<TransportMode>('LOCAL');
  const [mySeat, setMySeat] = useState<number>(0);
  const [activeControlSeat, setActiveControlSeat] = useState<number>(0);
  const [roomId, setRoomId] = useState<string>('');
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [toast, setToast] = useState<string>('');
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [lobbyRooms, setLobbyRooms] = useState<LobbyRoomSummary[]>([]);
  const [draftState, setDraftState] = useState<DraftPodState | null>(null);

  const timelineRef = useRef<DeterministicTimeline | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 3200);
  }, []);

  const dispatch = useCallback((action: GameAction) => {
    if (mode === 'WS' && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'GAME_ACTION', roomId, action }));
      return;
    }
    const tl = timelineRef.current;
    if (!tl) return;
    const res = tl.dispatch(action);
    setGameState(res.state);
    if (res.warnings.length) {
      showToast(`⚠️ ${res.warnings[0]}`);
    }
  }, [mode, roomId, showToast]);

  const startLocalGame = useCallback((opts: {
    format: GameFormat;
    players: Array<{ name: string; isAI?: boolean }>;
    seed?: number;
  }) => {
    const init = createInitialGameState({
      format: opts.format,
      seed: opts.seed ?? Math.floor(Math.random() * 1_000_000),
      players: opts.players
    });
    const tl = new DeterministicTimeline(init, reduce);
    timelineRef.current = tl;
    setMode('LOCAL');
    setRoomId('LOCAL');
    setMySeat(0);
    setActiveControlSeat(0);
    setGameState(tl.getState());
    setScreen('table');
  }, []);

  const undoLocal = useCallback((steps = 1) => {
    const tl = timelineRef.current;
    if (!tl) return;
    const next = tl.undoSteps(steps);
    setGameState(next);
    showToast(`Rolled back to seq #${next.seq}.`);
  }, [showToast]);

  const loadSnapshotState = useCallback((snapshot: GameState) => {
    const tl = new DeterministicTimeline(snapshot, reduce);
    timelineRef.current = tl;
    setMode('LOCAL');
    setGameState(tl.getState());
    showToast('Loaded saved GameState snapshot.');
  }, [showToast]);

  const exportReplayBundle = useCallback(() => {
    const tl = timelineRef.current;
    if (tl) return tl.exportReplay();
    return { initialState: gameState, actions: [] };
  }, [gameState]);

  // Automatic AI Bot turn driver in Local Mode!
  useEffect(() => {
    if (mode !== 'LOCAL' || screen !== 'table' || !gameState || gameState.winnerSeat !== null) return;
    const aiSeats = gameState.players.filter(p => p.isAI && !p.lost).map(p => p.seatIdx);
    if (!aiSeats.length) return;

    // Check if any AI has a pending prompt, blocking decision, or holds priority
    let actingAiSeat: number | null = null;
    for (const sIdx of aiSeats) {
      const hasPrompt = gameState.prompts.some(p =>
        (p.kind === 'LEGEND_RULE' && p.seatIdx === sIdx) ||
        (p.kind === 'REPLACEMENT_CHOICE' && p.seatIdx === sIdx) ||
        (p.kind === 'ROLLBACK_VOTE' && p.requiredSeats.includes(sIdx) && !p.approvals.includes(sIdx))
      );
      if (hasPrompt) { actingAiSeat = sIdx; break; }
      if (gameState.triggerQueue.some(t => t.controllerSeat === sIdx)) { actingAiSeat = sIdx; break; }
      if (gameState.priority.holderSeat === sIdx) { actingAiSeat = sIdx; break; }
    }

    if (actingAiSeat === null) return;
    const action = decideNextAiAction(gameState, actingAiSeat);
    if (!action) return;

    const timer = window.setTimeout(() => {
      dispatch(action);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [mode, screen, gameState, dispatch]);

  // Connect to Authoritative WebSocket Server
  const connectServer = useCallback((wsUrl: string, playerName: string) => {
    if (wsRef.current) {
      try { wsRef.current.close(); } catch {}
    }
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      ws.send(JSON.stringify({ type: 'HELLO', playerName }));
      ws.send(JSON.stringify({ type: 'LIST_ROOMS' }));
      showToast('Connected to Authoritative Server.');
    };
    ws.onclose = () => {
      setWsConnected(false);
    };
    ws.onerror = () => {
      showToast('Could not connect to WebSocket server (start `npm run dev:server`).');
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'ROOMS_LIST') {
          setLobbyRooms(msg.rooms || []);
        } else if (msg.type === 'ROOM_JOINED') {
          setMode('WS');
          setRoomId(msg.roomId);
          setMySeat(msg.seatIdx ?? 0);
          setActiveControlSeat(msg.seatIdx ?? 0);
          if (msg.reconnectToken) {
            try { sessionStorage.setItem(`mindsculptor_reconnect_${msg.roomId}`, msg.reconnectToken); } catch {}
          }
          if (msg.state) {
            setGameState(msg.state);
            setScreen('table');
          }
        } else if (msg.type === 'STATE_SYNC') {
          setGameState(msg.state);
          if (screen !== 'table') setScreen('table');
        } else if (msg.type === 'DRAFT_SYNC') {
          setDraftState(msg.draft);
          setScreen('draft');
        } else if (msg.type === 'ERROR' || msg.type === 'NOTICE') {
          showToast(msg.message || 'Server notice');
        }
      } catch {}
    };
  }, [screen, showToast]);

  const sendServerMsg = useCallback((payload: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    } else {
      showToast('Not connected to server.');
    }
  }, [showToast]);

  const leaveToLobby = useCallback(() => {
    setScreen('lobby');
    setGameState(null);
    setDraftState(null);
  }, []);

  return {
    screen,
    setScreen,
    mode,
    mySeat,
    activeControlSeat,
    setActiveControlSeat,
    roomId,
    gameState,
    toast,
    showToast,
    dispatch,
    startLocalGame,
    undoLocal,
    loadSnapshotState,
    exportReplayBundle,
    wsConnected,
    lobbyRooms,
    draftState,
    connectServer,
    sendServerMsg,
    leaveToLobby
  };
}
