// ============================================================================
// @mind-sculptor/cloudflare — Cloudflare Workers + Durable Objects Host
//   - Serves the built Vite React SPA via Workers Static Assets (same origin)
//   - Hosts all live multiplayer rooms & Cube Drafts inside a SQLite-backed
//     Durable Object using Cloudflare's WebSocket Hibernation API (Free Plan!)
//   - Persists active room states to DO storage so hibernation never drops a game
// ============================================================================

import {
  createInitialGameState,
  decideNextAiAction,
  DeterministicTimeline,
  FORMAT_RULES,
  reduce,
  sanitizeStateForViewer,
  type GameAction,
  type GameFormat,
  type GameState,
  type MatchBestOf,
  type RulesMode
} from '@mind-sculptor/engine';
import {
  createDraftPod,
  projectDraftForSeat,
  submitDraftPick,
  type DraftPod
} from '../../server/src/draft.js';

export interface Env {
  ASSETS: Fetcher;
  MIND_SCULPTOR_HUB: DurableObjectNamespace;
}

interface SessionAttachment {
  id: string;
  name: string;
  roomId: string | null;
  seatIdx: number | null;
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

interface PersistedRoomRecord {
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
  updatedAt: number;
  state: GameState;
}

interface LiveGameRoom {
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
  updatedAt: number;
  timeline: DeterministicTimeline;
}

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

const STALE_ROOM_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours idle with 0 connected players

function randomHex(byteLen: number): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function genId(prefix: string): string {
  return `${prefix}_${randomHex(3).toUpperCase()}`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Route WebSocket upgrades and /health straight to the global MindSculptorHub Durable Object
    const isWsUpgrade = request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
    if (isWsUpgrade || url.pathname === '/health') {
      const id = env.MIND_SCULPTOR_HUB.idFromName('global-hub');
      const stub = env.MIND_SCULPTOR_HUB.get(id);
      return stub.fetch(request);
    }

    // Serve the built Vite React SPA (index.html + /assets/* + SPA fallback for ?room=...)
    return env.ASSETS.fetch(request);
  }
};

export class MindSculptorHub implements DurableObject {
  private readonly ctx: DurableObjectState;
  private readonly rooms = new Map<string, LiveGameRoom>();
  private readonly drafts = new Map<string, DraftPod>();
  private readonly startedAt = Date.now();

  constructor(ctx: DurableObjectState, _env: Env) {
    this.ctx = ctx;
    // Restore any active rooms from SQLite-backed DO storage when waking from hibernation
    this.ctx.blockConcurrencyWhile(async () => {
      const stored = await this.ctx.storage.list<PersistedRoomRecord>({ prefix: 'room:' });
      const now = Date.now();
      for (const [key, rec] of stored) {
        if (!rec || !rec.state || now - (rec.updatedAt || 0) > STALE_ROOM_TTL_MS) {
          await this.ctx.storage.delete(key);
          continue;
        }
        const live: LiveGameRoom = {
          roomId: rec.roomId,
          name: rec.name,
          format: rec.format,
          bestOf: rec.bestOf,
          bracket: rec.bracket,
          turnTimerSec: rec.turnTimerSec,
          turnDeadlineMs: rec.turnDeadlineMs,
          lastTrackedTurn: rec.lastTrackedTurn,
          lastTrackedSeat: rec.lastTrackedSeat,
          allowSpectators: rec.allowSpectators,
          maxSeats: rec.maxSeats,
          hostClientId: rec.hostClientId,
          seats: rec.seats,
          spectatorIds: new Set(),
          updatedAt: rec.updatedAt,
          timeline: new DeterministicTimeline(rec.state, reduce)
        };
        this.rooms.set(rec.roomId, live);
      }

      // Rebuild live spectator sets from still-open hibernated WebSockets
      for (const ws of this.ctx.getWebSockets()) {
        const sess = this.getSession(ws);
        if (sess?.roomId && sess.seatIdx === null) {
          this.rooms.get(sess.roomId)?.spectatorIds.add(sess.id);
        }
      }
    });
  }

  private getSession(ws: WebSocket): SessionAttachment | null {
    try {
      const att = ws.deserializeAttachment() as SessionAttachment | null;
      return att && typeof att.id === 'string' ? att : null;
    } catch {
      return null;
    }
  }

  private setSession(ws: WebSocket, sess: SessionAttachment): void {
    ws.serializeAttachment(sess);
  }

  private findSocketByClientId(clientId: string): WebSocket | null {
    for (const ws of this.ctx.getWebSockets()) {
      const sess = this.getSession(ws);
      if (sess?.id === clientId) return ws;
    }
    return null;
  }

  private send(ws: WebSocket, payload: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Socket closed
    }
  }

  private persistRoom(room: LiveGameRoom): void {
    room.updatedAt = Date.now();
    const rec: PersistedRoomRecord = {
      roomId: room.roomId,
      name: room.name,
      format: room.format,
      bestOf: room.bestOf,
      bracket: room.bracket,
      turnTimerSec: room.turnTimerSec,
      turnDeadlineMs: room.turnDeadlineMs,
      lastTrackedTurn: room.lastTrackedTurn,
      lastTrackedSeat: room.lastTrackedSeat,
      allowSpectators: room.allowSpectators,
      maxSeats: room.maxSeats,
      hostClientId: room.hostClientId,
      seats: room.seats,
      updatedAt: room.updatedAt,
      state: room.timeline.getState()
    };
    this.ctx.waitUntil(this.ctx.storage.put(`room:${room.roomId}`, rec));
  }

  private pruneStaleRooms(): void {
    const now = Date.now();
    for (const [id, room] of this.rooms) {
      const anyConnected = room.seats.some(s => s.connected) || room.spectatorIds.size > 0;
      if (!anyConnected && now - room.updatedAt > STALE_ROOM_TTL_MS) {
        this.rooms.delete(id);
        this.ctx.waitUntil(this.ctx.storage.delete(`room:${id}`));
      }
    }
  }

  private refreshTurnDeadlineIfNeeded(room: LiveGameRoom): void {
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
  }

  private countOpenSeats(room: LiveGameRoom): number {
    return room.seats.filter(s => !s.clientId && !s.isAI).length;
  }

  private getRoomsSummary() {
    this.pruneStaleRooms();
    return Array.from(this.rooms.values()).map(r => ({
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
  }

  private broadcastLobbyList(): void {
    const payload = { type: 'ROOMS_LIST', rooms: this.getRoomsSummary() };
    for (const ws of this.ctx.getWebSockets()) {
      this.send(ws, payload);
    }
  }

  private broadcastRoomState(room: LiveGameRoom): void {
    this.refreshTurnDeadlineIfNeeded(room);
    const canonical = room.timeline.getState();
    const openSeats = this.countOpenSeats(room);

    for (const seat of room.seats) {
      if (!seat.clientId) continue;
      const ws = this.findSocketByClientId(seat.clientId);
      if (ws) {
        this.send(ws, {
          type: 'STATE_SYNC',
          roomId: room.roomId,
          turnDeadlineMs: room.turnDeadlineMs,
          openSeats,
          state: sanitizeStateForViewer(canonical, seat.seatIdx)
        });
      }
    }

    if (room.spectatorIds.size > 0) {
      const specView = sanitizeStateForViewer(canonical, null);
      for (const specId of room.spectatorIds) {
        const ws = this.findSocketByClientId(specId);
        if (ws) {
          this.send(ws, {
            type: 'STATE_SYNC',
            roomId: room.roomId,
            turnDeadlineMs: room.turnDeadlineMs,
            openSeats,
            state: specView
          });
        }
      }
    }

    this.persistRoom(room);
  }

  private stepAiSeatsInRoom(room: LiveGameRoom): void {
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
  }

  private assignClientToSeat(
    room: LiveGameRoom,
    ws: WebSocket,
    session: SessionAttachment,
    seat: RoomSeatMeta
  ): void {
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
    this.setSession(ws, session);

    this.refreshTurnDeadlineIfNeeded(room);
    this.send(ws, {
      type: 'ROOM_JOINED',
      roomId: room.roomId,
      seatIdx: seat.seatIdx,
      reconnectToken: seat.reconnectToken,
      turnDeadlineMs: room.turnDeadlineMs,
      openSeats: this.countOpenSeats(room),
      state: sanitizeStateForViewer(room.timeline.getState(), seat.seatIdx)
    });
    this.broadcastRoomState(room);
    this.broadcastLobbyList();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          service: 'mind-sculptor-cloudflare',
          rooms: this.rooms.size,
          clients: this.ctx.getWebSockets().length,
          uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000)
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
          }
        }
      );
    }

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const clientId = genId('CLI');
    const session: SessionAttachment = {
      id: clientId,
      name: `Pilot-${clientId.slice(-4)}`,
      roomId: null,
      seatIdx: null,
      draftId: null
    };

    this.ctx.acceptWebSocket(server);
    this.setSession(server, session);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const session = this.getSession(ws);
    if (!session) return;

    let msg: Record<string, any>;
    try {
      const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
      msg = JSON.parse(text);
    } catch {
      return;
    }

    switch (msg.type) {
      case 'HELLO': {
        if (typeof msg.playerName === 'string' && msg.playerName.trim()) {
          session.name = msg.playerName.trim().slice(0, 28);
          this.setSession(ws, session);
        }
        this.send(ws, { type: 'WELCOME', clientId: session.id, playerName: session.name });
        break;
      }

      case 'LIST_ROOMS': {
        this.send(ws, { type: 'ROOMS_LIST', rooms: this.getRoomsSummary() });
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
          reconnectToken: randomHex(12),
          connected: i === 0,
          isAI: false
        }));
        const turnTimerSec = Number(msg.turnTimerSec) >= 0 ? Number(msg.turnTimerSec) : 120;
        const room: LiveGameRoom = {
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
          updatedAt: Date.now(),
          timeline: new DeterministicTimeline(init, reduce)
        };
        this.rooms.set(roomId, room);
        session.roomId = roomId;
        session.seatIdx = 0;
        this.setSession(ws, session);

        this.persistRoom(room);
        this.send(ws, {
          type: 'ROOM_JOINED',
          roomId,
          seatIdx: 0,
          reconnectToken: seats[0].reconnectToken,
          turnDeadlineMs: room.turnDeadlineMs,
          openSeats: this.countOpenSeats(room),
          state: sanitizeStateForViewer(room.timeline.getState(), 0)
        });
        this.broadcastLobbyList();
        break;
      }

      case 'JOIN_ROOM': {
        const room = this.rooms.get(String(msg.roomId || ''));
        if (!room) {
          this.send(ws, { type: 'ERROR', message: 'Room not found.' });
          return;
        }
        const openSeat = room.seats.find(s => !s.clientId && !s.isAI);
        if (!openSeat) {
          this.send(ws, { type: 'ERROR', message: 'Room is full (you can spectate instead).' });
          return;
        }
        this.assignClientToSeat(room, ws, session, openSeat);
        break;
      }

      case 'JOIN_OR_RECONNECT': {
        const room = this.rooms.get(String(msg.roomId || ''));
        if (!room) {
          this.send(ws, { type: 'ERROR', message: `Room ${msg.roomId || ''} not found.` });
          return;
        }
        const token = String(msg.reconnectToken || '');
        if (token) {
          const matchedSeat = room.seats.find(s => s.reconnectToken === token);
          if (matchedSeat) {
            this.assignClientToSeat(room, ws, session, matchedSeat);
            return;
          }
        }
        const openSeat = room.seats.find(s => !s.clientId && !s.isAI);
        if (openSeat) {
          this.assignClientToSeat(room, ws, session, openSeat);
          return;
        }
        if (room.allowSpectators) {
          room.spectatorIds.add(session.id);
          session.roomId = room.roomId;
          session.seatIdx = null;
          this.setSession(ws, session);
          this.refreshTurnDeadlineIfNeeded(room);
          this.send(ws, {
            type: 'ROOM_JOINED',
            roomId: room.roomId,
            seatIdx: null,
            turnDeadlineMs: room.turnDeadlineMs,
            openSeats: this.countOpenSeats(room),
            state: sanitizeStateForViewer(room.timeline.getState(), null)
          });
          return;
        }
        this.send(ws, { type: 'ERROR', message: 'Room is full and spectators are disabled.' });
        break;
      }

      case 'SPECTATE_ROOM': {
        const room = this.rooms.get(String(msg.roomId || ''));
        if (!room || !room.allowSpectators) {
          this.send(ws, { type: 'ERROR', message: 'Room unavailable for spectators.' });
          return;
        }
        room.spectatorIds.add(session.id);
        session.roomId = room.roomId;
        session.seatIdx = null;
        this.setSession(ws, session);
        this.refreshTurnDeadlineIfNeeded(room);
        this.send(ws, {
          type: 'ROOM_JOINED',
          roomId: room.roomId,
          seatIdx: null,
          turnDeadlineMs: room.turnDeadlineMs,
          openSeats: this.countOpenSeats(room),
          state: sanitizeStateForViewer(room.timeline.getState(), null)
        });
        break;
      }

      case 'CLAIM_SEAT': {
        const room = this.rooms.get(String(msg.roomId || session.roomId || ''));
        if (!room) {
          this.send(ws, { type: 'ERROR', message: 'Room not found.' });
          return;
        }
        if (session.seatIdx !== null) {
          this.send(ws, { type: 'NOTICE', message: `You are already seated at Seat ${session.seatIdx + 1}.` });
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
          this.send(ws, { type: 'ERROR', message: 'No open seat available to claim right now.' });
          return;
        }
        this.assignClientToSeat(room, ws, session, targetSeat);
        break;
      }

      case 'RECONNECT': {
        const room = this.rooms.get(String(msg.roomId || ''));
        const token = String(msg.reconnectToken || '');
        const seat = room?.seats.find(s => s.reconnectToken === token);
        if (!room || !seat) {
          this.send(ws, { type: 'ERROR', message: 'Invalid reconnect token.' });
          return;
        }
        this.assignClientToSeat(room, ws, session, seat);
        break;
      }

      case 'TAKEOVER_WITH_AI': {
        const room = this.rooms.get(String(msg.roomId || session.roomId || ''));
        const targetSeat = Number(msg.seatIdx);
        if (!room || !room.seats[targetSeat]) return;
        const s = room.seats[targetSeat];
        s.isAI = true;
        s.clientId = null;
        s.connected = false;
        room.timeline.getState().players[targetSeat].isAI = true;
        this.stepAiSeatsInRoom(room);
        this.broadcastRoomState(room);
        this.broadcastLobbyList();
        break;
      }

      case 'GAME_ACTION': {
        const room = this.rooms.get(String(msg.roomId || session.roomId || ''));
        if (!room) return;
        if (session.seatIdx === null) {
          this.send(ws, { type: 'ERROR', message: 'Spectators cannot perform game actions.' });
          return;
        }
        const action = msg.action as GameAction;
        if (!action || typeof action.type !== 'string') return;
        const isStrictRoom = room.timeline.getState().rulesMode === 'STRICT';
        if (isStrictRoom && STRICT_BLOCKED_WS_ACTIONS.has(action.type)) {
          this.send(ws, {
            type: 'NOTICE',
            message: `Action "${action.type}" is disabled in Strict Rules multiplayer rooms.`
          });
          return;
        }
        const authoritativeAction = (
          isStrictRoom && action.type === 'CAST_SPELL'
            ? { ...action, seatIdx: session.seatIdx, payMana: true }
            : { ...action, seatIdx: session.seatIdx }
        ) as GameAction;
        const res = room.timeline.dispatch(authoritativeAction);
        if (res.warnings.length) {
          this.send(ws, { type: 'NOTICE', message: res.warnings[0] });
        }
        this.stepAiSeatsInRoom(room);
        this.broadcastRoomState(room);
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
        this.drafts.set(draftId, pod);
        session.draftId = draftId;
        this.setSession(ws, session);
        this.send(ws, { type: 'DRAFT_SYNC', draft: projectDraftForSeat(pod, 0) });
        break;
      }

      case 'DRAFT_PICK': {
        const pod = this.drafts.get(String(msg.draftId || session.draftId || ''));
        if (!pod) return;
        const seat = pod.seats.find(s => s.clientId === session.id);
        if (!seat) return;
        submitDraftPick(pod, seat.seatIdx, String(msg.cardId || ''));
        for (const s of pod.seats) {
          if (!s.clientId) continue;
          const cliWs = this.findSocketByClientId(s.clientId);
          if (cliWs) this.send(cliWs, { type: 'DRAFT_SYNC', draft: projectDraftForSeat(pod, s.seatIdx) });
        }
        break;
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.handleDisconnect(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.handleDisconnect(ws);
  }

  private handleDisconnect(ws: WebSocket): void {
    const session = this.getSession(ws);
    if (!session?.roomId) return;
    const room = this.rooms.get(session.roomId);
    if (!room) return;
    room.spectatorIds.delete(session.id);
    const seat = room.seats.find(s => s.clientId === session.id);
    if (seat) {
      seat.connected = false;
      seat.clientId = null;
    }
    this.broadcastRoomState(room);
    this.broadcastLobbyList();
  }
}
