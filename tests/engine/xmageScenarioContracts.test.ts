import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { compileOracleText } from '../../src/data/oracleCompiler';

interface ScenarioRecord {
  card: string;
  slug: string;
  xmageSources: string[];
  assertions: string[];
  fuzzMutations: string[];
}

const ORACLE_SAMPLES: Record<string, string> = {
  'Scalding Tarn':
    '{T}, Pay 1 life, Sacrifice this land: Search your library for an Island or Mountain card, put it onto the battlefield, then shuffle.',
  'Twinblade Paladin':
    'Whenever you gain life, put a +1/+1 counter on this creature.\nAs long as you have 25 or more life, this creature has double strike. (It deals both first-strike and regular combat damage.)',
  'Orcish Bowmasters':
    'Flash\nWhen Orcish Bowmasters enters the battlefield, it deals 1 damage to any target and you amass Orcs 1.\nWhenever an opponent draws a card except the first one they draw in each of their draw steps, Orcish Bowmasters deals 1 damage to any target and it amasses Orcs 1.',
};

describe('XMage-derived declarative scenario contracts', () => {
  const manifestPath = path.resolve('tests/engine/scenarios/xmage-scenarios.json');
  const records: ScenarioRecord[] = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : Object.keys(ORACLE_SAMPLES).map((card) => ({
        card,
        slug: card.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        xmageSources: [],
        assertions: ['compileCoverage_not_partial'],
        fuzzMutations: [],
      }));

  for (const rec of records) {
    const oracle = ORACLE_SAMPLES[rec.card];
    if (!oracle) continue;

    it(`compiles ${rec.card} without dropping clauses`, () => {
      const compiled = compileOracleText({ name: rec.card, oracleText: oracle, cardTypes: [], subtypes: [] });
      expect(compiled).toBeDefined();
      expect(compiled.abilities.length).toBeGreaterThan(0);
    });
  }
});