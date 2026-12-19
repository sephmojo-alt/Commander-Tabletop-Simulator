/**
 * Commander Tabletop Simulator — Simulation Invariants & Watchdogs
 *
 * Verifies zone uniqueness, SBA quiescence, NaN/negative numeric bounds,
 * infinite-loop watchdogs, and MISSED_TRIGGER detection after every action.
 */

import { hasKeyword } from '../../src/engine/targeting';
import {
  CardType,
  EventType,
  Keyword,
  StackItemKind,
  Zone,
  type GameEvent,
  type GameState,
  type ObjectId,
} from '../../src/engine/types';

export type InvariantCode =
  | 'ZONE_UNIQUENESS'
  | 'SBA_UNRESOLVED'
  | 'NAN_VALUE'
  | 'INFINITE_LOOP'
  | 'MISSED_TRIGGER';

export interface InvariantViolation {
  readonly code: InvariantCode;
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface LoopWatchdogContext {
  readonly stepActionCount: number;
  readonly repeatedStateHashes: Readonly<Record<string, number>>;
  readonly maxRepeatedStates?: number;
  readonly maxStepActions?: number;
}

export function assertZoneUniqueness(state: GameState): readonly InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const seenLocations = new Map<ObjectId, string[]>();

  const record = (id: ObjectId, location: string, expectedZone: Zone): void => {
    const list = seenLocations.get(id) ?? [];
    list.push(location);
    seenLocations.set(id, list);

    const obj = state.objects[id];
    if (!obj) {
      violations.push({
        code: 'ZONE_UNIQUENESS',
        message: `Dangling ObjectId "${id}" found in ${location} but missing from state.objects`,
        details: { objectId: id, location },
      });
    } else if (obj.zone !== expectedZone) {
      violations.push({
        code: 'ZONE_UNIQUENESS',
        message: `Object "${id}" is in ${location} (${expectedZone}) but object.zone is ${obj.zone}`,
        details: { objectId: id, location, expectedZone, actualZone: obj.zone },
      });
    }
  };

  for (const id of state.battlefield) record(id, 'battlefield', Zone.Battlefield);
  for (const id of state.exile) record(id, 'exile', Zone.Exile);
  for (const id of state.command) record(id, 'command', Zone.Command);

  for (const item of state.stack) {
    if (item.kind === StackItemKind.Spell && !item.isCopy) {
      record(item.sourceId, `stack:${item.id}`, Zone.Stack);
    }
  }

  for (const [pid, player] of Object.entries(state.players)) {
    for (const id of player.library) record(id, `player:${pid}:library`, Zone.Library);
    for (const id of player.hand) record(id, `player:${pid}:hand`, Zone.Hand);
    for (const id of player.graveyard) record(id, `player:${pid}:graveyard`, Zone.Graveyard);
  }

  for (const [id, locations] of seenLocations.entries()) {
    if (locations.length > 1) {
      violations.push({
        code: 'ZONE_UNIQUENESS',
        message: `Object "${id}" appears in multiple zones: ${locations.join(', ')}`,
        details: { objectId: id, locations },
      });
    }
  }

  for (const id of Object.keys(state.objects)) {
    if (!seenLocations.has(id)) {
      violations.push({
        code: 'ZONE_UNIQUENESS',
        message: `Orphaned ObjectId "${id}" exists in state.objects but in no zone container`,
        details: { objectId: id, zone: state.objects[id]?.zone },
      });
    }
  }

  return violations;
}

export function assertSbaQuiescence(state: GameState): readonly InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  if (state.gameOver || state.pendingChoice !== null || state.priorityPlayerId === null) {
    return violations;
  }

  for (const [pid, player] of Object.entries(state.players)) {
    if (player.hasLost) continue;
    if (player.life <= 0) {
      violations.push({
        code: 'SBA_UNRESOLVED',
        message: `Living player "${pid}" has <= 0 life (${player.life}) while priority is held`,
        details: { playerId: pid, life: player.life },
      });
    }
    if (player.hasDrawnFromEmptyLibrary) {
      violations.push({
        code: 'SBA_UNRESOLVED',
        message: `Living player "${pid}" drew from an empty library without losing`,
        details: { playerId: pid },
      });
    }
    if (player.poisonCounters >= state.config.poisonLossThreshold) {
      violations.push({
        code: 'SBA_UNRESOLVED',
        message: `Living player "${pid}" reached poison threshold (${player.poisonCounters})`,
        details: { playerId: pid, poisonCounters: player.poisonCounters },
      });
    }
    for (const [cmdKey, dmg] of Object.entries(player.commanderDamageReceived)) {
      if (dmg >= state.config.commanderDamageThreshold) {
        violations.push({
          code: 'SBA_UNRESOLVED',
          message: `Living player "${pid}" reached commander damage threshold (${dmg} from ${cmdKey})`,
          details: { playerId: pid, cmdKey, dmg },
        });
      }
    }
  }

  for (const id of state.battlefield) {
    const obj = state.objects[id];
    if (!obj || obj.phasedOut) continue;
    const eff = obj.computed?.effective ?? obj.base;
    if (eff.cardTypes.includes(CardType.Creature) && eff.toughness !== null) {
      if (eff.toughness <= 0) {
        violations.push({
          code: 'SBA_UNRESOLVED',
          message: `Creature "${id}" (${eff.name}) has <= 0 toughness (${eff.toughness}) on battlefield`,
          details: { objectId: id, toughness: eff.toughness },
        });
      } else if (!hasKeyword(obj, Keyword.Indestructible)) {
        if (obj.deathtouchDamageMarked) {
          violations.push({
            code: 'SBA_UNRESOLVED',
            message: `Creature "${id}" has unresolved lethal deathtouch damage`,
            details: { objectId: id },
          });
        } else if (obj.damageMarked >= eff.toughness) {
          violations.push({
            code: 'SBA_UNRESOLVED',
            message: `Creature "${id}" has unresolved lethal damage (${obj.damageMarked}/${eff.toughness})`,
            details: { objectId: id, damageMarked: obj.damageMarked, toughness: eff.toughness },
          });
        }
      }
    }
  }

  for (const obj of Object.values(state.objects)) {
    if (obj.isToken && obj.zone !== Zone.Battlefield) {
      violations.push({
        code: 'SBA_UNRESOLVED',
        message: `Token "${obj.id}" still exists outside battlefield in ${obj.zone}`,
        details: { objectId: obj.id, zone: obj.zone },
      });
    }
  }

  return violations;
}

export function assertNoNaNValues(state: GameState): readonly InvariantViolation[] {
  const violations: InvariantViolation[] = [];

  const checkFinite = (val: number, path: string, allowNegative: boolean): void => {
    if (!Number.isFinite(val)) {
      violations.push({
        code: 'NAN_VALUE',
        message: `Non-finite numeric value at ${path}: ${String(val)}`,
        details: { path, value: String(val) },
      });
    } else if (!allowNegative && val < 0) {
      violations.push({
        code: 'NAN_VALUE',
        message: `Illegal negative value at ${path}: ${val}`,
        details: { path, value: val },
      });
    }
  };

  checkFinite(state.globalTimestamp, 'globalTimestamp', false);
  checkFinite(state.turnNumber, 'turnNumber', false);
  checkFinite(state.actionsTakenThisStep, 'actionsTakenThisStep', false);

  for (const [pid, player] of Object.entries(state.players)) {
    checkFinite(player.life, `players.${pid}.life`, true);
    checkFinite(player.poisonCounters, `players.${pid}.poisonCounters`, false);
    checkFinite(player.energyCounters, `players.${pid}.energyCounters`, false);
    checkFinite(player.landsPlayedThisTurn, `players.${pid}.landsPlayedThisTurn`, false);

    checkFinite(player.manaPool.W, `players.${pid}.manaPool.W`, false);
    checkFinite(player.manaPool.U, `players.${pid}.manaPool.U`, false);
    checkFinite(player.manaPool.B, `players.${pid}.manaPool.B`, false);
    checkFinite(player.manaPool.R, `players.${pid}.manaPool.R`, false);
    checkFinite(player.manaPool.G, `players.${pid}.manaPool.G`, false);
    checkFinite(player.manaPool.C, `players.${pid}.manaPool.C`, false);

    for (const [k, v] of Object.entries(player.commanderDamageReceived)) {
      checkFinite(v, `players.${pid}.commanderDamageReceived.${k}`, false);
    }
    for (const [k, v] of Object.entries(player.commanderCastsFromCommandZone)) {
      checkFinite(v, `players.${pid}.commanderCastsFromCommandZone.${k}`, false);
    }
  }

  for (const [oid, obj] of Object.entries(state.objects)) {
    checkFinite(obj.timestamp, `objects.${oid}.timestamp`, false);
    checkFinite(obj.damageMarked, `objects.${oid}.damageMarked`, false);
    for (const [ck, cv] of Object.entries(obj.counters)) {
      checkFinite(cv, `objects.${oid}.counters.${ck}`, false);
    }
    const eff = obj.computed?.effective ?? obj.base;
    if (eff.power !== null) checkFinite(eff.power, `objects.${oid}.power`, true);
    if (eff.toughness !== null) checkFinite(eff.toughness, `objects.${oid}.toughness`, true);
  }

  return violations;
}

export function assertNoInfiniteLoop(
  state: GameState,
  history: LoopWatchdogContext,
): readonly InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const maxStepActions = history.maxStepActions ?? state.config.maxActionsPerStep;
  const maxRepeatedStates = history.maxRepeatedStates ?? 6;

  if (history.stepActionCount > maxStepActions) {
    violations.push({
      code: 'INFINITE_LOOP',
      message: `Step action watchdog exceeded (${history.stepActionCount} > ${maxStepActions}) in ${state.step}`,
      details: { step: state.step, stepActionCount: history.stepActionCount, maxStepActions },
    });
  }

  for (const [hash, count] of Object.entries(history.repeatedStateHashes)) {
    if (count > maxRepeatedStates) {
      violations.push({
        code: 'INFINITE_LOOP',
        message: `Identical state hash repeated ${count} times (cap ${maxRepeatedStates})`,
        details: { hash, count, maxRepeatedStates, turnNumber: state.turnNumber, step: state.step },
      });
    }
  }

  return violations;
}

export function assertNoMissedTriggers(events: readonly GameEvent[]): readonly InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  for (const evt of events) {
    if (evt.type === EventType.MissedTrigger) {
      violations.push({
        code: 'MISSED_TRIGGER',
        message: `Missed trigger detected on event ${evt.id}`,
        details: { eventId: evt.id, details: evt.details ?? {} },
      });
    }
  }
  return violations;
}

export function computeNormalizedStateHash(state: GameState): string {
  const summary = {
    t: state.turnNumber,
    s: state.step,
    ap: state.activePlayerId,
    pp: state.priorityPlayerId,
    passed: state.passedPriorityPlayerIds,
    stack: state.stack.map((i) => `${i.kind}:${i.name}:${i.controllerId}`),
    bf: state.battlefield.map((id) => {
      const o = state.objects[id];
      return o ? `${o.cardInstanceKey}:${o.tapped ? 1 : 0}:${o.damageMarked}` : id;
    }),
    players: state.turnOrder.map((pid) => {
      const p = state.players[pid];
      return p
        ? `${pid}:${p.life}:${p.hand.length}:${p.library.length}:${p.graveyard.length}:${p.manaPool.W},${p.manaPool.U},${p.manaPool.B},${p.manaPool.R},${p.manaPool.G},${p.manaPool.C}`
        : pid;
    }),
    choice: state.pendingChoice?.kind ?? null,
  };
  return JSON.stringify(summary);
}

export function assertAllInvariants(
  state: GameState,
  recentEvents: readonly GameEvent[],
  loopContext: LoopWatchdogContext,
): readonly InvariantViolation[] {
  return [
    ...assertZoneUniqueness(state),
    ...assertSbaQuiescence(state),
    ...assertNoNaNValues(state),
    ...assertNoInfiniteLoop(state, loopContext),
    ...assertNoMissedTriggers(recentEvents),
  ];
}
