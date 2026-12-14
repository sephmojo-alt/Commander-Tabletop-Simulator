import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createAuthoritativeServer } from '../src/server.js';

function connectClient(port: number): Promise<{
  ws: WebSocket;
  nextMsg: (predicate?: (m: any) => boolean) => Promise<any>;
  send: (payload: Record<string, unknown>) => void;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const queue: any[] = [];
    const waiters: Array<{ pred: (m: any) => boolean; fn: (m: any) => void }> = [];

    ws.on('message', raw => {
      const parsed = JSON.parse(String(raw));
      const idx = waiters.findIndex(w => w.pred(parsed));
      if (idx !== -1) {
        const [w] = waiters.splice(idx, 1);
        w.fn(parsed);
      } else {
        queue.push(parsed);
      }
    });

    ws.on('open', () => {
      resolve({
        ws,
        send: (p) => ws.send(JSON.stringify(p)),
        nextMsg: (pred = () => true) => {
          const qIdx = queue.findIndex(pred);
          if (qIdx !== -1) {
            const [hit] = queue.splice(qIdx, 1);
            return Promise.resolve(hit);
          }
          return new Promise(res => waiters.push({ pred, fn: res }));
        }
      });
    });
    ws.on('error', reject);
  });
}

describe('Authoritative WebSocket Server — Anti-Cheat Sanitization, Reconnect, AI Drop-In & Pod Draft', () => {
  let srv: ReturnType<typeof createAuthoritativeServer> | null = null;

  afterEach(async () => {
    if (srv) {
      await srv.close();
      srv = null;
    }
  });

  it('prevents hidden-info leaks between seats & spectators, supports reconnect tokens & AI drop-in takeover', async () => {
    const port = 18791;
    srv = createAuthoritativeServer(port);

    const p1 = await connectClient(port);
    const p2 = await connectClient(port);
    const spec = await connectClient(port);

    p1.send({ type: 'HELLO', playerName: 'Alice' });
    await p1.nextMsg(m => m.type === 'WELCOME');
    p2.send({ type: 'HELLO', playerName: 'Bob' });
    await p2.nextMsg(m => m.type === 'WELCOME');
    spec.send({ type: 'HELLO', playerName: 'Watcher' });
    await spec.nextMsg(m => m.type === 'WELCOME');

    // Alice creates room (SANDBOX rulesMode for direct card-injection anti-cheat test)
    p1.send({ type: 'CREATE_ROOM', name: 'Anti-Cheat Match', format: 'MODERN', rulesMode: 'SANDBOX', seed: 1234 });
    const joined1 = await p1.nextMsg(m => m.type === 'ROOM_JOINED');
    const roomId = joined1.roomId;

    // Bob joins seat 1
    p2.send({ type: 'JOIN_ROOM', roomId });
    const joined2 = await p2.nextMsg(m => m.type === 'ROOM_JOINED');
    expect(joined2.seatIdx).toBe(1);
    const bobReconnectToken = joined2.reconnectToken;

    // Watcher spectates
    spec.send({ type: 'SPECTATE_ROOM', roomId });
    await spec.nextMsg(m => m.type === 'ROOM_JOINED');

    // Alice spawns a secret card into her own hand; Bob spawns a secret card into his own hand
    const mkCard = (name: string) => ({
      name, manaCost: '{U}', manaValue: 1, typeLine: 'Instant', oracleText: '', colors: ['U'], colorIdentity: ['U'],
      basePower: '', baseToughness: '', baseLoyalty: '', keywords: [], img: '', activeFaceIndex: 0,
      isToken: false, isCommander: false, tapped: false, summoningSick: false, faceDown: false, faceDownKind: '',
      counters: {}, damage: 0, attachedTo: null, noUntap: false, ptMod: ''
    });

    p1.send({ type: 'GAME_ACTION', roomId, action: { type: 'SPAWN_SANDBOX_CARD', seatIdx: 0, targetSeat: 0, zone: 'hand', card: mkCard('Ancestral Recall') } });
    await p1.nextMsg(m => m.type === 'STATE_SYNC' && m.state.players[0].zones.hand.length === 1);
    await p2.nextMsg(m => m.type === 'STATE_SYNC' && m.state.players[0].zones.hand.length === 1);
    await spec.nextMsg(m => m.type === 'STATE_SYNC' && m.state.players[0].zones.hand.length === 1);

    p2.send({ type: 'GAME_ACTION', roomId, action: { type: 'SPAWN_SANDBOX_CARD', seatIdx: 1, targetSeat: 1, zone: 'hand', card: mkCard('Force of Will') } });
    const sync1 = await p1.nextMsg(m => m.type === 'STATE_SYNC' && m.state.players[1].zones.hand.length === 1);
    const sync2 = await p2.nextMsg(m => m.type === 'STATE_SYNC' && m.state.players[1].zones.hand.length === 1);
    const syncSpec = await spec.nextMsg(m => m.type === 'STATE_SYNC' && m.state.players[1].zones.hand.length === 1);

    // Anti-cheat check: Alice sees her card, NOT Bob's!
    const aliceCardId = sync1.state.players[0].zones.hand[0];
    const bobCardId = sync1.state.players[1].zones.hand[0];
    expect(sync1.state.cards[aliceCardId].name).toBe('Ancestral Recall');
    expect(sync1.state.cards[bobCardId].name).toBe('Hidden Hand Card');

    // Bob sees his card, NOT Alice's!
    expect(sync2.state.cards[bobCardId].name).toBe('Force of Will');
    expect(sync2.state.cards[aliceCardId].name).toBe('Hidden Hand Card');

    // Spectator sees NEITHER hand and is blocked from acting!
    expect(syncSpec.state.cards[aliceCardId].name).toBe('Hidden Hand Card');
    expect(syncSpec.state.cards[bobCardId].name).toBe('Hidden Hand Card');
    spec.send({ type: 'GAME_ACTION', roomId, action: { type: 'DRAW_CARD', seatIdx: 0, count: 1 } });
    const errMsg = await spec.nextMsg(m => m.type === 'ERROR');
    expect(errMsg.message).toContain('Spectators');

    // Disconnect Bob and reconnect seamlessly via token!
    p2.ws.close();
    const p2Re = await connectClient(port);
    p2Re.send({ type: 'RECONNECT', roomId, reconnectToken: bobReconnectToken });
    const reJoined = await p2Re.nextMsg(m => m.type === 'ROOM_JOINED');
    expect(reJoined.seatIdx).toBe(1);
    expect(reJoined.state.cards[bobCardId].name).toBe('Force of Will');

    // AI Drop-In Takeover on Seat 1
    p1.send({ type: 'TAKEOVER_WITH_AI', roomId, seatIdx: 1 });
    const afterAi = await p1.nextMsg(m => m.type === 'STATE_SYNC' && m.state.players[1].isAI === true);
    expect(afterAi.state.players[1].isAI).toBe(true);

    p1.ws.close();
    p2Re.ws.close();
    spec.ws.close();
  });

  it('runs a full 4-seat Cube Pod Draft into tournament pairings over WebSocket', async () => {
    const port = 18792;
    srv = createAuthoritativeServer(port);

    const p1 = await connectClient(port);
    p1.send({ type: 'CREATE_DRAFT', seats: 4, packSize: 3, packsPerSeat: 2, setName: 'Mini Cube', seed: 99 });
    let draft = (await p1.nextMsg(m => m.type === 'DRAFT_SYNC')).draft;
    expect(draft.status).toBe('drafting');
    expect(draft.currentPack.length).toBe(3);

    // Pick through all 6 picks (2 packs x 3 cards)
    for (let i = 0; i < 6; i++) {
      const pickId = draft.currentPack[0].id;
      p1.send({ type: 'DRAFT_PICK', draftId: draft.draftId, cardId: pickId });
      draft = (await p1.nextMsg(m => m.type === 'DRAFT_SYNC')).draft;
    }

    expect(draft.status).toBe('complete');
    expect(draft.myPool.length).toBe(6);
    expect(draft.pairings.length).toBe(2); // 4 seats -> 2 Round 1 matches!

    p1.ws.close();
  });

  it('serves /health on the unified HTTP+WS port, sends live turnDeadlineMs, and supports JOIN_OR_RECONNECT + spectator CLAIM_SEAT', async () => {
    const port = 18793;
    srv = createAuthoritativeServer(port);

    // 1. Unified HTTP /health check on the exact same port as WebSockets
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; service: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe('mind-sculptor');

    const p1 = await connectClient(port);
    const p2 = await connectClient(port);
    const p3 = await connectClient(port);

    p1.send({ type: 'HELLO', playerName: 'Host' });
    await p1.nextMsg(m => m.type === 'WELCOME');
    p2.send({ type: 'HELLO', playerName: 'Guest' });
    await p2.nextMsg(m => m.type === 'WELCOME');
    p3.send({ type: 'HELLO', playerName: 'DropInSpec' });
    await p3.nextMsg(m => m.type === 'WELCOME');

    p1.send({ type: 'CREATE_ROOM', name: 'Invite Link Test', format: 'MODERN', rulesMode: 'SANDBOX', turnTimerSec: 90, seed: 777 });
    const j1 = await p1.nextMsg(m => m.type === 'ROOM_JOINED');
    expect(typeof j1.turnDeadlineMs).toBe('number');
    expect(j1.turnDeadlineMs).toBeGreaterThan(Date.now());
    const roomId = j1.roomId;

    // p2 uses JOIN_OR_RECONNECT (like clicking ?room=RM_...) -> automatically claims open Seat 1
    p2.send({ type: 'JOIN_OR_RECONNECT', roomId });
    const j2 = await p2.nextMsg(m => m.type === 'ROOM_JOINED');
    expect(j2.seatIdx).toBe(1);

    // Put a secret card in Seat 1's hand
    p2.send({
      type: 'GAME_ACTION',
      roomId,
      action: {
        type: 'SPAWN_SANDBOX_CARD',
        seatIdx: 1,
        targetSeat: 1,
        zone: 'hand',
        card: {
          name: 'Black Lotus', manaCost: '{0}', manaValue: 0, typeLine: 'Artifact', oracleText: '', colors: [], colorIdentity: [],
          basePower: '', baseToughness: '', baseLoyalty: '', keywords: [], img: '', activeFaceIndex: 0,
          isToken: false, isCommander: false, tapped: false, summoningSick: false, faceDown: false, faceDownKind: '',
          counters: {}, damage: 0, attachedTo: null, noUntap: false, ptMod: ''
        }
      }
    });
    const sync2 = await p2.nextMsg(m => m.type === 'STATE_SYNC' && m.state.players[1].zones.hand.length === 1);
    const lotusId = sync2.state.players[1].zones.hand[0];

    // p3 uses JOIN_OR_RECONNECT when room is full -> gracefully becomes Spectator (seatIdx: null)!
    p3.send({ type: 'JOIN_OR_RECONNECT', roomId });
    const j3 = await p3.nextMsg(m => m.type === 'ROOM_JOINED');
    expect(j3.seatIdx).toBeNull();
    expect(j3.state.cards[lotusId].name).toBe('Hidden Hand Card');

    // Now Guest (p2) disconnects -> Seat 1 opens -> DropInSpec (p3) sends CLAIM_SEAT!
    p2.ws.close();
    await p3.nextMsg(m => m.type === 'STATE_SYNC' && m.openSeats === 1);
    p3.send({ type: 'CLAIM_SEAT', roomId });
    const claimed = await p3.nextMsg(m => m.type === 'ROOM_JOINED');
    expect(claimed.seatIdx).toBe(1);
    expect(claimed.state.cards[lotusId].name).toBe('Black Lotus');

    p1.ws.close();
    p3.ws.close();
  });

  it('enforces Strict Rules lock-down in multiplayer rooms (blocks sandbox overrides & supports Cali Commander)', async () => {
    const port = 18794;
    srv = createAuthoritativeServer(port);

    const p1 = await connectClient(port);
    p1.send({ type: 'HELLO', playerName: 'StrictPilot' });
    await p1.nextMsg(m => m.type === 'WELCOME');

    p1.send({ type: 'CREATE_ROOM', name: 'Cali Strict Match', format: 'CALI_COMMANDER', seed: 42 });
    const joined = await p1.nextMsg(m => m.type === 'ROOM_JOINED');
    expect(joined.state.format).toBe('CALI_COMMANDER');
    expect(joined.state.rulesMode).toBe('STRICT');
    expect(joined.state.players[0].life).toBe(30);

    // Attempt sandbox cheat actions -> all blocked by authoritative server!
    p1.send({
      type: 'GAME_ACTION',
      roomId: joined.roomId,
      action: { type: 'ADJUST_LIFE', seatIdx: 0, targetSeat: 0, delta: 100 }
    });
    const notice1 = await p1.nextMsg(m => m.type === 'NOTICE');
    expect(notice1.message).toContain('disabled in Strict Rules');

    p1.send({
      type: 'GAME_ACTION',
      roomId: joined.roomId,
      action: { type: 'SET_RULES_MODE', seatIdx: 0, mode: 'SANDBOX' }
    });
    const notice2 = await p1.nextMsg(m => m.type === 'NOTICE');
    expect(notice2.message).toContain('disabled in Strict Rules');

    p1.send({
      type: 'GAME_ACTION',
      roomId: joined.roomId,
      action: { type: 'ADD_MANA', seatIdx: 0, manaType: 'U', amount: 10 }
    });
    const notice3 = await p1.nextMsg(m => m.type === 'NOTICE');
    expect(notice3.message).toContain('disabled in Strict Rules');

    // Canonical server state remains untouched!
    const room = srv.rooms.get(joined.roomId)!;
    expect(room.timeline.getState().players[0].life).toBe(30);
    expect(room.timeline.getState().players[0].manaPool.U).toBe(0);
    expect(room.timeline.getState().rulesMode).toBe('STRICT');

    p1.ws.close();
  });

  it('runs a Best-of-3 Pioneer multiplayer match with game concession, Play/Draw selection, and Game 2 start', async () => {
    const port = 18795;
    srv = createAuthoritativeServer(port);

    const p1 = await connectClient(port);
    const p2 = await connectClient(port);
    p1.send({ type: 'HELLO', playerName: 'Alice' });
    await p1.nextMsg(m => m.type === 'WELCOME');
    p2.send({ type: 'HELLO', playerName: 'Bob' });
    await p2.nextMsg(m => m.type === 'WELCOME');

    p1.send({ type: 'CREATE_ROOM', name: 'Pioneer Bo3', format: 'PIONEER', seed: 55 });
    const j1 = await p1.nextMsg(m => m.type === 'ROOM_JOINED');
    expect(j1.state.format).toBe('PIONEER');
    expect(j1.state.match.bestOf).toBe(3);
    expect(j1.state.match.winsNeeded).toBe(2);

    p2.send({ type: 'JOIN_ROOM', roomId: j1.roomId });
    await p2.nextMsg(m => m.type === 'ROOM_JOINED');

    // Bob concedes Game 1 -> Alice leads 1-0, Bob chooses Play/Draw for Game 2!
    p2.send({ type: 'GAME_ACTION', roomId: j1.roomId, action: { type: 'CONCEDE', seatIdx: 1, scope: 'game' } });
    const syncBetween = await p2.nextMsg(m => m.type === 'STATE_SYNC' && m.state.match.status === 'BETWEEN_GAMES');
    expect(syncBetween.state.match.wins[0]).toBe(1);
    expect(syncBetween.state.match.playDrawChooserSeat).toBe(1);

    // Bob chooses to be on the Play for Game 2!
    p2.send({ type: 'GAME_ACTION', roomId: j1.roomId, action: { type: 'CHOOSE_PLAY_DRAW', seatIdx: 1, play: true } });
    const syncG2 = await p1.nextMsg(m => m.type === 'STATE_SYNC' && m.state.match.gameNumber === 2);
    expect(syncG2.state.match.status).toBe('IN_GAME');
    expect(syncG2.state.activeSeat).toBe(1);

    p1.ws.close();
    p2.ws.close();
  });
});
