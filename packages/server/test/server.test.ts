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

    // Alice creates room
    p1.send({ type: 'CREATE_ROOM', name: 'Anti-Cheat Match', format: 'MODERN', seed: 1234 });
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
});
