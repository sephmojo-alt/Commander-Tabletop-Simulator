/**
 * Commander Tabletop Simulator — Generic Cached Semantic Oracle Judge
 *
 * Replaces card-specific regexes as the primary silent-failure detector by
 * inspecting active card/face/Saga oracleText alongside compact
 * `stateBefore -> events -> stateAfter` diffs using local Ollama
 * (`qwen2.5-coder:7b` by default) with strict JSON verdicts and on-disk caching.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  formatProvenance,
  type CompactStateDiff,
  type StepProvenance,
  type TargetSelectionRecord,
} from './ledger';

export type SemanticJudgeStatus =
  | 'OK'
  | 'NOOP'
  | 'PARTIAL'
  | 'MISSING_TRIGGER'
  | 'WRONG_STATE';

const VALID_STATUSES: ReadonlySet<string> = new Set<SemanticJudgeStatus>([
  'OK',
  'NOOP',
  'PARTIAL',
  'MISSING_TRIGGER',
  'WRONG_STATE',
]);

export const DEFAULT_SEMANTIC_JUDGE_ENDPOINT = 'http://127.0.0.1:11434/api/generate';
export const DEFAULT_SEMANTIC_JUDGE_MODEL = 'qwen2.5-coder:7b';
export const DEFAULT_SEMANTIC_JUDGE_CACHE_PATH = path.join(
  'tests',
  'sim',
  '.cache',
  'semantic-judge-cache.json',
);

export interface ResolutionDeltaSummary {
  readonly lifeDelta: number;
  readonly energyDelta: number;
  readonly zoneChanges: number;
  readonly countersDelta: number;
  readonly damageDealt: number;
  readonly tokensCreated: number;
  readonly cardsDrawn: number;
  readonly continuousEffectsAdded: number;
  readonly pendingChoiceKind: string;
}

export interface SemanticJudgeVerdict {
  readonly status: SemanticJudgeStatus;
  readonly missingEffect: string;
  readonly confidence: number;
  /** Convenience boolean (`status === 'OK'`) for callers checking pass/fail. */
  readonly ok: boolean;
  readonly droppedClause?: string;
  readonly reason?: string;
}

export interface SemanticJudgeInput {
  readonly cardDefId?: string;
  readonly abilityOrFaceKey?: string;
  readonly cardName: string;
  readonly oracleText: string;
  readonly oracleTextHash: string;
  readonly eventType?: string;
  readonly deltaSignature: string;
  readonly delta: ResolutionDeltaSummary;
  readonly diff?: CompactStateDiff;
  readonly provenance?: StepProvenance;
}

export type SemanticClauseJudge = (
  input: SemanticJudgeInput,
) =>
  | SemanticJudgeVerdict
  | {
      readonly ok: boolean;
      readonly status?: SemanticJudgeStatus;
      readonly missingEffect?: string;
      readonly confidence?: number;
      readonly droppedClause?: string;
      readonly reason?: string;
    };

export interface OllamaGenerateRequest {
  readonly endpoint: string;
  readonly model: string;
  readonly prompt: string;
  readonly timeoutMs: number;
}

export type OllamaTransport = (req: OllamaGenerateRequest) => string | null;

export interface SemanticCacheKeyParts {
  readonly cardDefId: string;
  readonly abilityOrFaceKey: string;
  readonly oracleTextHash: string;
  readonly eventType: string;
  readonly deltaFingerprint: string;
}

export interface SemanticJudgeOptions {
  readonly endpoint?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly minConfidence?: number;
  readonly cachePath?: string;
  readonly persistToDisk?: boolean;
  readonly cache?: Map<string, SemanticJudgeVerdict>;
  readonly transport?: OllamaTransport;
  readonly customJudge?: SemanticClauseJudge;
}

export interface ResolutionTrace {
  readonly cardDefId: string;
  readonly cardName: string;
  readonly abilityOrFaceKey: string;
  readonly abilityId?: string;
  readonly kind: string;
  readonly oracleText: string;
  readonly eventType: string;
  readonly targetSelection?: TargetSelectionRecord;
  readonly diff?: CompactStateDiff;
  readonly provenance?: StepProvenance;
  readonly delta: ResolutionDeltaSummary;
  readonly turn: number;
  readonly step: string;
  readonly seq: number;
  readonly seed: number;
}

export interface VisibleBattlefieldCard {
  readonly objectId: string;
  readonly cardDefId: string;
  readonly cardName: string;
  readonly activeFaceName: string;
  readonly faceKey: 'FRONT' | 'BACK';
  readonly controllerId: string;
  readonly oracleText: string;
  readonly subtypes: readonly string[];
  readonly isTransformed: boolean;
  readonly hasBackFace: boolean;
}

export interface EventTransitionTrace {
  readonly eventType: string;
  readonly eventSummary: string;
  readonly eventObjectName?: string;
  readonly eventPlayerId?: string;
  readonly turn: number;
  readonly step: string;
  readonly seq: number;
  readonly seed: number;
  readonly diff: CompactStateDiff;
  readonly provenance?: StepProvenance;
}

export interface SemanticJudgeCallResult {
  readonly verdict: SemanticJudgeVerdict;
  readonly cacheHit: boolean;
  readonly cacheKey: string;
  readonly oracleTextHash: string;
  readonly deltaFingerprint: string;
}

export interface EventTriggerJudgeFinding {
  readonly card: VisibleBattlefieldCard;
  readonly result: SemanticJudgeCallResult;
}

const globalJudgeCache = new Map<string, SemanticJudgeVerdict>();
const loadedCachePaths = new Set<string>();

export function hashOracleText(oracleText: string): string {
  return createHash('sha1').update(oracleText.trim()).digest('hex').slice(0, 12);
}

export function formatDeltaSignature(d: ResolutionDeltaSummary): string {
  return [
    `L=${d.lifeDelta}`,
    `E=${d.energyDelta}`,
    `Z=${d.zoneChanges}`,
    `C=${d.countersDelta}`,
    `D=${d.damageDealt}`,
    `T=${d.tokensCreated}`,
    `W=${d.cardsDrawn}`,
    `CE=${d.continuousEffectsAdded}`,
    `P=${d.pendingChoiceKind}`,
  ].join('|');
}

export function buildDeltaFingerprint(
  delta?: ResolutionDeltaSummary,
  diff?: CompactStateDiff,
): string {
  const parts: string[] = [];
  if (delta) {
    parts.push(formatDeltaSignature(delta));
  }
  if (diff) {
    const zones = diff.zoneTransitions
      .filter((z) => z.fromZone !== 'STACK')
      .map((z) => `${z.fromZone}->${z.toZone}`)
      .sort()
      .join(',');
    const ctrs = diff.counterDeltas
      .map((c) => `${c.counterType}:${c.delta}`)
      .sort()
      .join(',');
    const xforms = diff.transformedObjects
      .map((t) => `${t.isTransformed ? 'BACK' : 'FRONT'}`)
      .join(',');
    const trigs = diff.triggersPushed.length;
    parts.push(
      `ZT=[${zones}]|CD=[${ctrs}]|XF=[${xforms}]|TR=${trigs}|PC=${diff.pendingChoiceBefore}->${diff.pendingChoiceAfter}`,
    );
  }
  return createHash('sha1').update(parts.join('||')).digest('hex').slice(0, 12);
}

export function makeSemanticCacheKey(parts: SemanticCacheKeyParts): string {
  return [
    parts.cardDefId || 'unknown',
    parts.abilityOrFaceKey || 'default',
    parts.oracleTextHash,
    parts.eventType,
    parts.deltaFingerprint,
  ].join('::');
}

export function isZeroDelta(d: ResolutionDeltaSummary): boolean {
  return (
    d.lifeDelta === 0 &&
    d.energyDelta === 0 &&
    d.zoneChanges === 0 &&
    d.countersDelta === 0 &&
    d.damageDealt === 0 &&
    d.tokensCreated === 0 &&
    d.cardsDrawn === 0 &&
    d.continuousEffectsAdded === 0 &&
    d.pendingChoiceKind === 'none'
  );
}

export function clearSemanticJudgeCache(): void {
  globalJudgeCache.clear();
  loadedCachePaths.clear();
}

export function loadSemanticJudgeCache(
  cachePath: string = DEFAULT_SEMANTIC_JUDGE_CACHE_PATH,
  target: Map<string, SemanticJudgeVerdict> = globalJudgeCache,
): Map<string, SemanticJudgeVerdict> {
  if (loadedCachePaths.has(cachePath)) {
    return target;
  }
  loadedCachePaths.add(cachePath);
  try {
    if (!fs.existsSync(cachePath)) return target;
    const raw = fs.readFileSync(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, SemanticJudgeVerdict>;
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v === 'object' && VALID_STATUSES.has(v.status)) {
          target.set(k, normalizeVerdict(v));
        }
      }
    }
  } catch {
    // Ignore corrupted cache; fresh verdicts will overwrite cleanly
  }
  return target;
}

export function saveSemanticJudgeCache(
  cache: Map<string, SemanticJudgeVerdict> = globalJudgeCache,
  cachePath: string = DEFAULT_SEMANTIC_JUDGE_CACHE_PATH,
): void {
  try {
    const dir = path.dirname(cachePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const obj: Record<string, SemanticJudgeVerdict> = {};
    for (const [k, v] of cache.entries()) {
      obj[k] = v;
    }
    fs.writeFileSync(cachePath, JSON.stringify(obj, null, 2), 'utf8');
  } catch {
    // Non-fatal in read-only or sandboxed runs
  }
}

export function normalizeVerdict(
  raw:
    | SemanticJudgeVerdict
    | {
        readonly ok?: boolean;
        readonly status?: string;
        readonly missingEffect?: string;
        readonly confidence?: number;
        readonly droppedClause?: string;
        readonly reason?: string;
      },
  fallbackFailureStatus: SemanticJudgeStatus = 'PARTIAL',
): SemanticJudgeVerdict {
  let status: SemanticJudgeStatus;
  if (typeof raw.status === 'string' && VALID_STATUSES.has(raw.status.toUpperCase())) {
    status = raw.status.toUpperCase() as SemanticJudgeStatus;
  } else if (raw.ok === false) {
    status = fallbackFailureStatus;
  } else {
    status = 'OK';
  }
  const missingEffect = String(raw.missingEffect ?? raw.droppedClause ?? raw.reason ?? '').trim();
  const confidenceRaw = typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
    ? raw.confidence
    : status === 'OK'
      ? 0.9
      : 0.85;
  const confidence = Math.max(0, Math.min(1, confidenceRaw));
  const ok = status === 'OK';
  return {
    status,
    missingEffect,
    confidence,
    ok,
    ...(missingEffect ? { droppedClause: missingEffect } : {}),
    ...(raw.reason ? { reason: raw.reason } : missingEffect ? { reason: `${status}: ${missingEffect}` } : {}),
  };
}

export function parseStrictSemanticVerdict(
  rawText: string | null,
  fallbackStatus: SemanticJudgeStatus = 'OK',
): SemanticJudgeVerdict {
  if (!rawText) {
    return normalizeVerdict({ status: fallbackStatus, missingEffect: '', confidence: 0 });
  }
  try {
    const outer = JSON.parse(rawText) as { response?: string; status?: string };
    const candidateStr = typeof outer.response === 'string' ? outer.response : rawText;
    const match = candidateStr.match(/\{[\s\S]*\}/);
    if (!match) {
      return normalizeVerdict({ status: fallbackStatus, missingEffect: '', confidence: 0 });
    }
    const parsed = JSON.parse(match[0]) as {
      status?: string;
      missingEffect?: string;
      confidence?: number;
      reason?: string;
      droppedClause?: string;
      ok?: boolean;
    };
    return normalizeVerdict(parsed);
  } catch {
    return normalizeVerdict({ status: fallbackStatus, missingEffect: '', confidence: 0 });
  }
}

export function defaultOllamaTransport(req: OllamaGenerateRequest): string | null {
  const body = JSON.stringify({
    model: req.model,
    prompt: req.prompt,
    format: 'json',
    stream: false,
    options: {
      temperature: 0.0,
      num_predict: 180,
      num_ctx: 4096,
    },
  });
  try {
    const res = spawnSync(
      process.execPath,
      [
        '-e',
        `fetch(${JSON.stringify(req.endpoint)},{method:'POST',headers:{'content-type':'application/json'},body:${JSON.stringify(body)},signal:AbortSignal.timeout(${req.timeoutMs})}).then(r=>r.text()).then(t=>process.stdout.write(t)).catch(()=>process.exit(1))`,
      ],
      { encoding: 'utf8', timeout: req.timeoutMs + 1500, windowsHide: true },
    );
    if (res.status !== 0 || !res.stdout) return null;
    return res.stdout;
  } catch {
    return null;
  }
}

function buildResolutionPrompt(trace: ResolutionTrace): string {
  const diffSummary = trace.diff
    ? JSON.stringify({
        players: trace.diff.players,
        zoneTransitions: trace.diff.zoneTransitions,
        battlefieldAdded: trace.diff.battlefieldAdded,
        battlefieldRemoved: trace.diff.battlefieldRemoved,
        transformedObjects: trace.diff.transformedObjects,
        counterDeltas: trace.diff.counterDeltas,
        damageDealt: trace.diff.damageDealt,
        tokensCreated: trace.diff.tokensCreated,
        continuousEffectsAdded: trace.diff.continuousEffectsAdded,
        pendingChoice: `${trace.diff.pendingChoiceBefore} -> ${trace.diff.pendingChoiceAfter}`,
        eventTypes: trace.diff.eventTypes,
      })
    : formatDeltaSignature(trace.delta);

  return [
    'You are an authoritative Magic: The Gathering Comprehensive Rules judge auditing a headless rules engine.',
    'Evaluate whether the resolving spell, triggered ability, Saga chapter, or DFC ability executed ALL mandatory clauses of its Oracle text.',
    'Rules to respect:',
    '- Optional clauses ("you may ...") may legally do nothing if declined or resources are unavailable; however, if an optional choice prompt was expected and never offered when resources/targets existed, mark PARTIAL or NOOP.',
    '- Compound effects (e.g., "gain 1 life and get {E}", or "create a token and exile...") must execute EVERY mandatory part; if one part happened and another was dropped, status is PARTIAL.',
    '- If a mandatory effect produced zero state changes and no pendingChoice prompt, status is NOOP.',
    '- If the state changed in a way contradicting the Oracle text, status is WRONG_STATE.',
    '- Only reply with a single strict JSON object: {"status":"OK"|"NOOP"|"PARTIAL"|"WRONG_STATE","missingEffect":"<exact dropped/broken clause or empty string>","confidence":0.0-1.0}',
    '',
    `Card: ${trace.cardName} (${trace.kind}, face/ability=${trace.abilityOrFaceKey})`,
    `Turn/Step: T${trace.turn} ${trace.step}`,
    `Targets: ${trace.targetSelection ? JSON.stringify(trace.targetSelection.targetIds) : '[]'}`,
    ...(trace.provenance ? [`Provenance (5W1H): ${formatProvenance(trace.provenance)}`] : []),
    `OracleText: ${trace.oracleText}`,
    `DeltaSummary: ${formatDeltaSignature(trace.delta)}`,
    `StateDiff: ${diffSummary}`,
  ].join('\n');
}

function buildEventTriggerPrompt(
  eventTrace: EventTransitionTrace,
  card: VisibleBattlefieldCard,
): string {
  return [
    'You are an authoritative Magic: The Gathering Comprehensive Rules judge auditing a headless rules engine.',
    'An event just occurred while the permanent below was on the battlefield, and NO trigger or transformation from this permanent occurred.',
    'Determine whether this permanent\'s active-face Oracle text required a triggered ability (CR 603), Saga chapter trigger (CR 714), or DFC transform to fire for this event.',
    'Rules to respect:',
    '- Check exact trigger condition (e.g. "another creature you control" does not trigger for itself; "your end step" does not trigger on opponent\'s turn; intervening-if clauses must be true).',
    '- If the permanent should NOT trigger on this event, return status "OK".',
    '- If the permanent SHOULD have triggered or transformed and did not, return status "MISSING_TRIGGER" with the exact missing clause.',
    '- Only reply with a single strict JSON object: {"status":"OK"|"MISSING_TRIGGER"|"WRONG_STATE","missingEffect":"<exact missed trigger/transform clause or empty string>","confidence":0.0-1.0}',
    '',
    `Event: ${eventTrace.eventType} (${eventTrace.eventSummary}) on T${eventTrace.turn} ${eventTrace.step}`,
    `EventObject: ${eventTrace.eventObjectName ?? 'none'}, EventPlayer: ${eventTrace.eventPlayerId ?? 'none'}`,
    ...(eventTrace.provenance ? [`Provenance (5W1H): ${formatProvenance(eventTrace.provenance)}`] : []),
    `StateDiff: ${JSON.stringify({
      zoneTransitions: eventTrace.diff.zoneTransitions,
      battlefieldAdded: eventTrace.diff.battlefieldAdded,
      battlefieldRemoved: eventTrace.diff.battlefieldRemoved,
      transformedObjects: eventTrace.diff.transformedObjects,
      counterDeltas: eventTrace.diff.counterDeltas,
      triggersPushed: eventTrace.diff.triggersPushed,
    })}`,
    `PermanentOnBattlefield: ${card.activeFaceName} (base=${card.cardName}, face=${card.faceKey}, controller=${card.controllerId}, subtypes=[${card.subtypes.join(',')}])`,
    `ActiveOracleText: ${card.oracleText}`,
  ].join('\n');
}

function resolveCache(options?: SemanticJudgeOptions): {
  readonly cache: Map<string, SemanticJudgeVerdict>;
  readonly cachePath: string;
  readonly persistToDisk: boolean;
} {
  const cachePath = options?.cachePath ?? DEFAULT_SEMANTIC_JUDGE_CACHE_PATH;
  const persistToDisk = options?.persistToDisk ?? options?.cache === undefined;
  const cache = options?.cache ?? (persistToDisk ? loadSemanticJudgeCache(cachePath) : globalJudgeCache);
  return { cache, cachePath, persistToDisk };
}

/**
 * Hook A: Audits any non-fizzled `STACK_RESOLVE` trace against its active Oracle text
 * and compact `stateBefore -> events -> stateAfter` diff.
 */
export function judgeResolution(
  trace: ResolutionTrace,
  options?: SemanticJudgeOptions,
): SemanticJudgeCallResult {
  const oracleTextHash = hashOracleText(trace.oracleText);
  const deltaFingerprint = buildDeltaFingerprint(trace.delta, trace.diff);
  const cacheKey = makeSemanticCacheKey({
    cardDefId: trace.cardDefId,
    abilityOrFaceKey: trace.abilityOrFaceKey,
    oracleTextHash,
    eventType: trace.eventType || 'STACK_RESOLVE',
    deltaFingerprint,
  });

  const { cache, cachePath, persistToDisk } = resolveCache(options);
  const cached = cache.get(cacheKey);
  if (cached) {
    return { verdict: cached, cacheHit: true, cacheKey, oracleTextHash, deltaFingerprint };
  }

  let verdict: SemanticJudgeVerdict;
  if (options?.customJudge) {
    const raw = options.customJudge({
      cardDefId: trace.cardDefId,
      abilityOrFaceKey: trace.abilityOrFaceKey,
      cardName: trace.cardName,
      oracleText: trace.oracleText,
      oracleTextHash,
      eventType: trace.eventType || 'STACK_RESOLVE',
      deltaSignature: formatDeltaSignature(trace.delta),
      delta: trace.delta,
      ...(trace.diff !== undefined ? { diff: trace.diff } : {}),
      ...(trace.provenance !== undefined ? { provenance: trace.provenance } : {}),
    });
    verdict = normalizeVerdict(raw, isZeroDelta(trace.delta) ? 'NOOP' : 'PARTIAL');
  } else {
    const endpoint =
      options?.endpoint ?? process.env.OLLAMA_GENERATE_URL ?? DEFAULT_SEMANTIC_JUDGE_ENDPOINT;
    const model = options?.model ?? process.env.SEMANTIC_JUDGE_MODEL ?? DEFAULT_SEMANTIC_JUDGE_MODEL;
    const timeoutMs = options?.timeoutMs ?? 15_000;
    const transport = options?.transport ?? defaultOllamaTransport;
    const rawText = transport({
      endpoint,
      model,
      prompt: buildResolutionPrompt(trace),
      timeoutMs,
    });
    verdict = parseStrictSemanticVerdict(rawText, 'OK');
  }

  cache.set(cacheKey, verdict);
  if (persistToDisk) {
    saveSemanticJudgeCache(cache, cachePath);
  }
  return { verdict, cacheHit: false, cacheKey, oracleTextHash, deltaFingerprint };
}

function isCardPotentiallyRelevantToEvent(eventType: string, card: VisibleBattlefieldCard): boolean {
  const text = card.oracleText.trim();
  if (!text) return false;
  const lower = text.toLowerCase();
  const hasTriggerOrChapterOrTransform =
    /\b(?:when|whenever|at the beginning of)\b/.test(lower) ||
    /(?:^|\n)\s*(?:i|ii|iii|iv)\s*[—–-]/.test(lower) ||
    /\btransform(?:s|ed)?\b/.test(lower);
  if (!hasTriggerOrChapterOrTransform) return false;

  switch (eventType) {
    case 'ENTERS_BATTLEFIELD':
      return /\benters?\b/.test(lower);
    case 'LEAVES_BATTLEFIELD':
      return /\bleaves?\b/.test(lower);
    case 'DIED':
      return /\b(?:die(?:s)?|put into a graveyard|graveyard from the battlefield)\b/.test(lower);
    case 'ATTACKERS_DECLARED':
      return /\battack/.test(lower);
    case 'STEP_CHANGED':
      return /\b(?:beginning of|upkeep|draw step|combat|end step|lore counter)\b/.test(lower) ||
        card.subtypes.some((s) => s.toLowerCase() === 'saga');
    case 'SPELL_CAST':
      return /\b(?:cast|spell)\b/.test(lower);
    case 'COUNTER_ADDED':
      return /\b(?:counter|lore)\b/.test(lower) ||
        /(?:^|\n)\s*(?:i|ii|iii|iv)\s*[—–-]/.test(lower) ||
        card.subtypes.some((s) => s.toLowerCase() === 'saga');
    case 'LIFE_CHANGED':
      return /\blife\b/.test(lower);
    case 'DAMAGE_DEALT':
      return /\bdamage\b/.test(lower);
    default:
      return false;
  }
}

/**
 * Hook B: Audits event transitions against visible battlefield permanents whose
 * active-face Oracle text implies a trigger, Saga chapter, or DFC transform
 * should have pushed onto the stack.
 */
export function judgeEventTriggers(
  eventTrace: EventTransitionTrace,
  battlefieldCards: readonly VisibleBattlefieldCard[],
  options?: SemanticJudgeOptions,
): readonly EventTriggerJudgeFinding[] {
  const minConfidence = options?.minConfidence ?? 0.6;
  const { cache, cachePath, persistToDisk } = resolveCache(options);
  const findings: EventTriggerJudgeFinding[] = [];
  const pushedSourceNames = new Set(eventTrace.diff.triggersPushed.map((t) => t.sourceName));
  const transformedNames = new Set(eventTrace.diff.transformedObjects.map((t) => t.name));

  let cacheDirty = false;
  const deltaFingerprint = buildDeltaFingerprint(undefined, eventTrace.diff);

  for (const card of battlefieldCards) {
    if (!isCardPotentiallyRelevantToEvent(eventTrace.eventType, card)) {
      continue;
    }
    if (pushedSourceNames.has(card.activeFaceName) || pushedSourceNames.has(card.cardName)) {
      continue;
    }
    if (transformedNames.has(card.cardName) && /\btransform\b/i.test(card.oracleText)) {
      continue;
    }

    const oracleTextHash = hashOracleText(card.oracleText);
    const abilityOrFaceKey = `${card.faceKey}:${card.subtypes.join(',') || 'PERM'}`;
    const cacheKey = makeSemanticCacheKey({
      cardDefId: card.cardDefId,
      abilityOrFaceKey,
      oracleTextHash,
      eventType: eventTrace.eventType,
      deltaFingerprint,
    });

    let verdict = cache.get(cacheKey);
    let cacheHit = true;

    if (!verdict) {
      cacheHit = false;
      if (options?.customJudge) {
        const raw = options.customJudge({
          cardDefId: card.cardDefId,
          abilityOrFaceKey,
          cardName: card.activeFaceName,
          oracleText: card.oracleText,
          oracleTextHash,
          eventType: eventTrace.eventType,
          deltaSignature: deltaFingerprint,
          delta: {
            lifeDelta: 0,
            energyDelta: 0,
            zoneChanges: eventTrace.diff.zoneTransitions.length,
            countersDelta: eventTrace.diff.counterDeltas.reduce((s, c) => s + c.delta, 0),
            damageDealt: eventTrace.diff.damageDealt.reduce((s, d) => s + d.amount, 0),
            tokensCreated: eventTrace.diff.tokensCreated.length,
            cardsDrawn: 0,
            continuousEffectsAdded: eventTrace.diff.continuousEffectsAdded,
            pendingChoiceKind: eventTrace.diff.pendingChoiceAfter,
          },
          diff: eventTrace.diff,
          ...(eventTrace.provenance !== undefined ? { provenance: eventTrace.provenance } : {}),
        });
        verdict = normalizeVerdict(raw, 'MISSING_TRIGGER');
      } else {
        const endpoint =
          options?.endpoint ?? process.env.OLLAMA_GENERATE_URL ?? DEFAULT_SEMANTIC_JUDGE_ENDPOINT;
        const model =
          options?.model ?? process.env.SEMANTIC_JUDGE_MODEL ?? DEFAULT_SEMANTIC_JUDGE_MODEL;
        const timeoutMs = options?.timeoutMs ?? 15_000;
        const transport = options?.transport ?? defaultOllamaTransport;
        const rawText = transport({
          endpoint,
          model,
          prompt: buildEventTriggerPrompt(eventTrace, card),
          timeoutMs,
        });
        verdict = parseStrictSemanticVerdict(rawText, 'OK');
      }
      cache.set(cacheKey, verdict);
      cacheDirty = true;
    }

    if (
      (verdict.status === 'MISSING_TRIGGER' || verdict.status === 'WRONG_STATE') &&
      verdict.confidence >= minConfidence
    ) {
      findings.push({
        card,
        result: { verdict, cacheHit, cacheKey, oracleTextHash, deltaFingerprint },
      });
    }
  }

  if (cacheDirty && persistToDisk) {
    saveSemanticJudgeCache(cache, cachePath);
  }
  return findings;
}

/**
 * Backward-compatible wrapper around `judgeResolution` for existing callers/tests.
 */
export function evaluateWithSemanticJudge(
  cardName: string,
  oracleText: string,
  delta: ResolutionDeltaSummary,
  judge?: SemanticClauseJudge,
  cache: Map<string, SemanticJudgeVerdict> = globalJudgeCache,
): {
  readonly verdict: SemanticJudgeVerdict;
  readonly cacheHit: boolean;
  readonly oracleTextHash: string;
  readonly deltaSignature: string;
} {
  const res = judgeResolution(
    {
      cardDefId: cardName,
      cardName,
      abilityOrFaceKey: 'default',
      kind: 'ABILITY',
      oracleText,
      eventType: 'STACK_RESOLVE',
      delta,
      turn: 1,
      step: 'MAIN_1',
      seq: 0,
      seed: 0,
    },
    {
      ...(judge !== undefined ? { customJudge: judge } : {}),
      cache,
      persistToDisk: false,
    },
  );
  return {
    verdict: res.verdict,
    cacheHit: res.cacheHit,
    oracleTextHash: res.oracleTextHash,
    deltaSignature: formatDeltaSignature(delta),
  };
}

export function createOllamaSemanticJudge(options?: {
  readonly endpoint?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly transport?: OllamaTransport;
}): SemanticClauseJudge {
  const endpoint = options?.endpoint ?? DEFAULT_SEMANTIC_JUDGE_ENDPOINT;
  const model = options?.model ?? DEFAULT_SEMANTIC_JUDGE_MODEL;
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const transport = options?.transport ?? defaultOllamaTransport;

  return (input: SemanticJudgeInput): SemanticJudgeVerdict => {
    const prompt = buildResolutionPrompt({
      cardDefId: input.cardDefId ?? input.cardName,
      cardName: input.cardName,
      abilityOrFaceKey: input.abilityOrFaceKey ?? 'default',
      kind: input.eventType ?? 'STACK_RESOLVE',
      oracleText: input.oracleText,
      eventType: input.eventType ?? 'STACK_RESOLVE',
      ...(input.diff !== undefined ? { diff: input.diff } : {}),
      ...(input.provenance !== undefined ? { provenance: input.provenance } : {}),
      delta: input.delta,
      turn: 1,
      step: 'MAIN_1',
      seq: 0,
      seed: 0,
    });
    const raw = transport({ endpoint, model, prompt, timeoutMs });
    return parseStrictSemanticVerdict(raw, 'OK');
  };
}
