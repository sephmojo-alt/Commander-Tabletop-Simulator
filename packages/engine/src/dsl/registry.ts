// ============================================================================
// @mind-sculptor/engine — Curated & Generated Declarative CardDSL Registry
// Allows exact JSON overrides for complex cards without touching engine code.
// ============================================================================

import { validateCardDSL } from './schema.js';
import type { CardDSL } from '../types/index.js';

const cardDslRegistry = new Map<string, CardDSL>();

export function registerCardDSL(cardName: string, dsl: CardDSL): void {
  const check = validateCardDSL(dsl);
  if (!check.valid) {
    throw new Error(`Invalid CardDSL for "${cardName}": ${check.errors.join('; ')}`);
  }
  cardDslRegistry.set(cardName.trim().toLowerCase(), structuredClone(dsl));
}

export function getRegisteredCardDSL(cardName: string): CardDSL | undefined {
  return cardDslRegistry.get(cardName.trim().toLowerCase());
}

export function listRegisteredCardDSLs(): string[] {
  return Array.from(cardDslRegistry.keys()).sort();
}

// Built-in curated overrides for iconic multi-mana / special-case cards
registerCardDSL('Sol Ring', {
  schemaVersion: 1,
  keywords: [],
  toxicValue: 0,
  cantBeBlocked: false,
  continuousEffects: [],
  replacementEffects: [],
  triggers: [],
  activatedAbilities: [
    {
      actIdx: 0,
      costText: '{T}',
      tapCost: true,
      sacSelf: false,
      isManaAbility: true,
      producesMana: ['C', 'C'],
      effectText: 'Add {C}{C}.'
    }
  ]
});

registerCardDSL('Arcane Signet', {
  schemaVersion: 1,
  keywords: [],
  toxicValue: 0,
  cantBeBlocked: false,
  continuousEffects: [],
  replacementEffects: [],
  triggers: [],
  activatedAbilities: [
    {
      actIdx: 0,
      costText: '{T}',
      tapCost: true,
      sacSelf: false,
      isManaAbility: true,
      producesCommanderIdentity: true,
      effectText: 'Add one mana of any color in your commander\'s color identity.'
    }
  ]
});
