import { describe, expect, it } from 'vitest';
import { mapScryfallCardToDeckEntry } from '../../src/data/scryfallMapper';
import { evaluateAllCharacteristics } from '../../src/engine/layers';
import { getLegalActions } from '../../src/engine/legalActions';
import { addManaToPool, parseManaCost } from '../../src/engine/mana';
import { dispatchAction } from '../../src/engine/priority';
import {
  gatherActiveReplacementEffects,
  resolveCounterPlacementReplacement,
  resolveDamageReplacement,
} from '../../src/engine/replacements';
import { createInitialGameState } from '../../src/engine/state';
import { createHeuristicBot } from '../sim/botPolicies';
import { computeCompactStateDiff } from '../sim/auditor/ledger';
import {
  AbilityKind,
  ActionType,
  CardType,
  Color,
  CounterType,
  EffectDuration,
  EngineErrorCode,
  EventType,
  Keyword,
  ManaType,
  TurnPhase,
  TurnStep,
  Zone,
  type ActivatedAbility,
  type CardCharacteristics,
  type DeckCardEntry,
  type GameState,
  type PlayerDeckInput,
  type SpellAbility,
  type StaticAbility,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';

function makeVanilla(name: string, power = 4, toughness = 4): CardCharacteristics {
  return {
    name,
    manaCost: parseManaCost('{2}'),
    manaValue: 2,
    colors: [],
    colorIdentity: [],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Beast'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power,
    toughness,
    loyalty: null,
    defense: null,
  };
}

function makeDecks(p1Cards: readonly DeckCardEntry[], p2Cards: readonly DeckCardEntry[]): PlayerDeckInput[] {
  const pad = (prefix: string, n: number): DeckCardEntry[] =>
    Array.from({ length: n }, (_, i) => ({
      cardDefId: `${prefix}_pad_${i}`,
      base: makeVanilla(`${prefix} Filler ${i}`, 2, 2),
    }));
  return [
    {
      playerId: 'p1',
      name: 'P1',
      commanders: [],
      library: [...p1Cards, ...pad('p1', Math.max(0, 10 - p1Cards.length))],
    },
    {
      playerId: 'p2',
      name: 'P2',
      commanders: [],
      library: [...p2Cards, ...pad('p2', Math.max(0, 10 - p2Cards.length))],
    },
  ];
}

function findCard(state: GameState, playerId: string, name: string): string {
  const p = state.players[playerId]!;
  return [...p.hand, ...p.library].find((id) => state.objects[id]?.base.name === name)!;
}

function putInHandWithMana(
  state: GameState,
  playerId: string,
  name: string,
  mana: Partial<Record<ManaType, number>>,
): { readonly state: GameState; readonly objectId: string } {
  const id = findCard(state, playerId, name);
  const moved =
    state.objects[id]?.zone === Zone.Hand
      ? { nextState: state, newObjectId: id }
      : moveObjectToZone(state, id, Zone.Hand);
  return {
    objectId: moved.newObjectId,
    state: {
      ...moved.nextState,
      step: TurnStep.Main1,
      activePlayerId: playerId,
      priorityPlayerId: playerId,
      players: {
        ...moved.nextState.players,
        [playerId]: {
          ...moved.nextState.players[playerId]!,
          manaPool: addManaToPool(moved.nextState.players[playerId]!.manaPool, mana),
        },
      },
    },
  };
}

function resolveStack(state: GameState): { readonly state: GameState; readonly events: readonly import('../../src/engine/types').GameEvent[] } {
  let cur = state;
  const allEvents = [];
  for (let i = 0; i < 10 && cur.stack.length > 0; i += 1) {
    const prio = cur.priorityPlayerId ?? cur.activePlayerId;
    const res = dispatchAction(cur, { type: ActionType.PassPriority, playerId: prio });
    expect(res.errors).toEqual([]);
    cur = res.nextState;
    allEvents.push(...res.events);
  }
  return { state: cur, events: allEvents };
}

describe('General Compositional Oracle-Text Compiler (Zero Hand-Coded Cards)', () => {
  it('compiles Doubling Season + Raise the Alarm + Hardened counters purely from Scryfall text and doubles tokens & counters via CR 614', () => {
    const doubling = mapScryfallCardToDeckEntry({
      name: 'Doubling Season',
      mana_cost: '{4}{G}',
      cmc: 5,
      type_line: 'Enchantment',
      oracle_text:
        'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.\nIf an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.',
      colors: ['G'],
      color_identity: ['G'],
    });
    expect(doubling.base.compileCoverage).toBe('FULL');

    const raiseAlarm = mapScryfallCardToDeckEntry({
      name: 'Raise the Alarm',
      mana_cost: '{1}{W}',
      cmc: 2,
      type_line: 'Instant',
      oracle_text: 'Create two 1/1 white Soldier creature tokens.',
      colors: ['W'],
      color_identity: ['W'],
    });
    expect(raiseAlarm.base.compileCoverage).toBe('FULL');

    const pumpCounter = mapScryfallCardToDeckEntry({
      name: 'Travel Preparations',
      mana_cost: '{1}{G}',
      cmc: 2,
      type_line: 'Sorcery',
      oracle_text: 'Put a +1/+1 counter on target creature.',
      colors: ['G'],
      color_identity: ['G'],
    });
    expect(pumpCounter.base.compileCoverage).toBe('FULL');

    let state = createInitialGameState(
      makeDecks(
        [
          { cardDefId: 'ds', ...doubling },
          { cardDefId: 'rta', ...raiseAlarm },
          { cardDefId: 'tp', ...pumpCounter },
        ],
        [],
      ),
      10,
    ).state;

    // Put Doubling Season on battlefield under p1
    state = moveObjectToZone(state, findCard(state, 'p1', 'Doubling Season'), Zone.Battlefield, {
      controllerId: 'p1',
    }).nextState;

    // Cast Raise the Alarm -> should create 4 Soldier tokens (2 * 2) and emit ReplacementApplied!
    const castSetup = putInHandWithMana(state, 'p1', 'Raise the Alarm', {
      [ManaType.White]: 1,
      [ManaType.Colorless]: 1,
    });
    const castRes = dispatchAction(castSetup.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: castSetup.objectId,
      fromZone: Zone.Hand,
    });
    expect(castRes.errors).toEqual([]);
    const resolved = resolveStack(castRes.nextState);
    state = resolved.state;

    const soldiers = state.battlefield.filter((id) => state.objects[id]?.base.name === 'Soldier');
    expect(soldiers).toHaveLength(4);
    expect(resolved.events.some((e) => e.type === EventType.ReplacementApplied)).toBe(true);

    // Put 1 +1/+1 counter on a Soldier -> Doubling Season doubles it to 2!
    const ctrSetup = putInHandWithMana(state, 'p1', 'Travel Preparations', {
      [ManaType.Green]: 1,
      [ManaType.Colorless]: 1,
    });
    const castCtr = dispatchAction(ctrSetup.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: ctrSetup.objectId,
      fromZone: Zone.Hand,
      targets: [{ kind: 'OBJECT', id: soldiers[0]! }],
    });
    expect(castCtr.errors).toEqual([]);
    const ctrResolved = resolveStack(castCtr.nextState);
    expect(ctrResolved.state.objects[soldiers[0]!]?.counters[CounterType.PlusOnePlusOne]).toBe(2);
  });

  it('compiles Soul-Scar Mage, Embermaw Hellion, and Lightning Bolt purely from Scryfall text and chains CR 614 damage replacements', () => {
    const soulScar = mapScryfallCardToDeckEntry({
      name: 'Soul-Scar Mage',
      mana_cost: '{R}',
      cmc: 1,
      type_line: 'Creature — Human Wizard',
      oracle_text:
        'Prowess\nIf a source you control would deal noncombat damage to a creature an opponent controls, put that many -1/-1 counters on that creature instead.',
      colors: ['R'],
      color_identity: ['R'],
      power: '1',
      toughness: '2',
      keywords: ['Prowess'],
    });
    expect(soulScar.base.compileCoverage).toBe('FULL');

    const hellion = mapScryfallCardToDeckEntry({
      name: 'Embermaw Hellion',
      mana_cost: '{3}{R}{R}',
      cmc: 5,
      type_line: 'Creature — Hellion',
      oracle_text:
        "Trample (This creature can deal excess combat damage to the player or planeswalker it's attacking.)\nIf another red source you control would deal damage to a permanent or player, it deals that much damage plus 1 to that permanent or player instead.",
      colors: ['R'],
      color_identity: ['R'],
      power: '4',
      toughness: '5',
      keywords: ['Trample'],
    });
    expect(hellion.base.compileCoverage).toBe('FULL');

    const hydra = mapScryfallCardToDeckEntry({
      name: 'Benevolent Hydra',
      mana_cost: '{X}{G}{G}',
      cmc: 2,
      type_line: 'Creature — Hydra',
      oracle_text:
        'This creature enters with X +1/+1 counters on it.\nIf one or more +1/+1 counters would be put on another creature you control, that many plus one +1/+1 counters are put on it instead.\n{T}, Remove a +1/+1 counter from this creature: Put a +1/+1 counter on another target creature you control.',
      colors: ['G'],
      color_identity: ['G'],
      power: '0',
      toughness: '0',
    });
    expect(hydra.base.compileCoverage).toBe('FULL');
    expect(hydra.base.abilities).toHaveLength(3);

    const doubling = mapScryfallCardToDeckEntry({
      name: 'Doubling Season',
      mana_cost: '{4}{G}',
      cmc: 5,
      type_line: 'Enchantment',
      oracle_text:
        'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.\nIf an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.',
      colors: ['G'],
      color_identity: ['G'],
    });

    const bolt = mapScryfallCardToDeckEntry({
      name: 'Lightning Bolt',
      mana_cost: '{R}',
      cmc: 1,
      type_line: 'Instant',
      oracle_text: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
      color_identity: ['R'],
    });
    expect(bolt.base.compileCoverage).toBe('FULL');

    let state = createInitialGameState(
      makeDecks(
        [
          { cardDefId: 'ssm', ...soulScar },
          { cardDefId: 'eh', ...hellion },
          { cardDefId: 'bh', ...hydra },
          { cardDefId: 'ds', ...doubling },
          { cardDefId: 'bolt', ...bolt },
        ],
        [{ cardDefId: 'opp_beast', base: makeVanilla('Target Beast', 5, 5) }],
      ),
      11,
    ).state;

    const ssmMoved = moveObjectToZone(state, findCard(state, 'p1', 'Soul-Scar Mage'), Zone.Battlefield, {
      controllerId: 'p1',
    });
    state = ssmMoved.nextState;
    state = moveObjectToZone(state, findCard(state, 'p1', 'Embermaw Hellion'), Zone.Battlefield, {
      controllerId: 'p1',
    }).nextState;
    state = moveObjectToZone(state, findCard(state, 'p1', 'Benevolent Hydra'), Zone.Battlefield, {
      controllerId: 'p1',
    }).nextState;
    state = moveObjectToZone(state, findCard(state, 'p1', 'Doubling Season'), Zone.Battlefield, {
      controllerId: 'p1',
    }).nextState;
    const oppBeastMoved = moveObjectToZone(
      state,
      findCard(state, 'p2', 'Target Beast'),
      Zone.Battlefield,
      { controllerId: 'p2' },
    );
    state = oppBeastMoved.nextState;

    // CR 616.1 Test A (Beneficial counters): P1's Soul-Scar Mage receives 1 +1/+1 counter with both
    // Benevolent Hydra (+1) and Doubling Season (x2). P1 (affected controller) applies +1 BEFORE x2 -> (1+1)*2 = 4!
    const ctrCalc = resolveCounterPlacementReplacement(
      state,
      state.objects[ssmMoved.newObjectId]!,
      CounterType.PlusOnePlusOne,
      1,
    );
    expect(ctrCalc.amount).toBe(4);
    expect(ctrCalc.appliedEffectIds).toHaveLength(2);

    // CR 616.1 Test B (Competing damage replacements): Lightning Bolt (3 noncombat damage) targets P2's 5/5 Beast.
    // Under CR 616.1, P2 (controller of affected Beast) chooses order between Embermaw (+1) and Soul-Scar (-1/-1 counters):
    // - Default affected-player optimal order applies Soul-Scar FIRST -> event ceases to be damage (CR 616.1f), so Embermaw does NOT apply -> 3 -1/-1 counters (5/5 -> 2/2)!
    const boltSetup = putInHandWithMana(state, 'p1', 'Lightning Bolt', { [ManaType.Red]: 1 });
    const castBolt = dispatchAction(boltSetup.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: boltSetup.objectId,
      fromZone: Zone.Hand,
      targets: [{ kind: 'OBJECT', id: oppBeastMoved.newObjectId }],
    });
    expect(castBolt.errors).toEqual([]);

    // Also explicitly verify the alternate legal CR 616.1 ordering (Embermaw first -> 4, then Soul-Scar -> 4 -1/-1 counters)
    const activeRepls = gatherActiveReplacementEffects(castBolt.nextState);
    const emberId = activeRepls.find((e) => e.action === 'MODIFY_DAMAGE')!.id;
    const ssmId = activeRepls.find((e) => e.action === 'DAMAGE_AS_MINUS_COUNTERS')!.id;
    const boltOnStackObj = castBolt.nextState.objects[castBolt.nextState.stack[0]!.sourceId]!;
    const altOrder = resolveDamageReplacement(
      castBolt.nextState,
      boltOnStackObj,
      'p1',
      castBolt.nextState.objects[oppBeastMoved.newObjectId]!,
      3,
      false,
      [emberId, ssmId],
    );
    expect(altOrder.amount).toBe(4);
    expect(altOrder.asMinusOneCounters).toBe(true);

    // Resolving Lightning Bolt uses affected player's optimal CR 616.1 order (Soul-Scar first -> 3 counters, 5/5 -> 2/2)
    const res = resolveStack(castBolt.nextState);
    const evalState = evaluateAllCharacteristics(res.state);
    const beast = evalState.objects[oppBeastMoved.newObjectId]!;
    expect(beast.damageMarked).toBe(0);
    expect(beast.counters[CounterType.MinusOneMinusOne]).toBe(3);
    expect(beast.computed?.effective.power).toBe(2);
    expect(beast.computed?.effective.toughness).toBe(2);
  });

  it('compiles Colossal Growth (Layer 7c + Layer 6 EOT), Glorious Anthem (Layer 7c), and Topography Tracker (ETB Map token) purely from Scryfall text', () => {
    const colossal = mapScryfallCardToDeckEntry({
      name: 'Colossal Growth',
      mana_cost: '{1}{G}',
      cmc: 2,
      type_line: 'Instant',
      oracle_text: 'Target creature gets +4/+4 and gains trample and haste until end of turn.',
      colors: ['G'],
      color_identity: ['G'],
    });
    expect(colossal.base.compileCoverage).toBe('FULL');

    const anthem = mapScryfallCardToDeckEntry({
      name: 'Glorious Anthem',
      mana_cost: '{1}{W}{W}',
      cmc: 3,
      type_line: 'Enchantment',
      oracle_text: 'Creatures you control get +1/+1.',
      colors: ['W'],
      color_identity: ['W'],
    });
    expect(anthem.base.compileCoverage).toBe('FULL');

    const tracker = mapScryfallCardToDeckEntry({
      name: 'Topography Tracker',
      mana_cost: '{2}{G}',
      cmc: 3,
      type_line: 'Creature — Merfolk Scout',
      oracle_text: 'When this creature enters, create a Map token.',
      colors: ['G'],
      color_identity: ['G'],
      power: '2',
      toughness: '2',
    });
    expect(tracker.base.compileCoverage).toBe('FULL');

    let state = createInitialGameState(
      makeDecks(
        [
          { cardDefId: 'cg', ...colossal },
          { cardDefId: 'ga', ...anthem },
          { cardDefId: 'tt', ...tracker },
        ],
        [],
      ),
      12,
    ).state;

    state = moveObjectToZone(state, findCard(state, 'p1', 'Glorious Anthem'), Zone.Battlefield, {
      controllerId: 'p1',
    }).nextState;

    // Cast Topography Tracker -> resolves, enters as 3/3 (Glorious Anthem), ETB triggers and creates a Map artifact token
    const ttSetup = putInHandWithMana(state, 'p1', 'Topography Tracker', {
      [ManaType.Green]: 1,
      [ManaType.Colorless]: 2,
    });
    const castTt = dispatchAction(ttSetup.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: ttSetup.objectId,
      fromZone: Zone.Hand,
    });
    expect(castTt.errors).toEqual([]);
    state = resolveStack(castTt.nextState).state;

    const trackerBfId = state.battlefield.find(
      (id) => state.objects[id]?.base.name === 'Topography Tracker',
    )!;
    expect(trackerBfId).toBeDefined();
    expect(state.battlefield.some((id) => state.objects[id]?.base.name === 'Map')).toBe(true);

    // Cast Colossal Growth targeting Topography Tracker -> 2+1+4 = 7/7 with Trample & Haste
    const cgSetup = putInHandWithMana(state, 'p1', 'Colossal Growth', {
      [ManaType.Green]: 1,
      [ManaType.Colorless]: 1,
    });
    const castCg = dispatchAction(cgSetup.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: cgSetup.objectId,
      fromZone: Zone.Hand,
      targets: [{ kind: 'OBJECT', id: trackerBfId }],
    });
    expect(castCg.errors).toEqual([]);
    const evalAfter = evaluateAllCharacteristics(resolveStack(castCg.nextState).state);
    const effTracker = evalAfter.objects[trackerBfId]!.computed!.effective;
    expect(effTracker.power).toBe(7);
    expect(effTracker.toughness).toBe(7);
    expect(effTracker.keywords).toContain(Keyword.Trample);
    expect(effTracker.keywords).toContain(Keyword.Haste);
  });

  it('compiles Saga chapters (CR 714) purely from text, enters with 1 lore counter, triggers Chapter I, and honestly marks uncompiled clauses PARTIAL', () => {
    const saga = mapScryfallCardToDeckEntry({
      name: 'Fable of the Mirror-Breaker',
      mana_cost: '{2}{R}',
      cmc: 3,
      type_line: 'Enchantment — Saga',
      oracle_text:
        '(As this Saga enters and after your draw step, add a lore counter.)\nI — Create a 2/2 red Goblin Shaman creature token.\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed under your control.',
      colors: ['R'],
      color_identity: ['R'],
    });
    expect(saga.base.sagaFinalChapter).toBe(3);
    // All three chapters of Fable of the Mirror-Breaker now compile cleanly to FULL
    expect(saga.base.compileCoverage).toBe('FULL');

    // Exotic uncompiled chapter clauses are still honestly flagged as PARTIAL
    const exoticSaga = mapScryfallCardToDeckEntry({
      name: 'Exotic Chronicle',
      mana_cost: '{3}{U}',
      cmc: 4,
      type_line: 'Enchantment — Saga',
      oracle_text: 'I — Draw a card.\nII — Take an extra turn after this one.',
      colors: ['U'],
      color_identity: ['U'],
    });
    expect(exoticSaga.base.compileCoverage).toBe('PARTIAL');
    expect(exoticSaga.base.unparsedClauses?.length).toBeGreaterThanOrEqual(1);

    const sagaSetup = putInHandWithMana(
      createInitialGameState(makeDecks([{ cardDefId: 'fable', ...saga }], []), 13).state,
      'p1',
      'Fable of the Mirror-Breaker',
      { [ManaType.Red]: 1, [ManaType.Colorless]: 2 },
    );
    const castSaga = dispatchAction(sagaSetup.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: sagaSetup.objectId,
      fromZone: Zone.Hand,
    });
    expect(castSaga.errors).toEqual([]);
    const resolved = resolveStack(castSaga.nextState);
    const sagaBfId = resolved.state.battlefield.find(
      (id) => resolved.state.objects[id]?.base.name === 'Fable of the Mirror-Breaker',
    )!;
    expect(resolved.state.objects[sagaBfId]?.counters[CounterType.Lore]).toBe(1);
    expect(
      resolved.state.battlefield.some((id) => resolved.state.objects[id]?.base.name === 'Goblin Shaman'),
    ).toBe(true);
  });

  it('compiles real Scryfall Colossal Growth with Kicker {R} and applies unkicked (+3/+3) vs kicked (+4/+4, trample, haste) ONLY to the targeted creature', () => {
    const realColossal = mapScryfallCardToDeckEntry({
      name: 'Colossal Growth',
      mana_cost: '{1}{G}',
      cmc: 2,
      type_line: 'Instant',
      oracle_text:
        'Kicker {R} (You may pay an additional {R} as you cast this spell.)\nTarget creature gets +3/+3 until end of turn. If this spell was kicked, instead that creature gets +4/+4 and gains trample and haste until end of turn.',
      colors: ['G'],
      color_identity: ['G', 'R'],
    });
    expect(realColossal.base.compileCoverage).toBe('FULL');
    const spellAb = realColossal.base.abilities.find((a): a is SpellAbility => a.kind === AbilityKind.Spell)!;
    expect(spellAb).toBeDefined();
    expect(spellAb.kickerCost).toHaveLength(1);
    expect(spellAb.kickerCost![0]?.mana?.R).toBe(1);
    expect(spellAb.kickedReplacesBase).toBe(true);
    expect(spellAb.kickedEffects?.length).toBeGreaterThanOrEqual(2);

    const makeMatchState = (seed: number) => {
      let s = createInitialGameState(
        makeDecks(
          [
            { cardDefId: 'cg1', ...realColossal },
            { cardDefId: 'c1', base: makeVanilla('Alpha Bear', 2, 2) },
            { cardDefId: 'c2', base: makeVanilla('Bystander Bear', 2, 2) },
          ],
          [],
        ),
        seed,
      ).state;
      const m1 = moveObjectToZone(s, findCard(s, 'p1', 'Alpha Bear'), Zone.Battlefield, { controllerId: 'p1' });
      const m2 = moveObjectToZone(m1.nextState, findCard(m1.nextState, 'p1', 'Bystander Bear'), Zone.Battlefield, {
        controllerId: 'p1',
      });
      return { state: m2.nextState, alphaId: m1.newObjectId, bystanderId: m2.newObjectId };
    };

    // Case 1: Unkicked ({1}{G}) -> ONLY Alpha Bear gets +3/+3 (5/5, NO trample, NO haste); Bystander stays 2/2!
    const case1 = makeMatchState(31);
    const setupUnkicked = putInHandWithMana(case1.state, 'p1', 'Colossal Growth', {
      [ManaType.Green]: 1,
      [ManaType.Colorless]: 1,
    });
    const legalNoRed = getLegalActions(setupUnkicked.state, 'p1').filter(
      (a) => a.action.type === ActionType.CastSpell && a.action.objectId === setupUnkicked.objectId,
    );
    expect(legalNoRed.some((a) => a.action.type === ActionType.CastSpell && !a.action.kicked)).toBe(true);
    expect(legalNoRed.some((a) => a.action.type === ActionType.CastSpell && a.action.kicked === true)).toBe(false);

    // Attempting kicked: true without {R} must fail with InsufficientMana!
    const badKicked = dispatchAction(setupUnkicked.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: setupUnkicked.objectId,
      fromZone: Zone.Hand,
      targets: [{ kind: 'OBJECT', id: case1.alphaId }],
      kicked: true,
    });
    expect(badKicked.errors.some((e) => e.code === EngineErrorCode.InsufficientMana)).toBe(true);

    const castUnkicked = dispatchAction(setupUnkicked.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: setupUnkicked.objectId,
      fromZone: Zone.Hand,
      targets: [{ kind: 'OBJECT', id: case1.alphaId }],
    });
    expect(castUnkicked.errors).toEqual([]);
    expect(castUnkicked.nextState.stack[0]?.wasKicked).toBeUndefined();
    const evalUnkicked = evaluateAllCharacteristics(resolveStack(castUnkicked.nextState).state);
    const alphaUnkicked = evalUnkicked.objects[case1.alphaId]!.computed!.effective;
    const bystanderUnkicked = evalUnkicked.objects[case1.bystanderId]!.computed!.effective;
    expect(alphaUnkicked.power).toBe(5);
    expect(alphaUnkicked.toughness).toBe(5);
    expect(alphaUnkicked.keywords).not.toContain(Keyword.Trample);
    expect(alphaUnkicked.keywords).not.toContain(Keyword.Haste);
    expect(bystanderUnkicked.power).toBe(2);
    expect(bystanderUnkicked.toughness).toBe(2);
    expect(bystanderUnkicked.keywords).toEqual([]);

    // Case 2: Kicked ({1}{G}{R}) -> legalActions offers BOTH unkicked & kicked; kicked applies +4/+4 + trample + haste ONLY to target!
    const case2 = makeMatchState(32);
    const setupKicked = putInHandWithMana(case2.state, 'p1', 'Colossal Growth', {
      [ManaType.Green]: 1,
      [ManaType.Red]: 1,
      [ManaType.Colorless]: 1,
    });
    const legalWithRed = getLegalActions(setupKicked.state, 'p1').filter(
      (a) => a.action.type === ActionType.CastSpell && a.action.objectId === setupKicked.objectId,
    );
    expect(legalWithRed.some((a) => a.action.type === ActionType.CastSpell && !a.action.kicked)).toBe(true);
    expect(legalWithRed.some((a) => a.action.type === ActionType.CastSpell && a.action.kicked === true)).toBe(true);

    const castKicked = dispatchAction(setupKicked.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: setupKicked.objectId,
      fromZone: Zone.Hand,
      targets: [{ kind: 'OBJECT', id: case2.alphaId }],
      kicked: true,
    });
    expect(castKicked.errors).toEqual([]);
    expect(castKicked.nextState.stack[0]?.wasKicked).toBe(true);
    expect(castKicked.nextState.players.p1!.manaPool.R).toBe(0);
    const evalKicked = evaluateAllCharacteristics(resolveStack(castKicked.nextState).state);
    const alphaKicked = evalKicked.objects[case2.alphaId]!.computed!.effective;
    const bystanderKicked = evalKicked.objects[case2.bystanderId]!.computed!.effective;
    expect(alphaKicked.power).toBe(6);
    expect(alphaKicked.toughness).toBe(6);
    expect(alphaKicked.keywords).toContain(Keyword.Trample);
    expect(alphaKicked.keywords).toContain(Keyword.Haste);
    expect(bystanderKicked.power).toBe(2);
    expect(bystanderKicked.toughness).toBe(2);
    expect(bystanderKicked.keywords).toEqual([]);
  });

  it('compiles and enforces CR 508/509/101.2 restrictions, Regenerate, RevealHand, Aura buffs, and additional cast costs', () => {
    const cantBlockGuy = mapScryfallCardToDeckEntry({
      name: 'Reckless Brute',
      mana_cost: '{1}{R}',
      cmc: 2,
      type_line: 'Creature — Goblin Warrior',
      oracle_text: "Reckless Brute can't block.\nReckless Brute attacks each combat if able.",
      colors: ['R'],
      color_identity: ['R'],
      power: '3',
      toughness: '1',
    });
    expect(cantBlockGuy.base.compileCoverage).toBe('FULL');
    expect(cantBlockGuy.base.cantBlock).toBe(true);
    expect(cantBlockGuy.base.mustAttackIfAble).toBe(true);

    const unblockableGuy = mapScryfallCardToDeckEntry({
      name: 'Invisible Stalker Test',
      mana_cost: '{1}{U}',
      cmc: 2,
      type_line: 'Creature — Human Rogue',
      oracle_text: "Hexproof\nInvisible Stalker Test can't be blocked.",
      colors: ['U'],
      color_identity: ['U'],
      power: '1',
      toughness: '1',
    });
    expect(unblockableGuy.base.compileCoverage).toBe('FULL');
    expect(unblockableGuy.base.cantBeBlocked).toBe(true);

    const uncounterableSpell = mapScryfallCardToDeckEntry({
      name: 'Banefire Test',
      mana_cost: '{1}{G}',
      cmc: 2,
      type_line: 'Creature — Beast',
      oracle_text: "This spell can't be countered.",
      colors: ['G'],
      color_identity: ['G'],
      power: '3',
      toughness: '3',
    });
    expect(uncounterableSpell.base.compileCoverage).toBe('FULL');
    expect(uncounterableSpell.base.cantBeCountered).toBe(true);

    const counterspell = mapScryfallCardToDeckEntry({
      name: 'Counterspell',
      mana_cost: '{U}{U}',
      cmc: 2,
      type_line: 'Instant',
      oracle_text: 'Counter target spell.',
      colors: ['U'],
      color_identity: ['U'],
    });
    expect(counterspell.base.compileCoverage).toBe('FULL');

    const regenTroll = mapScryfallCardToDeckEntry({
      name: 'Cudgel Troll Test',
      mana_cost: '{2}{G}{G}',
      cmc: 4,
      type_line: 'Creature — Troll',
      oracle_text: '{G}: Regenerate Cudgel Troll Test.',
      colors: ['G'],
      color_identity: ['G'],
      power: '4',
      toughness: '3',
    });
    expect(regenTroll.base.compileCoverage).toBe('FULL');

    const peek = mapScryfallCardToDeckEntry({
      name: 'Gitaxian Peek Test',
      mana_cost: '{U}',
      cmc: 1,
      type_line: 'Sorcery',
      oracle_text: 'Target opponent reveals their hand.\nDraw a card.',
      colors: ['U'],
      color_identity: ['U'],
    });
    expect(peek.base.compileCoverage).toBe('FULL');

    const aura = mapScryfallCardToDeckEntry({
      name: 'Angelic Blessing Aura',
      mana_cost: '{1}{W}',
      cmc: 2,
      type_line: 'Enchantment — Aura',
      oracle_text: 'Enchant creature\nEnchanted creature gets +2/+2 and has flying.',
      colors: ['W'],
      color_identity: ['W'],
    });
    expect(aura.base.compileCoverage).toBe('FULL');
    const auraStatics = aura.base.abilities.filter((a): a is StaticAbility => a.kind === AbilityKind.Static);
    const auraEffects = auraStatics.flatMap((a) => a.continuousEffects ?? []);
    expect(auraEffects.length).toBeGreaterThanOrEqual(2);
    expect(
      auraEffects.every(
        (e) => e.duration === EffectDuration.AsLongAsAttached && e.filter.attachedToSource === true,
      ),
    ).toBe(true);

    const villageRites = mapScryfallCardToDeckEntry({
      name: 'Village Rites',
      mana_cost: '{B}',
      cmc: 1,
      type_line: 'Instant',
      oracle_text: 'As an additional cost to cast this spell, sacrifice a creature.\nDraw two cards.',
      colors: ['B'],
      color_identity: ['B'],
    });
    expect(villageRites.base.compileCoverage).toBe('FULL');
    const vrSpell = villageRites.base.abilities.find((a): a is SpellAbility => a.kind === AbilityKind.Spell)!;
    expect(vrSpell.additionalCosts?.length).toBe(1);

    // 1. Enforce cantBlock & cantBeBlocked in DeclareBlockers & getLegalActions
    let state = createInitialGameState(
      makeDecks(
        [
          { cardDefId: 'unb', ...unblockableGuy },
          { cardDefId: 'unc', ...uncounterableSpell },
          { cardDefId: 'troll', ...regenTroll },
          { cardDefId: 'peek', ...peek },
        ],
        [
          { cardDefId: 'cb', ...cantBlockGuy },
          { cardDefId: 'norm', base: makeVanilla('Normal Blocker', 2, 2) },
          { cardDefId: 'cs', ...counterspell },
        ],
      ),
      41,
    ).state;

    const unbBf = moveObjectToZone(state, findCard(state, 'p1', 'Invisible Stalker Test'), Zone.Battlefield, {
      controllerId: 'p1',
    });
    const cbBf = moveObjectToZone(unbBf.nextState, findCard(unbBf.nextState, 'p2', 'Reckless Brute'), Zone.Battlefield, {
      controllerId: 'p2',
    });
    const normBf = moveObjectToZone(cbBf.nextState, findCard(cbBf.nextState, 'p2', 'Normal Blocker'), Zone.Battlefield, {
      controllerId: 'p2',
    });
    const trollBf = moveObjectToZone(
      normBf.nextState,
      findCard(normBf.nextState, 'p1', 'Cudgel Troll Test'),
      Zone.Battlefield,
      { controllerId: 'p1' },
    );
    state = evaluateAllCharacteristics({
      ...trollBf.nextState,
      phase: TurnPhase.Combat,
      step: TurnStep.DeclareBlockers,
      activePlayerId: 'p1',
      priorityPlayerId: 'p2',
      combat: {
        attackers: [
          {
            attackerId: unbBf.newObjectId,
            controllerId: 'p1',
            defender: { kind: 'PLAYER', id: 'p2' },
            blockedBy: [],
            damageAssignmentOrder: [],
            hasDealtFirstStrikeDamage: false,
            hasDealtRegularDamage: false,
          },
          {
            attackerId: trollBf.newObjectId,
            controllerId: 'p1',
            defender: { kind: 'PLAYER', id: 'p2' },
            blockedBy: [],
            damageAssignmentOrder: [],
            hasDealtFirstStrikeDamage: false,
            hasDealtRegularDamage: false,
          },
        ],
        blockers: [],
        damageAssignments: [],
        attackersDeclared: true,
        blockersDeclaredBy: [],
        defendersPendingBlockDeclaration: ['p2'],
        firstStrikeStepNeeded: false,
      },
    });

    // Normal Blocker cannot block Invisible Stalker Test (cantBeBlocked)
    const illegalUnblockable = dispatchAction(state, {
      type: ActionType.DeclareBlockers,
      playerId: 'p2',
      declarations: [{ blockerId: normBf.newObjectId, blockingAttackerIds: [unbBf.newObjectId] }],
    });
    expect(illegalUnblockable.errors.some((e) => e.code === EngineErrorCode.IllegalBlocker)).toBe(true);

    // Reckless Brute cannot block Cudgel Troll Test (cantBlock)
    const illegalCantBlock = dispatchAction(state, {
      type: ActionType.DeclareBlockers,
      playerId: 'p2',
      declarations: [{ blockerId: cbBf.newObjectId, blockingAttackerIds: [trollBf.newObjectId] }],
    });
    expect(illegalCantBlock.errors.some((e) => e.code === EngineErrorCode.IllegalBlocker)).toBe(true);

    // Legal actions for DeclareBlockers must exclude both cantBeBlocked attacker & cantBlock blocker
    const legalBlockActions = getLegalActions(state, 'p2').filter(
      (a) => a.action.type === ActionType.DeclareBlockers,
    );
    for (const entry of legalBlockActions) {
      if (entry.action.type === ActionType.DeclareBlockers) {
        for (const decl of entry.action.declarations) {
          expect(decl.blockerId).not.toBe(cbBf.newObjectId);
          expect(decl.blockingAttackerIds).not.toContain(unbBf.newObjectId);
        }
      }
    }

    // 1b. Activate Regenerate on Cudgel Troll Test -> adds REGENERATION_SHIELD counter
    const regenAbility = trollBf.nextState.objects[trollBf.newObjectId]!.base.abilities.find(
      (a): a is ActivatedAbility => a.kind === AbilityKind.Activated,
    )!;
    expect(regenAbility).toBeDefined();
    const regenState: GameState = {
      ...trollBf.nextState,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      players: {
        ...trollBf.nextState.players,
        p1: {
          ...trollBf.nextState.players.p1!,
          manaPool: addManaToPool(trollBf.nextState.players.p1!.manaPool, { [ManaType.Green]: 1 }),
        },
      },
    };
    const actRegen = dispatchAction(regenState, {
      type: ActionType.ActivateAbility,
      playerId: 'p1',
      sourceId: trollBf.newObjectId,
      abilityId: regenAbility.id,
    });
    expect(actRegen.errors).toEqual([]);
    const afterRegen = resolveStack(actRegen.nextState);
    expect(afterRegen.state.objects[trollBf.newObjectId]?.counters['REGENERATION_SHIELD']).toBe(1);

    // 2. Enforce cantBeCountered (CR 101.2): Counterspell resolves without countering Banefire Test
    const castUncSetup = putInHandWithMana(trollBf.nextState, 'p1', 'Banefire Test', {
      [ManaType.Green]: 1,
      [ManaType.Colorless]: 1,
    });
    const castUnc = dispatchAction(castUncSetup.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: castUncSetup.objectId,
      fromZone: Zone.Hand,
    });
    expect(castUnc.errors).toEqual([]);
    const uncStackId = castUnc.nextState.stack[0]!.id;

    // Pass priority to p2 with Counterspell + {U}{U}
    const p1Pass = dispatchAction(castUnc.nextState, { type: ActionType.PassPriority, playerId: 'p1' });
    const csId = findCard(p1Pass.nextState, 'p2', 'Counterspell');
    const csMoved = moveObjectToZone(p1Pass.nextState, csId, Zone.Hand);
    const p2Ready: GameState = {
      ...csMoved.nextState,
      players: {
        ...csMoved.nextState.players,
        p2: {
          ...csMoved.nextState.players.p2!,
          manaPool: addManaToPool(csMoved.nextState.players.p2!.manaPool, { [ManaType.Blue]: 2 }),
        },
      },
    };
    const castCs = dispatchAction(p2Ready, {
      type: ActionType.CastSpell,
      playerId: 'p2',
      objectId: csMoved.newObjectId,
      fromZone: Zone.Hand,
      targets: [{ kind: 'STACK_ITEM', id: uncStackId }],
    });
    expect(castCs.errors).toEqual([]);
    const afterUncounterable = resolveStack(castCs.nextState);
    expect(
      afterUncounterable.state.battlefield.some((id) => afterUncounterable.state.objects[id]?.base.name === 'Banefire Test'),
    ).toBe(true);

    // 3. Enforce RevealHand emits EventType.CardRevealed & draws 1 card
    const peekSetup = putInHandWithMana(trollBf.nextState, 'p1', 'Gitaxian Peek Test', { [ManaType.Blue]: 1 });
    const castPeek = dispatchAction(peekSetup.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: peekSetup.objectId,
      fromZone: Zone.Hand,
      targets: [{ kind: 'PLAYER', id: 'p2' }],
    });
    expect(castPeek.errors).toEqual([]);
    const resolvedPeek = resolveStack(castPeek.nextState);
    expect(resolvedPeek.events.some((e) => e.type === EventType.CardRevealed)).toBe(true);
    expect(resolvedPeek.events.some((e) => e.type === EventType.CardDrawn && e.playerId === 'p1')).toBe(true);
  });

  it('compiles and resolves Rain of Embers (each creature + each player), Rupture Spire (sacrifice unless pay), Cliffhaven Kitesail (ETB attach), and Blinding Souleater (tap + diff + heuristic targeting)', () => {
    const rainOfEmbers = mapScryfallCardToDeckEntry({
      name: 'Rain of Embers',
      mana_cost: '{R}',
      cmc: 1,
      type_line: 'Sorcery',
      oracle_text: 'Rain of Embers deals 1 damage to each creature and each player.',
      colors: ['R'],
      color_identity: ['R'],
    });
    expect(rainOfEmbers.base.compileCoverage).toBe('FULL');

    const ruptureSpire = mapScryfallCardToDeckEntry({
      name: 'Rupture Spire',
      mana_cost: '',
      cmc: 0,
      type_line: 'Land',
      oracle_text:
        'This land enters tapped.\nWhen this land enters, sacrifice it unless you pay {1}.\n{T}: Add one mana of any color.',
      colors: [],
      color_identity: [],
    });
    expect(ruptureSpire.base.compileCoverage).toBe('FULL');

    const kitesail = mapScryfallCardToDeckEntry({
      name: 'Cliffhaven Kitesail',
      mana_cost: '{1}',
      cmc: 1,
      type_line: 'Artifact — Equipment',
      oracle_text:
        'When this Equipment enters, attach it to target creature you control.\nEquipped creature has flying.\nEquip {2} ({2}: Attach to target creature you control. Equip only as a sorcery.)',
      colors: [],
      color_identity: [],
    });
    expect(kitesail.base.compileCoverage).toBe('FULL');

    const souleater = mapScryfallCardToDeckEntry({
      name: 'Blinding Souleater',
      mana_cost: '{3}',
      cmc: 3,
      type_line: 'Artifact Creature — Phyrexian Cleric',
      oracle_text: '{W/P}, {T}: Tap target creature. ({W/P} can be paid with either {W} or 2 life.)',
      power: '1',
      toughness: '3',
      colors: [],
      color_identity: ['W'],
    });
    expect(souleater.base.compileCoverage).toBe('FULL');

    let state = createInitialGameState(
      makeDecks(
        [
          { cardDefId: 'rain_of_embers', base: rainOfEmbers.base },
          { cardDefId: 'rupture_spire', base: ruptureSpire.base },
          { cardDefId: 'cliffhaven_kitesail', base: kitesail.base },
          { cardDefId: 'blinding_souleater', base: souleater.base },
        ],
        [],
      ),
      505,
    ).state;

    // 1. Rain of Embers deals 1 damage to BOTH creatures AND BOTH players (even with an opponent creature on board)
    const p2Cre = moveObjectToZone(state, findCard(state, 'p2', 'p2 Filler 0'), Zone.Battlefield, {
      controllerId: 'p2',
    });
    state = p2Cre.nextState;
    const p1LifeBefore = state.players.p1!.life;
    const p2LifeBefore = state.players.p2!.life;
    const rainSetup = putInHandWithMana(state, 'p1', 'Rain of Embers', { [ManaType.Red]: 1 });
    const castRain = dispatchAction(rainSetup.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: rainSetup.objectId,
      fromZone: Zone.Hand,
    });
    expect(castRain.errors).toEqual([]);
    const afterRain = resolveStack(castRain.nextState);
    expect(afterRain.state.players.p1!.life).toBe(p1LifeBefore - 1);
    expect(afterRain.state.players.p2!.life).toBe(p2LifeBefore - 1);
    expect(afterRain.state.objects[p2Cre.newObjectId]?.damageMarked).toBe(1);

    // 2. Rupture Spire: pays {1} when mana is in pool -> stays on battlefield tapped; sacrifices when mana pool empty
    const spirePaySetup = putInHandWithMana(afterRain.state, 'p1', 'Rupture Spire', {
      [ManaType.Colorless]: 1,
    });
    const playSpirePay = dispatchAction(spirePaySetup.state, {
      type: ActionType.PlayLand,
      playerId: 'p1',
      objectId: spirePaySetup.objectId,
    });
    expect(playSpirePay.errors).toEqual([]);
    expect(playSpirePay.nextState.stack.length).toBe(1);
    const afterSpirePay = resolveStack(playSpirePay.nextState);
    expect(afterSpirePay.events.some((e) => e.type === EventType.ManaSpent)).toBe(true);
    const spireOnBf = afterSpirePay.state.battlefield.find(
      (id) => afterSpirePay.state.objects[id]?.base.name === 'Rupture Spire',
    );
    expect(spireOnBf).toBeDefined();
    expect(afterSpirePay.state.objects[spireOnBf!]?.tapped).toBe(true);

    // Second copy with empty mana pool sacrifices to graveyard
    const spireSacState = createInitialGameState(
      makeDecks([{ cardDefId: 'rupture_spire_2', base: ruptureSpire.base }], []),
      506,
    ).state;
    const spireSacSetup = putInHandWithMana(spireSacState, 'p1', 'Rupture Spire', {});
    const playSpireSac = dispatchAction(spireSacSetup.state, {
      type: ActionType.PlayLand,
      playerId: 'p1',
      objectId: spireSacSetup.objectId,
    });
    expect(playSpireSac.errors).toEqual([]);
    const afterSpireSac = resolveStack(playSpireSac.nextState);
    expect(
      afterSpireSac.state.battlefield.some(
        (id) => afterSpireSac.state.objects[id]?.base.name === 'Rupture Spire',
      ),
    ).toBe(false);
    expect(
      afterSpireSac.state.players.p1!.graveyard.some(
        (id) => afterSpireSac.state.objects[id]?.base.name === 'Rupture Spire',
      ),
    ).toBe(true);

    // 3. Cliffhaven Kitesail: ETB trigger attaches it to target creature you control and grants Flying (Layer 6)
    const p1Cre = moveObjectToZone(afterRain.state, findCard(afterRain.state, 'p1', 'p1 Filler 0'), Zone.Battlefield, {
      controllerId: 'p1',
    });
    const kiteSetup = putInHandWithMana(p1Cre.nextState, 'p1', 'Cliffhaven Kitesail', {
      [ManaType.Colorless]: 1,
    });
    const castKite = dispatchAction(kiteSetup.state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: kiteSetup.objectId,
      fromZone: Zone.Hand,
    });
    expect(castKite.errors).toEqual([]);
    const afterKiteCast = resolveStack(castKite.nextState);
    // ETB trigger has a target -> OrderTriggers pendingChoice chooses p1Cre
    let kiteState = afterKiteCast.state;
    if (kiteState.pendingChoice?.kind === 'ORDER_TRIGGERS') {
      const trigId = kiteState.pendingChoice.triggerIds[0]!;
      const ord = dispatchAction(kiteState, {
        type: ActionType.OrderTriggers,
        playerId: 'p1',
        orderedChoices: [{ triggerId: trigId, targets: [{ kind: 'OBJECT', id: p1Cre.newObjectId }] }],
      });
      expect(ord.errors).toEqual([]);
      kiteState = ord.nextState;
    }
    const afterKiteEtb = resolveStack(kiteState);
    const kiteBfId = afterKiteEtb.state.battlefield.find(
      (id) => afterKiteEtb.state.objects[id]?.base.name === 'Cliffhaven Kitesail',
    )!;
    expect(afterKiteEtb.events.some((e) => e.type === EventType.Attached)).toBe(true);
    expect(afterKiteEtb.state.objects[kiteBfId]?.attachedTo).toBe(p1Cre.newObjectId);
    const evalKiteState = evaluateAllCharacteristics(afterKiteEtb.state);
    expect(evalKiteState.objects[p1Cre.newObjectId]?.computed?.effective.keywords).toContain(
      Keyword.Flying,
    );

    // 4. Blinding Souleater: emits PermanentTapped, CompactStateDiff records tappedChanges,
    //    and HeuristicBot picks untapped opponent creature (never redundant already-tapped target)
    const seMove = moveObjectToZone(afterRain.state, findCard(afterRain.state, 'p1', 'Blinding Souleater'), Zone.Battlefield, {
      controllerId: 'p1',
    });
    const oppTappedCre = moveObjectToZone(seMove.nextState, findCard(seMove.nextState, 'p2', 'p2 Filler 1'), Zone.Battlefield, {
      controllerId: 'p2',
      tapped: true,
    });
    const seReady: GameState = {
      ...oppTappedCre.nextState,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      objects: {
        ...oppTappedCre.nextState.objects,
        [seMove.newObjectId]: {
          ...oppTappedCre.nextState.objects[seMove.newObjectId]!,
          summoningSick: false,
          tapped: false,
        },
        [p2Cre.newObjectId]: {
          ...oppTappedCre.nextState.objects[p2Cre.newObjectId]!,
          tapped: false,
        },
      },
      players: {
        ...oppTappedCre.nextState.players,
        p1: {
          ...oppTappedCre.nextState.players.p1!,
          hand: [],
          manaPool: addManaToPool(oppTappedCre.nextState.players.p1!.manaPool, {
            [ManaType.White]: 1,
          }),
        },
      },
    };
    const botPick = createHeuristicBot().chooseAction(seReady, 'p1', seReady.rng);
    expect(botPick.action?.type).toBe(ActionType.ActivateAbility);
    if (botPick.action?.type === ActionType.ActivateAbility) {
      expect(botPick.action.targets).toEqual([{ kind: 'OBJECT', id: p2Cre.newObjectId }]);
      const actRes = dispatchAction(seReady, botPick.action);
      expect(actRes.errors).toEqual([]);
      const beforeResState = actRes.nextState;
      const resolvedTap = resolveStack(beforeResState);
      expect(resolvedTap.state.objects[p2Cre.newObjectId]?.tapped).toBe(true);
      const diff = computeCompactStateDiff(beforeResState, resolvedTap.events, resolvedTap.state);
      expect(diff.tappedChanges?.some((tc) => tc.tapped === true)).toBe(true);
    }
  });
});
