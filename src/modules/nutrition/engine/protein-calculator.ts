import { Problem } from '../core/api-error';
import { roundTo } from '../core/js';

/**
 * Daily-protein and BMI calculator (Engine/ProteinCalculator.php): DRI protein
 * RDA in g/kg by life stage and age, and WHO BMI classes for adults.
 */
export const CATEGORIES = ['ADULT', 'KID', 'PREGNANT', 'LACTATING', 'BODYBUILDER'] as const;
export const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY'] as const;
export const ADULT_AGE = 19;
export const MIN_AGE: Record<string, number> = { PREGNANT: 14, LACTATING: 14, BODYBUILDER: 14 };
export const BMI_MIN = 8;
export const BMI_MAX = 100;
export const LIFE_STAGES = ['NONE', 'PREGNANT', 'LACTATING', 'BODYBUILDER'] as const;

const STAGE_LABELS: Record<string, string> = { PREGNANT: 'Pregnant', LACTATING: 'Breastfeeding', BODYBUILDER: 'Bodybuilder' };

export const categoryForAge = (age: number): string => (age < ADULT_AGE ? 'KID' : 'ADULT');

/** A chosen life stage stays; ADULT / KID follow the age. */
export const effectiveCategory = (category: string, age: number): string => (MIN_AGE[category] !== undefined ? category : categoryForAge(age));

/** Protein g per kg body weight per day. */
export function proteinPerKg(category: string, age: number): number {
  switch (category) {
    case 'PREGNANT':
      return 1.1;
    case 'LACTATING':
      return 1.3;
    case 'BODYBUILDER':
      return 1.6;
    case 'KID':
      if (age <= 3) return 1.05;
      if (age <= 13) return 0.95;
      return 0.85;
    default:
      return 0.8;
  }
}

export function bmi(weightKg: number, heightCm: number): number {
  const metres = heightCm / 100;
  return roundTo(weightKg / (metres * metres), 2);
}

export function bmiClass(value: number): [string, string] {
  if (value < 16) return ['VERY_SEVERELY_UNDERWEIGHT', 'Very Severely Underweight'];
  if (value < 17) return ['SEVERELY_UNDERWEIGHT', 'Severely Underweight'];
  if (value < 18.5) return ['UNDERWEIGHT', 'Underweight'];
  if (value < 25) return ['NORMAL', 'Normal'];
  if (value < 30) return ['OVERWEIGHT', 'Overweight'];
  if (value < 35) return ['OBESE_CLASS_I', 'Obese Class I'];
  if (value < 40) return ['OBESE_CLASS_II', 'Obese Class II'];
  return ['OBESE_CLASS_III', 'Obese Class III'];
}

function bmiMessage(code: string, category: string): string {
  if (category === 'PREGNANT' || category === 'LACTATING') return 'BMI is not a reliable measure during pregnancy or breastfeeding.';
  if (category === 'BODYBUILDER' && ['OVERWEIGHT', 'OBESE_CLASS_I', 'OBESE_CLASS_II', 'OBESE_CLASS_III'].includes(code)) {
    return 'BMI can overstate body fat for muscular people, so read it with care.';
  }
  if (['VERY_SEVERELY_UNDERWEIGHT', 'SEVERELY_UNDERWEIGHT', 'UNDERWEIGHT'].includes(code)) {
    return 'Eating enough protein and calories can help you reach a healthier weight.';
  }
  if (code === 'NORMAL') return "You're in a healthy weight range — keep it up.";
  if (code === 'OVERWEIGHT') return 'Small changes can help you reach a healthier weight.';
  return 'A balanced nutrition plan can help you reach a healthier weight.';
}

/** Healthy weight range (kg), BMI 18.5–24.9. */
export function healthyWeight(heightCm: number) {
  const metres = heightCm / 100;
  const area = metres * metres;
  return { min: roundTo(18.5 * area, 1), max: roundTo(24.9 * area, 1) };
}

export function isPlausible(weightKg: number, heightCm: number): boolean {
  const value = bmi(weightKg, heightCm);
  return value >= BMI_MIN && value <= BMI_MAX;
}

/** Why a person's details don't fit together ([] when they do). Null values are not checked. */
export function personProblems(age: number | null, gender: string | null, lifeStage: string | null, weightKg: number | null, heightCm: number | null): Problem[] {
  const problems: Problem[] = [];
  const stage = lifeStage === 'NONE' ? null : lifeStage;
  if (stage !== null && age !== null && age < MIN_AGE[stage]) {
    problems.push({
      field: 'age',
      code: 'CATEGORY_AGE',
      message: `${STAGE_LABELS[stage]} needs age ${MIN_AGE[stage]} or older.`,
      legacy: `age must be at least ${MIN_AGE[stage]} for ${stage}`,
    });
  }
  if ((stage === 'PREGNANT' || stage === 'LACTATING') && gender !== null && gender !== 'FEMALE') {
    problems.push({
      field: 'gender',
      code: 'CATEGORY_GENDER',
      message: 'Pregnant and breastfeeding apply to women only.',
      legacy: `category ${stage} needs gender FEMALE`,
    });
  }
  if (weightKg && heightCm && !isPlausible(weightKg, heightCm)) {
    problems.push({
      field: 'weightKg',
      code: 'UNLIKELY_BMI',
      message: "Weight and height don't look right together. Check the units.",
      legacy: `weightKg and heightCm give a BMI outside ${BMI_MIN}-${BMI_MAX}; check the units`,
    });
  }
  return problems;
}

export interface CalculatorResult {
  category: string;
  requestedCategory: string | null;
  gender: string | null;
  age: number;
  weightKg: number;
  heightCm: number;
  dailyProtein: number;
  proteinPerKg: number;
  bmi: number;
  bmiCategory: string | null;
  bmiCategoryCode: string | null;
  bmiIsAdultScale: boolean;
  bmiAdvisory: string | null;
  bmiMessage: string | null;
  healthyWeightKg: { min: number; max: number } | null;
  [key: string]: unknown;
}

/** The full result for one person (values already validated). */
export function calculate(p: { category: string; gender: string | null; age: number; weightKg: number; heightCm: number }): CalculatorResult {
  const category = effectiveCategory(p.category, p.age);
  const perKg = proteinPerKg(category, p.age);
  const dailyProtein = Math.trunc(Math.round(p.weightKg * perKg));
  const value = bmi(p.weightKg, p.heightCm);
  const isMinor = p.age < ADULT_AGE;
  const [code, label] = isMinor ? [null, null] : bmiClass(value);
  return {
    category,
    requestedCategory: p.category,
    gender: p.gender,
    age: p.age,
    weightKg: p.weightKg,
    heightCm: p.heightCm,
    dailyProtein,
    proteinPerKg: perKg,
    bmi: value,
    bmiCategory: label,
    bmiCategoryCode: code,
    bmiIsAdultScale: !isMinor,
    bmiAdvisory: isMinor ? 'For children and teenagers, BMI should be interpreted as a BMI-for-age percentile, not by the adult categories.' : null,
    bmiMessage: isMinor ? null : bmiMessage(code as string, category),
    healthyWeightKg: isMinor ? null : healthyWeight(p.heightCm),
  };
}

/** The result for a saved person: ADULT / KID by age unless a life stage is set. */
export function forPerson(age: number, lifeStage: string | null, gender: string | null, weightKg: number, heightCm: number): CalculatorResult & { lifeStage: string } {
  const stage = lifeStage === 'NONE' ? null : lifeStage;
  return { ...calculate({ category: stage ?? categoryForAge(age), gender, age, weightKg, heightCm }), lifeStage: stage ?? 'NONE' };
}

/** The category shown for a saved person. */
export function categoryOf(lifeStage: string | null, age: number | null): string | null {
  if (lifeStage !== null && lifeStage !== 'NONE') return lifeStage;
  return age !== null ? categoryForAge(age) : null;
}

function rateNotice(category: string, age: number, perKg: number): string {
  if (category === 'ADULT') return `Age ${age} uses the adult rate (${perKg} g/kg).`;
  const group = age <= 3 ? 'toddlers' : age <= 13 ? 'children' : 'teens';
  return `Age ${age} uses the rate for ${group} (${perKg} g/kg).`;
}

/** The public calculator's answer; says when an old build's ADULT/KID choice was overridden by the age. */
export function forCalculator(p: { age: number; lifeStage: string | null; gender: string | null; weightKg: number; heightCm: number; requestedCategory?: string | null }) {
  const { lifeStage: _stage, ...r } = forPerson(p.age, p.lifeStage, p.gender, p.weightKg, p.heightCm);
  const requested = p.requestedCategory ?? null;
  const adjusted = (requested === 'ADULT' || requested === 'KID') && requested !== r.category;
  // PHP: [category, requestedCategory, categoryAdjusted, notice] + $r + [canSaveToProfile] (left keys win).
  const head = {
    category: r.category,
    requestedCategory: requested,
    categoryAdjusted: adjusted,
    notice: adjusted ? rateNotice(r.category, p.age, r.proteinPerKg) : null,
  };
  const out: Record<string, unknown> = { ...head };
  for (const [k, v] of Object.entries(r)) if (!(k in out)) out[k] = v;
  out.canSaveToProfile = r.gender !== null;
  return out;
}
