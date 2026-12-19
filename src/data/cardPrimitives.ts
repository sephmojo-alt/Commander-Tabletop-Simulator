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
  CounterType,
  EffectDuration,
  EffectPrimitiveKind,
  EventType,
  Keyword,
  Layer,
  Supertype,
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
        text: 'Whenever Phelia attacks, exile up to one other target nonland permanent.',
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
