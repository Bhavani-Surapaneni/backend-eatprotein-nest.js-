/**
 * Parity harness: runs the TypeScript nutrition engine over the same
 * fixtures as the PHP harness (test/parity/README.md) and prints JSON.
 *   npx ts-node test/parity/engine-harness.ts fixtures.json health|text|calc
 */
import { readFileSync } from 'node:fs';
import * as Additives from '../../src/modules/nutrition/engine/additives';
import { benefitsFor } from '../../src/modules/nutrition/engine/advice';
import * as HealthScore from '../../src/modules/nutrition/engine/health-score';
import * as ProteinCalculator from '../../src/modules/nutrition/engine/protein-calculator';
import { hint, kitDuration, parseKit } from '../../src/modules/nutrition/engine/store-kit';
import { classifyDiet, daily } from '../../src/modules/nutrition/engine/targets-diet-portion';

const [fixturesPath, mode = 'health'] = process.argv.slice(2);
const fixtures: any[] = JSON.parse(readFileSync(fixturesPath, 'utf8'));
const out: unknown[] = [];

fixtures.forEach((f, i) => {
  if (mode === 'health') {
    const r = HealthScore.report(f);
    out.push([r, HealthScore.report(f, 'EP-NUT-2.1'), HealthScore.badge(r), benefitsFor(r, f.per100, f.transFat ?? null)]);
  } else if (mode === 'text') {
    const text = String(f.ingredients ?? '');
    out.push([
      Additives.extract(text),
      Additives.detectAllergens(text),
      Additives.describeIngredients(text),
      Additives.estimateNova(text, Additives.extract(text)),
      classifyDiet({ name: text, categoryName: 'snacks', subCategoryName: null }),
      parseKit(text),
      kitDuration(text),
      hint('fruits & vegetables', ['juices', 'chicken', 'grains', 'milk', 'dry fruits', 'vegetables'][i % 6], text),
    ]);
  } else if (mode === 'calc') {
    const age = 1 + ((i * 7) % 80);
    const weight = 10 + ((i * 13) % 110);
    const height = 80 + ((i * 11) % 120);
    const stage = [null, 'NONE', 'PREGNANT', 'LACTATING', 'BODYBUILDER'][i % 5];
    const gender = ['MALE', 'FEMALE', 'OTHER'][i % 3];
    const row: unknown[] = [ProteinCalculator.forPerson(age, stage, gender, weight, height), ProteinCalculator.personProblems(age, gender, stage, weight, height)];
    if (age >= 18) {
      row.push(
        daily({
          weightKg: weight,
          heightCm: height,
          age,
          gender,
          activityLevel: ['SEDENTARY', 'VERY_ACTIVE', 'MODERATELY_ACTIVE'][i % 3],
          goal: ['WEIGHT_LOSS', 'MAINTENANCE', 'MUSCLE_GAIN'][i % 3],
          lifeStage: stage,
        }),
      );
    }
    out.push(row);
  }
});
process.stdout.write(JSON.stringify(out));
