/**
 * Commander Tabletop Simulator — Deterministic MTG Rules Engine Types
 *
 * Source of Truth: SPEC_RULES_ENGINE.md
 * Architecture Boundary: Pure deterministic types. ZERO DOM, UI, or runtime I/O imports.
 * Serialization Invariant: All GameState fields MUST remain JSON-serializable
 * (no functions, Maps, Sets, Symbols, or Dates) to support deterministic replay
 * and failure seed dumps (`tests/sim/failures/seed-<N>.json`).
 */

// ============================================================================
// 1. Primitive Identifiers & Deterministic PRNG State
// ============================================================================

export type PlayerId = string;
/** Unique per game object instance; changes on zone transitions (Rule 400.7). */
export type ObjectId = string;
/** Stable identity of a physical card across zone changes (for Commander Tax & Commander Damage). */
export type CardInstanceKey = string;
/** Oracle/Scryfall card definition identifier. */
export type CardDefId = string;
export type StackItemId = string;
export type AbilityId = string;
export type EffectId = string;
export type EventId = string;
export type TriggerId = string;
export type ChoiceId = string;
/** Monotonic integer timestamp counter (Rule 613.7). */
export type Timestamp = number;

export interface RngState {
  readonly seed: number;
  readonly state: number;
  readonly calls: number;
}

// ============================================================================
// 2. Colors, Mana & Costs (Rule 105, 106, 601.2f)
// ============================================================================

export enum Color {
  White = 'W',
  Blue = 'U',
  Black = 'B',
  Red = 'R',
  Green = 'G',
}

export enum ManaType {
  White = 'W',
  Blue = 'U',
  Black = 'B',
  Red = 'R',
  Green = 'G',
  Colorless = 'C',
}

export interface RestrictedMana {
  readonly type: ManaType;
  readonly amount: number;
  readonly restrictionTag: string;
  readonly sourceId: ObjectId;
}

export interface ManaPool {
  readonly W: number;
  readonly U: number;
  readonly B: number;
  readonly R: number;
  readonly G: number;
  readonly C: number;
  readonly restricted?: readonly RestrictedMana[];
}

export interface ManaCost {
  readonly generic: number;
  readonly W: number;
  readonly U: number;
  readonly B: number;
  readonly R: number;
  readonly G: number;
  readonly C: number;
  /** Number of {X} symbols present in the cost. */
  readonly xCount: number;
  readonly hybrid?: readonly (readonly [ManaType, ManaType])[];
  readonly phyrexian?: readonly Color[];
  /** Original string representation (e.g., "{2}{U}{U}"). */
  readonly raw?: string;
}

export enum CostComponentKind {
  Mana = 'MANA',
  TapSource = 'TAP_SOURCE',
  UntapSource = 'UNTAP_SOURCE',
  Sacrifice = 'SACRIFICE',
  Discard = 'DISCARD',
  PayLife = 'PAY_LIFE',
  RemoveCounter = 'REMOVE_COUNTER',
  ExileCard = 'EXILE_CARD',
  Loyalty = 'LOYALTY',
  Exert = 'EXERT',
}

export interface CostComponent {
  readonly kind: CostComponentKind;
  readonly mana?: ManaCost;
  readonly amount?: number;
  readonly usesX?: boolean;
  readonly counterType?: CounterKey;
  readonly filter?: ObjectFilter;
  readonly targetObjectIds?: readonly ObjectId[];
  /** True for "Sacrifice ~" or "Discard ~" where the cost pays using the ability's own source object. */
  readonly selfOnly?: boolean;
}

export enum AlternativeCostKind {
  Flashback = 'FLASHBACK',
  Escape = 'ESCAPE',
  Overload = 'OVERLOAD',
  WithoutPayingManaCost = 'WITHOUT_PAYING_MANA_COST',
  Custom = 'CUSTOM',
}

export interface AlternativeCost {
  readonly kind: AlternativeCostKind;
  readonly manaCost: ManaCost;
  readonly additionalCosts?: readonly CostComponent[];
}

export enum CostModifierKind {
  Increase = 'INCREASE',
  Reduction = 'REDUCTION',
  /** Trinisphere-style floor applied last per Rule 601.2f. */
  MinimumTotal = 'MINIMUM_TOTAL',
}

export interface CostModifier {
  readonly id: EffectId;
  readonly sourceId: ObjectId;
  readonly kind: CostModifierKind;
  readonly manaDelta?: Partial<Record<ManaType | 'generic', number>>;
  readonly minimumManaValue?: number;
  readonly appliesToFilter?: ObjectFilter;
}

export interface CalculatedCost {
  readonly mana: ManaCost;
  readonly additionalCosts: readonly CostComponent[];
  readonly commanderTaxGeneric: number;
  readonly totalManaValue: number;
  readonly alternativeCostUsed?: AlternativeCostKind;
}

// ============================================================================
// 3. Zones & Visibility (Section 6, Rule 400)
// ============================================================================

export enum Zone {
  Library = 'LIBRARY',
  Hand = 'HAND',
  Battlefield = 'BATTLEFIELD',
  Graveyard = 'GRAVEYARD',
  Exile = 'EXILE',
  Command = 'COMMAND',
  Stack = 'STACK',
}

export enum ZoneVisibility {
  Hidden = 'HIDDEN',
  OwnerOnly = 'OWNER_ONLY',
  Public = 'PUBLIC',
  Restricted = 'RESTRICTED',
}

export interface ZoneMetadata {
  readonly zone: Zone;
  readonly ordered: boolean;
  readonly defaultVisibility: ZoneVisibility;
}

// ============================================================================
// 4. Card Types, Characteristics & CardObject (Rule 200, 400.7, 613)
// ============================================================================

export enum Supertype {
  Basic = 'BASIC',
  Legendary = 'LEGENDARY',
  Snow = 'SNOW',
  World = 'WORLD',
  Ongoing = 'ONGOING',
}

export enum CardType {
  Artifact = 'ARTIFACT',
  Battle = 'BATTLE',
  Creature = 'CREATURE',
  Enchantment = 'ENCHANTMENT',
  Instant = 'INSTANT',
  Kindred = 'KINDRED',
  Land = 'LAND',
  Planeswalker = 'PLANESWALKER',
  Sorcery = 'SORCERY',
}

export enum CounterType {
  PlusOnePlusOne = '+1/+1',
  MinusOneMinusOne = '-1/-1',
  Loyalty = 'LOYALTY',
  Exert = 'EXERT',
  Lore = 'LORE',
  Charge = 'CHARGE',
  Poison = 'POISON',
  Shield = 'SHIELD',
  Stun = 'STUN',
  Finality = 'FINALITY',
}

/** Supports built-in CounterType values as well as custom tabletop counter names. */
export type CounterKey = CounterType | (string & {});

export enum Keyword {
  Deathtouch = 'DEATHTOUCH',
  Defender = 'DEFENDER',
  DoubleStrike = 'DOUBLE_STRIKE',
  Enchant = 'ENCHANT',
  Equip = 'EQUIP',
  FirstStrike = 'FIRST_STRIKE',
  Flash = 'FLASH',
  Flying = 'FLYING',
  Haste = 'HASTE',
  Hexproof = 'HEXPROOF',
  Indestructible = 'INDESTRUCTIBLE',
  Lifelink = 'LIFELINK',
  Menace = 'MENACE',
  Protection = 'PROTECTION',
  Reach = 'REACH',
  Shroud = 'SHROUD',
  Trample = 'TRAMPLE',
  Vigilance = 'VIGILANCE',
  Ward = 'WARD',
  Phasing = 'PHASING',
  Flashback = 'FLASHBACK',
  Escape = 'ESCAPE',
  Overload = 'OVERLOAD',
  Partner = 'PARTNER',
  Background = 'BACKGROUND',
  ReadAhead = 'READ_AHEAD',
}

export interface ProtectionQuality {
  readonly colors?: readonly Color[];
  readonly cardTypes?: readonly CardType[];
  readonly subtypes?: readonly string[];
  readonly everything?: boolean;
}

export interface CardCharacteristics {
  readonly name: string;
  readonly manaCost: ManaCost | null;
  readonly manaValue: number;
  readonly colors: readonly Color[];
  readonly colorIdentity: readonly Color[];
  readonly supertypes: readonly Supertype[];
  readonly cardTypes: readonly CardType[];
  readonly subtypes: readonly string[];
  readonly oracleText: string;
  readonly abilities: readonly Ability[];
  readonly keywords: readonly Keyword[];
  readonly protections?: readonly ProtectionQuality[];
  readonly power: number | null;
  readonly toughness: number | null;
  readonly loyalty: number | null;
  readonly defense: number | null;
  readonly sagaFinalChapter?: number;
  readonly cantBlock?: boolean;
  readonly cantBeBlocked?: boolean;
  readonly mustAttackIfAble?: boolean;
  readonly cantBeCountered?: boolean;
  readonly compileCoverage?: 'FULL' | 'PARTIAL';
  readonly unparsedClauses?: readonly string[];
}

export interface LayerApplicationRecord {
  readonly effectId: EffectId;
  readonly sourceId: ObjectId;
  readonly layer: Layer;
  readonly timestamp: Timestamp;
  readonly summary: string;
}

export interface ComputedCharacteristics {
  /** Result after Layer 1a/1b (copiable values per Rule 613.2). */
  readonly copiable: CardCharacteristics;
  /** Final effective characteristics after Layers 1-7. */
  readonly effective: CardCharacteristics;
  /** Effective controller after Layer 2. */
  readonly controllerId: PlayerId;
  /** Audit trail for UI "Inspect Layer Breakdown" and unit test assertions. */
  readonly appliedEffects: readonly LayerApplicationRecord[];
}

export interface PlayableFromExileGrant {
  readonly controllerId: PlayerId;
  readonly expiresAtEndOfTurn?: boolean;
  readonly expiresOnTurn?: number;
  readonly alternativeCost?: AlternativeCost;
}

export interface CardObject {
  readonly id: ObjectId;
  readonly cardInstanceKey: CardInstanceKey;
  readonly cardDefId: CardDefId;
  readonly ownerId: PlayerId;
  readonly controllerId: PlayerId;
  readonly zone: Zone;
  /** Printed base characteristics (never mutated by continuous effects). */
  readonly base: CardCharacteristics;
  /** Optional back face for Double-Faced Cards (Rule 613.7g). */
  readonly backFace?: CardCharacteristics;
  readonly isTransformed: boolean;
  readonly isToken: boolean;
  readonly isEmblem: boolean;
  readonly isCommander: boolean;
  readonly tapped: boolean;
  readonly flipped: boolean;
  readonly faceDown: boolean;
  readonly phasedOut: boolean;
  readonly summoningSick: boolean;
  readonly damageMarked: number;
  /** Tracks Rule 704.5h lethal deathtouch damage independently of numeric damage. */
  readonly deathtouchDamageMarked: boolean;
  readonly counters: Readonly<Record<string, number>>;
  readonly attachedTo: ObjectId | null;
  readonly attachments: readonly ObjectId[];
  readonly linkedExileIds: readonly ObjectId[];
  readonly playableFromExile?: PlayableFromExileGrant;
  /** Explicit visibility overrides for hidden/owner-only zones or face-down exile. */
  readonly revealedTo: readonly PlayerId[] | 'ALL';
  /** Assigned on zone entry, attach, face-up/down, or transform (Rule 613.7). */
  readonly timestamp: Timestamp;
  readonly enteredBattlefieldTurn: number | null;
  /** CR 702.155b: Tracks turn and chosen chapter when a Saga entered with Read ahead. */
  readonly readAheadEnteredTurn?: number;
  readonly readAheadChapterChosen?: number;
  /** CR 606.3: Tracks the turn number on which a loyalty ability of this permanent was last activated. */
  readonly loyaltyActivatedTurn?: number;
  /** Tracks the turn number on which this permanent was last exerted (CR 701.43). */
  readonly exertedTurn?: number;
  /** Cached Layer 1-7 evaluation snapshot (recomputed on state evaluation). */
  readonly computed?: ComputedCharacteristics;
}

// ============================================================================
// 5. Filters, Targets & Structured Card Primitives (Section 1 & Rule 601)
// ============================================================================

export type ControllerRelation = 'SELF' | 'OPPONENT' | 'ANY';

export interface ObjectFilter {
  readonly objectIds?: readonly ObjectId[];
  readonly zones?: readonly Zone[];
  readonly cardTypes?: readonly CardType[];
  readonly excludeCardTypes?: readonly CardType[];
  readonly supertypes?: readonly Supertype[];
  readonly excludeSupertypes?: readonly Supertype[];
  readonly subtypes?: readonly string[];
  readonly excludeSubtypes?: readonly string[];
  readonly colors?: readonly Color[];
  readonly controllerRelation?: ControllerRelation;
  readonly controllerId?: PlayerId;
  readonly ownerId?: PlayerId;
  readonly isToken?: boolean;
  readonly isCommander?: boolean;
  readonly tapped?: boolean;
  readonly maxManaValue?: number;
  readonly minPower?: number;
  readonly maxPower?: number;
  readonly excludeSource?: boolean;
  readonly onlySource?: boolean;
  readonly controllerMinLife?: number;
  readonly attachedToSource?: boolean;
  readonly isAttacking?: boolean;
  readonly isBlocking?: boolean;
  readonly nameEquals?: string;
}

export type TargetRef =
  | { readonly kind: 'OBJECT'; readonly id: ObjectId }
  | { readonly kind: 'PLAYER'; readonly id: PlayerId }
  | { readonly kind: 'STACK_ITEM'; readonly id: StackItemId };

export interface TargetSpec {
  readonly id: string;
  readonly allowedKinds: readonly ('OBJECT' | 'PLAYER' | 'STACK_ITEM')[];
  readonly objectFilter?: ObjectFilter;
  readonly playerRelation?: ControllerRelation;
  readonly minTargets: number;
  readonly maxTargets: number;
}

export interface TargetDivision {
  readonly totalAmount: number;
  /** Maps target ID (ObjectId | PlayerId) to its allocated share (>= 1 per Rule 601.2d). */
  readonly allocations: Readonly<Record<string, number>>;
}

export interface ModeOption {
  readonly index: number;
  readonly label: string;
  readonly targetSpecs: readonly TargetSpec[];
  readonly effects: readonly EffectPrimitive[];
}

export enum EffectPrimitiveKind {
  Draw = 'DRAW',
  Discard = 'DISCARD',
  Mill = 'MILL',
  Scry = 'SCRY',
  Surveil = 'SURVEIL',
  DealDamage = 'DEAL_DAMAGE',
  GainLife = 'GAIN_LIFE',
  LoseLife = 'LOSE_LIFE',
  Destroy = 'DESTROY',
  Exile = 'EXILE',
  ReturnToHand = 'RETURN_TO_HAND',
  ChooseAndReturnToHand = 'CHOOSE_AND_RETURN_TO_HAND',
  ReturnExiledCard = 'RETURN_EXILED_CARD',
  LookAtTopPutOntoBattlefield = 'LOOK_AT_TOP_PUT_ONTO_BATTLEFIELD',
  PutOntoBattlefield = 'PUT_ONTO_BATTLEFIELD',
  MoveZone = 'MOVE_ZONE',
  Tap = 'TAP',
  Untap = 'UNTAP',
  AddCounter = 'ADD_COUNTER',
  RemoveCounter = 'REMOVE_COUNTER',
  CreateToken = 'CREATE_TOKEN',
  Amass = 'AMASS',
  AddMana = 'ADD_MANA',
  GainEnergy = 'GAIN_ENERGY',
  PayEnergyReflexive = 'PAY_ENERGY_REFLEXIVE',
  OptionalPayEnergy = 'OPTIONAL_PAY_ENERGY',
  SearchLibrary = 'SEARCH_LIBRARY',
  ShuffleLibrary = 'SHUFFLE_LIBRARY',
  CounterSpell = 'COUNTER_SPELL',
  ApplyContinuousEffect = 'APPLY_CONTINUOUS_EFFECT',
  ChangeControl = 'CHANGE_CONTROL',
  Attach = 'ATTACH',
  PhaseOut = 'PHASE_OUT',
  Transform = 'TRANSFORM',
  Regenerate = 'REGENERATE',
  RevealHand = 'REVEAL_HAND',
  SacrificeUnlessPay = 'SACRIFICE_UNLESS_PAY',
  ReflexiveTrigger = 'REFLEXIVE_TRIGGER',
  SacrificeKeepOnePerType = 'SACRIFICE_KEEP_ONE_PER_TYPE',
  NoOp = 'NO_OP',
}

export type EffectRecipient =
  | { readonly kind: 'CONTROLLER' }
  | { readonly kind: 'OWNER' }
  | { readonly kind: 'ACTIVE_PLAYER' }
  | { readonly kind: 'EACH_PLAYER' }
  | { readonly kind: 'EACH_OPPONENT' }
  | { readonly kind: 'TARGET'; readonly targetIndex: number }
  | { readonly kind: 'ALL_MATCHING'; readonly filter: ObjectFilter }
  | { readonly kind: 'SOURCE' };

export interface TokenTemplate {
  readonly count: number;
  readonly characteristics: CardCharacteristics;
  readonly tapped?: boolean;
  readonly attacking?: boolean;
}

export type EffectPrimitive =
  | {
      readonly kind: EffectPrimitiveKind.Draw;
      readonly recipient: EffectRecipient;
      readonly count: number;
    }
  | {
      readonly kind: EffectPrimitiveKind.Discard;
      readonly recipient: EffectRecipient;
      readonly count: number;
      readonly random?: boolean;
    }
  | {
      readonly kind: EffectPrimitiveKind.Mill;
      readonly recipient: EffectRecipient;
      readonly count: number;
    }
  | {       readonly kind: EffectPrimitiveKind.Amass;       readonly armySubtype: string;       readonly count: number;     }
  | {
      readonly kind: EffectPrimitiveKind.Scry | EffectPrimitiveKind.Surveil;
      readonly recipient: EffectRecipient;
      readonly count: number;
    }
  | {
      readonly kind: EffectPrimitiveKind.DealDamage;
      readonly recipient: EffectRecipient;
      readonly amount: number;
      readonly amountFromObjectCount?: ObjectFilter;
      readonly useXValue?: boolean;
      readonly divided?: boolean;
      readonly isCombatDamage?: boolean;
    }
  | {
      readonly kind: EffectPrimitiveKind.GainLife | EffectPrimitiveKind.LoseLife;
      readonly recipient: EffectRecipient;
      readonly amount: number;
      readonly useXValue?: boolean;
    }
  | {
      readonly kind: EffectPrimitiveKind.Exile;
      readonly recipient: EffectRecipient;
      readonly faceDown?: boolean;
      readonly returnAtNextEndStep?: boolean;
      readonly putCounterOnSourceIfOwnReturn?: boolean;
      readonly returnTransformedUnderControl?: boolean;
      readonly returnUnderOwnerControl?: boolean;
    }
  | {
      readonly kind: EffectPrimitiveKind.ReturnExiledCard;
      readonly exiledObjectId: ObjectId;
      readonly ownerId: PlayerId;
      readonly putCounterOnSourceIfOwnReturn?: boolean;
    }
  | {
      readonly kind: EffectPrimitiveKind.LookAtTopPutOntoBattlefield;
      readonly count: number;
      readonly filter: ObjectFilter;
      readonly tapped?: boolean;
      readonly attacking?: boolean;
      readonly grantKeywordsUntilEndOfTurn?: readonly Keyword[];
      readonly restDestination?: 'BOTTOM' | 'BOTTOM_RANDOM';
    }
  | {
      readonly kind:
        | EffectPrimitiveKind.Destroy
        | EffectPrimitiveKind.ReturnToHand
        | EffectPrimitiveKind.Tap
        | EffectPrimitiveKind.Untap
        | EffectPrimitiveKind.PhaseOut
        | EffectPrimitiveKind.Transform
        | EffectPrimitiveKind.Regenerate
        | EffectPrimitiveKind.RevealHand
        | EffectPrimitiveKind.CounterSpell;
      readonly recipient: EffectRecipient;
      readonly faceDown?: boolean;
      readonly cantRegenerate?: boolean;
    }
  | {
      readonly kind: EffectPrimitiveKind.PutOntoBattlefield;
      readonly recipient: EffectRecipient;
      readonly tapped?: boolean;
      readonly underControllerOfSource?: boolean;
    }
  | {
      readonly kind: EffectPrimitiveKind.ChooseAndReturnToHand;
      readonly sourceName: string;
      readonly filter: ObjectFilter;
    }
  | {
      readonly kind: EffectPrimitiveKind.MoveZone;
      readonly recipient: EffectRecipient;
      readonly destination: Zone;
      readonly position?: 'TOP' | 'BOTTOM';
    }
  | {
      readonly kind: EffectPrimitiveKind.AddCounter | EffectPrimitiveKind.RemoveCounter;
      readonly recipient: EffectRecipient;
      readonly counterType: CounterKey;
      readonly amount: number;
    }
  | {
      readonly kind: EffectPrimitiveKind.CreateToken;
      readonly recipient: EffectRecipient;
      readonly token: TokenTemplate;
      readonly copySource?: {
        readonly targetFilter?: ObjectFilter;
        readonly excludeSelf?: boolean;
        readonly removeLegendary?: boolean;
        readonly extraKeywords?: readonly Keyword[];
        readonly exileAtEndStep?: boolean;
        readonly sacrificeAtEndStep?: boolean;
      };
    }
  | {
      readonly kind: EffectPrimitiveKind.AddMana;
      readonly recipient: EffectRecipient;
      readonly mana: Partial<Record<ManaType, number>>;
    }
  | {
      readonly kind: EffectPrimitiveKind.GainEnergy;
      readonly recipient: EffectRecipient;
      readonly amount: number;
    }
  | {
      readonly kind: EffectPrimitiveKind.PayEnergyReflexive;
      readonly energyCost: number;
      readonly optional: boolean;
      readonly reflexiveName: string;
      readonly reflexiveTargetSpecs: readonly TargetSpec[];
      readonly reflexiveEffects: readonly EffectPrimitive[];
    }
  | {
      readonly kind: EffectPrimitiveKind.OptionalPayEnergy;
      readonly sourceName: string;
      readonly maxAmount?: number;
      readonly variableEffects: readonly EffectPrimitive[];
    }
  | {
      readonly kind: EffectPrimitiveKind.SearchLibrary;
      readonly recipient: EffectRecipient;
      readonly filter?: ObjectFilter;
      readonly maxSelect: number;
      readonly destination: Zone;
      readonly destinationPosition?: 'TOP' | 'BOTTOM';
      readonly tapped?: boolean;
      readonly revealIfFiltered: boolean;
    }
  | {
      readonly kind: EffectPrimitiveKind.ShuffleLibrary;
      readonly recipient: EffectRecipient;
    }
  | {
      readonly kind: EffectPrimitiveKind.ApplyContinuousEffect;
      readonly effectTemplate: Omit<ContinuousEffect, 'id' | 'sourceId' | 'controllerId' | 'timestamp'>;
    }
  | {
      readonly kind: EffectPrimitiveKind.ChangeControl;
      readonly recipient: EffectRecipient;
      readonly newController: 'SOURCE_CONTROLLER';
      readonly duration: EffectDuration;
    }
  | {
      readonly kind: EffectPrimitiveKind.Attach;
      readonly attachmentRecipient: EffectRecipient;
      readonly targetRecipient: EffectRecipient;
    }
  | {
      readonly kind: EffectPrimitiveKind.SacrificeUnlessPay;
      readonly recipient: EffectRecipient;
      readonly manaCost: ManaCost;
    }
  | {
      readonly kind: EffectPrimitiveKind.ReflexiveTrigger;
      readonly condition?: InterveningIfCondition;
      readonly reflexiveName: string;
      readonly reflexiveTargetSpecs: readonly TargetSpec[];
      readonly reflexiveEffects: readonly EffectPrimitive[];
      readonly oracleText?: string;
    }
  | {
      readonly kind: EffectPrimitiveKind.SacrificeKeepOnePerType;
      readonly recipient: EffectRecipient;
      readonly cardTypes: readonly CardType[];
      readonly excludeCardTypes?: readonly CardType[];
    }
  | {
      readonly kind: EffectPrimitiveKind.NoOp;
      readonly note?: string;
    };

// ============================================================================
// 6. Abilities, Triggers & Replacement Effects (Rule 602, 603, 604, 614)
// ============================================================================

export enum AbilityKind {
  Static = 'STATIC',
  Activated = 'ACTIVATED',
  Triggered = 'TRIGGERED',
  Mana = 'MANA',
  Spell = 'SPELL',
  Keyword = 'KEYWORD',
}

export enum ActivationTiming {
  Anytime = 'ANYTIME',
  SorcerySpeed = 'SORCERY_SPEED',
}

export interface TriggerEventCondition {
  readonly eventType: EventType;
  readonly step?: TurnStep;
  readonly sourceFilter?: ObjectFilter;
  readonly attackerFilter?: ObjectFilter;
  readonly triggerOnSelfOnly?: boolean;
  readonly controllerRelation?: ControllerRelation;
  readonly counterType?: CounterKey;
  readonly sagaChapter?: number;
  /** Optional Rule 603.4 intervening-if predicate evaluated at trigger & resolution. */
  readonly interveningIf?: InterveningIfCondition;
}

export type InterveningIfCondition =
  | { readonly kind: 'CONTROLLER_LIFE_AT_LEAST'; readonly amount: number }
  | { readonly kind: 'CONTROLLER_CONTROLS_MIN_OBJECTS'; readonly filter: ObjectFilter; readonly count: number }
  | { readonly kind: 'CONTROLLER_CONTROLS_MIN_DISTINCT_NAMES'; readonly filter: ObjectFilter; readonly count: number }
  | { readonly kind: 'OBJECT_HAS_COUNTER'; readonly counterType: CounterKey; readonly minCount: number }
  | { readonly kind: 'IS_ACTIVE_PLAYER' }
  | { readonly kind: 'CONTROLLER_GAINED_LIFE_THIS_TURN' }
  | { readonly kind: 'TRIGGERING_OBJECT_HAS_SUBTYPE'; readonly subtype: string }
  | { readonly kind: 'TRIGGERING_OBJECT_FROM_ZONE'; readonly fromZone: Zone };

export interface BaseAbility {
  readonly id: AbilityId;
  readonly kind: AbilityKind;
  readonly text: string;
  readonly activeZones?: readonly Zone[];
  /** Explicit timestamp when granted by a Layer 6 effect (Rule 613.7a). */
  readonly grantedAtTimestamp?: Timestamp;
}

export enum CastRestrictionKind {
  OpponentsCantCastDuringYourTurn = 'OPPONENTS_CANT_CAST_DURING_YOUR_TURN',
  OpponentsOnlySorcerySpeed = 'OPPONENTS_ONLY_SORCERY_SPEED',
  PlayersCantCastDuringCombat = 'PLAYERS_CANT_CAST_DURING_COMBAT',
  PlayersCantCastSpells = 'PLAYERS_CANT_CAST_SPELLS',
}

export interface CastRestriction {
  readonly kind: CastRestrictionKind;
  readonly text?: string;
}

export interface StaticAbility extends BaseAbility {
  readonly kind: AbilityKind.Static;
  readonly continuousEffects?: readonly Omit<ContinuousEffect, 'id' | 'sourceId' | 'controllerId' | 'timestamp'>[];
  readonly replacementEffects?: readonly Omit<ReplacementEffect, 'id' | 'sourceId' | 'controllerId' | 'timestamp'>[];
  readonly costModifiers?: readonly Omit<CostModifier, 'id' | 'sourceId'>[];
  readonly castRestrictions?: readonly CastRestriction[];
}

export interface ActivatedAbility extends BaseAbility {
  readonly kind: AbilityKind.Activated;
  readonly costs: readonly CostComponent[];
  readonly timing: ActivationTiming;
  readonly targetSpecs: readonly TargetSpec[];
  readonly modes?: readonly ModeOption[];
  readonly minModes?: number;
  readonly maxModes?: number;
  readonly effects: readonly EffectPrimitive[];
  readonly isLoyaltyAbility?: boolean;
  readonly maxActivationsPerTurn?: number;
}

export interface ManaSpendRestriction {
  /** Human-readable restriction label (e.g. "Can't cast nonartifact spells", "Creature spells only"). */
  readonly label: string;
  /** Whether this mana may be spent to cast spells (default true). */
  readonly allowSpells?: boolean;
  /** Whether this mana may be spent to activate abilities (default true unless "only to cast ..."). */
  readonly allowAbilities?: boolean;
  /** Whether this mana may be spent on non-cast/non-activation costs such as Ward, taxes, or trigger payments. */
  readonly allowOtherCosts?: boolean;
  /** If true, this mana cannot pay generic mana costs (e.g. Jegantha, the Wellspring). */
  readonly cantPayGeneric?: boolean;
  /** If set, spells cast with this mana must have at least one of these CardTypes. */
  readonly allowedSpellCardTypes?: readonly CardType[];
  /** If set, spells cast with this mana must have at least one of these Supertypes (e.g. Legendary). */
  readonly allowedSpellSupertypes?: readonly Supertype[];
  /** If set, spells cast with this mana must have at least one of these Subtypes (e.g. Eldrazi, Dragon). */
  readonly allowedSpellSubtypes?: readonly string[];
  /** If true, spell must be multicolored (2+ colors). */
  readonly requireMulticoloredSpell?: boolean;
  /** If true, spell must be colorless (0 colors). */
  readonly requireColorlessSpell?: boolean;
  /** If true, spell must be historic (Artifact, Legendary, or Saga). */
  readonly requireHistoricSpell?: boolean;
  /** If true, spell must be the player's commander (e.g. Jeweled Lotus). */
  readonly requireCommanderSpell?: boolean;
  /**
   * Negative spell filter (CR 106.6, e.g. Powerstone: "This mana can't be spent to cast a nonartifact spell").
   * Forbids casting a spell that lacks this CardType while keeping abilities & other costs allowed.
   */
  readonly forbidSpellWithoutCardType?: CardType;
  /** When `allowAbilities` is true, optional card-type filter on the ability source (e.g. "of artifacts"). */
  readonly allowedAbilitySourceCardTypes?: readonly CardType[];
  /** When `allowAbilities` is true, optional subtype filter on the ability source (e.g. "of Eldrazi"). */
  readonly allowedAbilitySourceSubtypes?: readonly string[];
  /** When `allowAbilities` is true, require colorless ability source (e.g. Eldrazi Temple). */
  readonly requireColorlessAbilitySource?: boolean;
  /** Rider granted to spells paid with this mana (e.g. Cavern of Souls / Delighted Halfling). */
  readonly cantBeCountered?: boolean;
}

export interface RestrictedManaUnit {
  readonly type: ManaType;
  readonly sourceName: string;
  readonly restriction: ManaSpendRestriction;
}

export type ManaSpendContext =
  | {
      readonly kind: 'CAST_SPELL';
      readonly cardTypes: readonly CardType[];
      readonly supertypes: readonly Supertype[];
      readonly subtypes: readonly string[];
      readonly colors: readonly Color[];
      readonly isCommander: boolean;
    }
  | {
      readonly kind: 'ACTIVATE_ABILITY';
      readonly sourceCardTypes: readonly CardType[];
      readonly sourceSubtypes: readonly string[];
      readonly sourceColors: readonly Color[];
    }
  | {
      readonly kind: 'COST_PAYMENT';
    };

export interface ManaAbility extends BaseAbility {
  readonly kind: AbilityKind.Mana;
  readonly costs: readonly CostComponent[];
  readonly produces: Partial<Record<ManaType, number>>;
  /** Mana abilities do not use the stack (Rule 605.3). */
  readonly canProduceAnyColor?: boolean;
  /** Number of mana produced when choosing a color (e.g. 3 for Black Lotus / Gilded Lotus). Defaults to 1. */
  readonly anyColorAmount?: number;
  /**
   * Explicit allowed mana types when the ability requires a choice.
   * When `canProduceAnyColor` is true and this is omitted, defaults strictly to W/U/B/R/G (CR 106.1a/b: colorless is NOT a color).
   * Colorless (C) is only valid when explicitly included here (e.g., "mana of any type" or "Add {C} or {W}").
   */
  readonly allowedManaTypes?: readonly ManaType[];
  /** Restricts any-color choices to the controller's commander color identity (CR 106.7, e.g. Command Tower / Arcane Signet). */
  readonly restrictToCommanderIdentity?: boolean;
  /** CR 106.6: Spending restriction parsed from Oracle text (e.g. Powerstone, Mishra's Workshop, Jeweled Lotus). */
  readonly manaRestriction?: ManaSpendRestriction;
}

export interface TriggeredAbility extends BaseAbility {
  readonly kind: AbilityKind.Triggered;
  readonly condition: TriggerEventCondition;
  readonly targetSpecs: readonly TargetSpec[];
  readonly modes?: readonly ModeOption[];
  readonly minModes?: number;
  readonly maxModes?: number;
  readonly effects: readonly EffectPrimitive[];
  readonly optional?: boolean;
}

export interface SpellAbility extends BaseAbility {
  readonly kind: AbilityKind.Spell;
  readonly targetSpecs: readonly TargetSpec[];
  readonly modes?: readonly ModeOption[];
  readonly minModes?: number;
  readonly maxModes?: number;
  readonly effects: readonly EffectPrimitive[];
  readonly alternativeCosts?: readonly AlternativeCost[];
  readonly additionalCosts?: readonly CostComponent[];
  readonly kickerCost?: readonly CostComponent[];
  readonly kickedEffects?: readonly EffectPrimitive[];
  readonly kickedReplacesBase?: boolean;
}

export interface KeywordAbility extends BaseAbility {
  readonly kind: AbilityKind.Keyword;
  readonly keyword: Keyword;
  readonly parameter?: string | number;
}

export type Ability =
  | StaticAbility
  | ActivatedAbility
  | ManaAbility
  | TriggeredAbility
  | SpellAbility
  | KeywordAbility;

/** Pending triggered ability waiting in the queue prior to APNAP stack placement (Rule 603). */
export interface Trigger {
  readonly id: TriggerId;
  readonly abilityId: AbilityId;
  readonly sourceId: ObjectId;
  readonly sourceName: string;
  readonly sourceZone: Zone;
  readonly controllerId: PlayerId;
  readonly triggerEventId: EventId;
  readonly condition: TriggerEventCondition;
  readonly targetSpecs: readonly TargetSpec[];
  readonly modes?: readonly ModeOption[];
  readonly minModes?: number;
  readonly maxModes?: number;
  readonly effects: readonly EffectPrimitive[];
  readonly optional?: boolean;
  readonly oracleText?: string;
  /** True for Untap step triggers queued until Upkeep (Rule 502.4). */
  readonly delayedUntilUpkeep?: boolean;
  readonly createdAtTimestamp: Timestamp;
}

/** One-shot delayed triggered ability created by a resolving spell or ability (Rule 603.7). */
export interface DelayedTrigger {
  readonly id: TriggerId;
  readonly sourceId: ObjectId;
  readonly sourceName: string;
  readonly controllerId: PlayerId;
  readonly triggerStep: TurnStep;
  readonly controllerRelation?: 'SELF' | 'OPPONENT' | 'ANY';
  readonly effects: readonly EffectPrimitive[];
  readonly oracleText?: string;
  readonly createdAtTimestamp: Timestamp;
}

export enum ReplacementKind {
  SelfReplacement = 'SELF_REPLACEMENT',
  Replace = 'REPLACE',
  Prevent = 'PREVENT',
}

export enum ReplacementActionKind {
  RedirectToCommandZone = 'REDIRECT_TO_COMMAND_ZONE',
  RedirectZone = 'REDIRECT_ZONE',
  EnterTapped = 'ENTER_TAPPED',
  EnterWithCounters = 'ENTER_WITH_COUNTERS',
  EnterOrDiscardToEnter = 'ENTER_OR_DISCARD_TO_ENTER',
  MultiplyCounters = 'MULTIPLY_COUNTERS',
  MultiplyTokens = 'MULTIPLY_TOKENS',
  ModifyDamage = 'MODIFY_DAMAGE',
  DamageAsMinusCounters = 'DAMAGE_AS_MINUS_COUNTERS',
  PreventDamage = 'PREVENT_DAMAGE',
  SkipEvent = 'SKIP_EVENT',
  ScryToDraw = 'SCRY_TO_DRAW',
}

export interface ReplacementEffect {
  readonly id: EffectId;
  readonly sourceId: ObjectId | 'GAME_RULE';
  readonly controllerId: PlayerId;
  readonly appliesToEvent: EventType;
  readonly kind: ReplacementKind;
  readonly filter?: ObjectFilter;
  readonly fromZone?: Zone;
  readonly toZones?: readonly Zone[];
  readonly action: ReplacementActionKind;
  readonly destinationZone?: Zone;
  readonly counterType?: CounterKey;
  readonly amount?: number;
  readonly useXValue?: boolean;
  readonly additiveDelta?: number;
  readonly multiplier?: number;
  readonly noncombatOnly?: boolean;
  readonly optional: boolean;
  readonly duration: EffectDuration;
  readonly timestamp: Timestamp;
}

// ============================================================================
// 7. Continuous Effects & Layers 1-7 (Rule 613)
// ============================================================================

export enum Layer {
  L1a_Copy = '1a',
  L1b_FaceDown = '1b',
  L2_Control = '2',
  L3_Text = '3',
  L4_Type = '4',
  L5_Color = '5',
  L6_Ability = '6',
  L7a_CDA = '7a',
  L7b_SetPT = '7b',
  L7c_ModifyPT = '7c',
  L7d_SwitchPT = '7d',
}

export enum EffectDuration {
  WhileOnBattlefield = 'WHILE_ON_BATTLEFIELD',
  UntilEndOfTurn = 'UNTIL_END_OF_TURN',
  UntilEndOfCombat = 'UNTIL_END_OF_COMBAT',
  UntilNextTurn = 'UNTIL_NEXT_TURN',
  AsLongAsAttached = 'AS_LONG_AS_ATTACHED',
  Permanent = 'PERMANENT',
}

export type ContinuousEffectOperation =
  | { readonly layer: Layer.L1a_Copy; readonly copySourceId: ObjectId; readonly copyOverrides?: Partial<CardCharacteristics> }
  | { readonly layer: Layer.L1b_FaceDown; readonly power: number; readonly toughness: number }
  | { readonly layer: Layer.L2_Control; readonly newControllerId: PlayerId }
  | { readonly layer: Layer.L3_Text; readonly replaceFrom: string; readonly replaceTo: string }
  | {
      readonly layer: Layer.L4_Type;
      readonly addCardTypes?: readonly CardType[];
      readonly removeCardTypes?: readonly CardType[];
      readonly setCardTypes?: readonly CardType[];
      readonly addSupertypes?: readonly Supertype[];
      readonly removeSupertypes?: readonly Supertype[];
      readonly addSubtypes?: readonly string[];
      readonly removeSubtypes?: readonly string[];
      readonly setSubtypes?: readonly string[];
      /** Rule 305.7: setting a basic land type (e.g. Blood Moon -> Mountain) removes existing land abilities & subtypes. */
      readonly isBasicLandTypeOverride?: boolean;
    }
  | {
      readonly layer: Layer.L5_Color;
      readonly addColors?: readonly Color[];
      readonly removeColors?: readonly Color[];
      readonly setColors?: readonly Color[];
    }
  | {
      readonly layer: Layer.L6_Ability;
      readonly addKeywords?: readonly Keyword[];
      readonly removeKeywords?: readonly Keyword[];
      readonly addAbilities?: readonly Ability[];
      readonly removeAllAbilities?: boolean;
    }
  | {
      readonly layer: Layer.L7a_CDA;
      readonly cdaRule: 'COUNT_CARD_TYPES_IN_GRAVEYARDS' | 'COUNT_LANDS_CONTROLLED' | 'COUNT_CARDS_IN_HAND' | 'FIXED_CDA';
      readonly powerOffset?: number;
      readonly toughnessOffset?: number;
    }
  | { readonly layer: Layer.L7b_SetPT; readonly power: number; readonly toughness: number }
  | { readonly layer: Layer.L7c_ModifyPT; readonly powerDelta: number; readonly toughnessDelta: number }
  | { readonly layer: Layer.L7d_SwitchPT };

export interface ContinuousEffect {
  readonly id: EffectId;
  readonly sourceId: ObjectId;
  readonly controllerId: PlayerId;
  readonly layer: Layer;
  readonly timestamp: Timestamp;
  readonly duration: EffectDuration;
  readonly expiresOnTurn?: number;
  readonly expiresForPlayerId?: PlayerId;
  readonly isCDA?: boolean;
  /** Optional ID of the Layer 6/static ability that produced this effect (Rule 613.6). */
  readonly sourceAbilityId?: AbilityId;
  readonly filter: ObjectFilter;
  readonly operation: ContinuousEffectOperation;
}

// ============================================================================
// 8. Stack & Casting Pipeline (Rule 405, 601, 608)
// ============================================================================

export enum StackItemKind {
  Spell = 'SPELL',
  ActivatedAbility = 'ACTIVATED_ABILITY',
  TriggeredAbility = 'TRIGGERED_ABILITY',
}

export interface StackItem {
  readonly id: StackItemId;
  readonly kind: StackItemKind;
  readonly sourceId: ObjectId;
  readonly sourceName?: string;
  readonly sourceCardDefId?: CardDefId;
  readonly activatedFromZone?: Zone;
  readonly abilityId?: AbilityId;
  readonly controllerId: PlayerId;
  readonly ownerId: PlayerId;
  readonly name: string;
  readonly chosenModes: readonly number[];
  readonly xValue: number;
  readonly targets: readonly TargetRef[];
  readonly targetSpecs: readonly TargetSpec[];
  readonly divisions?: readonly TargetDivision[];
  readonly effects: readonly EffectPrimitive[];
  readonly oracleText?: string;
  readonly paidCost?: CalculatedCost;
  readonly wasKicked?: boolean;
  readonly readAheadChapter?: number;
  /** True when spell cannot be countered due to restricted mana rider (e.g. Cavern of Souls / Delighted Halfling). */
  readonly cantBeCountered?: boolean;
  readonly isCopy: boolean;
  readonly castFromZone?: Zone;
  readonly interveningIf?: InterveningIfCondition;
  readonly timestamp: Timestamp;
}

export enum CastingStep {
  Announce = 'ANNOUNCE',
  ChooseModes = 'CHOOSE_MODES',
  ChooseTargets = 'CHOOSE_TARGETS',
  Divide = 'DIVIDE',
  CalculateCost = 'CALCULATE_COST',
  ActivateMana = 'ACTIVATE_MANA',
  PayCosts = 'PAY_COSTS',
}

export interface PendingCastState {
  readonly playerId: PlayerId;
  readonly objectId: ObjectId;
  readonly fromZone: Zone;
  readonly step: CastingStep;
  readonly chosenModes: readonly number[];
  readonly xValue: number;
  readonly alternativeCost?: AlternativeCostKind;
  readonly targets: readonly TargetRef[];
  readonly divisions?: readonly TargetDivision[];
  readonly calculatedCost?: CalculatedCost;
}

// ============================================================================
// 9. Turn Structure, Phases, Steps & Combat (Section 3, Rule 500-514)
// ============================================================================

export enum TurnPhase {
  Beginning = 'BEGINNING',
  PrecombatMain = 'PRECOMBAT_MAIN',
  Combat = 'COMBAT',
  PostcombatMain = 'POSTCOMBAT_MAIN',
  Ending = 'ENDING',
}

export enum TurnStep {
  Untap = 'UNTAP',
  Upkeep = 'UPKEEP',
  Draw = 'DRAW',
  Main1 = 'MAIN_1',
  BeginningOfCombat = 'BEGINNING_OF_COMBAT',
  DeclareAttackers = 'DECLARE_ATTACKERS',
  DeclareBlockers = 'DECLARE_BLOCKERS',
  FirstStrikeDamage = 'FIRST_STRIKE_DAMAGE',
  CombatDamage = 'COMBAT_DAMAGE',
  EndOfCombat = 'END_OF_COMBAT',
  Main2 = 'MAIN_2',
  EndStep = 'END_STEP',
  Cleanup = 'CLEANUP',
}

export type CombatDefender =
  | { readonly kind: 'PLAYER'; readonly id: PlayerId }
  | { readonly kind: 'PLANESWALKER'; readonly id: ObjectId }
  | { readonly kind: 'BATTLE'; readonly id: ObjectId };

export interface AttackerDeclaration {
  readonly attackerId: ObjectId;
  readonly controllerId: PlayerId;
  readonly defender: CombatDefender;
  readonly blockedBy: readonly ObjectId[];
  /** Ordered by attacking player when blocked by 2+ creatures (Rule 509.2). */
  readonly damageAssignmentOrder: readonly ObjectId[];
  readonly hasDealtFirstStrikeDamage: boolean;
  readonly hasDealtRegularDamage: boolean;
}

export interface BlockerDeclaration {
  readonly blockerId: ObjectId;
  readonly controllerId: PlayerId;
  readonly blockingAttackerIds: readonly ObjectId[];
  /** Ordered by blocking player when blocking 2+ attackers (Rule 509.3). */
  readonly damageAssignmentOrder: readonly ObjectId[];
  readonly hasDealtFirstStrikeDamage: boolean;
  readonly hasDealtRegularDamage: boolean;
}

export interface DamageAssignment {
  readonly sourceId: ObjectId;
  readonly target: CombatDefender | { readonly kind: 'CREATURE'; readonly id: ObjectId };
  readonly amount: number;
  readonly isFirstStrike: boolean;
}

export interface CombatState {
  readonly attackersDeclared: boolean;
  readonly blockersDeclaredBy: readonly PlayerId[];
  readonly defendersPendingBlockDeclaration: readonly PlayerId[];
  readonly attackers: readonly AttackerDeclaration[];
  readonly blockers: readonly BlockerDeclaration[];
  readonly firstStrikeStepNeeded: boolean;
  readonly damageAssignments: readonly DamageAssignment[];
}

// ============================================================================
// 10. State-Based Actions (Rule 704 & Commander 903.9-903.10)
// ============================================================================

export enum SbaType {
  ZeroOrLessLife = 'ZERO_OR_LESS_LIFE',
  EmptyLibraryDraw = 'EMPTY_LIBRARY_DRAW',
  TenPoisonCounters = 'TEN_POISON_COUNTERS',
  TokenLeftBattlefield = 'TOKEN_LEFT_BATTLEFIELD',
  CopyLeftStackOrBattlefield = 'COPY_LEFT_STACK_OR_BATTLEFIELD',
  ZeroOrLessToughness = 'ZERO_OR_LESS_TOUGHNESS',
  LethalDamage = 'LETHAL_DAMAGE',
  DeathtouchDamage = 'DEATHTOUCH_DAMAGE',
  PlaneswalkerZeroLoyalty = 'PLANESWALKER_ZERO_LOYALTY',
  LegendRule = 'LEGEND_RULE',
  WorldRule = 'WORLD_RULE',
  IllegalAura = 'ILLEGAL_AURA',
  IllegalEquipmentOrFortification = 'ILLEGAL_EQUIPMENT_OR_FORTIFICATION',
  PlusMinusCounterAnnihilation = 'PLUS_MINUS_COUNTER_ANNIHILATION',
  SagaFinalChapter = 'SAGA_FINAL_CHAPTER',
  CommanderCombatDamage = 'COMMANDER_COMBAT_DAMAGE',
  CommanderZoneChange = 'COMMANDER_ZONE_CHANGE',
}

export interface SbaApplication {
  readonly type: SbaType;
  readonly affectedPlayerIds?: readonly PlayerId[];
  readonly affectedObjectIds?: readonly ObjectId[];
  readonly summary: string;
}

// ============================================================================
// 11. Pending Player Choices (Pure State-Machine Suspension Points)
// ============================================================================

export enum PendingChoiceKind {
  OrderTriggers = 'ORDER_TRIGGERS',
  ChooseReplacement = 'CHOOSE_REPLACEMENT',
  DiscardToHandSize = 'DISCARD_TO_HAND_SIZE',
  SearchLibrary = 'SEARCH_LIBRARY',
  OrderBlockers = 'ORDER_BLOCKERS',
  AssignCombatDamage = 'ASSIGN_COMBAT_DAMAGE',
  ScryOrSurveil = 'SCRY_OR_SURVEIL',
  ChooseLegendToKeep = 'CHOOSE_LEGEND_TO_KEEP',
  OptionalPayment = 'OPTIONAL_PAYMENT',
  ChoosePermanentToBounce = 'CHOOSE_PERMANENT_TO_BOUNCE',
}

export type PendingChoice =
  | {
      readonly id: ChoiceId;
      readonly kind: PendingChoiceKind.OrderTriggers;
      readonly playerId: PlayerId;
      readonly triggerIds: readonly TriggerId[];
    }
  | {
      readonly id: ChoiceId;
      readonly kind: PendingChoiceKind.ChooseReplacement;
      readonly playerId: PlayerId;
      readonly eventType: EventType;
      readonly affectedObjectId?: ObjectId;
      readonly candidateEffectIds: readonly EffectId[];
      readonly allowDecline: boolean;
      readonly originalDestination?: Zone;
    }
  | {
      readonly id: ChoiceId;
      readonly kind: PendingChoiceKind.DiscardToHandSize;
      readonly playerId: PlayerId;
      readonly countToDiscard: number;
    }
  | {
      readonly id: ChoiceId;
      readonly kind: PendingChoiceKind.SearchLibrary;
      readonly playerId: PlayerId;
      readonly targetLibraryOwnerId: PlayerId;
      readonly filter?: ObjectFilter;
      readonly maxSelect: number;
      readonly destination: Zone;
      readonly destinationPosition?: 'TOP' | 'BOTTOM';
      readonly tapped?: boolean;
      readonly revealIfFiltered: boolean;
    }
  | {
      readonly id: ChoiceId;
      readonly kind: PendingChoiceKind.OrderBlockers;
      readonly playerId: PlayerId;
      readonly attackerId: ObjectId;
      readonly blockerIds: readonly ObjectId[];
    }
  | {
      readonly id: ChoiceId;
      readonly kind: PendingChoiceKind.AssignCombatDamage;
      readonly playerId: PlayerId;
      readonly isFirstStrike: boolean;
      readonly sourceIds: readonly ObjectId[];
    }
  | {
      readonly id: ChoiceId;
      readonly kind: PendingChoiceKind.ScryOrSurveil;
      readonly playerId: PlayerId;
      readonly mode: 'SCRY' | 'SURVEIL';
      readonly objectIds: readonly ObjectId[];
    }
  | {
      readonly id: ChoiceId;
      readonly kind: PendingChoiceKind.ChooseLegendToKeep;
      readonly playerId: PlayerId;
      readonly legendName: string;
      readonly duplicateObjectIds: readonly ObjectId[];
    }
  | {
      readonly id: ChoiceId;
      readonly kind: PendingChoiceKind.OptionalPayment;
      readonly playerId: PlayerId;
      readonly sourceId: ObjectId;
      readonly sourceName: string;
      readonly resource: 'ENERGY';
      readonly minAmount: number;
      readonly maxAmount: number;
      readonly targets: readonly TargetRef[];
      readonly variableEffects: readonly EffectPrimitive[];
    }
  | {
      readonly id: ChoiceId;
      readonly kind: PendingChoiceKind.ChoosePermanentToBounce;
      readonly playerId: PlayerId;
      readonly sourceId: ObjectId;
      readonly sourceName: string;
      readonly candidateObjectIds: readonly ObjectId[];
    };

// ============================================================================
// 12. Player State, GameConfig & GameState
// ============================================================================

export interface PlayerState {
  readonly id: PlayerId;
  readonly name: string;
  readonly life: number;
  readonly lifeGainedThisTurn?: number;
  readonly poisonCounters: number;
  readonly energyCounters: number;
  /** Combat damage taken from each commander, keyed by stable CardInstanceKey. */
  readonly commanderDamageReceived: Readonly<Record<CardInstanceKey, number>>;
  /** Number of prior casts from the Command Zone per commander CardInstanceKey. */
  readonly commanderCastsFromCommandZone: Readonly<Record<CardInstanceKey, number>>;
  readonly commanderKeys: readonly CardInstanceKey[];
  readonly manaPool: ManaPool;
  /** CR 106.6: Floating mana units carrying spending restrictions (empties alongside manaPool). */
  readonly restrictedMana?: readonly RestrictedManaUnit[];
  readonly landsPlayedThisTurn: number;
  readonly maxLandsPerTurn: number;
  /** Null means no maximum hand size. */
  readonly maxHandSize: number | null;
  readonly hasDrawnFromEmptyLibrary: boolean;
  readonly hasLost: boolean;
  readonly lossReason?: SbaType | 'CONCEDE';
  readonly autoPassPriority: boolean;
  /** Ordered zone: index 0 is the TOP of the library. */
  readonly library: readonly ObjectId[];
  readonly hand: readonly ObjectId[];
  /** Ordered zone: index 0 is the TOP (most recently placed) card of the graveyard. */
  readonly graveyard: readonly ObjectId[];
}

export type GameFormat = 'COMMANDER_4P' | 'COMMANDER_2P' | 'STANDARD_2P';

export interface GameConfig {
  readonly format: GameFormat;
  readonly startingLife: number;
  readonly startingHandSize: number;
  readonly defaultMaxHandSize: number;
  readonly commanderDamageThreshold: number;
  readonly poisonLossThreshold: number;
  /** True in 2-player games; false in 4-player Commander (SPEC_RULES_ENGINE Section 3). */
  readonly skipFirstTurnDrawForStartingPlayer: boolean;
  readonly sandboxModeEnabled: boolean;
  /** Safety cap for SBA iteration loop (Rule 704.3). */
  readonly maxSbaIterations: number;
  /** Watchdog cap for infinite loops within a single step. */
  readonly maxActionsPerStep: number;
}

export interface GameState {
  readonly config: GameConfig;
  readonly rng: RngState;
  readonly globalTimestamp: Timestamp;
  readonly turnNumber: number;
  readonly turnOrder: readonly PlayerId[];
  readonly activePlayerIndex: number;
  readonly activePlayerId: PlayerId;
  readonly priorityPlayerId: PlayerId | null;
  readonly passedPriorityPlayerIds: readonly PlayerId[];
  readonly phase: TurnPhase;
  readonly step: TurnStep;
  /** Rule 514.3a: if SBA or trigger occurs during Cleanup, grant priority then run another Cleanup. */
  readonly cleanupRetryNeeded: boolean;
  readonly actionsTakenThisStep: number;
  readonly players: Readonly<Record<PlayerId, PlayerState>>;
  readonly objects: Readonly<Record<ObjectId, CardObject>>;
  /** Shared zones (Rule 400.1). */
  readonly battlefield: readonly ObjectId[];
  readonly exile: readonly ObjectId[];
  readonly command: readonly ObjectId[];
  /** Shared LIFO Stack: stack[stack.length - 1] is the TOP object. */
  readonly stack: readonly StackItem[];
  readonly pendingTriggers: readonly Trigger[];
  readonly delayedTriggers?: readonly DelayedTrigger[];
  readonly continuousEffects: readonly ContinuousEffect[];
  readonly replacementEffects: readonly ReplacementEffect[];
  readonly combat: CombatState | null;
  readonly pendingChoice: PendingChoice | null;
  readonly pendingCast: PendingCastState | null;
  /** Deterministic monotonic sequence counters for ID generation. */
  readonly nextObjectSeq: number;
  readonly nextEventSeq: number;
  readonly nextEffectSeq: number;
  readonly nextStackSeq: number;
  readonly nextTriggerSeq: number;
  readonly nextChoiceSeq: number;
  /** Event IDs already scanned by the trigger collector (prevents double-firing across priority loops). */
  readonly processedTriggerEventIds?: readonly EventId[];
  readonly eventLog: readonly GameEvent[];
  readonly winnerId: PlayerId | null;
  readonly isDraw: boolean;
  readonly gameOver: boolean;
}

// ============================================================================
// 13. Actions (Pure Reducer Input) & Legal Actions
// ============================================================================

export enum ActionType {
  PassPriority = 'PASS_PRIORITY',
  PlayLand = 'PLAY_LAND',
  CastSpell = 'CAST_SPELL',
  ActivateAbility = 'ACTIVATE_ABILITY',
  ActivateManaAbility = 'ACTIVATE_MANA_ABILITY',
  SpecialAction = 'SPECIAL_ACTION',
  DeclareAttackers = 'DECLARE_ATTACKERS',
  DeclareBlockers = 'DECLARE_BLOCKERS',
  OrderBlockers = 'ORDER_BLOCKERS',
  AssignCombatDamage = 'ASSIGN_COMBAT_DAMAGE',
  OrderTriggers = 'ORDER_TRIGGERS',
  ChooseReplacement = 'CHOOSE_REPLACEMENT',
  DiscardCards = 'DISCARD_CARDS',
  ExecuteSearch = 'EXECUTE_SEARCH',
  ResolveScryOrSurveil = 'RESOLVE_SCRY_OR_SURVEIL',
  ChooseLegendToKeep = 'CHOOSE_LEGEND_TO_KEEP',
  ResolveOptionalPayment = 'RESOLVE_OPTIONAL_PAYMENT',
  ChoosePermanentToBounce = 'CHOOSE_PERMANENT_TO_BOUNCE',
  SetAutoPass = 'SET_AUTO_PASS',
  Concede = 'CONCEDE',
  SandboxOverride = 'SANDBOX_OVERRIDE',
}

export interface TriggerPlacementChoice {
  readonly triggerId: TriggerId;
  readonly chosenModes?: readonly number[];
  readonly targets?: readonly TargetRef[];
  readonly divisions?: readonly TargetDivision[];
  readonly declineOptional?: boolean;
}

export type SandboxOverrideOperation =
  | { readonly op: 'TOGGLE_TAP'; readonly objectId: ObjectId }
  | { readonly op: 'SET_COUNTER'; readonly objectId: ObjectId; readonly counterType: CounterKey; readonly delta: number }
  | { readonly op: 'CREATE_TOKEN_COPY'; readonly sourceId: ObjectId; readonly controllerId: PlayerId }
  | { readonly op: 'ATTACH'; readonly attachmentId: ObjectId; readonly targetId: ObjectId | null }
  | { readonly op: 'CHANGE_CONTROLLER'; readonly objectId: ObjectId; readonly newControllerId: PlayerId }
  | { readonly op: 'MOVE_ZONE'; readonly objectId: ObjectId; readonly destination: Zone; readonly position?: 'TOP' | 'BOTTOM' }
  | { readonly op: 'ADJUST_LIFE'; readonly targetPlayerId: PlayerId; readonly delta: number }
  | { readonly op: 'RESOLVE_TOP_OF_STACK' }
  | { readonly op: 'REVEAL_CARD'; readonly objectId: ObjectId; readonly revealTo: readonly PlayerId[] | 'ALL' };

export type Action =
  | { readonly type: ActionType.PassPriority; readonly playerId: PlayerId }
  | { readonly type: ActionType.PlayLand; readonly playerId: PlayerId; readonly objectId: ObjectId }
  | {
      readonly type: ActionType.CastSpell;
      readonly playerId: PlayerId;
      readonly objectId: ObjectId;
      readonly fromZone: Zone;
      readonly chosenModes?: readonly number[];
      readonly xValue?: number;
      readonly targets?: readonly TargetRef[];
      readonly divisions?: readonly TargetDivision[];
      readonly alternativeCost?: AlternativeCostKind;
      readonly kicked?: boolean;
      readonly readAheadChapter?: number;
      readonly sacrificeIds?: readonly ObjectId[];
      readonly discardIds?: readonly ObjectId[];
    }
  | {
      readonly type: ActionType.ActivateAbility;
      readonly playerId: PlayerId;
      readonly sourceId: ObjectId;
      readonly abilityId: AbilityId;
      readonly chosenModes?: readonly number[];
      readonly xValue?: number;
      readonly targets?: readonly TargetRef[];
      readonly divisions?: readonly TargetDivision[];
      readonly sacrificeIds?: readonly ObjectId[];
      readonly discardIds?: readonly ObjectId[];
    }
  | {
      readonly type: ActionType.ActivateManaAbility;
      readonly playerId: PlayerId;
      readonly sourceId: ObjectId;
      readonly abilityId: AbilityId;
      readonly chosenManaType?: ManaType;
    }
  | {
      readonly type: ActionType.SpecialAction;
      readonly playerId: PlayerId;
      readonly specialKind: 'TURN_FACE_UP' | 'STOP_CONTINUOUS_ACTION';
      readonly objectId: ObjectId;
    }
  | {
      readonly type: ActionType.DeclareAttackers;
      readonly playerId: PlayerId;
      readonly declarations: readonly {
        readonly attackerId: ObjectId;
        readonly defender: CombatDefender;
      }[];
    }
  | {
      readonly type: ActionType.DeclareBlockers;
      readonly playerId: PlayerId;
      readonly declarations: readonly {
        readonly blockerId: ObjectId;
        readonly blockingAttackerIds: readonly ObjectId[];
      }[];
    }
  | {
      readonly type: ActionType.OrderBlockers;
      readonly playerId: PlayerId;
      readonly attackerId: ObjectId;
      readonly orderedBlockerIds: readonly ObjectId[];
    }
  | {
      readonly type: ActionType.AssignCombatDamage;
      readonly playerId: PlayerId;
      readonly assignments: readonly DamageAssignment[];
    }
  | {
      readonly type: ActionType.OrderTriggers;
      readonly playerId: PlayerId;
      /** Ordered from first-pushed (bottom of stack) to last-pushed (top of stack, resolves first). */
      readonly orderedChoices: readonly TriggerPlacementChoice[];
    }
  | {
      readonly type: ActionType.ChooseReplacement;
      readonly playerId: PlayerId;
      readonly chosenEffectId: EffectId | null;
    }
  | {
      readonly type: ActionType.DiscardCards;
      readonly playerId: PlayerId;
      readonly objectIds: readonly ObjectId[];
    }
  | {
      readonly type: ActionType.ExecuteSearch;
      readonly playerId: PlayerId;
      /** Empty array indicates "Fail to Find" when search criteria are specified. */
      readonly selectedObjectIds: readonly ObjectId[];
    }
  | {
      readonly type: ActionType.ResolveScryOrSurveil;
      readonly playerId: PlayerId;
      readonly keepOnTopIds: readonly ObjectId[];
      /** Bottom of library for Scry; Graveyard for Surveil. */
      readonly moveAwayIds: readonly ObjectId[];
    }
  | {
      readonly type: ActionType.ChooseLegendToKeep;
      readonly playerId: PlayerId;
      readonly keepObjectId: ObjectId;
    }
  | {
      readonly type: ActionType.ResolveOptionalPayment;
      readonly playerId: PlayerId;
      readonly amount: number;
    }
  | {
      readonly type: ActionType.ChoosePermanentToBounce;
      readonly playerId: PlayerId;
      readonly objectId: ObjectId;
    }
  | {
      readonly type: ActionType.SetAutoPass;
      readonly playerId: PlayerId;
      readonly enabled: boolean;
    }
  | { readonly type: ActionType.Concede; readonly playerId: PlayerId }
  | {
      readonly type: ActionType.SandboxOverride;
      readonly playerId: PlayerId;
      readonly operation: SandboxOverrideOperation;
      readonly reason?: string;
    };

export type LegalActionCategory =
  | 'PRIORITY'
  | 'SPELL'
  | 'ABILITY'
  | 'MANA'
  | 'LAND'
  | 'COMBAT'
  | 'CHOICE'
  | 'SPECIAL';

export interface LegalAction {
  readonly action: Action;
  readonly label: string;
  readonly category: LegalActionCategory;
}

// ============================================================================
// 14. Engine Events (Replay Feed & Trigger Dispatch)
// ============================================================================

export enum EventType {
  GameStarted = 'GAME_STARTED',
  TurnStarted = 'TURN_STARTED',
  PhaseChanged = 'PHASE_CHANGED',
  StepChanged = 'STEP_CHANGED',
  TurnEnded = 'TURN_ENDED',
  GameEnded = 'GAME_ENDED',
  PriorityGranted = 'PRIORITY_GRANTED',
  PriorityPassed = 'PRIORITY_PASSED',
  SpellCast = 'SPELL_CAST',
  AbilityActivated = 'ABILITY_ACTIVATED',
  ManaAbilityActivated = 'MANA_ABILITY_ACTIVATED',
  StackItemPushed = 'STACK_ITEM_PUSHED',
  StackItemResolved = 'STACK_ITEM_RESOLVED',
  StackItemFizzled = 'STACK_ITEM_FIZZLED',
  StackItemCountered = 'STACK_ITEM_COUNTERED',
  TriggerQueued = 'TRIGGER_QUEUED',
  TriggerPutOnStack = 'TRIGGER_PUT_ON_STACK',
  MissedTrigger = 'MISSED_TRIGGER',
  ZoneChanged = 'ZONE_CHANGED',
  EntersBattlefield = 'ENTERS_BATTLEFIELD',
  Scry = 'SCRY',
  LeavesBattlefield = 'LEAVES_BATTLEFIELD',
  Died = 'DIED',
  CardDrawn = 'CARD_DRAWN',
  CardDiscarded = 'CARD_DISCARDED',
  CardMilled = 'CARD_MILLED',
  CardRevealed = 'CARD_REVEALED',
  LandPlayed = 'LAND_PLAYED',
  Shuffled = 'SHUFFLED',
  SearchExecuted = 'SEARCH_EXECUTED',
  TokenCreated = 'TOKEN_CREATED',
  PermanentTapped = 'PERMANENT_TAPPED',
  PermanentUntapped = 'PERMANENT_UNTAPPED',
  PermanentPhasedIn = 'PERMANENT_PHASED_IN',
  PermanentPhasedOut = 'PERMANENT_PHASED_OUT',
  PermanentTransformed = 'PERMANENT_TRANSFORMED',
  Attached = 'ATTACHED',
  Detached = 'DETACHED',
  ControlChanged = 'CONTROL_CHANGED',
  CounterAdded = 'COUNTER_ADDED',
  CounterRemoved = 'COUNTER_REMOVED',
  ManaAdded = 'MANA_ADDED',
  ManaSpent = 'MANA_SPENT',
  ManaEmptied = 'MANA_EMPTIED',
  DamageDealt = 'DAMAGE_DEALT',
  CombatDamageDealt = 'COMBAT_DAMAGE_DEALT',
  CommanderDamageDealt = 'COMMANDER_DAMAGE_DEALT',
  LifeChanged = 'LIFE_CHANGED',
  AttackersDeclared = 'ATTACKERS_DECLARED',
  CreatureAttacked = 'CREATURE_ATTACKED',
  BlockersDeclared = 'BLOCKERS_DECLARED',
  DamageAssigned = 'DAMAGE_ASSIGNED',
  SbaApplied = 'SBA_APPLIED',
  ReplacementApplied = 'REPLACEMENT_APPLIED',
  ContinuousEffectAdded = 'CONTINUOUS_EFFECT_ADDED',
  ContinuousEffectExpired = 'CONTINUOUS_EFFECT_EXPIRED',
  PlayerLost = 'PLAYER_LOST',
  SandboxOverrideApplied = 'SANDBOX_OVERRIDE_APPLIED',
}

export interface GameEvent {
  readonly id: EventId;
  readonly type: EventType;
  readonly timestamp: Timestamp;
  readonly turnNumber: number;
  readonly step: TurnStep;
  readonly playerId?: PlayerId;
  readonly sourceId?: ObjectId;
  readonly objectId?: ObjectId;
  readonly stackItemId?: StackItemId;
  readonly fromZone?: Zone;
  readonly toZone?: Zone;
  readonly amount?: number;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** Alias matching SPEC_RULES_ENGINE.md naming. */
export type Event = GameEvent;

// ============================================================================
// 15. Engine Result & Errors
// ============================================================================

export enum EngineErrorCode {
  InvalidAction = 'INVALID_ACTION',
  NotYourPriority = 'NOT_YOUR_PRIORITY',
  IllegalTiming = 'ILLEGAL_TIMING',
  InsufficientMana = 'INSUFFICIENT_MANA',
  IllegalTarget = 'ILLEGAL_TARGET',
  InvalidDivision = 'INVALID_DIVISION',
  InvalidZone = 'INVALID_ZONE',
  LandLimitReached = 'LAND_LIMIT_REACHED',
  NoPendingChoice = 'NO_PENDING_CHOICE',
  PendingChoiceRequired = 'PENDING_CHOICE_REQUIRED',
  IllegalAttacker = 'ILLEGAL_ATTACKER',
  IllegalBlocker = 'ILLEGAL_BLOCKER',
  IllegalDamageAssignment = 'ILLEGAL_DAMAGE_ASSIGNMENT',
  SandboxDisabled = 'SANDBOX_DISABLED',
  GameAlreadyOver = 'GAME_ALREADY_OVER',
  InfiniteLoopDetected = 'INFINITE_LOOP_DETECTED',
  ObjectNotFound = 'OBJECT_NOT_FOUND',
  PlayerNotFound = 'PLAYER_NOT_FOUND',
  AbilityNotFound = 'ABILITY_NOT_FOUND',
}

export interface EngineError {
  readonly code: EngineErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface EngineResult {
  readonly nextState: GameState;
  readonly events: readonly GameEvent[];
  readonly errors: readonly EngineError[];
}

// ============================================================================
// 16. Deck Initialization Input Contract (Bridge from /src/data to /src/engine)
// ============================================================================

export interface DeckCardEntry {
  readonly cardDefId: CardDefId;
  readonly base: CardCharacteristics;
  readonly backFace?: CardCharacteristics;
}

export interface PlayerDeckInput {
  readonly playerId: PlayerId;
  readonly name: string;
  readonly commanders: readonly DeckCardEntry[];
  readonly library: readonly DeckCardEntry[];
  /** Optional 60-card format sideboard (Rule 400.11: outside the game; NEVER shuffled into library). */
  readonly sideboard?: readonly DeckCardEntry[];
}
