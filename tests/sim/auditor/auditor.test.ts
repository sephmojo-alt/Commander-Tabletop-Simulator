import { describe, expect, it } from 'vitest';
import {
  createGuideOfSouls,
  createPheliaExuberantShepherd,
} from '../../../src/data/cardPrimitives';
import { createInitialGameState } from '../../../src/engine/state';
import { advanceStep } from '../../../src/engine/turn';
import {
  CardType,
  CounterType,
  EventType,
  TurnStep,
  Zone,
  type PlayerDeckInput,
} from '../../../src/engine/types';
import { moveObjectToZone } from '../../../src/engine/zones';
import { findContractForCard, loadCardContracts } from './cardContracts';
import {
  auditApnap,
  auditLayersAndTimestamps,
  auditTargets,
  auditTriggers,
} from './checks';
import { parseAuditorCliArgs, runAuditedGame } from './cli';
import { createAuditLedger } from './ledger';
import { formatPhoneReadableReport, groupViolations } from './report';

describe('Event-Sourced Rules Auditor', () => {
  it('loads seeded Guide of Souls and Phelia contracts from cardContracts.json', () => {
    const cache = loadCardContracts();
    const guide = findContractForCard(cache, 'Guide of Souls');
    const phelia = findContractForCard(cache, 'Phelia, Exuberant Shepherd');

    expect(guide?.triggers.find((t) => t.abilityId === 'guide_attack_trigger')?.scope).toBe(
      'PER_COMBAT_DECLARATION',
    );
    expect(guide?.triggers.find((t) => t.abilityId === 'guide_attack_trigger')?.reflexive?.costAmount).toBe(3);
    expect(phelia?.triggers[0]?.scope).toBe('PER_SOURCE_ATTACK');
    expect(phelia?.triggers[0]?.targetFilter).toMatchObject({
      min: 0,
      max: 1,
      excludeSelf: true,
      excludeTypes: [CardType.Land],
    });
  });

  it('catches synthetic double attack triggers, illegal Phelia self/land targets, APNAP violations, and Layer 7 drift', () => {
    const contracts = loadCardContracts();
    const guide = createGuideOfSouls();
    const phelia = createPheliaExuberantShepherd();
    const animatedLand = {
      ...phelia,
      name: 'Dryad Arbor',
      cardTypes: [CardType.Land, CardType.Creature],
      abilities: [],
    };

    const d1: PlayerDeckInput = {
      playerId: 'p1',
      name: 'P1',
      commanders: [],
      library: [
        { cardDefId: 'g', base: guide },
        { cardDefId: 'p', base: phelia },
        { cardDefId: 'l', base: animatedLand },
      ],
    };
    const d2: PlayerDeckInput = {
      playerId: 'p2',
      name: 'P2',
      commanders: [],
      library: [{ cardDefId: 'l2', base: animatedLand }],
    };

    let { state } = createInitialGameState([d1, d2], 1, { startingHandSize: 0 });
    const guideLibId = state.players['p1']!.library.find(
      (id) => state.objects[id]?.base.name === 'Guide of Souls',
    )!;
    const gId = moveObjectToZone(state, guideLibId, Zone.Battlefield, { controllerId: 'p1' });
    const pheliaLibId = gId.nextState.players['p1']!.library.find(
      (id) => gId.nextState.objects[id]?.base.name === 'Phelia, Exuberant Shepherd',
    )!;
    const pId = moveObjectToZone(gId.nextState, pheliaLibId, Zone.Battlefield, { controllerId: 'p1' });
    const landLibId = pId.nextState.players['p1']!.library.find(
      (id) => pId.nextState.objects[id]?.base.name === 'Dryad Arbor',
    )!;
    const lId = moveObjectToZone(pId.nextState, landLibId, Zone.Battlefield, { controllerId: 'p1' });
    state = advanceStep(lId.nextState).nextState;

    const ledger = createAuditLedger();
    // Synthetic double Guide of Souls attack trigger
    ledger.recordEvents(state, [
      {
        id: 'evt_att',
        type: EventType.AttackersDeclared,
        timestamp: 10,
        turnNumber: 1,
        step: TurnStep.DeclareAttackers,
        playerId: 'p1',
        details: { count: 2, attackerIds: [gId.newObjectId, pId.newObjectId] },
      },
      {
        id: 'evt_q1',
        type: EventType.TriggerQueued,
        timestamp: 11,
        turnNumber: 1,
        step: TurnStep.DeclareAttackers,
        playerId: 'p1',
        sourceId: gId.newObjectId,
        details: { abilityId: 'guide_attack_trigger' },
      },
      {
        id: 'evt_q2',
        type: EventType.TriggerQueued,
        timestamp: 12,
        turnNumber: 1,
        step: TurnStep.DeclareAttackers,
        playerId: 'p1',
        sourceId: gId.newObjectId,
        details: { abilityId: 'guide_attack_trigger' },
      },
    ]);

    const trigViolations = auditTriggers(ledger, contracts, 1);
    expect(trigViolations.some((v) => v.cardNameOrRule.includes('Guide of Souls') && v.actual === 2)).toBe(true);
    expect(trigViolations.some((v) => v.cardNameOrRule.includes('Phelia') && v.actual === 0)).toBe(true);

    // Synthetic illegal Phelia targets (self and animated land)
    ledger.recordTargetSelection(state, {
      sourceId: pId.newObjectId,
      sourceName: 'Phelia, Exuberant Shepherd',
      abilityId: 'phelia_attack_trigger',
      controllerId: 'p1',
      targetIds: [pId.newObjectId],
      targetKinds: ['OBJECT'],
    });
    ledger.recordTargetSelection(state, {
      sourceId: pId.newObjectId,
      sourceName: 'Phelia, Exuberant Shepherd',
      abilityId: 'phelia_attack_trigger',
      controllerId: 'p1',
      targetIds: [lId.newObjectId],
      targetKinds: ['OBJECT'],
    });
    const targetViolations = auditTargets(ledger, contracts, 1);
    expect(targetViolations.some((v) => v.summary.includes('excludeSelf'))).toBe(true);
    expect(targetViolations.some((v) => v.summary.includes('forbidden type'))).toBe(true);

    // Synthetic APNAP violation (p2 pushed before active player p1)
    const apnapLedger = createAuditLedger();
    apnapLedger.recordEvents(state, [
      {
        id: 'evt_nap',
        type: EventType.TriggerPutOnStack,
        timestamp: 20,
        turnNumber: 1,
        step: TurnStep.Upkeep,
        playerId: 'p2',
      },
      {
        id: 'evt_ap',
        type: EventType.TriggerPutOnStack,
        timestamp: 21,
        turnNumber: 1,
        step: TurnStep.Upkeep,
        playerId: 'p1',
      },
    ]);
    expect(auditApnap(apnapLedger, 1)).toHaveLength(1);

    // Synthetic Layer 7c drift (+1/+1 counters present without computed P/T update)
    const stateWithCounters = {
      ...state,
      objects: {
        ...state.objects,
        [gId.newObjectId]: {
          ...state.objects[gId.newObjectId]!,
          counters: { [CounterType.PlusOnePlusOne]: 2 },
        },
      },
    };
    const layerViolations = auditLayersAndTimestamps(ledger, stateWithCounters, 1);
    expect(layerViolations.some((v) => v.summary.includes('P/T'))).toBe(true);
  });

  it('parses CLI flags and runs a 60card single-seed audit cleanly in --report mode without writing files', () => {
    const parsed = parseAuditorCliArgs([
      '--format=60card',
      '--games=3',
      '--max-turns=20',
      '--seed=7',
      '--check=format',
      '--report',
    ]);
    expect(parsed).toMatchObject({
      format: '60card',
      games: 3,
      maxTurns: 20,
      seed: 7,
      check: 'format',
      reportOnly: true,
    });

    const res = runAuditedGame({
      format: '60card',
      seed: 7,
      maxTurns: 10,
      check: 'format',
      bot: 'heuristic',
      contracts: loadCardContracts(),
      reportOnly: true,
      failureOutputDir: 'tests/sim/failures',
    });
    expect(res.violations).toEqual([]);
    expect(res.dumpPath).toBeUndefined();

    const report = formatPhoneReadableReport({
      format: '60card',
      check: 'format',
      gamesRun: 1,
      cleanGames: 1,
      gamesWithViolations: 0,
      totalViolations: 0,
      grouped: groupViolations([]),
      dumpPaths: [],
    });
    expect(report).toContain('ALL CHECKS PASSED');
  });
});
