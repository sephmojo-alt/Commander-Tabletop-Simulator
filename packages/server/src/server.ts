// ============================================================================
// @mind-sculptor/server — Authoritative WebSocket Game Server
//   - Canonical GameState via @mind-sculptor/engine DeterministicTimeline
//   - Per-seat sanitized hidden-information views (anti-cheat!)
//   - Custom lobbies (format, bracket, timers, spectator controls)
//   - Reconnection tokens & drop-in AI / spectator seat takeover
//   - Native Pod Draft simulator
// ============================================================================

import { randomBytes } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import {
  createInitialGameState,
  decideNextAiAction,
  DeterministicTimeline,
  FORMAT_RULES,
  reduce,
  sanitizeStateForViewer,
  type GameAction,
  type GameFormat
} from '@mind-sculptor/engine';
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
  bracket: string;
  turnTimerSec: number;
  allowSpectators: boolean;
  maxSeats: number;
  hostClientId: string;
  seats: RoomSeatMeta[];
  spectatorIds: Set<string>;
  timeline: DeterministicTimeline;
}

function genId(prefix: string): string {
  return `${prefix}_${randomBytes(3).toString('hex').toUpperCase()}`;
}

export function createAuthoritativeServer(port = 8787) {
  const wss = new WebSocketServer({ port, host: '127.0.0.1' });
  const clients = new Map<string, ClientSession>();
  const rooms = new Map<string, GameRoom>();
  const drafts = new Map<string, DraftPod>();

  const send = (ws: WebSocket, msg: Record<string, unknown>) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  const getRoomsSummary = () =>
    Array.from(rooms.values()).map(r => ({
      roomId: r.roomId,
      name: r.name,
      format: r.format,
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
    const canonical = room.timeline.getState();

    // Send per-seat sanitized state to each connected player!
    for (const seat of room.seats) {
      if (!seat.clientId) continue;
      const client = clients.get(seat.clientId);
      if (client) {
        send(client.ws, {
          type: 'STATE_SYNC',
          roomId: room.roomId,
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
          send(spec.ws, { type: 'STATE_SYNC', roomId: room.roomId, state: specView });
        }
      }
    }
  };

  const stepAiSeatsInRoom = (room: GameRoom) => {
    let guard = 0;
    while (guard++ < 12) {
      const state = room.timeline.getState();
      if (state.winnerSeat !== null) break;
      const holder = state.priority.holderSeat;
      const seatMeta = room.seats[holder];
      if (!seatMeta || !seatMeta.isAI) break;
      const action = decideNextAiAction(state, holder);
      if (!action) break;
      room.timeline.dispatch(action);
    }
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
          const format: GameFormat = FORMAT_RULES[msg.format as GameFormat] ? msg.format : 'MODERN';
          const rules = FORMAT_RULES[format];
          const roomId = genId('RM');
          const init = createInitialGameState({
            id: roomId,
            format,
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
          const room: GameRoom = {
            roomId,
            name: String(msg.name || `${session.name}'s Table`).slice(0, 48),
            format,
            bracket: String(msg.bracket || 'Casual'),
            turnTimerSec: Number(msg.turnTimerSec) || 120,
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
          openSeat.clientId = session.id;
          openSeat.name = session.name;
          openSeat.connected = true;
          room.timeline.getState().players[openSeat.seatIdx].name = session.name;
          session.roomId = room.roomId;
          session.seatIdx = openSeat.seatIdx;

          send(ws, {
            type: 'ROOM_JOINED',
            roomId: room.roomId,
            seatIdx: openSeat.seatIdx,
            reconnectToken: openSeat.reconnectToken,
            state: sanitizeStateForViewer(room.timeline.getState(), openSeat.seatIdx)
          });
          broadcastRoomState(room);
          broadcastLobbyList();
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
          send(ws, {
            type: 'ROOM_JOINED',
            roomId: room.roomId,
            seatIdx: null,
            state: sanitizeStateForViewer(room.timeline.getState(), null)
          });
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
          seat.clientId = session.id;
          seat.connected = true;
          seat.isAI = false;
          room.timeline.getState().players[seat.seatIdx].isAI = false;
          session.roomId = room.roomId;
          session.seatIdx = seat.seatIdx;

          send(ws, {
            type: 'ROOM_JOINED',
            roomId: room.roomId,
            seatIdx: seat.seatIdx,
            reconnectToken: seat.reconnectToken,
            state: sanitizeStateForViewer(room.timeline.getState(), seat.seatIdx)
          });
          broadcastRoomState(room);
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
          // Enforce authoritative seat identity on every action!
          const authoritativeAction = { ...action, seatIdx: session.seatIdx } as GameAction;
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
          broadcastLobbyList();
        }
      }
    });
  });

  return {
    wss,
    rooms,
    drafts,
    close: () =>
      new Promise<void>(resolve => {
        for (const ws of wss.clients) {
          try { ws.terminate(); } catch {}
        }
        wss.close(() => resolve());
      })
  };
}
