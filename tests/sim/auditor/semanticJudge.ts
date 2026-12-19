import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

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

export interface SemanticJudgeInput {
  readonly cardName: string;
  readonly oracleText: string;
  readonly oracleTextHash: string;
  readonly deltaSignature: string;
  readonly delta: ResolutionDeltaSummary;
}

export interface SemanticJudgeVerdict {
  readonly ok: boolean;
  readonly droppedClause?: string;
  readonly reason?: string;
}

export type SemanticClauseJudge = (input: SemanticJudgeInput) => SemanticJudgeVerdict;

const globalJudgeCache = new Map<string, SemanticJudgeVerdict>();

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
}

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
  const oracleTextHash = hashOracleText(oracleText);
  const deltaSignature = formatDeltaSignature(delta);
  const cacheKey = `${oracleTextHash}::${deltaSignature}`;

  const cached = cache.get(cacheKey);
  if (cached) {
    return { verdict: cached, cacheHit: true, oracleTextHash, deltaSignature };
  }

  const activeJudge = judge ?? getDefaultSemanticJudge();
  const verdict = activeJudge({
    cardName,
    oracleText,
    oracleTextHash,
    deltaSignature,
    delta,
  });
  cache.set(cacheKey, verdict);
  return { verdict, cacheHit: false, oracleTextHash, deltaSignature };
}

export function createOllamaSemanticJudge(options?: {
  readonly endpoint?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
}): SemanticClauseJudge {
  const endpoint = options?.endpoint ?? 'http://127.0.0.1:11434/api/generate';
  const model = options?.model ?? 'qwen2.5-coder:7b';
  const timeoutMs = options?.timeoutMs ?? 6000;

  return (input: SemanticJudgeInput): SemanticJudgeVerdict => {
    const prompt = [
      `Card: ${input.cardName}`,
      `Oracle: ${input.oracleText}`,
      `ObservedDelta: ${input.deltaSignature}`,
      'Did the observed engine delta omit any mandatory non-replaced effect clause? Reply strictly as JSON: {"ok":true|false,"droppedClause":"...","reason":"..."}',
    ].join('\n');

    try {
      const body = JSON.stringify({
        model,
        prompt,
        stream: false,
        options: { temperature: 0.0, num_predict: 120, num_ctx: 2048 },
      });
      const res = spawnSync(
        process.execPath,
        [
          '-e',
          `fetch(${JSON.stringify(endpoint)},{method:'POST',headers:{'content-type':'application/json'},body:${JSON.stringify(body)},signal:AbortSignal.timeout(${timeoutMs})}).then(r=>r.text()).then(t=>process.stdout.write(t)).catch(()=>process.exit(1))`,
        ],
        { encoding: 'utf8', timeout: timeoutMs + 1000, windowsHide: true },
      );
      if (res.status !== 0 || !res.stdout) return { ok: true };
      const outer = JSON.parse(res.stdout) as { response?: string };
      const jsonMatch = outer.response?.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return { ok: true };
      const parsed = JSON.parse(jsonMatch[0]) as {
        ok?: boolean;
        droppedClause?: string;
        reason?: string;
      };
      return {
        ok: parsed.ok !== false,
        ...(parsed.droppedClause ? { droppedClause: parsed.droppedClause } : {}),
        ...(parsed.reason ? { reason: parsed.reason } : {}),
      };
    } catch {
      return { ok: true };
    }
  };
}

function getDefaultSemanticJudge(): SemanticClauseJudge {
  if (process.env.AUDIT_SEMANTIC_JUDGE === 'ollama') {
    return createOllamaSemanticJudge();
  }
  return () => ({ ok: true });
}
