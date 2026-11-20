import { isNumber, roundTo } from '../core/js';
import * as Micronutrients from './micronutrients';
import { scaleMacros } from './nutrition-engine';
import { forPerson } from './protein-calculator';

/* ───────────── Targets (Engine/Targets.php) ───────────── */

export const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY'] as const;
export const ACTIVITY_FACTOR: Record<string, number> = {
  SEDENTARY: 1.2,
  LIGHTLY_ACTIVE: 1.375,
  MODERATELY_ACTIVE: 1.55,
  VERY_ACTIVE: 1.725,
  EXTRA_ACTIVE: 1.9,
};
export const GOAL_CALORIE_FACTOR: Record<string, number> = { WEIGHT_LOSS: 0.8, MAINTENANCE: 1, MUSCLE_GAIN: 1.1 };
const GOAL_PROTEIN_PER_KG: Record<string, number> = { WEIGHT_LOSS: 1.8, MAINTENANCE: 1.2, MUSCLE_GAIN: 2.0 };
/** Mifflin-St Jeor and the goal factors are for adults only. */
export const MIN_AGE = 18;
const FAT_ENERGY_SHARE = 0.25;
const FIBER_PER_1000_KCAL = 14;
const MIN_CALORIES = 1200;

export interface BodyProfile {
  weightKg: number;
  heightCm: number;
  age: number;
  gender: string;
  activityLevel: string;
  goal: string;
  lifeStage?: string | null;
}

/** Why a saved person has no calorie targets, or null when they can have them. */
export function unavailableFor(age: number | null) {
  if (age === null || age >= MIN_AGE) return null;
  return {
    code: 'TARGETS_UNAVAILABLE_UNDER_18',
    message: `Calorie and macro targets are only calculated for people aged ${MIN_AGE} or older.`,
  };
}

/** Mifflin-St Jeor basal metabolic rate, kcal/day. */
export function bmr(p: Pick<BodyProfile, 'weightKg' | 'heightCm' | 'age' | 'gender'>): number {
  const base = 10 * p.weightKg + 6.25 * p.heightCm - 5 * p.age;
  const offset = p.gender === 'MALE' ? 5 : p.gender === 'FEMALE' ? -161 : -78;
  return base + offset;
}

export function daily(profile: BodyProfile) {
  const basal = bmr(profile);
  const tdee = basal * ACTIVITY_FACTOR[profile.activityLevel];
  const calories = Math.max(MIN_CALORIES, Math.round(tdee * GOAL_CALORIE_FACTOR[profile.goal]));
  const perKg = GOAL_PROTEIN_PER_KG[profile.goal];
  const protein = Math.round(profile.weightKg * perKg);
  const fat = Math.round((calories * FAT_ENERGY_SHARE) / 9);
  const carbs = Math.max(0, Math.round((calories - protein * 4 - fat * 9) / 4));
  return {
    bmr: Math.round(basal),
    tdee: Math.round(tdee),
    calories,
    protein,
    carbs,
    fat,
    fiber: Math.round((calories / 1000) * FIBER_PER_1000_KCAL),
    proteinPerKg: perKg,
    proteinBasis: 'GOAL',
    driProtein: forPerson(Math.trunc(profile.age), profile.lifeStage ?? null, profile.gender, profile.weightKg, profile.heightCm).dailyProtein,
  };
}

/** How much of each daily target the eaten macros cover, in %. */
export function coverage(eaten: Record<string, number | null | undefined>, targets: Record<string, number | null | undefined>) {
  const pct = (a: number | null | undefined, b: number | null | undefined) => (b ? Math.round(((a ?? 0) * 100) / b) : null);
  return {
    calories: pct(eaten.calories, targets.calories),
    protein: pct(eaten.protein, targets.protein),
    carbs: pct(eaten.carbs, targets.carbs),
    fat: pct(eaten.fat, targets.fat),
    fiber: pct(eaten.fiber, targets.fiber),
  };
}

/* ───────────── Diet (Engine/Diet.php) ───────────── */

export const DIETS = ['VEG', 'EGG', 'NON_VEG'] as const;

const NON_VEG = [
  /\bnon[\s-]?veg/u,
  /chicken/u,
  /mutton/u,
  /\bfish/u,
  /prawn/u,
  /shrimp/u,
  /\bcrab/u,
  /lobster/u,
  /\btuna\b/u,
  /salmon/u,
  /\bseer\b/u,
  /sea ?food/u,
  /\bmeat/u,
  /keema|kheema/u,
  /\blamb\b/u,
  /\bgoat\b/u,
  /\bbeef\b/u,
  /\bpork\b/u,
  /\bliver\b/u,
  /\bkodi\b/u,
  /\bquail\b/u,
  /\bduck\b/u,
  /\bbirds?\b/u,
  /చికెన్|మటన్|చేప|రొయ్య|మాంసం|కోడి/u,
];
const EGG = [/\beggs?\b/u, /omelet+e?|omlet/u, /గుడ్డు|గుడ్లు/u];
const EGGLESS = /egg\s?less|without egg/u;
const HEN_EGGS = /కోడి\s?గుడ్(లు|డు)|kodi\s?gudd?u/gu;
const VEG_CATEGORIES = ['veg', 'dairy foods', 'fruits & vegetables', 'fruits and vegetables'];
const VEG_HINTS = [/\bpure veg\b/u, /\bveg\b/u, /\bvegetarian\b/u, /\bvegan\b/u, EGGLESS];

const normalize = (text: string | null | undefined) => (text ?? '').toLowerCase().replace(/\s+/gu, ' ').trim();

/** VEG, EGG, NON_VEG or null (uncertain: only offered to NON_VEG users). */
export function classifyDiet(input: { name?: string | null; categoryName?: string | null; subCategoryName?: string | null }): string | null {
  const name = normalize(input.name ?? '');
  const category = normalize(input.categoryName);
  const subCategory = normalize(input.subCategoryName);
  const all = `${name} | ${category} | ${subCategory}`.replace(HEN_EGGS, ' eggs ');
  const withoutEggless = all.replace(EGGLESS, ' ');
  if (NON_VEG.some((re) => re.test(all))) return 'NON_VEG';
  if (category === 'eggs' || EGG.some((re) => re.test(withoutEggless))) return 'EGG';
  if (VEG_CATEGORIES.includes(category)) return 'VEG';
  if (VEG_HINTS.some((re) => re.test(all))) return 'VEG';
  return null;
}

/** Which product diets a user with `preference` may be offered. */
export function allowedDiets(preference: string | null | undefined): Array<string | null> {
  switch (preference) {
    case 'VEG':
      return ['VEG'];
    case 'EGG':
      return ['VEG', 'EGG'];
    default:
      return ['VEG', 'EGG', 'NON_VEG', null];
  }
}

/* ───────────── Portion (Engine/Portion.php) ───────────── */

const LABEL_FACTS = ['saturatedFat', 'transFat', 'addedSugar', 'sodium', 'cholesterol'];
const WHOLE = ['sodium', 'cholesterol'];

const roundAmount = (value: number) => roundTo(value, value < 1 ? 3 : value < 10 ? 2 : 1);

function micronutrientList(amounts: Record<string, number>) {
  const list: Array<{ code: string; name: string; unit: string; amount: number; rdaPct: number }> = [];
  for (const [code, m] of Object.entries(Micronutrients.ALL)) {
    if (!isNumber(amounts[code])) continue;
    const amount = roundAmount(amounts[code]);
    list.push({ code, name: m.name, unit: m.unit, amount, rdaPct: Math.round((amount / m.rda) * 100) });
  }
  return list;
}

export type Facts = Record<string, any> & { micronutrients: Array<{ code: string; amount: number }> };

/** Everything known about `grams` of the food (null = not on record). */
export function scaleFacts(profile: Record<string, any>, grams: number): Facts {
  const factor = grams / profile.basisGrams;
  const macros = scaleMacros(profile as any, grams);
  const label: Record<string, number | null> = {};
  for (const key of LABEL_FACTS) {
    const value = profile[key];
    label[key] = value === null || value === undefined ? null : roundTo(value * factor, WHOLE.includes(key) ? 0 : 1);
  }
  const raw = profile.micronutrients && typeof profile.micronutrients === 'object' ? profile.micronutrients : {};
  const scaled: Record<string, number> = {};
  for (const [code, v] of Object.entries(raw)) if (isNumber(v)) scaled[code] = v * factor;
  return {
    grams: roundTo(grams, 1),
    calories: macros.calories,
    protein: macros.protein,
    carbs: macros.carbs,
    fat: macros.fat,
    fiber: macros.fiber,
    sugar: macros.sugar,
    ...label,
    micronutrients: micronutrientList(scaled),
  };
}

/** Totals for a meal or cart; a fact missing for some items is summed over the rest and listed. */
export function sumFacts(items: Facts[]) {
  const incomplete = new Set<string>();
  const total = (key: string, dp: number) => {
    const known = items.map((i) => i[key]).filter((v) => v !== null && v !== undefined) as number[];
    if (known.length < items.length && known.length > 0) incomplete.add(key);
    if (!known.length) return null;
    return roundTo(known.reduce((s, v) => s + v, 0), dp);
  };
  const micros: Record<string, number> = {};
  for (const code of Micronutrients.codes()) {
    const known: number[] = [];
    for (const item of items) for (const m of item.micronutrients) if (m.code === code) known.push(m.amount);
    if (!known.length) continue;
    if (known.length < items.length) incomplete.add(code);
    micros[code] = known.reduce((s, v) => s + v, 0);
  }
  const sum = (key: string, dp: number) => roundTo(items.reduce((s, i) => s + i[key], 0), dp);
  const result: Record<string, unknown> = {
    grams: sum('grams', 1),
    calories: sum('calories', 0),
    protein: sum('protein', 1),
    carbs: sum('carbs', 1),
    fat: sum('fat', 1),
    fiber: total('fiber', 1),
    sugar: total('sugar', 1),
    saturatedFat: total('saturatedFat', 1),
    transFat: total('transFat', 1),
    addedSugar: total('addedSugar', 1),
    sodium: total('sodium', 0),
    cholesterol: total('cholesterol', 0),
    micronutrients: micronutrientList(micros),
  };
  result.incompleteFacts = [...incomplete];
  return result;
}
