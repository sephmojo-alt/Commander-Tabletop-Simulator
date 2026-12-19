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
import { parseAutoLoopCliArgs } from './autoLoop';
import { parseAuditorCliArgs } from './cli';
import { createAuditLedger } from './ledger';
import { saveAuditFailureDump, type AuditFailureDump } from './report';
import { auditWithRulesOracle } from './rulesOracle';
import {
  clearSemanticJudgeCache,
  loadSemanticJudgeCache,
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
});
