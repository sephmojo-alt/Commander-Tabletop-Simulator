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
  Keyword,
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

const HARMFUL_COUNTER_TYPES: ReadonlySet<string> = new Set([
  CounterType.MinusOneMinusOne,
  CounterType.Poison,
  CounterType.Stun,
  CounterType.Finality,
]);

function orderEffectsForCR616(
  effects: readonly ReplacementEffect[],
  wantMaximize: boolean,
  preferredOrder?: readonly EffectId[],
): readonly ReplacementEffect[] {
  if (effects.length <= 1) return effects;
  if (preferredOrder && preferredOrder.length > 0) {
    const rank = new Map(preferredOrder.map((id, i) => [id, i]));
    return [...effects].sort((a, b) => {
      const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return a.timestamp - b.timestamp;
    });
  }
  // CR 616.1: Affected player chooses order of competing replacement effects.
  // - To MAXIMIZE a beneficial quantity (tokens, +1/+1 counters): apply additive (+N) BEFORE multiplicative (*M).
  // - To MINIMIZE a harmful quantity (damage, -1/-1 counters): apply DamageAsMinusCounters first (terminates damage event!)
  //   or multiplicative (*M) BEFORE additive (+N).
  return [...effects].sort((a, b) => {
    const aSelf = a.kind === ReplacementKind.SelfReplacement ? 0 : 1;
    const bSelf = b.kind === ReplacementKind.SelfReplacement ? 0 : 1;
    if (aSelf !== bSelf) return aSelf - bSelf;

    if (!wantMaximize) {
      // DamageAsMinusCounters replaces damage with counter placement; per CR 616.1f/614.6,
      // if affected player applies it first, subsequent damage modifiers no longer apply.
      const aConv = a.action === ReplacementActionKind.DamageAsMinusCounters ? 0 : 1;
      const bConv = b.action === ReplacementActionKind.DamageAsMinusCounters ? 0 : 1;
      if (aConv !== bConv) return aConv - bConv;
    }

    const aAdd = (a.additiveDelta ?? 0) > 0 && (a.multiplier ?? 1) === 1 ? 0 : 1;
    const bAdd = (b.additiveDelta ?? 0) > 0 && (b.multiplier ?? 1) === 1 ? 0 : 1;
    if (aAdd !== bAdd) {
      return wantMaximize ? aAdd - bAdd : bAdd - aAdd;
    }
    return a.timestamp - b.timestamp;
  });
}

/**
 * Resolves CR 614.6 / CR 616.1 token-creation replacement effects (e.g. Doubling Season, Anointed Procession).
 * Affected player (recipientControllerId) orders competing replacements to maximize tokens (additive before multiplicative).
 */
export function resolveTokenCreationReplacement(
  state: GameState,
  recipientControllerId: PlayerId,
  baseCount: number,
  preferredOrder?: readonly EffectId[],
): {
  readonly count: number;
  readonly appliedEffectIds: readonly EffectId[];
} {
  if (baseCount <= 0) {
    return { count: 0, appliedEffectIds: [] };
  }
  const matching = gatherActiveReplacementEffects(state).filter(
    (eff) =>
      !eff.optional &&
      eff.action === ReplacementActionKind.MultiplyTokens &&
      eff.controllerId === recipientControllerId,
  );
  const ordered = orderEffectsForCR616(matching, true, preferredOrder);
  let count = baseCount;
  const appliedOrder: EffectId[] = [];

  for (const eff of ordered) {
    let changed = false;
    if (eff.additiveDelta !== undefined && eff.additiveDelta !== 0) {
      count = Math.max(0, count + eff.additiveDelta);
      changed = true;
    }
    if (eff.multiplier !== undefined && eff.multiplier !== 1) {
      count = Math.max(0, Math.floor(count * eff.multiplier));
      changed = true;
    }
    if (changed) {
      appliedOrder.push(eff.id);
    }
  }

  return { count, appliedEffectIds: appliedOrder };
}

/**
 * Resolves CR 614.6 / CR 616.1 counter-placement replacement effects (e.g. Doubling Season + Benevolent Hydra).
 * Affected permanent's controller orders competing replacements (additive before multiplicative for beneficial counters;
 * multiplicative before additive for harmful counters like -1/-1).
 */
export function resolveCounterPlacementReplacement(
  state: GameState,
  targetObject: CardObject,
  counterType: CounterKey,
  baseAmount: number,
  preferredOrder?: readonly EffectId[],
): {
  readonly amount: number;
  readonly appliedEffectIds: readonly EffectId[];
} {
  if (baseAmount <= 0) {
    return { amount: 0, appliedEffectIds: [] };
  }
  const targetCtrl = targetObject.computed?.controllerId ?? targetObject.controllerId;
  const matching = gatherActiveReplacementEffects(state).filter((eff) => {
    if (eff.optional || eff.action !== ReplacementActionKind.MultiplyCounters) return false;
    if (eff.counterType !== undefined && eff.counterType !== counterType) return false;
    if (eff.filter !== undefined) {
      const srcId = eff.sourceId === 'GAME_RULE' ? undefined : eff.sourceId;
      return matchesObjectFilter(state, targetObject, eff.filter, eff.controllerId, srcId);
    }
    return eff.controllerId === targetCtrl;
  });

  const isBeneficial = !HARMFUL_COUNTER_TYPES.has(counterType);
  const ordered = orderEffectsForCR616(matching, isBeneficial, preferredOrder);
  let amount = baseAmount;
  const appliedOrder: EffectId[] = [];

  for (const eff of ordered) {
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
 * Resolves CR 614 / CR 616.1 damage replacement effects (e.g. Embermaw Hellion +1 damage,
 * Fiery Emancipation x3 damage, Soul-Scar Mage noncombat damage -> -1/-1 counters).
 * Per CR 616.1, the affected player (or affected creature's controller) chooses replacement order:
 * - Applying DamageAsMinusCounters first replaces the damage event with counter placement,
 *   so remaining damage modifiers no longer apply (CR 616.1f / 614.6).
 * - Applying multiplicative damage modifiers before additive ones minimizes incoming damage (x*3 + 1 < (x+1)*3).
 */
export function resolveDamageReplacement(
  state: GameState,
  sourceObject: CardObject | undefined,
  sourceControllerId: PlayerId,
  targetObject: CardObject | undefined,
  baseAmount: number,
  isCombatDamage: boolean,
  preferredOrder?: readonly EffectId[],
): {
  readonly amount: number;
  readonly asMinusOneCounters: boolean;
  readonly appliedEffectIds: readonly EffectId[];
} {
  if (baseAmount <= 0) {
    return { amount: 0, asMinusOneCounters: false, appliedEffectIds: [] };
  }
  const matching = gatherActiveReplacementEffects(state).filter((eff) => {
    if (eff.optional) return false;
    if (eff.noncombatOnly && isCombatDamage) return false;
    if (eff.action === ReplacementActionKind.ModifyDamage) {
      if (eff.filter !== undefined && sourceObject) {
        const srcId = eff.sourceId === 'GAME_RULE' ? undefined : eff.sourceId;
        return matchesObjectFilter(state, sourceObject, eff.filter, eff.controllerId, srcId);
      }
      return eff.controllerId === sourceControllerId;
    }
    if (eff.action === ReplacementActionKind.DamageAsMinusCounters) {
      if (isCombatDamage || !targetObject) return false;
      const targetEff = targetObject.computed?.effective ?? targetObject.base;
      if (!targetEff.cardTypes.includes(CardType.Creature)) return false;
      const targetCtrl = targetObject.computed?.controllerId ?? targetObject.controllerId;
      return eff.controllerId === sourceControllerId && targetCtrl !== eff.controllerId;
    }
    return false;
  });

  const ordered = orderEffectsForCR616(matching, false, preferredOrder);
  let amount = baseAmount;
  let asMinusOneCounters = false;
  const appliedOrder: EffectId[] = [];

  for (const eff of ordered) {
    // CR 616.1f / 614.6: Once damage has been replaced with placing -1/-1 counters,
    // it is no longer a damage event, so subsequent ModifyDamage effects no longer apply.
    if (asMinusOneCounters) break;

    if (eff.action === ReplacementActionKind.ModifyDamage) {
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
      asMinusOneCounters = true;
      appliedOrder.push(eff.id);
    }
  }

  return { amount, asMinusOneCounters, appliedEffectIds: appliedOrder };
}

/**
 * Resolves CR 614.1c, CR 714.3a & CR 702.155 entering-the-battlefield replacements
 * (enters tapped, enters with N counters, Saga initial lore counter / Read ahead).
 */
export function resolveEnteringBattlefieldReplacement(
  state: GameState,
  enteringObj: CardObject,
  options?: { readonly readAheadChapter?: number },
): {
  readonly entersTapped: boolean;
  readonly initialCounters: Readonly<Record<string, number>>;
  readonly appliedEffectIds: readonly EffectId[];
  readonly readAheadChapterChosen?: number;
} {
  let entersTapped = false;
  const counters: Record<string, number> = {};
  const appliedOrder: EffectId[] = [];
  let readAheadChapterChosen: number | undefined;

  const activeFace =
    enteringObj.isTransformed && enteringObj.backFace ? enteringObj.backFace : enteringObj.base;

  for (const ab of activeFace.abilities) {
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

  // CR 714.3a & CR 702.155a: Sagas enter the battlefield with 1 lore counter unless
  // otherwise stated (e.g. "enters with no lore counters" or Read ahead choosing 1..finalChapter).
  const isSaga = activeFace.subtypes.some((s) => s.toLowerCase() === 'saga');
  if (isSaga) {
    const suppressesInitialLore =
      /\b(?:enters\s+with\s+no\s+lore\s+counters|doesn't\s+enter\s+with\s+a\s+lore\s+counter)\b/i.test(
        activeFace.oracleText,
      );
    const hasReadAhead =
      activeFace.keywords.includes(Keyword.ReadAhead) ||
      /(?:^|\n)\s*read\s+ahead\b/i.test(activeFace.oracleText);
    if (!suppressesInitialLore) {
      if (hasReadAhead) {
        let finalChapter = activeFace.sagaFinalChapter ?? 0;
        for (const ab of activeFace.abilities) {
          if (ab.kind === AbilityKind.Triggered && ab.condition.sagaChapter !== undefined) {
            finalChapter = Math.max(finalChapter, ab.condition.sagaChapter);
          }
        }
        const maxCh = Math.max(1, finalChapter);
        const chosen =
          options?.readAheadChapter !== undefined && Number.isFinite(options.readAheadChapter)
            ? Math.max(1, Math.min(maxCh, Math.floor(options.readAheadChapter)))
            : 1;
        readAheadChapterChosen = chosen;
        counters[CounterType.Lore] = (counters[CounterType.Lore] ?? 0) + chosen;
      } else {
        counters[CounterType.Lore] = (counters[CounterType.Lore] ?? 0) + 1;
      }
    }
  }

  // CR 306.5b: Planeswalkers enter the battlefield with loyalty counters equal to their printed loyalty
  // (respecting the active face for transforming DFCs such as Ajani, Nacatl Avenger).
  if (
    activeFace.cardTypes.includes(CardType.Planeswalker) &&
    activeFace.loyalty !== null &&
    activeFace.loyalty > 0
  ) {
    counters[CounterType.Loyalty] = (counters[CounterType.Loyalty] ?? 0) + activeFace.loyalty;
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

  return {
    entersTapped,
    initialCounters: finalCounters,
    appliedEffectIds: appliedOrder,
    ...(readAheadChapterChosen !== undefined ? { readAheadChapterChosen } : {}),
  };
}
