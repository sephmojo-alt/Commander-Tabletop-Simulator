/**
 * Commander Tabletop Simulator — Core Priority Loop, APNAP & Action Dispatcher (Rule 117)
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 */

import { activateAbility, castSpell } from './casting';
import { evaluateAllCharacteristics } from './layers';
import { activateManaAbility } from './mana';
import { allocateEventId, allocateObjectId, allocateTimestamp } from './rng';
import { executeSearch, resolveScryOrSurveil } from './search';
import { createCardObject, getAPNAPOrder, getNextLivingPlayerId } from './state';
import {
  resolveChoosePermanentToBounce,
  resolveOptionalPaymentChoice,
  resolveTopOfStack,
} from './stack';
import { hasKeyword } from './targeting';
import {
  collectTriggersForEvents,
  flushTriggersToStack,
  resolveTriggerOrderChoice,
} from './triggers';
import { advanceStep, playLand } from './turn';
import {
  AbilityKind,
  ActionType,
  CardType,
  EngineErrorCode,
  EventType,
  Keyword,
  PendingChoiceKind,
  SbaType,
  StackItemKind,
  TurnStep,
  Zone,
  type Action,
  type AttackerDeclaration,
  type BlockerDeclaration,
  type CardObject,
  type EngineError,
  type EngineResult,
  type GameEvent,
  type GameState,
  type ObjectId,
  type PlayerId,
} from './types';
import { discardCard, moveObjectToZone } from './zones';

export interface PriorityLoopHooks {
  readonly runSbaLoop?: (state: GameState) => {
    readonly nextState: GameState;
    readonly sbasApplied: number;
    readonly events: readonly GameEvent[];
  };
  readonly flushTriggers?: (state: GameState) => {
    readonly nextState: GameState;
    readonly triggersAdded: number;
    readonly events: readonly GameEvent[];
  };
  readonly evaluateLayers?: (state: GameState) => GameState;
  readonly resolveCombatAction?: (state: GameState, action: Action) => EngineResult;
  readonly resolveReplacementAction?: (state: GameState, action: Action) => EngineResult;
  readonly resolveTriggerOrderAction?: (state: GameState, action: Action) => EngineResult;
}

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

/**
 * Lightweight baseline SBA pass used when Phase 3 `sba.ts` hook is not injected,
 * guaranteeing Rule 704 core quiescence (<=0 life, empty library draw, poison,
 * commander combat damage, 0 toughness, lethal/deathtouch damage, tokens off battlefield).
 */
function runBaselineSbaLoop(state: GameState): {
  readonly nextState: GameState;
  readonly sbasApplied: number;
  readonly events: readonly GameEvent[];
} {
  let current = state;
  let totalApplied = 0;
  const emitted: GameEvent[] = [];

  for (let iter = 0; iter < current.config.maxSbaIterations; iter += 1) {
    if (current.gameOver) break;
    current = evaluateAllCharacteristics(current);
    let appliedThisPass = 0;

    // 1. Check player loss conditions simultaneously
    const newlyLost: { readonly playerId: PlayerId; readonly reason: SbaType }[] = [];
    for (const pid of current.turnOrder) {
      const p = current.players[pid];
      if (!p || p.hasLost) continue;
      if (p.life <= 0) {
        newlyLost.push({ playerId: pid, reason: SbaType.ZeroOrLessLife });
      } else if (p.hasDrawnFromEmptyLibrary) {
        newlyLost.push({ playerId: pid, reason: SbaType.EmptyLibraryDraw });
      } else if (p.poisonCounters >= current.config.poisonLossThreshold) {
        newlyLost.push({ playerId: pid, reason: SbaType.TenPoisonCounters });
      } else if (
        Object.values(p.commanderDamageReceived).some(
          (dmg) => dmg >= current.config.commanderDamageThreshold,
        )
      ) {
        newlyLost.push({ playerId: pid, reason: SbaType.CommanderCombatDamage });
      }
    }

    if (newlyLost.length > 0) {
      const updatedPlayers = { ...current.players };
      for (const loss of newlyLost) {
        const p = updatedPlayers[loss.playerId];
        if (!p) continue;
        updatedPlayers[loss.playerId] = {
          ...p,
          hasLost: true,
          lossReason: loss.reason,
        };
      }
      current = { ...current, players: updatedPlayers };
      for (const loss of newlyLost) {
        appliedThisPass += 1;
        const sbaEvt = appendEvent(current, {
          type: EventType.SbaApplied,
          playerId: loss.playerId,
          details: { sbaType: loss.reason },
        });
        current = sbaEvt.nextState;
        emitted.push(sbaEvt.event);

        const lostEvt = appendEvent(current, {
          type: EventType.PlayerLost,
          playerId: loss.playerId,
          details: { reason: loss.reason },
        });
        current = lostEvt.nextState;
        emitted.push(lostEvt.event);
      }
    }

    // 2. Check creature deaths (0 toughness, lethal damage, deathtouch)
    const dyingIds: { readonly id: ObjectId; readonly reason: SbaType }[] = [];
    for (const id of current.battlefield) {
      const obj = current.objects[id];
      if (!obj || obj.phasedOut) continue;
      const effective = obj.computed?.effective ?? obj.base;
      if (!effective.cardTypes.includes(CardType.Creature) || effective.toughness === null) {
        continue;
      }
      const indestructible = hasKeyword(obj, Keyword.Indestructible);
      if (effective.toughness <= 0) {
        dyingIds.push({ id, reason: SbaType.ZeroOrLessToughness });
      } else if (!indestructible && obj.deathtouchDamageMarked) {
        dyingIds.push({ id, reason: SbaType.DeathtouchDamage });
      } else if (!indestructible && obj.damageMarked >= effective.toughness) {
        dyingIds.push({ id, reason: SbaType.LethalDamage });
      }
    }

    for (const dying of dyingIds) {
      if (!current.objects[dying.id]) continue;
      appliedThisPass += 1;
      const moved = moveObjectToZone(current, dying.id, Zone.Graveyard, { position: 'TOP' });
      current = moved.nextState;
      emitted.push(...moved.events);
      const sbaEvt = appendEvent(current, {
        type: EventType.SbaApplied,
        objectId: moved.newObjectId,
        details: { sbaType: dying.reason },
      });
      current = sbaEvt.nextState;
      emitted.push(sbaEvt.event);
    }

    // 3. Remove tokens that left the battlefield (Rule 704.5d)
    const strayTokens: ObjectId[] = [];
    for (const obj of Object.values(current.objects)) {
      if (obj.isToken && obj.zone !== Zone.Battlefield) {
        strayTokens.push(obj.id);
      }
    }
    if (strayTokens.length > 0) {
      const nextObjects = { ...current.objects };
      const nextPlayers = { ...current.players };
      let nextExile = current.exile;
      let nextCommand = current.command;

      for (const tid of strayTokens) {
        const tok = nextObjects[tid];
        if (!tok) continue;
        delete nextObjects[tid];
        const owner = nextPlayers[tok.ownerId];
        if (owner) {
          nextPlayers[tok.ownerId] = {
            ...owner,
            hand: owner.hand.filter((id) => id !== tid),
            library: owner.library.filter((id) => id !== tid),
            graveyard: owner.graveyard.filter((id) => id !== tid),
          };
        }
        nextExile = nextExile.filter((id) => id !== tid);
        nextCommand = nextCommand.filter((id) => id !== tid);
        appliedThisPass += 1;
      }

      current = {
        ...current,
        objects: nextObjects,
        players: nextPlayers,
        exile: nextExile,
        command: nextCommand,
      };
    }

    // 3b. CR 714.4: Sacrifice Sagas whose lore counters >= final chapter once no chapter ability is on stack or pending
    const finishedSagaIds: ObjectId[] = [];
    for (const id of current.battlefield) {
      const obj = current.objects[id];
      if (!obj || obj.phasedOut) continue;
      const effective =
        obj.computed?.effective ?? (obj.isTransformed && obj.backFace ? obj.backFace : obj.base);
      if (!effective.subtypes.some((s) => s.toLowerCase() === 'saga')) continue;
      let finalChapter = effective.sagaFinalChapter ?? 0;
      for (const ab of effective.abilities) {
        if (ab.kind === AbilityKind.Triggered && ab.condition.sagaChapter !== undefined) {
          finalChapter = Math.max(finalChapter, ab.condition.sagaChapter);
        }
      }
      if (finalChapter <= 0) continue;
      const loreCount = obj.counters['LORE'] ?? 0;
      if (loreCount < finalChapter) continue;
      const hasChapterOnStack = current.stack.some(
        (stk) => stk.sourceId === id && stk.kind === StackItemKind.TriggeredAbility,
      );
      const hasChapterPending = current.pendingTriggers.some((trg) => trg.sourceId === id);
      if (!hasChapterOnStack && !hasChapterPending) {
        finishedSagaIds.push(id);
      }
    }
    for (const sagaId of finishedSagaIds) {
      if (!current.objects[sagaId]) continue;
      appliedThisPass += 1;
      const moved = moveObjectToZone(current, sagaId, Zone.Graveyard, { position: 'TOP' });
      current = moved.nextState;
      emitted.push(...moved.events);
      const sbaEvt = appendEvent(current, {
        type: EventType.SbaApplied,
        objectId: moved.newObjectId,
        details: { sbaType: SbaType.SagaFinalChapter },
      });
      current = sbaEvt.nextState;
      emitted.push(sbaEvt.event);
    }

    // 4. Check game over (<= 1 living player)
    const living = current.turnOrder.filter((pid) => current.players[pid]?.hasLost === false);
    if (living.length <= 1) {
      current = {
        ...current,
        gameOver: true,
        winnerId: living.length === 1 ? (living[0] ?? null) : null,
        isDraw: living.length === 0,
        priorityPlayerId: null,
      };
      const endEvt = appendEvent(current, {
        type: EventType.GameEnded,
        ...(current.winnerId !== null ? { playerId: current.winnerId } : {}),
      });
      current = endEvt.nextState;
      emitted.push(endEvt.event);
      totalApplied += appliedThisPass;
      break;
    }

    if (appliedThisPass === 0) {
      break;
    }
    totalApplied += appliedThisPass;
    if (current.step === TurnStep.Cleanup) {
      current = { ...current, cleanupRetryNeeded: true };
    }
  }

  return { nextState: current, sbasApplied: totalApplied, events: emitted };
}

export function runPriorityLoop(
  state: GameState,
  grantToPlayerId: PlayerId,
  hooks?: PriorityLoopHooks,
): {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
} {
  let current = state;
  const emitted: GameEvent[] = [];

  for (let iter = 0; iter < current.config.maxSbaIterations; iter += 1) {
    current = hooks?.evaluateLayers
      ? hooks.evaluateLayers(current)
      : evaluateAllCharacteristics(current);

    const sbaRes = hooks?.runSbaLoop ? hooks.runSbaLoop(current) : runBaselineSbaLoop(current);
    current = sbaRes.nextState;
    emitted.push(...sbaRes.events);

    if (current.gameOver || current.pendingChoice !== null) {
      return {
        nextState: { ...current, priorityPlayerId: null },
        events: emitted,
      };
    }

    const trigRes = hooks?.flushTriggers
      ? hooks.flushTriggers(current)
      : flushTriggersToStack(current);
    current = trigRes.nextState;
    emitted.push(...trigRes.events);
    if (current.pendingChoice !== null) {
      return {
        nextState: { ...current, priorityPlayerId: null },
        events: emitted,
      };
    }
    if (trigRes.triggersAdded > 0) {
      // Rule 117.5: if any triggers were put on stack, loop back to Step 1 (SBAs)
      continue;
    }

    // Step 3: Grant priority to requested player (or first living APNAP player)
    const livingOrder = getAPNAPOrder(current);
    const recipient = livingOrder.includes(grantToPlayerId)
      ? grantToPlayerId
      : (livingOrder[0] ?? null);

    if (recipient === null) {
      return {
        nextState: { ...current, priorityPlayerId: null },
        events: emitted,
      };
    }

    current = {
      ...current,
      priorityPlayerId: recipient,
    };
    const grantedEvt = appendEvent(current, {
      type: EventType.PriorityGranted,
      playerId: recipient,
    });
    current = grantedEvt.nextState;
    emitted.push(grantedEvt.event);
    return { nextState: current, events: emitted };
  }

  return { nextState: current, events: emitted };
}

export function passPriority(
  state: GameState,
  playerId: PlayerId,
  hooks?: PriorityLoopHooks,
): EngineResult {
  if (state.gameOver) {
    return errorResult(state, EngineErrorCode.GameAlreadyOver, 'Game is already over');
  }
  if (state.pendingChoice !== null) {
    return errorResult(
      state,
      EngineErrorCode.PendingChoiceRequired,
      'Must resolve pending choice before passing priority',
    );
  }
  if (state.priorityPlayerId !== playerId) {
    return errorResult(
      state,
      EngineErrorCode.NotYourPriority,
      `Player "${playerId}" does not hold priority`,
    );
  }

  let current = state;
  const emitted: GameEvent[] = [];

  const passedEvt = appendEvent(current, {
    type: EventType.PriorityPassed,
    playerId,
  });
  current = passedEvt.nextState;
  emitted.push(passedEvt.event);

  const nextPassed = current.passedPriorityPlayerIds.includes(playerId)
    ? current.passedPriorityPlayerIds
    : [...current.passedPriorityPlayerIds, playerId];

  current = {
    ...current,
    passedPriorityPlayerIds: nextPassed,
  };

  const living = getAPNAPOrder(current);
  const allPassed = living.length > 0 && living.every((pid) => nextPassed.includes(pid));

  if (allPassed) {
    if (current.stack.length > 0) {
      const resolved = resolveTopOfStack(current);
      current = resolved.nextState;
      emitted.push(...resolved.events);
      const collected = collectTriggersForEvents(current, resolved.events);
      current = collected.nextState;
      emitted.push(...collected.events);
      const looped = runPriorityLoop(current, current.activePlayerId, hooks);
      return {
        nextState: looped.nextState,
        events: [...emitted, ...looped.events],
        errors: [],
      };
    }

    // Empty stack: advance step/turn
    const stepped = advanceStep(current);
    current = stepped.nextState;
    emitted.push(...stepped.events);
    const collected = collectTriggersForEvents(current, stepped.events);
    current = collected.nextState;
    emitted.push(...collected.events);

    if (!current.gameOver && current.pendingChoice === null && current.priorityPlayerId !== null) {
      const looped = runPriorityLoop(current, current.activePlayerId, hooks);
      return {
        nextState: looped.nextState,
        events: [...emitted, ...looped.events],
        errors: [],
      };
    }

    return { nextState: current, events: emitted, errors: [] };
  }

  const nextPlayer = getNextLivingPlayerId(current, playerId);
  if (nextPlayer === null) {
    return { nextState: current, events: emitted, errors: [] };
  }

  const looped = runPriorityLoop(current, nextPlayer, hooks);
  return {
    nextState: looped.nextState,
    events: [...emitted, ...looped.events],
    errors: [],
  };
}

export function applySandboxOverride(
  state: GameState,
  action: Extract<Action, { type: ActionType.SandboxOverride }>,
): EngineResult {
  if (!state.config.sandboxModeEnabled) {
    return errorResult(
      state,
      EngineErrorCode.SandboxDisabled,
      'Sandbox Mode Override is disabled in GameConfig',
    );
  }

  let current = state;
  const emitted: GameEvent[] = [];
  const op = action.operation;

  switch (op.op) {
    case 'TOGGLE_TAP': {
      const obj = current.objects[op.objectId];
      if (!obj) {
        return errorResult(state, EngineErrorCode.ObjectNotFound, 'Object not found');
      }
      current = {
        ...current,
        objects: {
          ...current.objects,
          [op.objectId]: { ...obj, tapped: !obj.tapped },
        },
      };
      break;
    }

    case 'SET_COUNTER': {
      const obj = current.objects[op.objectId];
      if (!obj) {
        return errorResult(state, EngineErrorCode.ObjectNotFound, 'Object not found');
      }
      const nextCount = Math.max(0, (obj.counters[op.counterType] ?? 0) + op.delta);
      current = {
        ...current,
        objects: {
          ...current.objects,
          [op.objectId]: {
            ...obj,
            counters: { ...obj.counters, [op.counterType]: nextCount },
          },
        },
      };
      break;
    }

    case 'CREATE_TOKEN_COPY': {
      const src = current.objects[op.sourceId];
      if (!src) {
        return errorResult(state, EngineErrorCode.ObjectNotFound, 'Source object not found');
      }
      const objAlloc = allocateObjectId(current);
      current = objAlloc.nextState;
      const tsAlloc = allocateTimestamp(current);
      current = tsAlloc.nextState;
      const tok = createCardObject({
        id: objAlloc.id,
        cardInstanceKey: `tok_${objAlloc.id}`,
        cardDefId: src.cardDefId,
        ownerId: op.controllerId,
        zone: Zone.Battlefield,
        base: src.computed?.copiable ?? src.base,
        isToken: true,
        timestamp: tsAlloc.timestamp,
      });
      current = {
        ...current,
        objects: { ...current.objects, [tok.id]: tok },
        battlefield: [...current.battlefield, tok.id],
      };
      break;
    }

    case 'ATTACH': {
      const att = current.objects[op.attachmentId];
      if (!att) {
        return errorResult(state, EngineErrorCode.ObjectNotFound, 'Attachment not found');
      }
      const nextObjects: Record<ObjectId, CardObject> = {
        ...current.objects,
        [op.attachmentId]: { ...att, attachedTo: op.targetId },
      };
      if (op.targetId !== null) {
        const tgt = nextObjects[op.targetId];
        if (!tgt) {
          return errorResult(state, EngineErrorCode.ObjectNotFound, 'Target permanent not found');
        }
        nextObjects[op.targetId] = {
          ...tgt,
          attachments: tgt.attachments.includes(op.attachmentId)
            ? tgt.attachments
            : [...tgt.attachments, op.attachmentId],
        };
      }
      current = { ...current, objects: nextObjects };
      break;
    }

    case 'CHANGE_CONTROLLER': {
      const obj = current.objects[op.objectId];
      if (!obj) {
        return errorResult(state, EngineErrorCode.ObjectNotFound, 'Object not found');
      }
      current = {
        ...current,
        objects: {
          ...current.objects,
          [op.objectId]: { ...obj, controllerId: op.newControllerId },
        },
      };
      break;
    }

    case 'MOVE_ZONE': {
      if (!current.objects[op.objectId]) {
        return errorResult(state, EngineErrorCode.ObjectNotFound, 'Object not found');
      }
      const moved = moveObjectToZone(current, op.objectId, op.destination, {
        ...(op.position !== undefined ? { position: op.position } : {}),
      });
      current = moved.nextState;
      emitted.push(...moved.events);
      break;
    }

    case 'ADJUST_LIFE': {
      const p = current.players[op.targetPlayerId];
      if (!p) {
        return errorResult(state, EngineErrorCode.PlayerNotFound, 'Player not found');
      }
      current = {
        ...current,
        players: {
          ...current.players,
          [op.targetPlayerId]: { ...p, life: p.life + op.delta },
        },
      };
      break;
    }

    case 'RESOLVE_TOP_OF_STACK': {
      const res = resolveTopOfStack(current);
      current = res.nextState;
      emitted.push(...res.events);
      break;
    }

    case 'REVEAL_CARD': {
      const obj = current.objects[op.objectId];
      if (!obj) {
        return errorResult(state, EngineErrorCode.ObjectNotFound, 'Object not found');
      }
      current = {
        ...current,
        objects: {
          ...current.objects,
          [op.objectId]: { ...obj, revealedTo: op.revealTo },
        },
      };
      break;
    }
  }

  const overrideEvt = appendEvent(current, {
    type: EventType.SandboxOverrideApplied,
    playerId: action.playerId,
    details: { op: op.op, reason: action.reason ?? '' },
  });
  current = overrideEvt.nextState;
  emitted.push(overrideEvt.event);

  return { nextState: current, events: emitted, errors: [] };
}

/**
 * Baseline combat fallback used when Phase 4 `combat.ts` hook is not injected,
 * enabling end-to-end 2P/4P combat resolution during Phase 2 & early Phase 5 fuzzing.
 */
function handleBaselineCombatAction(state: GameState, action: Action): EngineResult {
  if (action.type === ActionType.DeclareAttackers) {
    if (
      state.step !== TurnStep.DeclareAttackers ||
      state.activePlayerId !== action.playerId ||
      state.combat?.attackersDeclared === true
    ) {
      return errorResult(state, EngineErrorCode.IllegalTiming, 'Cannot declare attackers now');
    }
    const updatedObjects = { ...state.objects };
    const attackers: AttackerDeclaration[] = [];
    const defendersSet = new Set<PlayerId>();

    for (const decl of action.declarations) {
      const obj = updatedObjects[decl.attackerId];
      if (!obj || obj.zone !== Zone.Battlefield) {
        return errorResult(state, EngineErrorCode.IllegalAttacker, 'Attacker not on battlefield');
      }
      const eff = obj.computed?.effective ?? obj.base;
      const ctrl = obj.computed?.controllerId ?? obj.controllerId;
      if (
        ctrl !== action.playerId ||
        !eff.cardTypes.includes(CardType.Creature) ||
        obj.tapped ||
        hasKeyword(obj, Keyword.Defender) ||
        (obj.summoningSick && !hasKeyword(obj, Keyword.Haste))
      ) {
        return errorResult(state, EngineErrorCode.IllegalAttacker, 'Creature cannot legally attack');
      }
      if (!hasKeyword(obj, Keyword.Vigilance)) {
        updatedObjects[decl.attackerId] = { ...obj, tapped: true };
      }
      attackers.push({
        attackerId: decl.attackerId,
        controllerId: action.playerId,
        defender: decl.defender,
        blockedBy: [],
        damageAssignmentOrder: [],
        hasDealtFirstStrikeDamage: false,
        hasDealtRegularDamage: false,
      });
      if (decl.defender.kind === 'PLAYER') {
        defendersSet.add(decl.defender.id);
      }
    }

    const apnapDefenders = getAPNAPOrder(state).filter((pid) => defendersSet.has(pid));
    const firstStrikeNeeded = attackers.some((a) => {
      const o = updatedObjects[a.attackerId];
      return o ? hasKeyword(o, Keyword.FirstStrike) || hasKeyword(o, Keyword.DoubleStrike) : false;
    });

    let current: GameState = {
      ...state,
      objects: updatedObjects,
      combat: {
        attackersDeclared: true,
        blockersDeclaredBy: [],
        defendersPendingBlockDeclaration: apnapDefenders,
        attackers,
        blockers: [],
        firstStrikeStepNeeded: firstStrikeNeeded,
        damageAssignments: [],
      },
      priorityPlayerId: state.activePlayerId,
      passedPriorityPlayerIds: [],
    };
    const emitted: GameEvent[] = [];

    // Emit batch AttackersDeclared ONCE per combat declaration (Rule 508.3d: "Whenever you attack")
    const batchEvt = appendEvent(current, {
      type: EventType.AttackersDeclared,
      playerId: action.playerId,
      details: {
        count: attackers.length,
        attackerIds: attackers.map((a) => a.attackerId),
      },
    });
    current = batchEvt.nextState;
    emitted.push(batchEvt.event);

    // Emit CreatureAttacked ONCE per individual declared attacker (Rule 508.3a: "Whenever ~ attacks")
    for (const att of attackers) {
      const attEvt = appendEvent(current, {
        type: EventType.CreatureAttacked,
        playerId: action.playerId,
        sourceId: att.attackerId,
        objectId: att.attackerId,
        details: { defender: att.defender },
      });
      current = attEvt.nextState;
      emitted.push(attEvt.event);
    }

    return { nextState: current, events: emitted, errors: [] };
  }

  if (action.type === ActionType.DeclareBlockers) {
    if (state.step !== TurnStep.DeclareBlockers || !state.combat) {
      return errorResult(state, EngineErrorCode.IllegalTiming, 'Cannot declare blockers now');
    }
    const nextDefender = state.combat.defendersPendingBlockDeclaration[0];
    if (nextDefender !== action.playerId) {
      return errorResult(state, EngineErrorCode.NotYourPriority, 'Not your turn to declare blockers');
    }

    const nextBlockers: BlockerDeclaration[] = [...state.combat.blockers];
    const nextAttackers: AttackerDeclaration[] = state.combat.attackers.map((a) => ({
      ...a,
      blockedBy: [...a.blockedBy],
      damageAssignmentOrder: [...a.damageAssignmentOrder],
    }));

    for (const decl of action.declarations) {
      const obj = state.objects[decl.blockerId];
      if (!obj || obj.zone !== Zone.Battlefield || obj.tapped) {
        return errorResult(state, EngineErrorCode.IllegalBlocker, 'Blocker must be untapped on battlefield');
      }
      const ctrl = obj.computed?.controllerId ?? obj.controllerId;
      const eff = obj.computed?.effective ?? obj.base;
      if (ctrl !== action.playerId || !eff.cardTypes.includes(CardType.Creature)) {
        return errorResult(state, EngineErrorCode.IllegalBlocker, 'Invalid blocker');
      }
      if (eff.cantBlock) {
        return errorResult(state, EngineErrorCode.IllegalBlocker, `${eff.name} can't block`);
      }
      for (const attId of decl.blockingAttackerIds) {
        const attObj = state.objects[attId];
        const attEff = attObj ? (attObj.computed?.effective ?? attObj.base) : undefined;
        if (attEff?.cantBeBlocked) {
          return errorResult(
            state,
            EngineErrorCode.IllegalBlocker,
            `${attEff.name} can't be blocked`,
          );
        }
      }
      nextBlockers.push({
        blockerId: decl.blockerId,
        controllerId: action.playerId,
        blockingAttackerIds: decl.blockingAttackerIds,
        damageAssignmentOrder: decl.blockingAttackerIds,
        hasDealtFirstStrikeDamage: false,
        hasDealtRegularDamage: false,
      });
      for (const attId of decl.blockingAttackerIds) {
        const att = nextAttackers.find((a) => a.attackerId === attId);
        if (att) {
          (att.blockedBy as ObjectId[]).push(decl.blockerId);
          (att.damageAssignmentOrder as ObjectId[]).push(decl.blockerId);
        }
      }
    }

    // Apply simplified combat damage immediately on final defender block so baseline games progress cleanly
    const remainingDefenders = state.combat.defendersPendingBlockDeclaration.slice(1);
    let current: GameState = {
      ...state,
      combat: {
        ...state.combat,
        blockersDeclaredBy: [...state.combat.blockersDeclaredBy, action.playerId],
        defendersPendingBlockDeclaration: remainingDefenders,
        attackers: nextAttackers,
        blockers: nextBlockers,
      },
      priorityPlayerId: state.activePlayerId,
      passedPriorityPlayerIds: [],
    };
    const emitted: GameEvent[] = [];
    const evt = appendEvent(current, {
      type: EventType.BlockersDeclared,
      playerId: action.playerId,
      details: { count: action.declarations.length },
    });
    current = evt.nextState;
    emitted.push(evt.event);

    // Resolve unblocked attacker damage in baseline mode when all defenders declared
    if (remainingDefenders.length === 0) {
      for (const att of nextAttackers) {
        const attObj = current.objects[att.attackerId];
        if (!attObj) continue;
        const attEff = attObj.computed?.effective ?? attObj.base;
        const power = Math.max(0, attEff.power ?? 0);
        if (power <= 0) continue;

        if (att.blockedBy.length === 0 && att.defender.kind === 'PLAYER') {
          const defPlayer = current.players[att.defender.id];
          if (!defPlayer) continue;
          const prevCmdDmg = defPlayer.commanderDamageReceived[attObj.cardInstanceKey] ?? 0;
          current = {
            ...current,
            players: {
              ...current.players,
              [att.defender.id]: {
                ...defPlayer,
                life: defPlayer.life - power,
                ...(attObj.isCommander
                  ? {
                      commanderDamageReceived: {
                        ...defPlayer.commanderDamageReceived,
                        [attObj.cardInstanceKey]: prevCmdDmg + power,
                      },
                    }
                  : {}),
              },
            },
          };
          const dmgEvt = appendEvent(current, {
            type: EventType.CombatDamageDealt,
            playerId: att.defender.id,
            sourceId: att.attackerId,
            amount: power,
          });
          current = dmgEvt.nextState;
          emitted.push(dmgEvt.event);

          if (hasKeyword(attObj, Keyword.Lifelink)) {
            const attCtrlId = attObj.computed?.controllerId ?? attObj.controllerId;
            const attCtrl = current.players[attCtrlId];
            if (attCtrl) {
              current = {
                ...current,
                players: {
                  ...current.players,
                  [attCtrlId]: {
                    ...attCtrl,
                    life: attCtrl.life + power,
                    lifeGainedThisTurn: (attCtrl.lifeGainedThisTurn ?? 0) + power,
                  },
                },
              };
              const lifeEvt = appendEvent(current, {
                type: EventType.LifeChanged,
                playerId: attCtrlId,
                sourceId: att.attackerId,
                amount: power,
              });
              current = lifeEvt.nextState;
              emitted.push(lifeEvt.event);
            }
          }
        } else if (att.blockedBy.length > 0) {
          const firstBlockerId = att.blockedBy[0]!;
          const blkObj = current.objects[firstBlockerId];
          if (blkObj) {
            const blkEff = blkObj.computed?.effective ?? blkObj.base;
            const blkPower = Math.max(0, blkEff.power ?? 0);
            current = {
              ...current,
              objects: {
                ...current.objects,
                [firstBlockerId]: {
                  ...blkObj,
                  damageMarked: blkObj.damageMarked + power,
                  deathtouchDamageMarked:
                    blkObj.deathtouchDamageMarked || hasKeyword(attObj, Keyword.Deathtouch),
                },
                [att.attackerId]: {
                  ...attObj,
                  damageMarked: attObj.damageMarked + blkPower,
                  deathtouchDamageMarked:
                    attObj.deathtouchDamageMarked || hasKeyword(blkObj, Keyword.Deathtouch),
                },
              },
            };

            if (power > 0 && hasKeyword(attObj, Keyword.Lifelink)) {
              const attCtrlId = attObj.computed?.controllerId ?? attObj.controllerId;
              const attCtrl = current.players[attCtrlId];
              if (attCtrl) {
                current = {
                  ...current,
                  players: {
                    ...current.players,
                    [attCtrlId]: {
                      ...attCtrl,
                      life: attCtrl.life + power,
                      lifeGainedThisTurn: (attCtrl.lifeGainedThisTurn ?? 0) + power,
                    },
                  },
                };
                const lifeEvt = appendEvent(current, {
                  type: EventType.LifeChanged,
                  playerId: attCtrlId,
                  sourceId: att.attackerId,
                  amount: power,
                });
                current = lifeEvt.nextState;
                emitted.push(lifeEvt.event);
              }
            }
            if (blkPower > 0 && hasKeyword(blkObj, Keyword.Lifelink)) {
              const blkCtrlId = blkObj.computed?.controllerId ?? blkObj.controllerId;
              const blkCtrl = current.players[blkCtrlId];
              if (blkCtrl) {
                current = {
                  ...current,
                  players: {
                    ...current.players,
                    [blkCtrlId]: {
                      ...blkCtrl,
                      life: blkCtrl.life + blkPower,
                      lifeGainedThisTurn: (blkCtrl.lifeGainedThisTurn ?? 0) + blkPower,
                    },
                  },
                };
                const lifeEvt = appendEvent(current, {
                  type: EventType.LifeChanged,
                  playerId: blkCtrlId,
                  sourceId: firstBlockerId,
                  amount: blkPower,
                });
                current = lifeEvt.nextState;
                emitted.push(lifeEvt.event);
              }
            }
          }
        }
      }
    }

    return { nextState: current, events: emitted, errors: [] };
  }

  return errorResult(state, EngineErrorCode.InvalidAction, `Unsupported combat action ${action.type}`);
}

export function dispatchAction(
  state: GameState,
  action: Action,
  hooks?: PriorityLoopHooks,
): EngineResult {
  if (state.gameOver && action.type !== ActionType.SandboxOverride) {
    return errorResult(state, EngineErrorCode.GameAlreadyOver, 'Game is already over');
  }

  if (
    action.type !== ActionType.SandboxOverride &&
    action.type !== ActionType.Concede &&
    state.actionsTakenThisStep >= state.config.maxActionsPerStep
  ) {
    return errorResult(
      state,
      EngineErrorCode.InfiniteLoopDetected,
      `Exceeded maxActionsPerStep (${state.config.maxActionsPerStep}) in step ${state.step}`,
    );
  }

  const bumpActionCount = (res: EngineResult): EngineResult =>
    res.errors.length > 0
      ? res
      : {
          ...res,
          nextState: {
            ...res.nextState,
            actionsTakenThisStep: res.nextState.actionsTakenThisStep + 1,
          },
        };

  switch (action.type) {
    case ActionType.SandboxOverride:
      return applySandboxOverride(state, action);

    case ActionType.Concede: {
      const player = state.players[action.playerId];
      if (!player) {
        return errorResult(state, EngineErrorCode.PlayerNotFound, 'Player not found');
      }
      let current: GameState = {
        ...state,
        players: {
          ...state.players,
          [action.playerId]: { ...player, hasLost: true, lossReason: 'CONCEDE' },
        },
      };
      const lostEvt = appendEvent(current, {
        type: EventType.PlayerLost,
        playerId: action.playerId,
        details: { reason: 'CONCEDE' },
      });
      current = lostEvt.nextState;
      const looped = runPriorityLoop(current, current.activePlayerId, hooks);
      return {
        nextState: looped.nextState,
        events: [lostEvt.event, ...looped.events],
        errors: [],
      };
    }

    case ActionType.SetAutoPass: {
      const player = state.players[action.playerId];
      if (!player) {
        return errorResult(state, EngineErrorCode.PlayerNotFound, 'Player not found');
      }
      return {
        nextState: {
          ...state,
          players: {
            ...state.players,
            [action.playerId]: { ...player, autoPassPriority: action.enabled },
          },
        },
        events: [],
        errors: [],
      };
    }

    case ActionType.PassPriority:
      return bumpActionCount(passPriority(state, action.playerId, hooks));

    case ActionType.PlayLand: {
      const res = playLand(state, action);
      if (res.errors.length > 0) return res;
      const collected = collectTriggersForEvents(res.nextState, res.events);
      const looped = runPriorityLoop(collected.nextState, action.playerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...res.events, ...collected.events, ...looped.events],
        errors: [],
      });
    }

    case ActionType.CastSpell: {
      const res = castSpell(state, action);
      if (res.errors.length > 0) return res;
      const collected = collectTriggersForEvents(res.nextState, res.events);
      const looped = runPriorityLoop(collected.nextState, action.playerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...res.events, ...collected.events, ...looped.events],
        errors: [],
      });
    }

    case ActionType.ActivateAbility: {
      const res = activateAbility(state, action);
      if (res.errors.length > 0) return res;
      const collected = collectTriggersForEvents(res.nextState, res.events);
      const looped = runPriorityLoop(collected.nextState, action.playerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...res.events, ...collected.events, ...looped.events],
        errors: [],
      });
    }

    case ActionType.ActivateManaAbility: {
      const res = activateManaAbility(state, action);
      if (res.errors.length > 0) return res;
      const looped = runPriorityLoop(res.nextState, action.playerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...res.events, ...looped.events],
        errors: [],
      });
    }

    case ActionType.ExecuteSearch: {
      const res = executeSearch(state, action);
      if (res.errors.length > 0) return res;
      const looped = runPriorityLoop(res.nextState, res.nextState.activePlayerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...res.events, ...looped.events],
        errors: [],
      });
    }

    case ActionType.ResolveScryOrSurveil: {
      const res = resolveScryOrSurveil(state, action);
      if (res.errors.length > 0) return res;
      const looped = runPriorityLoop(res.nextState, res.nextState.activePlayerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...res.events, ...looped.events],
        errors: [],
      });
    }

    case ActionType.DiscardCards: {
      const choice = state.pendingChoice;
      if (!choice || choice.kind !== PendingChoiceKind.DiscardToHandSize) {
        return errorResult(state, EngineErrorCode.NoPendingChoice, 'No discard choice pending');
      }
      if (choice.playerId !== action.playerId) {
        return errorResult(state, EngineErrorCode.NotYourPriority, 'Not your discard choice');
      }
      if (
        action.objectIds.length !== choice.countToDiscard ||
        new Set(action.objectIds).size !== action.objectIds.length
      ) {
        return errorResult(
          state,
          EngineErrorCode.InvalidAction,
          `Must discard exactly ${choice.countToDiscard} distinct card(s)`,
        );
      }

      let current: GameState = { ...state, pendingChoice: null };
      const emitted: GameEvent[] = [];
      for (const id of action.objectIds) {
        const obj = current.objects[id];
        if (!obj || obj.zone !== Zone.Hand || obj.ownerId !== action.playerId) {
          return errorResult(state, EngineErrorCode.InvalidZone, `Card "${id}" not in hand`);
        }
        const disc = discardCard(current, action.playerId, id);
        current = disc.nextState;
        emitted.push(...disc.events);
      }

      // If still in Cleanup without retry needed, finish Cleanup and advance to next turn
      if (current.step === TurnStep.Cleanup && !current.cleanupRetryNeeded) {
        const stepped = advanceStep(current);
        current = stepped.nextState;
        emitted.push(...stepped.events);
      }

      if (!current.gameOver && current.pendingChoice === null) {
        const looped = runPriorityLoop(current, current.activePlayerId, hooks);
        return bumpActionCount({
          nextState: looped.nextState,
          events: [...emitted, ...looped.events],
          errors: [],
        });
      }
      return bumpActionCount({ nextState: current, events: emitted, errors: [] });
    }

    case ActionType.DeclareAttackers:
    case ActionType.DeclareBlockers:
    case ActionType.OrderBlockers:
    case ActionType.AssignCombatDamage: {
      const res = hooks?.resolveCombatAction
        ? hooks.resolveCombatAction(state, action)
        : handleBaselineCombatAction(state, action);
      if (res.errors.length > 0) return res;
      const collected = collectTriggersForEvents(res.nextState, res.events);
      const looped = runPriorityLoop(collected.nextState, collected.nextState.activePlayerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...res.events, ...collected.events, ...looped.events],
        errors: [],
      });
    }

    case ActionType.OrderTriggers: {
      const res = hooks?.resolveTriggerOrderAction
        ? hooks.resolveTriggerOrderAction(state, action)
        : resolveTriggerOrderChoice(state, action);
      if (res.errors.length > 0) return res;
      const looped = runPriorityLoop(res.nextState, res.nextState.activePlayerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...res.events, ...looped.events],
        errors: [],
      });
    }

    case ActionType.ChooseReplacement: {
      if (hooks?.resolveReplacementAction) {
        const res = hooks.resolveReplacementAction(state, action);
        if (res.errors.length > 0) return res;
        const looped = runPriorityLoop(res.nextState, res.nextState.activePlayerId, hooks);
        return bumpActionCount({
          nextState: looped.nextState,
          events: [...res.events, ...looped.events],
          errors: [],
        });
      }
      return errorResult(state, EngineErrorCode.NoPendingChoice, 'Replacement handler not wired');
    }

    case ActionType.ChooseLegendToKeep: {
      const choice = state.pendingChoice;
      if (!choice || choice.kind !== PendingChoiceKind.ChooseLegendToKeep) {
        return errorResult(state, EngineErrorCode.NoPendingChoice, 'No legend rule choice pending');
      }
      if (
        choice.playerId !== action.playerId ||
        !choice.duplicateObjectIds.includes(action.keepObjectId)
      ) {
        return errorResult(state, EngineErrorCode.InvalidAction, 'Invalid legend choice');
      }
      let current: GameState = { ...state, pendingChoice: null };
      const emitted: GameEvent[] = [];
      for (const id of choice.duplicateObjectIds) {
        if (id === action.keepObjectId) continue;
        if (!current.objects[id]) continue;
        const moved = moveObjectToZone(current, id, Zone.Graveyard, { position: 'TOP' });
        current = moved.nextState;
        emitted.push(...moved.events);
      }
      const looped = runPriorityLoop(current, current.activePlayerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...emitted, ...looped.events],
        errors: [],
      });
    }

    case ActionType.ResolveOptionalPayment: {
      const res = resolveOptionalPaymentChoice(state, action);
      if (res.errors.length > 0) return res;
      const looped = runPriorityLoop(res.nextState, res.nextState.activePlayerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...res.events, ...looped.events],
        errors: [],
      });
    }

    case ActionType.ChoosePermanentToBounce: {
      const res = resolveChoosePermanentToBounce(state, action);
      if (res.errors.length > 0) return res;
      const looped = runPriorityLoop(res.nextState, res.nextState.activePlayerId, hooks);
      return bumpActionCount({
        nextState: looped.nextState,
        events: [...res.events, ...looped.events],
        errors: [],
      });
    }

    case ActionType.SpecialAction:
      return errorResult(state, EngineErrorCode.InvalidAction, 'Unsupported special action');
  }
}
