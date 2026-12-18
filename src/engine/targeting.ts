/**
 * Commander Tabletop Simulator — Target Validation & Hexproof/Shroud/Protection
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 */

import { matchesObjectFilter } from './search';
import {
  EngineErrorCode,
  Keyword,
  Zone,
  type CardObject,
  type EngineError,
  type GameState,
  type ObjectId,
  type PlayerId,
  type StackItem,
  type TargetDivision,
  type TargetRef,
  type TargetSpec,
} from './types';

export function hasKeyword(object: CardObject, keyword: Keyword): boolean {
  const effective = object.computed?.effective ?? object.base;
  return effective.keywords.includes(keyword);
}

export function isProtectedFrom(target: CardObject, source: CardObject): boolean {
  const targetEffective = target.computed?.effective ?? target.base;
  const sourceEffective = source.computed?.effective ?? source.base;
  const protections = targetEffective.protections ?? [];

  return protections.some((prot) => {
    if (prot.everything === true) {
      return true;
    }
    if (prot.colors && prot.colors.some((c) => sourceEffective.colors.includes(c))) {
      return true;
    }
    if (prot.cardTypes && prot.cardTypes.some((t) => sourceEffective.cardTypes.includes(t))) {
      return true;
    }
    if (prot.subtypes && prot.subtypes.some((st) => sourceEffective.subtypes.includes(st))) {
      return true;
    }
    return false;
  });
}

export function isLegalTarget(
  state: GameState,
  target: TargetRef,
  spec: TargetSpec,
  sourceId: ObjectId,
  controllerId: PlayerId,
): boolean {
  if (!spec.allowedKinds.includes(target.kind)) {
    return false;
  }

  switch (target.kind) {
    case 'PLAYER': {
      const player = state.players[target.id];
      if (!player || player.hasLost) {
        return false;
      }
      if (spec.playerRelation === 'SELF') {
        return player.id === controllerId;
      }
      if (spec.playerRelation === 'OPPONENT') {
        return player.id !== controllerId;
      }
      return true;
    }

    case 'STACK_ITEM': {
      return state.stack.some((item) => item.id === target.id);
    }

    case 'OBJECT': {
      const obj = state.objects[target.id];
      if (!obj || obj.phasedOut) {
        return false;
      }
      const objControllerId = obj.computed?.controllerId ?? obj.controllerId;

      if (obj.zone === Zone.Battlefield) {
        if (hasKeyword(obj, Keyword.Shroud)) {
          return false;
        }
        if (hasKeyword(obj, Keyword.Hexproof) && objControllerId !== controllerId) {
          return false;
        }
        const sourceObj = state.objects[sourceId];
        if (sourceObj && isProtectedFrom(obj, sourceObj)) {
          return false;
        }
      }

      return matchesObjectFilter(state, obj, spec.objectFilter, controllerId, sourceId);
    }
  }
}

export function getLegalTargets(
  state: GameState,
  spec: TargetSpec,
  sourceId: ObjectId,
  controllerId: PlayerId,
): readonly TargetRef[] {
  const results: TargetRef[] = [];

  if (spec.allowedKinds.includes('PLAYER')) {
    for (const pid of state.turnOrder) {
      const ref: TargetRef = { kind: 'PLAYER', id: pid };
      if (isLegalTarget(state, ref, spec, sourceId, controllerId)) {
        results.push(ref);
      }
    }
  }

  if (spec.allowedKinds.includes('STACK_ITEM')) {
    for (const item of state.stack) {
      const ref: TargetRef = { kind: 'STACK_ITEM', id: item.id };
      if (isLegalTarget(state, ref, spec, sourceId, controllerId)) {
        results.push(ref);
      }
    }
  }

  if (spec.allowedKinds.includes('OBJECT')) {
    // Deterministic ordering across battlefield, exile, command, and player zones
    const candidateIds: ObjectId[] = [
      ...state.battlefield,
      ...state.exile,
      ...state.command,
    ];
    for (const pid of state.turnOrder) {
      const player = state.players[pid];
      if (!player) continue;
      candidateIds.push(...player.graveyard, ...player.hand);
    }
    for (const id of candidateIds) {
      const ref: TargetRef = { kind: 'OBJECT', id };
      if (isLegalTarget(state, ref, spec, sourceId, controllerId)) {
        results.push(ref);
      }
    }
  }

  return results;
}

export function validateTargetSelection(
  state: GameState,
  targets: readonly TargetRef[],
  specs: readonly TargetSpec[],
  sourceId: ObjectId,
  controllerId: PlayerId,
): EngineError | null {
  if (specs.length === 0) {
    if (targets.length > 0) {
      return {
        code: EngineErrorCode.IllegalTarget,
        message: 'Targets supplied for an effect that takes no targets',
      };
    }
    return null;
  }

  const totalMin = specs.reduce((acc, s) => acc + s.minTargets, 0);
  const totalMax = specs.reduce((acc, s) => acc + s.maxTargets, 0);

  if (targets.length < totalMin || targets.length > totalMax) {
    return {
      code: EngineErrorCode.IllegalTarget,
      message: `Expected between ${totalMin} and ${totalMax} target(s), received ${targets.length}`,
    };
  }

  // Assign each chosen target greedily/in-order to its spec slot
  let cursor = 0;
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i]!;
    const remainingMinAfter = specs
      .slice(i + 1)
      .reduce((acc, s) => acc + s.minTargets, 0);
    const maxForThisSpec = Math.min(spec.maxTargets, targets.length - cursor - remainingMinAfter);

    let matched = 0;
    while (matched < maxForThisSpec && cursor < targets.length) {
      const candidate = targets[cursor]!;
      if (!isLegalTarget(state, candidate, spec, sourceId, controllerId)) {
        if (matched < spec.minTargets) {
          return {
            code: EngineErrorCode.IllegalTarget,
            message: `Target "${candidate.id}" is illegal for target spec "${spec.id}"`,
          };
        }
        break;
      }
      matched += 1;
      cursor += 1;
    }

    if (matched < spec.minTargets) {
      return {
        code: EngineErrorCode.IllegalTarget,
        message: `Target spec "${spec.id}" requires at least ${spec.minTargets} legal target(s)`,
      };
    }
  }

  if (cursor !== targets.length) {
    return {
      code: EngineErrorCode.IllegalTarget,
      message: 'One or more supplied targets are illegal',
    };
  }

  return null;
}

export function validateTargetDivisions(
  targets: readonly TargetRef[],
  divisions?: readonly TargetDivision[],
): EngineError | null {
  if (!divisions || divisions.length === 0) {
    return null;
  }

  const targetIdSet = new Set(targets.map((t) => t.id));

  for (const division of divisions) {
    const entries = Object.entries(division.allocations);
    if (entries.length === 0 && division.totalAmount > 0) {
      return {
        code: EngineErrorCode.InvalidDivision,
        message: 'Division must allocate amount to at least one target',
      };
    }

    let sum = 0;
    for (const [targetId, amount] of entries) {
      if (!targetIdSet.has(targetId)) {
        return {
          code: EngineErrorCode.InvalidDivision,
          message: `Division references non-targeted ID "${targetId}"`,
        };
      }
      if (!Number.isInteger(amount) || amount < 1) {
        return {
          code: EngineErrorCode.InvalidDivision,
          message: `Rule 601.2d: each target in a division must receive an integer >= 1 (got ${amount})`,
        };
      }
      sum += amount;
    }

    if (sum !== division.totalAmount) {
      return {
        code: EngineErrorCode.InvalidDivision,
        message: `Division total ${sum} does not equal required total ${division.totalAmount}`,
      };
    }
  }

  return null;
}

export function hasAnyLegalTarget(state: GameState, item: StackItem): boolean {
  if (item.targets.length === 0) {
    return true;
  }
  return item.targets.some((target) =>
    item.targetSpecs.some((spec) =>
      isLegalTarget(state, target, spec, item.sourceId, item.controllerId),
    ),
  );
}
