import { describe, expect, it } from 'vitest';
import { compileOracleText } from '../../src/data/oracleCompiler';
import { activateAbility } from '../../src/engine/casting';
import { evaluateAllCharacteristics } from '../../src/engine/layers';
import { getLegalActions } from '../../src/engine/legalActions';
import { createCardObject, createInitialGameState } from '../../src/engine/state';
import {
  AbilityKind,
  ActionType,
  CardType,
  CostComponentKind,
  EffectPrimitiveKind,
  EventType,
  Keyword,
  TurnPhase,
  TurnStep,
  Zone,
  type ActivatedAbility,
  type CardCharacteristics,
  type DeckCardEntry,
  type GameState,
} from '../../src/engine/types';
import { moveObjectToZone } from '../../src/engine/zones';
import { createAuditLedger } from '../sim/auditor/ledger';
import { auditWithRulesOracle } from '../sim/auditor/rulesOracle';

const SCALDING_TARN_ORACLE =
  '{T}, Pay 1 life, Sacrifice this land: Search your library for an Island or Mountain card, put it onto the battlefield, then shuffle.';

const TWINBLADE_PALADIN_ORACLE =
  'Whenever you gain life, put a +1/+1 counter on this creature.\nAs long as you have 25 or more life, this creature has double strike. (It deals both first-strike and regular combat damage.)';

function makeCharacteristics(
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

describe('Regression: Scalding Tarn activation legality & Twinblade Paladin life-threshold static', () => {
  it('compiles Scalding Tarn to FULL with Tap/PayLife/Sacrifice costs and a single SHUFFLE_LIBRARY primitive', () => {
    const compiled = compileOracleText({
      name: 'Scalding Tarn',
      cardTypes: [CardType.Land],
      subtypes: [],
      oracleText: SCALDING_TARN_ORACLE,
    });

    expect(compiled.compileCoverage).toBe('FULL');
    expect(compiled.unparsedClauses).toHaveLength(0);

    const actAb = compiled.abilities.find((a): a is ActivatedAbility => a.kind === AbilityKind.Activated);
    expect(actAb).toBeDefined();
    expect(actAb!.costs.some((c) => c.kind === CostComponentKind.TapSource)).toBe(true);
    expect(actAb!.costs.some((c) => c.kind === CostComponentKind.PayLife && c.amount === 1)).toBe(true);
    expect(actAb!.costs.some((c) => c.kind === CostComponentKind.Sacrifice && c.selfOnly === true)).toBe(true);

    const searchEffects = actAb!.effects.filter((e) => e.kind === EffectPrimitiveKind.SearchLibrary);
    const shuffleEffects = actAb!.effects.filter((e) => e.kind === EffectPrimitiveKind.ShuffleLibrary);
    expect(searchEffects).toHaveLength(1);
    expect(shuffleEffects).toHaveLength(1);
  });

  it('surfaces Scalding Tarn ACTIVATE_ABILITY in priority windows and avoids false MISSING_ACTIVATED_ABILITY during pending DeclareAttackers (audit-seed-30)', () => {
    const tarnChars = makeCharacteristics('Scalding Tarn', [CardType.Land], [], SCALDING_TARN_ORACLE);
    const islandEntry: DeckCardEntry = {
      cardDefId: 'island',
      base: makeCharacteristics('Island', [CardType.Land], ['Island'], '{T}: Add {U}.'),
    };

    const init = createInitialGameState(
      [
        { playerId: 'p1', name: 'P1', commanders: [], library: [] },
        { playerId: 'p2', name: 'P2', commanders: [], library: [islandEntry] },
      ],
      30,
    );

    const tarnObj = createCardObject({
      id: 'obj_tarn',
      cardInstanceKey: 'obj_tarn',
      cardDefId: 'scalding_tarn',
      ownerId: 'p2',
      zone: Zone.Hand,
      base: tarnChars,
      timestamp: 10,
    });

    let state: GameState = {
      ...init.state,
      activePlayerId: 'p2',
      priorityPlayerId: 'p2',
      phase: TurnPhase.PrecombatMain,
      step: TurnStep.Main1,
      objects: {
        ...init.state.objects,
        obj_tarn: tarnObj,
      },
      players: {
        ...init.state.players,
        p2: {
          ...init.state.players.p2!,
          hand: [...init.state.players.p2!.hand, 'obj_tarn'],
        },
      },
    };

    const moved = moveObjectToZone(state, 'obj_tarn', Zone.Battlefield, { controllerId: 'p2' });
    const tarnId = moved.newObjectId!;
    state = evaluateAllCharacteristics(moved.nextState);

    // 1. In Main 1 priority window: Scalding Tarn ACTIVATE_ABILITY MUST be surfaced
    const mainLegal = getLegalActions(state, 'p2');
    const tarnMainAct = mainLegal.find(
      (le) => le.action.type === ActionType.ActivateAbility && le.action.sourceId === tarnId,
    );
    expect(tarnMainAct).toBeDefined();

    // 2. During pending DeclareAttackers turn-based action (attackersDeclared=false):
    //    getLegalActions returns only DeclareAttackers (CR 508.1), and rulesOracle MUST NOT flag a false violation!
    const declareAtkPending: GameState = {
      ...state,
      phase: TurnPhase.Combat,
      step: TurnStep.DeclareAttackers,
      combat: {
        attackersDeclared: false,
        blockersDeclaredBy: [],
        defendersPendingBlockDeclaration: [],
        attackers: [],
        blockers: [],
        firstStrikeStepNeeded: false,
        damageAssignments: [],
      },
    };
    const pendingLegal = getLegalActions(declareAtkPending, 'p2');
    expect(pendingLegal.every((le) => le.action.type === ActionType.DeclareAttackers)).toBe(true);

    const ledger = createAuditLedger();
    ledger.recordEvents(declareAtkPending, [
      {
        id: 'evt_372',
        type: EventType.PriorityGranted,
        playerId: 'p2',
        turnNumber: 4,
        step: TurnStep.DeclareAttackers,
        timestamp: 415,
      },
    ]);
    const auditRes = auditWithRulesOracle(ledger, 30);
    expect(
      auditRes.violations.filter((v) => v.cardNameOrRule.includes('MISSING_ACTIVATED_ABILITY')),
    ).toHaveLength(0);

    // 3. After attackersDeclared=true: Scalding Tarn ACTIVATE_ABILITY is surfaced again and executes cleanly
    const declareAtkPriority: GameState = {
      ...declareAtkPending,
      combat: {
        ...declareAtkPending.combat!,
        attackersDeclared: true,
      },
    };
    const afterDeclLegal = getLegalActions(declareAtkPriority, 'p2');
    const tarnCombatAct = afterDeclLegal.find(
      (le) => le.action.type === ActionType.ActivateAbility && le.action.sourceId === tarnId,
    );
    expect(tarnCombatAct).toBeDefined();

    if (tarnCombatAct!.action.type === ActionType.ActivateAbility) {
      const actRes = activateAbility(declareAtkPriority, tarnCombatAct!.action);
      expect(actRes.errors).toHaveLength(0);
      expect(actRes.nextState.players.p2!.life).toBe(declareAtkPriority.players.p2!.life - 1);
      expect(actRes.nextState.battlefield).not.toContain(tarnId);
      expect(actRes.nextState.players.p2!.graveyard.length).toBeGreaterThan(0);
      expect(actRes.nextState.stack).toHaveLength(1);
    }
  });

  it('compiles Twinblade Paladin to FULL and dynamically grants/removes Double Strike at the 25-life threshold in Layer 6', () => {
    const compiled = compileOracleText({
      name: 'Twinblade Paladin',
      cardTypes: [CardType.Creature],
      subtypes: ['Human', 'Knight'],
      oracleText: TWINBLADE_PALADIN_ORACLE,
    });

    expect(compiled.compileCoverage).toBe('FULL');
    expect(compiled.unparsedClauses).toHaveLength(0);
    expect(compiled.abilities.some((a) => a.kind === AbilityKind.Triggered)).toBe(true);
    expect(compiled.abilities.some((a) => a.kind === AbilityKind.Static)).toBe(true);

    const paladinChars = makeCharacteristics(
      'Twinblade Paladin',
      [CardType.Creature],
      ['Human', 'Knight'],
      TWINBLADE_PALADIN_ORACLE,
      { power: 3, toughness: 3 },
    );

    const init = createInitialGameState(
      [
        { playerId: 'p1', name: 'P1', commanders: [], library: [] },
        { playerId: 'p2', name: 'P2', commanders: [], library: [] },
      ],
      73,
    );

    const paladinObj = createCardObject({
      id: 'obj_paladin',
      cardInstanceKey: 'obj_paladin',
      cardDefId: 'twinblade_paladin',
      ownerId: 'p1',
      zone: Zone.Hand,
      base: paladinChars,
      timestamp: 20,
    });

    let state: GameState = {
      ...init.state,
      players: {
        ...init.state.players,
        p1: { ...init.state.players.p1!, life: 24, hand: ['obj_paladin'] },
      },
      objects: {
        ...init.state.objects,
        obj_paladin: paladinObj,
      },
    };

    const moved = moveObjectToZone(state, 'obj_paladin', Zone.Battlefield, { controllerId: 'p1' });
    const paladinId = moved.newObjectId!;
    state = evaluateAllCharacteristics(moved.nextState);

    // At 24 life: does NOT have Double Strike
    expect(state.objects[paladinId]?.computed?.effective.keywords).not.toContain(Keyword.DoubleStrike);

    // At 25 life: GAINS Double Strike in Layer 6
    const at25 = evaluateAllCharacteristics({
      ...state,
      players: {
        ...state.players,
        p1: { ...state.players.p1!, life: 25 },
      },
    });
    expect(at25.objects[paladinId]?.computed?.effective.keywords).toContain(Keyword.DoubleStrike);

    // Drops back to 24 life: immediately LOSES Double Strike (Gatherer ruling)
    const backTo24 = evaluateAllCharacteristics({
      ...at25,
      players: {
        ...at25.players,
        p1: { ...at25.players.p1!, life: 24 },
      },
    });
    expect(backTo24.objects[paladinId]?.computed?.effective.keywords).not.toContain(Keyword.DoubleStrike);
  });
});
