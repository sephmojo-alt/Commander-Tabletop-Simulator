import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { addManaToPool, parseManaCost } from '../../../src/engine/mana';
import { dispatchAction } from '../../../src/engine/priority';
import { pushStackItem, resolveTopOfStack } from '../../../src/engine/stack';
import { createInitialGameState } from '../../../src/engine/state';
import {
  AbilityKind,
  ActionType,
  ActivationTiming,
  CardType,
  Color,
  EffectPrimitiveKind,
  EventType,
  ManaType,
  StackItemKind,
  TurnStep,
  Zone,
  type CardCharacteristics,
  type PlayerDeckInput,
} from '../../../src/engine/types';
import { moveObjectToZone } from '../../../src/engine/zones';
import { mapScryfallCardToDeckEntry } from '../../../src/data/scryfallMapper';
import { parseOllamaPatches } from '../autofix';
import { loadDecksFromFile, parseAutoLoopCliArgs } from './autoLoop';
import { canonicalizeViolationSignature } from './bugHistory';
import { parseAuditorCliArgs } from './cli';
import {
  createAuditLedger,
  explainLedgerWindow,
  formatStepProvenance,
} from './ledger';
import { saveAuditFailureDump, type AuditFailureDump } from './report';
import { auditWithRulesOracle } from './rulesOracle';
import {
  clearSemanticJudgeCache,
  judgeEventTriggers,
  judgeResolution,
  loadSemanticJudgeCache,
  makeSemanticCacheKey,
  normalizeAbilityOrFaceKey,
  SEMANTIC_CACHE_VERSION,
  type OllamaGenerateRequest,
  type SemanticJudgeVerdict,
} from './semanticJudge';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sem-judge-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearSemanticJudgeCache();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeCatCreature(name = 'Savannah Lions'): CardCharacteristics {
  return {
    name,
    manaCost: parseManaCost('{W}'),
    manaValue: 1,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Cat'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: 2,
    toughness: 1,
    loyalty: null,
    defense: null,
  };
}

describe('Generic Cached Semantic Oracle Judge (Mocked Ollama)', () => {
  it('catches Saga NOOP, DFC back-face NOOP, compound trigger PARTIAL, and DFC transform MISSING_TRIGGER with disk cache deduplication', () => {
    const tmpDir = makeTempDir();
    const cachePath = path.join(tmpDir, 'semantic-judge-cache.json');
    const failuresDir = path.join(tmpDir, 'failures');

    const saga: CardCharacteristics = {
      name: 'Fable of the Mirror-Breaker',
      manaCost: parseManaCost('{2}{R}'),
      manaValue: 3,
      colors: [Color.Red],
      colorIdentity: [Color.Red],
      supertypes: [],
      cardTypes: [CardType.Enchantment],
      subtypes: ['Saga'],
      oracleText: 'I — Create a 2/2 red Goblin Shaman creature token.',
      abilities: [
        {
          id: 'saga_ch1',
          kind: AbilityKind.Triggered,
          text: 'I — Create a 2/2 red Goblin Shaman creature token.',
          condition: { eventType: EventType.CounterAdded },
          targetSpecs: [],
          effects: [{ kind: EffectPrimitiveKind.NoOp }],
        },
      ],
      keywords: [],
      power: null,
      toughness: null,
      loyalty: null,
      defense: null,
    };

    const dfcFront: CardCharacteristics = {
      name: 'Ajani, Nacatl Pariah',
      manaCost: parseManaCost('{1}{W}'),
      manaValue: 2,
      colors: [Color.White],
      colorIdentity: [Color.White, Color.Red],
      supertypes: [],
      cardTypes: [CardType.Creature],
      subtypes: ['Cat', 'Warrior'],
      oracleText:
        'Whenever one or more other Cats you control die, you may exile Ajani, then return him to the battlefield transformed.',
      // Intentionally empty abilities -> misses DFC transform trigger when a Cat dies
      abilities: [],
      keywords: [],
      power: 1,
      toughness: 2,
      loyalty: null,
      defense: null,
    };

    const dfcBack: CardCharacteristics = {
      name: 'Ajani, Nacatl Avenger',
      manaCost: null,
      manaValue: 2,
      colors: [Color.Red, Color.White],
      colorIdentity: [Color.White, Color.Red],
      supertypes: [],
      cardTypes: [CardType.Planeswalker],
      subtypes: ['Ajani'],
      oracleText: '0: Create a 2/1 white Cat Warrior creature token.',
      abilities: [
        {
          id: 'ajani_back_0',
          kind: AbilityKind.Activated,
          text: '0: Create a 2/1 white Cat Warrior creature token.',
          costs: [],
          timing: ActivationTiming.SorcerySpeed,
          targetSpecs: [],
          effects: [{ kind: EffectPrimitiveKind.NoOp }],
        },
      ],
      keywords: [],
      power: null,
      toughness: null,
      loyalty: 3,
      defense: null,
    };

    const brokenCompound: CardCharacteristics = {
      name: 'Guide of Souls',
      manaCost: parseManaCost('{W}'),
      manaValue: 1,
      colors: [Color.White],
      colorIdentity: [Color.White],
      supertypes: [],
      cardTypes: [CardType.Creature],
      subtypes: ['Human', 'Cleric'],
      oracleText: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
      abilities: [
        {
          id: 'guide_etb_partial',
          kind: AbilityKind.Triggered,
          text: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
          condition: {
            eventType: EventType.EntersBattlefield,
            controllerRelation: 'SELF',
            sourceFilter: {
              zones: [Zone.Battlefield],
              cardTypes: [CardType.Creature],
              controllerRelation: 'SELF',
              excludeSource: true,
            },
          },
          targetSpecs: [],
          // Drops +1 life, only grants {E}
          effects: [{ kind: EffectPrimitiveKind.GainEnergy, recipient: { kind: 'CONTROLLER' }, amount: 1 }],
        },
      ],
      keywords: [],
      power: 1,
      toughness: 2,
      loyalty: null,
      defense: null,
    };

    const decks: PlayerDeckInput[] = [
      {
        playerId: 'p1',
        name: 'P1',
        commanders: [],
        library: [
          { cardDefId: 'def_saga', base: saga },
          { cardDefId: 'def_dfc', base: dfcFront, backFace: dfcBack },
          { cardDefId: 'def_compound', base: brokenCompound },
          ...Array.from({ length: 7 }, (_, i) => ({ cardDefId: `def_cat_${i}`, base: makeCatCreature() })),
        ],
      },
      {
        playerId: 'p2',
        name: 'P2',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `p2_cat_${i}`, base: makeCatCreature() })),
      },
    ];

    let state = createInitialGameState(decks, 77).state;
    const findCard = (name: string) =>
      [...state.players.p1!.hand, ...state.players.p1!.library].find(
        (id) => state.objects[id]?.base.name === name,
      )!;

    const sagaBf = moveObjectToZone(state, findCard('Fable of the Mirror-Breaker'), Zone.Battlefield, {
      controllerId: 'p1',
    });
    state = sagaBf.nextState;

    const dfcBf = moveObjectToZone(state, findCard('Ajani, Nacatl Pariah'), Zone.Battlefield, {
      controllerId: 'p1',
    });
    state = dfcBf.nextState;

    const guideBf = moveObjectToZone(state, findCard('Guide of Souls'), Zone.Battlefield, {
      controllerId: 'p1',
    });
    state = guideBf.nextState;

    const catOnBf = moveObjectToZone(state, findCard('Savannah Lions'), Zone.Battlefield, {
      controllerId: 'p1',
    });
    state = catOnBf.nextState;

    const catForHandId = findCard('Savannah Lions');
    const catHand =
      state.objects[catForHandId]?.zone === Zone.Hand
        ? { nextState: state, newObjectId: catForHandId }
        : moveObjectToZone(state, catForHandId, Zone.Hand);
    state = {
      ...catHand.nextState,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      players: {
        ...catHand.nextState.players,
        p1: {
          ...catHand.nextState.players.p1!,
          manaPool: addManaToPool(catHand.nextState.players.p1!.manaPool, { [ManaType.White]: 1 }),
        },
      },
    };

    const ledger = createAuditLedger();
    ledger.recordEvents(state, []);

    // A) Saga chapter trigger resolved twice as NoOp (should hit cache on 2nd call)
    for (let i = 0; i < 2; i += 1) {
      const p = pushStackItem(state, {
        id: `stk_saga_${i}`,
        kind: StackItemKind.TriggeredAbility,
        sourceId: sagaBf.newObjectId,
        abilityId: 'saga_ch1',
        controllerId: 'p1',
        ownerId: 'p1',
        name: 'Fable of the Mirror-Breaker chapter I',
        chosenModes: [],
        xValue: 0,
        targets: [],
        targetSpecs: [],
        effects: [{ kind: EffectPrimitiveKind.NoOp }],
        isCopy: false,
        timestamp: 100 + i,
      });
      state = p.nextState;
      ledger.recordEvents(state, p.events);
      const r = resolveTopOfStack(state);
      state = r.nextState;
      ledger.recordEvents(state, r.events);
    }

    // B) Cat dies while Ajani, Nacatl Pariah (front face) is on battlefield -> misses transform trigger
    const catDied = moveObjectToZone(state, catOnBf.newObjectId, Zone.Graveyard);
    state = catDied.nextState;
    ledger.recordEvents(state, catDied.events);

    // C) Transform Ajani to back face & resolve back-face 0 loyalty ability as NoOp
    state = {
      ...state,
      objects: {
        ...state.objects,
        [dfcBf.newObjectId]: {
          ...state.objects[dfcBf.newObjectId]!,
          isTransformed: true,
        },
      },
    };
    const pushBack = pushStackItem(state, {
      id: 'stk_dfc_back',
      kind: StackItemKind.ActivatedAbility,
      sourceId: dfcBf.newObjectId,
      abilityId: 'ajani_back_0',
      controllerId: 'p1',
      ownerId: 'p1',
      name: 'Ajani, Nacatl Avenger 0',
      chosenModes: [],
      xValue: 0,
      targets: [],
      targetSpecs: [],
      effects: [{ kind: EffectPrimitiveKind.NoOp }],
      isCopy: false,
      timestamp: 200,
    });
    state = pushBack.nextState;
    ledger.recordEvents(state, pushBack.events);
    const resBack = resolveTopOfStack(state);
    state = resBack.nextState;
    ledger.recordEvents(state, resBack.events);

    // D) Cast another creature -> Guide of Souls compound trigger adds {E} without +1 life
    const castCat = dispatchAction(state, {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: catHand.newObjectId,
      fromZone: Zone.Hand,
    });
    expect(castCat.errors).toEqual([]);
    state = castCat.nextState;
    ledger.recordEvents(state, castCat.events);

    for (const pid of ['p1', 'p2', 'p1', 'p2']) {
      const pass = dispatchAction(state, { type: ActionType.PassPriority, playerId: pid });
      expect(pass.errors).toEqual([]);
      state = pass.nextState;
      ledger.recordEvents(state, pass.events);
    }

    // Mocked Ollama transport verifying strict JSON parsing and inspecting prompts
    const promptsSeen: string[] = [];
    const mockTransport = (req: OllamaGenerateRequest): string => {
      promptsSeen.push(req.prompt);
      if (req.prompt.includes('Fable of the Mirror-Breaker') && req.prompt.includes('I — Create a 2/2')) {
        return JSON.stringify({
          response: JSON.stringify({
            status: 'NOOP',
            missingEffect: 'Create a 2/2 red Goblin Shaman creature token',
            confidence: 0.97,
          }),
        });
      }
      if (req.prompt.includes('Ajani, Nacatl Avenger') && req.prompt.includes('0: Create a 2/1')) {
        return JSON.stringify({
          response: JSON.stringify({
            status: 'NOOP',
            missingEffect: 'Create a 2/1 white Cat Warrior creature token',
            confidence: 0.95,
          }),
        });
      }
      if (req.prompt.includes('Guide of Souls') && req.prompt.includes('gain 1 life and get {E}')) {
        return JSON.stringify({
          response: JSON.stringify({
            status: 'PARTIAL',
            missingEffect: 'you gain 1 life',
            confidence: 0.94,
          }),
        });
      }
      if (
        req.prompt.includes('Event: DIED') &&
        req.prompt.includes('Ajani, Nacatl Pariah') &&
        req.prompt.includes('return him to the battlefield transformed')
      ) {
        return JSON.stringify({
          response: JSON.stringify({
            status: 'MISSING_TRIGGER',
            missingEffect: 'Whenever one or more other Cats you control die, exile and return transformed',
            confidence: 0.92,
          }),
        });
      }
      return JSON.stringify({
        response: JSON.stringify({ status: 'OK', missingEffect: '', confidence: 0.95 }),
      });
    };

    const res1 = auditWithRulesOracle(ledger, 77, {
      enableSemanticJudge: true,
      semanticPrimary: true,
      semanticJudgeOptions: {
        cachePath,
        persistToDisk: true,
        transport: mockTransport,
      },
    });

    // Verify all 4 distinct failure modes were flagged without card-specific regexes
    expect(
      res1.violations.some(
        (v) => v.cardNameOrRule === 'Fable of the Mirror-Breaker (semantic-judge :: NOOP)',
      ),
    ).toBe(true);
    expect(
      res1.violations.some(
        (v) => v.cardNameOrRule === 'Ajani, Nacatl Avenger (semantic-judge :: NOOP)',
      ),
    ).toBe(true);
    expect(
      res1.violations.some(
        (v) => v.cardNameOrRule === 'Guide of Souls (semantic-judge :: PARTIAL)',
      ),
    ).toBe(true);
    expect(
      res1.violations.some(
        (v) => v.cardNameOrRule === 'Ajani, Nacatl Pariah (semantic-judge :: MISSING_TRIGGER)',
      ),
    ).toBe(true);

    // Confirm on-disk cache was created and second pass makes ZERO Ollama calls
    expect(fs.existsSync(cachePath)).toBe(true);
    const firstPassCalls = promptsSeen.length;
    expect(firstPassCalls).toBeGreaterThanOrEqual(4);
    expect(promptsSeen.every((p) => p.includes('Provenance (5W1H):'))).toBe(true);

    // Reload cache from disk into a fresh Map and re-audit -> 0 new transport calls
    clearSemanticJudgeCache();
    const reloaded = loadSemanticJudgeCache(cachePath, new Map<string, SemanticJudgeVerdict>());
    const res2 = auditWithRulesOracle(ledger, 77, {
      enableSemanticJudge: true,
      semanticPrimary: true,
      semanticJudgeOptions: {
        cache: reloaded,
        cachePath,
        persistToDisk: false,
        transport: mockTransport,
      },
    });
    expect(promptsSeen.length).toBe(firstPassCalls);
    expect(res2.violations.length).toBe(res1.violations.length);

    // Verify failure dump includes seed, seq, oracleText, and diff in semanticFindings
    const dumpPath = saveAuditFailureDump(failuresDir, {
      seed: 77,
      format: 'modern',
      check: 'all',
      turnsPlayed: state.turnNumber,
      actionsExecuted: 5,
      violations: res1.violations,
      ledgerTail: ledger.toSerializableEntries(50),
      actionTraceTail: [],
      finalState: state,
    });
    const dump = JSON.parse(fs.readFileSync(dumpPath, 'utf8')) as AuditFailureDump;
    expect(dump.semanticFindings && dump.semanticFindings.length).toBeGreaterThanOrEqual(4);
    expect(dump.semanticFindings?.[0]?.seed).toBe(77);
    expect(typeof dump.semanticFindings?.[0]?.seq).toBe('number');
    expect(dump.semanticFindings?.[0]?.oracleText.length).toBeGreaterThan(0);
    expect(dump.semanticFindings?.[0]?.diff).toBeDefined();
    expect(dump.semanticFindings?.[0]?.provenance).toBeDefined();
    expect(dump.semanticFindings?.[0]?.provenance?.who.actorId).toBe('p1');
    expect(dump.semanticFindings?.[0]?.provenance?.why.ruleRef).toMatch(/^CR /);
    expect(dump.ledgerTail.every((e) => e.provenance && e.provenance.why.ruleRef.startsWith('CR '))).toBe(
      true,
    );
  });

  it('records complete 5W1H StepProvenance (Who/What/When/Where/How/Why) and causal chaining on every ledger step', () => {
    const dfcFront: CardCharacteristics = {
      name: 'Delver of Secrets',
      manaCost: parseManaCost('{U}'),
      manaValue: 1,
      colors: [Color.Blue],
      colorIdentity: [Color.Blue],
      supertypes: [],
      cardTypes: [CardType.Creature],
      subtypes: ['Human', 'Wizard'],
      oracleText: 'At the beginning of your upkeep, look at the top card of your library.',
      abilities: [],
      keywords: [],
      power: 1,
      toughness: 1,
      loyalty: null,
      defense: null,
    };
    const dfcBack: CardCharacteristics = {
      name: 'Insectile Aberration',
      manaCost: null,
      manaValue: 1,
      colors: [Color.Blue],
      colorIdentity: [Color.Blue],
      supertypes: [],
      cardTypes: [CardType.Creature],
      subtypes: ['Human', 'Insect'],
      oracleText: 'Flying',
      abilities: [
        {
          id: 'ab_back_ping',
          kind: AbilityKind.Activated,
          text: 'Deal 1 damage.',
          costs: [],
          timing: ActivationTiming.Anytime,
          targetSpecs: [],
          effects: [{ kind: EffectPrimitiveKind.NoOp }],
        },
      ],
      keywords: [],
      power: 3,
      toughness: 2,
      loyalty: null,
      defense: null,
    };

    const decks: PlayerDeckInput[] = [
      {
        playerId: 'p1',
        name: 'P1',
        commanders: [],
        library: [
          { cardDefId: 'def_delver', base: dfcFront, backFace: dfcBack },
          ...Array.from({ length: 9 }, (_, i) => ({ cardDefId: `p1_cat_${i}`, base: makeCatCreature() })),
        ],
      },
      {
        playerId: 'p2',
        name: 'P2',
        commanders: [],
        library: Array.from({ length: 10 }, (_, i) => ({ cardDefId: `p2_cat_${i}`, base: makeCatCreature() })),
      },
    ];

    let state = createInitialGameState(decks, 99).state;
    const findP1 = (name: string) =>
      [...state.players.p1!.hand, ...state.players.p1!.library].find(
        (id) => state.objects[id]?.base.name === name,
      )!;

    const delverBf = moveObjectToZone(state, findP1('Delver of Secrets'), Zone.Battlefield, {
      controllerId: 'p1',
    });
    state = {
      ...delverBf.nextState,
      objects: {
        ...delverBf.nextState.objects,
        [delverBf.newObjectId]: {
          ...delverBf.nextState.objects[delverBf.newObjectId]!,
          isTransformed: true,
        },
      },
    };

    const catId = findP1('Savannah Lions');
    const catInHand =
      state.objects[catId]?.zone === Zone.Hand
        ? { nextState: state, newObjectId: catId }
        : moveObjectToZone(state, catId, Zone.Hand);
    state = {
      ...catInHand.nextState,
      step: TurnStep.Main1,
      activePlayerId: 'p1',
      priorityPlayerId: 'p1',
      players: {
        ...catInHand.nextState.players,
        p1: {
          ...catInHand.nextState.players.p1!,
          manaPool: addManaToPool(catInHand.nextState.players.p1!.manaPool, { [ManaType.White]: 1 }),
        },
      },
    };

    const ledger = createAuditLedger();

    // 1. Record a real CastSpell action + resulting events (ZONE_CHANGED, STACK_PUSH, SPELL_CAST, etc.)
    const castAction = {
      type: ActionType.CastSpell,
      playerId: 'p1',
      objectId: catInHand.newObjectId,
      fromZone: Zone.Hand,
    } as const;
    const castActionEntry = ledger.recordAction(state, castAction);
    const castRes = dispatchAction(state, castAction);
    expect(castRes.errors).toEqual([]);
    state = castRes.nextState;
    ledger.recordEvents(state, castRes.events);

    // 2. Record SBA_CHECK and LAYER_EVAL entries
    ledger.recordSbaCheck(state, 0);
    ledger.recordLayerEval(state);

    // 3. Pass priority to resolve the spell
    for (const pid of ['p1', 'p2']) {
      const passAction = { type: ActionType.PassPriority, playerId: pid } as const;
      ledger.recordAction(state, passAction);
      const passRes = dispatchAction(state, passAction);
      expect(passRes.errors).toEqual([]);
      state = passRes.nextState;
      ledger.recordEvents(state, passRes.events);
    }

    // 4. Push & resolve a DFC back-face ability so activeFace === 'BACK' is recorded
    const pushBack = pushStackItem(state, {
      id: 'stk_delver_back',
      kind: StackItemKind.ActivatedAbility,
      sourceId: delverBf.newObjectId,
      abilityId: 'ab_back_ping',
      controllerId: 'p1',
      ownerId: 'p1',
      name: 'Insectile Aberration ping',
      chosenModes: [],
      xValue: 0,
      targets: [],
      targetSpecs: [],
      effects: [{ kind: EffectPrimitiveKind.NoOp }],
      isCopy: false,
      timestamp: 500,
    });
    state = pushBack.nextState;
    ledger.recordEvents(state, pushBack.events);
    const resBack = resolveTopOfStack(state);
    state = resBack.nextState;
    ledger.recordEvents(state, resBack.events);

    const entries = ledger.getEntries();
    expect(entries.length).toBeGreaterThan(5);

    // Every single entry must answer Who, What, When, Where, How, Why
    for (const entry of entries) {
      const p = entry.provenance;
      expect(p.who.actorId.length).toBeGreaterThan(0);
      expect(Array.isArray(p.who.targetIds)).toBe(true);
      expect(p.what.kind).toBe(entry.kind);
      expect(p.what.actionOrEvent.length).toBeGreaterThan(0);
      expect(p.what.summary.length).toBeGreaterThan(0);
      expect(p.when.seq).toBe(entry.seq);
      expect(p.when.turn).toBe(entry.turn);
      expect(p.when.step).toBe(entry.step);
      expect(p.how.mechanism.length).toBeGreaterThan(0);
      expect(p.why.ruleRef).toMatch(/^CR \d+/);
      expect(p.why.reason.length).toBeGreaterThan(0);
    }

    // Action provenance checks (CR 601 for CAST_SPELL)
    expect(castActionEntry.provenance.who.actorId).toBe('p1');
    expect(castActionEntry.provenance.what.cardName).toBe('Savannah Lions');
    expect(castActionEntry.provenance.where.fromZone).toBe(Zone.Hand);
    expect(castActionEntry.provenance.how.mechanism).toBe('ACTION:CAST_SPELL');
    expect(castActionEntry.provenance.why.ruleRef).toBe('CR 601');

    // Causal chaining: EVENT entries after CAST_SPELL trace back to castActionEntry.seq
    const castZoneEvt = entries.find(
      (e) => e.kind === 'EVENT' && e.event?.type === EventType.ZoneChanged && e.zoneChange?.toZone === Zone.Stack,
    );
    expect(castZoneEvt).toBeDefined();
    expect(castZoneEvt!.provenance.why.causedBySeq).toBe(castActionEntry.seq);
    expect(castZoneEvt!.provenance.where.fromZone).toBe(Zone.Hand);
    expect(castZoneEvt!.provenance.where.toZone).toBe(Zone.Stack);

    // Causal chaining: STACK_RESOLVE traces directly back to its matching STACK_PUSH seq
    const backPush = entries.find(
      (e) => e.kind === 'STACK_PUSH' && e.targetSelection?.stackItemId === 'stk_delver_back',
    );
    const backResolve = entries.find(
      (e) => e.kind === 'STACK_RESOLVE' && e.event?.stackItemId === 'stk_delver_back',
    );
    expect(backPush).toBeDefined();
    expect(backResolve).toBeDefined();
    expect(backResolve!.provenance.why.causedBySeq).toBe(backPush!.seq);
    expect(backResolve!.provenance.why.ruleRef).toBe('CR 608');
    expect(backResolve!.provenance.where.activeFace).toBe('BACK');
    expect(backResolve!.provenance.what.cardName).toBe('Insectile Aberration');

    // Human-readable 5W1H formatters produce Who/What/Where/How/Why lines
    const formattedLine = formatStepProvenance(backResolve!);
    expect(formattedLine).toContain('WHO=p1');
    expect(formattedLine).toContain('WHAT=STACK_ITEM_RESOLVED(Insectile Aberration)');
    expect(formattedLine).toContain('face=BACK');
    expect(formattedLine).toContain('HOW=STACK_RESOLUTION');
    expect(formattedLine).toContain(`WHY=CR 608 (causedBy=seq#${backPush!.seq})`);

    const windowText = explainLedgerWindow(entries.slice(0, 4));
    expect(windowText.split('\n')).toHaveLength(4);
  });

  it('parses --semantic-judge CLI flags in autoLoop and cli', () => {
    const autoArgs = parseAutoLoopCliArgs([
      '--format=modern',
      '--games=5',
      '--semantic-judge',
      '--semantic-judge-model=qwen2.5-coder:7b',
      '--semantic-judge-endpoint=http://127.0.0.1:11434/api/generate',
    ]);
    expect(autoArgs.semanticJudge).toBe(true);
    expect(autoArgs.semanticJudgeModel).toBe('qwen2.5-coder:7b');
    expect(autoArgs.semanticJudgeEndpoint).toBe('http://127.0.0.1:11434/api/generate');

    const cliArgs = parseAuditorCliArgs(['--format=modern', '--semantic-judge']);
    expect(cliArgs.semanticJudge).toBe(true);
  });

  it('hydrates Scryfall card JSON (including DFCs and replacement cards) instead of vanilla placeholders', () => {
    const mappedDoubling = mapScryfallCardToDeckEntry({
      name: 'Doubling Season',
      mana_cost: '{4}{G}',
      cmc: 5,
      type_line: 'Enchantment',
      oracle_text:
        'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
      colors: ['G'],
      color_identity: ['G'],
    });
    expect(mappedDoubling.base.cardTypes).toEqual([CardType.Enchantment]);
    expect(mappedDoubling.base.manaValue).toBe(5);
    expect(mappedDoubling.base.oracleText).toContain('twice that many');

    const mappedDfc = mapScryfallCardToDeckEntry({
      name: 'Delver of Secrets // Insectile Aberration',
      cmc: 1,
      color_identity: ['U'],
      keywords: ['Flying', 'Transform'],
      card_faces: [
        {
          name: 'Delver of Secrets',
          mana_cost: '{U}',
          type_line: 'Creature — Human Wizard',
          oracle_text: 'At the beginning of your upkeep, look at the top card of your library.',
          power: '1',
          toughness: '1',
          colors: ['U'],
        },
        {
          name: 'Insectile Aberration',
          mana_cost: '',
          type_line: 'Creature — Human Insect',
          oracle_text: 'Flying',
          power: '3',
          toughness: '2',
          colors: ['U'],
        },
      ],
    });
    expect(mappedDfc.base.name).toBe('Delver of Secrets');
    expect(mappedDfc.backFace?.name).toBe('Insectile Aberration');
    expect(mappedDfc.backFace?.power).toBe(3);

    // Verify loadDecksFromFile hydrates real Scryfall text when local cache exists
    const chaosPath = path.join('tests', 'sim', '.cache', 'chaos-decks', 'replacement-effects-60.txt');
    if (fs.existsSync(chaosPath) && fs.existsSync(path.join('tests', 'sim', '.cache', 'oracle-cards.jsonl.gz'))) {
      const decks = loadDecksFromFile(chaosPath, 'modern');
      const doublingEntry = decks[0]?.library.find((c) => c.base.name === 'Doubling Season');
      expect(doublingEntry).toBeDefined();
      expect(doublingEntry?.base.cardTypes).toEqual([CardType.Enchantment]);
      expect(doublingEntry?.base.oracleText).toContain('twice that many');
    }
  });

  it('prevents semantic-judge event false positives on wrong step, 0 attackers, self-ETB, and non-matching events while still catching genuine misses', () => {
    const emptyDiff = {
      players: {},
      zoneTransitions: [],
      battlefieldAdded: [],
      battlefieldRemoved: [],
      transformedObjects: [],
      counterDeltas: [],
      damageDealt: [],
      tokensCreated: [],
      triggersQueued: [],
      triggersPushed: [],
      delayedTriggersCreated: [],
      librarySearches: [],
      continuousEffectsAdded: 0,
      pendingChoiceBefore: 'none',
      pendingChoiceAfter: 'none',
      eventTypes: [],
    };
    const ocelotCard = {
      objectId: 'obj_ocelot',
      cardDefId: 'def_ocelot',
      cardName: 'Ocelot Pride',
      activeFaceName: 'Ocelot Pride',
      faceKey: 'FRONT' as const,
      controllerId: 'p1',
      oracleText:
        'First strike, lifelink. At the beginning of your end step, if you gained life this turn, create a 1/1 white Cat creature token.',
      subtypes: ['Cat'],
      isTransformed: false,
      hasBackFace: false,
    };
    const guideCard = {
      objectId: 'obj_guide',
      cardDefId: 'def_guide',
      cardName: 'Guide of Souls',
      activeFaceName: 'Guide of Souls',
      faceKey: 'FRONT' as const,
      controllerId: 'p1',
      oracleText:
        'Whenever another creature you control enters, you gain 1 life and get {E}. Whenever you attack, you may pay {E}{E}{E}. When you do, put two +1/+1 counters on target attacking creature.',
      subtypes: ['Human', 'Cleric'],
      isTransformed: false,
      hasBackFace: false,
    };

    const seenPrompts: string[] = [];
    const spyTransport = (req: OllamaGenerateRequest) => {
      seenPrompts.push(req.prompt);
      return JSON.stringify({
        response: JSON.stringify({
          status: 'MISSING_TRIGGER',
          missingEffect: 'test miss',
          confidence: 0.95,
        }),
      });
    };
    const localCache = new Map<string, SemanticJudgeVerdict>();

    // 1. Ocelot Pride on BEGINNING_OF_COMBAT -> MUST NOT query Ollama
    const f1 = judgeEventTriggers(
      {
        eventType: 'STEP_CHANGED',
        eventSummary: 'STEP_CHANGED',
        activePlayerId: 'p1',
        lifeGainedThisTurnByPlayer: { p1: 2 },
        turn: 3,
        step: 'BEGINNING_OF_COMBAT',
        seq: 10,
        seed: 1,
        diff: emptyDiff,
      },
      [ocelotCard],
      { cache: localCache, persistToDisk: false, transport: spyTransport },
    );
    expect(f1).toHaveLength(0);
    expect(seenPrompts).toHaveLength(0);

    // 2. Guide of Souls on 0 attackers, self-ETB, and COUNTER_ADDED -> MUST NOT query Ollama
    const f2 = judgeEventTriggers(
      {
        eventType: 'ATTACKERS_DECLARED',
        eventSummary: 'ATTACKERS_DECLARED (0 attacker(s))',
        activePlayerId: 'p1',
        eventPlayerId: 'p1',
        attackerCount: 0,
        attackers: [],
        turn: 3,
        step: 'DECLARE_ATTACKERS',
        seq: 11,
        seed: 1,
        diff: emptyDiff,
      },
      [guideCard],
      { cache: localCache, persistToDisk: false, transport: spyTransport },
    );
    const f3 = judgeEventTriggers(
      {
        eventType: 'ENTERS_BATTLEFIELD',
        eventSummary: 'ENTERS_BATTLEFIELD',
        activePlayerId: 'p1',
        eventObjectId: 'obj_guide',
        eventObjectName: 'Guide of Souls',
        eventObjectControllerId: 'p1',
        turn: 3,
        step: 'MAIN_1',
        seq: 12,
        seed: 1,
        diff: emptyDiff,
      },
      [guideCard],
      { cache: localCache, persistToDisk: false, transport: spyTransport },
    );
    const f4 = judgeEventTriggers(
      {
        eventType: 'COUNTER_ADDED',
        eventSummary: 'COUNTER_ADDED',
        activePlayerId: 'p1',
        turn: 3,
        step: 'MAIN_1',
        seq: 13,
        seed: 1,
        diff: emptyDiff,
      },
      [guideCard],
      { cache: localCache, persistToDisk: false, transport: spyTransport },
    );
    expect(f2).toHaveLength(0);
    expect(f3).toHaveLength(0);
    expect(f4).toHaveLength(0);
    expect(seenPrompts).toHaveLength(0);

    // 3. Genuine END_STEP on controller's turn when life was gained -> MUST query Ollama with full context!
    const f5 = judgeEventTriggers(
      {
        eventType: 'STEP_CHANGED',
        eventSummary: 'STEP_CHANGED',
        activePlayerId: 'p1',
        lifeGainedThisTurnByPlayer: { p1: 2 },
        turn: 3,
        step: 'END_STEP',
        seq: 14,
        seed: 1,
        diff: emptyDiff,
      },
      [ocelotCard],
      { cache: localCache, persistToDisk: false, transport: spyTransport },
    );
    expect(f5).toHaveLength(1);
    expect(seenPrompts).toHaveLength(1);
    expect(seenPrompts[0]).toContain('isWatcherControllersTurn=true');
    expect(seenPrompts[0]).toContain('watcherControllerLifeGainedThisTurn=2');
  });

  it('supports compact search-and-replace edits in parseOllamaPatches without full-file truncation', () => {
    const fakeFiles: Record<string, string> = {
      'src/engine/stack.ts': 'const x = 1;\nconst y = 2;\nexport { x, y };\n',
    };
    const patches = parseOllamaPatches(
      JSON.stringify({
        edits: [
          {
            filePath: 'src/engine/stack.ts',
            search: 'const y = 2;',
            replace: 'const y = 42;',
          },
        ],
      }),
      (p) => fakeFiles[p]!,
    );
    expect(patches).toHaveLength(1);
    expect(patches[0]?.content).toBe('const x = 1;\nconst y = 42;\nexport { x, y };\n');
  });

  it('enforces CR 714.3b Saga controller MAIN_1, self-only ETB, creature-only ETB, CR 608.2d optional energy, and canonical semantic dedup', () => {
    const emptyDiff = {
      players: {},
      zoneTransitions: [],
      battlefieldAdded: [],
      battlefieldRemoved: [],
      transformedObjects: [],
      counterDeltas: [],
      damageDealt: [],
      tokensCreated: [],
      triggersQueued: [],
      triggersPushed: [],
      delayedTriggersCreated: [],
      librarySearches: [],
      continuousEffectsAdded: 0,
      pendingChoiceBefore: 'none',
      pendingChoiceAfter: 'none',
      eventTypes: [],
    };
    const seenPrompts: string[] = [];
    const spyTransport = (req: OllamaGenerateRequest) => {
      seenPrompts.push(req.prompt);
      return JSON.stringify({
        response: JSON.stringify({
          reasoning: 'test',
          status: 'MISSING_TRIGGER',
          missingEffect: 'test miss',
          confidence: 0.95,
        }),
      });
    };
    const localCache = new Map<string, SemanticJudgeVerdict>();

    const sagaCard = {
      objectId: 'obj_saga',
      cardDefId: 'def_saga',
      cardName: 'Nightmares and Daydreams',
      activeFaceName: 'Nightmares and Daydreams',
      faceKey: 'FRONT' as const,
      controllerId: 'p1',
      oracleText: '(As this Saga enters and after your draw step, add a lore counter.)\nI — Draw a card.',
      subtypes: ['Saga'],
      isTransformed: false,
      hasBackFace: false,
    };
    const trackerCard = {
      objectId: 'obj_tracker',
      cardDefId: 'def_tracker',
      cardName: 'Topography Tracker',
      activeFaceName: 'Topography Tracker',
      faceKey: 'FRONT' as const,
      controllerId: 'p1',
      oracleText: 'When this creature enters, create a Map token.',
      subtypes: ['Merfolk', 'Scout'],
      isTransformed: false,
      hasBackFace: false,
    };
    const guideCard = {
      objectId: 'obj_guide',
      cardDefId: 'def_guide',
      cardName: 'Guide of Souls',
      activeFaceName: 'Guide of Souls',
      faceKey: 'FRONT' as const,
      controllerId: 'p1',
      oracleText: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
      subtypes: ['Human', 'Cleric'],
      isTransformed: false,
      hasBackFace: false,
    };

    // 1. Opponent's MAIN_1 MUST NOT query Saga (CR 714.3b)
    expect(
      judgeEventTriggers(
        {
          eventType: 'STEP_CHANGED',
          eventSummary: 'STEP_CHANGED',
          activePlayerId: 'p2',
          turn: 4,
          step: 'MAIN_1',
          seq: 1,
          seed: 1,
          diff: emptyDiff,
        },
        [sagaCard],
        { cache: localCache, persistToDisk: false, transport: spyTransport },
      ),
    ).toHaveLength(0);

    // 2. Different creature entering MUST NOT query self-only ETB (Topography Tracker)
    expect(
      judgeEventTriggers(
        {
          eventType: 'ENTERS_BATTLEFIELD',
          eventSummary: 'ENTERS_BATTLEFIELD',
          activePlayerId: 'p1',
          eventObjectId: 'obj_other_bear',
          eventObjectName: 'Stalwart Bear',
          eventObjectControllerId: 'p1',
          eventObjectTypes: ['CREATURE'],
          turn: 4,
          step: 'MAIN_1',
          seq: 2,
          seed: 1,
          diff: emptyDiff,
        },
        [trackerCard],
        { cache: localCache, persistToDisk: false, transport: spyTransport },
      ),
    ).toHaveLength(0);

    // 3. Land (Plains) entering MUST NOT query creature-only ETB (Guide of Souls)
    expect(
      judgeEventTriggers(
        {
          eventType: 'ENTERS_BATTLEFIELD',
          eventSummary: 'ENTERS_BATTLEFIELD',
          activePlayerId: 'p1',
          eventObjectId: 'obj_plains',
          eventObjectName: 'Plains',
          eventObjectControllerId: 'p1',
          eventObjectTypes: ['LAND'],
          turn: 4,
          step: 'MAIN_1',
          seq: 3,
          seed: 1,
          diff: emptyDiff,
        },
        [guideCard],
        { cache: localCache, persistToDisk: false, transport: spyTransport },
      ),
    ).toHaveLength(0);

    // 4. Optional {E}{E}{E} trigger when controllerEnergyBefore < 3 returns OK deterministically (0 Ollama calls!)
    const optRes = judgeResolution(
      {
        cardDefId: 'def_guide',
        cardName: 'Guide of Souls',
        abilityOrFaceKey: 'FRONT:guide_attack_trigger',
        kind: 'TRIGGERED_ABILITY',
        oracleText: 'Whenever you attack, you may pay {E}{E}{E}. When you do, put two +1/+1 counters.',
        eventType: 'STACK_RESOLVE',
        controllerId: 'p1',
        controllerEnergyBefore: 2,
        controllerEnergyAfter: 2,
        optional: true,
        delta: {
          lifeDelta: 0,
          energyDelta: 0,
          zoneChanges: 0,
          countersDelta: 0,
          damageDealt: 0,
          tokensCreated: 0,
          cardsDrawn: 0,
          continuousEffectsAdded: 0,
          pendingChoiceKind: 'none',
        },
        turn: 4,
        step: 'DECLARE_ATTACKERS',
        seq: 4,
        seed: 1,
      },
      { cache: localCache, persistToDisk: false, transport: spyTransport },
    );
    expect(optRes.verdict.status).toBe('OK');
    expect(seenPrompts).toHaveLength(0);

    // 5. Canonical semantic dedup collapses distinct LLM prose phrasings into 1 signature
    const sigA = canonicalizeViolationSignature({
      checkName: 'clause-contract',
      cardNameOrRule: 'Phelia, Exuberant Shepherd (semantic-judge :: WRONG_STATE)',
      summary: 'Delayed trigger',
      seed: 1,
      seq: 10,
      turn: 3,
      step: TurnStep.DeclareAttackers,
      expected: 'a',
      actual: 'b',
      details: { abilityKey: 'FRONT:delayed_trg_3' },
    });
    const sigB = canonicalizeViolationSignature({
      checkName: 'clause-contract',
      cardNameOrRule: 'Phelia, Exuberant Shepherd (semantic-judge :: WRONG_STATE)',
      summary: 'put a +1/+1 counter on Phelia, Exuberant Shepherd',
      seed: 2,
      seq: 40,
      turn: 7,
      step: TurnStep.EndStep,
      expected: 'a',
      actual: 'b',
      details: { abilityKey: 'FRONT:delayed_trg_19' },
    });
    expect(sigA).toBe(sigB);
    expect(sigA).toBe(
      'clause-contract :: Phelia, Exuberant Shepherd (semantic-judge :: WRONG_STATE) :: FRONT:delayed_trigger',
    );
  });

  it('Auditor v5: normalizes reflexive_trg_<N> -> reflexive_trg in cache keys, drops empty-missingEffect WRONG_STATE on legal diffs, and allows CR 603.12 reflexive, CR 603.7 delayed, and SHUFFLED fail-to-find', () => {
    expect(SEMANTIC_CACHE_VERSION).toBe('v5');
    expect(normalizeAbilityOrFaceKey('FRONT:reflexive_trg_12')).toBe('FRONT:reflexive_trg');
    expect(normalizeAbilityOrFaceKey('FRONT:reflexive_trg_99')).toBe('FRONT:reflexive_trg');

    const k1 = makeSemanticCacheKey({
      cardDefId: 'Guide of Souls',
      abilityOrFaceKey: 'FRONT:reflexive_trg_12',
      oracleTextHash: 'abc123',
      eventType: 'STACK_RESOLVE',
      deltaFingerprint: 'fp1',
    });
    const k2 = makeSemanticCacheKey({
      cardDefId: 'Guide of Souls',
      abilityOrFaceKey: 'FRONT:reflexive_trg_45',
      oracleTextHash: 'abc123',
      eventType: 'STACK_RESOLVE',
      deltaFingerprint: 'fp1',
    });
    expect(k1).toBe(k2);
    expect(k1).toContain('v5::guide_of_souls::FRONT:reflexive_trg::');

    const baseDiff = {
      players: {
        p1: {
          lifeDelta: 0,
          energyDelta: 0,
          poisonDelta: 0,
          handSizeDelta: 0,
          graveyardSizeDelta: 0,
          librarySizeDelta: 0,
        },
      },
      zoneTransitions: [] as readonly {
        readonly cardName: string;
        readonly fromZone: string;
        readonly toZone: string;
        readonly ownerId?: string;
        readonly controllerId?: string;
      }[],
      battlefieldAdded: [] as readonly string[],
      battlefieldRemoved: [] as readonly string[],
      transformedObjects: [] as readonly {
        readonly name: string;
        readonly activeFaceName: string;
        readonly isTransformed: boolean;
      }[],
      counterDeltas: [] as readonly {
        readonly target: string;
        readonly counterType: string;
        readonly delta: number;
      }[],
      damageDealt: [] as readonly { readonly target: string; readonly amount: number }[],
      tokensCreated: [] as readonly string[],
      triggersQueued: [] as readonly {
        readonly sourceName: string;
        readonly abilityId?: string;
        readonly reflexive?: boolean;
        readonly delayed?: boolean;
      }[],
      triggersPushed: [] as readonly { readonly sourceName: string; readonly abilityId?: string }[],
      delayedTriggersCreated: [] as readonly string[],
      librarySearches: [] as readonly { readonly lookedAtCount?: number }[],
      continuousEffectsAdded: 0,
      pendingChoiceBefore: 'none',
      pendingChoiceAfter: 'none',
      eventTypes: [] as readonly string[],
    };
    const zeroDelta = {
      lifeDelta: 0,
      energyDelta: 0,
      zoneChanges: 0,
      countersDelta: 0,
      damageDealt: 0,
      tokensCreated: 0,
      cardsDrawn: 0,
      continuousEffectsAdded: 0,
      pendingChoiceKind: 'none',
    };

    let ollamaCalls = 0;
    const emptyWrongStateTransport = (_req: OllamaGenerateRequest) => {
      ollamaCalls += 1;
      return JSON.stringify({
        response: JSON.stringify({
          reasoning: 'Legal deltas observed.',
          status: 'WRONG_STATE',
          missingEffect: '',
          confidence: 0.9,
        }),
      });
    };
    const localCache = new Map<string, SemanticJudgeVerdict>();

    // 1. Empty missingEffect WRONG_STATE dropped to OK when stateDiff has legal life+energy deltas
    const droppedWrong = judgeResolution(
      {
        cardDefId: 'guide',
        cardName: 'Guide of Souls',
        abilityOrFaceKey: 'FRONT:guide_etb_energy',
        kind: 'TRIGGERED_ABILITY',
        oracleText: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
        eventType: 'STACK_RESOLVE',
        diff: {
          ...baseDiff,
          players: {
            p1: {
              lifeDelta: 1,
              energyDelta: 1,
              poisonDelta: 0,
              handSizeDelta: 0,
              graveyardSizeDelta: 0,
              librarySizeDelta: 0,
            },
          },
          counterDeltas: [{ target: 'p1', counterType: 'ENERGY', delta: 1 }],
          eventTypes: ['LIFE_CHANGED', 'COUNTER_ADDED', 'STACK_ITEM_RESOLVED'],
        },
        delta: { ...zeroDelta, lifeDelta: 1, energyDelta: 1, countersDelta: 1 },
        turn: 2,
        step: 'MAIN_1',
        seq: 10,
        seed: 1,
      },
      { cache: localCache, persistToDisk: false, transport: emptyWrongStateTransport },
    );
    expect(droppedWrong.verdict.status).toBe('OK');
    expect(ollamaCalls).toBe(1);

    // 2. Legal CR 603.12 reflexive trigger queueing -> deterministic OK (0 extra Ollama calls)
    const reflexiveQueued = judgeResolution(
      {
        cardDefId: 'guide',
        cardName: 'Guide of Souls',
        abilityOrFaceKey: 'FRONT:guide_attack_trigger',
        kind: 'TRIGGERED_ABILITY',
        oracleText:
          'Whenever you attack, you may pay {E}{E}{E}. When you do, put two +1/+1 counters and a flying counter on target attacking creature.',
        eventType: 'STACK_RESOLVE',
        diff: {
          ...baseDiff,
          counterDeltas: [{ target: 'p1', counterType: 'ENERGY', delta: -3 }],
          triggersQueued: [{ sourceName: 'Guide of Souls', reflexive: true }],
          eventTypes: ['COUNTER_REMOVED', 'TRIGGER_QUEUED', 'STACK_ITEM_RESOLVED'],
        },
        delta: { ...zeroDelta, energyDelta: -3, triggersQueued: 1 },
        turn: 3,
        step: 'DECLARE_ATTACKERS',
        seq: 20,
        seed: 1,
      },
      { cache: localCache, persistToDisk: false, transport: emptyWrongStateTransport },
    );
    expect(reflexiveQueued.verdict.status).toBe('OK');

    // 3. Legal CR 603.7 delayed-trigger creation (Phelia exile + next end step return) -> deterministic OK
    const delayedCreated = judgeResolution(
      {
        cardDefId: 'phelia',
        cardName: 'Phelia, Exuberant Shepherd',
        abilityOrFaceKey: 'FRONT:phelia_attack_trigger',
        kind: 'TRIGGERED_ABILITY',
        oracleText:
          "Whenever Phelia attacks, exile up to one other target nonland permanent. At the beginning of the next end step, return that card to the battlefield under its owner's control.",
        eventType: 'STACK_RESOLVE',
        diff: {
          ...baseDiff,
          zoneTransitions: [{ cardName: 'Savannah Lions', fromZone: 'BATTLEFIELD', toZone: 'EXILE' }],
          delayedTriggersCreated: ["At the beginning of the next end step, return that card..."],
          eventTypes: ['ZONE_CHANGED', 'STACK_ITEM_RESOLVED'],
        },
        delta: { ...zeroDelta, zoneChanges: 1, delayedTriggersCreated: 1 },
        turn: 4,
        step: 'DECLARE_ATTACKERS',
        seq: 30,
        seed: 1,
      },
      { cache: localCache, persistToDisk: false, transport: emptyWrongStateTransport },
    );
    expect(delayedCreated.verdict.status).toBe('OK');

    // 4. Legal CR 701.19b SHUFFLED fail-to-find outcome (e.g. Citanul Flute) -> deterministic OK
    const failToFind = judgeResolution(
      {
        cardDefId: 'flute',
        cardName: 'Citanul Flute',
        abilityOrFaceKey: 'FRONT:ab_0_act',
        kind: 'ACTIVATED_ABILITY',
        oracleText:
          '{X}, {T}: Search your library for a creature card with mana value X or less, reveal it, put it into your hand, then shuffle.',
        eventType: 'STACK_RESOLVE',
        diff: {
          ...baseDiff,
          libraryShuffled: true,
          eventTypes: ['SHUFFLED', 'STACK_ITEM_RESOLVED'],
        },
        delta: { ...zeroDelta, libraryShuffled: true },
        turn: 5,
        step: 'MAIN_1',
        seq: 40,
        seed: 1,
      },
      { cache: localCache, persistToDisk: false, transport: emptyWrongStateTransport },
    );
    expect(failToFind.verdict.status).toBe('OK');
    expect(ollamaCalls).toBe(1);
  });
});
