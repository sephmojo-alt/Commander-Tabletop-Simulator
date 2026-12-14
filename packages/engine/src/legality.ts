// ============================================================================
// @mind-sculptor/engine — Format Legality & Decklist Validator
// ============================================================================

import { FORMAT_RULES } from './state.js';
import type { Color, GameFormat } from './types/index.js';

export interface DeckCardEntry {
  name: string;
  quantity: number;
  isCommander?: boolean;
  isSideboard?: boolean;
  typeLine?: string;
  colorIdentity?: Color[];
  legalities?: Record<string, string>;
}

export interface LegalityReport {
  valid: boolean;
  format: GameFormat;
  mainCount: number;
  sideboardCount: number;
  commanderCount: number;
  errors: string[];
  warnings: string[];
}

const BASIC_LAND_NAMES = new Set([
  'plains', 'island', 'swamp', 'mountain', 'forest', 'wastes',
  'snow-covered plains', 'snow-covered island', 'snow-covered swamp',
  'snow-covered mountain', 'snow-covered forest'
]);

const SCRYFALL_LEGALITY_KEY: Partial<Record<GameFormat, string>> = {
  COMMANDER_4: 'commander',
  COMMANDER_1V1: 'commander',
  MODERN: 'modern',
  STANDARD: 'standard',
  LEGACY: 'legacy',
  PREMODERN: 'premodern',
  PAUPER: 'pauper'
};

export function validateDeckLegality(format: GameFormat, entries: DeckCardEntry[]): LegalityReport {
  const rules = FORMAT_RULES[format];
  const errors: string[] = [];
  const warnings: string[] = [];

  const commanders = entries.filter(e => e.isCommander);
  const sideboard = entries.filter(e => e.isSideboard);
  const main = entries.filter(e => !e.isSideboard);

  const mainCount = main.reduce((sum, e) => sum + e.quantity, 0);
  const sideboardCount = sideboard.reduce((sum, e) => sum + e.quantity, 0);
  const commanderCount = commanders.reduce((sum, e) => sum + e.quantity, 0);

  if (rules.exactDeckSize !== undefined) {
    if (mainCount !== rules.exactDeckSize) {
      errors.push(`${rules.label} requires exactly ${rules.exactDeckSize} cards (found ${mainCount}).`);
    }
  } else if (mainCount < rules.minDeckSize) {
    errors.push(`${rules.label} requires at least ${rules.minDeckSize} main-deck cards (found ${mainCount}).`);
  }

  if (rules.hasCommander && commanderCount === 0) {
    errors.push(`${rules.label} requires at least 1 designated Commander.`);
  }
  if (!rules.hasSideboard && sideboardCount > 0) {
    warnings.push(`${rules.label} does not use a sideboard (${sideboardCount} sideboard cards ignored).`);
  } else if (rules.hasSideboard && format !== 'LIMITED' && format !== 'SANDBOX' && sideboardCount > 15) {
    errors.push(`Sideboard cannot exceed 15 cards (found ${sideboardCount}).`);
  }

  // Color identity check for Commander formats
  const cmdIdentity = new Set<Color>();
  if (rules.hasCommander) {
    for (const c of commanders) {
      (c.colorIdentity || []).forEach(col => cmdIdentity.add(col));
    }
  }

  // Copy limit & Scryfall format legality checks
  const countsByName = new Map<string, number>();
  const legalityKey = SCRYFALL_LEGALITY_KEY[format];

  for (const e of entries) {
    const lowName = e.name.trim().toLowerCase();
    countsByName.set(lowName, (countsByName.get(lowName) || 0) + e.quantity);

    if (rules.hasCommander && commanders.length > 0 && !e.isSideboard) {
      const outside = (e.colorIdentity || []).filter(col => !cmdIdentity.has(col));
      if (outside.length > 0) {
        errors.push(`${e.name} has color identity {${outside.join(',')}} outside your Commander's identity.`);
      }
    }

    if (legalityKey && e.legalities && e.legalities[legalityKey] && e.legalities[legalityKey] !== 'legal' && e.legalities[legalityKey] !== 'restricted') {
      errors.push(`${e.name} is ${e.legalities[legalityKey]} in ${rules.label}.`);
    }
  }

  for (const [lowName, qty] of countsByName) {
    if (BASIC_LAND_NAMES.has(lowName)) continue;
    if (qty > rules.maxCopies) {
      errors.push(`Too many copies of "${lowName}" (${qty} > max ${rules.maxCopies} in ${rules.label}).`);
    }
  }

  return {
    valid: errors.length === 0,
    format,
    mainCount,
    sideboardCount,
    commanderCount,
    errors,
    warnings
  };
}
