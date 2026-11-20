import { listJoin, localeCompare, unique } from '../core/js';
import { energySplit, proteinDensity, scaleMacros } from './nutrition-engine';

/* ───────────── Benefits (Engine/Benefits.php) ───────────── */

const HIGH_PROTEIN_ENERGY_PCT = 20;
const HIGH_FIBER_G = 6;
const SOURCE_OF_FIBER_G = 3;
const TRANS_FAT_LIMIT = 0.2;
const WEIGHT_MAX_KCAL = 400;

const benefitJoin = (items: string[]) => (items.length <= 1 ? items.join('') : listJoin(items));

/** Customer-facing benefits backed by thresholds the health report already uses. */
export function benefitsFor(report: Record<string, any>, per100: Record<string, any>, transFat: number | null) {
  const benefits: Array<{ code: string; title: string; description: string; basis: string[] }> = [];
  const unit = '100 g';
  const proteinPct = per100.calories > 0 ? (per100.protein * 4 * 100) / per100.calories : 0;
  const highProtein = proteinPct >= HIGH_PROTEIN_ENERGY_PCT;
  const fiber: number | null = per100.fiber ?? null;
  const lights = report.trafficLights;
  if (highProtein) {
    benefits.push({
      code: 'MUSCLE',
      title: 'Builds Muscle Mass',
      description: `High in protein (${per100.protein} g per ${unit}). Protein contributes to the growth and maintenance of muscle mass.`,
      basis: [`${Math.round(proteinPct)}% of energy from protein`],
    });
  }
  if (fiber !== null && fiber >= SOURCE_OF_FIBER_G) {
    const high = fiber >= HIGH_FIBER_G;
    benefits.push({
      code: 'FIBER',
      title: high ? 'Rich in Fiber' : 'Source of Fiber',
      description: `${high ? 'High in' : 'Contains'} dietary fibre (${fiber} g per ${unit}), which supports regular digestion.`,
      basis: [`${fiber} g fibre per ${unit}`],
    });
  }
  if (
    lights.saturatedFat.level === 'LOW' &&
    lights.salt.level === 'LOW' &&
    (lights.sugar.level === 'LOW' || lights.sugar.level === 'MEDIUM') &&
    transFat !== null &&
    transFat <= TRANS_FAT_LIMIT &&
    (report.nova?.group ?? null) !== 4
  ) {
    benefits.push({
      code: 'HEART',
      title: 'Good for Heart Health',
      description: 'Low in saturated fat and salt, with no significant trans fat — the things a heart-healthy diet limits.',
      basis: ['Low saturated fat', 'Low salt', `${transFat} g trans fat per ${unit}`],
    });
  }
  if (highProtein && fiber !== null && fiber >= SOURCE_OF_FIBER_G && lights.sugar.level === 'LOW' && per100.calories < WEIGHT_MAX_KCAL) {
    benefits.push({
      code: 'WEIGHT',
      title: 'Supports Weight Management',
      description: 'Protein and fibre are filling, and it is low in sugar — useful when you are managing your weight.',
      basis: ['High protein', `${fiber} g fibre per ${unit}`, 'Low sugar'],
    });
  }
  const significant = (report.micronutrients as Array<{ significant: boolean; name: string; rdaPct: number }>).filter((m) => m.significant);
  if (significant.length) {
    const names = significant.slice(0, 3).map((m) => m.name);
    benefits.push({
      code: 'MICRONUTRIENTS',
      title: significant.length > 1 ? 'Rich in Vitamins & Minerals' : `Source of ${names[0]}`,
      description: `Gives at least 15% of your daily ${benefitJoin(names)} per ${unit}.`,
      basis: significant.map((m) => `${m.name}: ${m.rdaPct}% RDA`),
    });
  }
  return benefits;
}

/* ───────────── Insights (Engine/Insights.php) ───────────── */

const pct = (a: number, b: number) => (b > 0 ? Math.round((a * 100) / b) : 0);

/** Plain-language feedback on a day of eating (stable codes + params + English message). */
export function dayInsights(eaten: Record<string, any>, targets: Record<string, any>) {
  const insights: Array<Record<string, unknown>> = [];
  if (eaten.calories == 0) {
    return [
      {
        level: 'TIP',
        code: 'NOTHING_LOGGED',
        params: { protein: targets.protein },
        message: `Nothing logged yet. Your protein goal today is ${targets.protein} g.`,
      },
    ];
  }
  const proteinLeft = Math.round((targets.protein - eaten.protein) * 10) / 10;
  if (proteinLeft <= 0) {
    insights.push({
      level: 'SUCCESS',
      code: 'PROTEIN_GOAL_MET',
      params: { protein: eaten.protein, target: targets.protein },
      message: `Protein goal reached: ${eaten.protein} g of ${targets.protein} g.`,
    });
  } else {
    const done = pct(eaten.protein, targets.protein);
    insights.push({
      level: 'TIP',
      code: 'PROTEIN_REMAINING',
      params: { remaining: proteinLeft, percent: done },
      message: `${proteinLeft} g protein to go (${done}% done).`,
    });
  }
  const caloriePct = pct(eaten.calories, targets.calories);
  if (caloriePct > 110) {
    const over = Math.round(eaten.calories - targets.calories);
    insights.push({ level: 'WARNING', code: 'CALORIES_OVER', params: { over, percent: caloriePct }, message: `You are ${over} kcal over today's target.` });
  } else if (caloriePct >= 90) {
    insights.push({ level: 'SUCCESS', code: 'CALORIES_ON_TARGET', params: { percent: caloriePct }, message: `Calories on target (${caloriePct}%).` });
  }
  if (caloriePct >= 30) {
    const split = energySplit(eaten as any);
    if (split.proteinPct < 15 && proteinLeft > 0) {
      insights.push({
        level: 'TIP',
        code: 'LOW_PROTEIN_SHARE',
        params: { proteinPct: split.proteinPct },
        message: `Only ${split.proteinPct}% of your calories came from protein. Add a protein-rich food to your next meal.`,
      });
    }
    if (split.fatPct > 40) {
      insights.push({
        level: 'WARNING',
        code: 'HIGH_FAT_SHARE',
        params: { fatPct: split.fatPct },
        message: `${split.fatPct}% of your calories came from fat today — consider leaner options.`,
      });
    }
  }
  const fiber = eaten.fiber ?? 0;
  const fiberTarget = targets.fiber ?? null;
  if (fiberTarget && fiber > 0 && pct(fiber, fiberTarget) < 50 && caloriePct >= 70) {
    insights.push({
      level: 'TIP',
      code: 'LOW_FIBER',
      params: { fiber, target: fiberTarget },
      message: `Fiber is low (${eaten.fiber ?? null} g of ${fiberTarget} g). Add vegetables, fruit or millets.`,
    });
  }
  return insights;
}

/* ───────────── Recommend (Engine/Recommend.php) ───────────── */

export const MEALS = ['BREAKFAST', 'LUNCH', 'SNACKS', 'DINNER'] as const;
export const MEAL_SHARE: Record<string, number> = { BREAKFAST: 0.25, LUNCH: 0.35, SNACKS: 0.1, DINNER: 0.3 };
const MIN_PORTION_G = 30;
const ITEM_SHARE_OF_MEAL = 0.5;
const MAX_PER_SUBCATEGORY = 2;
const REC_WEIGHTS: Record<string, { protein: number; density: number; calories: number }> = {
  MUSCLE_GAIN: { protein: 0.5, density: 0.3, calories: 0.2 },
  WEIGHT_LOSS: { protein: 0.25, density: 0.45, calories: 0.3 },
  MAINTENANCE: { protein: 0.35, density: 0.35, calories: 0.3 },
};

function maxPortion(per100g: { protein: number; calories: number }): number {
  if (per100g.protein >= 60) return 40;
  if (per100g.calories >= 450) return 40;
  if (per100g.calories >= 300) return 75;
  return 350;
}

const roundStep = (value: number, step: number) => Math.round(value / step) * step;

export interface Candidate {
  productId: number;
  name: string;
  imagePath: string | null;
  subCategoryId: number | null;
  per100g: { calories: number; protein: number; carbs: number; fat: number; fiber?: number | null; sugar?: number | null };
  labels: string[];
  servingGrams: number | null;
  meals: string[];
}

/** A sensible portion for one sitting, given the calories to spend. */
export function suggestPortion(food: Candidate, kcalBudget: number): number {
  if (food.servingGrams) return food.servingGrams;
  const max = maxPortion(food.per100g);
  const kcalPerGram = food.per100g.calories / 100;
  let grams = kcalPerGram > 0 ? kcalBudget / kcalPerGram : max;
  grams = Math.min(Math.max(grams, MIN_PORTION_G), max);
  return roundStep(grams, grams < 100 ? 5 : 10);
}

export function recommend(input: {
  candidates: Candidate[];
  remaining: { calories: number; protein: number };
  targets: { calories: number };
  goal: string;
  meal?: string | null;
  limit?: number;
}) {
  const meal = input.meal ?? null;
  const limit = input.limit ?? 10;
  const w = REC_WEIGHTS[input.goal];
  const mealShare = meal ? MEAL_SHARE[meal] : 0.25;
  const kcalBudget = Math.max(100, Math.min(input.targets.calories * mealShare * ITEM_SHARE_OF_MEAL, Math.max(input.remaining.calories, 0)));
  const proteinNeeded = Math.max(input.remaining.protein, 0);
  const scored = input.candidates.map((food) => {
    const grams = suggestPortion(food, kcalBudget);
    const nutrition = scaleMacros({ ...food.per100g, basisGrams: 100 } as any, grams);
    const density = proteinDensity(food.per100g as any);
    const proteinFit = proteinNeeded > 0 ? Math.min(nutrition.protein / proteinNeeded, 1) : 0;
    const densityFit = Math.min(density / 25, 1);
    const calorieFit = nutrition.calories <= kcalBudget ? 1 : kcalBudget / nutrition.calories;
    const mealFit = meal && food.meals.includes(meal) ? 0.1 : 0;
    const score = w.protein * proteinFit + w.density * densityFit + w.calories * calorieFit + mealFit;
    return {
      productId: food.productId,
      name: food.name,
      imagePath: food.imagePath,
      subCategoryId: food.subCategoryId,
      grams,
      nutrition,
      score: Math.round(score * 100),
      reasons: explainPick(food, nutrition, density, proteinNeeded, kcalBudget, meal),
    };
  });
  const order = scored.map((_, i) => i).sort((a, b) => scored[b].score - scored[a].score || localeCompare(scored[a].name, scored[b].name) || a - b);
  const perGroup = new Map<string, number>();
  const picked: Array<Omit<(typeof scored)[number], 'subCategoryId'>> = [];
  for (const i of order) {
    const { subCategoryId: group, ...suggestion } = scored[i];
    const key = group === null ? 'null' : String(group);
    const used = perGroup.get(key) ?? 0;
    if (group !== null && used >= MAX_PER_SUBCATEGORY) continue;
    perGroup.set(key, used + 1);
    picked.push(suggestion);
    if (picked.length === limit) break;
  }
  return picked;
}

function explainPick(food: Candidate, portion: { protein: number; calories: number }, density: number, proteinNeeded: number, kcalBudget: number, meal: string | null) {
  const reasons: Array<{ code: string; params: Record<string, unknown>; message: string }> = [];
  if (proteinNeeded > 0 && portion.protein > 0) {
    const p = Math.min(100, Math.round((portion.protein * 100) / proteinNeeded));
    reasons.push({ code: 'COVERS_PROTEIN_GAP', params: { protein: portion.protein, percent: p }, message: `${portion.protein} g protein — ${p}% of what you still need today` });
  }
  if (density >= 10) reasons.push({ code: 'PROTEIN_DENSE', params: { density }, message: `Protein-rich: ${density} g protein per 100 kcal` });
  if (portion.calories <= kcalBudget) {
    reasons.push({ code: 'FITS_CALORIES', params: { calories: portion.calories, budget: Math.round(kcalBudget) }, message: `${portion.calories} kcal — fits this meal` });
  }
  if (meal && food.meals.includes(meal)) reasons.push({ code: 'GOOD_FOR_MEAL', params: { meal }, message: `A popular ${meal.toLowerCase()} choice` });
  for (const label of ['LOW_CARB', 'ZERO_CARB', 'HIGH_FIBER', 'LOW_FAT']) {
    if (food.labels.includes(label)) {
      const text = label.replace('_', ' ').toLowerCase();
      reasons.push({ code: label, params: {}, message: text.charAt(0).toUpperCase() + text.slice(1) });
    }
  }
  return reasons;
}

/* ───────────── ScoreChange (Engine/ScoreChange.php) ───────────── */

interface Snapshot {
  scoreVersion: string;
  score: number;
  grade: string;
  breakdown: Record<string, any> | null;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const signed = (v: number) => (v > 0 ? `+${v}` : String(v));

type Coded = { code: string; [k: string]: any };
const codesOf = (before: Coded[], after: Coded[]) => unique([...before, ...after].map((i) => i.code));
const byCode = (items: Coded[], code: string) => items.find((i) => i.code === code) ?? null;

function compareItems(kind: 'POSITIVE' | 'PENALTY', before: Coded[], after: Coded[]) {
  const out: Array<Record<string, any>> = [];
  for (const code of codesOf(before, after)) {
    const b = byCode(before, code);
    const a = byCode(after, code);
    const diff = (a?.points ?? 0) - (b?.points ?? 0);
    const effect = round1(kind === 'POSITIVE' ? diff : -diff);
    if (Math.abs(effect) < 0.1) continue;
    out.push({ code, kind, before: b?.points ?? null, after: a?.points ?? null, effect, reason: (a ?? b)?.reason ?? code });
  }
  return out;
}

function compareLimits(kind: 'CAP' | 'FLOOR', before: Coded[], after: Coded[]) {
  const out: Array<Record<string, any>> = [];
  for (const code of codesOf(before, after)) {
    const b = byCode(before, code);
    const a = byCode(after, code);
    if ((b?.value ?? null) === (a?.value ?? null) || (b !== null && a !== null && b.value == a.value)) continue;
    out.push({ code, kind, before: b?.value ?? null, after: a?.value ?? null, effect: 0, reason: (a ?? b)?.reason ?? code });
  }
  return out;
}

const limitsOf = (caps: Coded[]) => caps.map((c) => ({ code: c.code, value: c.maxScore, reason: c.reason }));
const floorOf = (floor: Coded | null | undefined) => (floor ? [{ code: floor.code, value: floor.minScore, reason: floor.reason }] : []);

/** Why a product's score changed between two history entries. */
export function explainScoreChange(before: Snapshot, after: Snapshot) {
  const delta = after.score - before.score;
  const versionChanged = before.scoreVersion !== after.scoreVersion;
  const gradeChanged = before.grade !== after.grade;
  const head = `Score ${before.score} → ${after.score} (${signed(delta)})${versionChanged ? ` with algorithm ${after.scoreVersion}` : ''}`;
  const b = before.breakdown ?? null;
  const a = after.breakdown ?? null;
  if (!b || !a) return { delta, versionChanged, gradeChanged, explained: false, items: [], summary: `${head}.` };
  let items: Array<Record<string, any>> = [];
  if (a.base != b.base) items.push({ code: 'BASE', kind: 'BASE', before: b.base, after: a.base, effect: round1(a.base - b.base), reason: 'Starting points' });
  items = [
    ...items,
    ...compareItems('POSITIVE', b.positives, a.positives),
    ...compareItems('PENALTY', b.penalties, a.penalties),
    ...compareLimits('CAP', limitsOf(b.caps), limitsOf(a.caps)),
    ...compareLimits('FLOOR', floorOf(b.floor), floorOf(a.floor)),
  ];
  items = items
    .map((item, i) => ({ item, i }))
    .sort((x, y) => Math.abs(y.item.effect) - Math.abs(x.item.effect) || x.i - y.i)
    .map(({ item }) => item);
  const describe = (i: Record<string, any>) => {
    const name = String(i.code).toLowerCase().replace(/_/g, ' ');
    if (i.kind === 'CAP' || i.kind === 'FLOOR') {
      const what = i.kind === 'CAP' ? 'cap' : 'floor';
      if (i.before === null) return `new ${name} ${what} (${i.after})`;
      if (i.after === null) return `${name} ${what} removed`;
      return `${name} ${what} ${i.before} → ${i.after}`;
    }
    return `${name} ${signed(i.effect)}`;
  };
  const reasons = items.slice(0, 4).map(describe);
  return { delta, versionChanged, gradeChanged, explained: true, items, summary: reasons.length ? `${head}: ${reasons.join(', ')}.` : `${head}.` };
}
