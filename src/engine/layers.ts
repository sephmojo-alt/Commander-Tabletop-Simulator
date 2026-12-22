/**
 * Commander Tabletop Simulator — Rule 613 Layer 1-7 Characteristic Evaluator
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 * Recomputes `computed` (`copiable`, `effective`, `controllerId`, `appliedEffects`)
 * from printed `base` (or `backFace` when transformed) on every state evaluation.
 */

import { matchesObjectFilter } from './search';
import {
  CardType,
  CounterType,
  Layer,
  Zone,
  type CardCharacteristics,
  type CardObject,
  type ComputedCharacteristics,
  type ContinuousEffect,
  type GameState,
  type LayerApplicationRecord,
  type ObjectId,
} from './types';

const LAYER_ORDER: readonly Layer[] = [
  Layer.L1a_Copy,
  Layer.L1b_FaceDown,
  Layer.L2_Control,
  Layer.L3_Text,
  Layer.L4_Type,
  Layer.L5_Color,
  Layer.L6_Ability,
  Layer.L7a_CDA,
  Layer.L7b_SetPT,
  Layer.L7c_ModifyPT,
  Layer.L7d_SwitchPT,
];

export function evaluateObjectCharacteristics(
  state: GameState,
  objectId: ObjectId,
): ComputedCharacteristics | null {
  const obj = state.objects[objectId];
  if (!obj) return null;

  let effective: CardCharacteristics =
    obj.isTransformed && obj.backFace ? { ...obj.backFace } : { ...obj.base };
  let copiable: CardCharacteristics = { ...effective };
  let controllerId = obj.controllerId;
  const appliedEffects: LayerApplicationRecord[] = [];

  for (const layer of LAYER_ORDER) {
    const layerEffects: ContinuousEffect[] = state.continuousEffects
      .filter((e) => e.layer === layer)
      .sort((a, b) => a.timestamp - b.timestamp);

    for (const eff of layerEffects) {
      const proxyObj: CardObject = {
        ...obj,
        controllerId,
        computed: { copiable, effective, controllerId, appliedEffects },
      };
      if (!matchesObjectFilter(state, proxyObj, eff.filter, eff.controllerId, eff.sourceId)) {
        continue;
      }

      const op = eff.operation;
      switch (op.layer) {
        case Layer.L1a_Copy: {
          const src = state.objects[op.copySourceId];
          if (src) {
            effective = { ...(src.computed?.copiable ?? src.base), ...(op.copyOverrides ?? {}) };
          }
          break;
        }
        case Layer.L1b_FaceDown:
          effective = {
            ...effective,
            name: '',
            colors: [],
            cardTypes: [CardType.Creature],
            subtypes: [],
            keywords: [],
            abilities: [],
            power: op.power,
            toughness: op.toughness,
          };
          break;
        case Layer.L2_Control:
          controllerId = op.newControllerId;
          break;
        case Layer.L3_Text:
          effective = {
            ...effective,
            oracleText: effective.oracleText.replaceAll(op.replaceFrom, op.replaceTo),
          };
          break;
        case Layer.L4_Type: {
          let cardTypes = op.setCardTypes ? [...op.setCardTypes] : [...effective.cardTypes];
          if (op.addCardTypes) {
            for (const t of op.addCardTypes) if (!cardTypes.includes(t)) cardTypes.push(t);
          }
          if (op.removeCardTypes) {
            cardTypes = cardTypes.filter((t) => !op.removeCardTypes!.includes(t));
          }
          let subtypes = op.setSubtypes ? [...op.setSubtypes] : [...effective.subtypes];
          if (op.addSubtypes) {
            for (const st of op.addSubtypes) if (!subtypes.includes(st)) subtypes.push(st);
          }
          if (op.removeSubtypes) {
            subtypes = subtypes.filter((st) => !op.removeSubtypes!.includes(st));
          }
          effective = { ...effective, cardTypes, subtypes };
          break;
        }
        case Layer.L5_Color: {
          let colors = op.setColors ? [...op.setColors] : [...effective.colors];
          if (op.addColors) {
            for (const c of op.addColors) if (!colors.includes(c)) colors.push(c);
          }
          if (op.removeColors) {
            colors = colors.filter((c) => !op.removeColors!.includes(c));
          }
          effective = { ...effective, colors };
          break;
        }
        case Layer.L6_Ability: {
          let keywords = op.removeAllAbilities ? [] : [...effective.keywords];
          let abilities = op.removeAllAbilities ? [] : [...effective.abilities];
          if (op.addKeywords) {
            for (const kw of op.addKeywords) if (!keywords.includes(kw)) keywords.push(kw);
          }
          if (op.removeKeywords) {
            keywords = keywords.filter((kw) => !op.removeKeywords!.includes(kw));
          }
          if (op.addAbilities) {
            abilities = [...abilities, ...op.addAbilities];
          }
          effective = { ...effective, keywords, abilities };
          break;
        }
        case Layer.L7b_SetPT:
          if (
            effective.cardTypes.includes(CardType.Creature) ||
            (effective.power !== null && effective.toughness !== null)
          ) {
            effective = { ...effective, power: op.power, toughness: op.toughness };
          }
          break;
        case Layer.L7c_ModifyPT:
          if (effective.power !== null && effective.toughness !== null) {
            effective = {
              ...effective,
              power: effective.power + op.powerDelta,
              toughness: effective.toughness + op.toughnessDelta,
            };
          }
          break;
        case Layer.L7d_SwitchPT:
          if (effective.power !== null && effective.toughness !== null) {
            effective = { ...effective, power: effective.toughness, toughness: effective.power };
          }
          break;
        case Layer.L7a_CDA:
          break;
      }

      appliedEffects.push({
        effectId: eff.id,
        sourceId: eff.sourceId,
        layer,
        timestamp: eff.timestamp,
        summary: `${layer}:${eff.id}`,
      });
    }

    if (layer === Layer.L1b_FaceDown) {
      copiable = { ...effective };
    }

    // Rule 613.4c: Apply +1/+1 and -1/-1 counters in sublayer 7c
    if (layer === Layer.L7c_ModifyPT && effective.power !== null && effective.toughness !== null) {
      const plus = obj.counters[CounterType.PlusOnePlusOne] ?? 0;
      const minus = obj.counters[CounterType.MinusOneMinusOne] ?? 0;
      const delta = plus - minus;
      if (delta !== 0) {
        effective = {
          ...effective,
          power: effective.power + delta,
          toughness: effective.toughness + delta,
        };
      }
    }
  }

  return { copiable, effective, controllerId, appliedEffects };
}

export function evaluateAllCharacteristics(state: GameState): GameState {
  if (state.battlefield.length === 0) return state;
  const nextObjects: Record<ObjectId, CardObject> = { ...state.objects };
  let changed = false;

  for (const id of state.battlefield) {
    const obj = nextObjects[id];
    if (!obj) continue;
    const computed = evaluateObjectCharacteristics(state, id);
    if (computed) {
      nextObjects[id] = { ...obj, computed };
      changed = true;
    }
  }

  return changed ? { ...state, objects: nextObjects } : state;
}
