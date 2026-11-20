import { normalize } from './additives';

/** Nutri-Score 2023 (Engine/NutriScore.php): general foods, fats/oils/nuts/seeds, and beverages per 100 ml. */
export const GRADES = ['A', 'B', 'C', 'D', 'E'];

const KJ_PER_KCAL = 4.184;
const ENERGY_KJ = [335, 670, 1005, 1340, 1675, 2010, 2345, 2680, 3015, 3350];
const SAT_FAT = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const SUGARS = [3.4, 6.8, 10, 14, 17, 20, 24, 27, 31, 34, 37, 41, 44, 48, 51];
const SALT = [0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6, 1.8, 2, 2.2, 2.4, 2.6, 2.8, 3, 3.2, 3.4, 3.6, 3.8, 4];
const PROTEIN = [2.4, 4.8, 7.2, 9.6, 12, 14, 17];
const FIBER = [3, 4.1, 5.2, 6.3, 7.4];
const PROTEIN_CAP_NEGATIVE = 11;
const RED_MEAT_MAX_PROTEIN_POINTS = 2;
const KJ_PER_G_SATURATES = 37;
const ENERGY_FROM_SATURATES_KJ = [120, 240, 360, 480, 600, 720, 840, 960, 1080, 1200];
const SAT_FAT_RATIO_PCT = [10, 16, 22, 28, 34, 40, 46, 52, 58, 64];
const FATS_PROTEIN_CAP_NEGATIVE = 7;
const FATS_A_MAX = -6;
const BEVERAGE_ENERGY_KJ = [30, 90, 150, 210, 240, 270, 300, 330, 360, 390];
const BEVERAGE_SUGARS = [0.5, 2, 3.5, 5, 6, 7, 8, 9, 10, 11];
const BEVERAGE_PROTEIN = [1.2, 1.5, 1.8, 2.1, 2.4, 2.7, 3.0];
const BEVERAGE_SWEETENER_POINTS = 4;
const SWEETENER_CODES = /^INS (950|951|952|954|955|957|959|960[a-d]?|961|962|969)$/;
const SWEETENER_NAMES = /acesulfame|aspartame|cyclamate|saccharin|sucralose|thaumatin|neohesperidin|stevia|steviol|neotame|advantame/i;
const WATER_ONLY = /^\s*((packaged|natural|mineral|spring|drinking|purified|carbonated|sparkling|soda)\s+)*water\.?\s*$/i;

/** Points = thresholds strictly exceeded. */
const points = (value: number, thresholds: number[]) => thresholds.filter((t) => value > t).length;
/** Bands that start at their threshold: points = thresholds reached. */
const pointsFrom = (value: number, thresholds: number[]) => thresholds.filter((t) => value >= t).length;

function fvlPoints(pct: number): number {
  if (pct > 80) return 5;
  if (pct > 60) return 2;
  if (pct > 40) return 1;
  return 0;
}

export function grade(score: number, fatsNutsSeeds = false): string {
  if (score <= (fatsNutsSeeds ? FATS_A_MAX : 0)) return 'A';
  if (score <= 2) return 'B';
  if (score <= 10) return 'C';
  if (score <= 18) return 'D';
  return 'E';
}

/** Salt (g) from sodium (mg). */
export const saltGrams = (sodiumMg: number): number => (sodiumMg * 2.5) / 1000;

export interface NutriInput {
  calories: number;
  protein: number;
  carbs?: number;
  fat?: number | null;
  fiber?: number | null;
  sugar?: number | null;
  saturatedFat?: number | null;
  sodium?: number | null;
  fruitVegLegumePct?: number | null;
  fatsNutsSeeds?: boolean;
  cheese?: boolean;
  redMeat?: boolean;
  additives?: string[];
  ingredients?: string | null;
}

export interface NutriResult {
  grade: string;
  points: number;
  negative: number;
  positive: number;
}

/** General / fats table; null when sugar, saturated fat or sodium is unknown. */
export function calculate(input: NutriInput): NutriResult | null {
  const { sugar, saturatedFat, sodium } = input;
  if (sugar === null || sugar === undefined || saturatedFat === null || saturatedFat === undefined || sodium === null || sodium === undefined) return null;
  const fat = input.fat ?? null;
  const fats = !!input.fatsNutsSeeds && fat !== null;
  const energyPoints = fats ? points(saturatedFat * KJ_PER_G_SATURATES, ENERGY_FROM_SATURATES_KJ) : points(input.calories * KJ_PER_KCAL, ENERGY_KJ);
  const satFatPoints = fats ? pointsFrom(fat ? (saturatedFat * 100) / fat : 0, SAT_FAT_RATIO_PCT) : points(saturatedFat, SAT_FAT);
  const negative = energyPoints + satFatPoints + points(sugar, SUGARS) + points(saltGrams(sodium), SALT);
  const proteinCap = fats ? FATS_PROTEIN_CAP_NEGATIVE : PROTEIN_CAP_NEGATIVE;
  const proteinCounts = negative < proteinCap || (!fats && !!input.cheese);
  const proteinPoints = proteinCounts ? Math.min(points(input.protein, PROTEIN), input.redMeat ? RED_MEAT_MAX_PROTEIN_POINTS : Number.MAX_SAFE_INTEGER) : 0;
  const positive = proteinPoints + points(input.fiber ?? 0, FIBER) + fvlPoints(input.fruitVegLegumePct ?? 0);
  const score = negative - positive;
  return { grade: grade(score, fats), points: score, negative, positive };
}

export function beverageGrade(score: number, water: boolean): string {
  if (water) return 'A';
  if (score <= 2) return 'B';
  if (score <= 6) return 'C';
  if (score <= 9) return 'D';
  return 'E';
}

/** Non-nutritive sweeteners by INS code or by name in the ingredients. */
export function hasSweeteners(additives: unknown[], ingredients: string | null | undefined): boolean {
  for (const raw of additives) {
    const code = typeof raw === 'string' ? normalize(raw) : null;
    if (code !== null && SWEETENER_CODES.test(code)) return true;
  }
  return ingredients !== null && ingredients !== undefined && SWEETENER_NAMES.test(ingredients);
}

/** Beverages, per 100 ml (2023 update); only water is A. */
export function calculateBeverage(input: NutriInput): NutriResult | null {
  const { sugar, saturatedFat, sodium } = input;
  if (sugar === null || sugar === undefined || saturatedFat === null || saturatedFat === undefined || sodium === null || sodium === undefined) return null;
  const ingredients = input.ingredients ?? null;
  const sweeteners = hasSweeteners(input.additives ?? [], ingredients);
  const negative =
    points(input.calories * KJ_PER_KCAL, BEVERAGE_ENERGY_KJ) +
    points(saturatedFat, SAT_FAT) +
    points(sugar, BEVERAGE_SUGARS) +
    points(saltGrams(sodium), SALT) +
    (sweeteners ? BEVERAGE_SWEETENER_POINTS : 0);
  const fvl = input.fruitVegLegumePct ?? 0;
  const positive = points(input.protein, BEVERAGE_PROTEIN) + points(input.fiber ?? 0, FIBER) + (fvl > 80 ? 6 : fvl > 60 ? 4 : fvl > 40 ? 2 : 0);
  const score = negative - positive;
  const water = ingredients !== null && WATER_ONLY.test(ingredients) && sugar <= 0.5 && input.calories <= 1 && !sweeteners;
  return { grade: beverageGrade(score, water), points: score, negative, positive };
}
