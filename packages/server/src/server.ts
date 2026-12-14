// ============================================================================
// @mind-sculptor/server — Unified Authoritative HTTP + WebSocket Game Server
//   - Serves both the built React client (SPA) AND WebSockets on one single port!
//   - Canonical GameState via @mind-sculptor/engine DeterministicTimeline
//   - Per-seat sanitized hidden-information views (anti-cheat!)
//   - Custom lobbies, live turn timers, shareable ?room= invite links (JOIN_OR_RECONNECT)
//   - Reconnection tokens, AI drop-in & Spectator -> Claim Open Seat (CLAIM_SEAT)
//   - Native Pod Draft simulator
// ============================================================================

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import {
  createInitialGameState,
  decideNextAiAction,
  DeterministicTimeline,
  FORMAT_RULES,
  reduce,
  sanitizeStateForViewer,
  type GameAction,
  type GameFormat,
  type MatchBestOf,
  type RulesMode
} from '@mind-sculptor/engine';

const STRICT_BLOCKED_WS_ACTIONS = new Set<GameAction['type']>([
  'SPAWN_SANDBOX_CARD',
  'ADJUST_LIFE',
  'MOVE_CARD',
  'ADD_COUNTERS',
  'ADD_PLAYER_COUNTERS',
  'CREATE_TOKEN',
  'ATTACH_CARD',
  'TRANSFORM_CARD',
  'ADD_MANUAL_CONTINUOUS_EFFECT',
  'TOGGLE_CONTINUOUS_EFFECT',
  'REMOVE_MANUAL_CONTINUOUS_EFFECT',
  'SET_RULES_MODE',
  'COUNTER_STACK_ITEM',
  'RESOLVE_TOP_STACK',
  'DRAW_CARD',
  'UNTAP_ALL',
  'SHUFFLE_LIBRARY',
  'MILL_CARDS',
  'MANUAL_SCRY_SURVEIL',
  'DEAL_DAMAGE',
  'TAP_CARD',
  'ADD_MANA'
]);
import { createDraftPod, projectDraftForSeat, submitDraftPick, type DraftPod } from './draft.js';

interface ClientSession {
  id: string;
  name: string;
  ws: WebSocket;
  roomId: string | null;
  seatIdx: number | null; // null = spectator
  draftId: string | null;
}

interface RoomSeatMeta {
  seatIdx: number;
  clientId: string | null;
  name: string;
  reconnectToken: string;
  connected: boolean;
  isAI: boolean;
}

interface GameRoom {
  roomId: string;
  name: string;
  format: GameFormat;
  bestOf: MatchBestOf;
  bracket: string;
  turnTimerSec: number;
  turnDeadlineMs: number | null;
  lastTrackedTurn: number;
  lastTrackedSeat: number;
  allowSpectators: boolean;
  maxSeats: number;
  hostClientId: string;
  seats: RoomSeatMeta[];
  spectatorIds: Set<string>;
  timeline: DeterministicTimeline;
}

export interface AuthoritativeServerOptions {
  host?: string;
  staticDir?: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function genId(prefix: string): string {
  return `${prefix}_${randomBytes(3).toString('hex').toUpperCase()}`;
}

function getDefaultStaticDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '../../client/dist');
}

export function createAuthoritativeServer(port = 8787, opts: AuthoritativeServerOptions = {}) {
  const host = opts.host || process.env.HOST || '127.0.0.1';
  const staticDir = opts.staticDir ?? getDefaultStaticDir();
  const startedAt = Date.now();

  const clients = new Map<string, ClientSession>();
  const rooms = new Map<string, GameRoom>();
  const drafts = new Map<string, DraftPod>();

  const handleHttpRequest = (req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    if (pathname === '/health') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end(
        JSON.stringify({
          ok: true,
          service: 'mind-sculptor',
          rooms: rooms.size,
          clients: clients.size,
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000)
        })
      );
      return;
    }

    // Serve built Vite client bundle (SPA fallback) when dist exists
    if (existsSync(staticDir)) {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const safeRel = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
      let filePath = resolve(staticDir, safeRel);

      if (!filePath.startsWith(resolve(staticDir))) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = resolve(staticDir, 'index.html');
      }

      if (existsSync(filePath) && !statSync(filePath).isDirectory()) {
        const ext = extname(filePath).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        const isHashedAsset = pathname.startsWith('/assets/');
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache'
        });
        res.end(readFileSync(filePath));
        return;
      }
    }

    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Mind Sculptor Authoritative Server Online. Build @mind-sculptor/client to serve the web UI here.');
  };

  const httpServer = createServer(handleHttpRequest);
  const wss = new WebSocketServer({ server: httpServer });
  httpServer.listen(port, host);

  const send = (ws: WebSocket, msg: Record<string, unknown>) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  const refreshTurnDeadlineIfNeeded = (room: GameRoom) => {
    const st = room.timeline.getState();
    if (room.turnTimerSec <= 0) {
      room.turnDeadlineMs = null;
      return;
    }
    if (
      room.turnDeadlineMs === null ||
      st.turnNumber !== room.lastTrackedTurn ||
      st.activeSeat !== room.lastTrackedSeat
    ) {
      room.lastTrackedTurn = st.turnNumber;
      room.lastTrackedSeat = st.activeSeat;
      room.turnDeadlineMs = Date.now() + room.turnTimerSec * 1000;
    }
  };

  const countOpenSeats = (room: GameRoom) => room.seats.filter(s => !s.clientId && !s.isAI).length;

  const getRoomsSummary = () =>
    Array.from(rooms.values()).map(r => ({
      roomId: r.roomId,
      name: r.name,
      format: r.format,
      bestOf: r.bestOf,
      bracket: r.bracket,
      turnTimerSec: r.turnTimerSec,
      maxSeats: r.maxSeats,
      allowSpectators: r.allowSpectators,
      started: true,
      players: r.seats.map(s => ({
        seatIdx: s.seatIdx,
        name: s.name,
        connected: s.connected,
        isAI: s.isAI
      }))
    }));

  const broadcastLobbyList = () => {
    const payload = { type: 'ROOMS_LIST', rooms: getRoomsSummary() };
    for (const c of clients.values()) {
      send(c.ws, payload);
    }
  };

  const broadcastRoomState = (room: GameRoom) => {
    refreshTurnDeadlineIfNeeded(room);
    const canonical = room.timeline.getState();
    const openSeats = countOpenSeats(room);

    // Send per-seat sanitized state to each connected player!
    for (const seat of room.seats) {
      if (!seat.clientId) continue;
      const client = clients.get(seat.clientId);
      if (client) {
        send(client.ws, {
          type: 'STATE_SYNC',
          roomId: room.roomId,
          turnDeadlineMs: room.turnDeadlineMs,
          openSeats,
          state: sanitizeStateForViewer(canonical, seat.seatIdx)
        });
      }
    }

    // Send strictly hidden-info-stripped spectator view to all spectators!
    if (room.spectatorIds.size > 0) {
      const specView = sanitizeStateForViewer(canonical, null);
      for (const specId of room.spectatorIds) {
        const spec = clients.get(specId);
        if (spec) {
          send(spec.ws, {
            type: 'STATE_SYNC',
            roomId: room.roomId,
            turnDeadlineMs: room.turnDeadlineMs,
            openSeats,
            state: specView
          });
        }
      }
    }
  };

  const stepAiSeatsInRoom = (room: GameRoom) => {
    let guard = 0;
    while (guard++ < 16) {
      const state = room.timeline.getState();
      if (state.match.status === 'COMPLETE') break;

      let acted = false;
      for (const seatMeta of room.seats) {
        if (!seatMeta.isAI) continue;
        const action = decideNextAiAction(state, seatMeta.seatIdx);
        if (action) {
          room.timeline.dispatch(action);
          acted = true;
          break;
        }
      }
      if (!acted) break;
    }
  };

  const assignClientToSeat = (room: GameRoom, session: ClientSession, seat: RoomSeatMeta) => {
    room.spectatorIds.delete(session.id);
    seat.clientId = session.id;
    seat.name = session.name;
    seat.connected = true;
    seat.isAI = false;
    const player = room.timeline.getState().players[seat.seatIdx];
    if (player) {
      player.name = session.name;
      player.isAI = false;
    }
    session.roomId = room.roomId;
    session.seatIdx = seat.seatIdx;

    refreshTurnDeadlineIfNeeded(room);
    send(session.ws, {
      type: 'ROOM_JOINED',
      roomId: room.roomId,
      seatIdx: seat.seatIdx,
      reconnectToken: seat.reconnectToken,
      turnDeadlineMs: room.turnDeadlineMs,
      openSeats: countOpenSeats(room),
      state: sanitizeStateForViewer(room.timeline.getState(), seat.seatIdx)
    });
    broadcastRoomState(room);
    broadcastLobbyList();
  };

  wss.on('connection', ws => {
    const clientId = genId('CLI');
    const session: ClientSession = {
      id: clientId,
      name: `Pilot-${clientId.slice(-4)}`,
      ws,
      roomId: null,
      seatIdx: null,
      draftId: null
    };
    clients.set(clientId, session);

    ws.on('message', raw => {
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }

      switch (msg.type) {
        case 'HELLO': {
          if (typeof msg.playerName === 'string' && msg.playerName.trim()) {
            session.name = msg.playerName.trim().slice(0, 28);
          }
          send(ws, { type: 'WELCOME', clientId: session.id, playerName: session.name });
          break;
        }

        case 'LIST_ROOMS': {
          send(ws, { type: 'ROOMS_LIST', rooms: getRoomsSummary() });
          break;
        }

        case 'CREATE_ROOM': {
          const format: GameFormat = FORMAT_RULES[msg.format as GameFormat] ? msg.format : 'STANDARD';
          const rules = FORMAT_RULES[format];
          const requestedBestOf: MatchBestOf =
            msg.bestOf === 1 || msg.bestOf === 3 || msg.bestOf === 5
              ? msg.bestOf
              : rules.defaultBestOf;
          const bestOf: MatchBestOf = rules.maxSeats > 2 ? 1 : requestedBestOf;
          const rulesMode: RulesMode =
            msg.rulesMode === 'SANDBOX' || msg.rulesMode === 'STRICT'
              ? msg.rulesMode
              : format === 'SANDBOX'
                ? 'SANDBOX'
                : 'STRICT';
          const roomId = genId('RM');
          const init = createInitialGameState({
            id: roomId,
            format,
            bestOf,
            preGame: Boolean(msg.preGame),
            rulesMode,
            seed: typeof msg.seed === 'number' ? msg.seed : Date.now(),
            players: Array.from({ length: rules.maxSeats }, (_, i) => ({
              id: i === 0 ? session.id : `open_${i}`,
              name: i === 0 ? session.name : `Open Seat ${i + 1}`,
              isAI: false
            }))
          });
          const seats: RoomSeatMeta[] = Array.from({ length: rules.maxSeats }, (_, i) => ({
            seatIdx: i,
            clientId: i === 0 ? session.id : null,
            name: i === 0 ? session.name : `Open Seat ${i + 1}`,
            reconnectToken: randomBytes(12).toString('hex'),
            connected: i === 0,
            isAI: false
          }));
          const turnTimerSec = Number(msg.turnTimerSec) >= 0 ? Number(msg.turnTimerSec) : 120;
          const room: GameRoom = {
            roomId,
            name: String(msg.name || `${session.name}'s Table`).slice(0, 48),
            format,
            bestOf,
            bracket: String(msg.bracket || 'Casual'),
            turnTimerSec: turnTimerSec || 120,
            turnDeadlineMs: (turnTimerSec || 120) > 0 ? Date.now() + (turnTimerSec || 120) * 1000 : null,
            lastTrackedTurn: init.turnNumber,
            lastTrackedSeat: init.activeSeat,
            allowSpectators: msg.allowSpectators !== false,
            maxSeats: rules.maxSeats,
            hostClientId: session.id,
            seats,
            spectatorIds: new Set(),
            timeline: new DeterministicTimeline(init, reduce)
          };
          rooms.set(roomId, room);
          session.roomId = roomId;
          session.seatIdx = 0;

          send(ws, {
            type: 'ROOM_JOINED',
            roomId,
            seatIdx: 0,
            reconnectToken: seats[0].reconnectToken,
            turnDeadlineMs: room.turnDeadlineMs,
            openSeats: countOpenSeats(room),
            state: sanitizeStateForViewer(room.timeline.getState(), 0)
          });
          broadcastLobbyList();
          break;
        }

        case 'JOIN_ROOM': {
          const room = rooms.get(String(msg.roomId || ''));
          if (!room) {
            send(ws, { type: 'ERROR', message: 'Room not found.' });
            return;
          }
          const openSeat = room.seats.find(s => !s.clientId && !s.isAI);
          if (!openSeat) {
            send(ws, { type: 'ERROR', message: 'Room is full (you can spectate instead).' });
            return;
          }
          assignClientToSeat(room, session, openSeat);
          break;
        }

        case 'JOIN_OR_RECONNECT': {
          const room = rooms.get(String(msg.roomId || ''));
          if (!room) {
            send(ws, { type: 'ERROR', message: `Room ${msg.roomId || ''} not found.` });
            return;
          }
          const token = String(msg.reconnectToken || '');
          if (token) {
            const matchedSeat = room.seats.find(s => s.reconnectToken === token);
            if (matchedSeat) {
              assignClientToSeat(room, session, matchedSeat);
              return;
            }
          }
          const openSeat = room.seats.find(s => !s.clientId && !s.isAI);
          if (openSeat) {
            assignClientToSeat(room, session, openSeat);
            return;
          }
          if (room.allowSpectators) {
            room.spectatorIds.add(session.id);
            session.roomId = room.roomId;
            session.seatIdx = null;
            refreshTurnDeadlineIfNeeded(room);
            send(ws, {
              type: 'ROOM_JOINED',
              roomId: room.roomId,
              seatIdx: null,
              turnDeadlineMs: room.turnDeadlineMs,
              openSeats: countOpenSeats(room),
              state: sanitizeStateForViewer(room.timeline.getState(), null)
            });
            return;
          }
          send(ws, { type: 'ERROR', message: 'Room is full and spectators are disabled.' });
          break;
        }

        case 'SPECTATE_ROOM': {
          const room = rooms.get(String(msg.roomId || ''));
          if (!room || !room.allowSpectators) {
            send(ws, { type: 'ERROR', message: 'Room unavailable for spectators.' });
            return;
          }
          room.spectatorIds.add(session.id);
          session.roomId = room.roomId;
          session.seatIdx = null;
          refreshTurnDeadlineIfNeeded(room);
          send(ws, {
            type: 'ROOM_JOINED',
            roomId: room.roomId,
            seatIdx: null,
            turnDeadlineMs: room.turnDeadlineMs,
            openSeats: countOpenSeats(room),
            state: sanitizeStateForViewer(room.timeline.getState(), null)
          });
          break;
        }

        case 'CLAIM_SEAT': {
          const room = rooms.get(String(msg.roomId || session.roomId || ''));
          if (!room) {
            send(ws, { type: 'ERROR', message: 'Room not found.' });
            return;
          }
          if (session.seatIdx !== null) {
            send(ws, { type: 'NOTICE', message: `You are already seated at Seat ${session.seatIdx + 1}.` });
            return;
          }
          const requestedIdx = typeof msg.seatIdx === 'number' ? msg.seatIdx : null;
          const targetSeat =
            requestedIdx !== null
              ? room.seats[requestedIdx] && !room.seats[requestedIdx].clientId && !room.seats[requestedIdx].isAI
                ? room.seats[requestedIdx]
                : null
              : room.seats.find(s => !s.clientId && !s.isAI) || null;
          if (!targetSeat) {
            send(ws, { type: 'ERROR', message: 'No open seat available to claim right now.' });
            return;
          }
          assignClientToSeat(room, session, targetSeat);
          break;
        }

        case 'RECONNECT': {
          const room = rooms.get(String(msg.roomId || ''));
          const token = String(msg.reconnectToken || '');
          const seat = room?.seats.find(s => s.reconnectToken === token);
          if (!room || !seat) {
            send(ws, { type: 'ERROR', message: 'Invalid reconnect token.' });
            return;
          }
          assignClientToSeat(room, session, seat);
          break;
        }

        case 'TAKEOVER_WITH_AI': {
          const room = rooms.get(String(msg.roomId || session.roomId || ''));
          const targetSeat = Number(msg.seatIdx);
          if (!room || !room.seats[targetSeat]) return;
          const s = room.seats[targetSeat];
          s.isAI = true;
          s.clientId = null;
          s.connected = false;
          room.timeline.getState().players[targetSeat].isAI = true;
          stepAiSeatsInRoom(room);
          broadcastRoomState(room);
          broadcastLobbyList();
          break;
        }

        case 'GAME_ACTION': {
          const room = rooms.get(String(msg.roomId || session.roomId || ''));
          if (!room) return;
          if (session.seatIdx === null) {
            send(ws, { type: 'ERROR', message: 'Spectators cannot perform game actions.' });
            return;
          }
          const action = msg.action as GameAction;
          if (!action || typeof action.type !== 'string') return;
          const isStrictRoom = room.timeline.getState().rulesMode === 'STRICT';
          if (isStrictRoom && STRICT_BLOCKED_WS_ACTIONS.has(action.type)) {
            send(ws, {
              type: 'NOTICE',
              message: `Action "${action.type}" is disabled in Strict Rules multiplayer rooms.`
            });
            return;
          }
          // Enforce authoritative seat identity (and mandatory mana payment on spells in STRICT rooms)!
          const authoritativeAction = (
            isStrictRoom && action.type === 'CAST_SPELL'
              ? { ...action, seatIdx: session.seatIdx, payMana: true }
              : { ...action, seatIdx: session.seatIdx }
          ) as GameAction;
          const res = room.timeline.dispatch(authoritativeAction);
          if (res.warnings.length) {
            send(ws, { type: 'NOTICE', message: res.warnings[0] });
          }
          stepAiSeatsInRoom(room);
          broadcastRoomState(room);
          break;
        }

        case 'CREATE_DRAFT': {
          const draftId = genId('DR');
          const pod = createDraftPod({
            draftId,
            setName: String(msg.setName || 'Vintage Cube'),
            seatCount: Number(msg.seats) || 4,
            packSize: Number(msg.packSize) || 15,
            packsPerSeat: Number(msg.packsPerSeat) || 3,
            humanSeats: [{ clientId: session.id, name: session.name }],
            seed: typeof msg.seed === 'number' ? msg.seed : Date.now()
          });
          drafts.set(draftId, pod);
          session.draftId = draftId;
          send(ws, { type: 'DRAFT_SYNC', draft: projectDraftForSeat(pod, 0) });
          break;
        }

        case 'DRAFT_PICK': {
          const pod = drafts.get(String(msg.draftId || session.draftId || ''));
          if (!pod) return;
          const seat = pod.seats.find(s => s.clientId === session.id);
          if (!seat) return;
          submitDraftPick(pod, seat.seatIdx, String(msg.cardId || ''));
          for (const s of pod.seats) {
            if (!s.clientId) continue;
            const cli = clients.get(s.clientId);
            if (cli) send(cli.ws, { type: 'DRAFT_SYNC', draft: projectDraftForSeat(pod, s.seatIdx) });
          }
          break;
        }
      }
    });

    ws.on('close', () => {
      clients.delete(clientId);
      if (session.roomId) {
        const room = rooms.get(session.roomId);
        if (room) {
          room.spectatorIds.delete(clientId);
          const seat = room.seats.find(s => s.clientId === clientId);
          if (seat) {
            seat.connected = false;
            seat.clientId = null;
          }
          broadcastRoomState(room);
          broadcastLobbyList();
        }
      }
    });
  });

  return {
    httpServer,
    wss,
    rooms,
    drafts,
    close: () =>
      new Promise<void>(resolveClose => {
        for (const ws of wss.clients) {
          try {
            ws.terminate();
          } catch {}
        }
        wss.close(() => {
          httpServer.close(() => resolveClose());
        });
      })
  };
}
