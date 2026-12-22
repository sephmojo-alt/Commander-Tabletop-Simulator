/**
 * Commander Tabletop Simulator — Independent Board-State Rules Oracle
 *
 * Unified per-event shadow evaluator (`evaluateStep`) that parses card
 * `oracleText` into typed clauses once per card ID and audits every `seq`
 * across Priority/Turn Structure, Rule 613 Layers/Static Locks, Replacement
 * Effects, Triggered Abilities, Spell/Ability Resolution, and SBAs (CR 704).
 */

import { getLegalActions } from '../../../src/engine/legalActions';
import { canPayManaCost, parseManaCost } from '../../../src/engine/mana';
import { matchesObjectFilter } from '../../../src/engine/search';
import { hasKeyword } from '../../../src/engine/targeting';
import {
  AbilityKind,
  ActionType,
  CardType,
  EventType,
  Keyword,
  Layer,
  ManaType,
  PendingChoiceKind,
  StackItemKind,
  Supertype,
  TurnPhase,
  TurnStep,
  Zone,
  type CardObject,
  type GameState,
  type ManaCost,
  type PlayerId,
} from '../../../src/engine/types';
import { assertSbaQuiescence } from '../invariants';
import type { AuditViolation } from './checks';
import { computeCompactStateDiff, type LedgerEntry, type RulesAuditLedger } from './ledger';
import { getComprehensiveRule, getOracleCard, getRulings } from './mtgDataLookup';
import {
  createOracleWatcherState,
  onLedgerEvent,
  parseOracleTriggerTemplates,
  type OracleWatcherState,
  type ParsedOracleTrigger,
} from './oracleTriggerCheck';
import {
  isZeroDelta,
  judgeEventTriggers,
  judgeResolution,
  normalizeAbilityOrFaceKey,
  type ResolutionDeltaSummary,
  type SemanticClauseJudge,
  type SemanticJudgeOptions,
  type SemanticJudgeVerdict,
  type VisibleBattlefieldCard,
} from './semanticJudge';

export interface ParsedOracleActivatedAbility {
  readonly rawLine: string;
  readonly abilityWord?: string;
  readonly zone: Zone.Battlefield | Zone.Hand;
  readonly manaCost: ManaCost;
  readonly requiresTap: boolean;
  readonly lifeCost: number;
  readonly sacrificeSelf: boolean;
  readonly discardSelf: boolean;
  readonly sorceryOnly: boolean;
  readonly onlyDuringYourTurn: boolean;
  readonly onceEachTurn: boolean;
  readonly hasComplexActivationRestriction: boolean;
  readonly costsFullyCheckable: boolean;
  readonly requiresTarget: boolean;
  readonly targetPhrase: string;
  readonly effectText: string;
}

export interface ParsedCardClauses {
  readonly cantGainLife: boolean;
  readonly bloodMoonNonbasicToMountain: boolean;
  readonly replaceDieWithExile: boolean;
  readonly opponentsCantCastDuringYourTurn: boolean;
  readonly opponentsOnlySorcerySpeed: boolean;
  readonly playersCantCastDuringCombat: boolean;
  readonly playersCantCastDuringCombatOpponentsOnly: boolean;
  readonly playersCantCastSpells: boolean;
  readonly battlefieldActivatedAbilities: readonly ParsedOracleActivatedAbility[];
  readonly handActivatedAbilities: readonly ParsedOracleActivatedAbility[];
  readonly triggers: readonly ParsedOracleTrigger[];
  readonly requiresTarget: boolean;
  readonly hasOptionalPayment: boolean;
  readonly grantsEnergy: boolean;
  readonly dealsVariableDamage: boolean;
  readonly expectsLifeGain: boolean;
  readonly expectsBounceOwnPermanent: boolean;
  readonly requiresOptionalOrPaymentPrompt: boolean;
  readonly expectsEnergyGain: boolean;
  readonly expectsTokenCreation: boolean;
  readonly expectsDraw: boolean;
  readonly expectsDamage: boolean;
  readonly requiresPayEnergyOnResolve: boolean;
  readonly requiresAnyAmountPayEnergy: boolean;
  readonly minPayEnergyAmount: number;
  readonly dealsDamageOnResolve: boolean;
}

export interface RulesOracleViolation extends AuditViolation {
  readonly category: 'priority' | 'layers' | 'replacement' | 'triggers' | 'resolution' | 'sba' | 'contract';
  readonly oracleClause: string;
}

export interface RulesOracleState {
  eventsAudited: number;
  clausesEvaluated: number;
  passedPriorityInStep: Set<PlayerId>;
  passedPriorityForStackItem: Set<PlayerId>;
  pushedTargetedStackItems: Map<string, { readonly sourceName: string; readonly targetIds: readonly string[] }>;
  reportedCastViolations: Set<string>;
  reportedMissingAbilities: Set<string>;
  activatedAbilityTurns: Set<string>;
  handActivatedStackItems: Map<string, { readonly sourceName: string; readonly oracleText: string }>;
  triggerWatcher: OracleWatcherState;
  violations: RulesOracleViolation[];
}

const clauseCache = new Map<string, ParsedCardClauses>();

const EMPTY_ORACLE_MANA_COST: ManaCost = {
  generic: 0,
  W: 0,
  U: 0,
  B: 0,
  R: 0,
  G: 0,
  C: 0,
  xCount: 0,
};

function escapeRegExpForOracle(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeOracleSelfRefs(text: string, cardName?: string): string {
  let out = text;
  if (cardName && cardName.trim().length > 0) {
    out = out.replace(new RegExp(escapeRegExpForOracle(cardName.trim()), 'gi'), '~');
    const shortName = cardName.split(',')[0]?.trim();
    if (shortName && shortName.length >= 3 && shortName !== cardName.trim()) {
      out = out.replace(new RegExp(`\\b${escapeRegExpForOracle(shortName)}\\b`, 'gi'), '~');
    }
  }
  out = out.replace(
    /\bthis\s+(?:card|creature|permanent|artifact|enchantment|land|planeswalker|equipment|aura|spell|vehicle|battle)\b/gi,
    '~',
  );
  return out;
}

function addManaCosts(a: ManaCost, b: ManaCost): ManaCost {
  return {
    generic: a.generic + b.generic,
    W: a.W + b.W,
    U: a.U + b.U,
    B: a.B + b.B,
    R: a.R + b.R,
    G: a.G + b.G,
    C: a.C + b.C,
    xCount: a.xCount + b.xCount,
  };
}

function parseOracleActivatedAbilities(
  oracleText: string,
  cardName?: string,
): {
  readonly battlefield: readonly ParsedOracleActivatedAbility[];
  readonly hand: readonly ParsedOracleActivatedAbility[];
} {
  const battlefield: ParsedOracleActivatedAbility[] = [];
  const hand: ParsedOracleActivatedAbility[] = [];
  const lines = oracleText.split(/\r?\n/);

  for (const rawLineOrig of lines) {
    // Strip parenthesized reminder text so "(Cycling {2}, Discard this card: Draw a card.)" isn't parsed as printed text
    const stripped = rawLineOrig.replace(/\([^)]*\)/g, '').trim();
    if (!stripped) continue;

    // Skip quoted granted abilities like 'Creatures you control have "{T}: Add {G}."'
    if (stripped.includes('"')) continue;

    // Skip triggered, replacement, and pure keyword lines
    if (/^(?:when|whenever|at|if|as|choose\s+one|enchant|equip|cycling|crew|saddle|ninjutsu|morph|disguise|suspend|madness|flashback|escape|unearth|embalm|eternalize|encore|disturb|retrace|aftermath|kicker|buyback|level\s+up|outlast|scavenge|transmute|transfigure|boast|exhaust|craft)\b/i.test(stripped)) {
      continue;
    }

    let working = stripped;
    let abilityWord: string | undefined;
    const abWordMatch = working.match(/^([A-Z][a-zA-Z\s'-]{1,28})\s+[—–]\s+(.*)$/);
    if (abWordMatch) {
      abilityWord = abWordMatch[1]!.trim().toLowerCase();
      working = abWordMatch[2]!.trim();
    }

    const colonIdx = working.indexOf(':');
    if (colonIdx <= 0) continue;

    const rawCost = working.slice(0, colonIdx).trim();
    const effectText = working.slice(colonIdx + 1).trim();
    if (!rawCost || !effectText) continue;

    // Skip Planeswalker loyalty abilities ("+1:", "-2:", "0:", "−3:")
    if (/^[+−–-]?(?:\d+|X)$/i.test(rawCost)) continue;

    // Skip lines that do not look like real MTG activation costs
    const hasCostSignal =
      /\{[^}]+\}/.test(rawCost) ||
      /\b(?:sacrifice|discard|pay|exile|tap|untap|remove|return)\b/i.test(rawCost);
    if (!hasCostSignal) continue;

    // Skip non-battlefield / non-hand zone-restricted abilities (e.g. graveyard / exile / command)
    if (
      /\bactivate\s+only\s+if\b[^.]*\b(?:graveyard|exile|command)\b/i.test(effectText) ||
      /\bfrom\s+your\s+graveyard\b/i.test(rawCost)
    ) {
      continue;
    }

    // Exclude pure mana abilities (CR 605.1a)
    const isPureManaAbility =
      /^add\b/i.test(effectText) &&
      !/\btarget\b/i.test(effectText) &&
      !/\b(?:draw|create|deal|destroy|exile|return|search|sacrifice|mill|scry|surveil|tap|untap|gain|lose|counter|put\s+a)\b/i.test(
        effectText,
      );
    if (isPureManaAbility) continue;

    const normalizedCost = normalizeOracleSelfRefs(rawCost, cardName);
    const parts = normalizedCost
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0) continue;

    let manaCost: ManaCost = EMPTY_ORACLE_MANA_COST;
    let requiresTap = false;
    let lifeCost = 0;
    let sacrificeSelf = false;
    let discardSelf = false;
    let costsFullyCheckable = true;

    for (const part of parts) {
      if (/^\{T\}$/i.test(part)) {
        requiresTap = true;
        continue;
      }
      if (/^(?:\{(?:\d+|[WUBRGC])\})+$/i.test(part)) {
        try {
          manaCost = addManaCosts(manaCost, parseManaCost(part));
          continue;
        } catch {
          costsFullyCheckable = false;
          continue;
        }
      }
      const payLife = part.match(/^pay\s+(\d+)\s+life$/i);
      if (payLife) {
        lifeCost += Number.parseInt(payLife[1]!, 10);
        continue;
      }
      if (
        /^sacrifice\s+~$/i.test(part) ||
        (/^sacrifice\s+[A-Z]/.test(part) &&
          !/^sacrifice\s+(?:a|an|another|any|one|two|three|four|five|six|seven|x|all|each|\d+)\b/i.test(
            part,
          ) &&
          !/\b(?:you control|with|other than|token)\b/i.test(part))
      ) {
        sacrificeSelf = true;
        continue;
      }
      if (
        /^discard\s+~$/i.test(part) ||
        (/^discard\s+[A-Z]/.test(part) &&
          !/^discard\s+(?:a|an|another|any|your|one|two|three|four|five|x|all|\d+)\b/i.test(part) &&
          !/\bcards?\b/i.test(part))
      ) {
        discardSelf = true;
        continue;
      }
      costsFullyCheckable = false;
    }

    const zone: Zone.Battlefield | Zone.Hand = discardSelf ? Zone.Hand : Zone.Battlefield;
    const sorceryOnly = /\bactivate\s+only\s+as\s+a\s+sorcery\b/i.test(effectText);
    const onlyDuringYourTurn = /\bactivate\s+only\s+during\s+your\s+turn\b/i.test(effectText);
    const onceEachTurn = /\bactivate\s+only\s+once\s+each\s+turn\b/i.test(effectText);
    const hasComplexActivationRestriction =
      /\bactivate\s+only\s+if\b/i.test(effectText) ||
      /\bactivate\s+only\s+during\s+(?!your\s+turn\b)/i.test(effectText) ||
      /\bactivate\s+this\s+ability\s+only\s+if\b/i.test(effectText);
    const requiresTarget =
      /\btarget\b/i.test(effectText) && !/\bup\s+to\b[^.]*\btarget\b/i.test(effectText);
    const targetMatch = effectText.match(/\b(?:any\s+target|target\s+[^.;]+)/i);
    const targetPhrase = targetMatch ? targetMatch[0]!.trim().toLowerCase() : '';

    const parsedAb: ParsedOracleActivatedAbility = {
      rawLine: stripped,
      ...(abilityWord !== undefined ? { abilityWord } : {}),
      zone,
      manaCost,
      requiresTap,
      lifeCost,
      sacrificeSelf,
      discardSelf,
      sorceryOnly,
      onlyDuringYourTurn,
      onceEachTurn,
      hasComplexActivationRestriction,
      costsFullyCheckable,
      requiresTarget,
      targetPhrase,
      effectText,
    };

    if (zone === Zone.Hand) {
      hand.push(parsedAb);
    } else {
      battlefield.push(parsedAb);
    }
  }

  return { battlefield, hand };
}

export function parseCardClauses(
  cardDefId: string,
  oracleText: string,
  cardName?: string,
): ParsedCardClauses {
  const key = `${cardDefId}::${cardName ?? ''}::${oracleText}`;
  const cached = clauseCache.get(key);
  if (cached) return cached;

  const lower = oracleText.toLowerCase();
  const hasTarget = /\btarget\b/i.test(lower);
  const hasUpToTarget = /\bup to\b[^.]*\btarget\b/i.test(lower);
  const activated = parseOracleActivatedAbilities(oracleText, cardName);
  const parsed: ParsedCardClauses = {
    cantGainLife: /players can't gain life|opponents can't gain life/i.test(lower),
    bloodMoonNonbasicToMountain: /nonbasic lands are mountains/i.test(lower),
    replaceDieWithExile: /if a creature would die,\s*exile it instead/i.test(lower),
    opponentsCantCastDuringYourTurn:
      /\b(?:during your turn,\s*)?(?:your\s+)?opponents can't cast spells(?:\s+or activate abilities)?(?:\s+during your turn)?\b/i.test(
        lower,
      ) && /\bduring your turn\b/i.test(lower),
    opponentsOnlySorcerySpeed:
      /\b(?:each opponent|your opponents) can cast spells only any time they could cast a sorcery\b/i.test(
        lower,
      ),
    playersCantCastDuringCombat:
      /\b(?:players|your opponents) can't cast spells during combat\b/i.test(lower),
    playersCantCastDuringCombatOpponentsOnly:
      /\byour opponents can't cast spells during combat\b/i.test(lower),
    playersCantCastSpells: /\bplayers can't cast spells\b(?!\s+during\b)/i.test(lower),
    battlefieldActivatedAbilities: activated.battlefield,
    handActivatedAbilities: activated.hand,
    triggers: parseOracleTriggerTemplates(cardDefId, oracleText),
    requiresTarget: hasTarget && !hasUpToTarget,
    hasOptionalPayment: /\byou may pay\b|\bpay any amount\b/i.test(lower),
    grantsEnergy: /\byou get\s+(?:\{e\})+/i.test(lower),
    dealsVariableDamage: /\bdeals?\s+(?:that much|x)\s+damage\b/i.test(lower),
    expectsLifeGain: /\byou\s+gain\s+(?:\d+|a|an|one|two|three)\s+life\b/i.test(lower),
    expectsBounceOwnPermanent:
      /\breturn\s+(?:a|another|an)\s+(?:land|creature|artifact|enchantment|permanent)\s+you\s+control\s+to\s+its\s+owner'?s\s+hand\b/i.test(
        lower,
      ),
    requiresOptionalOrPaymentPrompt: /\byou may pay\b|\bpay any amount\b|\bchoose one\b/i.test(lower),
    expectsEnergyGain: /\byou get\s+(?:\{e\})+/i.test(lower),
    expectsTokenCreation: /\bcreate\s+(?:a|an|two|three|\d+)\b[^.]*\btoken/i.test(lower),
    expectsDraw: /\bdraw\s+(?:a|two|three|\d+)\s+cards?\b/i.test(lower),
    expectsDamage: /\bdeals?\s+(?:that much|\d+)\s+damage/i.test(lower),
    requiresPayEnergyOnResolve: /you may pay (?:any amount of )?\{e\}/i.test(lower),
    requiresAnyAmountPayEnergy: /you may pay any amount of \{e\}/i.test(lower),
    minPayEnergyAmount: (() => {
      if (/you may pay any amount of \{e\}/i.test(lower)) return 1;
      const m = lower.match(/you may pay\s+((?:\{e\})+)/i);
      return m ? (m[1]!.match(/\{e\}/gi)?.length ?? 1) : 1;
    })(),
    dealsDamageOnResolve: /deals (?:that much|\d+) damage/i.test(lower),
  };

  clauseCache.set(key, parsed);
  return parsed;
}

export function createRulesOracleState(): RulesOracleState {
  return {
    eventsAudited: 0,
    clausesEvaluated: 0,
    passedPriorityInStep: new Set<PlayerId>(),
    passedPriorityForStackItem: new Set<PlayerId>(),
    pushedTargetedStackItems: new Map(),
    reportedCastViolations: new Set<string>(),
    reportedMissingAbilities: new Set<string>(),
    activatedAbilityTurns: new Set<string>(),
    handActivatedStackItems: new Map(),
    triggerWatcher: createOracleWatcherState(),
    violations: [],
  };
}

function getEffectiveChars(obj: CardObject) {
  const activeBase = obj.isTransformed && obj.backFace ? obj.backFace : obj.base;
  return obj.computed?.effective ?? activeBase;
}

function objectHasAbilitiesRemoved(state: GameState, obj: CardObject): boolean {
  for (const ce of state.continuousEffects) {
    if (
      ce.layer === Layer.L6_Ability &&
      ce.operation.layer === Layer.L6_Ability &&
      ce.operation.removeAllAbilities === true &&
      matchesObjectFilter(state, obj, ce.filter, ce.controllerId, ce.sourceId)
    ) {
      return true;
    }
    // CR 305.7: Basic land type override (e.g. Blood Moon) removes printed abilities from affected lands
    if (
      ce.layer === Layer.L4_Type &&
      ce.operation.layer === Layer.L4_Type &&
      ce.operation.isBasicLandTypeOverride === true &&
      matchesObjectFilter(state, obj, ce.filter, ce.controllerId, ce.sourceId)
    ) {
      return true;
    }
  }
  return false;
}

function findActiveCastRestrictionViolation(
  state: GameState,
  casterId: PlayerId,
  spellObj?: CardObject,
  effectiveStackLength?: number,
): { readonly rule: string; readonly oracleClause: string; readonly reason: string } | null {
  const stackLen = effectiveStackLength ?? state.stack.length;
  const isSorceryWindow =
    state.activePlayerId === casterId &&
    (state.step === TurnStep.Main1 || state.step === TurnStep.Main2) &&
    stackLen === 0;

  for (const id of state.battlefield) {
    const obj = state.objects[id];
    if (!obj || obj.phasedOut || objectHasAbilitiesRemoved(state, obj)) continue;
    const eff = getEffectiveChars(obj);
    const clauses = parseCardClauses(obj.cardDefId, eff.oracleText, eff.name);
    const controllerId = obj.computed?.controllerId ?? obj.controllerId;

    if (
      clauses.opponentsCantCastDuringYourTurn &&
      state.activePlayerId === controllerId &&
      casterId !== controllerId
    ) {
      return {
        rule: 'CR 101.2 / Cast-Restriction Lock',
        oracleClause: "Your opponents can't cast spells during your turn",
        reason: `${casterId} cannot cast spells during ${controllerId}'s turn while "${eff.name}" is on the battlefield`,
      };
    }
    if (clauses.playersCantCastSpells) {
      return {
        rule: 'CR 101.2 / Cast-Restriction Lock',
        oracleClause: "Players can't cast spells",
        reason: `${casterId} cannot cast spells while "${eff.name}" is on the battlefield`,
      };
    }
    if (
      clauses.playersCantCastDuringCombat &&
      state.phase === TurnPhase.Combat &&
      (!clauses.playersCantCastDuringCombatOpponentsOnly || casterId !== controllerId)
    ) {
      return {
        rule: 'CR 101.2 / Cast-Restriction Lock',
        oracleClause: clauses.playersCantCastDuringCombatOpponentsOnly
          ? "Your opponents can't cast spells during combat"
          : "Players can't cast spells during combat",
        reason: `${casterId} cannot cast spells during combat while "${eff.name}" is on the battlefield`,
      };
    }
    if (clauses.opponentsOnlySorcerySpeed && casterId !== controllerId && !isSorceryWindow) {
      return {
        rule: 'CR 101.2 / Cast-Restriction Lock',
        oracleClause: 'Opponents can cast spells only any time they could cast a sorcery',
        reason: `${casterId} cannot cast spells outside sorcery speed while "${eff.name}" is on the battlefield`,
      };
    }
  }

  if (spellObj) {
    const spellEff = getEffectiveChars(spellObj);
    const isInstantSpeed =
      spellEff.cardTypes.includes(CardType.Instant) ||
      hasKeyword(spellObj, Keyword.Flash) ||
      /(?:^|\n)flash(?:\s|\(|$)/i.test(spellEff.oracleText);
    if (!isInstantSpeed && !isSorceryWindow) {
      return {
        rule: 'CR 307.1 / 601.3 (Non-Flash Cast Timing)',
        oracleClause: 'Non-instant/non-flash spells require active player main phase with empty stack',
        reason: `${casterId} cast/offered non-flash spell "${spellEff.name}" outside sorcery-speed window (active=${state.activePlayerId}, step=${state.step}, stack=${stackLen})`,
      };
    }
  }

  return null;
}

function hasAvailableLegalTargetForParsedAbility(
  state: GameState,
  playerId: PlayerId,
  sourceObj: CardObject,
  ab: ParsedOracleActivatedAbility,
): boolean {
  if (!ab.requiresTarget) return true;
  const p = ab.targetPhrase;
  if (!p) return false;
  if (p.includes('any target')) {
    return state.turnOrder.some((pid) => state.players[pid]?.hasLost === false);
  }
  if (/\btarget\s+opponent\b/.test(p)) {
    return state.turnOrder.some((pid) => pid !== playerId && state.players[pid]?.hasLost === false);
  }
  if (/\btarget\s+player\b/.test(p)) {
    return state.turnOrder.some((pid) => state.players[pid]?.hasLost === false);
  }

  // Conservatively skip target phrases with specialized qualifiers we don't independently evaluate
  if (
    /\b(?:with|without|attacking|blocking|tapped|untapped|power|toughness|mana value|that|whose|card in|graveyard|exile|spell|ability|kicked|blocked|unblocked|converted)\b/.test(
      p,
    )
  ) {
    return false;
  }

  const wantedTypes: CardType[] = [];
  if (/\bartifact\b/.test(p)) wantedTypes.push(CardType.Artifact);
  if (/\bcreature\b/.test(p)) wantedTypes.push(CardType.Creature);
  if (/\benchantment\b/.test(p)) wantedTypes.push(CardType.Enchantment);
  if (/\bplaneswalker\b/.test(p)) wantedTypes.push(CardType.Planeswalker);
  if (/\bland\b/.test(p) && !/\bnonland\b/.test(p)) wantedTypes.push(CardType.Land);
  const wantsAnyPermanent = /\bpermanent\b/.test(p);
  const excludeLand = /\bnonland\b/.test(p);
  const excludeNonbasicOnly = /\bnonbasic\s+land\b/.test(p);
  const excludeCreature = /\bnoncreature\b/.test(p);
  const excludeArtifact = /\bnonartifact\b/.test(p);

  if (wantedTypes.length === 0 && !wantsAnyPermanent) {
    return false;
  }

  const onlyYouControl = /\byou\s+control\b/.test(p);
  const onlyOpponentControls = /\ban\s+opponent\s+controls\b|\bopponents?\s+controls?\b/.test(p);
  const excludeSelf = /\bother\b|\banother\b/.test(p);

  for (const id of state.battlefield) {
    const obj = state.objects[id];
    if (!obj || obj.phasedOut) continue;
    if (excludeSelf && id === sourceObj.id) continue;
    const eff = getEffectiveChars(obj);
    const ctrl = obj.computed?.controllerId ?? obj.controllerId;
    if (onlyYouControl && ctrl !== playerId) continue;
    if (onlyOpponentControls && ctrl === playerId) continue;
    if (hasKeyword(obj, Keyword.Shroud)) continue;
    if (ctrl !== playerId && hasKeyword(obj, Keyword.Hexproof)) continue;
    if (excludeLand && eff.cardTypes.includes(CardType.Land)) continue;
    if (excludeCreature && eff.cardTypes.includes(CardType.Creature)) continue;
    if (excludeArtifact && eff.cardTypes.includes(CardType.Artifact)) continue;

    if (wantsAnyPermanent) {
      return true;
    }
    if (wantedTypes.some((t) => {
      if (t === CardType.Land && excludeNonbasicOnly) {
        return eff.cardTypes.includes(CardType.Land) && !eff.supertypes.includes(Supertype.Basic);
      }
      return eff.cardTypes.includes(t);
    })) {
      return true;
    }
  }
  return false;
}

function isParsedActivatedAbilityCurrentlyPayable(
  state: GameState,
  playerId: PlayerId,
  sourceObj: CardObject,
  ab: ParsedOracleActivatedAbility,
  oracle: RulesOracleState,
): boolean {
  if (!ab.costsFullyCheckable || ab.hasComplexActivationRestriction) return false;
  const player = state.players[playerId];
  if (!player || player.hasLost) return false;

  if (ab.zone === Zone.Battlefield) {
    if (sourceObj.zone !== Zone.Battlefield || sourceObj.phasedOut) return false;
    if (objectHasAbilitiesRemoved(state, sourceObj)) return false;
    const ctrl = sourceObj.computed?.controllerId ?? sourceObj.controllerId;
    if (ctrl !== playerId) return false;
    if (ab.requiresTap) {
      if (sourceObj.tapped) return false;
      const eff = getEffectiveChars(sourceObj);
      if (
        eff.cardTypes.includes(CardType.Creature) &&
        sourceObj.summoningSick &&
        !hasKeyword(sourceObj, Keyword.Haste)
      ) {
        return false;
      }
    }
  } else {
    if (sourceObj.zone !== Zone.Hand || sourceObj.ownerId !== playerId) return false;
  }

  if (ab.sorceryOnly) {
    const isSorcery =
      state.activePlayerId === playerId &&
      (state.step === TurnStep.Main1 || state.step === TurnStep.Main2) &&
      state.stack.length === 0;
    if (!isSorcery) return false;
  }
  if (ab.onlyDuringYourTurn && state.activePlayerId !== playerId) return false;
  if (ab.onceEachTurn && oracle.activatedAbilityTurns.has(`${state.turnNumber}:${sourceObj.id}`)) {
    return false;
  }
  if (ab.lifeCost > 0 && player.life < ab.lifeCost) return false;
  if (!canPayManaCost(player.manaPool, ab.manaCost)) return false;
  if (!hasAvailableLegalTargetForParsedAbility(state, playerId, sourceObj, ab)) return false;

  return true;
}

function playerHasInstantSpeedInHand(state: GameState, playerId: PlayerId): boolean {
  const p = state.players[playerId];
  if (!p || p.hasLost) return false;
  return p.hand.some((id) => {
    const obj = state.objects[id];
    if (!obj) return false;
    const eff = obj.computed?.effective ?? obj.base;
    return eff.cardTypes.includes(CardType.Instant) || eff.keywords.includes('FLASH' as never);
  });
}

export interface RulesOracleOptions {
  readonly enableSemanticJudge?: boolean;
  readonly semanticJudge?: SemanticClauseJudge;
  readonly semanticJudgeOptions?: SemanticJudgeOptions;
  readonly judgeCache?: Map<string, SemanticJudgeVerdict>;
  /** When true, skips legacy per-clause regex checks in favor of zero-delta + Semantic Oracle Judge. */
  readonly semanticPrimary?: boolean;
}

const SEMANTIC_TRIGGER_EVENT_TYPES: ReadonlySet<EventType> = new Set([
  EventType.EntersBattlefield,
  EventType.LeavesBattlefield,
  EventType.Died,
  EventType.AttackersDeclared,
  EventType.StepChanged,
  EventType.SpellCast,
  EventType.CounterAdded,
  EventType.LifeChanged,
  EventType.DamageDealt,
]);

function extractVisibleBattlefieldCards(state: GameState): readonly VisibleBattlefieldCard[] {
  const cards: VisibleBattlefieldCard[] = [];
  for (const id of state.battlefield) {
    const obj = state.objects[id];
    if (!obj || obj.phasedOut) continue;
    const activeBase = obj.isTransformed && obj.backFace ? obj.backFace : obj.base;
    const eff = obj.computed?.effective ?? activeBase;
    cards.push({
      objectId: obj.id,
      cardDefId: obj.cardDefId,
      cardName: obj.base.name,
      activeFaceName: eff.name,
      faceKey: obj.isTransformed ? 'BACK' : 'FRONT',
      controllerId: obj.computed?.controllerId ?? obj.controllerId,
      oracleText: eff.oracleText,
      subtypes: eff.subtypes,
      isTransformed: obj.isTransformed,
      hasBackFace: obj.backFace !== undefined,
    });
  }
  return cards;
}

export function evaluateStep(
  oracle: RulesOracleState,
  prevState: GameState | undefined,
  entry: LedgerEntry,
  nextState: GameState | undefined,
  entries: readonly LedgerEntry[],
  entryIndex: number,
  seed: number,
  options?: RulesOracleOptions,
): void {
  oracle.eventsAudited += 1;
  const state = nextState ?? prevState;

  // 1. Triggered Abilities (via independent OracleTriggerWatcher)
  onLedgerEvent(oracle.triggerWatcher, prevState, entry, nextState, seed);

  if (!state) return;

  // 2d. CR 106.1a / 106.1b / 106.6: Any-color mana can NEVER produce Colorless ({C}),
  // and restricted mana text ("Spend this mana only to..." / "This mana can't be spent to...")
  // must never silently drop its restriction into the unrestricted mana pool.
  if (entry.kind === 'EVENT' && entry.event?.type === EventType.ManaAdded) {
    const manaMap = entry.event.details?.mana as Record<string, number> | undefined;
    const srcId = entry.event.sourceId;
    const srcObj = srcId ? (state.objects[srcId] ?? prevState?.objects[srcId]) : undefined;
    const eff = srcObj ? getEffectiveChars(srcObj) : undefined;
    const sourceName = String(entry.event.details?.sourceName ?? eff?.name ?? srcId ?? 'Mana Source');
    const abilityText = String(entry.event.details?.abilityText ?? '');
    const oracleText = String(entry.event.details?.oracleText ?? eff?.oracleText ?? '');
    const textToCheck = abilityText || oracleText;

    if (manaMap && (manaMap.C ?? 0) > 0) {
      const isAnyColor = /\bmana\s+of\s+any\s+(?:one\s+)?color\b/i.test(textToCheck);
      const allowsColorless =
        /\{c\}|\bcolorless\b|\bmana\s+of\s+any\s+(?:one\s+)?type\b/i.test(textToCheck);
      if (isAnyColor && !allowsColorless) {
        oracle.violations.push({
          category: 'contract',
          checkName: 'clause-contract',
          cardNameOrRule: `CR 106.1a / 106.1b (${sourceName} :: Illegal Colorless From Any-Color Mana)`,
          oracleClause: textToCheck.slice(0, 140),
          summary: `"${sourceName}" produced {C} (colorless) from an any-color mana ability; colorless is not a color (must choose W, U, B, R, or G)`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: 'chosenManaType in {W, U, B, R, G}',
          actual: JSON.stringify(manaMap),
        });
      }
    }

    if (/\b(?:spend\s+this\s+mana\s+only\s+to|this\s+mana\s+can't\s+be\s+spent\s+to)\b/i.test(textToCheck)) {
      const hasRestrictionMeta = entry.event.details?.restriction !== undefined;
      if (!hasRestrictionMeta) {
        oracle.violations.push({
          category: 'contract',
          checkName: 'clause-contract',
          cardNameOrRule: `CR 106.6 (${sourceName} :: Dropped Mana Spending Restriction)`,
          oracleClause: textToCheck.slice(0, 140),
          summary: `"${sourceName}" added mana with spending-restriction text without recording a restrictedMana constraint`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: 'ManaAdded details.restriction + player.restrictedMana',
          actual: 'unrestricted manaPool addition',
        });
      }
    }
  }

  // Track PriorityPassed in current step & for current top-of-stack item (CR 117.3 / 608.1)
  if (entry.kind === 'EVENT' && entry.event?.type === EventType.PriorityPassed && entry.event.playerId) {
    oracle.passedPriorityInStep.add(entry.event.playerId);
    oracle.passedPriorityForStackItem.add(entry.event.playerId);
  }
  if (entry.kind === 'EVENT' && entry.event?.type === EventType.AbilityActivated && entry.event.sourceId) {
    oracle.activatedAbilityTurns.add(`${entry.turn}:${entry.event.sourceId}`);
  }

  // 2b. Cast-Restriction & Non-Flash Timing Invariant (CR 101.2 / 307.1 / 601.3)
  const recordCastTimingViolation = (
    casterId: PlayerId,
    cardName: string,
    violation: { readonly rule: string; readonly oracleClause: string; readonly reason: string },
  ) => {
    const dedupKey = `${entry.turn}:${entry.step}:${casterId}:${cardName}:${violation.rule}`;
    if (oracle.reportedCastViolations.has(dedupKey)) return;
    oracle.reportedCastViolations.add(dedupKey);
    oracle.violations.push({
      category: 'priority',
      checkName: 'apnap',
      cardNameOrRule: `${violation.rule} (${cardName})`,
      oracleClause: violation.oracleClause,
      summary: violation.reason,
      seed,
      seq: entry.seq,
      turn: entry.turn,
      step: entry.step,
      expected: 'CAST_SPELL blocked by cast-restriction / timing rule',
      actual: `${casterId} cast/pushed "${cardName}"`,
    });
  };

  const findPreCastState = (): GameState => {
    for (let j = entryIndex - 1; j >= 0; j -= 1) {
      const prev = entries[j]!;
      if (prev.kind === 'ACTION' && prev.stateSnapshot) return prev.stateSnapshot;
      if (prev.stateSnapshot && prev.stateSnapshot !== state) return prev.stateSnapshot;
    }
    return prevState ?? state;
  };

  if (entry.kind === 'ACTION' && entry.action?.type === ActionType.CastSpell) {
    const spellObj = state.objects[entry.action.objectId];
    const castViol = findActiveCastRestrictionViolation(state, entry.action.playerId, spellObj);
    if (castViol) {
      const cardName = spellObj ? getEffectiveChars(spellObj).name : entry.action.objectId;
      recordCastTimingViolation(entry.action.playerId, cardName, castViol);
    }
  } else if (entry.kind === 'EVENT' && entry.event?.type === EventType.SpellCast && entry.event.playerId) {
    const checkState = findPreCastState();
    const objId = entry.event.objectId ?? entry.event.sourceId;
    const spellObj = objId ? (checkState.objects[objId] ?? state.objects[objId]) : undefined;
    const preStackLen = checkState.stack.filter(
      (s) => s.id !== entry.event?.stackItemId && (objId === undefined || s.sourceId !== objId),
    ).length;
    const castViol = findActiveCastRestrictionViolation(
      checkState,
      entry.event.playerId,
      spellObj,
      preStackLen,
    );
    if (castViol) {
      const cardName = spellObj ? getEffectiveChars(spellObj).name : (objId ?? 'Spell');
      recordCastTimingViolation(entry.event.playerId, cardName, castViol);
    }
  } else if (
    entry.kind === 'STACK_PUSH' &&
    (entry.payload.stackItemKind === StackItemKind.Spell || entry.payload.kind === StackItemKind.Spell) &&
    entry.payload.isCopy !== true
  ) {
    const checkState = findPreCastState();
    const casterId = String(
      entry.targetSelection?.controllerId ?? entry.payload.controllerId ?? entry.event?.playerId ?? '',
    );
    const srcId = String(
      entry.targetSelection?.sourceId ?? entry.event?.sourceId ?? entry.payload.sourceId ?? '',
    );
    const stkId = entry.targetSelection?.stackItemId ?? entry.event?.stackItemId;
    const stackItem = stkId ? state.stack.find((s) => s.id === stkId) : undefined;
    if (casterId && !stackItem?.isCopy) {
      const spellObj = srcId ? (checkState.objects[srcId] ?? state.objects[srcId]) : undefined;
      const preStackLen = checkState.stack.filter(
        (s) => s.id !== stkId && (!srcId || s.sourceId !== srcId),
      ).length;
      const castViol = findActiveCastRestrictionViolation(checkState, casterId, spellObj, preStackLen);
      if (castViol) {
        const cardName =
          entry.targetSelection?.sourceName ??
          (spellObj ? getEffectiveChars(spellObj).name : srcId || 'Spell');
        recordCastTimingViolation(casterId, cardName, castViol);
      }
    }
  }

  // 2c. Hand-Activated (`Channel` / Discard-to-Activate) Activation Flow Verification
  if (entry.kind === 'ACTION' && entry.action?.type === ActionType.ActivateAbility) {
    const srcObj = state.objects[entry.action.sourceId];
    if (srcObj && srcObj.zone === Zone.Hand) {
      const eff = getEffectiveChars(srcObj);
      const clauses = parseCardClauses(srcObj.cardDefId, eff.oracleText, eff.name);
      const isHandAbCard =
        clauses.handActivatedAbilities.length > 0 ||
        eff.abilities.some((a) => 'activeZones' in a && a.activeZones?.includes(Zone.Hand));
      if (isHandAbCard) {
        let sawDiscardToGraveyard = false;
        let sawActivatedStackPush = false;
        let sawIllegalSpellCast = false;
        let pushedStackId: string | undefined;

        for (let j = entryIndex + 1; j < entries.length; j += 1) {
          const next = entries[j]!;
          if (next.kind === 'ACTION') break;
          if (
            next.event?.type === EventType.CardDiscarded ||
            (next.event?.type === EventType.ZoneChanged &&
              next.event.fromZone === Zone.Hand &&
              next.event.toZone === Zone.Graveyard)
          ) {
            sawDiscardToGraveyard = true;
          }
          if (
            next.kind === 'STACK_PUSH' &&
            (next.payload.stackItemKind === StackItemKind.ActivatedAbility ||
              next.payload.kind === StackItemKind.ActivatedAbility)
          ) {
            sawActivatedStackPush = true;
            pushedStackId =
              next.targetSelection?.stackItemId ??
              next.event?.stackItemId ??
              (typeof next.payload.stackItemId === 'string' ? next.payload.stackItemId : undefined);
          }
          if (
            next.event?.type === EventType.SpellCast ||
            (next.kind === 'STACK_PUSH' &&
              (next.payload.stackItemKind === StackItemKind.Spell ||
                next.payload.kind === StackItemKind.Spell))
          ) {
            sawIllegalSpellCast = true;
          }
        }

        if (pushedStackId) {
          oracle.handActivatedStackItems.set(pushedStackId, {
            sourceName: eff.name,
            oracleText: clauses.handActivatedAbilities[0]?.rawLine ?? eff.oracleText,
          });
        }

        const problems: string[] = [];
        if (!sawDiscardToGraveyard) problems.push('missing HAND->GRAVEYARD discard cost');
        if (!sawActivatedStackPush) problems.push('missing ACTIVATED_ABILITY stack push');
        if (sawIllegalSpellCast) problems.push('illegally fired SpellCast instead of ability activation');

        if (problems.length > 0) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${eff.name} (CHANNEL_ACTIVATION_VIOLATION)`,
            oracleClause: (clauses.handActivatedAbilities[0]?.rawLine ?? eff.oracleText).slice(0, 140),
            summary: `Hand-activated ability on "${eff.name}" violated activation contract: ${problems.join('; ')}`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'discard HAND->GRAVEYARD + ACTIVATED_ABILITY stack push + zero SpellCast events',
            actual: problems.join('; '),
          });
        }
      }
    }
  }

  // 2a. Targeted Stack Item Priority Gate (CR 117.3 / 608.1):
  // When any spell, activated ability, or triggered/reflexive ability targets something and goes on
  // the stack, every active player must receive and pass priority before it resolves.
  if (entry.kind === 'STACK_PUSH') {
    oracle.passedPriorityForStackItem.clear();
    const stkId =
      entry.targetSelection?.stackItemId ??
      entry.event?.stackItemId ??
      (typeof entry.payload.stackItemId === 'string' ? entry.payload.stackItemId : undefined);
    const rawTargetIds =
      entry.targetSelection?.targetIds ??
      (Array.isArray(entry.event?.details?.targetIds)
        ? (entry.event.details.targetIds as string[])
        : Array.isArray(entry.payload.targetIds)
          ? (entry.payload.targetIds as string[])
          : []);
    if (stkId && rawTargetIds.length > 0) {
      const srcName =
        entry.targetSelection?.sourceName ??
        (typeof entry.event?.details?.sourceName === 'string'
          ? entry.event.details.sourceName
          : typeof entry.payload.sourceName === 'string'
            ? entry.payload.sourceName
            : entry.event?.sourceId && state.objects[entry.event.sourceId]
              ? state.objects[entry.event.sourceId]!.base.name
              : stkId);
      oracle.pushedTargetedStackItems.set(stkId, {
        sourceName: srcName,
        targetIds: [...rawTargetIds],
      });
    }
  } else if (entry.kind === 'STACK_RESOLVE') {
    const stkId =
      entry.targetSelection?.stackItemId ??
      entry.event?.stackItemId ??
      (typeof entry.payload.stackItemId === 'string' ? entry.payload.stackItemId : undefined);
    const pushedInfo = stkId ? oracle.pushedTargetedStackItems.get(stkId) : undefined;
    if (stkId && pushedInfo) {
      const missingPlayers = state.turnOrder.filter((pid) => {
        const p = state.players[pid];
        return p && !p.hasLost && !oracle.passedPriorityForStackItem.has(pid);
      });
      if (missingPlayers.length > 0) {
        oracle.violations.push({
          category: 'priority',
          checkName: 'apnap',
          cardNameOrRule: `CR 117.3 / 608.1 (Priority Before Targeted Resolution :: ${pushedInfo.sourceName})`,
          oracleClause: `Targeted stack item (${pushedInfo.sourceName} -> ${pushedInfo.targetIds.join(', ')})`,
          summary: `Targeted item "${pushedInfo.sourceName}" resolved before priority was passed by: ${missingPlayers.join(', ')}`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: `PriorityPassed by all active players (${state.turnOrder.join(', ')}) before resolution`,
          actual: `missing PriorityPassed from ${missingPlayers.join(', ')}`,
        });
      }
      oracle.pushedTargetedStackItems.delete(stkId);
    }
    oracle.passedPriorityForStackItem.clear();
  }

  // 2. Priority & Turn Structure (CR 500.2 / 117.3):
  // Moving out of MAIN_1 -> combat must not skip a non-active player holding an Instant/Flash spell
  if (
    entry.kind === 'EVENT' &&
    entry.event?.type === EventType.StepChanged &&
    prevState &&
    prevState.step === TurnStep.Main1 &&
    (state.step === TurnStep.BeginningOfCombat || state.step === TurnStep.DeclareAttackers)
  ) {
    for (const pid of state.turnOrder) {
      if (pid === prevState.activePlayerId) continue;
      if (playerHasInstantSpeedInHand(prevState, pid) && !oracle.passedPriorityInStep.has(pid)) {
        oracle.violations.push({
          category: 'priority',
          checkName: 'apnap',
          cardNameOrRule: 'CR 500.2 / 117.3 (Priority Before Combat)',
          oracleClause: 'Step transition MAIN_1 -> Combat',
          summary: `Step advanced from MAIN_1 to ${state.step} without passing priority to ${pid} (holds Instant/Flash)`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: `PriorityPassed for ${pid} before ${state.step}`,
          actual: 'skipped priority',
        });
      }
    }
    oracle.passedPriorityInStep.clear();
  } else if (entry.kind === 'EVENT' && entry.event?.type === EventType.StepChanged) {
    oracle.passedPriorityInStep.clear();
  }

  // Scan active battlefield permanents for Static, Replacement, and Layer 613 locks
  let cantGainLifeActive = false;
  let bloodMoonActive = false;
  let replaceDieWithExileActive = false;

  for (const id of state.battlefield) {
    const obj = state.objects[id];
    if (!obj || obj.phasedOut) continue;
    const eff = obj.computed?.effective ?? obj.base;
    const clauses = parseCardClauses(obj.cardDefId, eff.oracleText);
    oracle.clausesEvaluated += 1;
    if (clauses.cantGainLife) cantGainLifeActive = true;
    if (clauses.bloodMoonNonbasicToMountain) bloodMoonActive = true;
    if (clauses.replaceDieWithExile) replaceDieWithExileActive = true;
  }

  // 3. Static / Rule-613 Checks
  if (cantGainLifeActive && entry.kind === 'EVENT' && entry.event?.type === EventType.LifeChanged && (entry.event.amount ?? 0) > 0) {
    oracle.violations.push({
      category: 'layers',
      checkName: 'layers',
      cardNameOrRule: 'Static Lock (Can\'t Gain Life)',
      oracleClause: "Players can't gain life",
      summary: `Life gained (+${entry.event.amount}) while "can't gain life" lock is active`,
      seed,
      seq: entry.seq,
      turn: entry.turn,
      step: entry.step,
      expected: 0,
      actual: entry.event.amount,
    });
  }

  if (bloodMoonActive) {
    for (const id of state.battlefield) {
      const obj = state.objects[id];
      if (!obj || obj.phasedOut) continue;
      const eff = obj.computed?.effective ?? obj.base;
      if (
        eff.cardTypes.includes(CardType.Land) &&
        !eff.supertypes.includes(Supertype.Basic) &&
        !eff.subtypes.includes('Mountain')
      ) {
        oracle.violations.push({
          category: 'layers',
          checkName: 'layers',
          cardNameOrRule: `Rule 613 / 305.7 (${eff.name})`,
          oracleClause: 'Nonbasic lands are Mountains',
          summary: `Layer 4 drift: nonbasic land "${eff.name}" lacks Mountain subtype under Blood Moon`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: 'Mountain',
          actual: eff.subtypes,
        });
      }
    }
  }

  // 4. Replacement Effect Bypass Check
  if (
    replaceDieWithExileActive &&
    entry.kind === 'EVENT' &&
    entry.event?.type === EventType.ZoneChanged &&
    entry.event.fromZone === Zone.Battlefield &&
    entry.event.toZone === Zone.Graveyard
  ) {
    const deadObj = entry.event.objectId ? state.objects[entry.event.objectId] : undefined;
    const isCreature = deadObj ? (deadObj.computed?.effective ?? deadObj.base).cardTypes.includes(CardType.Creature) : true;
    if (isCreature) {
      oracle.violations.push({
        category: 'replacement',
        checkName: 'sba',
        cardNameOrRule: 'Rule 614 (Bypassed Replacement Effect)',
        oracleClause: 'If a creature would die, exile it instead',
        summary: 'Creature moved to Graveyard instead of Exile while die-replacement effect was active',
        seed,
        seq: entry.seq,
        turn: entry.turn,
        step: entry.step,
        expected: Zone.Exile,
        actual: Zone.Graveyard,
      });
    }
  }

  // 5. Generalized Cast Target & Resolution Contract Check (ALL cards)
  if (entry.kind === 'STACK_PUSH') {
    const sel = entry.targetSelection;
    const srcId = String(sel?.sourceId ?? entry.event?.sourceId ?? entry.payload.sourceId ?? '');
    const srcObj = srcId ? state.objects[srcId] : undefined;
    const eff = srcObj ? (srcObj.computed?.effective ?? srcObj.base) : undefined;
    const targetIds =
      sel?.targetIds ??
      (Array.isArray(entry.event?.details?.targetIds)
        ? (entry.event.details.targetIds as string[])
        : Array.isArray(entry.payload.targetIds)
          ? (entry.payload.targetIds as string[])
          : undefined);
    if (
      targetIds !== undefined &&
      eff &&
      (eff.cardTypes.includes(CardType.Instant) || eff.cardTypes.includes(CardType.Sorcery))
    ) {
      const clauses = parseCardClauses(srcObj!.cardDefId, eff.oracleText);
      if (clauses.requiresTarget && targetIds.length === 0) {
        const lowerText = eff.oracleText.toLowerCase();
        const needsCreatureOrPw = /target\s+creature(?:\s+or\s+planeswalker)?\b/.test(lowerText);
        const hasCreatureOrPw = state.battlefield.some((id) => {
          const o = state.objects[id];
          const oe = o ? (o.computed?.effective ?? o.base) : undefined;
          return oe && (oe.cardTypes.includes(CardType.Creature) || oe.cardTypes.includes(CardType.Planeswalker));
        });
        const hadLegalTargets = !needsCreatureOrPw || hasCreatureOrPw;
        if (hadLegalTargets) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${eff.name} (missing-prompt :: Missing Cast Target)`,
            oracleClause: eff.oracleText.slice(0, 120),
            summary: `${eff.name} was cast/pushed without any target despite legal targets existing (hadLegalTargets=true, promptedForTarget=false)`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: '>= 1 target',
            actual: 0,
          });
        }
      }
    }
  }

  if (entry.kind === 'STACK_RESOLVE' && entry.event?.type !== EventType.StackItemFizzled) {
    const srcId = String(entry.payload.sourceId ?? entry.event?.sourceId ?? '');
    const srcObj = srcId ? state.objects[srcId] : undefined;
    const eff = srcObj ? (srcObj.computed?.effective ?? srcObj.base) : undefined;
    const isInstantOrSorcery = eff
      ? eff.cardTypes.includes(CardType.Instant) || eff.cardTypes.includes(CardType.Sorcery)
      : true;
    const isTriggeredOrActivated =
      String(entry.payload.kind ?? '').includes('TRIGGER') ||
      String(entry.payload.kind ?? '').includes('ACTIVATED') ||
      Boolean(entry.event?.details?.triggerId) ||
      entry.payload.stackItemKind === 'TRIGGERED_ABILITY' ||
      entry.payload.stackItemKind === 'ACTIVATED_ABILITY';
    const resolveStkId =
      entry.targetSelection?.stackItemId ??
      entry.event?.stackItemId ??
      (typeof entry.payload.stackItemId === 'string' ? entry.payload.stackItemId : undefined);
    const trackedHandActivation = resolveStkId
      ? oracle.handActivatedStackItems.get(resolveStkId)
      : undefined;
    const isHandActivated =
      entry.payload.activatedFromZone === Zone.Hand || trackedHandActivation !== undefined;
    const explicitOracle =
      typeof entry.payload.oracleText === 'string'
        ? entry.payload.oracleText
        : trackedHandActivation?.oracleText;
    const matchedAbText =
      typeof entry.payload.abilityId === 'string' && eff
        ? eff.abilities.find((a) => a.id === entry.payload.abilityId)?.text
        : undefined;
    const oracleText = explicitOracle ?? matchedAbText ?? (isInstantOrSorcery ? (eff?.oracleText ?? '') : '');
    const sourceName = String(
      entry.payload.sourceName ??
        entry.payload.name ??
        trackedHandActivation?.sourceName ??
        eff?.name ??
        'Spell',
    );

    // 5a. Flag PARTIAL DSL coverage or unparsed clauses on execution
    const payloadCoverage = entry.payload.compileCoverage;
    const payloadUnparsed = Array.isArray(entry.payload.unparsedClauses)
      ? (entry.payload.unparsedClauses as string[])
      : [];
    const baseAny = srcObj?.base as unknown as
      | { compileCoverage?: string; unparsedClauses?: string[] }
      | undefined;
    const baseCoverage = baseAny?.compileCoverage;
    const baseUnparsed = Array.isArray(baseAny?.unparsedClauses) ? baseAny.unparsedClauses : [];
    const rawUnparsedList = payloadUnparsed.length > 0 ? payloadUnparsed : baseUnparsed;
    const unparsedList = rawUnparsedList.filter(
      (u) => !/^(?:compleated|choose a background|demonstrate(?:\s+[^.\n]+)?)\.?$/i.test(String(u).trim()),
    );
    const isPlanechaseCard =
      /\bwhenever\s+chaos\s+ensues\b|\bplaneswalk\b/i.test(oracleText) ||
      rawUnparsedList.some((u) => /\bwhenever\s+chaos\s+ensues\b|\bplaneswalk\b/i.test(String(u)));
    const isPartialCoverage =
      !isPlanechaseCard &&
      (unparsedList.length > 0 || ((payloadCoverage === 'PARTIAL' || baseCoverage === 'PARTIAL') && rawUnparsedList.length === 0));
    if (isPartialCoverage) {
      oracle.violations.push({
        category: 'contract',
        checkName: 'clause-contract',
        cardNameOrRule: `${sourceName} (unhandled-clause)`,
        oracleClause: (unparsedList[0] ?? oracleText).slice(0, 120),
        summary: `${sourceName} resolved with PARTIAL DSL coverage (${unparsedList.length} unparsed clause(s))`,
        seed,
        seq: entry.seq,
        turn: entry.turn,
        step: entry.step,
        expected: 'compileCoverage=FULL',
        actual: `compileCoverage=${String(payloadCoverage ?? baseCoverage ?? 'PARTIAL')}, unparsed=${unparsedList.join(' | ').slice(0, 100)}`,
      });
    }

    if (oracleText && !isPlanechaseCard) {
      const clauses = parseCardClauses(sourceName, oracleText);
      const controllerId = String(entry.payload.controllerId ?? entry.event?.playerId ?? state.activePlayerId);
      const prevSnapshot = entryIndex > 0 ? entries[entryIndex - 1]?.stateSnapshot : undefined;
      const controllerEnergy = state.players[controllerId]?.energyCounters ?? 0;
      const snapLifeDelta =
        prevSnapshot?.players[controllerId] && state.players[controllerId]
          ? state.players[controllerId]!.life - prevSnapshot.players[controllerId]!.life
          : 0;
      const snapEnergyDelta =
        prevSnapshot?.players[controllerId] && state.players[controllerId]
          ? state.players[controllerId]!.energyCounters - prevSnapshot.players[controllerId]!.energyCounters
          : 0;
      let lifeDelta = 0;
      let energyDelta = 0;
      let zoneChanges = 0;
      let countersDelta = 0;
      let tokensCreated = 0;
      let cardsDrawn = 0;
      let continuousEffectsAdded = 0;
      let triggersQueuedCount = 0;
      let librarySearchesCount = 0;
      let tapChangesCount = 0;
      let attachmentsChangedCount = 0;
      let sawShuffle = false;
      let manaPaidCount = 0;
      let sawEnergyGain = snapEnergyDelta > 0;
      let promptedForPayment = state.pendingChoice?.kind === PendingChoiceKind.OptionalPayment;
      let promptedForBounce = state.pendingChoice?.kind === PendingChoiceKind.ChoosePermanentToBounce;
      let sawEnergyPayOrChoice = state.pendingChoice !== null;
      let damageDealt = 0;
      let sawDamage = false;
      let sawToken = false;
      let sawDraw = false;
      let fizzled = false;

      const recordResolutionWindowEntry = (rel: LedgerEntry) => {
        if (rel.event?.type === EventType.StackItemFizzled) {
          fizzled = true;
          return;
        }
        if (rel.event?.type === EventType.LifeChanged) {
          lifeDelta += rel.event.amount ?? 0;
        }
        if (rel.event?.type === EventType.ZoneChanged) {
          if (rel.event.fromZone === Zone.Battlefield && rel.event.toZone === Zone.Hand) {
            promptedForBounce = true;
          }
          if (rel.event.fromZone !== Zone.Stack) {
            zoneChanges += 1;
          }
        }
        if (rel.event?.type === EventType.CounterAdded) {
          countersDelta += rel.event.amount ?? 1;
          if (rel.event.details?.counterType === 'ENERGY') {
            sawEnergyGain = true;
            energyDelta += rel.event.amount ?? 0;
          }
        }
        if (rel.event?.type === EventType.CounterRemoved) {
          countersDelta -= rel.event.amount ?? 1;
          if (rel.event.details?.counterType === 'ENERGY') {
            sawEnergyPayOrChoice = true;
            promptedForPayment = true;
            energyDelta -= rel.event.amount ?? 0;
          }
        }
        if (rel.event?.type === EventType.ContinuousEffectAdded) {
          continuousEffectsAdded += 1;
        }
        if (rel.event?.type === EventType.DamageDealt) {
          sawDamage = true;
          damageDealt += rel.event.amount ?? 0;
        }
        if (rel.event?.type === EventType.TokenCreated) {
          sawToken = true;
          tokensCreated += 1;
        }
        if (rel.event?.type === EventType.CardDrawn) {
          sawDraw = true;
          cardsDrawn += rel.event.amount ?? 1;
        }
        if (rel.event?.type === EventType.TriggerQueued) {
          triggersQueuedCount += 1;
        }
        if (rel.event?.type === EventType.SearchExecuted) {
          librarySearchesCount += 1;
        }
        if (
          rel.event?.type === EventType.PermanentTapped ||
          rel.event?.type === EventType.PermanentUntapped
        ) {
          tapChangesCount += 1;
        }
        if (rel.event?.type === EventType.Attached) {
          attachmentsChangedCount += 1;
        }
        if (rel.event?.type === EventType.Shuffled) {
          sawShuffle = true;
        }
        if (rel.event?.type === EventType.ManaSpent) {
          manaPaidCount += 1;
        }
      };

      // Real engine emits resolution effects before StackItemResolved
      for (let j = entryIndex - 1; j >= Math.max(0, entryIndex - 12); j -= 1) {
        const prev = entries[j]!;
        if (prev.kind === 'ACTION' || prev.kind === 'STACK_RESOLVE' || prev.kind === 'STACK_PUSH') break;
        recordResolutionWindowEntry(prev);
      }
      // Synthetic ledgers or post-resolution hooks may emit right after StackItemResolved
      for (let j = entryIndex + 1; j < Math.min(entries.length, entryIndex + 12); j += 1) {
        const next = entries[j]!;
        if (next.kind === 'ACTION' || next.kind === 'STACK_RESOLVE') break;
        recordResolutionWindowEntry(next);
        if (fizzled) break;
      }

      if (
        !fizzled &&
        ((isTriggeredOrActivated && (explicitOracle !== undefined || matchedAbText !== undefined)) ||
          (!isTriggeredOrActivated && isInstantOrSorcery) ||
          isHandActivated)
      ) {
        const effectiveLifeDelta = Math.max(lifeDelta, snapLifeDelta);
        const effectiveEnergyDelta = energyDelta !== 0 ? energyDelta : snapEnergyDelta;
        if (!options?.semanticPrimary) {
          if (clauses.expectsLifeGain && effectiveLifeDelta <= 0) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Life Gain)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without expected life gain (gain N life dropped)`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'lifeDelta > 0',
            actual: `lifeDelta=${effectiveLifeDelta}, energyDelta=${effectiveEnergyDelta}`,
          });
        }
        if (clauses.expectsBounceOwnPermanent && !promptedForBounce) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Bounce Choice/Return)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without returning a controlled permanent or prompting ChoosePermanentToBounce`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'ZoneChanged(Battlefield->Hand) or PendingChoice(CHOOSE_PERMANENT_TO_BOUNCE)',
            actual: `zoneChanges=${zoneChanges}, pendingChoice=${state.pendingChoice?.kind ?? 'none'}`,
          });
        }
        if (clauses.expectsEnergyGain && !sawEnergyGain) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Energy Gain)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without adding expected {E} counters`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'CounterAdded(ENERGY)',
            actual: `energyDelta=${effectiveEnergyDelta}`,
          });
        }
        const hasEnoughEnergy =
          controllerEnergy >= clauses.minPayEnergyAmount || (sawEnergyGain && clauses.requiresAnyAmountPayEnergy);
        if (
          clauses.requiresPayEnergyOnResolve &&
          hasEnoughEnergy &&
          !promptedForPayment &&
          (clauses.requiresAnyAmountPayEnergy || !isTriggeredOrActivated)
        ) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (missing-prompt :: Missing Payment Prompt)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved with ${controllerEnergy} {E} available without prompting for optional energy payment (hadPaymentResources=true, promptedForPayment=false)`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'PendingChoice(OPTIONAL_PAYMENT) or CounterRemoved(ENERGY)',
            actual: `pendingChoice=${state.pendingChoice?.kind ?? 'none'}, energyDelta=${effectiveEnergyDelta}, damageDealt=${damageDealt}`,
          });
        } else if (
          clauses.requiresOptionalOrPaymentPrompt &&
          !isTriggeredOrActivated &&
          !sawEnergyPayOrChoice &&
          !sawDamage
        ) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (missing-prompt :: Resolution Contract)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without energy/payment choice, damage dealt, or pending choice`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'payment/choice prompt or effect',
            actual: 'none',
          });
        }
        if (clauses.expectsTokenCreation && !sawToken) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Token Creation)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without creating expected token`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'TokenCreated',
            actual: 'none',
          });
        }
        if (clauses.expectsDraw && !sawDraw) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Card Draw)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without drawing expected card(s)`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'CardDrawn',
            actual: 'none',
          });
        }
        if (clauses.expectsDamage && !clauses.requiresPayEnergyOnResolve && !sawDamage) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: `${sourceName} (partial-execution :: Missing Damage)`,
            oracleClause: oracleText.slice(0, 120),
            summary: `${sourceName} resolved without dealing expected damage`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'DamageDealt',
            actual: 'none',
          });
        }
        }

        // Generic zero-delta no-op check + deduplicated Semantic Oracle Judge (`judgeResolution`)
        const delayedCreatedCount = entry.stateDiff?.delayedTriggersCreated?.length ?? 0;
        const deltaSummary: ResolutionDeltaSummary = {
          lifeDelta: effectiveLifeDelta,
          energyDelta: effectiveEnergyDelta,
          zoneChanges,
          countersDelta,
          damageDealt,
          tokensCreated,
          cardsDrawn,
          continuousEffectsAdded,
          triggersQueued: Math.max(triggersQueuedCount, entry.stateDiff?.triggersQueued?.length ?? 0),
          delayedTriggersCreated: delayedCreatedCount,
          librarySearches: Math.max(librarySearchesCount, entry.stateDiff?.librarySearches?.length ?? 0),
          tapChanges: Math.max(tapChangesCount, entry.stateDiff?.tappedChanges?.length ?? 0),
          attachmentsChanged: Math.max(
            attachmentsChangedCount,
            entry.stateDiff?.attachmentsChanged?.length ?? 0,
          ),
          libraryShuffled:
            sawShuffle ||
            entry.stateDiff?.libraryShuffled === true ||
            entry.stateDiff?.eventTypes.includes('SHUFFLED') === true,
          manaPaid: Math.max(manaPaidCount, entry.stateDiff?.manaPaidCount ?? 0),
          pendingChoiceKind: state.pendingChoice?.kind ?? 'none',
        };
        const chosenZeroUpToTargets =
          /\bup to (?:one|two|three|\d+)\b/i.test(oracleText) &&
          entry.targetSelection !== undefined &&
          entry.targetSelection.targetIds.length === 0;
        // CR 701.21a: tapping an already-tapped (or untapping an already-untapped) target is legal and produces no state change
        const tapVerbMatch = oracleText.match(/(?:^|[:.\s])(tap|untap)\s+target\b/i);
        const firstTargetId = entry.targetSelection?.targetIds[0];
        const firstTargetObj = firstTargetId ? state.objects[firstTargetId] : undefined;
        const targetAlreadyInDesiredTapState =
          tapVerbMatch !== null &&
          firstTargetObj !== undefined &&
          firstTargetObj.zone === Zone.Battlefield &&
          firstTargetObj.tapped === (tapVerbMatch[1]!.toLowerCase() === 'tap');
        const isDelayedReturnMissingExile =
          String(entry.payload.abilityId ?? '').startsWith('delayed_') &&
          /\breturn\s+that\s+card\s+to\s+the\s+battlefield\b/i.test(oracleText) &&
          state.exile.length === 0;
        const isFizzledOrCounteredNoOp =
          !isHandActivated &&
          Boolean(entry.stateDiff?.eventTypes?.some((t) => /COUNTER|FIZZLE|EXILE_FROM_STACK/i.test(String(t))));
        const isOptionalOrLookOnly =
          /\byou may\b/i.test(oracleText) ||
          /\blook at the top\b/i.test(oracleText) ||
          chosenZeroUpToTargets ||
          targetAlreadyInDesiredTapState ||
          isDelayedReturnMissingExile ||
          isFizzledOrCounteredNoOp ||
          entry.payload.optional === true;
        if (isZeroDelta(deltaSummary) && !isOptionalOrLookOnly) {
          oracle.violations.push({
            category: 'contract',
            checkName: 'clause-contract',
            cardNameOrRule: isHandActivated
              ? `${sourceName} (CHANNEL_RESOLUTION_NOOP)`
              : `${sourceName} (zero-delta-noop)`,
            oracleClause: oracleText.slice(0, 120),
            summary: isHandActivated
              ? `${sourceName} hand-activated ability resolved with zero state delta and no pendingChoice`
              : `${sourceName} resolved with non-empty oracleText but produced zero state delta and no pendingChoice`,
            seed,
            seq: entry.seq,
            turn: entry.turn,
            step: entry.step,
            expected: 'non-zero state delta or pendingChoice',
            actual: 'zero-delta',
            details: {
              oracleText,
              provenance: entry.provenance,
              ...(entry.stateDiff !== undefined ? { stateDiff: entry.stateDiff } : {}),
            },
          });
        }
        if (resolveStkId) {
          oracle.handActivatedStackItems.delete(resolveStkId);
        }
        const semanticActive =
          options?.enableSemanticJudge === true ||
          options?.semanticJudge !== undefined ||
          options?.semanticJudgeOptions !== undefined ||
          process.env.AUDIT_SEMANTIC_JUDGE === 'ollama';
        if (semanticActive) {
          const cardDefId = String(entry.payload.cardDefId ?? srcObj?.cardDefId ?? sourceName);
          const faceKey = String(entry.payload.faceKey ?? (srcObj?.isTransformed ? 'BACK' : 'FRONT'));
          const abilityId =
            typeof entry.payload.abilityId === 'string'
              ? entry.payload.abilityId
              : entry.targetSelection?.abilityId;
          const kindStr = String(
            entry.payload.kind ?? entry.payload.stackItemKind ?? (isTriggeredOrActivated ? 'ABILITY' : 'SPELL'),
          );
          const abilityOrFaceKey = normalizeAbilityOrFaceKey(`${faceKey}:${abilityId ?? kindStr}`);
          const mergedOpts: SemanticJudgeOptions = {
            ...(options?.semanticJudgeOptions ?? {}),
            ...(options?.semanticJudge !== undefined ? { customJudge: options.semanticJudge } : {}),
            ...(options?.judgeCache !== undefined
              ? { cache: options.judgeCache, persistToDisk: false }
              : {}),
          };
          const minConfidence = mergedOpts.minConfidence ?? 0.6;
          const ctrlEnergyBefore = prevSnapshot?.players[controllerId]?.energyCounters ?? controllerEnergy;
          const ctrlLifeGained = state.players[controllerId]?.lifeGainedThisTurn ?? 0;
          const sourceOnBattlefield = srcObj !== undefined && srcObj.zone === Zone.Battlefield;
          const judged = judgeResolution(
            {
              cardDefId,
              cardName: sourceName,
              abilityOrFaceKey,
              ...(abilityId !== undefined ? { abilityId } : {}),
              kind: kindStr,
              oracleText,
              eventType: 'STACK_RESOLVE',
              ...(entry.targetSelection !== undefined ? { targetSelection: entry.targetSelection } : {}),
              ...(entry.stateDiff !== undefined ? { diff: entry.stateDiff } : {}),
              provenance: entry.provenance,
              controllerId,
              controllerEnergyBefore: ctrlEnergyBefore,
              controllerEnergyAfter: controllerEnergy,
              controllerLifeGainedThisTurn: ctrlLifeGained,
              optional: Boolean(entry.payload.optional === true || /\byou may\b/i.test(oracleText)),
              wasKicked: entry.payload.wasKicked === true,
              targetAlreadyInDesiredTapState,
              sourceOnBattlefield,
              exiledCardMissing: isDelayedReturnMissingExile,
              delta: deltaSummary,
              turn: entry.turn,
              step: entry.step,
              seq: entry.seq,
              seed,
            },
            mergedOpts,
          );
          if (judged.verdict.status !== 'OK' && judged.verdict.confidence >= minConfidence) {
            oracle.violations.push({
              category: 'contract',
              checkName: 'clause-contract',
              cardNameOrRule: `${sourceName} (semantic-judge :: ${judged.verdict.status})`,
              oracleClause: oracleText.slice(0, 160),
              summary:
                judged.verdict.missingEffect ||
                judged.verdict.reason ||
                `Semantic judge flagged ${judged.verdict.status} (${judged.deltaFingerprint})`,
              seed,
              seq: entry.seq,
              turn: entry.turn,
              step: entry.step,
              expected: judged.verdict.missingEffect || 'full clause execution',
              actual: `${judged.verdict.status} (confidence=${judged.verdict.confidence.toFixed(2)}, ${judged.deltaFingerprint})`,
              details: {
                status: judged.verdict.status,
                missingEffect: judged.verdict.missingEffect,
                confidence: judged.verdict.confidence,
                cacheKey: judged.cacheKey,
                abilityKey: abilityOrFaceKey,
                eventType: 'STACK_RESOLVE',
                oracleText,
                provenance: entry.provenance,
                ...(entry.stateDiff !== undefined ? { stateDiff: entry.stateDiff } : {}),
              },
            });
          }
        }
      }
    }
  }

  // 5b. Semantic Event-Trigger Hook (`judgeEventTriggers`) for visible battlefield permanents
  const semanticTriggerActive =
    options?.enableSemanticJudge === true ||
    options?.semanticJudgeOptions !== undefined ||
    process.env.AUDIT_SEMANTIC_JUDGE === 'ollama';
  if (
    semanticTriggerActive &&
    entry.kind === 'EVENT' &&
    entry.event !== undefined &&
    SEMANTIC_TRIGGER_EVENT_TYPES.has(entry.event.type)
  ) {
    const evt = entry.event;
    const diff = entry.stateDiff ?? computeCompactStateDiff(prevState, [evt], state);
    const battlefieldCards = extractVisibleBattlefieldCards(state);
    if (battlefieldCards.length > 0) {
      const evtObjId = evt.objectId ?? evt.sourceId;
      const evtObj = evtObjId ? (state.objects[evtObjId] ?? prevState?.objects[evtObjId]) : undefined;
      const evtObjEff = evtObj
        ? (evtObj.computed?.effective ?? (evtObj.isTransformed && evtObj.backFace ? evtObj.backFace : evtObj.base))
        : undefined;
      const evtObjName = evtObjEff?.name;
      const lifeGainedByPlayer: Record<string, number> = {};
      for (const pid of state.turnOrder) {
        lifeGainedByPlayer[pid] = state.players[pid]?.lifeGainedThisTurn ?? 0;
      }
      const attackers =
        evt.type === EventType.AttackersDeclared
          ? (Array.isArray(evt.details?.attackerIds)
              ? (evt.details.attackerIds as readonly string[])
              : (state.combat?.attackers.map((a) => a.attackerId) ?? [])
            ).map((attId) => {
              const attObj = state.objects[attId];
              const attEff = attObj
                ? (attObj.computed?.effective ??
                  (attObj.isTransformed && attObj.backFace ? attObj.backFace : attObj.base))
                : undefined;
              return {
                objectId: attId,
                name: attEff?.name ?? attId,
                controllerId: attObj?.computed?.controllerId ?? attObj?.controllerId ?? state.activePlayerId,
                subtypes: attEff?.subtypes ?? [],
              };
            })
          : undefined;
      const mergedOpts: SemanticJudgeOptions = {
        ...(options?.semanticJudgeOptions ?? {}),
        ...(options?.semanticJudge !== undefined ? { customJudge: options.semanticJudge } : {}),
        ...(options?.judgeCache !== undefined
          ? { cache: options.judgeCache, persistToDisk: false }
          : {}),
      };
      const findings = judgeEventTriggers(
        {
          eventType: evt.type,
          eventSummary: entry.summary,
          activePlayerId: state.activePlayerId,
          ...(evtObjId !== undefined ? { eventObjectId: evtObjId } : {}),
          ...(evtObjName !== undefined ? { eventObjectName: evtObjName } : {}),
          ...(evtObj !== undefined
            ? { eventObjectControllerId: evtObj.computed?.controllerId ?? evtObj.controllerId }
            : {}),
          ...(evtObjEff !== undefined
            ? {
                eventObjectTypes: evtObjEff.cardTypes,
                eventObjectSubtypes: evtObjEff.subtypes,
              }
            : {}),
          ...(evt.playerId !== undefined ? { eventPlayerId: evt.playerId } : {}),
          ...(attackers !== undefined
            ? { attackerCount: attackers.length, attackers }
            : {}),
          lifeGainedThisTurnByPlayer: lifeGainedByPlayer,
          turn: entry.turn,
          step: entry.step,
          seq: entry.seq,
          seed,
          diff,
          provenance: entry.provenance,
        },
        battlefieldCards,
        mergedOpts,
      );
      for (const finding of findings) {
        oracle.violations.push({
          category: 'contract',
          checkName: 'clause-contract',
          cardNameOrRule: `${finding.card.activeFaceName} (semantic-judge :: ${finding.result.verdict.status})`,
          oracleClause: finding.card.oracleText.slice(0, 160),
          summary:
            finding.result.verdict.missingEffect ||
            `Semantic judge flagged ${finding.result.verdict.status} on ${evt.type}`,
          seed,
          seq: entry.seq,
          turn: entry.turn,
          step: entry.step,
          expected: finding.result.verdict.missingEffect || 'trigger/transform pushed to stack',
          actual: `${finding.result.verdict.status} (confidence=${finding.result.verdict.confidence.toFixed(2)}, ${finding.result.deltaFingerprint})`,
          details: {
            status: finding.result.verdict.status,
            missingEffect: finding.result.verdict.missingEffect,
            confidence: finding.result.verdict.confidence,
            cacheKey: finding.result.cacheKey,
            abilityKey: `${finding.card.faceKey}:${evt.type}`,
            eventType: evt.type,
            oracleText: finding.card.oracleText,
            stateDiff: diff,
            provenance: entry.provenance,
          },
        });
      }
    }
  }

  // 6. State-Based Actions (CR 704) & Legal-Action Surface Audit on PriorityGranted
  if (entry.kind === 'EVENT' && entry.event?.type === EventType.PriorityGranted) {
    const sbaIssues = assertSbaQuiescence(state);
    for (const issue of sbaIssues) {
      oracle.violations.push({
        category: 'sba',
        checkName: 'sba',
        cardNameOrRule: 'CR 704 (State-Based Actions)',
        oracleClause: 'SBA quiescence before priority',
        summary: issue.message,
        seed,
        seq: entry.seq,
        turn: entry.turn,
        step: entry.step,
        expected: '0 pending SBAs',
        actual: issue.details,
      });
    }

    const priorityPid = state.priorityPlayerId;
    if (priorityPid !== null && state.pendingChoice === null && !state.gameOver) {
      const legalActions = getLegalActions(state, priorityPid);

      // 6a. Verify no illegal CAST_SPELL or illegal colorless any-color mana action is surfaced
      for (const legalEntry of legalActions) {
        const act = legalEntry.action;
        if (act.type === ActionType.ActivateManaAbility) {
          const srcObj = state.objects[act.sourceId];
          const srcEff = srcObj ? getEffectiveChars(srcObj) : undefined;
          const manaAb = srcEff?.abilities.find(
            (a) => a.id === act.abilityId && a.kind === AbilityKind.Mana,
          );
          if (
            manaAb &&
            manaAb.kind === AbilityKind.Mana &&
            manaAb.canProduceAnyColor &&
            !(manaAb.allowedManaTypes?.includes(ManaType.Colorless)) &&
            (act.chosenManaType === undefined || act.chosenManaType === ManaType.Colorless)
          ) {
            oracle.violations.push({
              category: 'contract',
              checkName: 'clause-contract',
              cardNameOrRule: `CR 106.1a / 106.1b (${srcEff?.name ?? act.sourceId} :: Illegal Colorless Legal Mana Action)`,
              oracleClause: manaAb.text.slice(0, 140),
              summary: `Legal action for "${srcEff?.name ?? act.sourceId}" offered missing/colorless mana choice (${String(act.chosenManaType ?? 'none')}) for any-color mana ability`,
              seed,
              seq: entry.seq,
              turn: entry.turn,
              step: entry.step,
              expected: 'explicit chosenManaType in {W, U, B, R, G}',
              actual: String(act.chosenManaType ?? 'undefined'),
            });
          }
        }
        if (act.type !== ActionType.CastSpell) continue;
        const spellObj = state.objects[act.objectId];
        const castViol = findActiveCastRestrictionViolation(state, act.playerId, spellObj);
        if (castViol) {
          const cardName = spellObj ? getEffectiveChars(spellObj).name : act.objectId;
          recordCastTimingViolation(act.playerId, cardName, castViol);
        }
      }

      // CR 508.1 / 509.1: During pending combat declarations (turn-based actions before priority),
      // getLegalActions intentionally returns only DeclareAttackers / DeclareBlockers, not spells/abilities.
      const pendingCombatDeclaration =
        (state.step === TurnStep.DeclareAttackers &&
          state.combat !== null &&
          !state.combat.attackersDeclared) ||
        (state.step === TurnStep.DeclareBlockers &&
          state.combat !== null &&
          state.combat.defendersPendingBlockDeclaration.length > 0);

      // 6b. Verify payable battlefield non-mana activated abilities (including on Lands) are surfaced
      if (!pendingCombatDeclaration) {
        for (const id of state.battlefield) {
          const perm = state.objects[id];
          if (!perm || perm.phasedOut) continue;
          const ctrl = perm.computed?.controllerId ?? perm.controllerId;
          if (ctrl !== priorityPid) continue;
          const eff = getEffectiveChars(perm);
          const clauses = parseCardClauses(perm.cardDefId, eff.oracleText, eff.name);
          for (const ab of clauses.battlefieldActivatedAbilities) {
            if (!isParsedActivatedAbilityCurrentlyPayable(state, priorityPid, perm, ab, oracle)) continue;
            const surfaced = legalActions.some(
              (le) => le.action.type === ActionType.ActivateAbility && le.action.sourceId === perm.id,
            );
            if (!surfaced) {
              const missKey = `BF::${perm.cardDefId}::${ab.rawLine}`;
              if (!oracle.reportedMissingAbilities.has(missKey)) {
                oracle.reportedMissingAbilities.add(missKey);
                oracle.violations.push({
                  category: 'contract',
                  checkName: 'clause-contract',
                  cardNameOrRule: `${eff.name} (MISSING_ACTIVATED_ABILITY :: COMPILER_GAP)`,
                  oracleClause: ab.rawLine.slice(0, 140),
                  summary: `Payable non-mana activated ability on "${eff.name}" was absent from legal actions`,
                  seed,
                  seq: entry.seq,
                  turn: entry.turn,
                  step: entry.step,
                  expected: `ACTIVATE_ABILITY for "${eff.name}" (${ab.rawLine.slice(0, 80)})`,
                  actual: 'missing from getLegalActions',
                });
              }
            }
          }
        }
      }

      // 6c. Verify payable hand-activated abilities (Channel / Discard-to-activate) are surfaced
      const priorityPlayer = state.players[priorityPid];
      if (!pendingCombatDeclaration && priorityPlayer && !priorityPlayer.hasLost) {
        for (const id of priorityPlayer.hand) {
          const card = state.objects[id];
          if (!card) continue;
          const eff = getEffectiveChars(card);
          const clauses = parseCardClauses(card.cardDefId, eff.oracleText, eff.name);
          for (const ab of clauses.handActivatedAbilities) {
            if (!isParsedActivatedAbilityCurrentlyPayable(state, priorityPid, card, ab, oracle)) continue;
            const surfaced = legalActions.some(
              (le) => le.action.type === ActionType.ActivateAbility && le.action.sourceId === card.id,
            );
            if (!surfaced) {
              const missKey = `HAND::${card.cardDefId}::${ab.rawLine}`;
              if (!oracle.reportedMissingAbilities.has(missKey)) {
                oracle.reportedMissingAbilities.add(missKey);
                oracle.violations.push({
                  category: 'contract',
                  checkName: 'clause-contract',
                  cardNameOrRule: `${eff.name} (MISSING_HAND_ACTIVATED_ABILITY :: COMPILER_GAP)`,
                  oracleClause: ab.rawLine.slice(0, 140),
                  summary: `Payable hand-activated ability on "${eff.name}" was absent from legal actions`,
                  seed,
                  seq: entry.seq,
                  turn: entry.turn,
                  step: entry.step,
                  expected: `ACTIVATE_ABILITY from HAND for "${eff.name}" (${ab.rawLine.slice(0, 80)})`,
                  actual: 'missing from getLegalActions',
                });
              }
            }
          }
        }
      }
    }
  }
}

export function auditWithRulesOracle(
  ledger: RulesAuditLedger,
  seed: number,
  options?: RulesOracleOptions,
): {
  readonly violations: readonly RulesOracleViolation[];
  readonly eventsAudited: number;
  readonly clausesEvaluated: number;
} {
  const oracle = createRulesOracleState();
  const entries = ledger.getEntries();
  let prevState: GameState | undefined;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const nextState = entry.stateSnapshot ?? prevState;
    evaluateStep(oracle, prevState, entry, nextState, entries, i, seed, options);
    if (entry.stateSnapshot) {
      prevState = entry.stateSnapshot;
    }
  }

  const rawCombined: RulesOracleViolation[] = [
    ...oracle.violations,
    ...oracle.triggerWatcher.violations.map((v) => ({
      ...v,
      category: 'triggers' as const,
      oracleClause: v.summary,
    })),
  ];

  // Enrich with 5W1H step provenance, local cached Comprehensive Rule snippet & official card rulings
  const entryBySeq = new Map<number, LedgerEntry>();
  for (const e of entries) {
    entryBySeq.set(e.seq, e);
  }
  const combined = rawCombined.map((v) => {
    const crMatch = /\b(\d{3}(?:\.\d+[a-z]?)?)\b/.exec(v.cardNameOrRule);
    const crSnippet = crMatch ? getComprehensiveRule(crMatch[1]!) : undefined;
    const cardName = v.cardNameOrRule.split(' (')[0]?.trim() ?? '';
    const cachedCard = cardName ? getOracleCard(cardName) : undefined;
    const rulings = cachedCard ? getRulings(cachedCard.oracle_id).slice(0, 2).map((r) => r.comment) : [];
    const matchedProvenance =
      v.details?.provenance !== undefined ? undefined : entryBySeq.get(v.seq)?.provenance;
    if (!crSnippet && rulings.length === 0 && !matchedProvenance) return v;
    return {
      ...v,
      details: {
        ...(v.details ?? {}),
        ...(matchedProvenance ? { provenance: matchedProvenance } : {}),
        ...(crSnippet ? { crSnippet: crSnippet.slice(0, 220) } : {}),
        ...(rulings.length > 0 ? { officialRulings: rulings } : {}),
      },
    };
  });

  return {
    violations: combined,
    eventsAudited: oracle.eventsAudited,
    clausesEvaluated: oracle.clausesEvaluated,
  };
}
