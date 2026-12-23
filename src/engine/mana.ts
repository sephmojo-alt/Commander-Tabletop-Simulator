/**
 * Commander Tabletop Simulator — Mana Pool, Cost Calculation & Payment (Rule 601.2f & 605)
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 */

import { allocateEventId, allocateTimestamp } from './rng';
import { matchesObjectFilter } from './search';
import { createEmptyManaPool } from './state';
import {
  AbilityKind,
  ActionType,
  CardType,
  Color,
  CostComponentKind,
  CostModifierKind,
  EngineErrorCode,
  EventType,
  Keyword,
  ManaType,
  Supertype,
  Zone,
  type Action,
  type AlternativeCost,
  type CalculatedCost,
  type CardObject,
  type CostComponent,
  type CostModifier,
  type EngineError,
  type EngineResult,
  type GameEvent,
  type GameState,
  type ManaAbility,
  type ManaCost,
  type ManaPool,
  type ManaSpendContext,
  type ManaSpendRestriction,
  type PlayerId,
  type RestrictedManaUnit,
} from './types';
import { moveObjectToZone } from './zones';

/** CR 106.1a: The five colors of mana. Colorless (C) is explicitly NOT a color (CR 106.1b). */
export const FIVE_MANA_COLORS: readonly ManaType[] = [
  ManaType.White,
  ManaType.Blue,
  ManaType.Black,
  ManaType.Red,
  ManaType.Green,
];

const COLOR_TO_MANA_TYPE: Readonly<Record<Color, ManaType>> = {
  [Color.White]: ManaType.White,
  [Color.Blue]: ManaType.Blue,
  [Color.Black]: ManaType.Black,
  [Color.Red]: ManaType.Red,
  [Color.Green]: ManaType.Green,
};

/**
 * Returns the legal mana choices for a choice/any-color mana ability,
 * or `null` if the ability produces fixed mana with no choice required.
 * Enforces CR 106.1a/b: "mana of any color" ONLY allows W/U/B/R/G (never Colorless).
 */
export function getAllowedManaTypesForAbility(
  state: GameState,
  playerId: PlayerId,
  ability: ManaAbility,
): readonly ManaType[] | null {
  if (ability.restrictToCommanderIdentity) {
    const player = state.players[playerId];
    if (!player) return [];
    const allowed = new Set<ManaType>();
    for (const obj of Object.values(state.objects)) {
      if (obj.ownerId !== playerId || !obj.isCommander) continue;
      for (const c of obj.base.colorIdentity) {
        const mt = COLOR_TO_MANA_TYPE[c];
        if (mt) allowed.add(mt);
      }
      if (obj.backFace) {
        for (const c of obj.backFace.colorIdentity) {
          const mt = COLOR_TO_MANA_TYPE[c];
          if (mt) allowed.add(mt);
        }
      }
    }
    return FIVE_MANA_COLORS.filter((mt) => allowed.has(mt));
  }

  if (ability.allowedManaTypes && ability.allowedManaTypes.length > 0) {
    return ability.allowedManaTypes;
  }

  if (ability.canProduceAnyColor) {
    return FIVE_MANA_COLORS;
  }

  return null;
}

export const ZERO_MANA_COST: ManaCost = {
  generic: 0,
  W: 0,
  U: 0,
  B: 0,
  R: 0,
  G: 0,
  C: 0,
  xCount: 0,
  raw: '{0}',
};

const GENERIC_SPEND_ORDER: readonly ManaType[] = [
  ManaType.Colorless,
  ManaType.White,
  ManaType.Blue,
  ManaType.Black,
  ManaType.Red,
  ManaType.Green,
];

function appendEvent(
  state: GameState,
  partial: Omit<GameEvent, 'id' | 'timestamp' | 'turnNumber' | 'step'>,
): { readonly nextState: GameState; readonly event: GameEvent } {
  const evtAlloc = allocateEventId(state);
  const tsAlloc = allocateTimestamp(evtAlloc.nextState);
  const event: GameEvent = {
    id: evtAlloc.id,
    timestamp: tsAlloc.timestamp,
    turnNumber: state.turnNumber,
    step: state.step,
    ...partial,
  };
  return {
    nextState: {
      ...tsAlloc.nextState,
      eventLog: [...tsAlloc.nextState.eventLog, event],
    },
    event,
  };
}

function errorResult(state: GameState, code: EngineErrorCode, message: string): EngineResult {
  const err: EngineError = { code, message };
  return { nextState: state, events: [], errors: [err] };
}

export function parseManaCost(raw: string): ManaCost {
  let generic = 0;
  let W = 0;
  let U = 0;
  let B = 0;
  let R = 0;
  let G = 0;
  let C = 0;
  let xCount = 0;

  const regex = /\{([^}]+)\}/g;
  let match: RegExpExecArray | null = regex.exec(raw);
  while (match !== null) {
    const token = (match[1] ?? '').trim().toUpperCase();
    if (/^\d+$/.test(token)) {
      generic += parseInt(token, 10);
    } else if (token === 'W') {
      W += 1;
    } else if (token === 'U') {
      U += 1;
    } else if (token === 'B') {
      B += 1;
    } else if (token === 'R') {
      R += 1;
    } else if (token === 'G') {
      G += 1;
    } else if (token === 'C') {
      C += 1;
    } else if (token === 'X') {
      xCount += 1;
    }
    match = regex.exec(raw);
  }

  return { generic, W, U, B, R, G, C, xCount, raw };
}

export function getManaValue(cost: ManaCost | null, xValue = 0): number {
  if (!cost) {
    return 0;
  }
  const safeX = Math.max(0, xValue);
  return cost.generic + cost.W + cost.U + cost.B + cost.R + cost.G + cost.C + cost.xCount * safeX;
}

export function addManaToPool(
  pool: ManaPool,
  mana: Partial<Record<ManaType, number>>,
): ManaPool {
  return {
    W: pool.W + Math.max(0, mana[ManaType.White] ?? 0),
    U: pool.U + Math.max(0, mana[ManaType.Blue] ?? 0),
    B: pool.B + Math.max(0, mana[ManaType.Black] ?? 0),
    R: pool.R + Math.max(0, mana[ManaType.Red] ?? 0),
    G: pool.G + Math.max(0, mana[ManaType.Green] ?? 0),
    C: pool.C + Math.max(0, mana[ManaType.Colorless] ?? 0),
    ...(pool.restricted !== undefined ? { restricted: pool.restricted } : {}),
  };
}

function isPoolNonEmpty(pool: ManaPool): boolean {
  return (
    pool.W > 0 ||
    pool.U > 0 ||
    pool.B > 0 ||
    pool.R > 0 ||
    pool.G > 0 ||
    pool.C > 0 ||
    (pool.restricted?.length ?? 0) > 0
  );
}

export function emptyAllManaPools(state: GameState): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  let current = state;
  const emitted: GameEvent[] = [];

  for (const playerId of state.turnOrder) {
    const player = current.players[playerId];
    const hasRestricted = (player?.restrictedMana?.length ?? 0) > 0;
    if (!player || (!isPoolNonEmpty(player.manaPool) && !hasRestricted)) {
      continue;
    }
    current = {
      ...current,
      players: {
        ...current.players,
        [playerId]: {
          ...player,
          manaPool: createEmptyManaPool(),
          ...(hasRestricted ? { restrictedMana: [] } : {}),
        },
      },
    };
    const evt = appendEvent(current, {
      type: EventType.ManaEmptied,
      playerId,
    });
    current = evt.nextState;
    emitted.push(evt.event);
  }

  return { nextState: current, events: emitted };
}

export function calculateTotalCost(
  state: GameState,
  params: {
    readonly object: CardObject;
    readonly casterId: PlayerId;
    readonly fromZone: Zone;
    readonly xValue?: number;
    readonly alternativeCost?: AlternativeCost;
    readonly additionalCosts?: readonly CostComponent[];
    readonly costModifiers?: readonly CostModifier[];
  },
): CalculatedCost {
  const { object, casterId, fromZone, alternativeCost } = params;
  const xValue = Math.max(0, params.xValue ?? 0);
  const effective = object.computed?.effective ?? object.base;
  const baseCost = alternativeCost?.manaCost ?? effective.manaCost ?? ZERO_MANA_COST;

  let generic = baseCost.generic + baseCost.xCount * xValue;
  let W = baseCost.W;
  let U = baseCost.U;
  let B = baseCost.B;
  let R = baseCost.R;
  let G = baseCost.G;
  let C = baseCost.C;

  const additionalCosts: CostComponent[] = [
    ...(alternativeCost?.additionalCosts ?? []),
    ...(params.additionalCosts ?? []),
  ];

  // Fold any additional mana CostComponents into the payable mana cost
  for (const comp of additionalCosts) {
    if (comp.kind === CostComponentKind.Mana && comp.mana) {
      generic += comp.mana.generic + comp.mana.xCount * xValue;
      W += comp.mana.W;
      U += comp.mana.U;
      B += comp.mana.B;
      R += comp.mana.R;
      G += comp.mana.G;
      C += comp.mana.C;
    }
  }

  // Commander Tax (Rule 903.8): +2 generic per prior cast from the Command Zone
  let commanderTaxGeneric = 0;
  if (object.isCommander && fromZone === Zone.Command) {
    const caster = state.players[casterId];
    const priorCasts = caster?.commanderCastsFromCommandZone[object.cardInstanceKey] ?? 0;
    commanderTaxGeneric = priorCasts * 2;
    generic += commanderTaxGeneric;
  }

  const applicableModifiers = (params.costModifiers ?? []).filter(
    (mod) =>
      mod.appliesToFilter === undefined ||
      matchesObjectFilter(state, object, mod.appliesToFilter, casterId, mod.sourceId),
  );

  // Step 1: Increases
  for (const mod of applicableModifiers) {
    if (mod.kind === CostModifierKind.Increase && mod.manaDelta) {
      generic += Math.max(0, mod.manaDelta.generic ?? 0);
      W += Math.max(0, mod.manaDelta[ManaType.White] ?? 0);
      U += Math.max(0, mod.manaDelta[ManaType.Blue] ?? 0);
      B += Math.max(0, mod.manaDelta[ManaType.Black] ?? 0);
      R += Math.max(0, mod.manaDelta[ManaType.Red] ?? 0);
      G += Math.max(0, mod.manaDelta[ManaType.Green] ?? 0);
      C += Math.max(0, mod.manaDelta[ManaType.Colorless] ?? 0);
    }
  }

  // Step 2: Reductions (clamped >= 0)
  for (const mod of applicableModifiers) {
    if (mod.kind === CostModifierKind.Reduction && mod.manaDelta) {
      generic = Math.max(0, generic - Math.max(0, mod.manaDelta.generic ?? 0));
      W = Math.max(0, W - Math.max(0, mod.manaDelta[ManaType.White] ?? 0));
      U = Math.max(0, U - Math.max(0, mod.manaDelta[ManaType.Blue] ?? 0));
      B = Math.max(0, B - Math.max(0, mod.manaDelta[ManaType.Black] ?? 0));
      R = Math.max(0, R - Math.max(0, mod.manaDelta[ManaType.Red] ?? 0));
      G = Math.max(0, G - Math.max(0, mod.manaDelta[ManaType.Green] ?? 0));
      C = Math.max(0, C - Math.max(0, mod.manaDelta[ManaType.Colorless] ?? 0));
    }
  }

  // Step 3: Trinisphere-style MinimumTotal floor (Rule 601.2f)
  let totalManaValue = generic + W + U + B + R + G + C;
  for (const mod of applicableModifiers) {
    if (
      mod.kind === CostModifierKind.MinimumTotal &&
      mod.minimumManaValue !== undefined &&
      totalManaValue < mod.minimumManaValue
    ) {
      const diff = mod.minimumManaValue - totalManaValue;
      generic += diff;
      totalManaValue += diff;
    }
  }

  const mana: ManaCost = {
    generic,
    W,
    U,
    B,
    R,
    G,
    C,
    xCount: 0,
  };

  return {
    mana,
    additionalCosts,
    commanderTaxGeneric,
    totalManaValue,
    ...(alternativeCost !== undefined ? { alternativeCostUsed: alternativeCost.kind } : {}),
  };
}

export function payManaCost(pool: ManaPool, cost: ManaCost): ManaPool | null {
  if (
    pool.W < cost.W ||
    pool.U < cost.U ||
    pool.B < cost.B ||
    pool.R < cost.R ||
    pool.G < cost.G ||
    pool.C < cost.C
  ) {
    return null;
  }

  const remaining: Record<ManaType, number> = {
    [ManaType.White]: pool.W - cost.W,
    [ManaType.Blue]: pool.U - cost.U,
    [ManaType.Black]: pool.B - cost.B,
    [ManaType.Red]: pool.R - cost.R,
    [ManaType.Green]: pool.G - cost.G,
    [ManaType.Colorless]: pool.C - cost.C,
  };

  let genericToPay = cost.generic;
  for (const manaType of GENERIC_SPEND_ORDER) {
    if (genericToPay <= 0) break;
    const available = remaining[manaType];
    const spent = Math.min(available, genericToPay);
    remaining[manaType] = available - spent;
    genericToPay -= spent;
  }

  if (genericToPay > 0) {
    return null;
  }

  return {
    W: remaining[ManaType.White],
    U: remaining[ManaType.Blue],
    B: remaining[ManaType.Black],
    R: remaining[ManaType.Red],
    G: remaining[ManaType.Green],
    C: remaining[ManaType.Colorless],
    ...(pool.restricted !== undefined ? { restricted: pool.restricted } : {}),
  };
}

export function canPayManaCost(pool: ManaPool, cost: ManaCost): boolean {
  return payManaCost(pool, cost) !== null;
}

/**
 * CR 106.6: Determines whether a single restricted mana unit is legal to spend in `context`.
 */
export function canRestrictedManaPayContext(
  restriction: ManaSpendRestriction,
  context: ManaSpendContext,
): boolean {
  if (context.kind === 'CAST_SPELL') {
    if (restriction.allowSpells === false) return false;
    if (
      restriction.forbidSpellWithoutCardType !== undefined &&
      !context.cardTypes.includes(restriction.forbidSpellWithoutCardType)
    ) {
      return false;
    }
    if (restriction.requireCommanderSpell && !context.isCommander) return false;
    if (restriction.requireMulticoloredSpell && context.colors.length < 2) return false;
    if (restriction.requireColorlessSpell && context.colors.length > 0) return false;
    if (restriction.requireHistoricSpell) {
      const isHistoric =
        context.cardTypes.includes(CardType.Artifact) ||
        context.supertypes.includes(Supertype.Legendary) ||
        context.subtypes.some((s) => s.toLowerCase() === 'saga');
      if (!isHistoric) return false;
    }
    if (
      restriction.allowedSpellCardTypes &&
      restriction.allowedSpellCardTypes.length > 0 &&
      !restriction.allowedSpellCardTypes.some((t) => context.cardTypes.includes(t))
    ) {
      return false;
    }
    if (
      restriction.allowedSpellSupertypes &&
      restriction.allowedSpellSupertypes.length > 0 &&
      !restriction.allowedSpellSupertypes.some((st) => context.supertypes.includes(st))
    ) {
      return false;
    }
    if (
      restriction.allowedSpellSubtypes &&
      restriction.allowedSpellSubtypes.length > 0 &&
      !restriction.allowedSpellSubtypes.some((sub) =>
        context.subtypes.some((cs) => cs.toLowerCase() === sub.toLowerCase()),
      )
    ) {
      return false;
    }
    return true;
  }

  if (context.kind === 'ACTIVATE_ABILITY') {
    if (restriction.allowAbilities === false) return false;
    if (restriction.requireColorlessAbilitySource && context.sourceColors.length > 0) {
      return false;
    }
    if (
      restriction.allowedAbilitySourceCardTypes &&
      restriction.allowedAbilitySourceCardTypes.length > 0 &&
      !restriction.allowedAbilitySourceCardTypes.some((t) => context.sourceCardTypes.includes(t))
    ) {
      return false;
    }
    if (
      restriction.allowedAbilitySourceSubtypes &&
      restriction.allowedAbilitySourceSubtypes.length > 0 &&
      !restriction.allowedAbilitySourceSubtypes.some((sub) =>
        context.sourceSubtypes.some((cs) => cs.toLowerCase() === sub.toLowerCase()),
      )
    ) {
      return false;
    }
    return true;
  }

  // COST_PAYMENT (triggers, Ward, taxes, etc.)
  return restriction.allowOtherCosts !== false;
}

/**
 * Pays `cost` using eligible `restrictedMana` (CR 106.6) FIRST, then unrestricted `pool`.
 * Respects `cantPayGeneric` (restricted units with `cantPayGeneric: true` can only pay specific pips).
 * Returns `null` if unpayable.
 */
export function payManaCostForContext(
  pool: ManaPool,
  restrictedMana: readonly RestrictedManaUnit[] | undefined,
  cost: ManaCost,
  context: ManaSpendContext,
): {
  readonly nextPool: ManaPool;
  readonly nextRestrictedMana: readonly RestrictedManaUnit[];
  readonly spentCantBeCountered: boolean;
} | null {
  const allRestricted = restrictedMana ?? [];
  if (allRestricted.length === 0) {
    const paid = payManaCost(pool, cost);
    if (!paid) return null;
    return { nextPool: paid, nextRestrictedMana: [], spentCantBeCountered: false };
  }

  const nextPool: Record<ManaType, number> = {
    W: pool.W,
    U: pool.U,
    B: pool.B,
    R: pool.R,
    G: pool.G,
    C: pool.C,
  };

  // Partition restricted units into usable vs untouched; prioritize cantPayGeneric units on specific pips
  const untouched: RestrictedManaUnit[] = [];
  const usable: RestrictedManaUnit[] = [];
  for (const unit of allRestricted) {
    if (canRestrictedManaPayContext(unit.restriction, context)) {
      usable.push(unit);
    } else {
      untouched.push(unit);
    }
  }
  usable.sort(
    (a, b) => Number(Boolean(b.restriction.cantPayGeneric)) - Number(Boolean(a.restriction.cantPayGeneric)),
  );

  const consumed = new Array<boolean>(usable.length).fill(false);
  let spentCantBeCountered = false;

  // Step 1: Pay exact colored and explicit colorless pips
  const exactPips: readonly [ManaType, number][] = [
    [ManaType.White, cost.W],
    [ManaType.Blue, cost.U],
    [ManaType.Black, cost.B],
    [ManaType.Red, cost.R],
    [ManaType.Green, cost.G],
    [ManaType.Colorless, cost.C],
  ];

  for (const [mt, required] of exactPips) {
    let remaining = required;
    for (let i = 0; i < usable.length && remaining > 0; i += 1) {
      if (consumed[i] || usable[i]!.type !== mt) continue;
      consumed[i] = true;
      remaining -= 1;
      if (usable[i]!.restriction.cantBeCountered) spentCantBeCountered = true;
    }
    if (remaining > 0) {
      if (nextPool[mt] < remaining) {
        return null;
      }
      nextPool[mt] -= remaining;
    }
  }

  // Step 2: Pay generic cost using usable restricted mana (excluding cantPayGeneric) FIRST, then unrestricted pool
  let remainingGeneric = cost.generic;
  for (let i = 0; i < usable.length && remainingGeneric > 0; i += 1) {
    if (consumed[i] || usable[i]!.restriction.cantPayGeneric) continue;
    consumed[i] = true;
    remainingGeneric -= 1;
    if (usable[i]!.restriction.cantBeCountered) spentCantBeCountered = true;
  }

  for (const mt of GENERIC_SPEND_ORDER) {
    if (remainingGeneric <= 0) break;
    const take = Math.min(nextPool[mt], remainingGeneric);
    nextPool[mt] -= take;
    remainingGeneric -= take;
  }

  if (remainingGeneric > 0) {
    return null;
  }

  const remainingRestricted: RestrictedManaUnit[] = [
    ...untouched,
    ...usable.filter((_, idx) => !consumed[idx]),
  ];

  return {
    nextPool: {
      W: nextPool.W,
      U: nextPool.U,
      B: nextPool.B,
      R: nextPool.R,
      G: nextPool.G,
      C: nextPool.C,
    },
    nextRestrictedMana: remainingRestricted,
    spentCantBeCountered,
  };
}

export function canPayManaCostForContext(
  pool: ManaPool,
  restrictedMana: readonly RestrictedManaUnit[] | undefined,
  cost: ManaCost,
  context: ManaSpendContext,
): boolean {
  return payManaCostForContext(pool, restrictedMana, cost, context) !== null;
}

export function activateManaAbility(
  state: GameState,
  action: Extract<Action, { type: ActionType.ActivateManaAbility }>,
): EngineResult {
  const player = state.players[action.playerId];
  if (!player) {
    return errorResult(state, EngineErrorCode.PlayerNotFound, 'Player not found');
  }

  const obj = state.objects[action.sourceId];
  if (!obj || obj.zone !== Zone.Battlefield) {
    return errorResult(
      state,
      EngineErrorCode.ObjectNotFound,
      `Source "${action.sourceId}" is not on the battlefield`,
    );
  }

  const controllerId = obj.computed?.controllerId ?? obj.controllerId;
  if (controllerId !== action.playerId) {
    return errorResult(
      state,
      EngineErrorCode.NotYourPriority,
      'You do not control this permanent',
    );
  }

  const effective = obj.computed?.effective ?? obj.base;
  const ability = effective.abilities.find(
    (ab): ab is ManaAbility => ab.id === action.abilityId && ab.kind === AbilityKind.Mana,
  );
  if (!ability) {
    return errorResult(
      state,
      EngineErrorCode.AbilityNotFound,
      `Mana ability "${action.abilityId}" not found on "${obj.id}"`,
    );
  }

  const requiresTap = ability.costs.some((c) => c.kind === CostComponentKind.TapSource);
  if (requiresTap) {
    if (obj.tapped) {
      return errorResult(state, EngineErrorCode.InvalidAction, 'Permanent is already tapped');
    }
    const isCreature = effective.cardTypes.includes(CardType.Creature);
    const hasHaste = effective.keywords.includes(Keyword.Haste);
    if (isCreature && obj.summoningSick && !hasHaste) {
      return errorResult(
        state,
        EngineErrorCode.IllegalTiming,
        'Creature has summoning sickness and cannot tap for mana',
      );
    }
  }

  let updatedPool = player.manaPool;
  let updatedRestricted: readonly RestrictedManaUnit[] = player.restrictedMana ?? [];
  let updatedLife = player.life;
  let requiresSacSelf = false;
  let requiresExert = false;
  const activationSpendCtx: ManaSpendContext = {
    kind: 'ACTIVATE_ABILITY',
    sourceCardTypes: effective.cardTypes,
    sourceSubtypes: effective.subtypes,
    sourceColors: effective.colors,
  };

  for (const cost of ability.costs) {
    if (cost.kind === CostComponentKind.Mana && cost.mana) {
      const paid = payManaCostForContext(updatedPool, updatedRestricted, cost.mana, activationSpendCtx);
      if (!paid) {
        return errorResult(state, EngineErrorCode.InsufficientMana, 'Insufficient mana for ability');
      }
      updatedPool = paid.nextPool;
      updatedRestricted = paid.nextRestrictedMana;
    } else if (cost.kind === CostComponentKind.PayLife && cost.amount !== undefined) {
      if (updatedLife < cost.amount) {
        return errorResult(state, EngineErrorCode.InvalidAction, 'Insufficient life for ability');
      }
      updatedLife -= cost.amount;
    } else if (cost.kind === CostComponentKind.Exert) {
      if (obj.exertedTurn === state.turnNumber) {
        return errorResult(state, EngineErrorCode.InvalidAction, 'Source is already exerted this turn');
      }
      requiresExert = true;
    } else if (cost.kind === CostComponentKind.Sacrifice && cost.selfOnly) {
      requiresSacSelf = true;
    }
  }

  // CR 106.1a / 106.1b / 605.3: Any-color / choice mana abilities MUST specify a legal color choice
  // and NEVER default to or allow Colorless unless explicitly permitted (e.g. "mana of any type" / "{C}").
  const allowedManaTypes = getAllowedManaTypesForAbility(state, action.playerId, ability);
  let producedMana: Partial<Record<ManaType, number>>;
  if (allowedManaTypes !== null) {
    if (allowedManaTypes.length === 0) {
      return errorResult(
        state,
        EngineErrorCode.InvalidAction,
        `"${effective.name}" cannot produce mana (no allowed colors in color identity)`,
      );
    }
    if (action.chosenManaType === undefined) {
      return errorResult(
        state,
        EngineErrorCode.InvalidAction,
        `Must choose a mana color (${allowedManaTypes.join(', ')}) when activating "${effective.name}"`,
      );
    }
    if (!allowedManaTypes.includes(action.chosenManaType)) {
      return errorResult(
        state,
        EngineErrorCode.InvalidAction,
        `Illegal mana choice "${action.chosenManaType}" for "${effective.name}"; legal choices are ${allowedManaTypes.join(', ')} (CR 106.1a/b: colorless is not a color)`,
      );
    }
    producedMana = { [action.chosenManaType]: ability.anyColorAmount ?? 1 };
  } else {
    producedMana = ability.produces;
  }

  // CR 106.6: Deposit restricted mana into `player.restrictedMana` so it can never bypass spend restrictions
  if (ability.manaRestriction) {
    const addedUnits: RestrictedManaUnit[] = [];
    for (const [mtKey, qty] of Object.entries(producedMana)) {
      const count = qty ?? 0;
      for (let i = 0; i < count; i += 1) {
        addedUnits.push({
          type: mtKey as ManaType,
          sourceName: effective.name,
          restriction: ability.manaRestriction,
        });
      }
    }
    updatedRestricted = [...updatedRestricted, ...addedUnits];
  } else {
    updatedPool = addManaToPool(updatedPool, producedMana);
  }

  let current: GameState = {
    ...state,
    objects: requiresTap
      ? {
          ...state.objects,
          [obj.id]: {
            ...obj,
            tapped: true,
          },
        }
      : state.objects,
    players: {
      ...state.players,
      [action.playerId]: {
        ...player,
        life: updatedLife,
        manaPool: updatedPool,
        ...(updatedRestricted.length > 0 || player.restrictedMana !== undefined
          ? { restrictedMana: updatedRestricted }
          : {}),
      },
    },
  };

  const emitted: GameEvent[] = [];

  if (requiresTap) {
    const tappedEvt = appendEvent(current, {
      type: EventType.PermanentTapped,
      playerId: action.playerId,
      objectId: obj.id,
    });
    current = tappedEvt.nextState;
    emitted.push(tappedEvt.event);
  }

  if (requiresSacSelf && current.objects[obj.id]) {
    const sacrificed = moveObjectToZone(current, obj.id, Zone.Graveyard, { position: 'TOP' });
    current = sacrificed.nextState;
    emitted.push(...sacrificed.events);
  }

  const activatedEvt = appendEvent(current, {
    type: EventType.ManaAbilityActivated,
    playerId: action.playerId,
    sourceId: obj.id,
    details: {
      abilityId: ability.id,
      sourceName: effective.name,
      ...(action.chosenManaType !== undefined ? { chosenManaType: action.chosenManaType } : {}),
    },
  });
  current = activatedEvt.nextState;
  emitted.push(activatedEvt.event);

  const manaEvt = appendEvent(current, {
    type: EventType.ManaAdded,
    playerId: action.playerId,
    sourceId: obj.id,
    details: {
      mana: producedMana,
      sourceName: effective.name,
      oracleText: effective.oracleText,
      abilityText: ability.text,
      ...(ability.manaRestriction !== undefined ? { restriction: ability.manaRestriction } : {}),
    },
  });
  current = manaEvt.nextState;
  emitted.push(manaEvt.event);

  return {
    nextState: current,
    events: emitted,
    errors: [],
  };
}
