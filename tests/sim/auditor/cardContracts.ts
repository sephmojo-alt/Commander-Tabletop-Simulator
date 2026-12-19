/**
 * Commander Tabletop Simulator — Card Contract Schema & Cache Loader
 *
 * Maps Scryfall/Oracle card rules into structured JSON contracts so the
 * Event-Sourced Rules Auditor can independently verify trigger cardinality,
 * reflexive triggers, intervening-if predicates, and target legality.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CardType, EventType, Zone } from '../../../src/engine/types';

export type TriggerScope =
  | 'PER_COMBAT_DECLARATION'
  | 'PER_SOURCE_ATTACK'
  | 'PER_OTHER_CREATURE_ETB'
  | 'PER_EVENT';

export type TargetStatusRequirement = 'ATTACKING' | 'BLOCKING' | 'TAPPED' | 'UNTAPPED';

export interface ContractTargetFilter {
  readonly min: number;
  readonly max: number;
  readonly zone?: Zone;
  readonly allowedKinds?: readonly ('OBJECT' | 'PLAYER' | 'STACK_ITEM')[];
  readonly types?: readonly CardType[];
  readonly excludeSelf?: boolean;
  readonly excludeTypes?: readonly CardType[];
  readonly status?: readonly TargetStatusRequirement[];
}

export interface ReflexiveTriggerContract {
  readonly costType: 'ENERGY' | 'MANA' | 'LIFE';
  readonly costAmount: number;
  readonly optional: boolean;
  readonly oracleClause: string;
  readonly targetFilter?: ContractTargetFilter;
}

export interface TriggerContract {
  readonly abilityId: string;
  readonly oracleClause: string;
  readonly eventType: EventType;
  readonly scope: TriggerScope;
  readonly controllerOnly?: boolean;
  readonly interveningIf?: string;
  readonly reflexive?: ReflexiveTriggerContract;
  readonly targetFilter?: ContractTargetFilter;
}

export interface CardContract {
  readonly cardName: string;
  readonly oracleText: string;
  readonly triggers: readonly TriggerContract[];
  readonly spellTargetFilter?: ContractTargetFilter;
}

export interface CardContractsCache {
  readonly schemaVersion: 1;
  readonly source: 'scryfall-oracle-seed';
  readonly cards: Readonly<Record<string, CardContract>>;
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CONTRACTS_PATH = path.join(THIS_DIR, 'cardContracts.json');

export function getSeededCardContracts(): CardContractsCache {
  return {
    schemaVersion: 1,
    source: 'scryfall-oracle-seed',
    cards: {
      'Guide of Souls': {
        cardName: 'Guide of Souls',
        oracleText:
          'Whenever another creature you control enters, you gain 1 life and get {E}. Whenever you attack, you may pay {E}{E}{E}. When you do, put two +1/+1 counters and a flying counter on target attacking creature. It becomes an Angel in addition to its other types.',
        triggers: [
          {
            abilityId: 'guide_etb_energy',
            oracleClause: 'Whenever another creature you control enters, you gain 1 life and get {E}.',
            eventType: EventType.EntersBattlefield,
            scope: 'PER_OTHER_CREATURE_ETB',
            controllerOnly: true,
          },
          {
            abilityId: 'guide_attack_trigger',
            oracleClause: 'Whenever you attack, you may pay {E}{E}{E}.',
            eventType: EventType.AttackersDeclared,
            scope: 'PER_COMBAT_DECLARATION',
            controllerOnly: true,
            reflexive: {
              costType: 'ENERGY',
              costAmount: 3,
              optional: true,
              oracleClause:
                'When you do, put two +1/+1 counters and a flying counter on target attacking creature. It becomes an Angel in addition to its other types.',
              targetFilter: {
                min: 1,
                max: 1,
                zone: Zone.Battlefield,
                allowedKinds: ['OBJECT'],
                types: [CardType.Creature],
                status: ['ATTACKING'],
              },
            },
          },
        ],
      },
      'Phelia, Exuberant Shepherd': {
        cardName: 'Phelia, Exuberant Shepherd',
        oracleText:
          "Flash. Whenever Phelia attacks, exile up to one other target nonland permanent. At the beginning of the next end step, return that card to the battlefield under its owner's control. If it entered under your control, put a +1/+1 counter on Phelia.",
        triggers: [
          {
            abilityId: 'phelia_attack_trigger',
            oracleClause: 'Whenever Phelia attacks, exile up to one other target nonland permanent.',
            eventType: EventType.CreatureAttacked,
            scope: 'PER_SOURCE_ATTACK',
            targetFilter: {
              min: 0,
              max: 1,
              zone: Zone.Battlefield,
              allowedKinds: ['OBJECT'],
              excludeSelf: true,
              excludeTypes: [CardType.Land],
            },
          },
        ],
      },
      'Arc Spark': {
        cardName: 'Arc Spark',
        oracleText: 'Deal 2 damage to any target.',
        triggers: [],
        spellTargetFilter: {
          min: 1,
          max: 1,
          zone: Zone.Battlefield,
          allowedKinds: ['PLAYER', 'OBJECT'],
          types: [CardType.Creature],
        },
      },
      Insight: {
        cardName: 'Insight',
        oracleText: 'Draw 2 cards.',
        triggers: [],
      },
      'Swift Scout': {
        cardName: 'Swift Scout',
        oracleText: 'Haste',
        triggers: [],
      },
      'Stalwart Bear': {
        cardName: 'Stalwart Bear',
        oracleText: '',
        triggers: [],
      },
      'Sky Striker': {
        cardName: 'Sky Striker',
        oracleText: 'Flying',
        triggers: [],
      },
      'Dryad Arbor': {
        cardName: 'Dryad Arbor',
        oracleText: '(Dryad Arbor isn\'t a spell, it\'s affected by summoning sickness, and it has "{T}: Add {G}.")',
        triggers: [],
      },
      Plains: {
        cardName: 'Plains',
        oracleText: '({T}: Add {W}.)',
        triggers: [],
      },
      Island: {
        cardName: 'Island',
        oracleText: '({T}: Add {U}.)',
        triggers: [],
      },
      Mountain: {
        cardName: 'Mountain',
        oracleText: '({T}: Add {R}.)',
        triggers: [],
      },
      Forest: {
        cardName: 'Forest',
        oracleText: '({T}: Add {G}.)',
        triggers: [],
      },
    },
  };
}

export function saveCardContracts(
  cache: CardContractsCache,
  filePath: string = DEFAULT_CONTRACTS_PATH,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
}

export function loadCardContracts(
  filePath: string = DEFAULT_CONTRACTS_PATH,
): CardContractsCache {
  if (!fs.existsSync(filePath)) {
    return getSeededCardContracts();
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw) as CardContractsCache;
}

export function findContractForCard(
  cache: CardContractsCache,
  cardName: string,
): CardContract | undefined {
  if (cache.cards[cardName]) {
    return cache.cards[cardName];
  }
  const lower = cardName.toLowerCase();
  for (const [k, v] of Object.entries(cache.cards)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return undefined;
}
