/**
 * Commander Tabletop Simulator — Deterministic Legal Action Enumerator
 *
 * Pure deterministic functions. Zero DOM/UI/Node imports.
 * Consumed by UI action menus and Phase 5 headless bots (HeuristicBot & RandomFuzzBot).
 */

import { canActivateAbility, canCastSpell } from './casting';
import {
  calculateTotalCost,
  canPayManaCostForContext,
  getAllowedManaTypesForAbility,
} from './mana';
import { getMatchingLibraryCards } from './search';
import { getActiveCardCharacteristics, getAPNAPOrder } from './state';
import { getLegalTargets, hasKeyword } from './targeting';
import {
  AbilityKind,
  ActionType,
  CardType,
  CostComponentKind,
  Keyword,
  PendingChoiceKind,
  TurnStep,
  Zone,
  type ActivatedAbility,
  type CardObject,
  type CombatDefender,
  type CostComponent,
  type GameState,
  type LegalAction,
  type ManaAbility,
  type ManaSpendContext,
  type ObjectId,
  type PlayerId,
  type RestrictedManaUnit,
  type SpellAbility,
  type TargetRef,
  type TargetSpec,
} from './types';

function getSacrificeCandidates(
  state: GameState,
  playerId: PlayerId,
  sourceId: ObjectId | undefined,
  cost: CostComponent,
): ObjectId[] {
  const candidates: ObjectId[] = [];
  for (const [objId, obj] of Object.entries(state.objects)) {
    if (obj.zone !== Zone.Battlefield) continue;
    const ctrl = obj.computed?.controllerId ?? obj.controllerId;
    if (ctrl !== playerId) continue;
    const filterFlags = cost.filter as (NonNullable<CostComponent['filter']> & { readonly excludeSelf?: boolean; readonly excludeSource?: boolean }) | undefined;
    if ((filterFlags?.excludeSelf || filterFlags?.excludeSource) && sourceId && objId === sourceId) continue;
    const eff = obj.computed?.effective ?? obj.base;
    if (
      cost.filter?.cardTypes?.length &&
      !cost.filter.cardTypes.some((t) => eff.cardTypes.includes(t))
    ) {
      continue;
    }
    candidates.push(objId);
  }
  return candidates;
}
function canPayAdditionalNonManaCosts(
  state: GameState,
  playerId: PlayerId,
  costs: readonly CostComponent[],
  sourceId?: ObjectId,
): boolean {
  const player = state.players[playerId];
  if (!player) return false;
  for (const c of costs) {
    if (c.kind === CostComponentKind.PayLife && (c.amount ?? 0) > player.life) {
      return false;
    }
    if (c.kind === CostComponentKind.Exert && sourceId) {
      const src = state.objects[sourceId];
      if (!src || src.zone !== Zone.Battlefield || src.exertedTurn === state.turnNumber) {
        return false;
      }
      continue;
    }
    if (c.kind === CostComponentKind.Sacrifice) {
      if (c.selfOnly && sourceId) {
        const src = state.objects[sourceId];
        if (
          !src ||
          src.zone !== Zone.Battlefield ||
          (src.computed?.controllerId ?? src.controllerId) !== playerId
        ) {
          return false;
        }
        continue;
      }
      const needed = c.amount ?? 1;
      if (getSacrificeCandidates(state, playerId, sourceId, c).length < needed) {
        return false;
      }
      continue;
    }
    if (c.kind === CostComponentKind.Discard) {
      if (c.selfOnly && sourceId) {
        const src = state.objects[sourceId];
        if (!src || src.zone !== Zone.Hand || src.ownerId !== playerId) {
          return false;
        }
        continue;
      }
      return false;
    }
  }
  return true;
}

function canPayCombinedManaCosts(
  playerPool: GameState['players'][PlayerId]['manaPool'],
  restrictedMana: readonly RestrictedManaUnit[] | undefined,
  costs: readonly CostComponent[],
  context: ManaSpendContext,
): boolean {
  let generic = 0;
  let W = 0;
  let U = 0;
  let B = 0;
  let R = 0;
  let G = 0;
  let C = 0;
  let hasAny = false;
  for (const c of costs) {
    if (c.kind === CostComponentKind.Mana && c.mana) {
      hasAny = true;
      generic += c.mana.generic;
      W += c.mana.W;
      U += c.mana.U;
      B += c.mana.B;
      R += c.mana.R;
      G += c.mana.G;
      C += c.mana.C;
    }
  }
  if (!hasAny) return true;
  return canPayManaCostForContext(
    playerPool,
    restrictedMana,
    { generic, W, U, B, R, G, C, xCount: 0 },
    context,
  );
}

function buildTargetSelections(
  state: GameState,
  specs: readonly TargetSpec[],
  sourceId: ObjectId,
  controllerId: PlayerId,
): readonly (readonly TargetRef[])[] {
  if (specs.length === 0) {
    return [[]];
  }
  // Support single-spec targets cleanly (deterministic bounded enumeration)
  if (specs.length === 1) {
    const spec = specs[0]!;
    const legal = getLegalTargets(state, spec, sourceId, controllerId);
    if (legal.length < spec.minTargets) {
      return [];
    }
    const singleOptions = legal.slice(0, 8).map((t) => [t]);
    // Rule 601.2c: "up to one" (minTargets === 0) MUST always allow selecting 0 targets even when legal targets exist
    if (spec.minTargets === 0) {
      return [[], ...singleOptions];
    }
    return singleOptions;
  }
  // Multi-spec: select first legal target per spec
  const chosen: TargetRef[] = [];
  for (const spec of specs) {
    const legal = getLegalTargets(state, spec, sourceId, controllerId);
    if (legal.length < spec.minTargets) {
      return [];
    }
    for (let i = 0; i < spec.minTargets; i += 1) {
      chosen.push(legal[i]!);
    }
  }
  return [chosen];
}

function enumeratePendingChoiceActions(
  state: GameState,
  playerId: PlayerId,
): readonly LegalAction[] {
  const choice = state.pendingChoice;
  if (!choice || choice.playerId !== playerId) {
    return [];
  }

  switch (choice.kind) {
    case PendingChoiceKind.DiscardToHandSize: {
      const player = state.players[playerId];
      if (!player || player.hand.length < choice.countToDiscard) {
        return [];
      }
      const actions: LegalAction[] = [];
      const maxWindows = Math.min(player.hand.length - choice.countToDiscard + 1, 8);
      for (let i = 0; i < maxWindows; i += 1) {
        const ids = player.hand.slice(i, i + choice.countToDiscard);
        actions.push({
          action: {
            type: ActionType.DiscardCards,
            playerId,
            objectIds: ids,
          },
          label: `Discard ${ids.length} card(s)`,
          category: 'CHOICE',
        });
      }
      return actions;
    }

    case PendingChoiceKind.SearchLibrary: {
      const actions: LegalAction[] = [];
      const matches = getMatchingLibraryCards(state, choice.targetLibraryOwnerId, choice.filter);
      if (choice.filter !== undefined || matches.length === 0) {
        actions.push({
          action: {
            type: ActionType.ExecuteSearch,
            playerId,
            selectedObjectIds: [],
          },
          label: 'Fail to find',
          category: 'CHOICE',
        });
      }
      if (choice.maxSelect >= 1) {
        for (const id of matches.slice(0, 8)) {
          const name = state.objects[id]?.base.name ?? id;
          actions.push({
            action: {
              type: ActionType.ExecuteSearch,
              playerId,
              selectedObjectIds: [id],
            },
            label: `Search: ${name}`,
            category: 'CHOICE',
          });
        }
      }
      return actions;
    }

    case PendingChoiceKind.ScryOrSurveil: {
      const ids = choice.objectIds;
      const actions: LegalAction[] = [
        {
          action: {
            type: ActionType.ResolveScryOrSurveil,
            playerId,
            keepOnTopIds: ids,
            moveAwayIds: [],
          },
          label: `${choice.mode}: keep all on top`,
          category: 'CHOICE',
        },
        {
          action: {
            type: ActionType.ResolveScryOrSurveil,
            playerId,
            keepOnTopIds: [],
            moveAwayIds: ids,
          },
          label: `${choice.mode}: move all away`,
          category: 'CHOICE',
        },
      ];
      if (ids.length >= 2) {
        actions.push({
          action: {
            type: ActionType.ResolveScryOrSurveil,
            playerId,
            keepOnTopIds: ids.slice(1),
            moveAwayIds: [ids[0]!],
          },
          label: `${choice.mode}: move first away`,
          category: 'CHOICE',
        });
      }
      return actions;
    }

    case PendingChoiceKind.ChooseReplacement: {
      const actions: LegalAction[] = choice.candidateEffectIds.map((effectId) => ({
        action: {
          type: ActionType.ChooseReplacement,
          playerId,
          chosenEffectId: effectId,
        },
        label: `Apply replacement ${effectId}`,
        category: 'CHOICE',
      }));
      if (choice.allowDecline) {
        actions.push({
          action: {
            type: ActionType.ChooseReplacement,
            playerId,
            chosenEffectId: null,
          },
          label: 'Decline replacement effect',
          category: 'CHOICE',
        });
      }
      return actions;
    }

    case PendingChoiceKind.OrderTriggers: {
      if (choice.triggerIds.length === 1) {
        const triggerId = choice.triggerIds[0]!;
        const trg = state.pendingTriggers.find((t) => t.id === triggerId);
        if (trg && trg.targetSpecs.length > 0) {
          const targetOptions = buildTargetSelections(
            state,
            trg.targetSpecs,
            trg.sourceId,
            trg.controllerId,
          );
          return targetOptions.map((targets) => ({
            action: {
              type: ActionType.OrderTriggers,
              playerId,
              orderedChoices: [{ triggerId, targets }],
            },
            label:
              targets.length === 0
                ? `${trg.sourceName}: 0 targets`
                : `${trg.sourceName} -> ${targets.map((t) => t.id).join(', ')}`,
            category: 'CHOICE',
          }));
        }
      }

      const buildChoiceForTrigger = (triggerId: string) => {
        const trg = state.pendingTriggers.find((t) => t.id === triggerId);
        if (!trg || trg.targetSpecs.length === 0) {
          return { triggerId };
        }
        const opts = buildTargetSelections(state, trg.targetSpecs, trg.sourceId, trg.controllerId);
        const preferred = opts.find((o) => o.length > 0) ?? opts[0] ?? [];
        return { triggerId, targets: preferred };
      };

      const forward = choice.triggerIds.map(buildChoiceForTrigger);
      const actions: LegalAction[] = [
        {
          action: {
            type: ActionType.OrderTriggers,
            playerId,
            orderedChoices: forward,
          },
          label: 'Order triggers (default)',
          category: 'CHOICE',
        },
      ];
      if (choice.triggerIds.length >= 2) {
        actions.push({
          action: {
            type: ActionType.OrderTriggers,
            playerId,
            orderedChoices: [...forward].reverse(),
          },
          label: 'Order triggers (reversed)',
          category: 'CHOICE',
        });
      }
      return actions;
    }

    case PendingChoiceKind.OrderBlockers: {
      const actions: LegalAction[] = [
        {
          action: {
            type: ActionType.OrderBlockers,
            playerId,
            attackerId: choice.attackerId,
            orderedBlockerIds: choice.blockerIds,
          },
          label: 'Order blockers (default)',
          category: 'CHOICE',
        },
      ];
      if (choice.blockerIds.length >= 2) {
        actions.push({
          action: {
            type: ActionType.OrderBlockers,
            playerId,
            attackerId: choice.attackerId,
            orderedBlockerIds: [...choice.blockerIds].reverse(),
          },
          label: 'Order blockers (reversed)',
          category: 'CHOICE',
        });
      }
      return actions;
    }

    case PendingChoiceKind.ChooseLegendToKeep: {
      return choice.duplicateObjectIds.map((keepObjectId) => ({
        action: {
          type: ActionType.ChooseLegendToKeep,
          playerId,
          keepObjectId,
        },
        label: `Keep legend ${choice.legendName} (${keepObjectId})`,
        category: 'CHOICE',
      }));
    }

    case PendingChoiceKind.AssignCombatDamage: {
      return [
        {
          action: {
            type: ActionType.AssignCombatDamage,
            playerId,
            assignments: [],
          },
          label: 'Confirm combat damage assignment',
          category: 'CHOICE',
        },
      ];
    }

    case PendingChoiceKind.OptionalPayment: {
      const actions: LegalAction[] = [];
      const cap = Math.min(choice.maxAmount, choice.minAmount + 12);
      for (let amt = choice.minAmount; amt <= cap; amt += 1) {
        actions.push({
          action: {
            type: ActionType.ResolveOptionalPayment,
            playerId,
            amount: amt,
          },
          label:
            amt === 0
              ? `${choice.sourceName}: Pay 0 {E}`
              : `${choice.sourceName}: Pay ${amt} {E}`,
          category: 'CHOICE',
        });
      }
      if (choice.maxAmount > cap) {
        actions.push({
          action: {
            type: ActionType.ResolveOptionalPayment,
            playerId,
            amount: choice.maxAmount,
          },
          label: `${choice.sourceName}: Pay ${choice.maxAmount} {E}`,
          category: 'CHOICE',
        });
      }
      return actions;
    }

    case PendingChoiceKind.ChoosePermanentToBounce: {
      return choice.candidateObjectIds
        .filter((id) => state.objects[id]?.zone === Zone.Battlefield)
        .map((id) => {
          const obj = state.objects[id]!;
          const name = (obj.computed?.effective ?? obj.base).name;
          return {
            action: {
              type: ActionType.ChoosePermanentToBounce,
              playerId,
              objectId: id,
            },
            label: `${choice.sourceName}: Return ${name}${obj.tapped ? ' (Tapped)' : ''} to hand`,
            category: 'CHOICE' as const,
          };
        });
    }
  }
}

function enumerateCombatDeclarationActions(
  state: GameState,
  playerId: PlayerId,
): readonly LegalAction[] | null {
  if (
    state.step === TurnStep.DeclareAttackers &&
    state.combat !== null &&
    !state.combat.attackersDeclared
  ) {
    if (state.activePlayerId !== playerId) {
      return [];
    }

    const opponents = getAPNAPOrder(state).filter((pid) => pid !== playerId);
    const actions: LegalAction[] = [
      {
        action: {
          type: ActionType.DeclareAttackers,
          playerId,
          declarations: [],
        },
        label: 'Attack with no creatures',
        category: 'COMBAT',
      },
    ];

    if (opponents.length === 0) {
      return actions;
    }

    const legalAttackers: ObjectId[] = [];
    for (const id of state.battlefield) {
      const obj = state.objects[id];
      if (!obj || obj.phasedOut || obj.tapped) continue;
      const ctrl = obj.computed?.controllerId ?? obj.controllerId;
      const eff = obj.computed?.effective ?? obj.base;
      if (ctrl !== playerId || !eff.cardTypes.includes(CardType.Creature)) continue;
      if (hasKeyword(obj, Keyword.Defender)) continue;
      if (obj.summoningSick && !hasKeyword(obj, Keyword.Haste)) continue;
      legalAttackers.push(id);
    }

    const primaryDefender: CombatDefender = { kind: 'PLAYER', id: opponents[0]! };

    // Individual attacker options (against each living opponent)
    for (const attackerId of legalAttackers.slice(0, 6)) {
      const name = state.objects[attackerId]?.base.name ?? attackerId;
      for (const oppId of opponents) {
        actions.push({
          action: {
            type: ActionType.DeclareAttackers,
            playerId,
            declarations: [{ attackerId, defender: { kind: 'PLAYER', id: oppId } }],
          },
          label: `Attack ${oppId} with ${name}`,
          category: 'COMBAT',
        });
      }
    }

    // All-in attack option when 2+ legal attackers exist
    if (legalAttackers.length >= 2) {
      actions.push({
        action: {
          type: ActionType.DeclareAttackers,
          playerId,
          declarations: legalAttackers.map((attackerId) => ({
            attackerId,
            defender: primaryDefender,
          })),
        },
        label: `Attack ${primaryDefender.id} with all (${legalAttackers.length}) creatures`,
        category: 'COMBAT',
      });
    }

    return actions;
  }

  if (
    state.step === TurnStep.DeclareBlockers &&
    state.combat !== null &&
    state.combat.defendersPendingBlockDeclaration.length > 0
  ) {
    if (state.combat.defendersPendingBlockDeclaration[0] !== playerId) {
      return [];
    }

    const actions: LegalAction[] = [
      {
        action: {
          type: ActionType.DeclareBlockers,
          playerId,
          declarations: [],
        },
        label: 'Declare no blockers',
        category: 'COMBAT',
      },
    ];

    const incomingAttackers = state.combat.attackers.filter(
      (a) => a.defender.kind === 'PLAYER' && a.defender.id === playerId,
    );

    const untappedCreatures: CardObject[] = [];
    for (const id of state.battlefield) {
      const obj = state.objects[id];
      if (!obj || obj.phasedOut || obj.tapped) continue;
      const ctrl = obj.computed?.controllerId ?? obj.controllerId;
      const eff = obj.computed?.effective ?? obj.base;
      if (ctrl !== playerId || !eff.cardTypes.includes(CardType.Creature)) continue;
      if (eff.cantBlock) continue;
      untappedCreatures.push(obj);
    }

    for (const blocker of untappedCreatures.slice(0, 6)) {
      for (const att of incomingAttackers.slice(0, 4)) {
        const attObj = state.objects[att.attackerId];
        if (!attObj) continue;
        const attEff = attObj.computed?.effective ?? attObj.base;
        if (attEff.cantBeBlocked) continue;
        // Respect Flying evasion in legal blocker enumeration
        if (
          hasKeyword(attObj, Keyword.Flying) &&
          !hasKeyword(blocker, Keyword.Flying) &&
          !hasKeyword(blocker, Keyword.Reach)
        ) {
          continue;
        }
        actions.push({
          action: {
            type: ActionType.DeclareBlockers,
            playerId,
            declarations: [{ blockerId: blocker.id, blockingAttackerIds: [att.attackerId] }],
          },
          label: `Block ${attObj.base.name} with ${blocker.base.name}`,
          category: 'COMBAT',
        });
      }
    }

    return actions;
  }

  return null;
}

export function getLegalActions(state: GameState, playerId: PlayerId): readonly LegalAction[] {
  if (state.gameOver) {
    return [];
  }

  const player = state.players[playerId];
  if (!player || player.hasLost) {
    return [];
  }

  if (state.pendingChoice !== null) {
    return enumeratePendingChoiceActions(state, playerId);
  }

  const combatActions = enumerateCombatDeclarationActions(state, playerId);
  if (combatActions !== null) {
    return combatActions;
  }

  if (state.priorityPlayerId !== playerId) {
    return [];
  }

  const actions: LegalAction[] = [
    {
      action: { type: ActionType.PassPriority, playerId },
      label: 'Pass priority',
      category: 'PRIORITY',
    },
  ];

  // 1. Play Land (Active Player, Main 1/2, empty stack, land drops remaining)
  if (
    state.activePlayerId === playerId &&
    (state.step === TurnStep.Main1 || state.step === TurnStep.Main2) &&
    state.stack.length === 0 &&
    player.landsPlayedThisTurn < player.maxLandsPerTurn
  ) {
    for (const cardId of player.hand) {
      const obj = state.objects[cardId];
      if (!obj) continue;
      const eff = obj.computed?.effective ?? obj.base;
      if (eff.cardTypes.includes(CardType.Land)) {
        actions.push({
          action: { type: ActionType.PlayLand, playerId, objectId: cardId },
          label: `Play land: ${eff.name}`,
          category: 'LAND',
        });
      }
    }
  }

  // 2. Activate Mana Abilities on Battlefield permanents
  for (const id of state.battlefield) {
    const obj = state.objects[id];
    if (!obj || obj.phasedOut) continue;
    const ctrl = obj.computed?.controllerId ?? obj.controllerId;
    if (ctrl !== playerId) continue;

    const eff = obj.computed?.effective ?? obj.base;
    for (const ab of eff.abilities) {
      if (ab.kind !== AbilityKind.Mana) continue;
      const manaAb: ManaAbility = ab;
      const requiresTap = manaAb.costs.some((c) => c.kind === CostComponentKind.TapSource);
      if (requiresTap) {
        if (obj.tapped) continue;
        if (
          eff.cardTypes.includes(CardType.Creature) &&
          obj.summoningSick &&
          !hasKeyword(obj, Keyword.Haste)
        ) {
          continue;
        }
      }
      const manaActCtx: ManaSpendContext = {
        kind: 'ACTIVATE_ABILITY',
        sourceCardTypes: eff.cardTypes,
        sourceSubtypes: eff.subtypes,
        sourceColors: eff.colors,
      };
      const manaCostOk = canPayCombinedManaCosts(
        player.manaPool,
        player.restrictedMana,
        manaAb.costs,
        manaActCtx,
      );
      if (!manaCostOk || !canPayAdditionalNonManaCosts(state, playerId, manaAb.costs, id)) {
        continue;
      }
      const allowedChoices = getAllowedManaTypesForAbility(state, playerId, manaAb);
      if (allowedChoices !== null) {
        if (allowedChoices.length === 0) continue;
        const qty = manaAb.anyColorAmount ?? 1;
        for (const chosenManaType of allowedChoices) {
          actions.push({
            action: {
              type: ActionType.ActivateManaAbility,
              playerId,
              sourceId: id,
              abilityId: manaAb.id,
              chosenManaType,
            },
            label: `Mana: ${eff.name} (+${qty} {${chosenManaType}})`,
            category: 'MANA',
          });
        }
      } else {
        actions.push({
          action: {
            type: ActionType.ActivateManaAbility,
            playerId,
            sourceId: id,
            abilityId: manaAb.id,
          },
          label: `Mana: ${eff.name} (${manaAb.text})`,
          category: 'MANA',
        });
      }
    }
  }

  // 3. Cast Spells from Hand, Command Zone, and Playable Exile
  const castCandidates: { readonly id: ObjectId; readonly fromZone: Zone }[] = [
    ...player.hand.map((id) => ({ id, fromZone: Zone.Hand })),
    ...state.command
      .filter((id) => state.objects[id]?.ownerId === playerId && state.objects[id]?.isCommander)
      .map((id) => ({ id, fromZone: Zone.Command })),
    ...state.exile
      .filter((id) => state.objects[id]?.playableFromExile?.controllerId === playerId)
      .map((id) => ({ id, fromZone: Zone.Exile })),
  ];

  for (const cand of castCandidates) {
    if (canCastSpell(state, playerId, cand.id, cand.fromZone) !== null) {
      continue;
    }
    const obj = state.objects[cand.id];
    if (!obj) continue;
    const eff = obj.computed?.effective ?? obj.base;
    const spellAb = eff.abilities.find((a): a is SpellAbility => a.kind === AbilityKind.Spell);

    const calc = calculateTotalCost(state, {
      object: obj,
      casterId: playerId,
      fromZone: cand.fromZone,
      ...(spellAb?.additionalCosts !== undefined
        ? { additionalCosts: spellAb.additionalCosts }
        : {}),
    });
    const spellSpendCtx: ManaSpendContext = {
      kind: 'CAST_SPELL',
      cardTypes: eff.cardTypes,
      supertypes: eff.supertypes,
      subtypes: eff.subtypes,
      colors: eff.colors,
      isCommander: obj.isCommander,
    };
    if (!canPayManaCostForContext(player.manaPool, player.restrictedMana, calc.mana, spellSpendCtx)) {
      continue;
    }
    if (!canPayAdditionalNonManaCosts(state, playerId, calc.additionalCosts)) {
      continue;
    }

    const specs = spellAb?.targetSpecs ?? [];
    const targetOptions = buildTargetSelections(state, specs, cand.id, playerId);
    for (const targets of targetOptions) {
      actions.push({
        action: {
          type: ActionType.CastSpell,
          playerId,
          objectId: cand.id,
          fromZone: cand.fromZone,
          ...(targets.length > 0 ? { targets } : {}),
        },
        label:
          targets.length > 0
            ? `Cast ${eff.name} -> ${targets.map((t) => t.id).join(', ')}`
            : `Cast ${eff.name}`,
        category: 'SPELL',
      });
    }

    // Also enumerate kicked cast option if the spell has a kicker cost the player can afford
    if (spellAb?.kickerCost && spellAb.kickerCost.length > 0) {
      const kickedCalc = calculateTotalCost(state, {
        object: obj,
        casterId: playerId,
        fromZone: cand.fromZone,
        additionalCosts: [...(spellAb.additionalCosts ?? []), ...spellAb.kickerCost],
      });
      if (
        canPayManaCostForContext(player.manaPool, player.restrictedMana, kickedCalc.mana, spellSpendCtx) &&
        canPayAdditionalNonManaCosts(state, playerId, kickedCalc.additionalCosts)
      ) {
        for (const targets of targetOptions) {
          actions.push({
            action: {
              type: ActionType.CastSpell,
              playerId,
              objectId: cand.id,
              fromZone: cand.fromZone,
              kicked: true,
              ...(targets.length > 0 ? { targets } : {}),
            },
            label:
              targets.length > 0
                ? `Cast ${eff.name} (kicked) -> ${targets.map((t) => t.id).join(', ')}`
                : `Cast ${eff.name} (kicked)`,
            category: 'SPELL',
          });
        }
      }
    }
  }

  // 4. Activate Non-Mana Activated Abilities on Battlefield permanents (including lands with non-mana abilities!)
  for (const id of state.battlefield) {
    const obj = state.objects[id];
    if (!obj || obj.phasedOut) continue;
    const ctrl = obj.computed?.controllerId ?? obj.controllerId;
    if (ctrl !== playerId) continue;

    const eff = getActiveCardCharacteristics(obj);
    for (const ab of eff.abilities) {
      if (ab.kind !== AbilityKind.Activated) continue;
      const actAb: ActivatedAbility = ab;
      const allowedZones = actAb.activeZones ?? [Zone.Battlefield];
      if (!allowedZones.includes(Zone.Battlefield)) continue;
      if (canActivateAbility(state, playerId, id, actAb.id) !== null) {
        continue;
      }
      const bfActCtx: ManaSpendContext = {
        kind: 'ACTIVATE_ABILITY',
        sourceCardTypes: eff.cardTypes,
        sourceSubtypes: eff.subtypes,
        sourceColors: eff.colors,
      };
      const manaOk = canPayCombinedManaCosts(
        player.manaPool,
        player.restrictedMana,
        actAb.costs,
        bfActCtx,
      );
      if (!manaOk || !canPayAdditionalNonManaCosts(state, playerId, actAb.costs, id)) {
        continue;
      }
      const hasSacSelf = actAb.costs.some(
        (c) => c.kind === CostComponentKind.Sacrifice && c.selfOnly === true,
      );
      const nonSelfSacCost = actAb.costs.find(
        (c) => c.kind === CostComponentKind.Sacrifice && c.selfOnly !== true,
      );
      const sacIdOptions: Array<readonly ObjectId[] | undefined> = hasSacSelf
        ? [[id]]
        : nonSelfSacCost
          ? getSacrificeCandidates(state, playerId, id, nonSelfSacCost).slice(0, 4).map((oid) => [oid])
          : [undefined];
      if (nonSelfSacCost && sacIdOptions.length === 0) {
        continue;
      }
      const targetOptions = buildTargetSelections(state, actAb.targetSpecs, id, playerId);
      for (const sacrificeIds of sacIdOptions) {
        for (const targets of targetOptions) {
          actions.push({
            action: {
              type: ActionType.ActivateAbility,
              playerId,
              sourceId: id,
              abilityId: actAb.id,
              ...(sacrificeIds ? { sacrificeIds } : {}),
              ...(targets.length > 0 ? { targets } : {}),
            },
            label: `Activate ${eff.name}: ${actAb.text}`,
            category: 'ABILITY',
          });
        }
      }
    }
  }

  // 4b. Activate Hand-Activated Abilities (e.g. Channel — <cost>, Discard ~: <effect>, CR 113.6m)
  // Surfaced independently of CAST_SPELL / PLAY_LAND so spell-cast locks do NOT block hand abilities.
  for (const id of player.hand) {
    const obj = state.objects[id];
    if (!obj || obj.ownerId !== playerId) continue;

    const eff = getActiveCardCharacteristics(obj);
    for (const ab of eff.abilities) {
      if (ab.kind !== AbilityKind.Activated) continue;
      const actAb: ActivatedAbility = ab;
      if (!actAb.activeZones?.includes(Zone.Hand)) continue;
      if (canActivateAbility(state, playerId, id, actAb.id) !== null) {
        continue;
      }
      const handActCtx: ManaSpendContext = {
        kind: 'ACTIVATE_ABILITY',
        sourceCardTypes: eff.cardTypes,
        sourceSubtypes: eff.subtypes,
        sourceColors: eff.colors,
      };
      const manaOk = canPayCombinedManaCosts(
        player.manaPool,
        player.restrictedMana,
        actAb.costs,
        handActCtx,
      );
      if (!manaOk || !canPayAdditionalNonManaCosts(state, playerId, actAb.costs, id)) {
        continue;
      }
      const hasDiscardSelf = actAb.costs.some(
        (c) => c.kind === CostComponentKind.Discard && c.selfOnly === true,
      );
      const targetOptions = buildTargetSelections(state, actAb.targetSpecs, id, playerId);
      for (const targets of targetOptions) {
        actions.push({
          action: {
            type: ActionType.ActivateAbility,
            playerId,
            sourceId: id,
            abilityId: actAb.id,
            ...(hasDiscardSelf ? { discardIds: [id] } : {}),
            ...(targets.length > 0 ? { targets } : {}),
          },
          label: `Activate (Hand) ${eff.name}: ${actAb.text}`,
          category: 'ABILITY',
        });
      }
    }
  }

  return actions;
}
