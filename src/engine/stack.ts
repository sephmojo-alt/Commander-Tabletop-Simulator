/**
 * Commander Tabletop Simulator — Stack LIFO Operations & Effect Resolution (Rule 608)
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 */

import { addManaToPool, payManaCostForContext } from './mana';
import {
  allocateChoiceId,
  allocateEffectId,
  allocateEventId,
  allocateObjectId,
  allocateStackItemId,
  allocateTimestamp,
  allocateTriggerId,
  shuffleArray,
} from './rng';
import {
  resolveCounterPlacementReplacement,
  resolveDamageReplacement,
  resolveTokenCreationReplacement,
} from './replacements';
import { matchesObjectFilter } from './search';
import { buildStackItemDetails, createCardObject, getActiveCardCharacteristics } from './state';
export { buildStackItemDetails } from './state';
import { hasAnyLegalTarget, hasKeyword } from './targeting';
import { checkInterveningIf } from './triggers';
import {
  ActionType,
  CardType,
  CounterType,
  EffectDuration,
  EffectPrimitiveKind,
  EngineErrorCode,
  EventType,
  Keyword, Supertype,
  Layer,
  AbilityKind,
  PendingChoiceKind,
  ReplacementActionKind,
  StackItemKind,
  TurnStep,
  Zone,
  type Action,
  type CardObject,
  type ContinuousEffect,
  type DelayedTrigger,
  type EffectPrimitive,
  type EffectRecipient,
  type EngineResult,
  type GameEvent,
  type GameState,
  type ObjectId,
  type PlayerId,
  type StackItem,
  type StackItemId,
  type TargetDivision,
  type TargetRef,
  type Trigger,
} from './types';
import { discardCard, drawCards, millCards, moveObjectToZone, shuffleLibrary } from './zones';

const PERMANENT_CARD_TYPES: readonly CardType[] = [
  CardType.Artifact,
  CardType.Battle,
  CardType.Creature,
  CardType.Enchantment,
  CardType.Land,
  CardType.Planeswalker,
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

export function pushStackItem(
  state: GameState,
  item: StackItem,
): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  const updated: GameState = {
    ...state,
    stack: [...state.stack, item],
  };
  const evt = appendEvent(updated, {
    type: EventType.StackItemPushed,
    playerId: item.controllerId,
    sourceId: item.sourceId,
    stackItemId: item.id,
    details: buildStackItemDetails(updated, item),
  });
  return { nextState: evt.nextState, events: [evt.event] };
}

export function counterStackItem(
  state: GameState,
  stackItemId: StackItemId,
): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  const idx = state.stack.findIndex((item) => item.id === stackItemId);
  if (idx === -1) {
    return { nextState: state, events: [] };
  }
  const item = state.stack[idx]!;
  // CR 101.2: A spell that "can't be countered" (inherent or from Cavern/Halfling mana rider) remains on the stack
  if (item.kind === StackItemKind.Spell) {
    if (item.cantBeCountered) {
      return { nextState: state, events: [] };
    }
    const srcObj = state.objects[item.sourceId];
    const eff = srcObj ? (srcObj.computed?.effective ?? srcObj.base) : undefined;
    if (eff?.cantBeCountered) {
      return { nextState: state, events: [] };
    }
  }
  let current: GameState = {
    ...state,
    stack: state.stack.filter((_, i) => i !== idx),
  };
  const emitted: GameEvent[] = [];

  if (item.kind === StackItemKind.Spell && !item.isCopy && current.objects[item.sourceId]) {
    const moved = moveObjectToZone(current, item.sourceId, Zone.Graveyard, { position: 'TOP' });
    current = moved.nextState;
    emitted.push(...moved.events);
  }

  const evt = appendEvent(current, {
    type: EventType.StackItemCountered,
    playerId: item.controllerId,
    sourceId: item.sourceId,
    stackItemId: item.id,
  });
  current = evt.nextState;
  emitted.push(evt.event);

  return { nextState: current, events: emitted };
}

export function copyStackItem(
  state: GameState,
  stackItemId: StackItemId,
  newControllerId: PlayerId,
  newTargets?: readonly TargetRef[],
): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  const original = state.stack.find((item) => item.id === stackItemId);
  if (!original) {
    return { nextState: state, events: [] };
  }

  const stkAlloc = allocateStackItemId(state);
  const tsAlloc = allocateTimestamp(stkAlloc.nextState);

  const copy: StackItem = {
    ...original,
    id: stkAlloc.id,
    controllerId: newControllerId,
    targets: newTargets ?? original.targets,
    isCopy: true,
    timestamp: tsAlloc.timestamp,
  };

  return pushStackItem(tsAlloc.nextState, copy);
}

interface EffectContext {
  readonly sourceId: ObjectId;
  readonly sourceName?: string;
  readonly controllerId: PlayerId;
  readonly ownerId: PlayerId;
  readonly targets: readonly TargetRef[];
  readonly xValue: number;
  readonly divisions?: readonly TargetDivision[];
}

function resolvePlayerRecipients(
  state: GameState,
  recipient: EffectRecipient,
  ctx: EffectContext,
): readonly PlayerId[] {
  switch (recipient.kind) {
    case 'CONTROLLER':
      return [ctx.controllerId];
    case 'OWNER':
      return [ctx.ownerId];
    case 'ACTIVE_PLAYER':
      return [state.activePlayerId];
    case 'EACH_PLAYER':
      return state.turnOrder.filter((pid) => state.players[pid]?.hasLost === false);
    case 'EACH_OPPONENT':
      return state.turnOrder.filter(
        (pid) => pid !== ctx.controllerId && state.players[pid]?.hasLost === false,
      );
    case 'TARGET': {
      const t = ctx.targets[recipient.targetIndex];
      return t && t.kind === 'PLAYER' ? [t.id] : [];
    }
    case 'ALL_MATCHING':
    case 'SOURCE':
      return [];
  }
}

function resolveObjectRecipients(
  state: GameState,
  recipient: EffectRecipient,
  ctx: EffectContext,
): readonly ObjectId[] {
  switch (recipient.kind) {
    case 'SOURCE':
      return state.objects[ctx.sourceId] ? [ctx.sourceId] : [];
    case 'TARGET': {
      const t = ctx.targets[recipient.targetIndex];
      return t && t.kind === 'OBJECT' && state.objects[t.id] ? [t.id] : [];
    }
    case 'ALL_MATCHING': {
      const matching: ObjectId[] = [];
      for (const id of state.battlefield) {
        const obj = state.objects[id];
        if (obj && matchesObjectFilter(state, obj, recipient.filter, ctx.controllerId, ctx.sourceId)) {
          matching.push(id);
        }
      }
      return matching;
    }
    default:
      return [];
  }
}

function resolveStackItemRecipients(
  recipient: EffectRecipient,
  ctx: EffectContext,
): readonly StackItemId[] {
  if (recipient.kind === 'TARGET') {
    const t = ctx.targets[recipient.targetIndex];
    if (t && t.kind === 'STACK_ITEM') {
      return [t.id];
    }
  }
  return [];
}

function resolveDamageTargets(
  state: GameState,
  recipient: EffectRecipient,
  ctx: EffectContext,
): readonly TargetRef[] {
  if (recipient.kind === 'TARGET') {
    const t = ctx.targets[recipient.targetIndex];
    return t ? [t] : [];
  }
  const players: TargetRef[] = resolvePlayerRecipients(state, recipient, ctx).map((id) => ({
    kind: 'PLAYER',
    id,
  }));
  const objs: TargetRef[] = resolveObjectRecipients(state, recipient, ctx).map((id) => ({
    kind: 'OBJECT',
    id,
  }));
  return [...players, ...objs];
}

export function executeEffectPrimitive(
  state: GameState,
  effect: EffectPrimitive,
  context: EffectContext,
): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  let current = state;
  const emitted: GameEvent[] = [];

  switch (effect.kind) {
    case EffectPrimitiveKind.Draw: {
      for (const pid of resolvePlayerRecipients(current, effect.recipient, context)) {
        const drawn = drawCards(current, pid, effect.count);
        current = drawn.nextState;
        emitted.push(...drawn.events);
      }
      break;
    }

    case EffectPrimitiveKind.Discard: {
      for (const pid of resolvePlayerRecipients(current, effect.recipient, context)) {
        for (let i = 0; i < effect.count; i += 1) {
          const hand = current.players[pid]?.hand;
          const cardId = hand?.[0];
          if (!cardId) break;
          const disc = discardCard(current, pid, cardId);
          current = disc.nextState;
          emitted.push(...disc.events);
        }
      }
      break;
    }

    case EffectPrimitiveKind.Mill: {
      for (const pid of resolvePlayerRecipients(current, effect.recipient, context)) {
        const milled = millCards(current, pid, effect.count);
        current = milled.nextState;
        emitted.push(...milled.events);
      }
      break;
    }

    case EffectPrimitiveKind.Scry:
    case EffectPrimitiveKind.Surveil: {
      const pid = resolvePlayerRecipients(current, effect.recipient, context)[0];
      const player = pid ? current.players[pid] : undefined;
      if (pid && player && player.library.length > 0) {
        if (effect.kind === EffectPrimitiveKind.Scry) {
          const hasScryToDraw = current.battlefield.some((bid) => {
            const bobj = current.objects[bid];
            if (!bobj || bobj.phasedOut || bobj.controllerId !== pid) return false;
            return bobj.base.abilities.some((ab) =>
              ab.kind === AbilityKind.Static &&
              ab.replacementEffects?.some((re) => re.action === ReplacementActionKind.ScryToDraw),
            );
          });
          if (hasScryToDraw) {
            const drawn = drawCards(current, pid, effect.count);
            current = drawn.nextState;
            emitted.push(...drawn.events);
            break;
          }
        }
        const lookedAt = player.library.slice(0, effect.count);
        const chc = allocateChoiceId(current);
        current = {
          ...chc.nextState,
          pendingChoice: {
            id: chc.id,
            kind: PendingChoiceKind.ScryOrSurveil,
            playerId: pid,
            mode: effect.kind === EffectPrimitiveKind.Scry ? 'SCRY' : 'SURVEIL',
            objectIds: lookedAt,
          },
        };
      }
      break;
    }

    case EffectPrimitiveKind.DealDamage: {
      const sourceObj = current.objects[context.sourceId];
      const hasDeathtouch = sourceObj ? hasKeyword(sourceObj, Keyword.Deathtouch) : false;
      const hasLifelink = sourceObj ? hasKeyword(sourceObj, Keyword.Lifelink) : false;
      let baseAmount = effect.useXValue ? Math.max(0, context.xValue) : effect.amount;
      if (effect.amountFromObjectCount) {
        let counted = 0;
        for (const bid of current.battlefield) {
          const bobj = current.objects[bid];
          if (!bobj || bobj.phasedOut) continue;
          if (matchesObjectFilter(current, bobj, effect.amountFromObjectCount, context.controllerId, context.sourceId)) {
            counted += 1;
          }
        }
        baseAmount = counted;
      }
      const targets = effect.divided
        ? context.targets
        : resolveDamageTargets(current, effect.recipient, context);

      let totalDealt = 0;
      for (const t of targets) {
        const amt = effect.divided
          ? (context.divisions?.[0]?.allocations[t.id] ?? 0)
          : baseAmount;
        if (amt <= 0) continue;

        if (t.kind === 'PLAYER') {
          const p = current.players[t.id];
          if (!p) continue;
          const dmgRepl = resolveDamageReplacement(
            current,
            sourceObj,
            context.controllerId,
            undefined,
            amt,
            Boolean(effect.isCombatDamage),
          );
          for (const effectId of dmgRepl.appliedEffectIds) {
            const replEvt = appendEvent(current, {
              type: EventType.ReplacementApplied,
              playerId: t.id,
              sourceId: context.sourceId,
              details: { effectId, originalAmount: amt, replacedAmount: dmgRepl.amount },
            });
            current = replEvt.nextState;
            emitted.push(replEvt.event);
          }
          const finalAmt = dmgRepl.amount;
          if (finalAmt <= 0) continue;
          current = {
            ...current,
            players: {
              ...current.players,
              [t.id]: { ...p, life: p.life - finalAmt },
            },
          };
          totalDealt += finalAmt;
          const dmgEvt = appendEvent(current, {
            type: EventType.DamageDealt,
            playerId: t.id,
            sourceId: context.sourceId,
            amount: finalAmt,
          });
          current = dmgEvt.nextState;
          emitted.push(dmgEvt.event);
        } else if (t.kind === 'OBJECT') {
          const obj = current.objects[t.id];
          if (!obj || obj.zone !== Zone.Battlefield) continue;
          const dmgRepl = resolveDamageReplacement(
            current,
            sourceObj,
            context.controllerId,
            obj,
            amt,
            Boolean(effect.isCombatDamage),
          );
          for (const effectId of dmgRepl.appliedEffectIds) {
            const replEvt = appendEvent(current, {
              type: EventType.ReplacementApplied,
              objectId: t.id,
              sourceId: context.sourceId,
              details: {
                effectId,
                originalAmount: amt,
                replacedAmount: dmgRepl.amount,
                asMinusOneCounters: dmgRepl.asMinusOneCounters,
              },
            });
            current = replEvt.nextState;
            emitted.push(replEvt.event);
          }
          const finalAmt = dmgRepl.amount;
          if (finalAmt <= 0) continue;
          if (dmgRepl.asMinusOneCounters) {
            const ctrRepl = resolveCounterPlacementReplacement(
              current,
              obj,
              CounterType.MinusOneMinusOne,
              finalAmt,
            );
            const ctrAmt = ctrRepl.amount;
            const prevCtr = obj.counters[CounterType.MinusOneMinusOne] ?? 0;
            current = {
              ...current,
              objects: {
                ...current.objects,
                [t.id]: {
                  ...obj,
                  counters: {
                    ...obj.counters,
                    [CounterType.MinusOneMinusOne]: prevCtr + ctrAmt,
                  },
                },
              },
            };
            const ctrEvt = appendEvent(current, {
              type: EventType.CounterAdded,
              objectId: t.id,
              sourceId: context.sourceId,
              amount: ctrAmt,
              details: { counterType: CounterType.MinusOneMinusOne },
            });
            current = ctrEvt.nextState;
            emitted.push(ctrEvt.event);
            continue;
          }
          const targetEff = getActiveCardCharacteristics(obj);
          if (targetEff.cardTypes.includes(CardType.Planeswalker)) {
            // CR 120.3c: Damage dealt to a planeswalker removes that many loyalty counters.
            const prevLoy = obj.counters[CounterType.Loyalty] ?? 0;
            const nextLoy = Math.max(0, prevLoy - finalAmt);
            current = {
              ...current,
              objects: {
                ...current.objects,
                [t.id]: {
                  ...obj,
                  counters: {
                    ...obj.counters,
                    [CounterType.Loyalty]: nextLoy,
                  },
                },
              },
            };
          } else {
            current = {
              ...current,
              objects: {
                ...current.objects,
                [t.id]: {
                  ...obj,
                  damageMarked: obj.damageMarked + finalAmt,
                  deathtouchDamageMarked: obj.deathtouchDamageMarked || hasDeathtouch,
                },
              },
            };
          }
          totalDealt += finalAmt;
          const dmgEvt = appendEvent(current, {
            type: EventType.DamageDealt,
            objectId: t.id,
            sourceId: context.sourceId,
            amount: finalAmt,
          });
          current = dmgEvt.nextState;
          emitted.push(dmgEvt.event);
        }
      }

      if (hasLifelink && totalDealt > 0) {
        const ctrl = current.players[context.controllerId];
        if (ctrl) {
          current = {
            ...current,
            players: {
              ...current.players,
              [context.controllerId]: {
                ...ctrl,
                life: ctrl.life + totalDealt,
                lifeGainedThisTurn: (ctrl.lifeGainedThisTurn ?? 0) + totalDealt,
              },
            },
          };
          const lifeEvt = appendEvent(current, {
            type: EventType.LifeChanged,
            playerId: context.controllerId,
            sourceId: context.sourceId,
            amount: totalDealt,
          });
          current = lifeEvt.nextState;
          emitted.push(lifeEvt.event);
        }
      }
      break;
    }

    case EffectPrimitiveKind.GainLife:
    case EffectPrimitiveKind.LoseLife: {
      const amount = effect.useXValue ? Math.max(0, context.xValue) : effect.amount;
      const delta = effect.kind === EffectPrimitiveKind.GainLife ? amount : -amount;
      for (const pid of resolvePlayerRecipients(current, effect.recipient, context)) {
        const p = current.players[pid];
        if (!p) continue;
        current = {
          ...current,
          players: {
            ...current.players,
            [pid]: {
              ...p,
              life: p.life + delta,
              ...(delta > 0 ? { lifeGainedThisTurn: (p.lifeGainedThisTurn ?? 0) + delta } : {}),
            },
          },
        };
        const evt = appendEvent(current, {
          type: EventType.LifeChanged,
          playerId: pid,
          sourceId: context.sourceId,
          amount: delta,
        });
        current = evt.nextState;
        emitted.push(evt.event);
      }
      break;
    }

    case EffectPrimitiveKind.Destroy: {
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        const obj = current.objects[id];
        if (!obj || obj.zone !== Zone.Battlefield) continue;
        if (hasKeyword(obj, Keyword.Indestructible)) continue;
        const moved = moveObjectToZone(current, id, Zone.Graveyard, { position: 'TOP' });
        current = moved.nextState;
        emitted.push(...moved.events);
      }
      break;
    }

    case EffectPrimitiveKind.Exile: {
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        const origObj = current.objects[id];
        if (!origObj) continue;
        const origOwnerId = origObj.ownerId;
        const moved = moveObjectToZone(current, id, Zone.Exile, {
          ...(effect.faceDown !== undefined ? { faceDown: effect.faceDown } : {}),
        });
        current = moved.nextState;
        emitted.push(...moved.events);

        if (
          effect.returnTransformedUnderControl &&
          moved.newObjectId &&
          current.objects[moved.newObjectId]?.zone === Zone.Exile &&
          current.objects[moved.newObjectId]?.backFace !== undefined
        ) {
          const returnController = effect.returnUnderOwnerControl ? origOwnerId : context.controllerId;
          const returned = moveObjectToZone(current, moved.newObjectId, Zone.Battlefield, {
            controllerId: returnController,
            isTransformed: true,
          });
          current = returned.nextState;
          emitted.push(...returned.events);
          const xfEvt = appendEvent(current, {
            type: EventType.PermanentTransformed,
            playerId: returnController,
            objectId: returned.newObjectId,
            details: { isTransformed: true },
          });
          current = xfEvt.nextState;
          emitted.push(xfEvt.event);
          continue;
        }

        if (effect.returnAtNextEndStep && moved.newObjectId && current.objects[moved.newObjectId]?.zone === Zone.Exile) {
          const trgAlloc = allocateTriggerId(current);
          current = trgAlloc.nextState;
          const tsAlloc = allocateTimestamp(current);
          current = tsAlloc.nextState;
          const srcName =
            current.objects[context.sourceId]?.base.name ??
            context.sourceName?.replace(/\s+trigger$/i, '') ??
            'Exile source';
          const delayed: DelayedTrigger = {
            id: trgAlloc.id,
            sourceId: context.sourceId,
            sourceName: srcName,
            controllerId: context.controllerId,
            triggerStep: TurnStep.EndStep,
            controllerRelation: 'ANY',
            effects: [
              {
                kind: EffectPrimitiveKind.ReturnExiledCard,
                exiledObjectId: moved.newObjectId,
                ownerId: origOwnerId,
                ...(effect.putCounterOnSourceIfOwnReturn ? { putCounterOnSourceIfOwnReturn: true } : {}),
              },
            ],
            oracleText: effect.putCounterOnSourceIfOwnReturn
              ? `At the beginning of the next end step, return that card to the battlefield under its owner's control. If it entered under your control, put a +1/+1 counter on ${srcName}.`
              : "At the beginning of the next end step, return that card to the battlefield under its owner's control.",
            createdAtTimestamp: tsAlloc.timestamp,
          };
          current = {
            ...current,
            delayedTriggers: [...(current.delayedTriggers ?? []), delayed],
          };
        }
      }
      break;
    }

    case EffectPrimitiveKind.ReturnExiledCard: {
      const exiledObj = current.objects[effect.exiledObjectId];
      if (!exiledObj || exiledObj.zone !== Zone.Exile) {
        break;
      }
      const moved = moveObjectToZone(current, effect.exiledObjectId, Zone.Battlefield, {
        controllerId: effect.ownerId,
      });
      current = moved.nextState;
      emitted.push(...moved.events);

      if (
        effect.putCounterOnSourceIfOwnReturn &&
        effect.ownerId === context.controllerId
      ) {
        const srcObj = current.objects[context.sourceId];
        if (srcObj && srcObj.zone === Zone.Battlefield) {
          const prevCount = srcObj.counters[CounterType.PlusOnePlusOne] ?? 0;
          current = {
            ...current,
            objects: {
              ...current.objects,
              [context.sourceId]: {
                ...srcObj,
                counters: {
                  ...srcObj.counters,
                  [CounterType.PlusOnePlusOne]: prevCount + 1,
                },
              },
            },
          };
          const ctrEvt = appendEvent(current, {
            type: EventType.CounterAdded,
            objectId: context.sourceId,
            amount: 1,
            details: { counterType: CounterType.PlusOnePlusOne },
          });
          current = ctrEvt.nextState;
          emitted.push(ctrEvt.event);
        }
      }
      break;
    }

    case EffectPrimitiveKind.LookAtTopPutOntoBattlefield: {
      const ctrl = current.players[context.controllerId];
      if (!ctrl) break;
      const topIds = ctrl.library.slice(0, Math.max(0, effect.count));
      if (topIds.length === 0) break;

      const chosenId = topIds.find((id) => {
        const obj = current.objects[id];
        return obj !== undefined && matchesObjectFilter(current, obj, effect.filter, context.controllerId, context.sourceId);
      });

      const restIds = topIds.filter((id) => id !== chosenId);
      const untouchedLib = ctrl.library.slice(topIds.length);
      let orderedRest: readonly ObjectId[] = restIds;
      if (effect.restDestination === 'BOTTOM_RANDOM' && restIds.length > 1) {
        const shuf = shuffleArray(restIds, current.rng);
        current = { ...current, rng: shuf.nextRng };
        orderedRest = shuf.items;
      }

      let foundCardName: string | undefined;
      let newBfId: ObjectId | undefined;
      if (chosenId !== undefined) {
        foundCardName = current.objects[chosenId]?.base.name;
        const moved = moveObjectToZone(current, chosenId, Zone.Battlefield, {
          controllerId: context.controllerId,
          ...(effect.tapped !== undefined ? { tapped: effect.tapped } : {}),
        });
        current = moved.nextState;
        emitted.push(...moved.events);
        newBfId = moved.newObjectId;

        if (newBfId && current.objects[newBfId]?.zone === Zone.Battlefield) {
          if (effect.attacking && current.combat) {
            const defaultDefender =
              current.combat.attackers[0]?.defender ??
              (() => {
                const oppId = current.turnOrder.find(
                  (pid) => pid !== context.controllerId && !current.players[pid]?.hasLost,
                );
                return oppId ? { kind: 'PLAYER' as const, id: oppId } : undefined;
              })();
            if (defaultDefender) {
              current = {
                ...current,
                combat: {
                  ...current.combat,
                  attackers: [
                    ...current.combat.attackers,
                    {
                      attackerId: newBfId,
                      controllerId: context.controllerId,
                      defender: defaultDefender,
                      blockedBy: [],
                      damageAssignmentOrder: [],
                      hasDealtFirstStrikeDamage: false,
                      hasDealtRegularDamage: false,
                    },
                  ],
                },
              };
            }
          }

          if (effect.grantKeywordsUntilEndOfTurn && effect.grantKeywordsUntilEndOfTurn.length > 0) {
            const effAlloc = allocateEffectId(current);
            current = effAlloc.nextState;
            const tsAlloc = allocateTimestamp(current);
            current = tsAlloc.nextState;
            const kwEffect: ContinuousEffect = {
              id: effAlloc.id,
              sourceId: context.sourceId,
              controllerId: context.controllerId,
              layer: Layer.L6_Ability,
              timestamp: tsAlloc.timestamp,
              duration: EffectDuration.UntilEndOfTurn,
              filter: { objectIds: [newBfId] },
              operation: {
                layer: Layer.L6_Ability,
                addKeywords: effect.grantKeywordsUntilEndOfTurn,
              },
            };
            current = {
              ...current,
              continuousEffects: [...current.continuousEffects, kwEffect],
            };
            const ceEvt = appendEvent(current, {
              type: EventType.ContinuousEffectAdded,
              playerId: context.controllerId,
              sourceId: context.sourceId,
              details: { effectId: kwEffect.id, layer: kwEffect.layer },
            });
            current = ceEvt.nextState;
            emitted.push(ceEvt.event);
          }
        }
      }

      // Move remaining looked-at cards from top of library to bottom cleanly
      const updatedCtrl = current.players[context.controllerId];
      if (updatedCtrl) {
        const restSet = new Set(orderedRest);
        const remainingTopRemoved = updatedCtrl.library.filter((id) => !restSet.has(id));
        const validRest = orderedRest.filter((id) => current.objects[id]?.zone === Zone.Library);
        current = {
          ...current,
          players: {
            ...current.players,
            [context.controllerId]: {
              ...updatedCtrl,
              library:
                chosenId !== undefined
                  ? [...remainingTopRemoved, ...validRest]
                  : [...untouchedLib, ...validRest],
            },
          },
        };
      }

      const lookEvt = appendEvent(current, {
        type: EventType.SearchExecuted,
        playerId: context.controllerId,
        sourceId: context.sourceId,
        details: {
          lookedAtCount: topIds.length,
          ...(foundCardName !== undefined ? { foundCardName } : {}),
          putOntoBattlefield: newBfId !== undefined,
          movedToBottomCount: orderedRest.length,
        },
      });
      current = lookEvt.nextState;
      emitted.push(lookEvt.event);
      break;
    }

    case EffectPrimitiveKind.ReturnToHand: {
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        if (!current.objects[id]) continue;
        const moved = moveObjectToZone(current, id, Zone.Hand);
        current = moved.nextState;
        emitted.push(...moved.events);
      }
      break;
    }

    case EffectPrimitiveKind.ChooseAndReturnToHand: {
      const candidates: ObjectId[] = [];
      for (const id of current.battlefield) {
        const obj = current.objects[id];
        if (!obj || obj.phasedOut) continue;
        if (matchesObjectFilter(current, obj, effect.filter, context.controllerId, context.sourceId)) {
          candidates.push(id);
        }
      }
      if (candidates.length === 1) {
        const moved = moveObjectToZone(current, candidates[0]!, Zone.Hand);
        current = moved.nextState;
        emitted.push(...moved.events);
      } else if (candidates.length > 1) {
        const chc = allocateChoiceId(current);
        current = {
          ...chc.nextState,
          pendingChoice: {
            id: chc.id,
            kind: PendingChoiceKind.ChoosePermanentToBounce,
            playerId: context.controllerId,
            sourceId: context.sourceId,
            sourceName: effect.sourceName,
            candidateObjectIds: candidates,
          },
        };
      }
      break;
    }

    case EffectPrimitiveKind.PutOntoBattlefield: {
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        const obj = current.objects[id];
        if (!obj) continue;
        const moved = moveObjectToZone(current, id, Zone.Battlefield, {
          controllerId: effect.underControllerOfSource ? context.controllerId : obj.ownerId,
          ...(effect.tapped !== undefined ? { tapped: effect.tapped } : {}),
        });
        current = moved.nextState;
        emitted.push(...moved.events);
      }
      break;
    }

    case EffectPrimitiveKind.MoveZone: {
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        if (!current.objects[id]) continue;
        const moved = moveObjectToZone(current, id, effect.destination, {
          ...(effect.position !== undefined ? { position: effect.position } : {}),
        });
        current = moved.nextState;
        emitted.push(...moved.events);
      }
      break;
    }

    case EffectPrimitiveKind.Tap:
    case EffectPrimitiveKind.Untap: {
      const nextTapped = effect.kind === EffectPrimitiveKind.Tap;
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        const obj = current.objects[id];
        if (!obj || obj.zone !== Zone.Battlefield || obj.tapped === nextTapped) continue;
        current = {
          ...current,
          objects: {
            ...current.objects,
            [id]: { ...obj, tapped: nextTapped },
          },
        };
        const evt = appendEvent(current, {
          type: nextTapped ? EventType.PermanentTapped : EventType.PermanentUntapped,
          playerId: obj.controllerId,
          objectId: id,
        });
        current = evt.nextState;
        emitted.push(evt.event);
      }
      break;
    }

    case EffectPrimitiveKind.AddCounter:
    case EffectPrimitiveKind.RemoveCounter: {
      const isAdd = effect.kind === EffectPrimitiveKind.AddCounter;
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        const obj = current.objects[id];
        if (!obj) continue;
        let finalAmount = effect.amount;
        if (isAdd) {
          const ctrRepl = resolveCounterPlacementReplacement(current, obj, effect.counterType, effect.amount);
          finalAmount = ctrRepl.amount;
          for (const effectId of ctrRepl.appliedEffectIds) {
            const replEvt = appendEvent(current, {
              type: EventType.ReplacementApplied,
              objectId: id,
              sourceId: context.sourceId,
              details: {
                effectId,
                counterType: effect.counterType,
                originalAmount: effect.amount,
                replacedAmount: finalAmount,
              },
            });
            current = replEvt.nextState;
            emitted.push(replEvt.event);
          }
        }
        if (finalAmount <= 0) continue;
        const prev = obj.counters[effect.counterType] ?? 0;
        const next = isAdd ? prev + finalAmount : Math.max(0, prev - finalAmount);
        current = {
          ...current,
          objects: {
            ...current.objects,
            [id]: {
              ...obj,
              counters: {
                ...obj.counters,
                [effect.counterType]: next,
              },
            },
          },
        };
        const evt = appendEvent(current, {
          type: isAdd ? EventType.CounterAdded : EventType.CounterRemoved,
          objectId: id,
          amount: finalAmount,
          details: { counterType: effect.counterType, previousCount: prev, newCount: next },
        });
        current = evt.nextState;
        emitted.push(evt.event);
      }
      break;
    }

    case EffectPrimitiveKind.Amass: {
      const armySubtype = effect.armySubtype || 'Orc';
      const count = Math.max(0, effect.count);
      const objectsMap = current.objects ?? {};
      const existingArmyId = Object.keys(objectsMap).find((id) => {
        const obj = objectsMap[id];
        if (!obj || obj.zone !== Zone.Battlefield || obj.controllerId !== context.controllerId) return false;
        const subtypes = (obj as { subtypes?: readonly string[] }).subtypes ?? [];
        return subtypes.includes('Army');
      });
      let armyId = existingArmyId;
      if (!armyId) {
        const tokRepl = resolveTokenCreationReplacement(current, context.controllerId, 1);
        for (const effectId of tokRepl.appliedEffectIds) {
          const replEvt = appendEvent(current, {
            type: EventType.ReplacementApplied,
            playerId: context.controllerId,
            sourceId: context.sourceId,
            details: { effectId, originalCount: 1, replacedCount: tokRepl.count },
          });
          current = replEvt.nextState;
          emitted.push(replEvt.event);
        }
        for (let i = 0; i < tokRepl.count; i += 1) {
          const objAlloc = allocateObjectId(current);
          current = objAlloc.nextState;
          const tsAlloc = allocateTimestamp(current);
          current = tsAlloc.nextState;
          const tokenId = objAlloc.id;
          current = {
            ...current,
            objects: {
              ...objectsMap,
              [tokenId]: {
                id: tokenId,
                name: armySubtype + ' Army',
                controllerId: context.controllerId,
                ownerId: context.controllerId,
                zone: Zone.Battlefield,
                types: ['Creature'],
                subtypes: [armySubtype, 'Army'],
                power: 0,
                toughness: 0,
                counters: {},
                timestamp: tsAlloc.timestamp,
              } as never,
            },
          };
          armyId = tokenId;
        }
      }
      if (armyId && count > 0) {
        const armyObj = (current.objects ?? {})[armyId];
        if (armyObj) {
          const ctrRepl = resolveCounterPlacementReplacement(current, armyObj, '+1/+1', count);
          const prev = ((armyObj as { counters?: Record<string, number> }).counters?.['+1/+1']) ?? 0;
          current = {
            ...current,
            objects: {
              ...objectsMap,
              [armyId]: {
                ...armyObj,
                counters: { ...((armyObj as { counters?: Record<string, number> }).counters ?? {}), '+1/+1': prev + ctrRepl.amount },
              } as never,
            },
          };
        }
      }
      break;
    }
    case EffectPrimitiveKind.CreateToken: {
      const recipients = resolvePlayerRecipients(current, effect.recipient, context);
      const targetPlayers = recipients.length > 0 ? recipients : [context.controllerId];
      for (const pid of targetPlayers) {
        const tokRepl = resolveTokenCreationReplacement(current, pid, effect.token.count);
        for (const effectId of tokRepl.appliedEffectIds) {
          const replEvt = appendEvent(current, {
            type: EventType.ReplacementApplied,
            playerId: pid,
            sourceId: context.sourceId,
            details: {
              effectId,
              originalCount: effect.token.count,
              replacedCount: tokRepl.count,
            },
          });
          current = replEvt.nextState;
          emitted.push(replEvt.event);
        }
        for (let i = 0; i < tokRepl.count; i += 1) {
          const objAlloc = allocateObjectId(current);
          current = objAlloc.nextState;
          const tsAlloc = allocateTimestamp(current);
          current = tsAlloc.nextState;

          const baseToken = createCardObject({
            id: objAlloc.id,
            cardInstanceKey: `tok_${objAlloc.id}`,
            cardDefId: `token_${effect.token.characteristics.name}`,
            ownerId: pid,
            zone: Zone.Battlefield,
            base: effect.token.characteristics,
            isToken: true,
            timestamp: tsAlloc.timestamp,
          });
          const copyMeta = effect.copySource;
          const mergedKeywords = copyMeta?.extraKeywords
            ? Array.from(new Set([...baseToken.base.keywords, ...copyMeta.extraKeywords]))
            : baseToken.base.keywords;
          const mergedSupertypes = copyMeta?.removeLegendary
            ? baseToken.base.supertypes.filter((s: Supertype) => s !== Supertype.Legendary)
            : baseToken.base.supertypes;
          const resolvedBase = copyMeta
            ? {
                ...baseToken.base,
                supertypes: mergedSupertypes,
                keywords: mergedKeywords,
              }
            : baseToken.base;
          const tokenObj: CardObject = {
            ...baseToken,
            base: resolvedBase,
            tapped: effect.token.tapped ?? false,
            summoningSick: !mergedKeywords.includes(Keyword.Haste),
            enteredBattlefieldTurn: current.turnNumber,
          };

          current = {
            ...current,
            objects: { ...current.objects, [tokenObj.id]: tokenObj },
            battlefield: [...current.battlefield, tokenObj.id],
          };

          const tokEvt = appendEvent(current, {
            type: EventType.TokenCreated,
            playerId: pid,
            objectId: tokenObj.id,
            toZone: Zone.Battlefield,
          });
          current = tokEvt.nextState;
          emitted.push(tokEvt.event);

          const etbEvt = appendEvent(current, {
            type: EventType.EntersBattlefield,
            playerId: pid,
            objectId: tokenObj.id,
            toZone: Zone.Battlefield,
          });
          current = etbEvt.nextState;
          emitted.push(etbEvt.event);
        }
      }
      break;
    }

    case EffectPrimitiveKind.AddMana: {
      for (const pid of resolvePlayerRecipients(current, effect.recipient, context)) {
        const p = current.players[pid];
        if (!p) continue;
        current = {
          ...current,
          players: {
            ...current.players,
            [pid]: {
              ...p,
              manaPool: addManaToPool(p.manaPool, effect.mana),
            },
          },
        };
        const evt = appendEvent(current, {
          type: EventType.ManaAdded,
          playerId: pid,
          sourceId: context.sourceId,
          details: { mana: effect.mana },
        });
        current = evt.nextState;
        emitted.push(evt.event);
      }
      break;
    }

    case EffectPrimitiveKind.GainEnergy: {
      const amount = Math.max(0, effect.amount);
      if (amount > 0) {
        for (const pid of resolvePlayerRecipients(current, effect.recipient, context)) {
          const p = current.players[pid];
          if (!p) continue;
          current = {
            ...current,
            players: {
              ...current.players,
              [pid]: {
                ...p,
                energyCounters: p.energyCounters + amount,
              },
            },
          };
          const evt = appendEvent(current, {
            type: EventType.CounterAdded,
            playerId: pid,
            sourceId: context.sourceId,
            amount,
            details: { counterType: 'ENERGY' },
          });
          current = evt.nextState;
          emitted.push(evt.event);
        }
      }
      break;
    }

    case EffectPrimitiveKind.PayEnergyReflexive: {
      const ctrl = current.players[context.controllerId];
      if (!ctrl || ctrl.energyCounters < effect.energyCost) {
        break;
      }
      // Pay {E} cost once and enqueue exactly ONE reflexive trigger (Rule 603.12)
      current = {
        ...current,
        players: {
          ...current.players,
          [context.controllerId]: {
            ...ctrl,
            energyCounters: ctrl.energyCounters - effect.energyCost,
          },
        },
      };
      const spentEvt = appendEvent(current, {
        type: EventType.CounterRemoved,
        playerId: context.controllerId,
        sourceId: context.sourceId,
        amount: effect.energyCost,
        details: { counterType: 'ENERGY' },
      });
      current = spentEvt.nextState;
      emitted.push(spentEvt.event);

      const trgAlloc = allocateTriggerId(current);
      current = trgAlloc.nextState;
      const tsAlloc = allocateTimestamp(current);
      current = tsAlloc.nextState;

      const reflexiveTrigger: Trigger = {
        id: trgAlloc.id,
        abilityId: `reflexive_${trgAlloc.id}`,
        sourceId: context.sourceId,
        sourceName: effect.reflexiveName,
        sourceZone: current.objects[context.sourceId]?.zone ?? Zone.Battlefield,
        controllerId: context.controllerId,
        triggerEventId: spentEvt.event.id,
        condition: { eventType: EventType.CounterRemoved },
        targetSpecs: effect.reflexiveTargetSpecs,
        effects: effect.reflexiveEffects,
        oracleText: `When you do (${effect.reflexiveName}), apply reflexive trigger effects to target.`,
        createdAtTimestamp: tsAlloc.timestamp,
      };
      current = {
        ...current,
        pendingTriggers: [...current.pendingTriggers, reflexiveTrigger],
      };
      const qEvt = appendEvent(current, {
        type: EventType.TriggerQueued,
        playerId: context.controllerId,
        sourceId: context.sourceId,
        details: { triggerId: reflexiveTrigger.id, reflexive: true },
      });
      current = qEvt.nextState;
      emitted.push(qEvt.event);
      break;
    }

    case EffectPrimitiveKind.OptionalPayEnergy: {
      const ctrl = current.players[context.controllerId];
      const available = ctrl?.energyCounters ?? 0;
      const maxAmount =
        effect.maxAmount !== undefined ? Math.min(available, Math.max(0, effect.maxAmount)) : available;
      if (maxAmount > 0) {
        const chc = allocateChoiceId(current);
        current = {
          ...chc.nextState,
          pendingChoice: {
            id: chc.id,
            kind: PendingChoiceKind.OptionalPayment,
            playerId: context.controllerId,
            sourceId: context.sourceId,
            sourceName: effect.sourceName,
            resource: 'ENERGY',
            minAmount: 0,
            maxAmount,
            targets: context.targets,
            variableEffects: effect.variableEffects,
          },
        };
      }
      break;
    }

    case EffectPrimitiveKind.SearchLibrary: {
      const pid = resolvePlayerRecipients(current, effect.recipient, context)[0] ?? context.controllerId;
      const chc = allocateChoiceId(current);
      current = {
        ...chc.nextState,
        pendingChoice: {
          id: chc.id,
          kind: PendingChoiceKind.SearchLibrary,
          playerId: context.controllerId,
          targetLibraryOwnerId: pid,
          ...(effect.filter !== undefined ? { filter: effect.filter } : {}),
          maxSelect: effect.maxSelect,
          destination: effect.destination,
          ...(effect.destinationPosition !== undefined
            ? { destinationPosition: effect.destinationPosition }
            : {}),
          ...(effect.tapped !== undefined ? { tapped: effect.tapped } : {}),
          revealIfFiltered: effect.revealIfFiltered,
        },
      };
      break;
    }

    case EffectPrimitiveKind.ShuffleLibrary: {
      for (const pid of resolvePlayerRecipients(current, effect.recipient, context)) {
        const shuf = shuffleLibrary(current, pid);
        current = shuf.nextState;
        emitted.push(...shuf.events);
      }
      break;
    }

    case EffectPrimitiveKind.CounterSpell: {
      for (const stkId of resolveStackItemRecipients(effect.recipient, context)) {
        const countered = counterStackItem(current, stkId);
        current = countered.nextState;
        emitted.push(...countered.events);
      }
      break;
    }

    case EffectPrimitiveKind.ApplyContinuousEffect: {
      const effAlloc = allocateEffectId(current);
      current = effAlloc.nextState;
      const tsAlloc = allocateTimestamp(current);
      current = tsAlloc.nextState;

      const effectTemplate = (effect as unknown as { effectTemplate?: Partial<ContinuousEffect> & { filter?: Record<string, unknown> } }).effectTemplate ?? {};
      const baseFilter = effectTemplate.filter ?? {};
      const baseObjectIds = Array.isArray(baseFilter.objectIds) ? baseFilter.objectIds : undefined;
      const boundTargetId =
        context.targets[0]?.kind === 'OBJECT' ? context.targets[0].id : undefined;
      const resolvedFilter = (
        baseObjectIds !== undefined &&
        baseObjectIds.length === 0 &&
        boundTargetId !== undefined
          ? { ...baseFilter, objectIds: [boundTargetId] }
          : baseFilter
      ) as ContinuousEffect['filter'];

      const newEffect: ContinuousEffect = {
        ...(effectTemplate as Omit<ContinuousEffect, 'id' | 'sourceId' | 'controllerId' | 'timestamp' | 'filter'>),
        filter: resolvedFilter,
        id: effAlloc.id,
        sourceId: context.sourceId,
        controllerId: context.controllerId,
        timestamp: tsAlloc.timestamp,
      };
      current = {
        ...current,
        continuousEffects: [...current.continuousEffects, newEffect],
      };
      const evt = appendEvent(current, {
        type: EventType.ContinuousEffectAdded,
        playerId: context.controllerId,
        sourceId: context.sourceId,
        details: { effectId: newEffect.id, layer: newEffect.layer },
      });
      current = evt.nextState;
      emitted.push(evt.event);
      break;
    }

    case EffectPrimitiveKind.ChangeControl: {
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        const effAlloc = allocateEffectId(current);
        current = effAlloc.nextState;
        const tsAlloc = allocateTimestamp(current);
        current = tsAlloc.nextState;

        const ctrlEffect: ContinuousEffect = {
          id: effAlloc.id,
          sourceId: context.sourceId,
          controllerId: context.controllerId,
          layer: Layer.L2_Control,
          timestamp: tsAlloc.timestamp,
          duration: effect.duration,
          filter: { objectIds: [id] },
          operation: { layer: Layer.L2_Control, newControllerId: context.controllerId },
        };
        current = {
          ...current,
          continuousEffects: [...current.continuousEffects, ctrlEffect],
        };
        const evt = appendEvent(current, {
          type: EventType.ControlChanged,
          playerId: context.controllerId,
          objectId: id,
        });
        current = evt.nextState;
        emitted.push(evt.event);
      }
      break;
    }

    case EffectPrimitiveKind.Attach: {
      const attId = resolveObjectRecipients(current, effect.attachmentRecipient, context)[0];
      const tgtId = resolveObjectRecipients(current, effect.targetRecipient, context)[0];
      if (attId && tgtId && attId !== tgtId) {
        const attObj = current.objects[attId];
        const tgtObj = current.objects[tgtId];
        if (attObj && tgtObj && attObj.zone === Zone.Battlefield && tgtObj.zone === Zone.Battlefield) {
          const tsAlloc = allocateTimestamp(current);
          current = tsAlloc.nextState;
          const updatedObjects: Record<ObjectId, CardObject> = { ...current.objects };
          if (attObj.attachedTo && attObj.attachedTo !== tgtId) {
            const oldHost = updatedObjects[attObj.attachedTo];
            if (oldHost) {
              updatedObjects[attObj.attachedTo] = {
                ...oldHost,
                attachments: oldHost.attachments.filter((id) => id !== attId),
              };
            }
          }
          updatedObjects[attId] = { ...attObj, attachedTo: tgtId, timestamp: tsAlloc.timestamp };
          updatedObjects[tgtId] = {
            ...tgtObj,
            attachments: tgtObj.attachments.includes(attId)
              ? tgtObj.attachments
              : [...tgtObj.attachments, attId],
          };
          current = {
            ...current,
            objects: updatedObjects,
          };
          const evt = appendEvent(current, {
            type: EventType.Attached,
            objectId: attId,
            details: { attachedTo: tgtId },
          });
          current = evt.nextState;
          emitted.push(evt.event);
        }
      }
      break;
    }

    case EffectPrimitiveKind.SacrificeUnlessPay: {
      const ids = resolveObjectRecipients(current, effect.recipient, context);
      const ctrl = current.players[context.controllerId];
      if (!ctrl) break;
      const afterPay = payManaCostForContext(
        ctrl.manaPool,
        ctrl.restrictedMana,
        effect.manaCost,
        { kind: 'COST_PAYMENT' },
      );
      if (afterPay !== null) {
        current = {
          ...current,
          players: {
            ...current.players,
            [context.controllerId]: {
              ...ctrl,
              manaPool: afterPay.nextPool,
              ...(afterPay.nextRestrictedMana.length > 0 || ctrl.restrictedMana !== undefined
                ? { restrictedMana: afterPay.nextRestrictedMana }
                : {}),
            },
          },
        };
        const paidEvt = appendEvent(current, {
          type: EventType.ManaSpent,
          playerId: context.controllerId,
          sourceId: context.sourceId,
          details: { manaCost: effect.manaCost.raw ?? '' },
        });
        current = paidEvt.nextState;
        emitted.push(paidEvt.event);
      } else {
        for (const id of ids) {
          const obj = current.objects[id];
          if (!obj || obj.zone !== Zone.Battlefield) continue;
          const moved = moveObjectToZone(current, id, Zone.Graveyard, { position: 'TOP' });
          current = moved.nextState;
          emitted.push(...moved.events);
        }
      }
      break;
    }

    case EffectPrimitiveKind.PhaseOut: {
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        const obj = current.objects[id];
        if (!obj || obj.zone !== Zone.Battlefield || obj.phasedOut) continue;
        current = {
          ...current,
          objects: { ...current.objects, [id]: { ...obj, phasedOut: true } },
        };
        const evt = appendEvent(current, {
          type: EventType.PermanentPhasedOut,
          objectId: id,
        });
        current = evt.nextState;
        emitted.push(evt.event);
      }
      break;
    }

    case EffectPrimitiveKind.Transform: {
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        const obj = current.objects[id];
        if (!obj || !obj.backFace) continue;
        const tsAlloc = allocateTimestamp(current);
        current = tsAlloc.nextState;
        current = {
          ...current,
          objects: {
            ...current.objects,
            [id]: { ...obj, isTransformed: !obj.isTransformed, timestamp: tsAlloc.timestamp },
          },
        };
        const evt = appendEvent(current, {
          type: EventType.PermanentTransformed,
          objectId: id,
        });
        current = evt.nextState;
        emitted.push(evt.event);
      }
      break;
    }

    case EffectPrimitiveKind.Regenerate: {
      for (const id of resolveObjectRecipients(current, effect.recipient, context)) {
        const obj = current.objects[id];
        if (!obj || obj.zone !== Zone.Battlefield) continue;
        const prev = obj.counters['REGENERATION_SHIELD'] ?? 0;
        current = {
          ...current,
          objects: {
            ...current.objects,
            [id]: {
              ...obj,
              counters: {
                ...obj.counters,
                REGENERATION_SHIELD: prev + 1,
              },
            },
          },
        };
        const evt = appendEvent(current, {
          type: EventType.CounterAdded,
          objectId: id,
          amount: 1,
          details: { counterType: 'REGENERATION_SHIELD' },
        });
        current = evt.nextState;
        emitted.push(evt.event);
      }
      break;
    }

    case EffectPrimitiveKind.RevealHand: {
      for (const pid of resolvePlayerRecipients(current, effect.recipient, context)) {
        const p = current.players[pid];
        if (!p) continue;
        const evt = appendEvent(current, {
          type: EventType.CardRevealed,
          playerId: pid,
          sourceId: context.sourceId,
          details: { handSize: p.hand.length, revealedObjectIds: p.hand },
        });
        current = evt.nextState;
        emitted.push(evt.event);
      }
      break;
    }

    case EffectPrimitiveKind.ReflexiveTrigger: {
      // CR 603.12 + CR 603.4: Check intervening-if condition before queueing reflexive trigger!
      if (
        effect.condition !== undefined &&
        !checkInterveningIf(current, effect.condition, context.controllerId, context.sourceId)
      ) {
        break;
      }
      const trgAlloc = allocateTriggerId(current);
      current = trgAlloc.nextState;
      const tsAlloc = allocateTimestamp(current);
      current = tsAlloc.nextState;
      const reflexiveTrigger: Trigger = {
        id: trgAlloc.id,
        abilityId: `reflexive_${trgAlloc.id}`,
        sourceId: context.sourceId,
        sourceName: effect.reflexiveName,
        sourceZone: current.objects[context.sourceId]?.zone ?? Zone.Battlefield,
        controllerId: context.controllerId,
        triggerEventId: `reflexive_evt_${tsAlloc.timestamp}`,
        condition: {
          eventType: EventType.StackItemResolved,
          ...(effect.condition !== undefined ? { interveningIf: effect.condition } : {}),
        },
        targetSpecs: effect.reflexiveTargetSpecs,
        effects: effect.reflexiveEffects,
        oracleText: effect.oracleText ?? `When you do (${effect.reflexiveName}), apply reflexive trigger effects.`,
        createdAtTimestamp: tsAlloc.timestamp,
      };
      current = {
        ...current,
        pendingTriggers: [...current.pendingTriggers, reflexiveTrigger],
      };
      const qEvt = appendEvent(current, {
        type: EventType.TriggerQueued,
        playerId: context.controllerId,
        sourceId: context.sourceId,
        details: { triggerId: reflexiveTrigger.id, reflexive: true },
      });
      current = qEvt.nextState;
      emitted.push(qEvt.event);
      break;
    }

    case EffectPrimitiveKind.SacrificeKeepOnePerType: {
      const excluded = effect.excludeCardTypes ?? [CardType.Land];
      for (const pid of resolvePlayerRecipients(current, effect.recipient, context)) {
        const eligibleIds = current.battlefield.filter((bid) => {
          const obj = current.objects[bid];
          if (!obj || obj.phasedOut) return false;
          const ctrlId = obj.computed?.controllerId ?? obj.controllerId;
          if (ctrlId !== pid) return false;
          const eff = getActiveCardCharacteristics(obj);
          return !excluded.some((exT) => eff.cardTypes.includes(exT));
        });
        if (eligibleIds.length === 0) continue;

        const scoreObj = (bid: ObjectId): number => {
          const obj = current.objects[bid];
          if (!obj) return 0;
          const eff = getActiveCardCharacteristics(obj);
          return eff.manaValue * 10 + (eff.power ?? 0) * 2 + (obj.counters[CounterType.Loyalty] ?? 0) * 3;
        };

        const keepSet = new Set<ObjectId>();
        for (const cType of effect.cardTypes) {
          const bucket = eligibleIds
            .filter((bid) => {
              const obj = current.objects[bid];
              return Boolean(obj && getActiveCardCharacteristics(obj).cardTypes.includes(cType));
            })
            .sort((a, b) => scoreObj(b) - scoreObj(a));
          const pick = bucket.find((bid) => !keepSet.has(bid)) ?? bucket[0];
          if (pick) keepSet.add(pick);
        }

        for (const bid of eligibleIds) {
          if (keepSet.has(bid)) continue;
          if (!current.objects[bid]) continue;
          const moved = moveObjectToZone(current, bid, Zone.Graveyard, { position: 'TOP' });
          current = moved.nextState;
          emitted.push(...moved.events);
        }
      }
      break;
    }

    case EffectPrimitiveKind.NoOp:
      break;
  }

  return { nextState: current, events: emitted };
}

export function resolveTopOfStack(state: GameState): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  if (state.stack.length === 0) {
    return { nextState: state, events: [] };
  }

  const item = state.stack[state.stack.length - 1]!;
  const resolvedItemDetails = buildStackItemDetails(state, item);
  let current: GameState = {
    ...state,
    stack: state.stack.slice(0, -1),
    passedPriorityPlayerIds: [],
  };
  const emitted: GameEvent[] = [];

  // Rule 608.2b: If all targets are now illegal, the spell/ability fizzles
  if (item.targets.length > 0 && !hasAnyLegalTarget(current, item)) {
    if (item.kind === StackItemKind.Spell && !item.isCopy && current.objects[item.sourceId]) {
      const moved = moveObjectToZone(current, item.sourceId, Zone.Graveyard, { position: 'TOP' });
      current = moved.nextState;
      emitted.push(...moved.events);
    }

    const fizzleEvt = appendEvent(current, {
      type: EventType.StackItemFizzled,
      playerId: item.controllerId,
      sourceId: item.sourceId,
      stackItemId: item.id,
      details: resolvedItemDetails,
    });
    current = fizzleEvt.nextState;
    emitted.push(fizzleEvt.event);
    return { nextState: current, events: emitted };
  }

  // Rule 603.4: Re-check intervening-if condition on resolution for triggered abilities
  if (
    item.interveningIf !== undefined &&
    !checkInterveningIf(current, item.interveningIf, item.controllerId, item.sourceId)
  ) {
    const resolvedEvt = appendEvent(current, {
      type: EventType.StackItemResolved,
      playerId: item.controllerId,
      sourceId: item.sourceId,
      stackItemId: item.id,
      details: { ...resolvedItemDetails, interveningIfFailedOnResolution: true },
    });
    current = resolvedEvt.nextState;
    emitted.push(resolvedEvt.event);
    return { nextState: current, events: emitted };
  }

  // Execute written effects in order
  for (const effect of item.effects) {
    const res = executeEffectPrimitive(current, effect, {
      sourceId: item.sourceId,
      sourceName:
        current.objects[item.sourceId]?.base.name ??
        item.sourceName ??
        item.name.replace(/\s+trigger$/i, ''),
      controllerId: item.controllerId,
      ownerId: item.ownerId,
      targets: item.targets,
      xValue: item.xValue,
      ...(item.divisions !== undefined ? { divisions: item.divisions } : {}),
    });
    current = res.nextState;
    emitted.push(...res.events);
  }

  // Move resolved spell card to Battlefield (if permanent) or Graveyard (if instant/sorcery)
  if (item.kind === StackItemKind.Spell && !item.isCopy) {
    const sourceObj = current.objects[item.sourceId];
    if (sourceObj && sourceObj.zone === Zone.Stack) {
      const effective = sourceObj.computed?.effective ?? sourceObj.base;
      const isPermanent = effective.cardTypes.some((t) => PERMANENT_CARD_TYPES.includes(t));

      if (isPermanent) {
        const moved = moveObjectToZone(current, sourceObj.id, Zone.Battlefield, {
          controllerId: item.controllerId,
          ...(item.readAheadChapter !== undefined
            ? { readAheadChapter: item.readAheadChapter }
            : {}),
        });
        current = moved.nextState;
        emitted.push(...moved.events);

        // Clear summoning sickness if the entering permanent has Haste
        const entered = current.objects[moved.newObjectId];
        if (entered && hasKeyword(entered, Keyword.Haste)) {
          current = {
            ...current,
            objects: {
              ...current.objects,
              [moved.newObjectId]: {
                ...entered,
                summoningSick: false,
              },
            },
          };
        }
      } else {
        const moved = moveObjectToZone(current, sourceObj.id, Zone.Graveyard, { position: 'TOP' });
        current = moved.nextState;
        emitted.push(...moved.events);
      }
    }
  }

  const resolvedEvt = appendEvent(current, {
    type: EventType.StackItemResolved,
    playerId: item.controllerId,
    sourceId: item.sourceId,
    stackItemId: item.id,
    details: resolvedItemDetails,
  });
  current = resolvedEvt.nextState;
  emitted.push(resolvedEvt.event);

  return { nextState: current, events: emitted };
}

export function resolveOptionalPaymentChoice(
  state: GameState,
  action: Extract<Action, { type: ActionType.ResolveOptionalPayment }>,
): EngineResult {
  const choice = state.pendingChoice;
  if (!choice || choice.kind !== PendingChoiceKind.OptionalPayment) {
    return {
      nextState: state,
      events: [],
      errors: [{ code: EngineErrorCode.NoPendingChoice, message: 'No optional payment choice pending' }],
    };
  }
  if (choice.playerId !== action.playerId) {
    return {
      nextState: state,
      events: [],
      errors: [{ code: EngineErrorCode.NotYourPriority, message: 'Not your optional payment choice' }],
    };
  }
  if (
    !Number.isInteger(action.amount) ||
    action.amount < choice.minAmount ||
    action.amount > choice.maxAmount
  ) {
    return {
      nextState: state,
      events: [],
      errors: [
        {
          code: EngineErrorCode.InvalidAction,
          message: `Optional payment amount must be an integer between ${choice.minAmount} and ${choice.maxAmount}`,
        },
      ],
    };
  }

  let current: GameState = { ...state, pendingChoice: null };
  const emitted: GameEvent[] = [];

  if (action.amount > 0) {
    const player = current.players[action.playerId];
    if (!player || player.energyCounters < action.amount) {
      return {
        nextState: state,
        events: [],
        errors: [{ code: EngineErrorCode.InvalidAction, message: 'Insufficient energy counters' }],
      };
    }
    current = {
      ...current,
      players: {
        ...current.players,
        [action.playerId]: {
          ...player,
          energyCounters: player.energyCounters - action.amount,
        },
      },
    };
    const spentEvt = appendEvent(current, {
      type: EventType.CounterRemoved,
      playerId: action.playerId,
      sourceId: choice.sourceId,
      amount: action.amount,
      details: { counterType: 'ENERGY' },
    });
    current = spentEvt.nextState;
    emitted.push(spentEvt.event);

    for (const eff of choice.variableEffects) {
      const res = executeEffectPrimitive(current, eff, {
        sourceId: choice.sourceId,
        controllerId: action.playerId,
        ownerId: action.playerId,
        targets: choice.targets,
        xValue: action.amount,
      });
      current = res.nextState;
      emitted.push(...res.events);
    }
  }

  return { nextState: current, events: emitted, errors: [] };
}

export function resolveChoosePermanentToBounce(
  state: GameState,
  action: Extract<Action, { type: ActionType.ChoosePermanentToBounce }>,
): EngineResult {
  const choice = state.pendingChoice;
  if (!choice || choice.kind !== PendingChoiceKind.ChoosePermanentToBounce) {
    return {
      nextState: state,
      events: [],
      errors: [{ code: EngineErrorCode.NoPendingChoice, message: 'No bounce choice pending' }],
    };
  }
  if (choice.playerId !== action.playerId) {
    return {
      nextState: state,
      events: [],
      errors: [{ code: EngineErrorCode.NotYourPriority, message: 'Not your bounce choice' }],
    };
  }
  if (!choice.candidateObjectIds.includes(action.objectId) || !state.objects[action.objectId]) {
    return {
      nextState: state,
      events: [],
      errors: [{ code: EngineErrorCode.IllegalTarget, message: 'Chosen permanent is not a legal bounce candidate' }],
    };
  }

  let current: GameState = { ...state, pendingChoice: null };
  const moved = moveObjectToZone(current, action.objectId, Zone.Hand);
  current = moved.nextState;
  return { nextState: current, events: moved.events, errors: [] };
}
