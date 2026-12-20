// ============================================================================
// @mind-sculptor/engine — Core Deterministic MTG Types & Declarative Card DSL Schema
// ============================================================================

export type Color = 'W' | 'U' | 'B' | 'R' | 'G';
export type ManaType = Color | 'C';
export type ManaPool = Record<ManaType, number>;

export type ZoneId =
  | 'library'
  | 'hand'
  | 'battlefield'
  | 'graveyard'
  | 'exile'
  | 'command'
  | 'stack'
  | 'sideboard';

export type StepId =
  | 'UNTAP'
  | 'UPKEEP'
  | 'DRAW'
  | 'MAIN_1'
  | 'BEGIN_COMBAT'
  | 'DECLARE_ATTACKERS'
  | 'DECLARE_BLOCKERS'
  | 'FIRST_STRIKE_DAMAGE'
  | 'COMBAT_DAMAGE'
  | 'END_COMBAT'
  | 'MAIN_2'
  | 'END_STEP'
  | 'CLEANUP';

export const TURN_STEPS: readonly StepId[] = [
  'UNTAP',
  'UPKEEP',
  'DRAW',
  'MAIN_1',
  'BEGIN_COMBAT',
  'DECLARE_ATTACKERS',
  'DECLARE_BLOCKERS',
  'FIRST_STRIKE_DAMAGE',
  'COMBAT_DAMAGE',
  'END_COMBAT',
  'MAIN_2',
  'END_STEP',
  'CLEANUP'
] as const;

export type GameFormat =
  | 'COMMANDER_4'
  | 'COMMANDER_1V1'
  | 'CALI_COMMANDER'
  | 'MODERN'
  | 'STANDARD'
  | 'PIONEER'
  | 'LEGACY'
  | 'VINTAGE'
  | 'PREMODERN'
  | 'PAUPER'
  | 'LIMITED'
  | 'SANDBOX';

export type RulesMode = 'STRICT' | 'SANDBOX';

export type MatchBestOf = 1 | 3 | 5;

export interface FormatRules {
  id: GameFormat;
  label: string;
  /** UI grouping for the match-creation format picker */
  category: 'constructed60' | 'limited' | 'commander' | 'sandbox';
  maxSeats: number;
  startingLife: number;
  hasCommander: boolean;
  hasSideboard: boolean;
  minDeckSize: number;
  exactDeckSize?: number;
  singleton: boolean;
  maxCopies: number;
  firstPlayerSkipsDraw: boolean;
  freeMulligans: number;
  /** Default match length (MTR 2.3: competitive 1v1 constructed/limited are Best-of-3) */
  defaultBestOf: MatchBestOf;
}

export interface ParsedManaCost {
  raw: string;
  generic: number;
  W: number;
  U: number;
  B: number;
  R: number;
  G: number;
  C: number;
  X: number;
  mv: number;
}

export interface CardFaceData {
  name: string;
  manaCost: string;
  typeLine: string;
  oracleText: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  colors: Color[];
  img: string;
}

// ============================================================================
// Declarative Card Schema (DSL)
// ============================================================================

export type EffectScope =
  | 'self'
  | 'attached_host'
  | 'your_creatures'
  | 'other_your_creatures'
  | 'opponent_creatures'
  | 'all_creatures'
  | 'nonbasic_lands'
  | 'all_lands'
  | 'all_permanents'
  | 'other_non_aura_enchantments'
  | 'specific_card';

export interface ContinuousEffectSpec {
  subId: string;
  layer: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  sublayer?: '1a' | '1b' | '7a' | '7b' | '7c' | '7d';
  scope: EffectScope;
  subtype?: string | null;
  summary: string;
  // Layer 1
  copySourceId?: string;
  // Layer 2
  setControllerSeat?: number;
  // Layer 4
  setLandSubtype?: string;
  addLandSubtype?: string;
  removeLandAbilities?: boolean;
  addType?: string;
  addSubtype?: string;
  // Layer 5
  setColors?: Color[];
  // Layer 6
  addKeywords?: string[];
  removeAllAbilities?: boolean;
  // Layer 7
  setPower?: number;
  setToughness?: number;
  ptEqualsManaValue?: boolean; // Opalescence / Starfield of Nyx
  modPower?: number;
  modToughness?: number;
  switchPT?: boolean;
}

export interface ActiveContinuousEffect extends ContinuousEffectSpec {
  id: string;
  auto: boolean;
  enabled: boolean;
  sourceCardId?: string;
  sourceName: string;
  sourceSeat: number;
  targetCardId?: string;
  attachedHostId?: string | null;
  duration: 'static' | 'eot' | 'permanent';
  timestamp: number;
}

export type ReplacementEventKind =
  | 'DRAW'
  | 'DAMAGE'
  | 'CREATE_TOKEN'
  | 'ADD_COUNTERS'
  | 'ZONE_CHANGE';

export type ReplacementActionKind =
  | 'EXILE_INSTEAD'
  | 'DOUBLE'
  | 'ADD_ONE'
  | 'PREVENT_ALL'
  | 'HALVE_ROUND_UP'
  | 'SKIP_EVENT';

export interface ReplacementEffectSpec {
  subId: string;
  eventKind: ReplacementEventKind;
  appliesTo: 'you' | 'opponents' | 'any' | 'self';
  action: ReplacementActionKind;
  fromZone?: ZoneId;
  toZone?: ZoneId;
  counterType?: string;
  summary: string;
}

export interface ActiveReplacementEffect extends ReplacementEffectSpec {
  id: string;
  sourceCardId: string;
  sourceName: string;
  sourceSeat: number;
  timestamp: number;
}

export type TriggerEventType =
  | 'PHASE_UPKEEP'
  | 'PHASE_DRAW'
  | 'PHASE_MAIN_1'
  | 'PHASE_BEGIN_COMBAT'
  | 'PHASE_MAIN_2'
  | 'PHASE_END_STEP'
  | 'ENTERS_BATTLEFIELD'
  | 'LANDFALL'
  | 'DIES'
  | 'LEAVES_BATTLEFIELD'
  | 'SPELL_CAST'
  | 'CARD_DRAWN'
  | 'ATTACKS'
  | 'BLOCKS'
  | 'COMBAT_DAMAGE_PLAYER'
  | 'LIFE_GAINED'
  | 'LIFE_LOST'
  | 'TOKEN_CREATED'
  | 'SAGA_CHAPTER';

export interface QuickEffectSpec {
  type:
    | 'draw'
    | 'token'
    | 'gainLife'
    | 'opponentsLoseLife'
    | 'selfLoseLife'
    | 'plusCounter'
    | 'scrySurveil'
    | 'mill'
    | 'energy'
    | 'tempBuff';
  count?: number;
  amount?: number;
  tokenName?: string;
  ptMod?: string;
  label: string;
}

export type InterveningIfKind =
  | 'gained_life_this_turn'
  | 'creature_died_this_turn'
  | 'attacked_this_turn'
  | 'cast_two_spells_this_turn'
  | 'self_is_tapped';

export type AmountExprKind =
  | 'creatures_you_control'
  | 'opponents'
  | 'cards_in_hand'
  | 'artifacts_you_control'
  | 'nonbasic_lands_controlled';

export interface TurnHistoryState {
  lifeGainedThisTurn: Record<number, number>;
  lifeLostThisTurn: Record<number, number>;
  spellsCastThisTurn: Record<number, number>;
  creaturesDiedThisTurn: number;
  attackedThisTurn: Record<number, boolean>;
  tokensEnteredThisTurn?: Record<number, string[]>;
}

export interface TriggeredAbilitySpec {
  trigIdx: number;
  triggerKey: string; // Stable key for "Always yield to this trigger"
  event: TriggerEventType;
  scope: string;
  optional: boolean;
  batchOnce?: boolean; // CR 603.2c: "Whenever one or more ..." triggers once per simultaneous batch
  interveningIf?: InterveningIfKind;
  fullText: string;
  effectText: string;
  quickEffects: QuickEffectSpec[];
  spellEffects?: SpellEffectSpec[];
  targetRequirement?: TargetRequirementKind;
  affectedSeat?: number;
  triggeringCardId?: string;
  sagaChapter?: number;
}

export type TargetRequirementKind =
  | 'any_target'
  | 'creature'
  | 'your_creature'
  | 'other_your_creature'
  | 'your_nonlegendary_creature'
  | 'other_your_nonlegendary_creature'
  | 'player'
  | 'creature_or_pw'
  | 'artifact_or_enchantment'
  | 'nonland_permanent'
  | 'permanent'
  | 'spell'
  | 'noncreature_spell';

export interface SpellEffectSpec {
  kind:
    | 'DEAL_DAMAGE'
    | 'DESTROY'
    | 'EXILE'
    | 'BOUNCE'
    | 'COUNTER_SPELL'
    | 'DRAW'
    | 'PUMP_EOT'
    | 'RAMP_BASIC_LAND'
    | 'CREATE_TOKEN'
    | 'CREATE_TOKEN_COPY'
    | 'GAIN_LIFE'
    | 'SELF_LOSE_LIFE'
    | 'OPPONENTS_LOSE_LIFE'
    | 'ADD_COUNTERS'
    | 'SCRY_SURVEIL'
    | 'TUTOR_LIBRARY'
    | 'PUT_FROM_HAND_TO_LIBRARY'
    | 'DISCARD_CARDS'
    | 'FATESEAL_LOOK_TOP'
    | 'EXILE_LIBRARY'
    | 'EXILE_TOP_LIBRARY'
    | 'SACRIFICE_SELF'
    | 'BOUNCE_SELF'
    | 'EXILE_SELF_TRANSFORM'
    | 'TAP_UNTAP'
    | 'MILL'
    | 'ADD_ENERGY'
    | 'EXILE_GRAVEYARD'
    | 'SACRIFICE_PLAYER'
    | 'REANIMATE'
    | 'GRANT_PLAY_EXILED'
    | 'LOOK_TOP_PICK'
    | 'PROLIFERATE'
    | 'ADD_PLAYER_COUNTER'
    | 'PAY_ENERGY_DAMAGE'
    | 'PAY_ENERGY_BUFF'
    | 'EXTRA_TURN'
    | 'SACRIFICE_UNLESS_PAY'
    | 'SACRIFICE_SPECIFIC'
    | 'EXILE_SPECIFIC'
    | 'SACRIFICE_KEEP_ONE_PER_TYPE'
    | 'COPY_TOKENS_ENTERED_THIS_TURN';
  target?:
    | TargetRequirementKind
    | 'all_creatures'
    | 'all_nonland'
    | 'all_artifacts_creatures_enchantments'
    | 'all_graveyards'
    | 'your_creatures'
    | 'your_land'
    | 'your_creature'
    | 'your_artifact'
    | 'your_enchantment'
    | 'your_permanent'
    | 'each_opponent'
    | 'each_player'
    | 'self'
    | 'damaged_player'
    | 'triggering_card';
  excludeSelf?: boolean;
  subtypeFilter?: string;
  matchAllPermanentTypes?: boolean;
  conditionOtherColorPermanent?: Color;
  reflexiveTarget?: boolean;
  amount?: number;
  count?: number;
  amountExpr?: AmountExprKind;
  energyCost?: number;
  lookTopCount?: number;
  lookTopFilter?: 'any' | 'colorless' | 'creature' | 'land' | 'instant_or_sorcery' | 'permanent';
  lookTopDest?: 'hand' | 'battlefield';
  lookTopSubtypes?: string[];
  attacking?: boolean;
  grantKeywordsEot?: string[];
  ptMod?: string;
  keywords?: string[];
  counterType?: string;
  tokenName?: string;
  tokenTypeLine?: string;
  tokenPower?: string;
  tokenToughness?: string;
  tokenColors?: Color[];
  tokenOracleText?: string;
  tapped?: boolean;
  extraToHand?: boolean;
  grantControllerLifePower?: boolean; // Swords to Plowshares
  grantControllerBasicLand?: boolean; // Path to Exile
  scryMode?: 'scry' | 'surveil';
  allowShuffle?: boolean; // Ponder
  libraryPosition?: 'top' | 'bottom'; // Brainstorm / Jace 0
  shuffleHandIntoLibrary?: boolean; // Jace -12
  tutorDest?: 'hand' | 'battlefield';
  tutorSubtypes?: string[];
  untap?: boolean;
  reanimateDest?: 'battlefield' | 'hand';
  playPermissionUntilEot?: boolean;
  untilSourceLeaves?: boolean;
  returnAtNextEndStep?: boolean;
  returnImmediately?: boolean;
  putCounterOnSourceIfOwnReturn?: boolean;
  sacrificeAtNextEndStep?: boolean;
  exileAtNextEndStep?: boolean;
  removeLegendary?: boolean;
  specificCardIds?: string[];
  upTo?: boolean;
  drawEqualToDiscarded?: boolean;
  unlessPayCost?: {
    manaCost?: string;
    energyCost?: number;
    lifeCost?: number;
    label: string;
  };
}

export interface ModalSpellOption {
  idx: number;
  label: string;
  effect: SpellEffectSpec;
  targetRequirement?: TargetRequirementKind;
}

export interface ManaSpendRestriction {
  /** Human-readable restriction label (e.g. "Can't cast nonartifact spells", "Commander only"). */
  label: string;
  allowSpells?: boolean;
  allowAbilities?: boolean;
  allowOtherCosts?: boolean;
  cantPayGeneric?: boolean;
  /** Required spell card types (lowercase e.g. 'artifact', 'creature', 'instant', 'sorcery'). */
  allowedSpellCardTypes?: string[];
  /** Required spell supertypes (e.g. 'legendary'). */
  allowedSpellSupertypes?: string[];
  /** Required spell subtypes (e.g. 'Eldrazi', 'Dragon'). */
  allowedSpellSubtypes?: string[];
  requireMulticoloredSpell?: boolean;
  requireColorlessSpell?: boolean;
  requireHistoricSpell?: boolean;
  requireCommanderSpell?: boolean;
  /** Negative spell filter (e.g. Powerstone: forbid spells lacking 'artifact'). */
  forbidSpellWithoutCardType?: string;
  allowedAbilitySourceCardTypes?: string[];
  allowedAbilitySourceSubtypes?: string[];
  requireColorlessAbilitySource?: boolean;
  cantBeCountered?: boolean;
}

export interface RestrictedManaUnit {
  type: ManaType;
  sourceName: string;
  restriction: ManaSpendRestriction;
}

export type ManaSpendContext =
  | {
      kind: 'CAST_SPELL';
      typeLine: string;
      colors: Color[];
      isCommander: boolean;
    }
  | {
      kind: 'ACTIVATE_ABILITY';
      sourceTypeLine: string;
      sourceColors: Color[];
    }
  | {
      kind: 'COST_PAYMENT';
    };

export interface ActivatedAbilitySpec {
  actIdx: number;
  kind?: 'MANA' | 'EQUIP' | 'LOYALTY' | 'FETCH_LAND' | 'SAC_DRAW' | 'SAC_GAIN_LIFE' | 'SAC_MANA' | 'GENERIC';
  label?: string;
  costText: string;
  manaCost?: string;
  tapCost: boolean;
  sacSelf: boolean;
  lifeCost?: number;
  selfDamage?: number;
  loyaltyDelta?: number;
  isManaAbility: boolean;
  producesMana?: ManaType[];
  producesCommanderIdentity?: boolean;
  /** True for "Add one/N mana of any [one] color" abilities (CR 106.1a/b: W/U/B/R/G only, never Colorless unless allowedManaTypes includes 'C'). */
  anyColor?: boolean;
  /** Number of mana produced when choosing a color (e.g., 3 for Black Lotus / Gilded Lotus). Defaults to 1. */
  manaAmount?: number;
  /** Explicit legal mana choices for this ability; Colorless ('C') is ONLY legal if explicitly listed here. */
  allowedManaTypes?: ManaType[];
  /** CR 106.6: Spending restriction parsed from Oracle text (Powerstone, Mishra's Workshop, Jeweled Lotus, etc.). */
  manaRestriction?: ManaSpendRestriction;
  fetchSubtypes?: string[];
  requiresTarget?: TargetRequirementKind;
  spellEffects?: SpellEffectSpec[];
  effectText: string;
}

export interface WardCostSpec {
  mana?: string;
  life?: number;
  label: string;
}

export interface CardDSL {
  schemaVersion: 1;
  keywords: string[];
  protections?: string[];
  wardCost?: WardCostSpec;
  toxicValue: number;
  cantBeBlocked: boolean;
  continuousEffects: ContinuousEffectSpec[];
  replacementEffects: ReplacementEffectSpec[];
  triggers: TriggeredAbilitySpec[];
  activatedAbilities: ActivatedAbilitySpec[];
  spellEffects?: SpellEffectSpec[];
  modalOptions?: ModalSpellOption[];
  targetRequirement?: TargetRequirementKind;
  sagaFinalChapter?: number;
  compileCoverage?: 'FULL' | 'PARTIAL' | 'UNPARSED';
  unparsedClauses?: string[];
}

// ============================================================================
// Canonical Game Objects & Derived Layer State
// ============================================================================

export interface CardObject {
  id: string;
  oracleId?: string;
  name: string;
  manaCost: string;
  manaValue: number;
  typeLine: string;
  oracleText: string;
  colors: Color[];
  colorIdentity: Color[];
  basePower: string;
  baseToughness: string;
  baseLoyalty: string;
  keywords: string[];
  img: string;
  faces?: CardFaceData[];
  activeFaceIndex: number;
  isToken: boolean;
  isCommander: boolean;
  ownerSeat: number;
  controllerSeat: number;
  zone: ZoneId;
  timestamp: number;
  tapped: boolean;
  summoningSick: boolean;
  faceDown: boolean;
  faceDownKind: '' | 'morph' | 'manifest' | 'foretell';
  counters: Record<string, number>;
  damage: number;
  deathtouchDamageReceived?: boolean;
  attachedTo: string | null;
  readAheadEnteredTurn?: number;
  readAheadChapterChosen?: number;
  noUntap: boolean;
  ptMod: string;
  loyaltyUsedThisTurn?: boolean;
  playableFromExileBy?: Record<number, number>; // seatIdx -> expires on turnNumber
  /** CR 610.3: card ID of the permanent (e.g. Static Prison, Banishing Light) whose departure returns this card to the battlefield */
  exiledUntilSourceLeavesId?: string;
  /** Delayed flicker return at the beginning of the next end step (e.g. Phelia, Flickerwisp, Yorion) */
  delayedReturnEndStep?: {
    sourceCardId?: string;
    sourceSeat: number;
    putPlusCounterOnSourceIfOwnControl?: boolean;
  };
  dsl?: CardDSL;
  rulings?: string[];
  legalities?: Record<string, string>;
}

export interface DerivedCardState {
  cardId: string;
  controllerSeat: number;
  name: string;
  typeLine: string;
  colors: Color[];
  basePower: number | null;
  baseToughness: number | null;
  power: number | null;
  toughness: number | null;
  hasPT: boolean;
  keywords: string[];
  protections: string[];
  wardCost?: WardCostSpec;
  toxicValue: number;
  cantBeBlocked: boolean;
  abilitiesRemoved: boolean;
  loyalty: number;
  damage: number;
  appliedEffects: string[];
  isCreature: boolean;
  isLand: boolean;
  isArtifact: boolean;
  isEnchantment: boolean;
  isPlaneswalker: boolean;
  isLegendary: boolean;
  isAura: boolean;
  isBasicLand: boolean;
}

export interface DerivedBoardState {
  byCardId: Record<string, DerivedCardState>;
  activeEffects: ActiveContinuousEffect[];
  activeReplacements: ActiveReplacementEffect[];
}

// ============================================================================
// Stack, Triggers, Combat, Priority, Prompts & Game State
// ============================================================================

export interface TargetRef {
  kind: 'card' | 'player' | 'stack';
  seatIdx?: number;
  id?: string;
  label: string;
}

export interface StackItem {
  id: string;
  kind: 'spell' | 'trigger' | 'ability' | 'copy';
  name: string;
  img: string;
  controllerSeat: number;
  ownerSeat: number;
  sourceCardId?: string;
  cardId?: string; // If kind === 'spell', points to card in state.cards with zone === 'stack'
  chosenModeIdx?: number;
  abilityKind?: ActivatedAbilitySpec['kind'];
  fetchSubtypes?: string[];
  abilityEffects?: SpellEffectSpec[];
  targetRequirement?: TargetRequirementKind;
  affectedSeat?: number;
  triggeringCardId?: string;
  interveningIf?: InterveningIfKind;
  wardCost?: WardCostSpec;
  wardTargetStackId?: string;
  wardPayerSeat?: number;
  triggerKey?: string;
  oracleText: string;
  optional: boolean;
  /** True when spell cannot be countered due to restricted mana rider (e.g. Cavern of Souls / Delighted Halfling). */
  cantBeCountered?: boolean;
  targets: TargetRef[];
  quickEffects: QuickEffectSpec[];
}

export interface QueuedTrigger {
  id: string;
  sourceCardId: string;
  sourceName: string;
  sourceImg: string;
  controllerSeat: number;
  triggerKey: string;
  eventType: TriggerEventType;
  optional: boolean;
  fullText: string;
  effectText: string;
  quickEffects: QuickEffectSpec[];
  spellEffects?: SpellEffectSpec[];
  targetRequirement?: TargetRequirementKind;
  affectedSeat?: number;
  triggeringCardId?: string;
  interveningIf?: InterveningIfKind;
}

export interface AttackerDeclaration {
  attackerId: string;
  attackerSeat: number;
  targetKind: 'player' | 'planeswalker';
  targetSeat: number;
  targetCardId?: string;
}

export interface BlockerDeclaration {
  blockerId: string;
  blockerSeat: number;
  attackerId: string;
  orderIndex: number;
}

export interface CombatState {
  attackers: Record<string, AttackerDeclaration>;
  blockers: Record<string, BlockerDeclaration>;
  firstStrikeDealt: boolean;
  regularDamageDealt: boolean;
}

export interface StepStopConfig {
  ownTurn: boolean;
  oppTurn: boolean;
}

export interface PriorityState {
  holderSeat: number;
  passedSeats: number[];
  holdPrioritySeats: number[];
  yieldedUntilEotSeats: number[];
  yieldedTriggerKeys: Record<number, string[]>; // seatIdx -> triggerKey[]
  stops: Record<number, Partial<Record<StepId, StepStopConfig>>>;
}

export interface PlayerState {
  seatIdx: number;
  id: string;
  name: string;
  isAI: boolean;
  life: number;
  lost: boolean;
  lostReason?: string;
  manaPool: ManaPool;
  /** CR 106.6: Floating mana units carrying spending restrictions (empties alongside manaPool). */
  restrictedMana?: RestrictedManaUnit[];
  counters: Record<string, number>; // poison, energy, experience, rad, storm...
  commanderTax: number;
  commanderDamageTaken: Record<number, number>; // sourceSeat -> damage
  monarch: boolean;
  initiative: boolean;
  hasCitysBlessing?: boolean;
  landsPlayedThisTurn: number;
  maxLandsPerTurn: number;
  handRevealedToAll: boolean;
  playWithTopRevealed: boolean;
  mulligansTaken: number;
  openingHandKept: boolean;
  zones: Record<ZoneId, string[]>; // Ordered arrays of card IDs
}

export type EnginePrompt =
  | {
      id: string;
      kind: 'REPLACEMENT_CHOICE';
      seatIdx: number;
      description: string;
      eventPayload: ReplaceableEvent;
      candidateEffectIds: string[];
    }
  | {
      id: string;
      kind: 'LEGEND_RULE';
      seatIdx: number;
      legendName: string;
      cardIds: string[];
    }
  | {
      id: string;
      kind: 'ROLLBACK_VOTE';
      requesterSeat: number;
      targetSeq: number;
      reason: string;
      approvals: number[];
      requiredSeats: number[];
    }
  | {
      id: string;
      kind: 'SCRY_SURVEIL';
      seatIdx: number;
      targetLibrarySeat?: number;
      mode: 'scry' | 'surveil';
      sourceName: string;
      cardIds: string[];
      thenDraw?: number;
      allowShuffle?: boolean;
    }
  | {
      id: string;
      kind: 'HAND_CHOICE';
      seatIdx: number;
      sourceName: string;
      actionKind: 'put_top' | 'put_bottom' | 'discard' | 'exile';
      count: number;
      upTo?: boolean;
      drawEqualToDiscarded?: boolean;
    }
  | {
      id: string;
      kind: 'TUTOR_LIBRARY';
      seatIdx: number;
      sourceName: string;
      destination: 'hand' | 'battlefield';
      tapped?: boolean;
      attacking?: boolean;
      grantKeywordsEot?: string[];
      filterSubtypes?: string[];
      cardIds: string[];
      sourceTopCardIds?: string[]; // For LOOK_TOP_PICK (Ancient Stirrings, Impulse, Winota): unpicked cards go to bottom!
    }
  | {
      id: string;
      kind: 'MULLIGAN_DECISION';
      seatIdx: number;
      mulligansTaken: number;
      freeMulligans: number;
      cardsToBottom: number;
      phase: 'decide' | 'bottom';
    }
  | {
      id: string;
      kind: 'MAY_TRIGGER';
      seatIdx: number;
      sourceName: string;
      text: string;
      stackItem: StackItem;
    }
  | {
      id: string;
      kind: 'COMMANDER_ZONE_CHOICE';
      seatIdx: number;
      cardId: string;
      cardName: string;
      fromZone: 'graveyard' | 'exile';
    }
  | {
      id: string;
      kind: 'SHOCKLAND_CHOICE';
      seatIdx: number;
      cardId: string;
      cardName: string;
      lifeCost: number;
    }
  | {
      id: string;
      kind: 'WARD_PAYMENT';
      seatIdx: number; // The opponent who must pay Ward or have their spell/ability countered
      sourceName: string;
      targetStackId: string;
      targetStackName: string;
      wardCost: WardCostSpec;
    }
  | {
      id: string;
      kind: 'PAY_OR_SACRIFICE';
      seatIdx: number;
      sourceCardId: string;
      sourceName: string;
      cost: {
        manaCost?: string;
        energyCost?: number;
        lifeCost?: number;
        label: string;
      };
    }
  | {
      id: string;
      kind: 'PAY_ENERGY_CHOICE';
      seatIdx: number;
      sourceCardId?: string;
      sourceName: string;
      targetCardId: string;
      targetName: string;
      maxEnergy: number;
    }
  | {
      id: string;
      kind: 'BOUNCE_OWN_CHOICE';
      seatIdx: number;
      sourceName: string;
      filterLabel: string;
      cardIds: string[];
    }
  | {
      id: string;
      kind: 'CHOOSE_TARGET_DAMAGE';
      seatIdx: number;
      sourceCardId?: string;
      sourceName: string;
      amount: number;
      amountExpr?: AmountExprKind;
      conditionOtherColorPermanent?: Color;
      targetRequirement: TargetRequirementKind;
      reason: string;
    }
  | {
      id: string;
      kind: 'KEEP_PER_TYPE_CHOICE';
      seatIdx: number;
      sourceName: string;
      artifactIds: string[];
      creatureIds: string[];
      enchantmentIds: string[];
      planeswalkerIds: string[];
      allNonlandIds: string[];
    }
  | {
      id: string;
      kind: 'READ_AHEAD_CHOICE';
      seatIdx: number;
      cardId: string;
      cardName: string;
      maxChapter: number;
      chapterSummaries: Array<{ chapter: number; text: string }>;
    }
  | {
      id: string;
      kind: 'CHOOSE_MANA_COLOR';
      seatIdx: number;
      cardId: string;
      cardName: string;
      abilityIdx?: number;
      allowedColors: ManaType[];
      amount: number;
      tapCost?: boolean;
      sacSelf?: boolean;
      lifeCost?: number;
      selfDamage?: number;
    };

export interface ReplaceableEvent {
  kind: ReplacementEventKind;
  seatIdx: number;
  cardId?: string;
  amount?: number;
  tokenName?: string;
  counterType?: string;
  fromZone?: ZoneId;
  toZone?: ZoneId;
  sourceSeat?: number;
  appliedReplacementIds: string[];
  prevented?: boolean;
  isCommander?: boolean;
}

export interface GameLogEntry {
  seq: number;
  timestamp: number;
  seatIdx: number | null;
  kind: 'system' | 'action' | 'trigger' | 'sba' | 'replacement' | 'combat' | 'chat';
  message: string;
}

export interface MatchGameResult {
  gameNumber: number;
  winnerSeat: number | null;
  isDraw: boolean;
  reason: string;
  startingSeat: number;
  turns: number;
}

export type CardTemplate = Omit<CardObject, 'id' | 'ownerSeat' | 'controllerSeat' | 'zone' | 'timestamp'>;

export interface MatchState {
  bestOf: MatchBestOf;
  /** Game wins required to take the match (e.g. 2 in Bo3) */
  winsNeeded: number;
  /** 1-based number of the game currently being (or last) played */
  gameNumber: number;
  wins: Record<number, number>;
  draws: number;
  results: MatchGameResult[];
  status: 'PRE_GAME' | 'IN_GAME' | 'BETWEEN_GAMES' | 'COMPLETE';
  matchWinnerSeat: number | null;
  matchIsDraw: boolean;
  /** Seat that took the first turn of the current game */
  startingSeat: number;
  /** Seat that chooses play/draw for the next game (MTR 2.2: loser of previous game) */
  playDrawChooserSeat: number | null;
  /** Pending draw offer requiring every other remaining player's acceptance */
  drawOffer: { fromSeat: number; scope: 'game' | 'match'; acceptedSeats: number[] } | null;
  /** Last decklist loaded per seat, used to rebuild libraries for the next game (sideboard by re-importing between games) */
  deckLists: Record<number, CardTemplate[]>;
}

export interface DelayedEndStepTrigger {
  id: string;
  kind: 'SACRIFICE_TOKENS' | 'EXILE_TOKENS';
  controllerSeat: number;
  sourceName: string;
  sourceCardId?: string;
  targetCardIds: string[];
}

export interface GameState {
  version: 2;
  id: string;
  format: GameFormat;
  rulesMode: RulesMode;
  rngSeed: number;
  seq: number;
  nextTimestamp: number;
  turnNumber: number;
  activeSeat: number;
  step: StepId;
  turnHistory?: TurnHistoryState;
  extraTurnsQueue?: number[];
  delayedEndStepTriggers?: DelayedEndStepTrigger[];
  players: PlayerState[];
  cards: Record<string, CardObject>;
  stack: StackItem[];
  triggerQueue: QueuedTrigger[];
  combat: CombatState;
  priority: PriorityState;
  manualContinuousEffects: ActiveContinuousEffect[];
  disabledEffectIds: string[];
  prompts: EnginePrompt[];
  derived: DerivedBoardState;
  log: GameLogEntry[];
  /** Winner of the CURRENT game (null while in progress or if the game was drawn) */
  winnerSeat: number | null;
  /** True when the current game ended in a draw */
  gameIsDraw: boolean;
  match: MatchState;
}

// ============================================================================
// Pure Action Discriminated Union
// ============================================================================

export type GameAction =
  | { type: 'LOAD_DECK'; seatIdx: number; cards: Omit<CardObject, 'id' | 'ownerSeat' | 'controllerSeat' | 'zone' | 'timestamp'>[]; shuffle?: boolean; startOpeningHand?: boolean }
  | { type: 'START_OPENING_HAND'; seatIdx: number; targetSeat?: number }
  | { type: 'TAKE_MULLIGAN'; seatIdx: number; promptId: string }
  | { type: 'KEEP_OPENING_HAND'; seatIdx: number; promptId: string; bottomCardIds?: string[] }
  | { type: 'DRAW_CARD'; seatIdx: number; count?: number }
  | { type: 'PLAY_LAND'; seatIdx: number; cardId: string }
  | { type: 'CAST_SPELL'; seatIdx: number; cardId: string; targets?: TargetRef[]; payMana?: boolean; autoTap?: boolean; chosenModeIdx?: number; holdPriority?: boolean }
  | { type: 'ACTIVATE_MANA_ABILITY'; seatIdx: number; cardId: string; manaType?: ManaType }
  | { type: 'ACTIVATE_ABILITY'; seatIdx: number; cardId: string; abilityIdx: number; targets?: TargetRef[]; autoTap?: boolean; holdPriority?: boolean; manaType?: ManaType }
  | { type: 'RESOLVE_SCRY_SURVEIL'; seatIdx: number; promptId: string; topIds: string[]; bottomIds: string[]; graveyardIds: string[]; shuffleAfter?: boolean }
  | { type: 'RESOLVE_HAND_CHOICE'; seatIdx: number; promptId: string; cardIds: string[] }
  | { type: 'ADD_MANA'; seatIdx: number; manaType: ManaType; amount: number }
  | { type: 'EMPTY_MANA_POOL'; seatIdx: number }
  | { type: 'PASS_PRIORITY'; seatIdx: number }
  | { type: 'TOGGLE_HOLD_PRIORITY'; seatIdx: number }
  | { type: 'TOGGLE_YIELD_TURN'; seatIdx: number }
  | { type: 'TOGGLE_YIELD_TRIGGER'; seatIdx: number; triggerKey: string }
  | { type: 'SET_STEP_STOP'; seatIdx: number; step: StepId; ownTurn?: boolean; oppTurn?: boolean }
  | { type: 'ADVANCE_STEP'; seatIdx: number }
  | { type: 'PASS_TURN'; seatIdx: number }
  | { type: 'STACK_TRIGGER'; seatIdx: number; triggerId: string; targets?: TargetRef[] }
  | { type: 'STACK_ALL_TRIGGERS'; seatIdx: number }
  | { type: 'DECLINE_TRIGGER'; seatIdx: number; triggerId: string }
  | { type: 'RESOLVE_TOP_STACK'; seatIdx: number }
  | { type: 'COUNTER_STACK_ITEM'; seatIdx: number; stackId: string; toExile?: boolean }
  | { type: 'DECLARE_ATTACKER'; seatIdx: number; cardId: string; targetKind: 'player' | 'planeswalker'; targetSeat: number; targetCardId?: string }
  | { type: 'REMOVE_ATTACKER'; seatIdx: number; cardId: string }
  | { type: 'DECLARE_BLOCKER'; seatIdx: number; blockerId: string; attackerId: string }
  | { type: 'REMOVE_BLOCKER'; seatIdx: number; blockerId: string }
  | { type: 'RESOLVE_COMBAT_DAMAGE'; seatIdx: number }
  | { type: 'TAP_CARD'; seatIdx: number; cardId: string; tapped?: boolean }
  | { type: 'UNTAP_ALL'; seatIdx: number; targetSeat?: number }
  | { type: 'SHUFFLE_LIBRARY'; seatIdx: number; targetSeat?: number }
  | { type: 'MILL_CARDS'; seatIdx: number; targetSeat?: number; count: number }
  | { type: 'MANUAL_SCRY_SURVEIL'; seatIdx: number; mode: 'scry' | 'surveil'; count: number }
  | { type: 'MOVE_CARD'; seatIdx: number; cardId: string; toZone: ZoneId; position?: 'top' | 'bottom' }
  | { type: 'ADJUST_LIFE'; seatIdx: number; targetSeat: number; delta: number }
  | { type: 'DEAL_DAMAGE'; seatIdx: number; sourceSeat: number; targetKind: 'player' | 'card'; targetSeat?: number; targetCardId?: string; amount: number; isCombat?: boolean; isInfect?: boolean; isDeathtouch?: boolean; isLifelink?: boolean; isCommander?: boolean }
  | { type: 'ADD_COUNTERS'; seatIdx: number; cardId: string; counterType: string; amount: number }
  | { type: 'ADD_PLAYER_COUNTERS'; seatIdx: number; targetSeat: number; counterType: string; amount: number }
  | { type: 'CREATE_TOKEN'; seatIdx: number; name: string; typeLine: string; power?: string; toughness?: string; colors?: Color[]; keywords?: string[]; oracleText?: string; img?: string; count?: number }
  | { type: 'ATTACH_CARD'; seatIdx: number; cardId: string; hostCardId: string | null }
  | { type: 'TRANSFORM_CARD'; seatIdx: number; cardId: string }
  | { type: 'ADD_MANUAL_CONTINUOUS_EFFECT'; seatIdx: number; effect: Omit<ActiveContinuousEffect, 'id' | 'auto' | 'timestamp'> }
  | { type: 'TOGGLE_CONTINUOUS_EFFECT'; seatIdx: number; effectId: string }
  | { type: 'REMOVE_MANUAL_CONTINUOUS_EFFECT'; seatIdx: number; effectId: string }
  | { type: 'RESOLVE_PROMPT'; seatIdx: number; promptId: string; choice: string }
  | { type: 'SPAWN_SANDBOX_CARD'; seatIdx: number; targetSeat: number; zone: ZoneId; card: Omit<CardObject, 'id' | 'ownerSeat' | 'controllerSeat' | 'zone' | 'timestamp'> }
  | { type: 'CHAT_MESSAGE'; seatIdx: number; text: string }
  | { type: 'REQUEST_ROLLBACK'; seatIdx: number; targetSeq: number; reason?: string }
  | { type: 'VOTE_ROLLBACK'; seatIdx: number; promptId: string; approve: boolean }
  | { type: 'SET_RULES_MODE'; seatIdx: number; mode: RulesMode }
  | { type: 'CONCEDE'; seatIdx: number; scope: 'game' | 'match' }
  | { type: 'OFFER_DRAW'; seatIdx: number; scope: 'game' | 'match' }
  | { type: 'RESPOND_DRAW'; seatIdx: number; accept: boolean }
  | { type: 'CHOOSE_PLAY_DRAW'; seatIdx: number; play: boolean }
  | { type: 'START_MATCH'; seatIdx: number }
  | { type: 'INSPECT_ZONE'; seatIdx: number; targetSeat: number; zone: ZoneId };

export interface ReduceResult {
  state: GameState;
  events: Array<{ type: string; detail: Record<string, unknown> }>;
  warnings: string[];
}
