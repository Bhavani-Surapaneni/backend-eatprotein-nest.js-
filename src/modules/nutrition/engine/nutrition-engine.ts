import { roundTo } from '../core/js';

/**
 * Nutrition intelligence core (Engine/NutritionEngine.php): pure functions
 * over per-100 g macro data.
 */

export interface Macros {
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber?: number | null;
  sugar?: number | null;
}

export interface MacroProfile extends Macros {
  basisGrams: number;
  [key: string]: unknown;
}

export const KCAL_PER_GRAM = { protein: 4, carbs: 4, fat: 9 };

export const THRESHOLDS = {
  highProteinEnergyPct: 20,
  sourceOfProteinEnergyPct: 12,
  zeroCarbGrams: 0.5,
  lowCarbGrams: 10,
  highCarbGrams: 50,
  fatFreeGrams: 0.5,
  lowFatGrams: 3,
  highFatGrams: 17.5,
  lowCalorieKcal: 40,
  energyDenseKcal: 400,
  highFiberGrams: 6,
  calorieTolerance: 0.2,
};

export const LABELS = [
  'HIGH_PROTEIN',
  'SOURCE_OF_PROTEIN',
  'ZERO_CARB',
  'LOW_CARB',
  'HIGH_CARB',
  'FAT_FREE',
  'LOW_FAT',
  'HIGH_FAT',
  'LOW_CALORIE',
  'ENERGY_DENSE',
  'HIGH_FIBER',
];

export const QUALITY_CODES = ['CALORIES_MISMATCH', 'MACROS_EXCEED_WEIGHT', 'NO_MACROS', 'IMPLAUSIBLE_FOR_DRY_FOOD'];

const r = (value: number, dp = 1) => roundTo(value, dp);

/** Macros for `grams` of food, scaled from the profile basis. */
export function scaleMacros(profile: Pick<MacroProfile, 'basisGrams' | 'calories' | 'protein' | 'carbs' | 'fat' | 'fiber' | 'sugar'>, grams: number) {
  const factor = grams / profile.basisGrams;
  const scale = (v: number | null | undefined) => (v === null || v === undefined ? null : r(v * factor));
  return {
    calories: r(profile.calories * factor, 0),
    protein: r(profile.protein * factor),
    carbs: r(profile.carbs * factor),
    fat: r(profile.fat * factor),
    fiber: scale(profile.fiber),
    sugar: scale(profile.sugar),
  };
}

/** A profile normalised to per-100 g values. */
export const per100g = (profile: MacroProfile) => scaleMacros(profile, 100);

export function sumMacros(items: Array<Partial<Macros> & { calories: number }>) {
  const total = (key: keyof Macros) => r(items.reduce((s, m) => s + ((m[key] as number | null | undefined) ?? 0), 0));
  return {
    calories: r(items.reduce((s, m) => s + m.calories, 0), 0),
    protein: total('protein'),
    carbs: total('carbs'),
    fat: total('fat'),
    fiber: total('fiber'),
    sugar: total('sugar'),
  };
}

/** Calories implied by the macros (Atwater 4/4/9). */
export const macroCalories = (m: Pick<Macros, 'protein' | 'carbs' | 'fat'>): number => m.protein * 4 + m.carbs * 4 + m.fat * 9;

/** Share of energy from each macro, in %. */
export function energySplit(macros: Pick<Macros, 'protein' | 'carbs' | 'fat'>) {
  const kcal = macroCalories(macros);
  if (kcal == 0) return { proteinPct: 0, carbsPct: 0, fatPct: 0 };
  return {
    proteinPct: r((macros.protein * 4 * 100) / kcal),
    carbsPct: r((macros.carbs * 4 * 100) / kcal),
    fatPct: r((macros.fat * 9 * 100) / kcal),
  };
}

/** Grams of protein per 100 kcal (larger of stated and implied calories). */
export function proteinDensity(macros: Macros): number {
  const kcal = Math.max(macros.calories, macroCalories(macros));
  return kcal > 0 ? r((macros.protein * 100) / kcal) : 0;
}

/** 0–100 protein quality score: 25 g protein per 100 kcal scores 100. */
export const proteinScore = (macros: Macros): number => Math.min(100, Math.round((proteinDensity(macros) / 25) * 100));

/** Claim-style labels from per-100 g values. */
export function classify(per100: Macros): string[] {
  const labels: string[] = [];
  const proteinPct = energySplit(per100).proteinPct;
  const t = THRESHOLDS;
  if (proteinPct >= t.highProteinEnergyPct) labels.push('HIGH_PROTEIN');
  else if (proteinPct >= t.sourceOfProteinEnergyPct) labels.push('SOURCE_OF_PROTEIN');
  if (per100.carbs <= t.zeroCarbGrams) labels.push('ZERO_CARB');
  else if (per100.carbs <= t.lowCarbGrams) labels.push('LOW_CARB');
  else if (per100.carbs >= t.highCarbGrams) labels.push('HIGH_CARB');
  if (per100.fat <= t.fatFreeGrams) labels.push('FAT_FREE');
  else if (per100.fat <= t.lowFatGrams) labels.push('LOW_FAT');
  else if (per100.fat >= t.highFatGrams) labels.push('HIGH_FAT');
  if (per100.calories <= t.lowCalorieKcal) labels.push('LOW_CALORIE');
  else if (per100.calories >= t.energyDenseKcal) labels.push('ENERGY_DENSE');
  if ((per100.fiber ?? 0) >= t.highFiberGrams) labels.push('HIGH_FIBER');
  return labels;
}

const DRY_FOOD = /seed|\bnuts?\b|dry fruit|flour|grain|cereal|cerals|lentil|pulse|millet|legume|spice|masala/i;
const MIN_DRY_FOOD_KCAL = 200;

export interface QualityIssue {
  code: string;
  message: string;
}

/** "Kalonji seeds, 20 kcal / 100 g" is impossible for a seed. */
export function checkPlausibility(per100: Macros, subCategoryName: string | null = null): QualityIssue[] {
  if (subCategoryName && DRY_FOOD.test(subCategoryName) && per100.calories < MIN_DRY_FOOD_KCAL) {
    const first = subCategoryName.split('\n')[0].trim();
    return [
      {
        code: 'IMPLAUSIBLE_FOR_DRY_FOOD',
        message: `${per100.calories} kcal per 100 g is too low for a dry product (${first}); values look cooked or wrong`,
      },
    ];
  }
  return [];
}

/** Sanity checks that catch bad data entry. */
export function checkQuality(per100: Macros): QualityIssue[] {
  const issues: QualityIssue[] = [];
  const implied = macroCalories(per100);
  if (per100.protein + per100.carbs + per100.fat == 0) {
    return [{ code: 'NO_MACROS', message: 'Protein, carbs and fat are all zero' }];
  }
  if (per100.protein + per100.carbs + per100.fat > 100.5) {
    issues.push({ code: 'MACROS_EXCEED_WEIGHT', message: 'Protein + carbs + fat exceed 100 g per 100 g' });
  }
  const gap = Math.abs(per100.calories - implied) / Math.max(implied, 1);
  if (gap > THRESHOLDS.calorieTolerance) {
    issues.push({ code: 'CALORIES_MISMATCH', message: `Stated ${per100.calories} kcal vs ${Math.round(implied)} kcal from macros` });
  }
  return issues;
}

/** Human-readable line, replacing the legacy hand-written `summary`. */
export function summarize(name: string, per100: Macros): string {
  const split = energySplit(per100);
  return (
    `There are ${Math.round(per100.calories)} calories in 100 grams of ${name}. ` +
    `Calories breakdown: ${split.fatPct}% fat, ${split.carbsPct}% carbs, ${split.proteinPct}% protein.`
  );
}

const GRAMS_PER_UNIT: Record<string, number> = {
  g: 1,
  gm: 1,
  gms: 1,
  gram: 1,
  grams: 1,
  kg: 1000,
  ml: 1,
  ltr: 1000,
  l: 1000,
  litre: 1000,
  liter: 1000,
};

/**
 * Weight of a sellable pack. Weight/volume units convert directly; count units
 * need the product's servingGrams. Null when the weight cannot be known.
 */
export function packGrams(quantity: number, measure: string, servingGrams: number | null = null): number | null {
  const unit = measure.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(GRAMS_PER_UNIT, unit)) {
    return quantity > 0 ? quantity * GRAMS_PER_UNIT[unit] : null;
  }
  if (servingGrams && servingGrams > 0) return (quantity > 0 ? quantity : 1) * servingGrams;
  return null;
}
