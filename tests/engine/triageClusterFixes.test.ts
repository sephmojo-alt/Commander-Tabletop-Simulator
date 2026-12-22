import { describe, expect, it } from 'vitest';
import { compileOracleText } from '../../src/data/oracleCompiler';
import { activateAbility } from '../../src/engine/casting';
import { evaluateAllCharacteristics } from '../../src/engine/layers';
import { getLegalActions } from '../../src/engine/legalActions';
import { resolveTopOfStack } from '../../src/engine/stack';
import { createCardObject, createInitialGameState } from '../../src/engine/state';
import { checkInterveningIf, collectTriggersForEvents } from '../../src/engine/triggers';
import {
  AbilityKind,
  ActionType,
  CardType,
  CostComponentKind,
  EffectPrimitiveKind,
  EventType,
  Keyword,
  ReplacementActionKind,
  TurnPhase,
  TurnStep,
  Zone,
  type ActivatedAbility,
  type CardCharacteristics,
  type GameEvent,
  type GameState,
  type StaticAbility,
  type TriggeredAbility,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';
import { createAuditLedger } from '../sim/auditor/ledger';
import { parseOracleTriggerTemplates } from '../sim/auditor/oracleTriggerCheck';
import { auditWithRulesOracle } from '../sim/auditor/rulesOracle';

function buildChars(
  name: string,
  cardTypes: readonly CardType[],
  subtypes: readonly string[],
  oracleText: string,
  pt?: { power: number; toughness: number },
): CardCharacteristics {
  const compiled = compileOracleText({ name, cardTypes, subtypes, oracleText });
  return {
    name,
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [],
    supertypes: [],
    cardTypes,
    subtypes,
    oracleText,
    power: pt?.power ?? null,
    toughness: pt?.toughness ?? null,
    loyalty: null,
    defense: null,
    keywords: [],
    abilities: compiled.abilities,
    compileCoverage: compiled.compileCoverage,
    ...(compiled.unparsedClauses.length > 0 ? { unparsedClauses: compiled.unparsedClauses } : {}),
  };
}

describe('Triage Cluster 1: Token lifecycle & dies-to-hand triggers', () => {
  it('Endless Evil compiles dies-to-hand Horror intervening-if trigger to FULL and evaluates subtype condition', () => {
    const oracleText =
      "Enchant creature you control\nAt the beginning of your upkeep, create a token that's a copy of enchanted creature, except the token is 1/1.\nWhen enchanted creature dies, if that creature was a Horror, return this card to its owner's hand.";
    const compiled = compileOracleText({
      name: 'Endless Evil',
      cardTypes: [CardType.Enchantment],
      subtypes: ['Aura'],
      oracleText,
    });

    expect(compiled.compileCoverage).toBe('FULL');
    expect(compiled.unparsedClauses).toHaveLength(0);

    const diesTrg = compiled.abilities.find(
      (a): a is TriggeredAbility => a.kind === AbilityKind.Triggered && a.condition.eventType === EventType.Died,
    );
    expect(diesTrg).toBeDefined();
    expect(diesTrg!.condition.sourceFilter?.attachedToSource).toBe(true);
    expect(diesTrg!.condition.interveningIf).toEqual({
      kind: 'TRIGGERING_OBJECT_HAS_SUBTYPE',
      subtype: 'Horror',
    });
    expect(diesTrg!.effects.some((e) => e.kind === EffectPrimitiveKind.ReturnToHand)).toBe(true);

    // Verify checkInterveningIf distinguishes Horror vs non-Horror
    const init = createInitialGameState(
      [
        { playerId: 'p1', name: 'P1', commanders: [], library: [] },
        { playerId: 'p2', name: 'P2', commanders: [], library: [] },
      ],
      1052,
    );
    const horrorObj = createCardObject({
      id: 'obj_horror',
      cardInstanceKey: 'obj_horror',
      cardDefId: 'horror',
      ownerId: 'p1',
      zone: Zone.Graveyard,
      base: buildChars('Phyrexian Obliterator', [CardType.Creature], ['Phyrexian', 'Horror'], '', { power: 5, toughness: 5 }),
      timestamp: 5,
    });
    const bearObj = createCardObject({
      id: 'obj_bear',
      cardInstanceKey: 'obj_bear',
      cardDefId: 'bear',
      ownerId: 'p1',
      zone: Zone.Graveyard,
      base: buildChars('Grizzly Bears', [CardType.Creature], ['Bear'], '', { power: 2, toughness: 2 }),
      timestamp: 6,
    });
    const state: GameState = {
      ...init.state,
      objects: { ...init.state.objects, obj_horror: horrorObj, obj_bear: bearObj },
    };
    const horrorEvt: GameEvent = {
      id: 'evt_1',
      type: EventType.Died,
      objectId: 'obj_horror',
      playerId: 'p1',
      turnNumber: 1,
      step: TurnStep.Main1,
      timestamp: 10,
    };
    const bearEvt: GameEvent = { ...horrorEvt, id: 'evt_2', objectId: 'obj_bear' };
    expect(checkInterveningIf(state, diesTrg!.condition.interveningIf!, 'p1', 'obj_aura', horrorEvt)).toBe(true);
    expect(checkInterveningIf(state, diesTrg!.condition.interveningIf!, 'p1', 'obj_aura', bearEvt)).toBe(false);
  });

  it('Cogwork Assembler compiles follow-up haste and end-step exile clauses onto CreateToken to FULL', () => {
    const compiled = compileOracleText({
      name: 'Cogwork Assembler',
      cardTypes: [CardType.Artifact, CardType.Creature],
      subtypes: ['Assembly-Worker'],
      oracleText: "{7}: Create a token that's a copy of target artifact. That token gains haste. Exile it at the beginning of the next end step.",
    });

    expect(compiled.compileCoverage).toBe('FULL');
    expect(compiled.unparsedClauses).toHaveLength(0);

    const actAb = compiled.abilities.find((a): a is ActivatedAbility => a.kind === AbilityKind.Activated);
    expect(actAb).toBeDefined();
    expect(actAb!.targetSpecs.length).toBeGreaterThan(0);
    const tokEff = actAb!.effects.find((e) => e.kind === EffectPrimitiveKind.CreateToken);
    expect(tokEff).toBeDefined();
    if (tokEff && tokEff.kind === EffectPrimitiveKind.CreateToken) {
      expect(tokEff.copySource?.extraKeywords).toContain(Keyword.Haste);
      expect(tokEff.copySource?.exileAtEndStep).toBe(true);
    }
  });
});

describe('Triage Cluster 2: Upkeep reminder text, plural ETB, Mox Diamond replacement, and Field of the Dead', () => {
  it('Lotus Bloom Suspend reminder text does not produce a false upkeep trigger in oracleTriggerCheck', () => {
    const lotusOracle =
      'Suspend 3—{0} (Rather than cast this card from your hand, pay {0} and exile it with three time counters on it. At the beginning of your upkeep, remove a time counter. When the last is removed, you may cast it without paying its mana cost.)\n{T}, Sacrifice this artifact: Add three mana of any one color.';
    const templates = parseOracleTriggerTemplates('lotus_bloom', lotusOracle);
    expect(templates).toHaveLength(0);
  });

  it('Twilight Diviner compiles plural ETB header + graveyard intervening-if to FULL', () => {
    const compiled = compileOracleText({
      name: 'Twilight Diviner',
      cardTypes: [CardType.Creature],
      subtypes: ['Vampire', 'Cleric'],
      oracleText:
        "Whenever one or more other creatures you control enter, if they entered or were cast from a graveyard, create a token that's a copy of one of them, except it's a 1/1 white Spirit in addition to its other types.",
    });

    expect(compiled.compileCoverage).toBe('FULL');
    expect(compiled.unparsedClauses).toHaveLength(0);

    const etbTrg = compiled.abilities.find(
      (a): a is TriggeredAbility => a.kind === AbilityKind.Triggered && a.condition.eventType === EventType.EntersBattlefield,
    );
    expect(etbTrg).toBeDefined();
    expect(etbTrg!.condition.interveningIf).toEqual({
      kind: 'TRIGGERING_OBJECT_FROM_ZONE',
      fromZone: Zone.Graveyard,
    });

    const init = createInitialGameState(
      [
        { playerId: 'p1', name: 'P1', commanders: [], library: [] },
        { playerId: 'p2', name: 'P2', commanders: [], library: [] },
      ],
      1011,
    );
    const fromGyEvt: GameEvent = {
      id: 'e_gy',
      type: EventType.EntersBattlefield,
      objectId: 'x',
      playerId: 'p1',
      fromZone: Zone.Graveyard,
      toZone: Zone.Battlefield,
      turnNumber: 1,
      step: TurnStep.Main1,
      timestamp: 10,
    };
    const fromHandEvt: GameEvent = { ...fromGyEvt, id: 'e_hand', fromZone: Zone.Hand };
    expect(checkInterveningIf(init.state, etbTrg!.condition.interveningIf!, 'p1', 'src', fromGyEvt)).toBe(true);
    expect(checkInterveningIf(init.state, etbTrg!.condition.interveningIf!, 'p1', 'src', fromHandEvt)).toBe(false);
  });

  it('Mox Diamond compiles ETB discard-a-land replacement to FULL', () => {
    const compiled = compileOracleText({
      name: 'Mox Diamond',
      cardTypes: [CardType.Artifact],
      subtypes: [],
      oracleText:
        "If Mox Diamond would enter, you may discard a land card instead. If you do, put Mox Diamond onto the battlefield. If you don't, put it into its owner's graveyard.\n{T}: Add one mana of any color.",
    });

    expect(compiled.compileCoverage).toBe('FULL');
    expect(compiled.unparsedClauses).toHaveLength(0);

    const staticAb = compiled.abilities.find((a): a is StaticAbility => a.kind === AbilityKind.Static);
    expect(staticAb?.replacementEffects?.[0]?.action).toBe(ReplacementActionKind.EnterOrDiscardToEnter);
  });

  it('Field of the Dead triggers on landfall if and only if controller controls 7+ lands with different names', () => {
    const fotdOracle =
      'This land enters tapped.\n{T}: Add {C}.\nWhenever this land or another land you control enters, if you control seven or more lands with different names, create a 2/2 black Zombie creature token.';
    const fotdChars = buildChars('Field of the Dead', [CardType.Land], [], fotdOracle);
    expect(fotdChars.compileCoverage).toBe('FULL');

    const init = createInitialGameState(
      [
        { playerId: 'p1', name: 'P1', commanders: [], library: [] },
        { playerId: 'p2', name: 'P2', commanders: [], library: [] },
      ],
      46,
    );

    const landNames = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes'];
    const objects = { ...init.state.objects };
    const bfIds: string[] = [];
    landNames.forEach((ln, idx) => {
      const id = `land_${idx}`;
      objects[id] = createCardObject({
        id,
        cardInstanceKey: id,
        cardDefId: ln.toLowerCase(),
        ownerId: 'p1',
        zone: Zone.Battlefield,
        base: buildChars(ln, [CardType.Land], [ln], ''),
        timestamp: idx + 1,
      });
      bfIds.push(id);
    });
    objects['fotd'] = createCardObject({
      id: 'fotd',
      cardInstanceKey: 'fotd',
      cardDefId: 'field_of_the_dead',
      ownerId: 'p1',
      zone: Zone.Battlefield,
      base: fotdChars,
      timestamp: 20,
    });
    bfIds.push('fotd');

    // Duplicate Plains (still only 6 distinct names if we drop Wastes)
    const state6 = evaluateAllCharacteristics({
      ...init.state,
      objects,
      battlefield: bfIds.filter((id) => id !== 'land_5'),
    });
    const etbEvt: GameEvent = {
      id: 'evt_landfall_6',
      type: EventType.EntersBattlefield,
      objectId: 'fotd',
      playerId: 'p1',
      toZone: Zone.Battlefield,
      turnNumber: 4,
      step: TurnStep.Main1,
      timestamp: 21,
    };
    const res6 = collectTriggersForEvents(state6, [etbEvt]);
    expect(res6.nextState.pendingTriggers).toHaveLength(0);

    // Now all 7 distinct land names on battlefield (including Field of the Dead itself!)
    const state7 = evaluateAllCharacteristics({
      ...init.state,
      objects,
      battlefield: bfIds,
    });
    const etbEvt7: GameEvent = { ...etbEvt, id: 'evt_landfall_7', timestamp: 22 };
    const res7 = collectTriggersForEvents(state7, [etbEvt7]);
    expect(res7.nextState.pendingTriggers).toHaveLength(1);
    expect(res7.nextState.pendingTriggers[0]!.sourceName).toBe('Field of the Dead');
  });
});

describe('Triage Cluster 3: Loyalty -X, Mutavault animation legality, and Planechase exclusion', () => {
  it('Tamiyo, Compleated Sage compiles +1 freeze clause and Unicode −X loyalty ability cleanly', () => {
    const compiled = compileOracleText({
      name: 'Tamiyo, Compleated Sage',
      cardTypes: [CardType.Planeswalker],
      subtypes: ['Tamiyo'],
      oracleText:
        "Compleated\n+1: Tap up to one target artifact, creature, or land. It doesn't untap during its controller's next untap step.\n−X: Exile target nonland permanent card with mana value X from your graveyard. Create a token that's a copy of that card.",
    });

    expect(compiled.compileCoverage).toBe('FULL');
    expect(compiled.unparsedClauses).toHaveLength(0);

    const loyAbs = compiled.abilities.filter(
      (a): a is ActivatedAbility => a.kind === AbilityKind.Activated && a.isLoyaltyAbility === true,
    );
    expect(loyAbs).toHaveLength(2);
    expect(loyAbs.some((a) => a.costs.some((c) => c.kind === CostComponentKind.Loyalty && c.usesX === true))).toBe(true);
  });

  it('Mutavault compiles to FULL, surfaces {1} animation ACTIVATE_ABILITY in getLegalActions, and becomes a 2/2 Creature Land', () => {
    const mutavaultOracle =
      "{T}: Add {C}.\n{1}: This land becomes a 2/2 creature with all creature types until end of turn. It's still a land.";
    const mutavaultChars = buildChars('Mutavault', [CardType.Land], [], mutavaultOracle);
    expect(mutavaultChars.compileCoverage).toBe('FULL');
    expect(mutavaultChars.unparsedClauses).toBeUndefined();

    const init = createInitialGameState(
      [
        { playerId: 'p1', name: 'P1', commanders: [], library: [] },
        { playerId: 'p2', name: 'P2', commanders: [], library: [] },
      ],
      321,
    );
    const mvObj = createCardObject({
      id: 'obj_mv',
      cardInstanceKey: 'obj_mv',
      cardDefId: 'mutavault',
      ownerId: 'p1',
      zone: Zone.Hand,
      base: mutavaultChars,
      timestamp: 5,
    });
    let state: GameState = {
      ...init.state,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      phase: TurnPhase.PrecombatMain,
      step: TurnStep.Main1,
      objects: { ...init.state.objects, obj_mv: mvObj },
      players: {
        ...init.state.players,
        p1: {
          ...init.state.players.p1!,
          hand: ['obj_mv'],
          manaPool: { ...init.state.players.p1!.manaPool, C: 1 },
        },
      },
    };

    const moved = moveObjectToZone(state, 'obj_mv', Zone.Battlefield, { controllerId: 'p1' });
    const mvId = moved.newObjectId!;
    state = evaluateAllCharacteristics(moved.nextState);

    const legal = getLegalActions(state, 'p1');
    const animateAction = legal.find(
      (le) => le.action.type === ActionType.ActivateAbility && le.action.sourceId === mvId,
    );
    expect(animateAction).toBeDefined();

    if (animateAction!.action.type === ActionType.ActivateAbility) {
      const actRes = activateAbility(state, animateAction!.action);
      expect(actRes.errors).toHaveLength(0);
      const resolved = resolveTopOfStack(actRes.nextState);
      const finalState = evaluateAllCharacteristics(resolved.nextState);
      const eff = finalState.objects[mvId]?.computed?.effective;
      expect(eff?.cardTypes).toContain(CardType.Land);
      expect(eff?.cardTypes).toContain(CardType.Creature);
      expect(eff?.power).toBe(2);
      expect(eff?.toughness).toBe(2);
    }
  });

  it('excludes Planechase chaos cards (Strixhaven / Baldur\'s Gate Wilderness) from non-planechase unhandled-clause violations', () => {
    const init = createInitialGameState(
      [
        { playerId: 'p1', name: 'P1', commanders: [], library: [] },
        { playerId: 'p2', name: 'P2', commanders: [], library: [] },
      ],
      999,
    );
    const ledger = createAuditLedger();
    ledger.recordEvents(init.state, [
      {
        id: 'evt_plane',
        type: EventType.StackItemResolved,
        playerId: 'p1',
        turnNumber: 1,
        step: TurnStep.Main1,
        timestamp: 5,
        details: {
          sourceName: 'Strixhaven',
          oracleText:
            'Instant and sorcery spells players cast have demonstrate.\nWhenever chaos ensues, return up to one target instant or sorcery card from your graveyard to your hand.',
          compileCoverage: 'PARTIAL',
          unparsedClauses: ['Whenever chaos ensues, return up to one target instant or sorcery card from your graveyard to your hand.'],
        },
      },
    ]);
    const auditRes = auditWithRulesOracle(ledger, 999);
    expect(auditRes.violations.filter((v) => v.cardNameOrRule.includes('Strixhaven'))).toHaveLength(0);
  });
});
