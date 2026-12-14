// ============================================================================
// @mind-sculptor/engine — Strict Declarative Card DSL Schema Validator
// Ensures hand-authored, compiled, or LLM-generated CardDSL JSON is valid.
// ============================================================================

import type { CardDSL } from '../types/index.js';

export interface SchemaValidationResult {
  valid: boolean;
  errors: string[];
}

const VALID_LAYERS = new Set([1, 2, 3, 4, 5, 6, 7]);
const VALID_SUBLAYERS = new Set(['1a', '1b', '7a', '7b', '7c', '7d']);
const VALID_SCOPES = new Set([
  'self', 'attached_host', 'your_creatures', 'other_your_creatures',
  'opponent_creatures', 'all_creatures', 'nonbasic_lands', 'all_lands',
  'all_permanents', 'other_non_aura_enchantments', 'specific_card'
]);
const VALID_REP_EVENTS = new Set(['DRAW', 'DAMAGE', 'CREATE_TOKEN', 'ADD_COUNTERS', 'ZONE_CHANGE']);
const VALID_REP_ACTIONS = new Set(['EXILE_INSTEAD', 'DOUBLE', 'ADD_ONE', 'PREVENT_ALL', 'HALVE_ROUND_UP', 'SKIP_EVENT']);

export function validateCardDSL(input: unknown): SchemaValidationResult {
  const errors: string[] = [];
  if (!input || typeof input !== 'object') {
    return { valid: false, errors: ['CardDSL must be an object.'] };
  }
  const d = input as Partial<CardDSL>;
  if (d.schemaVersion !== 1) errors.push(`schemaVersion must be 1 (got ${String(d.schemaVersion)}).`);
  if (!Array.isArray(d.keywords)) errors.push('keywords must be an array.');
  if (typeof d.toxicValue !== 'number' || d.toxicValue < 0) errors.push('toxicValue must be a non-negative number.');
  if (typeof d.cantBeBlocked !== 'boolean') errors.push('cantBeBlocked must be a boolean.');

  if (!Array.isArray(d.continuousEffects)) {
    errors.push('continuousEffects must be an array.');
  } else {
    d.continuousEffects.forEach((ce, idx) => {
      if (!ce.subId) errors.push(`continuousEffects[${idx}].subId is required.`);
      if (!VALID_LAYERS.has(ce.layer)) errors.push(`continuousEffects[${idx}].layer must be 1..7.`);
      if (ce.sublayer && !VALID_SUBLAYERS.has(ce.sublayer)) errors.push(`continuousEffects[${idx}].sublayer invalid: ${ce.sublayer}`);
      if (!VALID_SCOPES.has(ce.scope)) errors.push(`continuousEffects[${idx}].scope invalid: ${ce.scope}`);
      if (!ce.summary) errors.push(`continuousEffects[${idx}].summary is required.`);
    });
  }

  if (!Array.isArray(d.replacementEffects)) {
    errors.push('replacementEffects must be an array.');
  } else {
    d.replacementEffects.forEach((re, idx) => {
      if (!re.subId) errors.push(`replacementEffects[${idx}].subId is required.`);
      if (!VALID_REP_EVENTS.has(re.eventKind)) errors.push(`replacementEffects[${idx}].eventKind invalid: ${re.eventKind}`);
      if (!VALID_REP_ACTIONS.has(re.action)) errors.push(`replacementEffects[${idx}].action invalid: ${re.action}`);
      if (!re.summary) errors.push(`replacementEffects[${idx}].summary is required.`);
    });
  }

  if (!Array.isArray(d.triggers)) {
    errors.push('triggers must be an array.');
  } else {
    d.triggers.forEach((tr, idx) => {
      if (!tr.triggerKey) errors.push(`triggers[${idx}].triggerKey is required.`);
      if (!tr.event) errors.push(`triggers[${idx}].event is required.`);
      if (!tr.fullText) errors.push(`triggers[${idx}].fullText is required.`);
    });
  }

  if (!Array.isArray(d.activatedAbilities)) {
    errors.push('activatedAbilities must be an array.');
  }

  return { valid: errors.length === 0, errors };
}
