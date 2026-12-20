/**
 * Systemic Engine, Compiler, Bot-Safety & Auditor Regression Tests
 *
 * Verifies three universal Oracle-text-driven systems (zero card-specific hardcoding):
 * 1. Cast-restriction locks & CR 307.1 / 601.3 timing gating + safe bot no-retry fallback
 * 2. Non-mana activated abilities on Lands (`{cost}, {T}, Sacrifice ~: <effect>`)
 * 3. `Channel` and other hand-activated abilities (`activeZones: [Zone.Hand]`, bypass spell locks)
 */

import { describe, expect, it } from 'vitest';
import { mapScryfallCardToDeckEntry } from '../../src/data/scryfallMapper';
import { getLegalActions } from '../../src/engine/legalActions';
import { addManaToPool, parseManaCost } from '../../src/engine/mana';
import { dispatchAction } from '../../src/engine/priority';
import { createRngState } from '../../src/engine/rng';
import { createInitialGameState } from '../../src/engine/state';
import { advanceStep } from '../../src/engine/turn';
import {
  AbilityKind,
  ActionType,
  CardType,
  CastRestrictionKind,
  CostComponentKind,
  EngineErrorCode,
  EventType,
  ManaType,
  StackItemKind,
  TurnStep,
  Zone,
  type Action,
  type ActivatedAbility,
  type CardCharacteristics,
  type DeckCardEntry,
  type GameEvent,
  type GameState,
  type PlayerDeckInput,
  type StaticAbility,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';
import {
  chooseAndDispatchSafeBotAction,
  createHeuristicBot,
  getBotActionKey,
  type BotPolicy,
} from '../sim/botPolicies';
import { createAuditLedger, type RulesAuditLedger } from '../sim/auditor/ledger';
import { auditWithRulesOracle } from '../sim/auditor/rulesOracle';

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

function makeTwoPlayerState(
  p1Cards: readonly DeckCardEntry[],
  p2Cards: readonly DeckCardEntry[],
): GameState {
  const pad = (prefix: string, n: number): DeckCardEntry[] =>
    Array.from({ length: n }, (_, i) => ({
      cardDefId: `${prefix}_pad_${i}`,
      base: makeFiller(`${prefix} Bear ${i}`),
    }));
  const decks: PlayerDeckInput[] = [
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
      library: [...p2Cards, ...pad('p2', Math.max(0, 14 - p2Cards.length))],
    },
  ];

  let state = createInitialGameState(decks, 42, { startingLife: 20 }).state;
  // Advance to P1 MAIN_1
  for (let i = 0; i < 6 && state.step !== TurnStep.Main1; i += 1) {
    state = advanceStep(state).nextState;
  }
  return state;
}

function findCardId(state: GameState, playerId: string, name: string): string {
  const p = state.players[playerId]!;
  const found = [...p.hand, ...p.library, ...state.battlefield].find(
    (id) => state.objects[id]?.base.name === name,
  );
  if (!found) throw new Error(`Card "${name}" not found for ${playerId}`);
  return found;
}

function moveCardToHand(state: GameState, objectId: string): { readonly nextState: GameState; readonly id: string } {
  const obj = state.objects[objectId]!;
  if (obj.zone === Zone.Hand) return { nextState: state, id: objectId };
  const moved = moveObjectToZone(state, objectId, Zone.Hand);
  return { nextState: moved.nextState, id: moved.newObjectId };
}

function putOnBattlefield(
  state: GameState,
  objectId: string,
  controllerId: string,
): { readonly nextState: GameState; readonly id: string } {
  const moved = moveObjectToZone(state, objectId, Zone.Battlefield, { controllerId });
  const entered = moved.nextState.objects[moved.newObjectId]!;
  return {
    nextState: {
      ...moved.nextState,
      objects: {
        ...moved.nextState.objects,
        [moved.newObjectId]: { ...entered, summoningSick: false, tapped: false },
      },
    },
    id: moved.newObjectId,
  };
}

function addMana(state: GameState, playerId: string, additions: Partial<Record<ManaType, number>>): GameState {
  const p = state.players[playerId]!;
  return {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        manaPool: addManaToPool(p.manaPool, additions),
      },
    },
  };
}

function dispatchAndRecord(
  ledger: RulesAuditLedger,
  state: GameState,
  action: Action,
): { readonly nextState: GameState; readonly events: readonly GameEvent[] } {
  ledger.recordAction(state, action);
  const res = dispatchAction(state, action);
  expect(res.errors).toEqual([]);
  ledger.recordEvents(res.nextState, res.events);
  return { nextState: res.nextState, events: res.events };
}

function makeVoiceOfVictoryEntry(): DeckCardEntry {
  const mapped = mapScryfallCardToDeckEntry({
    name: 'Voice of Victory',
    mana_cost: '{1}{W}',
    cmc: 2,
    type_line: 'Creature — Human Bard',
    oracle_text: "Mobilize 2\nYour opponents can't cast spells during your turn.",
    power: '1',
    toughness: '3',
    colors: ['W'],
    color_identity: ['W'],
  });
  return { cardDefId: 'voice_of_victory', ...mapped };
}

function makePheliaEntry(): DeckCardEntry {
  const mapped = mapScryfallCardToDeckEntry({
    name: 'Phelia, Exuberant Shepherd',
    mana_cost: '{1}{W}',
    cmc: 2,
    type_line: 'Legendary Creature — Dog',
    oracle_text:
      "Flash\nWhenever Phelia attacks, exile up to one other target nonland permanent. At the beginning of the next end step, return that card to the battlefield under its owner's control. If it entered under your control, put a +1/+1 counter on Phelia.",
    power: '2',
    toughness: '2',
    colors: ['W'],
    color_identity: ['W'],
  });
  return { cardDefId: 'phelia_exuberant_shepherd', ...mapped };
}

function makeSunbakedCanyonEntry(): DeckCardEntry {
  const mapped = mapScryfallCardToDeckEntry({
    name: 'Sunbaked Canyon',
    mana_cost: '',
    cmc: 0,
    type_line: 'Land',
    oracle_text: '{T}, Pay 1 life: Add {R} or {W}.\n{1}, {T}, Sacrifice Sunbaked Canyon: Draw a card.',
    colors: [],
    color_identity: ['R', 'W'],
  });
  return { cardDefId: 'sunbaked_canyon', ...mapped };
}

function makeTwinshotSniperEntry(): DeckCardEntry {
  const mapped = mapScryfallCardToDeckEntry({
    name: 'Twinshot Sniper',
    mana_cost: '{3}{R}',
    cmc: 4,
    type_line: 'Artifact Creature — Goblin Archer',
    oracle_text:
      'Reach\nWhen Twinshot Sniper enters, it deals 2 damage to any target.\nChannel — {1}{R}, Discard Twinshot Sniper: Twinshot Sniper deals 2 damage to any target.',
    power: '2',
    toughness: '3',
    colors: ['R'],
    color_identity: ['R'],
  });
  return { cardDefId: 'twinshot_sniper', ...mapped };
}

function makeOtawaraEntry(): DeckCardEntry {
  const mapped = mapScryfallCardToDeckEntry({
    name: 'Otawara, Soaring City',
    mana_cost: '',
    cmc: 0,
    type_line: 'Legendary Land',
    oracle_text:
      "{T}: Add {U}.\nChannel — {3}{U}, Discard Otawara, Soaring City: Return target artifact, creature, enchantment, or planeswalker an opponent controls to its owner's hand.",
    colors: [],
    color_identity: ['U'],
  });
  return { cardDefId: 'otawara_soaring_city', ...mapped };
}

// ============================================================================
// 1. Cast-Restriction & Timing Gating + Bot Safety + Auditor Invariant
// ============================================================================

describe('Systemic 1: Cast-Restriction & Timing Gating + Bot Safety + Auditor Invariant', () => {
  it('compiles generic opponent-turn cast locks, blocks Phelia during controller turn, enforces CR non-flash timing, and bot safely falls back without retrying', () => {
    const voice = makeVoiceOfVictoryEntry();
    const phelia = makePheliaEntry();

    // Compiler check: generic StaticAbility castRestriction (zero card hardcoding)
    const staticCastLock = voice.base.abilities.find(
      (a): a is StaticAbility =>
        a.kind === AbilityKind.Static &&
        Boolean(a.castRestrictions?.some((r) => r.kind === CastRestrictionKind.OpponentsCantCastDuringYourTurn)),
    );
    expect(staticCastLock).toBeDefined();

    let state = makeTwoPlayerState([voice], [phelia]);
    const voiceId = findCardId(state, 'p1', 'Voice of Victory');
    const placedVoice = putOnBattlefield(state, voiceId, 'p1');
    state = placedVoice.nextState;

    const pheliaMoved = moveCardToHand(state, findCardId(state, 'p2', 'Phelia, Exuberant Shepherd'));
    state = pheliaMoved.nextState;
    const pheliaId = pheliaMoved.id;
    state = addMana(state, 'p2', { [ManaType.White]: 2 });

    // P1 passes priority in P1's MAIN_1 -> P2 holds priority during P1's turn
    const ledger = createAuditLedger();
    const pass1 = dispatchAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p1' });
    state = pass1.nextState;
    expect(state.priorityPlayerId).toBe('p2');

    // Legal actions must NOT offer CAST_SPELL for Phelia while Voice of Victory is active
    const p2Legal = getLegalActions(state, 'p2');
    expect(
      p2Legal.some((la) => la.action.type === ActionType.CastSpell && la.action.objectId === pheliaId),
    ).toBe(false);

    // Direct CAST_SPELL dispatch is cleanly rejected with IllegalTiming
    const blockedCast: Action = {
      type: ActionType.CastSpell,
      playerId: 'p2',
      objectId: pheliaId,
      fromZone: Zone.Hand,
      targets: [],
    };
    const blockedRes = dispatchAction(state, blockedCast);
    expect(blockedRes.errors.length).toBeGreaterThan(0);
    expect(blockedRes.errors[0]?.code).toBe(EngineErrorCode.IllegalTiming);

    // Bot safety: even if a policy proposes the rejected CAST_SPELL, chooseAndDispatchSafeBotAction
    // records it in rejectedActionKeys, NEVER retries it in the same priority step, and falls back to PASS_PRIORITY
    let proposedBlockedCount = 0;
    const heuristic = createHeuristicBot();
    const sabotagedPolicy: BotPolicy = {
      name: 'SabotagedCastPolicy',
      chooseAction(s, pid, rng, excluded) {
        const key = getBotActionKey(blockedCast);
        if (!excluded?.has(key)) {
          proposedBlockedCount += 1;
          return { action: blockedCast, nextRng: rng };
        }
        return heuristic.chooseAction(s, pid, rng, excluded);
      },
    };
    const rejectedKeys = new Set<string>();
    const safe = chooseAndDispatchSafeBotAction(
      sabotagedPolicy,
      state,
      'p2',
      createRngState(7),
      rejectedKeys,
    );
    expect(proposedBlockedCount).toBe(1);
    expect(safe.rejectedCount).toBe(1);
    expect(rejectedKeys.has(getBotActionKey(blockedCast))).toBe(true);
    expect(safe.action?.type).toBe(ActionType.PassPriority);
    expect(safe.result?.errors).toEqual([]);

    // Clean ledger (no illegal cast occurred) passes auditor with 0 cast-restriction violations
    const cleanAudit = auditWithRulesOracle(ledger, 1);
    expect(cleanAudit.violations.filter((v) => v.cardNameOrRule.includes('Cast-Restriction'))).toEqual([]);

    // Once Voice of Victory leaves the battlefield, Phelia (Flash) IS legal during P1's turn,
    // while a non-flash creature in P2's hand is STILL blocked by CR 307.1 / 601.3 timing!
    const movedAway = moveObjectToZone(state, placedVoice.id, Zone.Graveyard);
    const unlockedState = movedAway.nextState;
    const unlockedLegal = getLegalActions(unlockedState, 'p2');
    expect(
      unlockedLegal.some((la) => la.action.type === ActionType.CastSpell && la.action.objectId === pheliaId),
    ).toBe(true);

    const bearId = unlockedState.players['p2']!.hand.find((id) => id !== pheliaId)!;
    const bearState = addMana(unlockedState, 'p2', { [ManaType.Colorless]: 2 });
    const bearLegal = getLegalActions(bearState, 'p2');
    expect(
      bearLegal.some((la) => la.action.type === ActionType.CastSpell && la.action.objectId === bearId),
    ).toBe(false);
    const bearRes = dispatchAction(bearState, {
      type: ActionType.CastSpell,
      playerId: 'p2',
      objectId: bearId,
      fromZone: Zone.Hand,
      targets: [],
    });
    expect(bearRes.errors[0]?.code).toBe(EngineErrorCode.IllegalTiming);
  });

  it('auditor flags synthetic cast-restriction violations AND non-flash timing violations from Oracle text', () => {
    const voice = makeVoiceOfVictoryEntry();
    const phelia = makePheliaEntry();

    let state = makeTwoPlayerState([voice], [phelia]);
    const placedVoice = putOnBattlefield(state, findCardId(state, 'p1', 'Voice of Victory'), 'p1');
    state = placedVoice.nextState;
    const pheliaMoved = moveCardToHand(state, findCardId(state, 'p2', 'Phelia, Exuberant Shepherd'));
    state = pheliaMoved.nextState;
    state = dispatchAction(state, { type: ActionType.PassPriority, playerId: 'p1' }).nextState;

    // Synthetic A: illegal CAST_SPELL for Phelia while Voice of Victory is on battlefield
    const lockLedger = createAuditLedger();
    lockLedger.recordAction(state, {
      type: ActionType.CastSpell,
      playerId: 'p2',
      objectId: pheliaMoved.id,
      fromZone: Zone.Hand,
      targets: [],
    });
    const lockReport = auditWithRulesOracle(lockLedger, 101);
    expect(
      lockReport.violations.some((v) => v.cardNameOrRule.includes('CR 101.2 / Cast-Restriction Lock')),
    ).toBe(true);

    // Synthetic B: non-flash creature cast during opponent's turn (without Voice of Victory)
    const noLockState = moveObjectToZone(state, placedVoice.id, Zone.Graveyard).nextState;
    const nonFlashId = noLockState.players['p2']!.hand.find((id) => id !== pheliaMoved.id)!;
    const timingLedger = createAuditLedger();
    timingLedger.recordAction(noLockState, {
      type: ActionType.CastSpell,
      playerId: 'p2',
      objectId: nonFlashId,
      fromZone: Zone.Hand,
      targets: [],
    });
    const timingReport = auditWithRulesOracle(timingLedger, 102);
    expect(
      timingReport.violations.some((v) => v.cardNameOrRule.includes('CR 307.1 / 601.3 (Non-Flash Cast Timing)')),
    ).toBe(true);
  });
});

// ============================================================================
// 2. Non-Mana Activated Abilities on Lands (`Sunbaked Canyon`) + Auditor Check
// ============================================================================

describe('Systemic 2: Non-Mana Activated Abilities on Lands + Auditor Coverage Check', () => {
  it('compiles, surfaces, activates, and resolves {1}, {T}, Sacrifice ~: Draw a card on Sunbaked Canyon with 0 auditor violations', () => {
    const canyon = makeSunbakedCanyonEntry();

    // Both mana abilities AND the non-mana activated draw ability compile cleanly
    const manaAbs = canyon.base.abilities.filter((a) => a.kind === AbilityKind.Mana);
    const nonManaAbs = canyon.base.abilities.filter((a) => a.kind === AbilityKind.Activated);
    expect(manaAbs.length).toBe(2);
    expect(nonManaAbs.length).toBe(1);
    expect(nonManaAbs[0]!.activeZones).toContain(Zone.Battlefield);
    expect(
      nonManaAbs[0]!.costs.some((c) => c.kind === CostComponentKind.Sacrifice && c.selfOnly === true),
    ).toBe(true);

    let state = makeTwoPlayerState([canyon], []);
    const placedCanyon = putOnBattlefield(state, findCardId(state, 'p1', 'Sunbaked Canyon'), 'p1');
    state = placedCanyon.nextState;
    const canyonId = placedCanyon.id;

    // Without {1} in mana pool: mana abilities offered, non-mana draw ability NOT offered
    const noManaLegal = getLegalActions(state, 'p1');
    expect(
      noManaLegal.some((la) => la.action.type === ActionType.ActivateManaAbility && la.action.sourceId === canyonId),
    ).toBe(true);
    expect(
      noManaLegal.some((la) => la.action.type === ActionType.ActivateAbility && la.action.sourceId === canyonId),
    ).toBe(false);

    // With {1} in mana pool and untapped: BOTH mana abilities and non-mana draw ability offered
    state = addMana(state, 'p1', { [ManaType.Red]: 1 });
    const withManaLegal = getLegalActions(state, 'p1');
    const drawActionEntry = withManaLegal.find(
      (la) => la.action.type === ActionType.ActivateAbility && la.action.sourceId === canyonId,
    );
    expect(drawActionEntry).toBeDefined();

    // When tapped: draw ability NOT offered
    const tappedState: GameState = {
      ...state,
      objects: {
        ...state.objects,
        [canyonId]: { ...state.objects[canyonId]!, tapped: true },
      },
    };
    expect(
      getLegalActions(tappedState, 'p1').some(
        (la) => la.action.type === ActionType.ActivateAbility && la.action.sourceId === canyonId,
      ),
    ).toBe(false);

    // Activate, pass priority for both players, resolve -> sacrifices Canyon and draws 1 card!
    const ledger = createAuditLedger();
    const handBefore = state.players['p1']!.hand.length;
    const gyBefore = state.players['p1']!.graveyard.length;

    const actRes = dispatchAndRecord(ledger, state, drawActionEntry!.action);
    state = actRes.nextState;
    expect(state.battlefield.includes(canyonId)).toBe(false);
    expect(state.players['p1']!.graveyard.length).toBe(gyBefore + 1);
    expect(state.stack.length).toBe(1);
    expect(state.stack[0]!.kind).toBe(StackItemKind.ActivatedAbility);
    expect(state.stack[0]!.sourceName).toBe('Sunbaked Canyon');

    // Both players pass priority -> ability resolves and P1 draws 1 card
    const passA = dispatchAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: state.priorityPlayerId! });
    state = passA.nextState;
    const passB = dispatchAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: state.priorityPlayerId! });
    state = passB.nextState;

    expect(state.stack.length).toBe(0);
    expect(state.players['p1']!.hand.length).toBe(handBefore + 1);

    const audit = auditWithRulesOracle(ledger, 201);
    expect(audit.violations).toEqual([]);
  });

  it('auditor flags MISSING_ACTIVATED_ABILITY :: COMPILER_GAP when a payable non-mana land ability is absent from legal actions', () => {
    const canyon = makeSunbakedCanyonEntry();
    // Simulate a compiler regression: strip the compiled non-mana activated ability while leaving raw oracleText intact
    const brokenCanyon: DeckCardEntry = {
      ...canyon,
      base: {
        ...canyon.base,
        abilities: canyon.base.abilities.filter((a) => a.kind !== AbilityKind.Activated),
      },
    };

    let state = makeTwoPlayerState([brokenCanyon], []);
    const placed = putOnBattlefield(state, findCardId(state, 'p1', 'Sunbaked Canyon'), 'p1');
    state = addMana(placed.nextState, 'p1', { [ManaType.Red]: 1 });

    const ledger = createAuditLedger();
    ledger.recordEvents(state, [
      {
        id: 'evt_prio_canyon',
        type: EventType.PriorityGranted,
        playerId: 'p1',
        timestamp: state.globalTimestamp + 1,
        turnNumber: state.turnNumber,
        step: state.step,
      },
    ]);

    const audit = auditWithRulesOracle(ledger, 202);
    expect(
      audit.violations.some((v) =>
        v.cardNameOrRule.includes('Sunbaked Canyon (MISSING_ACTIVATED_ABILITY :: COMPILER_GAP)'),
      ),
    ).toBe(true);
  });
});

// ============================================================================
// 3. `Channel` & Hand-Activated Abilities + Auditor Verification
// ============================================================================

describe('Systemic 3: Channel & Hand-Activated Abilities + Auditor Verification', () => {
  it('compiles Channel to activeZones=[HAND], bypasses Voice of Victory spell lock, discards as cost, resolves damage & bounce cleanly', () => {
    const voice = makeVoiceOfVictoryEntry();
    const sniper = makeTwinshotSniperEntry();
    const otawara = makeOtawaraEntry();

    // Both Channel abilities compile generically with activeZones=[Zone.Hand] and selfOnly Discard cost
    const sniperChannel = sniper.base.abilities.find(
      (a): a is ActivatedAbility => a.kind === AbilityKind.Activated && Boolean(a.activeZones?.includes(Zone.Hand)),
    );
    expect(sniperChannel).toBeDefined();
    expect(
      sniperChannel!.costs.some((c) => c.kind === CostComponentKind.Discard && c.selfOnly === true),
    ).toBe(true);

    const otawaraChannel = otawara.base.abilities.find(
      (a): a is ActivatedAbility => a.kind === AbilityKind.Activated && Boolean(a.activeZones?.includes(Zone.Hand)),
    );
    expect(otawaraChannel).toBeDefined();
    expect(
      otawaraChannel!.costs.some((c) => c.kind === CostComponentKind.Discard && c.selfOnly === true),
    ).toBe(true);

    let state = makeTwoPlayerState([voice], [sniper, otawara]);
    const placedVoice = putOnBattlefield(state, findCardId(state, 'p1', 'Voice of Victory'), 'p1');
    state = placedVoice.nextState;

    const sniperMoved = moveCardToHand(state, findCardId(state, 'p2', 'Twinshot Sniper'));
    state = sniperMoved.nextState;
    const sniperId = sniperMoved.id;

    const otawaraMoved = moveCardToHand(state, findCardId(state, 'p2', 'Otawara, Soaring City'));
    state = otawaraMoved.nextState;
    const otawaraId = otawaraMoved.id;

    // Give P2 enough mana for both Channel abilities during P1's turn while Voice of Victory locks spells
    state = addMana(state, 'p2', { [ManaType.Red]: 2, [ManaType.Blue]: 4 });

    const ledger = createAuditLedger();
    state = dispatchAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p1' }).nextState;
    expect(state.priorityPlayerId).toBe('p2');

    // Legal actions during P1's turn under Voice of Victory:
    // - NO CAST_SPELL or PLAY_LAND for Twinshot Sniper / Otawara
    // - YES ACTIVATE_ABILITY (Channel) for BOTH Twinshot Sniper and Otawara!
    const legal = getLegalActions(state, 'p2');
    expect(legal.some((la) => la.action.type === ActionType.CastSpell && la.action.objectId === sniperId)).toBe(false);
    expect(legal.some((la) => la.action.type === ActionType.PlayLand && la.action.objectId === otawaraId)).toBe(false);

    const sniperChannelAct = legal.find(
      (la) =>
        la.action.type === ActionType.ActivateAbility &&
        la.action.sourceId === sniperId &&
        Boolean(la.action.targets?.some((t) => t.kind === 'PLAYER' && t.id === 'p1')),
    );
    expect(sniperChannelAct).toBeDefined();

    const otawaraChannelAct = legal.find(
      (la) =>
        la.action.type === ActionType.ActivateAbility &&
        la.action.sourceId === otawaraId &&
        Boolean(la.action.targets?.some((t) => t.kind === 'OBJECT' && t.id === placedVoice.id)),
    );
    expect(otawaraChannelAct).toBeDefined();

    // Activate Twinshot Sniper Channel targeting P1: discards to GY, pushes ACTIVATED_ABILITY, zero SpellCast, deals 2 dmg
    const p1LifeBefore = state.players['p1']!.life;
    const actSniper = dispatchAndRecord(ledger, state, sniperChannelAct!.action);
    state = actSniper.nextState;
    expect(actSniper.events.some((e) => e.type === EventType.SpellCast)).toBe(false);
    expect(actSniper.events.some((e) => e.type === EventType.CardDiscarded)).toBe(true);
    expect(state.players['p2']!.hand.includes(sniperId)).toBe(false);
    expect(state.players['p2']!.graveyard.some((id) => state.objects[id]?.base.name === 'Twinshot Sniper')).toBe(true);
    expect(state.stack.length).toBe(1);
    expect(state.stack[0]!.kind).toBe(StackItemKind.ActivatedAbility);
    expect(state.stack[0]!.activatedFromZone).toBe(Zone.Hand);

    // Resolve Twinshot Sniper Channel
    state = dispatchAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: state.priorityPlayerId! }).nextState;
    state = dispatchAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: state.priorityPlayerId! }).nextState;
    expect(state.stack.length).toBe(0);
    expect(state.players['p1']!.life).toBe(p1LifeBefore - 2);

    // Now P1 passes back to P2, and P2 activates Otawara Channel bouncing Voice of Victory to P1's hand!
    if (state.priorityPlayerId === 'p1') {
      state = dispatchAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: 'p1' }).nextState;
    }
    const otawaraLegalNow = getLegalActions(state, 'p2').find(
      (la) =>
        la.action.type === ActionType.ActivateAbility &&
        la.action.sourceId === otawaraId &&
        Boolean(la.action.targets?.some((t) => t.kind === 'OBJECT' && t.id === placedVoice.id)),
    );
    expect(otawaraLegalNow).toBeDefined();

    const actOtawara = dispatchAndRecord(ledger, state, otawaraLegalNow!.action);
    state = actOtawara.nextState;
    expect(actOtawara.events.some((e) => e.type === EventType.SpellCast)).toBe(false);
    expect(state.players['p2']!.graveyard.some((id) => state.objects[id]?.base.name === 'Otawara, Soaring City')).toBe(
      true,
    );

    state = dispatchAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: state.priorityPlayerId! }).nextState;
    state = dispatchAndRecord(ledger, state, { type: ActionType.PassPriority, playerId: state.priorityPlayerId! }).nextState;
    expect(state.battlefield.includes(placedVoice.id)).toBe(false);
    expect(state.players['p1']!.hand.some((id) => state.objects[id]?.base.name === 'Voice of Victory')).toBe(true);

    // Full ledger audit: ZERO violations!
    const audit = auditWithRulesOracle(ledger, 301);
    expect(audit.violations).toEqual([]);
  });

  it('auditor catches all 3 Channel failure modes: missing legal action, broken activation flow, and zero-delta resolution no-op', () => {
    const sniper = makeTwinshotSniperEntry();

    // (a) Missing from legal actions when payable -> MISSING_HAND_ACTIVATED_ABILITY :: COMPILER_GAP
    const brokenSniper: DeckCardEntry = {
      ...sniper,
      base: {
        ...sniper.base,
        abilities: sniper.base.abilities.filter(
          (a) => !(a.kind === AbilityKind.Activated && a.activeZones?.includes(Zone.Hand)),
        ),
      },
    };
    let stateA = makeTwoPlayerState([], [brokenSniper]);
    const movedA = moveCardToHand(stateA, findCardId(stateA, 'p2', 'Twinshot Sniper'));
    stateA = addMana(movedA.nextState, 'p2', { [ManaType.Red]: 2 });
    stateA = dispatchAction(stateA, { type: ActionType.PassPriority, playerId: 'p1' }).nextState;

    const ledgerA = createAuditLedger();
    ledgerA.recordEvents(stateA, [
      {
        id: 'evt_prio_channel',
        type: EventType.PriorityGranted,
        playerId: 'p2',
        timestamp: stateA.globalTimestamp + 1,
        turnNumber: stateA.turnNumber,
        step: stateA.step,
      },
    ]);
    const reportA = auditWithRulesOracle(ledgerA, 302);
    expect(
      reportA.violations.some((v) =>
        v.cardNameOrRule.includes('Twinshot Sniper (MISSING_HAND_ACTIVATED_ABILITY :: COMPILER_GAP)'),
      ),
    ).toBe(true);

    // (b) Broken activation flow (fails to discard / illegally fires SpellCast) -> CHANNEL_ACTIVATION_VIOLATION
    let stateB = makeTwoPlayerState([], [sniper]);
    const movedB = moveCardToHand(stateB, findCardId(stateB, 'p2', 'Twinshot Sniper'));
    stateB = movedB.nextState;
    const ledgerB = createAuditLedger();
    ledgerB.recordAction(stateB, {
      type: ActionType.ActivateAbility,
      playerId: 'p2',
      sourceId: movedB.id,
      abilityId: 'fake_channel',
      targets: [{ kind: 'PLAYER', id: 'p1' }],
    });
    ledgerB.recordEvents(stateB, [
      {
        id: 'evt_bad_spell_cast',
        type: EventType.SpellCast,
        playerId: 'p2',
        objectId: movedB.id,
        timestamp: stateB.globalTimestamp + 1,
        turnNumber: stateB.turnNumber,
        step: stateB.step,
      },
    ]);
    const reportB = auditWithRulesOracle(ledgerB, 303);
    expect(
      reportB.violations.some((v) =>
        v.cardNameOrRule.includes('Twinshot Sniper (CHANNEL_ACTIVATION_VIOLATION)'),
      ),
    ).toBe(true);

    // (c) Zero-delta resolution no-op -> CHANNEL_RESOLUTION_NOOP
    const ledgerC = createAuditLedger();
    ledgerC.recordEvents(stateB, [
      {
        id: 'evt_ch_push',
        type: EventType.StackItemPushed,
        playerId: 'p2',
        sourceId: movedB.id,
        stackItemId: 'stk_ch_noop',
        timestamp: stateB.globalTimestamp + 1,
        turnNumber: stateB.turnNumber,
        step: stateB.step,
        details: {
          kind: StackItemKind.ActivatedAbility,
          sourceName: 'Twinshot Sniper',
          activatedFromZone: Zone.Hand,
          oracleText: 'Channel — {1}{R}, Discard ~: ~ deals 2 damage to any target.',
        },
      },
      {
        id: 'evt_ch_resolve',
        type: EventType.StackItemResolved,
        playerId: 'p2',
        sourceId: movedB.id,
        stackItemId: 'stk_ch_noop',
        timestamp: stateB.globalTimestamp + 2,
        turnNumber: stateB.turnNumber,
        step: stateB.step,
        details: {
          kind: StackItemKind.ActivatedAbility,
          sourceName: 'Twinshot Sniper',
          activatedFromZone: Zone.Hand,
          oracleText: 'Channel — {1}{R}, Discard ~: ~ deals 2 damage to any target.',
        },
      },
    ]);
    const reportC = auditWithRulesOracle(ledgerC, 304);
    expect(
      reportC.violations.some((v) =>
        v.cardNameOrRule.includes('Twinshot Sniper (CHANNEL_RESOLUTION_NOOP)'),
      ),
    ).toBe(true);
  });
});
