import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCardContracts } from './auditor/cardContracts';
import { runAuditedGame } from './auditor/cli';
import type { AuditFailureDump } from './auditor/report';

const REGRESSIONS_DIR = path.join('tests', 'sim', 'regressions');

function findAuditRegressionFiles(): readonly string[] {
  if (!fs.existsSync(REGRESSIONS_DIR)) {
    return [];
  }
  return fs
    .readdirSync(REGRESSIONS_DIR)
    .filter((f) => /^audit-\d+\.json$/i.test(f))
    .sort()
    .map((f) => path.join(REGRESSIONS_DIR, f));
}

describe('Auditor Regression Seeds (tests/sim/regressions/audit-*.json)', () => {
  const files = findAuditRegressionFiles();

  if (files.length === 0) {
    it('passes cleanly when no audit-*.json regression dumps are present yet', () => {
      expect(files).toEqual([]);
    });
  } else {
    const contracts = loadCardContracts();
    it.each(files)('re-audits %s with 0 violations', (filePath) => {
      const dump = JSON.parse(fs.readFileSync(filePath, 'utf8')) as AuditFailureDump;
      const res = runAuditedGame({
        format: dump.format,
        seed: dump.seed,
        maxTurns: 120,
        check: dump.check,
        bot: 'heuristic',
        contracts,
        reportOnly: true,
        failureOutputDir: REGRESSIONS_DIR,
      });
      expect(res.violations).toEqual([]);
    });
  }
});
