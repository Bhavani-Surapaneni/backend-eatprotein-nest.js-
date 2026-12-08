/**
 * The NestJS scorer must grade exactly like the PHP one it replaces (EP-NUT-3.0).
 * test/fixtures/health-score-parity.json was produced by the PHP engine: packaged
 * and whole foods, ghee and oils, FSSAI HFSS, and freshly cooked Indian dishes.
 */
import * as fs from 'fs';
import * as path from 'path';
import { report, SCORE_VERSION } from './health-score';

const cases: { name: string; input: any; expect: any }[] = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../../../../test/fixtures/health-score-parity.json'), 'utf8'),
);

describe('health score parity with the PHP engine', () => {
  it('is on the same score version', () => expect(SCORE_VERSION).toBe('EP-NUT-3.0'));

  it.each(cases.map((c) => [c.name, c]))('%s', (_name, c: any) => {
    const r = report(c.input);
    expect({
      eatProteinScore: r.eatProteinScore,
      grade: r.grade,
      verdict: r.verdict,
      caps: r.breakdown.caps.map((x: any) => x.code),
      floor: r.breakdown.floor?.code ?? null,
      hfss: r.fssaiHfss,
      warnings: r.warnings,
      highlights: r.highlights,
    }).toEqual(c.expect);
  });
});
