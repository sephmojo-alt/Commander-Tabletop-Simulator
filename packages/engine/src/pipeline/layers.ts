// ============================================================================
// @mind-sculptor/engine — Pipeline 2: CR 613 Continuous Effects & Layering Evaluator
// Includes full Layers 1-7, Timestamps, CR 613.6 & CR 613.8 Dependency Sorting!
// ============================================================================

import { compileCardDSL, parseBasePTNumber, parsePtModString } from '../dsl/compiler.js';
import type {
  ActiveContinuousEffect,
  ActiveReplacementEffect,
  CardObject,
  Color,
  DerivedBoardState,
  DerivedCardState,
  GameState
} from '../types/index.js';

interface WorkingEntry {
  card: CardObject;
  derived: DerivedCardState;
  keywordsSet: Set<string>;
}

function cardMatchesSubtypeOrQuality(
  derived: DerivedCardState,
  subtype: string | null | undefined
): boolean {
  if (!subtype) return true;
  const sub = subtype.toLowerCase();
  const colorMap: Record<string, Color> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  if (colorMap[sub]) return derived.colors.includes(colorMap[sub]);
  if (sub === 'colorless') return derived.colors.length === 0;
  return new RegExp(`\\b${sub}\\b`, 'i').test(derived.typeLine);
}

function recomputeTypeFlags(d: DerivedCardState): void {
  const tl = d.typeLine || '';
  d.isCreature = /\bcreature\b/i.test(tl);
  d.isLand = /\bland\b/i.test(tl);
  d.isArtifact = /\bartifact\b/i.test(tl);
  d.isEnchantment = /\benchantment\b/i.test(tl);
  d.isPlaneswalker = /\bplaneswalker\b/i.test(tl);
  d.isLegendary = /\blegendary\b/i.test(tl);
  d.isAura = /\baura\b/i.test(tl);
  d.isBasicLand = d.isLand && /\bbasic\b/i.test(tl);
}

function effectAppliesToEntry(eff: ActiveContinuousEffect, entry: WorkingEntry): boolean {
  const { card, derived } = entry;
  const srcSeat = eff.sourceSeat;

  switch (eff.scope) {
    case 'self':
      return card.id === eff.sourceCardId;
    case 'specific_card':
      return card.id === eff.targetCardId;
    case 'attached_host':
      return Boolean(eff.attachedHostId && card.id === eff.attachedHostId);
    case 'nonbasic_lands':
      return derived.isLand && !derived.isBasicLand;
    case 'all_lands':
      return derived.isLand;
    case 'all_permanents':
      return true;
    case 'other_non_aura_enchantments':
      return derived.isEnchantment && !derived.isAura && card.id !== eff.sourceCardId;
    case 'all_creatures':
      return derived.isCreature && cardMatchesSubtypeOrQuality(derived, eff.subtype);
    case 'your_creatures':
      return derived.isCreature && derived.controllerSeat === srcSeat && cardMatchesSubtypeOrQuality(derived, eff.subtype);
    case 'other_your_creatures':
      return derived.isCreature && derived.controllerSeat === srcSeat && card.id !== eff.sourceCardId && cardMatchesSubtypeOrQuality(derived, eff.subtype);
    case 'opponent_creatures':
      return derived.isCreature && derived.controllerSeat !== srcSeat && cardMatchesSubtypeOrQuality(derived, eff.subtype);
    default:
      return false;
  }
}

/**
 * CR 613.8 Dependency Check inside a single layer:
 * Returns true if effect A depends on effect B:
 *   - Applying B changes the existence of A (e.g., Blood Moon removes Urborg's ability in Layer 4!)
 *   - Applying B changes what objects A applies to (e.g., Mycosynth Lattice / Opalescence adding types)
 */
function effectADependsOnB(
  effA: ActiveContinuousEffect,
  effB: ActiveContinuousEffect,
  byId: Map<string, WorkingEntry>
): boolean {
  if (effA.id === effB.id) return false;
  if (effA.layer !== effB.layer || effA.sublayer !== effB.sublayer) return false;

  // Case 1 (CR 613.8a): Applying B removes the ability that generates A!
  // Classic MTG Judge Case: Urborg (L4) depends on Blood Moon (L4) because Blood Moon
  // turns nonbasic lands (including Urborg!) into Mountains and removes their land abilities!
  if (effA.layer === 4 && effA.auto && effA.sourceCardId && effB.removeLandAbilities) {
    const srcA = byId.get(effA.sourceCardId);
    if (srcA && effectAppliesToEntry(effB, srcA)) {
      return true;
    }
  }

  // Case 2 (CR 613.8b): Applying B adds a type/subtype that changes which objects A applies to
  if (effA.layer === 4 && effB.addType) {
    if (effB.addType === 'Creature' && (effA.scope.includes('creature'))) return true;
    if (effB.addType === 'Artifact' && effA.subtype === 'artifact') return true;
    if (effB.addType === 'Enchantment' && effA.subtype === 'enchantment') return true;
  }

  // Case 3 (CR 613.8): In Layer 6, if B removes all abilities from A's source, A depends on B!
  if (effA.layer === 6 && effA.auto && effA.sourceCardId && effB.removeAllAbilities) {
    const srcA = byId.get(effA.sourceCardId);
    if (srcA && effectAppliesToEntry(effB, srcA)) {
      return true;
    }
  }

  return false;
}

/**
 * CR 613.8 Topological Dependency + Timestamp Sort for effects within one layer/sublayer.
 * If a dependency loop occurs (CR 613.8b), breaks the cycle by timestamp order!
 */
function sortLayerEffectsByDependencyAndTimestamp(
  effects: ActiveContinuousEffect[],
  byId: Map<string, WorkingEntry>
): ActiveContinuousEffect[] {
  const remaining = [...effects].sort((a, b) => a.timestamp - b.timestamp);
  const ordered: ActiveContinuousEffect[] = [];

  while (remaining.length > 0) {
    // Pick the earliest-timestamp independent effect (not depending on any other remaining effect)
    let pickIdx = remaining.findIndex(cand =>
      !remaining.some(other => other.id !== cand.id && effectADependsOnB(cand, other, byId))
    );
    // If dependency loop exists, CR 613.8b says apply in timestamp order!
    if (pickIdx === -1) pickIdx = 0;
    const [picked] = remaining.splice(pickIdx, 1);
    ordered.push(picked);
  }

  return ordered;
}

export function evaluateLayers(state: GameState): DerivedBoardState {
  const byId = new Map<string, WorkingEntry>();
  const activeEffects: ActiveContinuousEffect[] = [];
  const activeReplacements: ActiveReplacementEffect[] = [];
  const disabledSet = new Set(state.disabledEffectIds || []);

  // Collect all battlefield permanents in deterministic order
  const entries: WorkingEntry[] = [];
  const bfCardIds: string[] = [];
  for (const player of state.players) {
    for (const cid of player.zones.battlefield) {
      if (state.cards[cid]) bfCardIds.push(cid);
    }
  }

  // Layer 1a/1b: Base characteristics (including Face-Down 2/2 & DFC active face)
  for (const cid of bfCardIds) {
    const card = state.cards[cid];
    const face = card.faces && card.faces[card.activeFaceIndex || 0];
    const dsl = card.faceDown
      ? {
          schemaVersion: 1 as const,
          keywords: [],
          toxicValue: 0,
          cantBeBlocked: false,
          continuousEffects: [],
          replacementEffects: [],
          triggers: [],
          activatedAbilities: []
        }
      : compileCardDSL(card);

    let baseP: number | null = null;
    let baseT: number | null = null;
    let baseTypeLine = card.faceDown ? 'Creature' : (face ? face.typeLine : card.typeLine);
    const dispName = card.faceDown ? 'Face-Down 2/2' : (face ? face.name : card.name);

    if (card.faceDown) {
      baseP = 2;
      baseT = 2;
    } else {
      // CR 712.8: When a DFC face is active, NEVER inherit front-face P/T onto a non-creature back face (e.g. Planeswalker)!
      const rawP = face ? face.power : card.basePower;
      const rawT = face ? face.toughness : card.baseToughness;
      baseP = parseBasePTNumber(rawP);
      baseT = parseBasePTNumber(rawT);
      if ((baseP === null || baseT === null) && /\bcreature\b/i.test(baseTypeLine)) {
        const namePt = String(dispName).match(/\b(\d+)\s*\/\s*(\d+)\b/);
        if (namePt) {
          baseP = parseInt(namePt[1], 10);
          baseT = parseInt(namePt[2], 10);
        }
      }
    }

    const loyaltyVal =
      card.counters.Loyalty !== undefined
        ? card.counters.Loyalty
        : (parseBasePTNumber(face ? face.loyalty : card.baseLoyalty) || 0);

    const derived: DerivedCardState = {
      cardId: card.id,
      controllerSeat: card.controllerSeat,
      name: dispName,
      typeLine: baseTypeLine,
      colors: card.faceDown ? [] : [...(face?.colors ?? card.colors ?? [])],
      basePower: baseP,
      baseToughness: baseT,
      power: baseP,
      toughness: baseT,
      hasPT: baseP !== null && baseT !== null,
      keywords: [],
      protections: card.faceDown ? [] : [...(dsl.protections || [])],
      wardCost: card.faceDown ? undefined : dsl.wardCost,
      toxicValue: dsl.toxicValue,
      cantBeBlocked: dsl.cantBeBlocked,
      abilitiesRemoved: false,
      loyalty: loyaltyVal,
      damage: card.damage || 0,
      appliedEffects: [],
      isCreature: false,
      isLand: false,
      isArtifact: false,
      isEnchantment: false,
      isPlaneswalker: false,
      isLegendary: false,
      isAura: false,
      isBasicLand: false
    };
    recomputeTypeFlags(derived);

    const entry: WorkingEntry = {
      card,
      derived,
      keywordsSet: new Set(dsl.keywords)
    };
    byId.set(card.id, entry);
    entries.push(entry);

    if (!card.faceDown) {
      for (const ce of dsl.continuousEffects) {
        const effId = `auto_${card.id}_${ce.subId}`;
        activeEffects.push({
          ...ce,
          id: effId,
          auto: true,
          enabled: !disabledSet.has(effId),
          sourceCardId: card.id,
          sourceName: dispName,
          sourceSeat: card.controllerSeat,
          attachedHostId: card.attachedTo,
          duration: 'static',
          timestamp: card.timestamp
        });
      }
      for (const rep of dsl.replacementEffects) {
        activeReplacements.push({
          ...rep,
          id: `rep_${card.id}_${rep.subId}`,
          sourceCardId: card.id,
          sourceName: dispName,
          sourceSeat: card.controllerSeat,
          timestamp: card.timestamp
        });
      }
    }
  }

  // Merge manual continuous effects
  for (const me of state.manualContinuousEffects || []) {
    activeEffects.push({
      ...me,
      auto: false,
      enabled: me.enabled !== false && !disabledSet.has(me.id)
    });
  }

  const enabledEffects = activeEffects.filter(e => e.enabled);

  // Helper: check if an auto effect's source permanent has already lost its abilities!
  const isSourceActive = (eff: ActiveContinuousEffect): boolean => {
    if (!eff.auto || !eff.sourceCardId) return true;
    const src = byId.get(eff.sourceCardId);
    return !(src && src.derived.abilitiesRemoved);
  };

  // Track sources whose effects already started applying in Layers 1-6 (CR 613.6!)
  // Once a multi-layer static ability (like Opalescence L4+L7b or Humility L6+L7b) has begun applying,
  // removing that ability in Layer 6 does NOT prevent its later sublayer from finishing!
  const startedInEarlierLayer = new Set<string>();

  // Layer 2: Control-changing effects
  const layer2 = sortLayerEffectsByDependencyAndTimestamp(
    enabledEffects.filter(e => e.layer === 2),
    byId
  );
  for (const eff of layer2) {
    if (eff.setControllerSeat === undefined) continue;
    for (const entry of entries) {
      if (!effectAppliesToEntry(eff, entry)) continue;
      entry.derived.controllerSeat = eff.setControllerSeat;
      entry.derived.appliedEffects.push(`L2: ${eff.sourceName} (control -> S${eff.setControllerSeat + 1})`);
      if (eff.sourceCardId) startedInEarlierLayer.add(eff.sourceCardId);
    }
  }

  // Refresh sourceSeat on auto effects after Layer 2 control changes!
  for (const eff of enabledEffects) {
    if (eff.auto && eff.sourceCardId) {
      const src = byId.get(eff.sourceCardId);
      if (src) eff.sourceSeat = src.derived.controllerSeat;
    }
  }

  // Layer 4: Type-changing effects (CR 613.8 dependency-sorted!)
  const layer4 = sortLayerEffectsByDependencyAndTimestamp(
    enabledEffects.filter(e => e.layer === 4),
    byId
  );
  for (const eff of layer4) {
    if (!isSourceActive(eff)) continue; // e.g., Blood Moon silenced Urborg!
    for (const entry of entries) {
      if (!effectAppliesToEntry(eff, entry)) continue;
      const d = entry.derived;
      if (eff.setLandSubtype) {
        d.typeLine = `Land — ${eff.setLandSubtype}`;
        if (eff.removeLandAbilities) d.abilitiesRemoved = true;
        recomputeTypeFlags(d);
        d.appliedEffects.push(`L4: ${eff.sourceName} (${eff.setLandSubtype})`);
        if (eff.sourceCardId) startedInEarlierLayer.add(eff.sourceCardId);
      } else if (eff.addLandSubtype) {
        const subs = eff.addLandSubtype.split(/\s+/);
        for (const s of subs) {
          if (!new RegExp(`\\b${s}\\b`, 'i').test(d.typeLine)) {
            d.typeLine = d.typeLine.includes('—') ? `${d.typeLine} ${s}` : `${d.typeLine} — ${s}`;
          }
        }
        recomputeTypeFlags(d);
        d.appliedEffects.push(`L4: ${eff.sourceName} (+${eff.addLandSubtype})`);
        if (eff.sourceCardId) startedInEarlierLayer.add(eff.sourceCardId);
      } else if (eff.addType) {
        if (!new RegExp(`\\b${eff.addType}\\b`, 'i').test(d.typeLine)) {
          d.typeLine = `${eff.addType} ${d.typeLine}`.trim();
          recomputeTypeFlags(d);
          d.appliedEffects.push(`L4: ${eff.sourceName} (+${eff.addType})`);
          if (eff.sourceCardId) startedInEarlierLayer.add(eff.sourceCardId);
        }
      }
    }
  }

  // Layer 5: Color-changing effects
  const layer5 = sortLayerEffectsByDependencyAndTimestamp(
    enabledEffects.filter(e => e.layer === 5),
    byId
  );
  for (const eff of layer5) {
    if (!isSourceActive(eff) || !eff.setColors) continue;
    for (const entry of entries) {
      if (!effectAppliesToEntry(eff, entry)) continue;
      entry.derived.colors = [...eff.setColors];
      entry.derived.appliedEffects.push(`L5: ${eff.sourceName}`);
      if (eff.sourceCardId) startedInEarlierLayer.add(eff.sourceCardId);
    }
  }

  // Layer 6: Ability-adding and ability-removing effects (CR 613.8 dependency + timestamp)
  const layer6 = sortLayerEffectsByDependencyAndTimestamp(
    enabledEffects.filter(e => e.layer === 6),
    byId
  );
  for (const eff of layer6) {
    if (!isSourceActive(eff)) continue;
    for (const entry of entries) {
      if (!effectAppliesToEntry(eff, entry)) continue;
      const d = entry.derived;
      if (eff.removeAllAbilities) {
        entry.keywordsSet.clear();
        d.protections = [];
        d.wardCost = undefined;
        d.cantBeBlocked = false;
        d.toxicValue = 0;
        d.abilitiesRemoved = true;
        d.appliedEffects.push(`L6: ${eff.sourceName} (loses abilities)`);
        if (eff.sourceCardId) startedInEarlierLayer.add(eff.sourceCardId);
      }
      if (eff.addKeywords && eff.addKeywords.length) {
        for (const kw of eff.addKeywords) {
          entry.keywordsSet.add(kw);
          if (kw === 'Unblockable') d.cantBeBlocked = true;
        }
        d.appliedEffects.push(`L6: ${eff.sourceName} (+${eff.addKeywords.join(', ')})`);
        if (eff.sourceCardId) startedInEarlierLayer.add(eff.sourceCardId);
      }
    }
  }

  // Layer 7b: Base P/T setting effects (CR 613.6: effects that already began in L4/L6 finish in L7b!)
  const isSourceActiveIn7b = (eff: ActiveContinuousEffect): boolean => {
    if (eff.sourceCardId && startedInEarlierLayer.has(eff.sourceCardId)) return true;
    return isSourceActive(eff);
  };

  const layer7b = sortLayerEffectsByDependencyAndTimestamp(
    enabledEffects.filter(e => e.layer === 7 && e.sublayer === '7b'),
    byId
  );
  for (const eff of layer7b) {
    if (!isSourceActiveIn7b(eff)) continue;
    for (const entry of entries) {
      if (!effectAppliesToEntry(eff, entry)) continue;
      const d = entry.derived;
      if (eff.ptEqualsManaValue) {
        const mv = entry.card.manaValue || 0;
        d.power = mv;
        d.toughness = mv;
        d.hasPT = true;
        d.appliedEffects.push(`L7b: ${eff.sourceName} (base ${mv}/${mv})`);
      } else if (eff.setPower !== undefined && eff.setToughness !== undefined) {
        d.power = eff.setPower;
        d.toughness = eff.setToughness;
        d.hasPT = true;
        d.appliedEffects.push(`L7b: ${eff.sourceName} (base ${eff.setPower}/${eff.setToughness})`);
      }
    }
  }

  // Manual base P/T override via card.ptMod (e.g., "4/4")
  for (const entry of entries) {
    if (!entry.card.ptMod) continue;
    const pm = parsePtModString(entry.card.ptMod);
    if (pm.setP !== null && pm.setT !== null) {
      entry.derived.power = pm.setP;
      entry.derived.toughness = pm.setT;
      entry.derived.hasPT = true;
      entry.derived.appliedEffects.push(`L7b: Override (${pm.setP}/${pm.setT})`);
    }
    pm.extraKeywords.forEach(kw => entry.keywordsSet.add(kw));
  }

  // Layer 7c: P/T modifications (Anthems, Lords, Equipment, Auras, Counters, Temp Buffs)
  const layer7c = sortLayerEffectsByDependencyAndTimestamp(
    enabledEffects.filter(e => e.layer === 7 && (!e.sublayer || e.sublayer === '7c')),
    byId
  );
  for (const eff of layer7c) {
    if (!isSourceActive(eff)) continue; // CR 613.6: Silenced Elesh Norn does NOT apply -2/-2!
    const mp = eff.modPower || 0;
    const mt = eff.modToughness || 0;
    if (mp === 0 && mt === 0) continue;
    for (const entry of entries) {
      if (!entry.derived.hasPT) continue;
      if (!effectAppliesToEntry(eff, entry)) continue;
      entry.derived.power = (entry.derived.power || 0) + mp;
      entry.derived.toughness = (entry.derived.toughness || 0) + mt;
      const sp = mp >= 0 ? `+${mp}` : `${mp}`;
      const st = mt >= 0 ? `+${mt}` : `${mt}`;
      entry.derived.appliedEffects.push(`L7c: ${eff.sourceName} (${sp}/${st})`);
    }
  }

  // Layer 7c Counters (+1/+1 and -1/-1) & temp ptMod deltas
  for (const entry of entries) {
    const d = entry.derived;
    if (!d.hasPT) continue;
    const plus = Math.max(0, entry.card.counters['+1/+1'] || 0);
    const minus = Math.max(0, entry.card.counters['-1/-1'] || 0);
    if (plus > 0) {
      d.power = (d.power || 0) + plus;
      d.toughness = (d.toughness || 0) + plus;
      d.appliedEffects.push(`L7c: ${plus}× +1/+1 counter`);
    }
    if (minus > 0) {
      d.power = (d.power || 0) - minus;
      d.toughness = (d.toughness || 0) - minus;
      d.appliedEffects.push(`L7c: ${minus}× -1/-1 counter`);
    }
    if (entry.card.ptMod) {
      const pm = parsePtModString(entry.card.ptMod);
      if (pm.modP !== 0 || pm.modT !== 0) {
        d.power = (d.power || 0) + pm.modP;
        d.toughness = (d.toughness || 0) + pm.modT;
        d.appliedEffects.push(`L7c: Temp buff (${entry.card.ptMod})`);
      }
    }
  }

  // Layer 7d: P/T Switching effects
  const layer7d = sortLayerEffectsByDependencyAndTimestamp(
    enabledEffects.filter(e => e.layer === 7 && e.sublayer === '7d'),
    byId
  );
  for (const eff of layer7d) {
    if (!isSourceActive(eff)) continue;
    for (const entry of entries) {
      const d = entry.derived;
      if (!d.hasPT) continue;
      if (!effectAppliesToEntry(eff, entry)) continue;
      const tmp = d.power;
      d.power = d.toughness;
      d.toughness = tmp;
      d.appliedEffects.push(`L7d: ${eff.sourceName} (P/T switched)`);
    }
  }

  // Finalize output map & filter activeReplacements to non-silenced sources
  const byCardId: Record<string, DerivedCardState> = {};
  for (const entry of entries) {
    entry.derived.keywords = Array.from(entry.keywordsSet);
    byCardId[entry.card.id] = entry.derived;
  }

  const liveReplacements = activeReplacements.filter(rep => {
    const src = byCardId[rep.sourceCardId];
    return !(src && src.abilitiesRemoved);
  });

  return {
    byCardId,
    activeEffects,
    activeReplacements: liveReplacements
  };
}
