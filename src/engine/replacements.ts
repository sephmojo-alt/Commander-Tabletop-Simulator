/**
 * Commander Tabletop Simulator — Replacement Effects Engine (CR 614)
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 * Implements:
 * - Gathering active replacement effects from `state.replacementEffects` AND
 *   `StaticAbility.replacementEffects` on non-phased-out battlefield permanents.
 * - CR 614.5: Each replacement effect applies at most once per event.
 * - CR 614.15: Self-replacement effects apply before general replacement effects.
 * - Zone-change redirection (e.g., Rest in Peace: battlefield -> graveyard replaced with exile).
 */

import { matchesObjectFilter } from './search';
import {
  AbilityKind,
  EffectDuration,
  EventType,
  ReplacementActionKind,
  ReplacementKind,
  Zone,
  type CardObject,
  type EffectId,
  type GameState,
  type ReplacementEffect,
} from './types';

function isReplacementEffectActive(state: GameState, eff: ReplacementEffect): boolean {
  if (eff.sourceId === 'GAME_RULE') {
    return true;
  }
  if (eff.duration === EffectDuration.WhileOnBattlefield) {
    const src = state.objects[eff.sourceId];
    return src !== undefined && src.zone === Zone.Battlefield && !src.phasedOut;
  }
  if (eff.duration === EffectDuration.AsLongAsAttached) {
    const src = state.objects[eff.sourceId];
    return (
      src !== undefined &&
      src.zone === Zone.Battlefield &&
      !src.phasedOut &&
      src.attachedTo !== null
    );
  }
  return true;
}

/**
 * Collects all currently active replacement effects in deterministic order
 * (SelfReplacement first per CR 614.15, then ascending timestamp).
 */
export function gatherActiveReplacementEffects(state: GameState): readonly ReplacementEffect[] {
  const active: ReplacementEffect[] = [];
  const seenIds = new Set<EffectId>();

  for (const eff of state.replacementEffects) {
    if (!isReplacementEffectActive(state, eff)) continue;
    if (seenIds.has(eff.id)) continue;
    seenIds.add(eff.id);
    active.push(eff);
  }

  for (const permId of state.battlefield) {
    const perm = state.objects[permId];
    if (!perm || perm.phasedOut) continue;
    const effective = perm.computed?.effective ?? perm.base;
    const ctrlId = perm.computed?.controllerId ?? perm.controllerId;

    for (const ab of effective.abilities) {
      if (ab.kind !== AbilityKind.Static || !ab.replacementEffects?.length) continue;
      const allowedZones = ab.activeZones ?? [Zone.Battlefield];
      if (!allowedZones.includes(perm.zone)) continue;

      ab.replacementEffects.forEach((tmpl, idx) => {
        const id: EffectId = `static_repl_${perm.id}_${ab.id}_${idx}`;
        if (seenIds.has(id)) return;
        seenIds.add(id);
        active.push({
          ...tmpl,
          id,
          sourceId: perm.id,
          controllerId: ctrlId,
          timestamp:
            ab.grantedAtTimestamp !== undefined
              ? Math.max(perm.timestamp, ab.grantedAtTimestamp)
              : perm.timestamp,
        });
      });
    }
  }

  return active.sort((a, b) => {
    const aSelf = a.kind === ReplacementKind.SelfReplacement ? 0 : 1;
    const bSelf = b.kind === ReplacementKind.SelfReplacement ? 0 : 1;
    if (aSelf !== bSelf) return aSelf - bSelf;
    return a.timestamp - b.timestamp;
  });
}

function replacementMatchesZoneChange(
  state: GameState,
  eff: ReplacementEffect,
  object: CardObject,
  fromZone: Zone,
  currentDestination: Zone,
): boolean {
  if (eff.action !== ReplacementActionKind.RedirectZone || !eff.destinationZone) {
    return false;
  }

  const isDying = fromZone === Zone.Battlefield && currentDestination === Zone.Graveyard;
  const eventMatches =
    eff.appliesToEvent === EventType.ZoneChanged ||
    (eff.appliesToEvent === EventType.Died && isDying);
  if (!eventMatches) {
    return false;
  }

  if (eff.fromZone !== undefined && eff.fromZone !== fromZone) {
    return false;
  }
  if (eff.toZones !== undefined && !eff.toZones.includes(currentDestination)) {
    return false;
  }
  if (eff.destinationZone === currentDestination) {
    return false;
  }

  if (eff.filter !== undefined) {
    const srcId = eff.sourceId === 'GAME_RULE' ? undefined : eff.sourceId;
    if (!matchesObjectFilter(state, object, eff.filter, eff.controllerId, srcId)) {
      return false;
    }
  }

  return true;
}

/**
 * Resolves all applicable zone-change replacement effects (CR 614.1a / 614.5 / 614.6)
 * before the object actually changes zones. Each replacement effect can apply at most once.
 */
export function resolveZoneChangeReplacement(
  state: GameState,
  object: CardObject,
  fromZone: Zone,
  destination: Zone,
): {
  readonly destination: Zone;
  readonly appliedEffectIds: readonly EffectId[];
} {
  const candidates = gatherActiveReplacementEffects(state);
  if (candidates.length === 0) {
    return { destination, appliedEffectIds: [] };
  }

  let currentDestination = destination;
  const applied = new Set<EffectId>();
  const appliedOrder: EffectId[] = [];

  for (let pass = 0; pass < candidates.length; pass += 1) {
    let appliedThisPass = false;

    for (const eff of candidates) {
      if (applied.has(eff.id)) continue;
      if (eff.optional) continue; // Optional replacements require explicit player choice
      if (!replacementMatchesZoneChange(state, eff, object, fromZone, currentDestination)) {
        continue;
      }

      applied.add(eff.id);
      appliedOrder.push(eff.id);
      currentDestination = eff.destinationZone!;
      appliedThisPass = true;
      break; // Re-evaluate remaining effects against the modified event (CR 614.6)
    }

    if (!appliedThisPass) {
      break;
    }
  }

  return {
    destination: currentDestination,
    appliedEffectIds: appliedOrder,
  };
}
