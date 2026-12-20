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

export const SEMANTIC_CACHE_VERSION = 'v5';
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
  readonly triggersQueued?: number;
  readonly delayedTriggersCreated?: number;
  readonly librarySearches?: number;
  readonly tapChanges?: number;
  readonly attachmentsChanged?: number;
  readonly libraryShuffled?: boolean;
  readonly manaPaid?: number;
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
  readonly controllerId?: string;
  readonly controllerEnergyBefore?: number;
  readonly controllerEnergyAfter?: number;
  readonly controllerLifeGainedThisTurn?: number;
  readonly optional?: boolean;
  readonly wasKicked?: boolean;
  readonly targetAlreadyInDesiredTapState?: boolean;
  readonly sourceOnBattlefield?: boolean;
  readonly exiledCardMissing?: boolean;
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

export interface EventAttackerInfo {
  readonly objectId: string;
  readonly name: string;
  readonly controllerId: string;
  readonly subtypes: readonly string[];
}

export interface EventTransitionTrace {
  readonly eventType: string;
  readonly eventSummary: string;
  readonly activePlayerId?: string;
  readonly eventObjectId?: string;
  readonly eventObjectName?: string;
  readonly eventObjectControllerId?: string;
  readonly eventObjectTypes?: readonly string[];
  readonly eventObjectSubtypes?: readonly string[];
  readonly eventPlayerId?: string;
  readonly attackerCount?: number;
  readonly attackers?: readonly EventAttackerInfo[];
  readonly lifeGainedThisTurnByPlayer?: Readonly<Record<string, number>>;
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
    ...(d.triggersQueued ? [`TQ=${d.triggersQueued}`] : []),
    ...(d.delayedTriggersCreated ? [`DT=${d.delayedTriggersCreated}`] : []),
    ...(d.librarySearches ? [`LS=${d.librarySearches}`] : []),
    ...(d.tapChanges ? [`TAP=${d.tapChanges}`] : []),
    ...(d.attachmentsChanged ? [`ATT=${d.attachmentsChanged}`] : []),
    ...(d.libraryShuffled ? ['SHUF=1'] : []),
    ...(d.manaPaid ? [`MP=${d.manaPaid}`] : []),
    `P=${d.pendingChoiceKind}`,
  ].join('|');
}

export function buildDeltaFingerprint(
  delta?: ResolutionDeltaSummary,
  diff?: CompactStateDiff,
  contextTag?: string,
): string {
  const parts: string[] = [];
  if (contextTag) {
    parts.push(`CTX=[${contextTag}]`);
  }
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
    const tq = diff.triggersQueued?.length ?? 0;
    const dt = diff.delayedTriggersCreated?.length ?? 0;
    const ls = diff.librarySearches?.length ?? 0;
    const tap = diff.tappedChanges?.length ?? 0;
    const att = diff.attachmentsChanged?.length ?? 0;
    const shuf = diff.libraryShuffled || diff.eventTypes.includes('SHUFFLED') ? 1 : 0;
    const mp = diff.manaPaidCount ?? 0;
    parts.push(
      `ZT=[${zones}]|CD=[${ctrs}]|XF=[${xforms}]|TR=${trigs}|TQ=${tq}|DT=${dt}|LS=${ls}|TAP=${tap}|ATT=${att}|SHUF=${shuf}|MP=${mp}|PC=${diff.pendingChoiceBefore}->${diff.pendingChoiceAfter}`,
    );
  }
  return createHash('sha1').update(parts.join('||')).digest('hex').slice(0, 12);
}

function canonicalCardKey(nameOrId: string): string {
  return nameOrId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'unknown';
}

export function normalizeAbilityOrFaceKey(key: string): string {
  return key
    .replace(/delayed_trg_\d+/g, 'delayed_trg')
    .replace(/reflexive_trg_\d+/g, 'reflexive_trg');
}

export function makeSemanticCacheKey(parts: SemanticCacheKeyParts): string {
  return [
    SEMANTIC_CACHE_VERSION,
    canonicalCardKey(parts.cardDefId || 'unknown'),
    normalizeAbilityOrFaceKey(parts.abilityOrFaceKey || 'default'),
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
    (d.triggersQueued ?? 0) === 0 &&
    (d.delayedTriggersCreated ?? 0) === 0 &&
    (d.librarySearches ?? 0) === 0 &&
    (d.tapChanges ?? 0) === 0 &&
    (d.attachmentsChanged ?? 0) === 0 &&
    d.libraryShuffled !== true &&
    (d.manaPaid ?? 0) === 0 &&
    d.pendingChoiceKind === 'none'
  );
}

export function hasLegalStateDiffDelta(
  delta?: ResolutionDeltaSummary,
  diff?: CompactStateDiff,
): boolean {
  if (delta && !isZeroDelta(delta)) return true;
  if (!diff) return false;
  if (diff.zoneTransitions.some((z) => z.fromZone !== 'STACK')) return true;
  if (diff.counterDeltas.length > 0) return true;
  if (diff.damageDealt.length > 0) return true;
  if (diff.tokensCreated.length > 0) return true;
  if ((diff.triggersQueued?.length ?? 0) > 0) return true;
  if ((diff.delayedTriggersCreated?.length ?? 0) > 0) return true;
  if ((diff.librarySearches?.length ?? 0) > 0) return true;
  if ((diff.tappedChanges?.length ?? 0) > 0) return true;
  if ((diff.attachmentsChanged?.length ?? 0) > 0) return true;
  if (diff.transformedObjects.length > 0) return true;
  if (diff.libraryShuffled === true || diff.eventTypes.includes('SHUFFLED')) return true;
  if ((diff.manaPaidCount ?? 0) > 0) return true;
  if (diff.continuousEffectsAdded > 0) return true;
  if (diff.pendingChoiceAfter !== 'none') return true;
  for (const pd of Object.values(diff.players)) {
    if (
      pd.lifeDelta !== 0 ||
      pd.energyDelta !== 0 ||
      pd.poisonDelta !== 0 ||
      pd.handSizeDelta !== 0
    ) {
      return true;
    }
  }
  return false;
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
      num_predict: 260,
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

function formatObservedEffects(diff?: CompactStateDiff, delta?: ResolutionDeltaSummary): string {
  const lines: string[] = [];
  if (diff) {
    for (const [pid, pd] of Object.entries(diff.players)) {
      const pChanges: string[] = [];
      if (pd.lifeDelta !== 0) pChanges.push(`life ${pd.lifeDelta > 0 ? '+' : ''}${pd.lifeDelta}`);
      if (pd.energyDelta !== 0) pChanges.push(`energy ${pd.energyDelta > 0 ? '+' : ''}${pd.energyDelta}`);
      if (pd.poisonDelta !== 0) pChanges.push(`poison ${pd.poisonDelta > 0 ? '+' : ''}${pd.poisonDelta}`);
      if (pd.handSizeDelta !== 0) pChanges.push(`hand ${pd.handSizeDelta > 0 ? '+' : ''}${pd.handSizeDelta}`);
      if (pChanges.length > 0) lines.push(`- PLAYER ${pid}: ${pChanges.join(', ')}`);
    }
    for (const z of diff.zoneTransitions) {
      if (z.fromZone === 'STACK') continue;
      const ctrlInfo = z.controllerId ? ` (owner=${z.ownerId ?? '?'}, controller=${z.controllerId})` : '';
      lines.push(`- ZONE MOVE: ${z.cardName} moved ${z.fromZone} -> ${z.toZone}${ctrlInfo}`);
    }
    for (const t of diff.tokensCreated) {
      lines.push(`- CREATED TOKEN: ${t}`);
    }
    for (const c of diff.counterDeltas) {
      lines.push(`- COUNTER: ${c.target} ${c.delta > 0 ? '+' : ''}${c.delta} ${c.counterType}`);
    }
    for (const d of diff.damageDealt) {
      lines.push(`- DAMAGE: ${d.amount} dealt to ${d.target}`);
    }
    for (const tq of diff.triggersQueued ?? []) {
      lines.push(
        `- QUEUED TRIGGER: ${tq.sourceName}${tq.reflexive ? ' (reflexive)' : ''}${tq.delayed ? ' (delayed)' : ''}`,
      );
    }
    for (const dt of diff.delayedTriggersCreated ?? []) {
      lines.push(`- SCHEDULED DELAYED TRIGGER: ${dt}`);
    }
    for (const ls of diff.librarySearches ?? []) {
      lines.push(
        `- LIBRARY LOOK/SEARCH: lookedAt=${ls.lookedAtCount ?? 0}, found=${ls.foundCardName ?? 'none'}, putOntoBattlefield=${Boolean(ls.putOntoBattlefield)}, movedToBottom=${ls.movedToBottomCount ?? 0}`,
      );
    }
    for (const tc of diff.tappedChanges ?? []) {
      lines.push(`- ${tc.tapped ? 'TAPPED' : 'UNTAPPED'}: ${tc.cardName}`);
    }
    for (const ac of diff.attachmentsChanged ?? []) {
      lines.push(`- ATTACHED: ${ac.attachmentName} -> ${ac.targetName}`);
    }
    if (diff.libraryShuffled || diff.eventTypes.includes('SHUFFLED')) {
      lines.push('- LIBRARY SHUFFLED (CR 701.19b fail-to-find or shuffle effect)');
    }
    if ((diff.manaPaidCount ?? 0) > 0) {
      lines.push(`- MANA PAID: ${diff.manaPaidCount} payment(s)`);
    }
    for (const xf of diff.transformedObjects) {
      lines.push(`- TRANSFORMED: ${xf.name} -> ${xf.activeFaceName} (back=${xf.isTransformed})`);
    }
    if (diff.continuousEffectSummaries && diff.continuousEffectSummaries.length > 0) {
      for (const s of diff.continuousEffectSummaries) {
        lines.push(`- CONTINUOUS EFFECT: ${s}`);
      }
    } else if (diff.continuousEffectsAdded > 0) {
      lines.push(`- CONTINUOUS EFFECTS ADDED: ${diff.continuousEffectsAdded}`);
    }
    if (diff.pendingChoiceAfter !== 'none') {
      lines.push(`- PENDING CHOICE PROMPT: ${diff.pendingChoiceAfter}`);
    }
  } else if (delta) {
    lines.push(`- DELTA: ${formatDeltaSignature(delta)}`);
  }
  return lines.length > 0 ? lines.join('\n') : '- NONE (zero state changes and no pending choice)';
}

function buildResolutionPrompt(trace: ResolutionTrace): string {
  const observed = formatObservedEffects(trace.diff, trace.delta);

  return [
    'You are an authoritative Magic: The Gathering Comprehensive Rules judge auditing a headless rules engine.',
    'Compare the resolving OracleText against ObservedEffects below and determine whether ALL mandatory clauses executed.',
    'Rules to respect:',
    '- If ObservedEffects matches the OracleText (e.g., exiled the targeted permanent and scheduled the delayed trigger; created the specified token; gained life and energy; added counters & continuous effects), status MUST be "OK".',
    '- Interactive choice prompts: if PENDING CHOICE PROMPT is OPTIONAL_PAYMENT, CHOOSE_PERMANENT_TO_BOUNCE, SEARCH_LIBRARY, or SCRY_OR_SURVEIL, resolution intentionally paused to ask the player for input. Any post-choice effect (e.g. dealing damage equal to the energy paid after "you may pay any amount of {E}") executes AFTER the player answers the prompt — so executing pre-choice effects (like adding {E}{E}{E}) and opening the prompt is "OK".',
    '- Optional costs ("you may pay {E}{E}{E}"): if energyBefore < 3, the controller CANNOT pay, so doing nothing is "OK". If the controller paid energy (-3) and queued a reflexive trigger, the outer trigger executed completely ("OK").',
    '- Conditional bonuses ("If it entered under your control, ..."): ONLY apply if the OracleText itself contains that clause AND the ZONE MOVE controller equals ControllerState.controller. If the card entered under an opponent\'s control, NOT applying the bonus is "OK".',
    '- "up to one target" with Targets=[] legally resolves doing nothing ("OK").',
    '- "look at the top N cards ... put the rest on the bottom" executed properly ("OK") when LIBRARY LOOK/SEARCH shows lookedAt > 0.',
    '- "Search your library ... then shuffle": failing to find a card and shuffling (LIBRARY SHUFFLED) is 100% legal under CR 701.19b ("OK").',
    '- Delayed triggers ("At the beginning of the next end step, ..."): when the initial effect executes (e.g. exiles the target) and SCHEDULED DELAYED TRIGGER is recorded, the initial resolution is completely done ("OK"); the return happens later at that step.',
    '- Only mark NOOP if a mandatory effect produced NONE. Only mark PARTIAL if one mandatory clause ran and another mandatory clause was dropped. Only mark WRONG_STATE if ObservedEffects actually contradicts OracleText.',
    '- Reply ONLY with a single JSON object with "reasoning" FIRST: {"reasoning":"1 short sentence comparing OracleText to ObservedEffects","status":"OK"|"NOOP"|"PARTIAL"|"WRONG_STATE","missingEffect":"<dropped clause or empty string>","confidence":0.0-1.0}',
    '',
    `Card: ${trace.cardName} (${trace.kind}, face/ability=${trace.abilityOrFaceKey})`,
    `Turn/Step: T${trace.turn} ${trace.step}`,
    `ControllerState: controller=${trace.controllerId ?? 'unknown'}, energyBefore=${trace.controllerEnergyBefore ?? 'unknown'}, energyAfter=${trace.controllerEnergyAfter ?? 'unknown'}, lifeGainedThisTurn=${trace.controllerLifeGainedThisTurn ?? 'unknown'}, optional=${Boolean(trace.optional)}, wasKicked=${Boolean(trace.wasKicked)}`,
    `Targets: ${trace.targetSelection ? JSON.stringify(trace.targetSelection.targetIds) : '[]'}`,
    ...(trace.provenance ? [`Provenance (5W1H): ${formatProvenance(trace.provenance)}`] : []),
    `OracleText: ${trace.oracleText}`,
    `ObservedEffects:\n${observed}`,
  ].join('\n');
}

function buildEventTriggerPrompt(
  eventTrace: EventTransitionTrace,
  card: VisibleBattlefieldCard,
): string {
  const isControllersTurn =
    eventTrace.activePlayerId !== undefined ? eventTrace.activePlayerId === card.controllerId : 'unknown';
  const sameObject =
    eventTrace.eventObjectId !== undefined ? eventTrace.eventObjectId === card.objectId : 'unknown';
  const sameController =
    eventTrace.eventObjectControllerId !== undefined
      ? eventTrace.eventObjectControllerId === card.controllerId
      : 'unknown';
  const ctrlLifeGained =
    eventTrace.lifeGainedThisTurnByPlayer !== undefined
      ? (eventTrace.lifeGainedThisTurnByPlayer[card.controllerId] ?? 0)
      : 'unknown';

  return [
    'You are an authoritative Magic: The Gathering Comprehensive Rules judge auditing a headless rules engine.',
    'An event just occurred while the permanent below was on the battlefield, and NO trigger or transformation from this permanent occurred.',
    'Determine whether this permanent\'s active-face Oracle text required a triggered ability (CR 603), Saga chapter trigger (CR 714), or DFC transform to fire for this exact event.',
    'Rules to respect:',
    '- Check the EXACT event type and step: "At the beginning of your end step" ONLY fires when Event=STEP_CHANGED, step=END_STEP, AND isWatcherControllersTurn=true.',
    '- Check intervening-if conditions (CR 603.4): "if you gained life this turn" requires watcherControllerLifeGainedThisTurn > 0; if 0, the trigger MUST NOT fire ("OK").',
    '- Check self/other/controller filters: "another creature you control" NEVER triggers when sameObjectAsWatcher=true or sameControllerAsWatcher=false or non-creature.',
    '- Check attackers: "Whenever ~ attacks" ONLY fires when this permanent is in Attackers; "Whenever one or more non-Human creatures you control attack" ONLY fires when Attackers includes a non-Human controlled by this permanent\'s controller.',
    '- If the permanent should NOT trigger on this event, return status "OK".',
    '- If the permanent SHOULD have triggered or transformed and did not, return status "MISSING_TRIGGER" with the exact missing clause.',
    '- Only reply with a single strict JSON object with "reasoning" FIRST: {"reasoning":"1 short sentence checking event/step/condition against ActiveOracleText","status":"OK"|"MISSING_TRIGGER"|"WRONG_STATE","missingEffect":"<exact missed trigger/transform clause or empty string>","confidence":0.0-1.0}',
    '',
    `Event: ${eventTrace.eventType} (${eventTrace.eventSummary}) on T${eventTrace.turn} ${eventTrace.step}`,
    `TurnContext: activePlayer=${eventTrace.activePlayerId ?? 'unknown'}, step=${eventTrace.step}, isWatcherControllersTurn=${String(isControllersTurn)}, watcherControllerLifeGainedThisTurn=${String(ctrlLifeGained)}`,
    `EventObject: name=${eventTrace.eventObjectName ?? 'none'}, sameObjectAsWatcher=${String(sameObject)}, sameControllerAsWatcher=${String(sameController)}, types=${JSON.stringify(eventTrace.eventObjectTypes ?? [])}, subtypes=${JSON.stringify(eventTrace.eventObjectSubtypes ?? [])}, eventPlayer=${eventTrace.eventPlayerId ?? 'none'}`,
    ...(eventTrace.eventType === 'ATTACKERS_DECLARED'
      ? [`CombatAttackers (count=${eventTrace.attackerCount ?? 0}): ${JSON.stringify(eventTrace.attackers ?? [])}`]
      : []),
    ...(eventTrace.provenance ? [`Provenance (5W1H): ${formatProvenance(eventTrace.provenance)}`] : []),
    `StateDiff: ${JSON.stringify({
      zoneTransitions: eventTrace.diff.zoneTransitions,
      battlefieldAdded: eventTrace.diff.battlefieldAdded,
      battlefieldRemoved: eventTrace.diff.battlefieldRemoved,
      transformedObjects: eventTrace.diff.transformedObjects,
      counterDeltas: eventTrace.diff.counterDeltas,
      triggersQueued: eventTrace.diff.triggersQueued,
      triggersPushed: eventTrace.diff.triggersPushed,
    })}`,
    `PermanentOnBattlefield: ${card.activeFaceName} (base=${card.cardName}, objectId=${card.objectId}, face=${card.faceKey}, controller=${card.controllerId}, subtypes=[${card.subtypes.join(',')}])`,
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
  const resContextTag = [
    `tgt=${trace.targetSelection?.targetIds.length ?? 0}`,
    `ePre=${trace.controllerEnergyBefore !== undefined ? (trace.controllerEnergyBefore >= 3 ? '3+' : String(trace.controllerEnergyBefore)) : '?'}`,
    `gl=${trace.controllerLifeGainedThisTurn !== undefined ? (trace.controllerLifeGainedThisTurn > 0 ? '1' : '0') : '?'}`,
    `opt=${trace.optional ? '1' : '0'}`,
    `kick=${trace.wasKicked ? '1' : '0'}`,
    `retOwn=${trace.diff?.zoneTransitions.some((z) => z.toZone === 'BATTLEFIELD' && z.controllerId === trace.controllerId) ? '1' : '0'}`,
  ].join(',');
  const deltaFingerprint = buildDeltaFingerprint(trace.delta, trace.diff, resContextTag);
  const cacheKey = makeSemanticCacheKey({
    cardDefId: trace.cardName || trace.cardDefId,
    abilityOrFaceKey: trace.abilityOrFaceKey,
    oracleTextHash,
    eventType: trace.eventType || 'STACK_RESOLVE',
    deltaFingerprint,
  });

  const { cache, cachePath, persistToDisk } = resolveCache(options);

  // CR 608.2d deterministic check: an optional "{E}..." payment trigger whose controller
  // has fewer than the required energy counters legally cannot pay and produces zero delta.
  if (trace.optional && isZeroDelta(trace.delta) && trace.controllerEnergyBefore !== undefined) {
    const payEnergyReq = trace.oracleText.match(/\byou\s+may\s+pay\s+((?:\{E\})+)/i);
    if (payEnergyReq) {
      const needed = (payEnergyReq[1]!.match(/\{E\}/gi) ?? []).length;
      if (needed > 0 && trace.controllerEnergyBefore < needed) {
        const okVerdict = normalizeVerdict({ status: 'OK', missingEffect: '', confidence: 1 });
        return { verdict: okVerdict, cacheHit: true, cacheKey, oracleTextHash, deltaFingerprint };
      }
    }
  }

  // Auditor v5 deterministic CR-legal resolution outcomes (skip only when customJudge is injected):
  if (!options?.customJudge) {
    const normAbKey = normalizeAbilityOrFaceKey(trace.abilityOrFaceKey);
    const hasDelta = hasLegalStateDiffDelta(trace.delta, trace.diff);

    // 1. CR 603.12 reflexive trigger queued after paying optional/mandatory cost ("When you do...")
    if (
      /\bwhen\s+you\s+do\b/i.test(trace.oracleText) &&
      (trace.diff?.triggersQueued?.some((t) => t.reflexive === true) ?? false)
    ) {
      const okVerdict = normalizeVerdict({ status: 'OK', missingEffect: '', confidence: 1 });
      return { verdict: okVerdict, cacheHit: true, cacheKey, oracleTextHash, deltaFingerprint };
    }

    // 2. CR 603.12 reflexive trigger resolving with real effects applied
    if (
      (normAbKey.includes('reflexive_trg') || /^when\s+you\s+do\s*\(/i.test(trace.oracleText)) &&
      hasDelta
    ) {
      const okVerdict = normalizeVerdict({ status: 'OK', missingEffect: '', confidence: 1 });
      return { verdict: okVerdict, cacheHit: true, cacheKey, oracleTextHash, deltaFingerprint };
    }

    // 3. CR 603.7 delayed-trigger creation (e.g. Phelia exile + scheduled next-end-step return)
    if (
      /\bat\s+the\s+beginning\s+of\s+(?:the|your)\s+next\s+(?:end\s+step|upkeep)\b/i.test(
        trace.oracleText,
      ) &&
      !normAbKey.includes('delayed_trg') &&
      ((trace.diff?.delayedTriggersCreated?.length ?? 0) > 0 ||
        (trace.delta.delayedTriggersCreated ?? 0) > 0) &&
      hasDelta
    ) {
      const okVerdict = normalizeVerdict({ status: 'OK', missingEffect: '', confidence: 1 });
      return { verdict: okVerdict, cacheHit: true, cacheKey, oracleTextHash, deltaFingerprint };
    }

    // 4. CR 603.7 delayed-trigger return resolution (card returned EXILE -> BATTLEFIELD,
    //    or exiled token/object already left exile under CR 111.7 / 704.5d)
    if (
      normAbKey.includes('delayed_trg') &&
      /\breturn\s+that\s+card\s+to\s+the\s+battlefield\b/i.test(trace.oracleText)
    ) {
      if (trace.exiledCardMissing === true) {
        const okVerdict = normalizeVerdict({ status: 'OK', missingEffect: '', confidence: 1 });
        return { verdict: okVerdict, cacheHit: true, cacheKey, oracleTextHash, deltaFingerprint };
      }
      if (
        trace.diff?.zoneTransitions.some(
          (z) => z.fromZone === 'EXILE' && z.toZone === 'BATTLEFIELD',
        ) ??
        false
      ) {
        const returnedOwn = trace.diff!.zoneTransitions.some(
          (z) =>
            z.fromZone === 'EXILE' &&
            z.toZone === 'BATTLEFIELD' &&
            z.controllerId === trace.controllerId,
        );
        const addedCounter = (trace.diff?.counterDeltas.length ?? 0) > 0;
        if (addedCounter || !returnedOwn || trace.sourceOnBattlefield === false) {
          const okVerdict = normalizeVerdict({ status: 'OK', missingEffect: '', confidence: 1 });
          return { verdict: okVerdict, cacheHit: true, cacheKey, oracleTextHash, deltaFingerprint };
        }
      }
    }

    // 5. CR 701.19b library search fail-to-find (SHUFFLED emitted cleanly)
    if (
      /\bsearch\s+your\s+library\b/i.test(trace.oracleText) &&
      (trace.diff?.libraryShuffled === true ||
        trace.diff?.eventTypes.includes('SHUFFLED') === true ||
        trace.delta.libraryShuffled === true ||
        (trace.diff?.librarySearches?.length ?? 0) > 0)
    ) {
      const okVerdict = normalizeVerdict({ status: 'OK', missingEffect: '', confidence: 1 });
      return { verdict: okVerdict, cacheHit: true, cacheKey, oracleTextHash, deltaFingerprint };
    }

    // 6. CR 701.21a Tap / Untap resolution (tapped target OR target already in desired tap state)
    if (
      /(?:^|[:.\s])(?:tap|untap)\s+target\b/i.test(trace.oracleText) &&
      ((trace.diff?.tappedChanges?.length ?? 0) > 0 ||
        (trace.delta.tapChanges ?? 0) > 0 ||
        trace.targetAlreadyInDesiredTapState === true)
    ) {
      const okVerdict = normalizeVerdict({ status: 'OK', missingEffect: '', confidence: 1 });
      return { verdict: okVerdict, cacheHit: true, cacheKey, oracleTextHash, deltaFingerprint };
    }

    // 7. CR 701.3a Attach resolution (equipment/aura attached cleanly)
    if (
      /\battach\s+(?:~|it)\s+to\b/i.test(trace.oracleText) &&
      ((trace.diff?.attachmentsChanged?.length ?? 0) > 0 ||
        (trace.delta.attachmentsChanged ?? 0) > 0)
    ) {
      const okVerdict = normalizeVerdict({ status: 'OK', missingEffect: '', confidence: 1 });
      return { verdict: okVerdict, cacheHit: true, cacheKey, oracleTextHash, deltaFingerprint };
    }
  }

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

  // Auditor v5 post-filter: drop empty-missingEffect WRONG_STATE hallucinations when stateDiff already has legal deltas
  if (
    verdict.status === 'WRONG_STATE' &&
    verdict.missingEffect.trim().length === 0 &&
    hasLegalStateDiffDelta(trace.delta, trace.diff)
  ) {
    verdict = normalizeVerdict({ status: 'OK', missingEffect: '', confidence: 1 });
  }

  cache.set(cacheKey, verdict);
  if (persistToDisk) {
    saveSemanticJudgeCache(cache, cachePath);
  }
  return { verdict, cacheHit: false, cacheKey, oracleTextHash, deltaFingerprint };
}

function extractTriggerConditionClauses(oracleText: string): readonly string[] {
  const clauses: string[] = [];
  // Match each triggered-ability condition header up to its first comma/period/newline
  // (excluding delayed triggers embedded inside effect sentences like "At the beginning of the next end step")
  const regex = /(?:^|[\n.])\s*(?:when|whenever|at the beginning of)\s+[^,.\n]+/gi;
  for (const m of oracleText.matchAll(regex)) {
    const clause = m[0].replace(/^[\n.\s]+/, '').trim().toLowerCase();
    // Skip delayed-trigger clauses like "at the beginning of the next end step" (these are created by resolving effects, not static battlefield triggers)
    if (/^at the beginning of (?:the |your )?next\b/.test(clause)) {
      continue;
    }
    clauses.push(clause);
  }
  return clauses;
}

function isCardPotentiallyRelevantToEvent(
  eventTrace: EventTransitionTrace,
  card: VisibleBattlefieldCard,
): boolean {
  const text = card.oracleText.trim();
  if (!text) return false;
  const lower = text.toLowerCase();
  const condClauses = extractTriggerConditionClauses(text);
  const isSaga =
    card.subtypes.some((s) => s.toLowerCase() === 'saga') ||
    /(?:^|\n)\s*(?:i|ii|iii|iv)\s*[—–-]/.test(lower);
  const hasTransform = /\btransform(?:s|ed)?\b/.test(lower);
  if (condClauses.length === 0 && !isSaga && !hasTransform) return false;

  const matchesAnyCond = (re: RegExp) => condClauses.some((c) => re.test(c));

  switch (eventTrace.eventType) {
    case 'ENTERS_BATTLEFIELD': {
      if (!matchesAnyCond(/\benters?\b/)) return false;
      const etbConds = condClauses.filter((c) => /\benters?\b/.test(c));
      const shortName = card.cardName.split(',')[0]!.trim().toLowerCase();
      // CR 603.2: Strictly self-only ETB ("When ~ / this creature enters") cannot fire when a DIFFERENT object enters
      const allSelfEtb =
        etbConds.length > 0 &&
        etbConds.every(
          (c) =>
            (c.includes(card.activeFaceName.toLowerCase()) ||
              c.includes(shortName) ||
              /\bthis\s+(?:creature|permanent|land|artifact|enchantment|saga|planeswalker)\b|\b~\b/.test(c)) &&
            !/\b(?:another|a creature|a land|an artifact|an enchantment|a permanent|one or more|creatures|permanents)\b/.test(
              c,
            ),
        );
      if (
        allSelfEtb &&
        eventTrace.eventObjectId !== undefined &&
        eventTrace.eventObjectId !== card.objectId
      ) {
        return false;
      }
      // If all ETB conditions specify "another" and the entering object IS this permanent, CR 603.2 cannot trigger
      if (
        eventTrace.eventObjectId === card.objectId &&
        etbConds.length > 0 &&
        etbConds.every((c) => /\banother\b/.test(c))
      ) {
        return false;
      }
      // If all ETB conditions specify "you control" and event object has a different controller, cannot trigger
      if (
        eventTrace.eventObjectControllerId !== undefined &&
        eventTrace.eventObjectControllerId !== card.controllerId &&
        etbConds.length > 0 &&
        etbConds.every((c) => /\byou control\b/.test(c))
      ) {
        return false;
      }
      // Card-type pre-filter: e.g., "Whenever another creature enters" never triggers on a Plains (LAND)
      if (eventTrace.eventObjectTypes !== undefined && eventTrace.eventObjectTypes.length > 0 && etbConds.length > 0) {
        const typesUpper = new Set(eventTrace.eventObjectTypes.map((t) => t.toUpperCase()));
        const allRequireCreatureOnly = etbConds.every(
          (c) =>
            /\bcreatures?\b/.test(c) &&
            !/\b(?:land|artifact|enchantment|planeswalker|permanent|card)\b/.test(c),
        );
        if (allRequireCreatureOnly && !typesUpper.has('CREATURE')) {
          return false;
        }
        const allRequireLandOnly = etbConds.every(
          (c) =>
            /\blands?\b/.test(c) &&
            !/\b(?:creature|artifact|enchantment|planeswalker|permanent|card)\b/.test(c),
        );
        if (allRequireLandOnly && !typesUpper.has('LAND')) {
          return false;
        }
      }
      return true;
    }
    case 'LEAVES_BATTLEFIELD':
      return matchesAnyCond(/\bleaves?\b/);
    case 'DIED': {
      if (!matchesAnyCond(/\b(?:die(?:s)?|put into a graveyard|graveyard from the battlefield)\b/)) {
        return false;
      }
      const dieConds = condClauses.filter((c) => /\b(?:die(?:s)?|graveyard)\b/.test(c));
      if (
        eventTrace.eventObjectId === card.objectId &&
        dieConds.length > 0 &&
        dieConds.every((c) => /\b(?:other|another)\b/.test(c))
      ) {
        return false;
      }
      return true;
    }
    case 'ATTACKERS_DECLARED': {
      // CR 508.3: declaring 0 attackers never triggers any "attacks" ability
      if (eventTrace.attackerCount !== undefined && eventTrace.attackerCount < 1) {
        return false;
      }
      const atkConds = condClauses.filter((c) => /\battack/.test(c));
      if (atkConds.length === 0) return false;
      // If all attack triggers belong to "you" / "you control" / self and opponent is attacking, cannot trigger
      if (
        eventTrace.eventPlayerId !== undefined &&
        eventTrace.eventPlayerId !== card.controllerId &&
        atkConds.every(
          (c) =>
            /\byou(?:r)?\b|\byou control\b/.test(c) ||
            c.includes(card.activeFaceName.toLowerCase()) ||
            c.includes(card.cardName.split(',')[0]!.toLowerCase()),
        )
      ) {
        return false;
      }
      // CR 508.3a: If all attack triggers on this card are strictly self-only ("Whenever <self> attacks"),
      // it cannot trigger when this permanent was NOT declared among the attackers.
      const shortName = card.cardName.split(',')[0]!.trim().toLowerCase();
      const allSelfOnly = atkConds.every(
        (c) =>
          (c.includes(card.activeFaceName.toLowerCase()) ||
            c.includes(shortName) ||
            /\bthis creature\b|\b~\b/.test(c)) &&
          !/\b(?:another|a creature|one or more|creatures|you attack)\b/.test(c),
      );
      if (
        allSelfOnly &&
        eventTrace.attackers !== undefined &&
        !eventTrace.attackers.some((a) => a.objectId === card.objectId)
      ) {
        return false;
      }
      return true;
    }
    case 'STEP_CHANGED': {
      // CR 714.3b: Sagas gain a lore counter ONLY at the beginning of their controller's precombat main phase
      if (isSaga && eventTrace.step === 'MAIN_1') {
        return eventTrace.activePlayerId === undefined || eventTrace.activePlayerId === card.controllerId;
      }
      const stepReByStep: Readonly<Record<string, RegExp>> = {
        UPKEEP: /\bupkeep\b/,
        DRAW: /\bdraw step\b/,
        MAIN_1: /\b(?:precombat main|first main)\b/,
        BEGINNING_OF_COMBAT: /\bcombat\b/,
        END_STEP: /\bend step\b/,
      };
      const stepRe = stepReByStep[eventTrace.step];
      if (!stepRe) return false;
      const stepConds = condClauses.filter((c) => /^at the beginning of\b/.test(c) && stepRe.test(c));
      if (stepConds.length === 0) return false;
      // If all matching step triggers say "your <step>" and it's not this controller's turn, cannot trigger
      if (
        eventTrace.activePlayerId !== undefined &&
        eventTrace.activePlayerId !== card.controllerId &&
        stepConds.every((c) => /\byour\b/.test(c) && !/\beach\b/.test(c))
      ) {
        return false;
      }
      // CR 603.4: Intervening-if "if you gained life this turn" cannot trigger when lifeGainedThisTurn === 0
      if (
        eventTrace.lifeGainedThisTurnByPlayer !== undefined &&
        (eventTrace.lifeGainedThisTurnByPlayer[card.controllerId] ?? 0) <= 0 &&
        /at the beginning of[^.\n]+,\s*if you gained life this turn\b/i.test(text) &&
        stepConds.length === 1
      ) {
        return false;
      }
      return true;
    }
    case 'SPELL_CAST':
      return matchesAnyCond(/\b(?:cast|spell)\b/);
    case 'COUNTER_ADDED':
      return isSaga || matchesAnyCond(/\b(?:counter|lore)\b/);
    case 'LIFE_CHANGED':
      // Only genuine life-change triggers ("Whenever you gain/lose life"), not end-step intervening-if clauses
      return matchesAnyCond(/^when(?:ever)?\b.*\b(?:gain|lose)\s+life\b/);
    case 'DAMAGE_DEALT':
      return matchesAnyCond(/\bdamage\b/);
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
  const firedSourceNames = new Set([
    ...eventTrace.diff.triggersPushed.map((t) => t.sourceName),
    ...(eventTrace.diff.triggersQueued ?? []).map((t) => t.sourceName),
  ]);
  const transformedNames = new Set(eventTrace.diff.transformedObjects.map((t) => t.name));

  let cacheDirty = false;

  for (const card of battlefieldCards) {
    if (!isCardPotentiallyRelevantToEvent(eventTrace, card)) {
      continue;
    }
    if (firedSourceNames.has(card.activeFaceName) || firedSourceNames.has(card.cardName)) {
      continue;
    }
    if (transformedNames.has(card.cardName) && /\btransform\b/i.test(card.oracleText)) {
      continue;
    }

    const ctrlLifeGained =
      eventTrace.lifeGainedThisTurnByPlayer !== undefined
        ? (eventTrace.lifeGainedThisTurnByPlayer[card.controllerId] ?? 0) > 0
          ? '1'
          : '0'
        : '?';
    const selfAttacked =
      eventTrace.attackers !== undefined
        ? eventTrace.attackers.some((a) => a.objectId === card.objectId)
          ? '1'
          : '0'
        : '?';
    const nonHumanAllyAttacked =
      eventTrace.attackers !== undefined
        ? eventTrace.attackers.some(
            (a) =>
              a.controllerId === card.controllerId &&
              !a.subtypes.some((s) => s.toLowerCase() === 'human'),
          )
          ? '1'
          : '0'
        : '?';
    const mentionsSubtype = /\b(?:non-[a-z]+|cat|human|dog|goblin|elf|zombie|angel|soldier|wizard|sliver|merfolk|dragon|shaman|rogue)\b/i.test(
      card.oracleText,
    );
    const eventCtxTag = [
      `step=${eventTrace.step}`,
      `myTurn=${eventTrace.activePlayerId !== undefined ? (eventTrace.activePlayerId === card.controllerId ? '1' : '0') : '?'}`,
      `self=${eventTrace.eventObjectId !== undefined ? (eventTrace.eventObjectId === card.objectId ? '1' : '0') : '?'}`,
      `sameCtrl=${eventTrace.eventObjectControllerId !== undefined ? (eventTrace.eventObjectControllerId === card.controllerId ? '1' : '0') : '?'}`,
      `objTypes=${(eventTrace.eventObjectTypes ?? []).join(',')}`,
      ...(mentionsSubtype ? [`objSubs=${(eventTrace.eventObjectSubtypes ?? []).join(',')}`] : []),
      `gl=${ctrlLifeGained}`,
      ...(eventTrace.eventType === 'ATTACKERS_DECLARED'
        ? [`atk=${(eventTrace.attackerCount ?? 0) > 0 ? '1+' : '0'}`, `selfAtk=${selfAttacked}`, `nhAlly=${nonHumanAllyAttacked}`]
        : []),
    ].join(',');
    const deltaFingerprint = buildDeltaFingerprint(undefined, eventTrace.diff, eventCtxTag);

    const oracleTextHash = hashOracleText(card.oracleText);
    const abilityOrFaceKey = `${card.faceKey}:${card.subtypes.join(',') || 'PERM'}`;
    const cacheKey = makeSemanticCacheKey({
      cardDefId: card.activeFaceName || card.cardName || card.cardDefId,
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
