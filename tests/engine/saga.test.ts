import { describe, expect, it } from 'vitest';
import { mapScryfallCardToDeckEntry } from '../../src/data/scryfallMapper';
import { addManaToPool, parseManaCost } from '../../src/engine/mana';
import { dispatchAction } from '../../src/engine/priority';
import { createInitialGameState } from '../../src/engine/state';
import { advanceStep } from '../../src/engine/turn';
import { collectTriggersForEvents } from '../../src/engine/triggers';
import {
  ActionType,
  CardType,
  CounterType,
  EventType,
  Keyword,
  ManaType,
  SbaType,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type DeckCardEntry,
  type GameState,
  type PlayerDeckInput,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';

function makeFiller(name: string): CardCharacteristics {
  return {
    name,
    manaCost: parseManaCost('{2}'),
    manaValue: 2,
    colors: [],
    colorIdentity: [],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Soldier'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: 2,
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

function makeDecks(p1Cards: readonly DeckCardEntry[]): PlayerDeckInput[] {
  const pad = (prefix: string, n: number): DeckCardEntry[] =>
    Array.from({ length: n }, (_, i) => ({
      cardDefId: `${prefix}_pad_${i}`,
      base: makeFiller(`${prefix} Filler ${i}`),
    }));
  return [
    {
      playerId: 'p1',
      name: 'P1',
      commanders: [],
      library: [...p1Cards, ...pad('p1', Math.max(0, 14 - p1Cards.length))],
    },
    {
      playerId: 'p2',
      name: 'P2',
      commanders: [],
      library: pad('p2', 14),
    },
  ];
}

function findCard(state: GameState, playerId: string, name: string): string {
  const p = state.players[playerId]!;
  return [...p.hand, ...p.library].find((id) => state.objects[id]?.base.name === name)!;
}

function passUntilStackEmpty(state: GameState): {
  readonly state: GameState;
  readonly events: readonly import('../../src/engine/types').GameEvent[];
} {
  let cur = state;
  const events = [];
  for (let i = 0; i < 16 && cur.stack.length > 0; i += 1) {
    const prio = cur.priorityPlayerId ?? cur.activePlayerId;
    const res = dispatchAction(cur, { type: ActionType.PassPriority, playerId: prio });
    expect(res.errors).toEqual([]);
    cur = res.nextState;
    events.push(...res.events);
  }
  return { state: cur, events };
}

describe('Sagas — CR 714.3a ETB Lore Counter, Chapter I Trigger, Read Ahead (CR 702.155), & CR 714.4 SBA', () => {
  it('Fable of the Mirror-Breaker enters with 1 lore counter, triggers Chapter I immediately, advances II, and Chapter III exiles & returns transformed', () => {
    const fable = mapScryfallCardToDeckEntry({
      name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
      cmc: 3,
      color_identity: ['R'],
      card_faces: [
        {
          name: 'Fable of the Mirror-Breaker',
          mana_cost: '{2}{R}',
          type_line: 'Enchantment — Saga',
          oracle_text:
            '(As this Saga enters and after your draw step, add a lore counter.)\nI — Create a 2/2 red Goblin Shaman creature token with "Whenever this token attacks, create a Treasure token."\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed under your control.',
          colors: ['R'],
        },
        {
          name: 'Reflection of Kiki-Jiki',
          mana_cost: '',
          type_line: 'Enchantment Creature — Goblin Shaman',
          oracle_text: '',
          colors: ['R'],
          power: '2',
          toughness: '2',
        },
      ],
    });
    expect(fable.base.compileCoverage).toBe('FULL');
    expect(fable.base.sagaFinalChapter).toBe(3);

    let state = createInitialGameState(
      makeDecks([{ cardDefId: 'fable', base: fable.base, ...(fable.backFace ? { backFace: fable.backFace } : {}) }]),
      714,
    ).state;

    const fableId = findCard(state, 'p1', 'Fable of the Mirror-Breaker');
    const inHand =
      state.objects[fableId]?.zone === Zone.Hand
        ? { nextState: state, newObjectId: fableId }
        : moveObjectToZone(state, fableId, Zone.Hand);
    state = {
      ...inHand.nextState,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      players: {
        ...inHand.nextState.players,
        p1: {
          ...inHand.nextState.players.p1!,
          manaPool: addManaToPool(inHand.nextState.players.p1!.manaPool, {
            [ManaType.Red]: 1,
            [ManaType.Colorless]: 2,
          }),
        },
      },
    };

    const castRes = dispatchAction(state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: inHand.newObjectId,
      fromZone: Zone.Hand,
    });
    expect(castRes.errors).toEqual([]);
    state = castRes.nextState;

    // Pass priority once each so Fable spell resolves -> enters with 1 lore counter & Chapter I hits stack!
    const p1Pass = dispatchAction(state, { type: ActionType.PassPriority, playerId: 'p1' });
    expect(p1Pass.errors).toEqual([]);
    const p2Pass = dispatchAction(p1Pass.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    expect(p2Pass.errors).toEqual([]);
    state = p2Pass.nextState;

    const fableOnBf = state.battlefield.find(
      (id) => state.objects[id]?.base.name === 'Fable of the Mirror-Breaker',
    );
    expect(fableOnBf).toBeDefined();
    // CR 714.3a: entered with 1 lore counter
    expect(state.objects[fableOnBf!]?.counters[CounterType.Lore]).toBe(1);
    // Chapter I MUST already be on the stack!
    expect(state.stack).toHaveLength(1);
    expect(state.stack[0]?.sourceId).toBe(fableOnBf);
    expect(state.stack[0]?.abilityId).toContain('saga_ch1');

    // Resolve Chapter I -> creates 2/2 red Goblin Shaman token with attack Treasure trigger
    const afterCh1 = passUntilStackEmpty(state);
    state = afterCh1.state;
    const goblinTokenId = state.battlefield.find(
      (id) => state.objects[id]?.isToken && state.objects[id]?.base.subtypes.includes('Goblin'),
    );
    expect(goblinTokenId).toBeDefined();
    expect(state.objects[goblinTokenId!]?.base.power).toBe(2);
    expect(state.objects[goblinTokenId!]?.base.toughness).toBe(2);
    expect(state.objects[goblinTokenId!]?.base.abilities.length).toBeGreaterThan(0);

    // Advance to next Main 1 (Chapter II) -> lore counter becomes 2, Chapter II triggers & resolves
    const preCh2: GameState = { ...state, step: TurnStep.Draw, activePlayerId: 'p1', priorityPlayerId: 'p1' };
    const toCh2 = advanceStep(preCh2);
    const colCh2 = collectTriggersForEvents(toCh2.nextState, toCh2.events);
    expect(colCh2.nextState.objects[fableOnBf!]?.counters[CounterType.Lore]).toBe(2);
    expect(colCh2.nextState.pendingTriggers.some((t) => t.abilityId.includes('saga_ch2'))).toBe(true);

    // Advance to 3rd Main 1 (Chapter III) -> lore counter becomes 3, Chapter III triggers & returns transformed!
    const preCh3: GameState = {
      ...colCh2.nextState,
      pendingTriggers: [],
      step: TurnStep.Draw,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
    };
    const p1PassCh3 = dispatchAction(preCh3, { type: ActionType.PassPriority, playerId: 'p1' });
    const p2PassCh3 = dispatchAction(p1PassCh3.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    expect(p2PassCh3.nextState.objects[fableOnBf!]?.counters[CounterType.Lore]).toBe(3);
    expect(p2PassCh3.nextState.stack.some((s) => s.abilityId?.includes('saga_ch3'))).toBe(true);

    const afterCh3 = passUntilStackEmpty(p2PassCh3.nextState);
    const reflectionId = afterCh3.state.battlefield.find(
      (id) =>
        afterCh3.state.objects[id]?.isTransformed === true &&
        afterCh3.state.objects[id]?.backFace?.name === 'Reflection of Kiki-Jiki',
    );
    expect(reflectionId).toBeDefined();
    // Transformed back face is NOT a Saga -> 0 lore counters and NOT sacrificed!
    expect(afterCh3.state.objects[reflectionId!]?.counters[CounterType.Lore] ?? 0).toBe(0);
  });

  it('Read ahead Saga (CR 702.155) enters with chosen chapter lore counters, triggers ONLY that chapter, and sacrifices on final chapter SBA (CR 714.4)', () => {
    const elderDragonWar = mapScryfallCardToDeckEntry({
      name: 'The Elder Dragon War',
      mana_cost: '{2}{R}{R}',
      cmc: 4,
      type_line: 'Enchantment — Saga',
      keywords: ['Read ahead'],
      oracle_text:
        'Read ahead (Choose a chapter and start with that many lore counters. Add one after your draw step. Skipped chapters don\'t trigger.)\nI — The Elder Dragon War deals 2 damage to each creature and each opponent.\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Create a 4/4 red Dragon creature token with flying.',
      colors: ['R'],
      color_identity: ['R'],
    });
    expect(elderDragonWar.base.keywords).toContain(Keyword.ReadAhead);
    expect(elderDragonWar.base.sagaFinalChapter).toBe(3);

    let state = createInitialGameState(
      makeDecks([{ cardDefId: 'edw', base: elderDragonWar.base }]),
      715,
    ).state;

    const p2LifeBefore = state.players.p2!.life;
    const edwId = findCard(state, 'p1', 'The Elder Dragon War');
    const inHand =
      state.objects[edwId]?.zone === Zone.Hand
        ? { nextState: state, newObjectId: edwId }
        : moveObjectToZone(state, edwId, Zone.Hand);
    state = {
      ...inHand.nextState,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      players: {
        ...inHand.nextState.players,
        p1: {
          ...inHand.nextState.players.p1!,
          manaPool: addManaToPool(inHand.nextState.players.p1!.manaPool, {
            [ManaType.Red]: 2,
            [ManaType.Colorless]: 2,
          }),
        },
      },
    };

    // Cast with Read ahead choosing Chapter III (3 lore counters)
    const castRes = dispatchAction(state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: inHand.newObjectId,
      fromZone: Zone.Hand,
      readAheadChapter: 3,
    });
    expect(castRes.errors).toEqual([]);

    const p1Pass = dispatchAction(castRes.nextState, { type: ActionType.PassPriority, playerId: 'p1' });
    const p2Pass = dispatchAction(p1Pass.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    state = p2Pass.nextState;

    const edwBf = state.battlefield.find(
      (id) => state.objects[id]?.base.name === 'The Elder Dragon War',
    );
    expect(edwBf).toBeDefined();
    // Entered with 3 lore counters, ONLY Chapter III triggered (Chapters I and II skipped per CR 702.155b!)
    expect(state.objects[edwBf!]?.counters[CounterType.Lore]).toBe(3);
    expect(state.stack).toHaveLength(1);
    expect(state.stack[0]?.abilityId).toContain('saga_ch3');

    // Resolve Chapter III -> creates 4/4 Dragon token, p2 took ZERO Chapter I damage,
    // and CR 714.4 SBA sacrifices The Elder Dragon War to graveyard once stack empties!
    const afterCh3 = passUntilStackEmpty(state);
    expect(afterCh3.state.players.p2!.life).toBe(p2LifeBefore);
    expect(
      afterCh3.state.battlefield.some(
        (id) => afterCh3.state.objects[id]?.isToken && afterCh3.state.objects[id]?.base.subtypes.includes('Dragon'),
      ),
    ).toBe(true);
    expect(
      afterCh3.state.battlefield.some(
        (id) => afterCh3.state.objects[id]?.base.name === 'The Elder Dragon War',
      ),
    ).toBe(false);
    expect(
      afterCh3.state.players.p1!.graveyard.some(
        (id) => afterCh3.state.objects[id]?.base.name === 'The Elder Dragon War',
      ),
    ).toBe(true);
    expect(
      afterCh3.events.some(
        (e) => e.type === EventType.SbaApplied && e.details?.sbaType === SbaType.SagaFinalChapter,
      ),
    ).toBe(true);
  });

  it('respects "enters with no lore counters" override on a Saga (0 lore counters, no Chapter I trigger on ETB)', () => {
    const customSaga = mapScryfallCardToDeckEntry({
      name: 'Dormant Chronicle',
      mana_cost: '{1}{W}',
      cmc: 2,
      type_line: 'Enchantment — Saga',
      oracle_text:
        'Dormant Chronicle enters with no lore counters on it.\nI — Create a 1/1 white Soldier creature token.\nII — Draw a card.',
      colors: ['W'],
      color_identity: ['W'],
    });

    let state = createInitialGameState(
      makeDecks([{ cardDefId: 'dormant', base: customSaga.base }]),
      716,
    ).state;

    const id = findCard(state, 'p1', 'Dormant Chronicle');
    const inHand =
      state.objects[id]?.zone === Zone.Hand
        ? { nextState: state, newObjectId: id }
        : moveObjectToZone(state, id, Zone.Hand);
    state = {
      ...inHand.nextState,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      players: {
        ...inHand.nextState.players,
        p1: {
          ...inHand.nextState.players.p1!,
          manaPool: addManaToPool(inHand.nextState.players.p1!.manaPool, {
            [ManaType.White]: 1,
            [ManaType.Colorless]: 1,
          }),
        },
      },
    };

    const castRes = dispatchAction(state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: inHand.newObjectId,
      fromZone: Zone.Hand,
    });
    expect(castRes.errors).toEqual([]);
    const p1Pass = dispatchAction(castRes.nextState, { type: ActionType.PassPriority, playerId: 'p1' });
    const p2Pass = dispatchAction(p1Pass.nextState, { type: ActionType.PassPriority, playerId: 'p2' });
    state = p2Pass.nextState;

    const bfId = state.battlefield.find((oid) => state.objects[oid]?.base.name === 'Dormant Chronicle');
    expect(bfId).toBeDefined();
    expect(state.objects[bfId!]?.counters[CounterType.Lore] ?? 0).toBe(0);
    expect(state.stack).toHaveLength(0);
  });
});
