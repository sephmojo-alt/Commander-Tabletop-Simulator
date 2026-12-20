// ============================================================================
// @mind-sculptor/engine — MTG Rules Nuances: Protection (DEBT — CR 702.16) & Ward (CR 702.21)
// ============================================================================

import type { AmountExprKind, CardObject, Color, DerivedCardState, GameState, InterveningIfKind, WardCostSpec } from '../types/index.js';

const COLOR_WORD_TO_CODE: Record<string, Color> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G'
};

/**
 * Parses Protection qualities from Oracle text (CR 702.16), e.g.:
 * - "Protection from red" -> ['red']
 * - "Protection from black and from red" -> ['black', 'red']
 * - "Protection from white and blue" -> ['white', 'blue']
 * - "Protection from all colors" -> ['white', 'blue', 'black', 'red', 'green']
 * - "Protection from multicolored" / "artifacts" / "creatures" / "everything"
 */
export function parseProtectionQualities(cleanText: string): string[] {
  const quals = new Set<string>();
  const re = /\bprotection\s+from\s+([^.,;\n]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleanText || '')) !== null) {
    const body = m[1].toLowerCase().trim();
    if (/\beverything\b/.test(body)) {
      quals.add('everything');
      continue;
    }
    if (/\ball colors\b|\beach color\b/.test(body)) {
      ['white', 'blue', 'black', 'red', 'green'].forEach(c => quals.add(c));
    }
    const parts = body.split(/\s+and\s+(?:from\s+)?|,\s*(?:from\s+)?/);
    for (const raw of parts) {
      const p = raw.replace(/^from\s+/, '').trim();
      if (!p) continue;
      if (['white', 'blue', 'black', 'red', 'green', 'colorless', 'multicolored', 'monocolored'].includes(p)) {
        quals.add(p);
      } else if (/^artifacts?$/.test(p)) {
        quals.add('artifacts');
      } else if (/^creatures?$/.test(p)) {
        quals.add('creatures');
      } else if (/^enchantments?$/.test(p)) {
        quals.add('enchantments');
      } else if (/^instants?$/.test(p)) {
        quals.add('instants');
      } else if (/^sorcer(?:y|ies)$/.test(p)) {
        quals.add('sorceries');
      } else if (/^planeswalkers?$/.test(p)) {
        quals.add('planeswalkers');
      }
    }
  }
  return Array.from(quals);
}

/**
 * Parses Ward cost from Oracle text (CR 702.21), e.g.:
 * - "Ward {2}" -> { mana: '{2}', label: '{2}' }
 * - "Ward {1}{U}" -> { mana: '{1}{U}', label: '{1}{U}' }
 * - "Ward—Pay 3 life." -> { life: 3, label: 'Pay 3 life' }
 */
export function parseWardCost(cleanText: string): WardCostSpec | undefined {
  const txt = String(cleanText || '');
  const manaMatch = txt.match(/\bward\s+((?:\{[^}]+\})+)/i);
  if (manaMatch) {
    return { mana: manaMatch[1], label: manaMatch[1] };
  }
  const lifeMatch = txt.match(/\bward\s*[—–-]\s*pay\s+(\d+)\s+life\b/i);
  if (lifeMatch) {
    const life = parseInt(lifeMatch[1], 10) || 1;
    return { life, label: `Pay ${life} life` };
  }
  return undefined;
}

/**
 * CR 702.16: Returns true if `target` has Protection from `source` (DEBT: Damage, Enchant/Equip, Block, Target).
 */
export function hasProtectionFrom(
  target: Pick<DerivedCardState, 'protections'> | undefined,
  source:
    | Pick<CardObject, 'colors' | 'typeLine' | 'faces' | 'activeFaceIndex'>
    | Pick<CardObject, 'colors' | 'typeLine'>
    | Pick<DerivedCardState, 'colors' | 'typeLine'>
    | undefined
): boolean {
  if (!target?.protections?.length || !source) return false;
  const srcWithFaces = source as Partial<Pick<CardObject, 'faces' | 'activeFaceIndex'>>;
  const face = srcWithFaces.faces?.[srcWithFaces.activeFaceIndex || 0];
  const colors = (face?.colors && face.colors.length ? face.colors : source.colors) || [];
  const tl = String(face?.typeLine || source.typeLine || '').toLowerCase();

  for (const q of target.protections) {
    if (q === 'everything') return true;
    const code = COLOR_WORD_TO_CODE[q];
    if (code && colors.includes(code)) return true;
    if (q === 'colorless' && colors.length === 0) return true;
    if (q === 'multicolored' && colors.length >= 2) return true;
    if (q === 'monocolored' && colors.length === 1) return true;
    if (q === 'artifacts' && /\bartifact\b/.test(tl)) return true;
    if (q === 'creatures' && /\bcreature\b/.test(tl)) return true;
    if (q === 'enchantments' && /\benchantment\b/.test(tl)) return true;
    if (q === 'instants' && /\binstant\b/.test(tl)) return true;
    if (q === 'sorceries' && /\bsorcery\b/.test(tl)) return true;
    if (q === 'planeswalkers' && /\bplaneswalker\b/.test(tl)) return true;
  }
  return false;
}

/**
 * CR 603.4: Evaluates an intervening-if trigger condition (checked both when triggering and when resolving).
 */
export function evaluateInterveningIf(
  state: GameState,
  controllerSeat: number,
  cond: InterveningIfKind | undefined,
  sourceCardId?: string
): boolean {
  if (!cond) return true;
  if (cond === 'self_is_tapped') {
    return Boolean(sourceCardId && state.cards[sourceCardId]?.tapped);
  }
  const h = state.turnHistory;
  if (!h) return false;
  switch (cond) {
    case 'gained_life_this_turn':
      return (h.lifeGainedThisTurn[controllerSeat] || 0) > 0;
    case 'creature_died_this_turn':
      return h.creaturesDiedThisTurn > 0;
    case 'attacked_this_turn':
      return Boolean(h.attackedThisTurn[controllerSeat]);
    case 'cast_two_spells_this_turn':
      return (h.spellsCastThisTurn[controllerSeat] || 0) >= 2;
    default:
      return true;
  }
}

/**
 * Evaluates a dynamic "for each" / "equal to" quantity expression at resolution time.
 */
export function evaluateAmountExpr(
  state: GameState,
  controllerSeat: number,
  expr: AmountExprKind | undefined,
  fallback = 1
): number {
  if (!expr) return fallback;
  const player = state.players[controllerSeat];
  if (!player) return fallback;
  switch (expr) {
    case 'creatures_you_control':
      return player.zones.battlefield.filter(cid => state.derived.byCardId[cid]?.isCreature).length;
    case 'artifacts_you_control':
      return player.zones.battlefield.filter(cid => state.derived.byCardId[cid]?.isArtifact).length;
    case 'opponents':
      return state.players.filter(p => p.seatIdx !== controllerSeat && !p.lost).length;
    case 'cards_in_hand':
      return player.zones.hand.length;
    default:
      return fallback;
  }
}
