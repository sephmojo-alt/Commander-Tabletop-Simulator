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
  CardType,
  CounterType,
  EffectDuration,
  EventType,
  ReplacementActionKind,
  ReplacementKind,
  Zone,
  type CardObject,
  type CounterKey,
  type EffectId,
  type GameState,
  type PlayerId,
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

/**
 * Resolves CR 614.6 token-creation replacement effects (e.g. Doubling Season, Anointed Procession).
 */
export function resolveTokenCreationReplacement(
  state: GameState,
  recipientControllerId: PlayerId,
  baseCount: number,
): {
  readonly count: number;
  readonly appliedEffectIds: readonly EffectId[];
} {
  if (baseCount <= 0) {
    return { count: 0, appliedEffectIds: [] };
  }
  const candidates = gatherActiveReplacementEffects(state);
  let count = baseCount;
  const appliedOrder: EffectId[] = [];

  for (const eff of candidates) {
    if (eff.optional) continue;
    if (eff.action !== ReplacementActionKind.MultiplyTokens) continue;
    if (eff.controllerId !== recipientControllerId) continue;

    let changed = false;
    if (eff.multiplier !== undefined && eff.multiplier !== 1) {
      count = Math.max(0, Math.floor(count * eff.multiplier));
      changed = true;
    }
    if (eff.additiveDelta !== undefined && eff.additiveDelta !== 0) {
      count = Math.max(0, count + eff.additiveDelta);
      changed = true;
    }
    if (changed) {
      appliedOrder.push(eff.id);
    }
  }

  return { count, appliedEffectIds: appliedOrder };
}

/**
 * Resolves CR 614.6 counter-placement replacement effects (e.g. Doubling Season, Hardened Scales, Benevolent Hydra).
 */
export function resolveCounterPlacementReplacement(
  state: GameState,
  targetObject: CardObject,
  counterType: CounterKey,
  baseAmount: number,
): {
  readonly amount: number;
  readonly appliedEffectIds: readonly EffectId[];
} {
  if (baseAmount <= 0) {
    return { amount: 0, appliedEffectIds: [] };
  }
  const candidates = gatherActiveReplacementEffects(state);
  let amount = baseAmount;
  const appliedOrder: EffectId[] = [];
  const targetCtrl = targetObject.computed?.controllerId ?? targetObject.controllerId;

  for (const eff of candidates) {
    if (eff.optional) continue;
    if (eff.action !== ReplacementActionKind.MultiplyCounters) continue;
    if (eff.counterType !== undefined && eff.counterType !== counterType) continue;
    if (eff.filter !== undefined) {
      const srcId = eff.sourceId === 'GAME_RULE' ? undefined : eff.sourceId;
      if (!matchesObjectFilter(state, targetObject, eff.filter, eff.controllerId, srcId)) {
        continue;
      }
    } else if (eff.controllerId !== targetCtrl) {
      continue;
    }

    let changed = false;
    if (eff.additiveDelta !== undefined && eff.additiveDelta !== 0) {
      amount = Math.max(0, amount + eff.additiveDelta);
      changed = true;
    }
    if (eff.multiplier !== undefined && eff.multiplier !== 1) {
      amount = Math.max(0, Math.floor(amount * eff.multiplier));
      changed = true;
    }
    if (changed) {
      appliedOrder.push(eff.id);
    }
  }

  return { amount, appliedEffectIds: appliedOrder };
}

/**
 * Resolves CR 614 damage replacement effects (e.g. Embermaw Hellion +1 damage,
 * Fiery Emancipation x3 damage, Soul-Scar Mage noncombat damage -> -1/-1 counters).
 */
export function resolveDamageReplacement(
  state: GameState,
  sourceObject: CardObject | undefined,
  sourceControllerId: PlayerId,
  targetObject: CardObject | undefined,
  baseAmount: number,
  isCombatDamage: boolean,
): {
  readonly amount: number;
  readonly asMinusOneCounters: boolean;
  readonly appliedEffectIds: readonly EffectId[];
} {
  if (baseAmount <= 0) {
    return { amount: 0, asMinusOneCounters: false, appliedEffectIds: [] };
  }
  const candidates = gatherActiveReplacementEffects(state);
  let amount = baseAmount;
  let asMinusOneCounters = false;
  const appliedOrder: EffectId[] = [];

  for (const eff of candidates) {
    if (eff.optional) continue;
    if (eff.noncombatOnly && isCombatDamage) continue;

    if (eff.action === ReplacementActionKind.ModifyDamage) {
      if (eff.filter !== undefined && sourceObject) {
        const srcId = eff.sourceId === 'GAME_RULE' ? undefined : eff.sourceId;
        if (!matchesObjectFilter(state, sourceObject, eff.filter, eff.controllerId, srcId)) {
          continue;
        }
      } else if (eff.controllerId !== sourceControllerId) {
        continue;
      }
      let changed = false;
      if (eff.additiveDelta !== undefined && eff.additiveDelta !== 0) {
        amount = Math.max(0, amount + eff.additiveDelta);
        changed = true;
      }
      if (eff.multiplier !== undefined && eff.multiplier !== 1) {
        amount = Math.max(0, Math.floor(amount * eff.multiplier));
        changed = true;
      }
      if (changed) {
        appliedOrder.push(eff.id);
      }
    } else if (eff.action === ReplacementActionKind.DamageAsMinusCounters) {
      if (isCombatDamage) continue;
      if (!targetObject) continue;
      const targetEff = targetObject.computed?.effective ?? targetObject.base;
      if (!targetEff.cardTypes.includes(CardType.Creature)) continue;
      const targetCtrl = targetObject.computed?.controllerId ?? targetObject.controllerId;
      if (eff.controllerId !== sourceControllerId) continue;
      if (targetCtrl === eff.controllerId) continue;
      asMinusOneCounters = true;
      appliedOrder.push(eff.id);
    }
  }

  return { amount, asMinusOneCounters, appliedEffectIds: appliedOrder };
}

/**
 * Resolves CR 614.1c & CR 714.3a entering-the-battlefield replacements (enters tapped,
 * enters with N counters, Saga initial lore counter).
 */
export function resolveEnteringBattlefieldReplacement(
  state: GameState,
  enteringObj: CardObject,
): {
  readonly entersTapped: boolean;
  readonly initialCounters: Readonly<Record<string, number>>;
  readonly appliedEffectIds: readonly EffectId[];
} {
  let entersTapped = false;
  const counters: Record<string, number> = {};
  const appliedOrder: EffectId[] = [];

  for (const ab of enteringObj.base.abilities) {
    if (ab.kind !== AbilityKind.Static || !ab.replacementEffects?.length) continue;
    ab.replacementEffects.forEach((tmpl, idx) => {
      if (tmpl.optional) return;
      if (tmpl.action === ReplacementActionKind.EnterTapped) {
        entersTapped = true;
        appliedOrder.push(`self_repl_${enteringObj.id}_${ab.id}_${idx}`);
      } else if (tmpl.action === ReplacementActionKind.EnterWithCounters && tmpl.counterType) {
        const amt = tmpl.amount ?? 1;
        if (amt > 0) {
          counters[tmpl.counterType] = (counters[tmpl.counterType] ?? 0) + amt;
          appliedOrder.push(`self_repl_${enteringObj.id}_${ab.id}_${idx}`);
        }
      }
    });
  }

  // CR 714.3a: Sagas enter the battlefield with 1 lore counter
  if (enteringObj.base.subtypes.some((s) => s.toLowerCase() === 'saga')) {
    counters[CounterType.Lore] = (counters[CounterType.Lore] ?? 0) + 1;
  }

  const candidates = gatherActiveReplacementEffects(state);
  for (const eff of candidates) {
    if (eff.optional) continue;
    if (
      eff.action !== ReplacementActionKind.EnterTapped &&
      eff.action !== ReplacementActionKind.EnterWithCounters
    ) {
      continue;
    }
    if (eff.kind === ReplacementKind.SelfReplacement) continue;
    if (eff.filter !== undefined) {
      const srcId = eff.sourceId === 'GAME_RULE' ? undefined : eff.sourceId;
      if (!matchesObjectFilter(state, enteringObj, eff.filter, eff.controllerId, srcId)) {
        continue;
      }
    }
    if (eff.action === ReplacementActionKind.EnterTapped) {
      entersTapped = true;
      appliedOrder.push(eff.id);
    } else if (eff.action === ReplacementActionKind.EnterWithCounters && eff.counterType) {
      const amt = eff.amount ?? 1;
      if (amt > 0) {
        counters[eff.counterType] = (counters[eff.counterType] ?? 0) + amt;
        appliedOrder.push(eff.id);
      }
    }
  }

  const finalCounters: Record<string, number> = {};
  for (const [ctype, baseAmt] of Object.entries(counters)) {
    const mod = resolveCounterPlacementReplacement(state, enteringObj, ctype, baseAmt);
    if (mod.amount > 0) {
      finalCounters[ctype] = mod.amount;
    }
    appliedOrder.push(...mod.appliedEffectIds);
  }

  return { entersTapped, initialCounters: finalCounters, appliedEffectIds: appliedOrder };
}
