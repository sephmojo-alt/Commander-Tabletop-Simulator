// ============================================================================
// @mind-sculptor/engine — Pipeline 1: CR 614 Replacement & Prevention Effects
// ============================================================================

import type {
  ActiveReplacementEffect,
  EnginePrompt,
  GameState,
  ReplaceableEvent
} from '../types/index.js';

function replacementMatchesEvent(rep: ActiveReplacementEffect, ev: ReplaceableEvent): boolean {
  if (ev.appliedReplacementIds.includes(rep.id)) return false; // CR 614.5: apply at most once!
  if (rep.eventKind !== ev.kind) return false;

  if (rep.appliesTo === 'you' && ev.seatIdx !== rep.sourceSeat) return false;
  if (rep.appliesTo === 'opponents' && ev.seatIdx === rep.sourceSeat) return false;
  if (rep.appliesTo === 'self' && ev.cardId !== rep.sourceCardId) return false;

  if (rep.eventKind === 'ZONE_CHANGE') {
    if (rep.toZone && ev.toZone !== rep.toZone) return false;
    if (rep.fromZone && ev.fromZone !== rep.fromZone) return false;
  }

  if (rep.eventKind === 'ADD_COUNTERS') {
    if (rep.counterType && ev.counterType && rep.counterType !== ev.counterType) return false;
  }

  return true;
}

export function applySingleReplacement(
  ev: ReplaceableEvent,
  rep: ActiveReplacementEffect
): { event: ReplaceableEvent; logMsg: string } {
  const next: ReplaceableEvent = {
    ...ev,
    appliedReplacementIds: [...ev.appliedReplacementIds, rep.id]
  };

  let logMsg = `${rep.sourceName} replaced ${ev.kind.toLowerCase()}`;

  switch (rep.action) {
    case 'EXILE_INSTEAD':
      if (next.kind === 'ZONE_CHANGE') {
        next.toZone = 'exile';
        logMsg = `${rep.sourceName} exiled card instead of moving to ${ev.toZone || 'graveyard'}`;
      }
      break;
    case 'DOUBLE':
      if (typeof next.amount === 'number') {
        next.amount = next.amount * 2;
        logMsg = `${rep.sourceName} doubled ${ev.kind.toLowerCase()} (${ev.amount} -> ${next.amount})`;
      }
      break;
    case 'ADD_ONE':
      if (typeof next.amount === 'number') {
        next.amount = next.amount + 1;
        logMsg = `${rep.sourceName} increased ${ev.kind.toLowerCase()} by +1 (${ev.amount} -> ${next.amount})`;
      }
      break;
    case 'HALVE_ROUND_UP':
      if (typeof next.amount === 'number') {
        const prevented = Math.ceil(next.amount / 2);
        next.amount = Math.max(0, next.amount - prevented);
        logMsg = `${rep.sourceName} prevented ${prevented} damage (${ev.amount} -> ${next.amount})`;
      }
      break;
    case 'PREVENT_ALL':
    case 'SKIP_EVENT':
      next.amount = 0;
      next.prevented = true;
      logMsg = `${rep.sourceName} prevented/skipped ${ev.kind.toLowerCase()}`;
      break;
  }

  return { event: next, logMsg };
}

export interface ReplacementResult {
  event: ReplaceableEvent;
  logs: string[];
  prompt?: EnginePrompt;
}

/**
 * Evaluates all active CR 614 replacement effects against `initialEvent`.
 * - If 0 match: event executes unmodified.
 * - If 1 matches: applies immediately and re-checks for chained replacements!
 * - If 2+ match AND their order matters (e.g., Hardened Scales +1 vs Doubling Season x2),
 *   emits a CR 616.1 REPLACEMENT_CHOICE prompt for the affected player (unless `autoOrder` is true).
 */
export function runReplacementPipeline(
  state: GameState,
  initialEvent: ReplaceableEvent,
  options: { autoOrder?: boolean; chosenFirstEffectId?: string } = {}
): ReplacementResult {
  const activeReps = state.derived.activeReplacements || [];
  let curEvent: ReplaceableEvent = {
    ...initialEvent,
    appliedReplacementIds: [...(initialEvent.appliedReplacementIds || [])]
  };
  const logs: string[] = [];

  // If player just resolved a REPLACEMENT_CHOICE prompt, apply their chosen effect first
  if (options.chosenFirstEffectId) {
    const chosen = activeReps.find(r => r.id === options.chosenFirstEffectId);
    if (chosen && replacementMatchesEvent(chosen, curEvent)) {
      const res = applySingleReplacement(curEvent, chosen);
      curEvent = res.event;
      logs.push(res.logMsg);
    }
  }

  let guard = 0;
  while (guard++ < 16) {
    if (curEvent.prevented) break;
    const candidates = activeReps.filter(r => replacementMatchesEvent(r, curEvent));
    if (candidates.length === 0) break;

    if (candidates.length === 1 || options.autoOrder) {
      // Deterministic sort by timestamp if auto-ordering
      const chosen = candidates.sort((a, b) => a.timestamp - b.timestamp)[0];
      const res = applySingleReplacement(curEvent, chosen);
      curEvent = res.event;
      logs.push(res.logMsg);
      continue;
    }

    // Check if all candidates have identical commutative action (e.g. two Doubling Seasons, or two Rest in Peace)
    const distinctActions = new Set(candidates.map(c => c.action));
    if (distinctActions.size === 1) {
      const chosen = candidates.sort((a, b) => a.timestamp - b.timestamp)[0];
      const res = applySingleReplacement(curEvent, chosen);
      curEvent = res.event;
      logs.push(res.logMsg);
      continue;
    }

    // CR 616.1: Affected player chooses which non-commutative replacement applies first!
    const prompt: EnginePrompt = {
      id: `rep_prompt_${state.seq}_${curEvent.appliedReplacementIds.length}`,
      kind: 'REPLACEMENT_CHOICE',
      seatIdx: curEvent.seatIdx,
      description: `Choose which replacement effect to apply first to ${curEvent.kind.toLowerCase()}`,
      eventPayload: curEvent,
      candidateEffectIds: candidates.map(c => c.id)
    };
    return { event: curEvent, logs, prompt };
  }

  return { event: curEvent, logs };
}
