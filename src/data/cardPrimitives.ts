/**
 * Commander Tabletop Simulator — Card Primitive Definitions
 *
 * Architecture Boundary (/src/data): Maps card oracle text to structured engine
 * primitives (never hardcoded in /src/engine).
 */

import { parseManaCost } from '../engine/mana';
import {
  AbilityKind,
  CardType,
  Color,
  CostComponentKind,
  CounterType,
  EffectDuration,
  EffectPrimitiveKind,
  EventType,
  Keyword,
  Layer,
  ManaType,
  ReplacementActionKind,
  ReplacementKind,
  Supertype,
  TurnStep,
  Zone,
  type CardCharacteristics,
} from '../engine/types';

/**
 * Guide of Souls ({W}, 1/2 Human Cleric — MH3):
 * 1) Whenever another creature you control enters, you gain 1 life and get {E}.
 * 2) Whenever you attack, you may pay {E}{E}{E}. When you do, put two +1/+1 counters
 *    and a flying counter on target attacking creature. It becomes an Angel in addition
 *    to its other types.
 *
 * Note: "Whenever you attack" binds to `EventType.AttackersDeclared` (batch event
 * emitted ONCE per combat declaration with >=1 attacker), NEVER `CreatureAttacked`.
 * Paying {E}{E}{E} queues a single Rule 603.12 reflexive trigger via `PayEnergyReflexive`.
 */
export function createGuideOfSouls(): CardCharacteristics {
  return {
    name: 'Guide of Souls',
    manaCost: parseManaCost('{W}'),
    manaValue: 1,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Human', 'Cleric'],
    oracleText:
      'Whenever another creature you control enters, you gain 1 life and get {E}. Whenever you attack, you may pay {E}{E}{E}. When you do, put two +1/+1 counters and a flying counter on target attacking creature. It becomes an Angel in addition to its other types.',
    abilities: [
      {
        id: 'guide_etb_energy',
        kind: AbilityKind.Triggered,
        text: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
        condition: {
          eventType: EventType.EntersBattlefield,
          controllerRelation: 'SELF',
          sourceFilter: {
            zones: [Zone.Battlefield],
            cardTypes: [CardType.Creature],
            controllerRelation: 'SELF',
            excludeSource: true,
          },
        },
        targetSpecs: [],
        effects: [
          { kind: EffectPrimitiveKind.GainLife, recipient: { kind: 'CONTROLLER' }, amount: 1 },
          { kind: EffectPrimitiveKind.GainEnergy, recipient: { kind: 'CONTROLLER' }, amount: 1 },
        ],
      },
      {
        id: 'guide_attack_trigger',
        kind: AbilityKind.Triggered,
        text: 'Whenever you attack, you may pay {E}{E}{E}. When you do, put two +1/+1 counters and a flying counter on target attacking creature. It becomes an Angel in addition to its other types.',
        condition: {
          eventType: EventType.AttackersDeclared,
          controllerRelation: 'SELF',
        },
        targetSpecs: [],
        optional: true,
        effects: [
          {
            kind: EffectPrimitiveKind.PayEnergyReflexive,
            energyCost: 3,
            optional: true,
            reflexiveName: 'Guide of Souls reflexive buff',
            reflexiveTargetSpecs: [
              {
                id: 'guide_attacking_creature',
                allowedKinds: ['OBJECT'],
                objectFilter: {
                  zones: [Zone.Battlefield],
                  cardTypes: [CardType.Creature],
                  isAttacking: true,
                },
                minTargets: 1,
                maxTargets: 1,
              },
            ],
            reflexiveEffects: [
              {
                kind: EffectPrimitiveKind.AddCounter,
                recipient: { kind: 'TARGET', targetIndex: 0 },
                counterType: CounterType.PlusOnePlusOne,
                amount: 2,
              },
              {
                kind: EffectPrimitiveKind.AddCounter,
                recipient: { kind: 'TARGET', targetIndex: 0 },
                counterType: 'FLYING',
                amount: 1,
              },
              {
                kind: EffectPrimitiveKind.ApplyContinuousEffect,
                effectTemplate: {
                  layer: Layer.L4_Type,
                  duration: EffectDuration.Permanent,
                  filter: { objectIds: [] },
                  operation: {
                    layer: Layer.L4_Type,
                    addSubtypes: ['Angel'],
                  },
                },
              },
              {
                kind: EffectPrimitiveKind.ApplyContinuousEffect,
                effectTemplate: {
                  layer: Layer.L6_Ability,
                  duration: EffectDuration.Permanent,
                  filter: { objectIds: [] },
                  operation: {
                    layer: Layer.L6_Ability,
                    addKeywords: [Keyword.Flying],
                  },
                },
              },
            ],
          },
        ],
      },
    ],
    keywords: [],
    power: 1,
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

/**
 * Phelia, Exuberant Shepherd ({1}{W}, 2/2 Legendary Dog — MH3):
 * Flash.
 * Whenever Phelia attacks, exile up to one other target nonland permanent.
 * At the beginning of the next end step, return that card to the battlefield under
 * its owner's control. If it entered under your control, put a +1/+1 counter on Phelia.
 *
 * Note:
 * - Binds to `EventType.CreatureAttacked` with `triggerOnSelfOnly: true` -> fires ONCE when Phelia attacks.
 * - TargetSpec strictly enforces:
 *   - `zones: [Zone.Battlefield]`
 *   - `excludeCardTypes: [CardType.Land]` (rejects all lands, including animated creature-lands!)
 *   - `excludeSource: true` (rejects Phelia itself!)
 *   - `minTargets: 0, maxTargets: 1` (allows 0 targets — "up to one")
 */
export function createPheliaExuberantShepherd(): CardCharacteristics {
  return {
    name: 'Phelia, Exuberant Shepherd',
    manaCost: parseManaCost('{1}{W}'),
    manaValue: 2,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [Supertype.Legendary],
    cardTypes: [CardType.Creature],
    subtypes: ['Dog'],
    oracleText:
      'Flash. Whenever Phelia attacks, exile up to one other target nonland permanent. At the beginning of the next end step, return that card to the battlefield under its owner\'s control. If it entered under your control, put a +1/+1 counter on Phelia.',
    abilities: [
      {
        id: 'phelia_attack_trigger',
        kind: AbilityKind.Triggered,
        text: "Whenever Phelia attacks, exile up to one other target nonland permanent. At the beginning of the next end step, return that card to the battlefield under its owner's control. If it entered under your control, put a +1/+1 counter on Phelia.",
        condition: {
          eventType: EventType.CreatureAttacked,
          triggerOnSelfOnly: true,
        },
        targetSpecs: [
          {
            id: 'phelia_exile_target',
            allowedKinds: ['OBJECT'],
            objectFilter: {
              zones: [Zone.Battlefield],
              excludeCardTypes: [CardType.Land],
              excludeSource: true,
            },
            minTargets: 0,
            maxTargets: 1,
          },
        ],
        effects: [
          {
            kind: EffectPrimitiveKind.Exile,
            recipient: { kind: 'TARGET', targetIndex: 0 },
            returnAtNextEndStep: true,
            putCounterOnSourceIfOwnReturn: true,
          },
        ],
      },
    ],
    keywords: [Keyword.Flash],
    power: 2,
    toughness: 2,
    loyalty: null,
    defense: null,
  };
}

/**
 * Ocelot Pride ({W}, 1/1 Cat — MH3):
 * First strike, lifelink.
 * At the beginning of your end step, if you gained life this turn, create a 1/1 white Cat creature token.
 */
export function createOcelotPride(): CardCharacteristics {
  const catToken: CardCharacteristics = {
    name: 'Cat',
    manaCost: null,
    manaValue: 0,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Cat'],
    oracleText: '',
    abilities: [],
    keywords: [],
    power: 1,
    toughness: 1,
    loyalty: null,
    defense: null,
  };

  return {
    name: 'Ocelot Pride',
    manaCost: parseManaCost('{W}'),
    manaValue: 1,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Creature],
    subtypes: ['Cat'],
    oracleText:
      'First strike, lifelink. At the beginning of your end step, if you gained life this turn, create a 1/1 white Cat creature token.',
    abilities: [
      {
        id: 'ocelot_end_step_cat',
        kind: AbilityKind.Triggered,
        text: 'At the beginning of your end step, if you gained life this turn, create a 1/1 white Cat creature token.',
        condition: {
          eventType: EventType.StepChanged,
          step: TurnStep.EndStep,
          controllerRelation: 'SELF',
          interveningIf: { kind: 'CONTROLLER_GAINED_LIFE_THIS_TURN' },
        },
        targetSpecs: [],
        effects: [
          {
            kind: EffectPrimitiveKind.CreateToken,
            recipient: { kind: 'CONTROLLER' },
            token: { count: 1, characteristics: catToken },
          },
        ],
      },
    ],
    keywords: [Keyword.FirstStrike, Keyword.Lifelink],
    power: 1,
    toughness: 1,
    loyalty: null,
    defense: null,
  };
}

/**
 * Rest in Peace ({1}{W}, Enchantment):
 * CR 614 replacement effect: If a creature would die, exile it instead.
 */
export function createRestInPeace(): CardCharacteristics {
  return {
    name: 'Rest in Peace',
    manaCost: parseManaCost('{1}{W}'),
    manaValue: 2,
    colors: [Color.White],
    colorIdentity: [Color.White],
    supertypes: [],
    cardTypes: [CardType.Enchantment],
    subtypes: [],
    oracleText: 'If a creature would die, exile it instead.',
    abilities: [
      {
        id: 'rip_exile_instead_of_die',
        kind: AbilityKind.Static,
        text: 'If a creature would die, exile it instead.',
        replacementEffects: [
          {
            appliesToEvent: EventType.ZoneChanged,
            kind: ReplacementKind.Replace,
            fromZone: Zone.Battlefield,
            toZones: [Zone.Graveyard],
            filter: { cardTypes: [CardType.Creature] },
            action: ReplacementActionKind.RedirectZone,
            destinationZone: Zone.Exile,
            optional: false,
            duration: EffectDuration.WhileOnBattlefield,
          },
        ],
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

/**
 * Winota, Joiner of Forces ({2}{R}{W}, 4/4 Legendary Human Warrior):
 * Whenever one or more non-Human creatures you control attack, trigger once.
 */
export function createWinotaJoinerOfForces(): CardCharacteristics {
  return {
    name: 'Winota, Joiner of Forces',
    manaCost: parseManaCost('{2}{R}{W}'),
    manaValue: 4,
    colors: [Color.Red, Color.White],
    colorIdentity: [Color.Red, Color.White],
    supertypes: [Supertype.Legendary],
    cardTypes: [CardType.Creature],
    subtypes: ['Human', 'Warrior'],
    oracleText:
      'Whenever one or more non-Human creatures you control attack, look at the top six cards of your library. You may put a Human creature card from among them onto the battlefield tapped and attacking. It gains indestructible until end of turn. Put the rest of the cards on the bottom of your library in a random order.',
    abilities: [
      {
        id: 'winota_nonhuman_attack',
        kind: AbilityKind.Triggered,
        text: 'Whenever one or more non-Human creatures you control attack, look at the top six cards of your library. You may put a Human creature card from among them onto the battlefield tapped and attacking. It gains indestructible until end of turn. Put the rest of the cards on the bottom of your library in a random order.',
        condition: {
          eventType: EventType.AttackersDeclared,
          controllerRelation: 'SELF',
          attackerFilter: {
            cardTypes: [CardType.Creature],
            excludeSubtypes: ['Human'],
          },
        },
        targetSpecs: [],
        effects: [
          {
            kind: EffectPrimitiveKind.LookAtTopPutOntoBattlefield,
            count: 6,
            filter: {
              cardTypes: [CardType.Creature],
              subtypes: ['Human'],
            },
            tapped: true,
            attacking: true,
            grantKeywordsUntilEndOfTurn: [Keyword.Indestructible],
            restDestination: 'BOTTOM_RANDOM',
          },
        ],
      },
    ],
    keywords: [],
    power: 4,
    toughness: 4,
    loyalty: null,
    defense: null,
  };
}

/**
 * Blood Moon ({2}{R}, Enchantment):
 * Rule 613 Layer 4 / 305.7: Nonbasic lands are Mountains.
 */
export function createBloodMoon(): CardCharacteristics {
  return {
    name: 'Blood Moon',
    manaCost: parseManaCost('{2}{R}'),
    manaValue: 3,
    colors: [Color.Red],
    colorIdentity: [Color.Red],
    supertypes: [],
    cardTypes: [CardType.Enchantment],
    subtypes: [],
    oracleText: 'Nonbasic lands are Mountains.',
    abilities: [
      {
        id: 'blood_moon_layer4',
        kind: AbilityKind.Static,
        text: 'Nonbasic lands are Mountains.',
        continuousEffects: [
          {
            layer: Layer.L4_Type,
            duration: EffectDuration.WhileOnBattlefield,
            filter: {
              zones: [Zone.Battlefield],
              cardTypes: [CardType.Land],
              excludeSupertypes: [Supertype.Basic],
            },
            operation: {
              layer: Layer.L4_Type,
              setSubtypes: ['Mountain'],
              isBasicLandTypeOverride: true,
            },
          },
        ],
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

/**
 * Galvanic Discharge ({R}, Instant — MH3):
 * Choose target creature or planeswalker. You get {E}{E}{E}, then you may pay any amount of {E}.
 * Galvanic Discharge deals that much damage to that permanent.
 */
export function createGalvanicDischarge(): CardCharacteristics {
  return {
    name: 'Galvanic Discharge',
    manaCost: parseManaCost('{R}'),
    manaValue: 1,
    colors: [Color.Red],
    colorIdentity: [Color.Red],
    supertypes: [],
    cardTypes: [CardType.Instant],
    subtypes: [],
    oracleText:
      'Choose target creature or planeswalker. You get {E}{E}{E}, then you may pay any amount of {E}. Galvanic Discharge deals that much damage to that permanent.',
    abilities: [
      {
        id: 'galvanic_discharge_spell',
        kind: AbilityKind.Spell,
        text: 'Choose target creature or planeswalker. You get {E}{E}{E}, then you may pay any amount of {E}. Galvanic Discharge deals that much damage to that permanent.',
        targetSpecs: [
          {
            id: 'galvanic_target',
            allowedKinds: ['OBJECT'],
            objectFilter: {
              zones: [Zone.Battlefield],
              cardTypes: [CardType.Creature, CardType.Planeswalker],
            },
            minTargets: 1,
            maxTargets: 1,
          },
        ],
        effects: [
          { kind: EffectPrimitiveKind.GainEnergy, recipient: { kind: 'CONTROLLER' }, amount: 3 },
          {
            kind: EffectPrimitiveKind.OptionalPayEnergy,
            sourceName: 'Galvanic Discharge',
            variableEffects: [
              {
                kind: EffectPrimitiveKind.DealDamage,
                recipient: { kind: 'TARGET', targetIndex: 0 },
                amount: 0,
                useXValue: true,
              },
            ],
          },
        ],
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}

/**
 * Simic Growth Chamber (Land — Ravnica):
 * This land enters tapped.
 * When this land enters, return a land you control to its owner's hand.
 * {T}: Add {G}{U}.
 */
export function createSimicGrowthChamber(): CardCharacteristics {
  return {
    name: 'Simic Growth Chamber',
    manaCost: null,
    manaValue: 0,
    colors: [],
    colorIdentity: [Color.Green, Color.Blue],
    supertypes: [],
    cardTypes: [CardType.Land],
    subtypes: [],
    oracleText:
      "This land enters tapped.\nWhen this land enters, return a land you control to its owner's hand.\n{T}: Add {G}{U}.",
    abilities: [
      {
        id: 'sgc_etb_bounce',
        kind: AbilityKind.Triggered,
        text: "When this land enters, return a land you control to its owner's hand.",
        condition: {
          eventType: EventType.EntersBattlefield,
          triggerOnSelfOnly: true,
        },
        targetSpecs: [],
        effects: [
          {
            kind: EffectPrimitiveKind.ChooseAndReturnToHand,
            sourceName: 'Simic Growth Chamber',
            filter: {
              zones: [Zone.Battlefield],
              cardTypes: [CardType.Land],
              controllerRelation: 'SELF',
            },
          },
        ],
      },
      {
        id: 'sgc_mana',
        kind: AbilityKind.Mana,
        text: '{T}: Add {G}{U}.',
        costs: [{ kind: CostComponentKind.TapSource }],
        produces: { [ManaType.Green]: 1, [ManaType.Blue]: 1 },
      },
    ],
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    defense: null,
  };
}
