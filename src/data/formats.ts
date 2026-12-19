/**
 * Commander Tabletop Simulator — Format Specifications
 *
 * Architecture Boundary (/src/data): Pure format metadata and validation rules.
 * Aligns UI format IDs (EDH4, CALI, DUEL60) with rules engine GameFormat values.
 */

import type { GameConfig, GameFormat } from '../engine/types';

export type ConfiguredFormatId =
  | 'EDH4'
  | 'CALI'
  | 'DUEL60'
  | 'COMMANDER_4P'
  | 'COMMANDER_2P'
  | 'STANDARD_2P'
  | 'MODERN'
  | 'PIONEER'
  | 'LEGACY';

export interface FormatSpec {
  readonly id: ConfiguredFormatId;
  readonly label: string;
  readonly engineFormat: GameFormat;
  readonly playerCount: 2 | 4;
  readonly startingLife: number;
  readonly firstPlayerSkipsDraw: boolean;
  readonly hasCommander: boolean;
  readonly hasSideboard: boolean;
  readonly minCommanders: number;
  readonly maxCommanders: number;
  /** For Commander formats: exact combined total (commanders + library === 100). */
  readonly exactTotalWithCommanders: number | null;
  readonly minMaindeckSize: number;
  readonly minSideboardSize: number;
  readonly maxSideboardSize: number;
}

export const FORMAT_SPECS: Readonly<Record<ConfiguredFormatId, FormatSpec>> = {
  EDH4: {
    id: 'EDH4',
    label: 'EDH 4-Pod',
    engineFormat: 'COMMANDER_4P',
    playerCount: 4,
    startingLife: 40,
    firstPlayerSkipsDraw: false,
    hasCommander: true,
    hasSideboard: false,
    minCommanders: 1,
    maxCommanders: 2,
    exactTotalWithCommanders: 100,
    minMaindeckSize: 98,
    minSideboardSize: 0,
    maxSideboardSize: 0,
  },
  CALI: {
    id: 'CALI',
    label: 'Cali Commander',
    engineFormat: 'COMMANDER_2P',
    playerCount: 2,
    startingLife: 30,
    firstPlayerSkipsDraw: true,
    hasCommander: true,
    hasSideboard: false,
    minCommanders: 1,
    maxCommanders: 2,
    exactTotalWithCommanders: 100,
    minMaindeckSize: 98,
    minSideboardSize: 0,
    maxSideboardSize: 0,
  },
  DUEL60: {
    id: 'DUEL60',
    label: '1v1 60-Card',
    engineFormat: 'STANDARD_2P',
    playerCount: 2,
    startingLife: 20,
    firstPlayerSkipsDraw: true,
    hasCommander: false,
    hasSideboard: true,
    minCommanders: 0,
    maxCommanders: 0,
    exactTotalWithCommanders: null,
    minMaindeckSize: 60,
    minSideboardSize: 0,
    maxSideboardSize: 15,
  },
  COMMANDER_4P: {
    id: 'COMMANDER_4P',
    label: 'Commander 4-Player',
    engineFormat: 'COMMANDER_4P',
    playerCount: 4,
    startingLife: 40,
    firstPlayerSkipsDraw: false,
    hasCommander: true,
    hasSideboard: false,
    minCommanders: 1,
    maxCommanders: 2,
    exactTotalWithCommanders: 100,
    minMaindeckSize: 98,
    minSideboardSize: 0,
    maxSideboardSize: 0,
  },
  COMMANDER_2P: {
    id: 'COMMANDER_2P',
    label: 'Commander 2-Player',
    engineFormat: 'COMMANDER_2P',
    playerCount: 2,
    startingLife: 40,
    firstPlayerSkipsDraw: true,
    hasCommander: true,
    hasSideboard: false,
    minCommanders: 1,
    maxCommanders: 2,
    exactTotalWithCommanders: 100,
    minMaindeckSize: 98,
    minSideboardSize: 0,
    maxSideboardSize: 0,
  },
  STANDARD_2P: {
    id: 'STANDARD_2P',
    label: 'Standard 60-Card',
    engineFormat: 'STANDARD_2P',
    playerCount: 2,
    startingLife: 20,
    firstPlayerSkipsDraw: true,
    hasCommander: false,
    hasSideboard: true,
    minCommanders: 0,
    maxCommanders: 0,
    exactTotalWithCommanders: null,
    minMaindeckSize: 60,
    minSideboardSize: 0,
    maxSideboardSize: 15,
  },
  MODERN: {
    id: 'MODERN',
    label: 'Modern 60-Card',
    engineFormat: 'STANDARD_2P',
    playerCount: 2,
    startingLife: 20,
    firstPlayerSkipsDraw: true,
    hasCommander: false,
    hasSideboard: true,
    minCommanders: 0,
    maxCommanders: 0,
    exactTotalWithCommanders: null,
    minMaindeckSize: 60,
    minSideboardSize: 0,
    maxSideboardSize: 15,
  },
  PIONEER: {
    id: 'PIONEER',
    label: 'Pioneer 60-Card',
    engineFormat: 'STANDARD_2P',
    playerCount: 2,
    startingLife: 20,
    firstPlayerSkipsDraw: true,
    hasCommander: false,
    hasSideboard: true,
    minCommanders: 0,
    maxCommanders: 0,
    exactTotalWithCommanders: null,
    minMaindeckSize: 60,
    minSideboardSize: 0,
    maxSideboardSize: 15,
  },
  LEGACY: {
    id: 'LEGACY',
    label: 'Legacy 60-Card',
    engineFormat: 'STANDARD_2P',
    playerCount: 2,
    startingLife: 20,
    firstPlayerSkipsDraw: true,
    hasCommander: false,
    hasSideboard: true,
    minCommanders: 0,
    maxCommanders: 0,
    exactTotalWithCommanders: null,
    minMaindeckSize: 60,
    minSideboardSize: 0,
    maxSideboardSize: 15,
  },
};

export function getFormatSpec(formatId: ConfiguredFormatId): FormatSpec {
  return FORMAT_SPECS[formatId];
}

export function getEngineConfigOverridesForFormat(
  formatId: ConfiguredFormatId,
): Partial<GameConfig> {
  const spec = FORMAT_SPECS[formatId];
  return {
    format: spec.engineFormat,
    startingLife: spec.startingLife,
    skipFirstTurnDrawForStartingPlayer: spec.firstPlayerSkipsDraw,
  };
}
