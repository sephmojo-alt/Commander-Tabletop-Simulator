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
  type GameState,
  type MatchBestOf
} from '@mind-sculptor/engine';
import { playSound } from '../services/sound.js';

export type TransportMode = 'LOCAL' | 'WS';

export interface LobbyRoomSummary {
  roomId: string;
  name: string;
  format: GameFormat;
  bestOf?: MatchBestOf;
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

/**
 * Resolves the default WebSocket server URL:
 * - On the unified single-port production server, connects to the exact same origin (ws:// or wss://).
 * - On Vite dev server port 5173, falls back to local Node server ws://127.0.0.1:8787.
 */
export function getDefaultWsUrl(): string {
  if (typeof window === 'undefined') return 'ws://127.0.0.1:8787';
  const { protocol, host, port } = window.location;
  if (port === '5173' || port === '4173' || protocol === 'file:') {
    return 'ws://127.0.0.1:8787';
  }
  const wsProto = protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${host}`;
}

function updateRoomUrlParam(roomId: string | null): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    if (roomId && roomId !== 'LOCAL') {
      url.searchParams.set('room', roomId);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  } catch {}
}

export function useGameController() {
  const [screen, setScreen] = useState<'lobby' | 'table' | 'draft'>('lobby');
  const [mode, setMode] = useState<TransportMode>('LOCAL');
  const [mySeat, setMySeat] = useState<number | null>(0);
  const [activeControlSeat, setActiveControlSeat] = useState<number>(0);
  const [roomId, setRoomId] = useState<string>('');
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [toast, setToast] = useState<string>('');
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [lobbyRooms, setLobbyRooms] = useState<LobbyRoomSummary[]>([]);
  const [draftState, setDraftState] = useState<DraftPodState | null>(null);
  const [turnDeadlineMs, setTurnDeadlineMs] = useState<number | null>(null);
  const [openSeats, setOpenSeats] = useState<number>(0);

  const timelineRef = useRef<DeterministicTimeline | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastPromptCountRef = useRef<number>(0);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 3200);
  }, []);

  // Play prompt chime when a new interactive prompt arrives
  useEffect(() => {
    const count = gameState?.prompts.length || 0;
    if (count > lastPromptCountRef.current) {
      playSound('prompt');
    }
    lastPromptCountRef.current = count;
  }, [gameState?.prompts.length]);

  const dispatch = useCallback((action: GameAction) => {
    if (action.type === 'CAST_SPELL' || action.type === 'ACTIVATE_ABILITY') playSound('cast');
    else if (action.type === 'RESOLVE_TOP_STACK') playSound('resolve');
    else if (action.type === 'DECLARE_ATTACKER') playSound('attack');
    else if (action.type === 'DRAW_CARD') playSound('draw');
    else if (action.type === 'PASS_TURN') playSound('turn');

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
    bestOf?: MatchBestOf;
    preGame?: boolean;
    rulesMode?: 'STRICT' | 'SANDBOX';
    seed?: number;
  }) => {
    const init = createInitialGameState({
      format: opts.format,
      bestOf: opts.bestOf,
      preGame: opts.preGame ?? true,
      rulesMode: opts.rulesMode,
      seed: opts.seed ?? Math.floor(Math.random() * 1_000_000),
      players: opts.players
    });
    const tl = new DeterministicTimeline(init, reduce);
    timelineRef.current = tl;
    setMode('LOCAL');
    setRoomId('LOCAL');
    setMySeat(0);
    setActiveControlSeat(0);
    setTurnDeadlineMs(null);
    setOpenSeats(0);
    updateRoomUrlParam(null);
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
    setMySeat(0);
    setActiveControlSeat(0);
    setGameState(tl.getState());
    showToast('Loaded saved GameState snapshot.');
  }, [showToast]);

  const exportReplayBundle = useCallback(() => {
    const tl = timelineRef.current;
    if (tl) return tl.exportReplay();
    return { initialState: gameState, actions: [] };
  }, [gameState]);

  // Automatic AI Bot turn driver in Local Mode (handles gameplay, draw offers, and Bo3 play/draw choices)!
  useEffect(() => {
    if (mode !== 'LOCAL' || screen !== 'table' || !gameState || gameState.match.status === 'COMPLETE') return;
    const aiSeats = gameState.players.filter(p => p.isAI).map(p => p.seatIdx);
    if (!aiSeats.length) return;

    let actingAiSeat: number | null = null;
    for (const sIdx of aiSeats) {
      if (gameState.match.drawOffer && !gameState.match.drawOffer.acceptedSeats.includes(sIdx)) {
        actingAiSeat = sIdx;
        break;
      }
      if (gameState.match.status === 'BETWEEN_GAMES') {
        if (gameState.match.playDrawChooserSeat === sIdx) {
          actingAiSeat = sIdx;
          break;
        }
        continue;
      }
      if (gameState.players[sIdx]?.lost || gameState.winnerSeat !== null || gameState.gameIsDraw) continue;
      const hasPrompt = gameState.prompts.some(p =>
        (p.kind === 'MULLIGAN_DECISION' && p.seatIdx === sIdx) ||
        (p.kind === 'HAND_CHOICE' && p.seatIdx === sIdx) ||
        (p.kind === 'SCRY_SURVEIL' && p.seatIdx === sIdx) ||
        (p.kind === 'TUTOR_LIBRARY' && p.seatIdx === sIdx) ||
        (p.kind === 'MAY_TRIGGER' && p.seatIdx === sIdx) ||
        (p.kind === 'COMMANDER_ZONE_CHOICE' && p.seatIdx === sIdx) ||
        (p.kind === 'SHOCKLAND_CHOICE' && p.seatIdx === sIdx) ||
        (p.kind === 'READ_AHEAD_CHOICE' && p.seatIdx === sIdx) ||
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

  // Connect to Authoritative WebSocket Server (optionally auto-joining an invite roomId!)
  const connectServer = useCallback((wsUrl: string, playerName: string, autoJoinRoomId?: string) => {
    try {
      if (playerName && playerName.trim()) {
        localStorage.setItem('mindsculptor_player_name', playerName.trim());
      }
    } catch {}
    if (wsRef.current) {
      try { wsRef.current.close(); } catch {}
    }
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      ws.send(JSON.stringify({ type: 'HELLO', playerName }));
      ws.send(JSON.stringify({ type: 'LIST_ROOMS' }));
      if (autoJoinRoomId) {
        let savedToken = '';
        try { savedToken = sessionStorage.getItem(`mindsculptor_reconnect_${autoJoinRoomId}`) || ''; } catch {}
        ws.send(JSON.stringify({
          type: 'JOIN_OR_RECONNECT',
          roomId: autoJoinRoomId,
          reconnectToken: savedToken || undefined
        }));
      } else {
        showToast('Connected to Authoritative Server.');
      }
    };
    ws.onclose = () => {
      setWsConnected(false);
    };
    ws.onerror = () => {
      if (!autoJoinRoomId) {
        showToast('Could not connect to WebSocket server (start `npm run dev:server`).');
      }
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'ROOMS_LIST') {
          setLobbyRooms(msg.rooms || []);
        } else if (msg.type === 'ROOM_JOINED') {
          setMode('WS');
          setRoomId(msg.roomId);
          setMySeat(msg.seatIdx ?? null);
          setActiveControlSeat(msg.seatIdx ?? 0);
          setTurnDeadlineMs(typeof msg.turnDeadlineMs === 'number' ? msg.turnDeadlineMs : null);
          setOpenSeats(typeof msg.openSeats === 'number' ? msg.openSeats : 0);
          updateRoomUrlParam(msg.roomId);
          if (msg.reconnectToken) {
            try { sessionStorage.setItem(`mindsculptor_reconnect_${msg.roomId}`, msg.reconnectToken); } catch {}
          }
          if (msg.state) {
            setGameState(msg.state);
            setScreen('table');
          }
          if (msg.seatIdx === null) {
            showToast(`Spectating room ${msg.roomId}`);
          }
        } else if (msg.type === 'STATE_SYNC') {
          setGameState(msg.state);
          if (typeof msg.turnDeadlineMs === 'number' || msg.turnDeadlineMs === null) {
            setTurnDeadlineMs(msg.turnDeadlineMs);
          }
          if (typeof msg.openSeats === 'number') {
            setOpenSeats(msg.openSeats);
          }
          setScreen(cur => (cur !== 'table' ? 'table' : cur));
        } else if (msg.type === 'DRAFT_SYNC') {
          setDraftState(msg.draft);
          setScreen('draft');
        } else if (msg.type === 'ERROR' || msg.type === 'NOTICE') {
          showToast(msg.message || 'Server notice');
        }
      } catch {}
    };
  }, [showToast]);

  // Auto-join ?room=RM_... invite links OR auto-connect on unified production server!
  const didAutoBootRef = useRef(false);
  useEffect(() => {
    if (didAutoBootRef.current || typeof window === 'undefined') return;
    didAutoBootRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const inviteRoom = params.get('room');
    const defaultUrl = getDefaultWsUrl();
    const isUnifiedSameOrigin = window.location.port !== '5173' && window.location.protocol !== 'file:';
    let savedName = 'Pilot 1';
    try { savedName = localStorage.getItem('mindsculptor_player_name') || 'Pilot 1'; } catch {}
    if (inviteRoom) {
      connectServer(defaultUrl, savedName, inviteRoom);
    } else if (isUnifiedSameOrigin) {
      connectServer(defaultUrl, savedName);
    }
  }, [connectServer]);

  const sendServerMsg = useCallback((payload: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    } else {
      showToast('Not connected to server.');
    }
  }, [showToast]);

  const claimOpenSeat = useCallback(() => {
    if (mode !== 'WS' || !roomId) return;
    sendServerMsg({ type: 'CLAIM_SEAT', roomId });
  }, [mode, roomId, sendServerMsg]);

  const copyInviteLink = useCallback(() => {
    if (typeof window === 'undefined' || !roomId || roomId === 'LOCAL') return;
    const url = new URL(window.location.href);
    url.searchParams.set('room', roomId);
    navigator.clipboard?.writeText(url.toString()).catch(() => {});
    showToast(`Copied invite link for ${roomId}!`);
  }, [roomId, showToast]);

  const leaveToLobby = useCallback(() => {
    setScreen('lobby');
    setGameState(null);
    setDraftState(null);
    setTurnDeadlineMs(null);
    updateRoomUrlParam(null);
  }, []);

  return {
    screen,
    setScreen,
    mode,
    mySeat,
    isSpectator: mode === 'WS' && mySeat === null,
    openSeats,
    turnDeadlineMs,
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
    claimOpenSeat,
    copyInviteLink,
    leaveToLobby
  };
}
