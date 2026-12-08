import { listJoin, lowerFirst } from '../core/js';
import * as Additives from './additives';
import * as FoodCategory from './food-category';
import * as Micronutrients from './micronutrients';
import * as NutriScore from './nutri-score';
import { energySplit, Macros, proteinDensity, proteinScore } from './nutrition-engine';
import * as WhoSearo from './who-searo';

/**
 * EatProtein Score (Engine/HealthScore.php): a transparent 0–100 health score
 * for one product plus everything the product screen shows next to it. Every
 * point added or removed is returned with its reason.
 */
/**
 * EP-NUT-3.0: Indian standards decide the verdict (FSSAI HFSS for packaged food,
 * WHO SEARO, ICMR-NIN cooking fats, refined grains, freshly cooked dishes).
 */
export const SCORE_VERSION = 'EP-NUT-3.0';
export const NEXT_SCORE_VERSION = 'EP-NUT-3.1';

export const PROTEIN_SOURCES: Record<string, { pdcaas: number | null; complete: boolean | null; limiting?: string }> = {
  DAIRY: { pdcaas: 1, complete: true },
  EGG: { pdcaas: 1, complete: true },
  MEAT_FISH: { pdcaas: 0.92, complete: true },
  SOY: { pdcaas: 0.91, complete: true },
  MIXED_PLANT: { pdcaas: 0.8, complete: true },
  LEGUME: { pdcaas: 0.7, complete: false, limiting: 'methionine' },
  NUT_SEED: { pdcaas: 0.5, complete: false, limiting: 'lysine' },
  CEREAL: { pdcaas: 0.45, complete: false, limiting: 'lysine' },
  NONE: { pdcaas: null, complete: null },
};

export const REFERENCE_DAILY_PROTEIN_G = 54;

export const TONE_COLORS: Record<string, string> = {
  DARK_GREEN: '#0B7A3E',
  GREEN: '#34A853',
  LIGHT_GREEN: '#9CC43B',
  AMBER: '#F4A100',
  RED: '#D93025',
  GREY: '#9AA0A6',
};

const VERDICTS: Record<string, { label: string; fallback: string }> = {
  HEALTHY: { label: 'Good choice', fallback: 'a good everyday choice' },
  MODERATE: { label: 'Moderate choice', fallback: 'fine in limited portions' },
  UNHEALTHY: { label: 'Limit', fallback: 'little nutrition for its calories' },
  UNKNOWN: { label: 'Not enough information', fallback: 'some nutrition details are still missing' },
};

export interface GradeInfo {
  grade: string;
  min?: number;
  tone: string;
  label: string;
  advice: string;
  verdict: string;
}

export const GRADES: GradeInfo[] = [
  { grade: 'EXCELLENT', min: 90, tone: 'DARK_GREEN', label: 'Excellent Choice', advice: 'Great for everyday eating', verdict: 'HEALTHY' },
  { grade: 'VERY_GOOD', min: 80, tone: 'GREEN', label: 'Very Good Choice', advice: 'Good for everyday eating', verdict: 'HEALTHY' },
  { grade: 'GOOD', min: 65, tone: 'LIGHT_GREEN', label: 'Good Choice', advice: 'Fine as part of a balanced diet', verdict: 'HEALTHY' },
  { grade: 'MODERATE', min: 50, tone: 'AMBER', label: 'Eat in Moderation', advice: 'Best a few times a week', verdict: 'MODERATE' },
  { grade: 'LIMIT', min: 0, tone: 'RED', label: 'Eat Occasionally', advice: 'Keep it an occasional treat', verdict: 'UNHEALTHY' },
];

export const UNRATED: GradeInfo = { grade: 'UNRATED', tone: 'GREY', label: 'Not yet rated', advice: 'Some nutrition details are still missing', verdict: 'UNKNOWN' };

export const PENDING_VERIFICATION = {
  grade: 'UNRATED',
  color: '#9AA0A6',
  label: 'Being verified',
  advice: "Our nutrition team is checking this product's details",
  verdict: 'UNKNOWN',
};

export function gradeFor(score: number): GradeInfo {
  return GRADES.find((g) => score >= (g.min as number)) ?? GRADES[GRADES.length - 1];
}

export const TRAFFIC_LIGHTS = {
  food: { fat: [3, 17.5], saturatedFat: [1.5, 5], sugar: [5, 22.5], salt: [0.3, 1.5] },
  beverage: { fat: [1.5, 8.75], saturatedFat: [0.75, 2.5], sugar: [2.5, 11.25], salt: [0.3, 0.75] },
} as const;

const LIGHT_NAMES: Record<string, string> = { fat: 'fat', saturatedFat: 'saturated fat', sugar: 'sugar', salt: 'salt' };
const LEVEL_TONE: Record<string, string> = { LOW: 'GREEN', MEDIUM: 'AMBER', HIGH: 'RED', UNKNOWN: 'GREY' };
const ADDITIVE_STATUS: Record<string, { tone: string; label: string }> = {
  NONE: { tone: 'GREEN', label: 'No additives' },
  LOW_CONCERN: { tone: 'LIGHT_GREEN', label: 'Only mild additives' },
  MODERATE_CONCERN: { tone: 'AMBER', label: 'Contains additives best limited' },
  HIGH_CONCERN: { tone: 'RED', label: 'Contains high-concern additives' },
  UNKNOWN: { tone: 'GREY', label: 'Ingredients not available' },
};

export const WEIGHTS = {
  base: 35,
  proteinDensity: 20,
  proteinQuality: 5,
  fiber: 10,
  micronutrients: 10,
  processing: 10,
  fatQuality: 25,
  sugar: 15,
  sodium: 15,
  saturatedFat: 10,
  additives: 10,
};

export const FULL_DENSITY = 15;
export const FULL_FIBER = { per100g: 6, per100kcal: 3 };
export const FULL_MICRO_PCT = 150;
const MIN_DENSITY_KCAL = 20;
export const MDS_POINTS = { max: 20, full: 500, minKnown: 6, partialMax: 10 };
export const JUICE_MDS_FACTOR = 0.5;
export const NOVA_POINTS: Record<number, number> = { 1: 10, 2: 6, 3: 3, 4: 0 };
export const JUICE_GROUP_FACTOR = 0.5;
export const PROTEIN_CLAIM_PCT = { solid: { source: 10, high: 20 }, beverage: { source: 5, high: 10 } };

const WHOLE_FOOD_NAMES: Record<string, string> = {
  FRUIT: 'Whole fruit',
  VEGETABLE: 'Fresh vegetable',
  LEGUME: 'Whole pulse',
  WHOLE_GRAIN: 'Whole grain',
  REFINED_GRAIN: 'Plain grain',
  NUT_SEED: 'Plain nuts & seeds',
  DAIRY: 'Plain dairy',
  EGG: 'Whole egg',
  MEAT: 'Fresh meat',
  FISH: 'Fresh fish',
};

const TRUSTED_SOURCES = ['PRODUCT_LABEL', 'LAB_TESTED', 'ICMR_NIN'];
const UNKNOWN_NOVA_POINTS = 3;
const WHO_CATEGORY_PERMITTED = ['15'];

export const LIMITS = {
  transFatLimit: 0.2,
  transFatMaxScore: 49,
  highConcernAdditiveMaxScore: 64,
  ultraProcessedMaxScore: 79,
  wholeFoodFloor: 65,
  whoOneExceededMaxScore: 64,
  whoManyExceededMaxScore: 49,
  // FSSAI HFSS: one criterion met is "Moderate" at best, two or more "Limit".
  hfssOneMaxScore: 64,
  hfssManyMaxScore: 49,
  // Within every ICMR-NIN, WHO and FSSAI limit: never "Limit", whatever the points.
  withinLimitsFloor: 50,
};

/** FSSAI HFSS for processed packaged food: energy from sugar > 10%, from saturated fat > 10%, sodium > 1 mg/kcal. */
export const FSSAI_HFSS = { sugarEnergyPct: 10, saturatedFatEnergyPct: 10, sodiumMgPerKcal: 1 };
/** Milk fat in dairy (ICMR-NIN daily food groups); fat quality in nuts, seeds and oils. */
const HFSS_NO_SATFAT = ['DAIRY', 'NUT_SEED', 'OIL_FAT'];
/** Lactose and fruit sugar are intrinsic: only added sugar counts. */
const HFSS_ADDED_SUGAR_ONLY = ['DAIRY', 'FRUIT', 'VEGETABLE'];
/** Caps at or under this mean a limit was crossed (Moderate or Limit). */
const LIMIT_CAP = 64;
/** Freshly cooked dishes are not NOVA "processed food"; their food groups count fully. */
export const FRESH_DISH_PROCESSING_POINTS = 8;
/** WHO SEARO ready-meal limits mean "Moderate" for a fresh dish, "Limit" at this many times the limit. */
export const FRESH_DISH_WHO_LIMIT_FACTOR = 2;
/** An unprocessed plant food cannot have more than this per 100 g (fried or salted otherwise). */
const WHOLE_PLANT_MAX = { saturatedFat: 5, sodium: 400 };
const WHOLE_PLANT_CATEGORIES = ['FRUIT', 'VEGETABLE', 'LEGUME', 'WHOLE_GRAIN', 'REFINED_GRAIN'];

/**
 * Cooking fats the Indian way (ICMR-NIN 2024): 20-30 g visible fat a day from a mix
 * of oils; go easy on ghee, butter, coconut oil; avoid vanaspati.
 */
export const COOKING_FAT = {
  unsaturatedMaxSatPct: 25,
  unsaturatedFloor: 65,
  saturatedFloor: 50,
  advice: 'Use in small amounts: ICMR-NIN advises 20–30 g of oil, ghee and butter a day in all',
  saturatedNote: 'Mostly saturated fat (ICMR-NIN advises going easy on ghee, butter and coconut oil)',
  industrialNote: 'Hydrogenated fat such as vanaspati (ICMR-NIN advises avoiding it)',
};

const DAIRY_FAT = /\bghee\b|clarified butter|(?<!peanut |cocoa |nut |seed )\bbutter\b|\bcream\b|milk ?fat|\bmalai\b/i;
const INDUSTRIAL_FAT = /hydrogenated|interesterified|vanaspati|dalda|margarine|shortening/i;
const RUMINANT_MEAT = /mutton|lamb|goat|beef|buffalo|carabeef|veal/i;
const RED_MEAT = /mutton|lamb|goat|beef|buffalo|carabeef|veal|pork|\bham\b|bacon|venison/i;
const CHEESE = /cheese|paneer|cottage|mozzarella|cheddar/i;
const FVL_CATEGORIES = ['FRUIT', 'VEGETABLE', 'LEGUME'];
export const PROTEIN_SOURCE_ENERGY_PCT = 12;

const hasText = (text: unknown): boolean => text !== null && text !== undefined && String(text).trim() !== '';

function isCheese(category: string | null, p: Macros, ingredients: string | null, beverage: boolean): boolean {
  if (category !== 'DAIRY' || beverage) return false;
  return hasText(ingredients) ? CHEESE.test(ingredients as string) : p.protein >= 10 && p.carbs < 10;
}

/** Trans fat from milk or ruminant fat is natural; only industrial trans fat is capped. */
export function hasNaturalTransFat(category: string | null, ingredients: string | null | undefined, nova: number | null = null): boolean {
  const text = ingredients ?? '';
  if (INDUSTRIAL_FAT.test(text)) return false;
  // Ghee or butter sold loose with no ingredient list: a NOVA 1-2 fat was not hydrogenated.
  if (category === 'OIL_FAT' && !hasText(ingredients) && (nova === 1 || nova === 2)) return true;
  if (category === 'DAIRY') return true;
  if (category === 'MEAT' || category === 'PROCESSED_MEAT') return RUMINANT_MEAT.test(text);
  return category === 'OIL_FAT' && DAIRY_FAT.test(text);
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const ramp = (value: number, from: number, to: number) => clamp01((value - from) / (to - from));
const lower = (s: string) => s.toLowerCase().replace(/_/g, ' ');

function level(value: number | null, range: readonly number[]): string {
  if (value === null) return 'UNKNOWN';
  if (value <= range[0]) return 'LOW';
  return value > range[1] ? 'HIGH' : 'MEDIUM';
}

/** "Limit: high in sugar and ultra-processed food." */
function conclude(verdict: string, highlights: string[], concerns: string[], modest: string[] = []) {
  const { label, fallback } = VERDICTS[verdict];
  // Not Good but nothing over a limit: say what holds it back instead of a generic line.
  const against = concerns.length ? concerns : modest;
  const reasons = verdict === 'UNKNOWN' ? [] : (verdict === 'HEALTHY' ? highlights : against).slice(0, 3);
  const because = reasons.length ? listJoin(reasons.map(lowerFirst)) : fallback;
  const watch = verdict === 'HEALTHY' && concerns.length ? ` Watch: ${listJoin(concerns.slice(0, 2).map(lowerFirst))}.` : '';
  return { code: verdict, label, summary: `${label}: ${because}.${watch}` };
}

/** FSSAI HFSS criteria met, for processed packaged food. */
export function fssaiHfss(
  p: Macros, saturatedFat: number | null, addedSugar: number | null, sodium: number | null,
  category: string | null, nova: number | null, productForm: string | null = null,
): { applies: boolean; isHfss: boolean; over: string[] } {
  const kcal = p.calories ?? 0;
  // FSSAI's HFSS definition is for pre-packaged food; fresh dishes and loose food are judged by WHO and ICMR-NIN.
  const fresh = productForm === 'FRESH_PREPARED' || productForm === 'LOOSE';
  if (nova === 1 || kcal <= 0 || fresh) return { applies: false, isHfss: false, over: [] };
  const over: string[] = [];
  const sugar = category && HFSS_ADDED_SUGAR_ONLY.includes(category) ? addedSugar : p.sugar ?? addedSugar;
  if (sugar !== null && sugar !== undefined && (sugar * 400) / kcal > FSSAI_HFSS.sugarEnergyPct) over.push(`sugar ${Math.round((sugar * 400) / kcal)}% of energy`);
  if (saturatedFat !== null && !(category && HFSS_NO_SATFAT.includes(category)) && (saturatedFat * 900) / kcal > FSSAI_HFSS.saturatedFatEnergyPct) {
    over.push(`saturated fat ${Math.round((saturatedFat * 900) / kcal)}% of energy`);
  }
  if (sodium !== null && sodium / kcal > FSSAI_HFSS.sodiumMgPerKcal) over.push(`sodium ${Math.round((sodium / kcal) * 10) / 10} mg per kcal`);
  return { applies: true, isHfss: over.length > 0, over };
}

/** Why a food within every limit is still only Moderate or less. */
function modestReasons(nova: number | null, isProteinSource: boolean, fiber: number, freshDish = false, salt: number | null = null, servingGrams: number | null = null): string[] {
  const reasons: string[] = [];
  // ICMR-NIN: under 5 g salt a day; 1 g per 100 g or more adds up fast.
  if (salt !== null && salt >= 1) {
    reasons.push(`Salty: ${Math.round(salt * 10) / 10} g salt per 100 g${servingGrams ? `, ${Math.round((salt * servingGrams) / 10) / 10} g per serving` : ''} (ICMR-NIN advises under 5 g a day)`);
  }
  if (nova === 4) reasons.push('Ultra-processed food');
  else if (nova === 3 && !freshDish) reasons.push('Processed food');
  if (!isProteinSource && fiber < 3) reasons.push('Little protein or fibre');
  return reasons;
}

const isNova = (v: unknown): v is 1 | 2 | 3 | 4 => v === 1 || v === 2 || v === 3 || v === 4;
const isNutriGrade = (v: unknown): v is string => typeof v === 'string' && /^[A-E]$/.test(v);
const additiveName = (a: Additives.AdditiveView) => (a.name ? `${a.name} (${a.code})` : a.code);

export interface HealthInput {
  per100: Macros;
  saturatedFat?: number | null;
  transFat?: number | null;
  addedSugar?: number | null;
  sodium?: number | null;
  cholesterol?: number | null;
  micronutrients?: Record<string, number> | null;
  ingredients?: string | null;
  additives?: string[];
  allergens?: string[];
  novaGroup?: number | null;
  nutriScoreDeclared?: string | null;
  fruitVegLegumePct?: number | null;
  isBeverage?: boolean;
  proteinSource?: string | null;
  pdcaas?: number | null;
  servingGrams?: number | null;
  foodCategory?: string | null;
  /** LOOSE, FRESH_PREPARED or PACKAGED: FSSAI's HFSS rule is for packaged food. */
  productForm?: string | null;
  provenance?: { source?: string | null; verified?: boolean; needsReview?: boolean } | null;
}

interface Item {
  code: string;
  points: number;
  reason: string;
}

/** Full health report (sugar, saturated fat and sodium are needed for a grade). */
export function report(input: HealthInput, version: string = SCORE_VERSION): Record<string, any> {
  const p: Macros = { ...input.per100, fiber: input.per100.fiber ?? null, sugar: input.per100.sugar ?? null };
  const beverage = !!input.isBeverage;
  const unit = beverage ? '100 ml' : '100 g';
  const lights = TRAFFIC_LIGHTS[beverage ? 'beverage' : 'food'];
  const ingredientsText = input.ingredients ?? null;
  const inputAdditives = input.additives ?? [];
  const saturatedFat = input.saturatedFat ?? null;
  const transFat = input.transFat ?? null;
  const addedSugar = input.addedSugar ?? null;
  const sodium = input.sodium ?? null;
  const proteinSourceType = input.proteinSource ?? null;
  const servingGrams = input.servingGrams ?? null;
  let inputNova = input.novaGroup ?? null;

  // ---- Ingredients: additives, allergens, processing ----
  const additives = inputAdditives.map(Additives.describe);
  let worstConcern: string | null = null;
  for (const c of ['HIGH', 'MODERATE', 'LOW']) {
    if (additives.some((a) => a.concern === c)) {
      worstConcern = c;
      break;
    }
  }
  const ingredientsKnown = hasText(ingredientsText);
  // "Unprocessed" must fit the values: a plant food this fatty or salty was fried or salted.
  const notWhole =
    inputNova === 1 && WHOLE_PLANT_CATEGORIES.includes(input.foodCategory ?? '') && ((saturatedFat ?? 0) > WHOLE_PLANT_MAX.saturatedFat || (sodium ?? 0) > WHOLE_PLANT_MAX.sodium);
  if (notWhole) inputNova = null;
  const wholeFood = !ingredientsKnown && inputNova === 1;
  const additiveStatus = worstConcern ? `${worstConcern}_CONCERN` : ingredientsKnown || wholeFood ? 'NONE' : 'UNKNOWN';
  const declaredNova = isNova(inputNova) ? inputNova : null;
  const novaGroup = declaredNova ?? Additives.estimateNova(ingredientsText, inputAdditives);

  // ---- Food category ----
  const declaredCategory = FoodCategory.isCategory(input.foodCategory) ? input.foodCategory : null;
  const category = declaredCategory ?? FoodCategory.infer({ fat: p.fat, isBeverage: beverage, proteinSource: proteinSourceType, nova: novaGroup });
  const rule = FoodCategory.rule(category);
  const categoryName = category ? FoodCategory.NAMES[category] : null;
  const juice = beverage && (category === 'FRUIT' || category === 'VEGETABLE');
  const per100kcal = 100 / Math.max(p.calories, MIN_DENSITY_KCAL);

  // ---- Protein ----
  const source = proteinSourceType ? PROTEIN_SOURCES[proteinSourceType] ?? null : null;
  const pdcaas = input.pdcaas ?? source?.pdcaas ?? null;
  const proteinPct = energySplit(p).proteinPct;
  const isProteinSource = proteinPct >= PROTEIN_SOURCE_ENERGY_PCT;
  const density = proteinDensity(p);
  const proteinPerServing = servingGrams ? round1((p.protein * servingGrams) / 100) : null;

  // ---- Micronutrients ----
  const inputMicros = input.micronutrients ?? null;
  const micronutrients = Micronutrients.describe(inputMicros, beverage);
  const significant = micronutrients.filter((m) => m.significant);
  const microDensity = Micronutrients.density(inputMicros, p.calories);
  const mds = round1(microDensity.mds * (juice ? JUICE_MDS_FACTOR : 1));
  const microComplete = microDensity.known >= MDS_POINTS.minKnown;

  // ---- Sugar considered for scoring ----
  const scoredSugar: number | null = (juice ? p.sugar ?? addedSugar : addedSugar ?? (novaGroup === 1 ? (p.sugar === null ? null : 0) : p.sugar)) ?? null;
  const salt = sodium === null ? null : NutriScore.saltGrams(sodium);

  // ---- Positive points ----
  const positives: Item[] = [];
  const add = (code: string, points: number, reason: string) => positives.push({ code, points: round1(points), reason });
  add('PROTEIN_DENSITY', WEIGHTS.proteinDensity * clamp01(density / FULL_DENSITY), `${density} g protein per 100 kcal`);
  if (!isProteinSource) add('PROTEIN_QUALITY', 0, 'Not a significant protein source');
  else if (pdcaas === null) add('PROTEIN_QUALITY', WEIGHTS.proteinQuality / 2, 'Protein quality unknown (set the protein source)');
  else add('PROTEIN_QUALITY', WEIGHTS.proteinQuality * clamp01(pdcaas), `PDCAAS ${pdcaas}`);
  const fiber = p.fiber ?? 0;
  add('FIBER', WEIGHTS.fiber * clamp01(Math.max(fiber / FULL_FIBER.per100g, (fiber * per100kcal) / FULL_FIBER.per100kcal)), `${fiber} g fibre per ${unit}`);
  const significantNames = significant.map((m) => m.name);
  const microReason = significant.length
    ? `Source of ${listJoin(significantNames)}`
    : micronutrients.length
      ? 'Some vitamins and minerals, none at 15% RDA'
      : 'No vitamins or minerals entered';
  if (version === NEXT_SCORE_VERSION) {
    const max = microComplete ? MDS_POINTS.max : MDS_POINTS.partialMax;
    add(
      'MICRONUTRIENTS',
      Math.min(max, MDS_POINTS.max * clamp01(mds / MDS_POINTS.full)),
      `${microReason} (MDS ${mds}, ${microDensity.known} of ${Micronutrients.MDS_NUTRIENTS.length} known` +
        (juice ? ', halved for juice' : '') +
        (microComplete ? '' : `; at most ${max} points until ${MDS_POINTS.minKnown} are known`) +
        ')',
    );
  } else {
    let microPct = 0;
    for (const m of micronutrients) {
      if (Micronutrients.DISPLAY_ONLY.includes(m.code)) continue;
      microPct += Math.min(100, m.rdaPct * Math.max(1, per100kcal));
    }
    add('MICRONUTRIENTS', WEIGHTS.micronutrients * clamp01(microPct / FULL_MICRO_PCT), microReason);
  }
  // Freshly cooked (restaurant, home food) from whole ingredients, no worrying additives.
  const freshDish =
    input.productForm === 'FRESH_PREPARED' && !juice && (novaGroup === null || novaGroup === 3) && worstConcern !== 'HIGH' && worstConcern !== 'MODERATE';
  add(
    'PROCESSING',
    freshDish ? FRESH_DISH_PROCESSING_POINTS : novaGroup ? NOVA_POINTS[novaGroup] : UNKNOWN_NOVA_POINTS,
    freshDish ? 'Freshly cooked from whole ingredients' : novaGroup ? `NOVA ${novaGroup}: ${Additives.NOVA_LABELS[novaGroup]}` : 'Processing level unknown',
  );
  if (category) {
    add(
      'FOOD_GROUP',
      FoodCategory.foodGroupPoints(category, freshDish ? 1 : novaGroup) * (juice ? JUICE_GROUP_FACTOR : 1),
      juice
        ? `${categoryName} juice: counts towards ${(categoryName as string).toLowerCase()}s, less than the whole food (ICMR-NIN, WHO)`
        : rule!.foodGroup
          ? `${categoryName}: a food group to eat regularly (ICMR-NIN, WHO)`
          : (categoryName as string),
    );
  }
  const satFat = saturatedFat;
  const satFatRatio = satFat !== null && p.fat > 0 ? Math.min(100, (satFat * 100) / p.fat) : null;
  if (category === 'OIL_FAT' && satFatRatio !== null) {
    add(
      'FAT_QUALITY',
      WEIGHTS.fatQuality * (1 - ramp(satFatRatio, FoodCategory.SAT_FAT_RATIO[0], FoodCategory.SAT_FAT_RATIO[1])),
      `${Math.round(100 - satFatRatio)}% of the fat is unsaturated`,
    );
  }

  // ---- Penalties ----
  const penalties: Item[] = [];
  const penalize = (code: string, points: number, reason: string) => {
    if (points > 0) penalties.push({ code, points: round1(points), reason });
  };
  if (scoredSugar !== null) {
    penalize(
      'SUGAR',
      WEIGHTS.sugar * ramp(scoredSugar, lights.sugar[0], lights.sugar[1]),
      juice ? `${scoredSugar} g sugar per ${unit} (free sugar in juice, WHO)` : `${scoredSugar} g ${addedSugar !== null ? 'added ' : ''}sugar per ${unit}`,
    );
  }
  if (salt !== null) penalize('SODIUM', WEIGHTS.sodium * ramp(salt, lights.salt[0], lights.salt[1]), `${sodium} mg sodium per ${unit}`);
  if (rule?.saturatedFat === 'RATIO' && satFatRatio !== null) {
    penalize(
      'SATURATED_FAT',
      WEIGHTS.saturatedFat * ramp(satFatRatio, FoodCategory.SAT_FAT_RATIO[0], FoodCategory.SAT_FAT_RATIO[1]),
      `${satFat} g saturated fat per ${unit} (${Math.round(satFatRatio)}% of the fat)`,
    );
  } else if (satFat !== null) {
    const high = !beverage && rule?.saturatedFatHigh ? rule.saturatedFatHigh : lights.saturatedFat[1] * 2;
    penalize('SATURATED_FAT', WEIGHTS.saturatedFat * ramp(satFat, lights.saturatedFat[0], high), `${satFat} g saturated fat per ${unit}`);
  }
  let additivePenalty = 0;
  for (const a of additives) additivePenalty += a.concern === 'HIGH' ? 5 : a.concern === 'MODERATE' ? 2 : 0;
  const concerning = additives.filter((a) => a.concern !== 'LOW');
  penalize('ADDITIVES', Math.min(WEIGHTS.additives, additivePenalty), `Additives: ${listJoin(concerning.map(additiveName))}`);

  // ---- Caps ----
  const caps: Array<Record<string, any>> = [];
  const naturalTransFat =
    hasNaturalTransFat(category, ingredientsText, novaGroup) ||
    (freshDish && !INDUSTRIAL_FAT.test(ingredientsText ?? '') && (DAIRY_FAT.test(ingredientsText ?? '') || /\bpaneer\b|\bmilk\b|\bcurd\b|\bkhoa\b/i.test(ingredientsText ?? '') || RUMINANT_MEAT.test(ingredientsText ?? '')));
  const industrialTransFat = !naturalTransFat && (transFat ?? 0) > LIMITS.transFatLimit;
  if (industrialTransFat) caps.push({ code: 'TRANS_FAT', maxScore: LIMITS.transFatMaxScore, reason: `${transFat} g trans fat per ${unit}` });
  if (worstConcern === 'HIGH') caps.push({ code: 'HIGH_CONCERN_ADDITIVE', maxScore: LIMITS.highConcernAdditiveMaxScore, reason: 'Contains a high-concern additive' });
  if (novaGroup === 4) caps.push({ code: 'ULTRA_PROCESSED', maxScore: LIMITS.ultraProcessedMaxScore, reason: 'Ultra-processed food' });
  if (category && rule?.cap) caps.push({ code: category, ...rule.cap });

  // ---- WHO SEARO nutrient profile ----
  const who = WhoSearo.profile(
    {
      calories: p.calories,
      fat: p.fat,
      sugar: p.sugar,
      saturatedFat,
      addedSugar,
      sodium,
      transFat,
      naturalTransFat,
      additives: inputAdditives,
      servingGrams,
    },
    category,
    // Freshly cooked meat or fish (tandoori, fry) is not processed (cured, smoked) meat.
    { isBeverage: beverage, nova: freshDish && (category === 'MEAT' || category === 'FISH') ? 1 : novaGroup, proteinSource: proteinSourceType },
  );
  const whoExceeded = who.checks.filter((c) => c.exceeds === true);
  if (who.status === 'FAIL') {
    let many = whoExceeded.length >= 2 || who.exclusions.length > 0;
    if (freshDish) many = whoExceeded.some((c) => (c.value as number) >= FRESH_DISH_WHO_LIMIT_FACTOR * c.limit);
    caps.push({
      code: 'WHO_SEARO',
      maxScore: many ? LIMITS.whoManyExceededMaxScore : LIMITS.whoOneExceededMaxScore,
      reason: `Above WHO limits for ${who.category!.name.toLowerCase()}: ${listJoin([...whoExceeded.map(WhoSearo.describeCheck), ...who.exclusions.map(lowerFirst)])}`,
    });
  }

  // ---- FSSAI HFSS (packaged food) ----
  const hfss = fssaiHfss(p, saturatedFat, addedSugar, sodium, category, novaGroup, input.productForm ?? null);
  if (hfss.isHfss) {
    caps.push({
      code: 'FSSAI_HFSS',
      maxScore: hfss.over.length >= 2 ? LIMITS.hfssManyMaxScore : LIMITS.hfssOneMaxScore,
      reason: `High in fat, sugar or salt by FSSAI (HFSS): ${listJoin(hfss.over)}`,
    });
  }

  const unknownFacts: string[] = [];
  if (p.sugar === null) unknownFacts.push('sugar');
  if (saturatedFat === null) unknownFacts.push('saturatedFat');
  if (sodium === null) unknownFacts.push('sodium');
  let naturallyLow: string[] = novaGroup === 1 ? (rule?.naturallyLow ?? []).filter((f) => !(juice && f === 'sugar')) : [];
  // Oil and ghee have no sugar, and no sodium unless salted (the label says so).
  if (category === 'OIL_FAT' && novaGroup !== 4) naturallyLow = [...new Set([...naturallyLow, 'sugar', 'sodium'])];
  const notMeasured = unknownFacts.filter((f) => naturallyLow.includes(f));
  const missingFacts = unknownFacts.filter((f) => !naturallyLow.includes(f));
  const rated = missingFacts.length === 0;

  // Summed in the original order so float rounding lands on the same whole score.
  let positiveSum = 0;
  for (const i of positives) positiveSum += i.points;
  let penaltySum = 0;
  for (const i of penalties) penaltySum += i.points;
  const raw = WEIGHTS.base + positiveSum - penaltySum;

  let floor: { code: string; minScore: number; reason: string } | null =
    rated && novaGroup === 1 && !juice && !penalties.length && !caps.length
      ? {
          code: 'WHOLE_FOOD',
          minScore: rule?.floor ?? LIMITS.wholeFoodFloor,
          reason: rule?.floor ? `Whole ${(categoryName as string).toLowerCase()} with nothing to limit` : 'Unprocessed food with nothing to limit',
        }
      : null;
  let maxScore = 100;
  for (const c of caps) maxScore = Math.min(maxScore, c.maxScore);
  // Ghee, butter and oils: judged by fat quality and amount (ICMR-NIN); only industrial trans fat makes them "Limit".
  const cookingFat = category === 'OIL_FAT' && !industrialTransFat;
  const unsaturatedOil = cookingFat && satFatRatio !== null && satFatRatio <= COOKING_FAT.unsaturatedMaxSatPct;
  if (!floor && cookingFat && rated && satFatRatio !== null && worstConcern !== 'HIGH') {
    floor = unsaturatedOil
      ? { code: 'COOKING_FAT', minScore: COOKING_FAT.unsaturatedFloor, reason: 'Mostly unsaturated cooking oil (ICMR-NIN)' }
      : { code: 'COOKING_FAT', minScore: COOKING_FAT.saturatedFloor, reason: 'Ghee, butter or coconut oil: fine in small amounts (ICMR-NIN)' };
  }
  // "Limit" takes two crossed limits or a hard one; no or one crossed limit is at least "Moderate".
  const crossed = caps.filter((c) => c.maxScore <= LIMIT_CAP);
  if (!floor && rated && !crossed.length) {
    floor = { code: 'WITHIN_LIMITS', minScore: LIMITS.withinLimitsFloor, reason: 'Within ICMR-NIN, WHO and FSSAI limits' };
  } else if (!floor && rated && crossed.length === 1 && crossed[0].maxScore > LIMITS.whoManyExceededMaxScore) {
    floor = { code: 'ONE_LIMIT', minScore: LIMITS.withinLimitsFloor, reason: 'One limit crossed: Moderate' };
  }
  const score = Math.trunc(Math.max(floor?.minScore ?? 0, Math.min(maxScore, Math.round(raw))));
  const gradeInfo = rated ? gradeFor(score) : UNRATED;
  const dataCompleteness = completeness(input, category, inputNova);

  // ---- Traffic lights ----
  const light = (nutrient: keyof typeof lights, value: number | null, display: number | null) => {
    const lvl = level(value, lights[nutrient]);
    return { level: lvl, color: TONE_COLORS[LEVEL_TONE[lvl]], per100: display };
  };
  const trafficLights: Record<string, { level: string; color: string; per100: number | null }> = {
    fat: light('fat', p.fat, p.fat),
    saturatedFat: light('saturatedFat', saturatedFat, saturatedFat),
    sugar: light('sugar', p.sugar ?? null, p.sugar ?? null),
    salt: light('salt', salt, salt === null ? null : Math.round(salt * 100) / 100),
  };

  // ---- Nutri-Score ----
  const declared = isNutriGrade(input.nutriScoreDeclared) ? input.nutriScoreDeclared : null;
  const nutriInput: NutriScore.NutriInput = {
    calories: p.calories,
    protein: p.protein,
    carbs: p.carbs,
    fat: p.fat,
    fiber: p.fiber,
    sugar: p.sugar,
    saturatedFat,
    sodium,
    fruitVegLegumePct: input.fruitVegLegumePct ?? (novaGroup === 1 && category && FVL_CATEGORIES.includes(category) ? 100 : null),
  };
  const calculated = beverage
    ? NutriScore.calculateBeverage({ ...nutriInput, additives: input.additives ?? [], ingredients: ingredientsText })
    : NutriScore.calculate({
        ...nutriInput,
        fatsNutsSeeds: category === 'NUT_SEED' || category === 'OIL_FAT',
        cheese: isCheese(category, p, ingredientsText, beverage),
        redMeat: (category === 'MEAT' || category === 'PROCESSED_MEAT') && RED_MEAT.test(ingredientsText ?? ''),
      });
  const nutri = calculated
    ? { grade: calculated.grade, basis: 'CALCULATED', points: calculated.points }
    : declared && input.provenance?.verified
      ? { grade: declared, basis: 'DECLARED', points: null }
      : null;

  // ---- Plain-language summary ----
  const highlights: string[] = [];
  const warnings: string[] = [];
  if (novaGroup === 1 && juice) highlights.push(`Fresh ${(categoryName as string).toLowerCase()} juice, nothing added`);
  else if (novaGroup === 1 && category && WHOLE_FOOD_NAMES[category]) highlights.push(WHOLE_FOOD_NAMES[category]);
  const claim = PROTEIN_CLAIM_PCT[beverage ? 'beverage' : 'solid'];
  const proteinOfReference = (p.protein * 100) / REFERENCE_DAILY_PROTEIN_G;
  if (isProteinSource && proteinOfReference >= claim.high) highlights.push(`High in protein (${p.protein} g per ${unit})`);
  else if (isProteinSource && proteinOfReference >= claim.source) highlights.push(`Source of protein (${p.protein} g per ${unit})`);
  if (isProteinSource && proteinOfReference >= claim.source && source?.complete) highlights.push('Complete protein (all essential amino acids)');
  if ((p.fiber ?? 0) >= 6) highlights.push('High in fibre');
  else if ((p.fiber ?? 0) >= 3) highlights.push('Source of fibre');
  if (significant.length) highlights.push(`Source of ${listJoin(significantNames)}`);
  if (unsaturatedOil) highlights.push('Mostly unsaturated fat');
  if (novaGroup === 1 && !juice && !(category && WHOLE_FOOD_NAMES[category])) highlights.push('Unprocessed or minimally processed');
  if (additiveStatus === 'NONE') highlights.push('No additives');
  for (const [nutrient, name] of Object.entries(LIGHT_NAMES)) {
    const lvl = trafficLights[nutrient].level;
    if (lvl === 'LOW') highlights.push(`Low in ${name}`);
    // Every oil is high in fat: for ghee and oils the quality and amount matter instead.
    if (lvl === 'HIGH' && !(category === 'OIL_FAT' && (nutrient === 'fat' || nutrient === 'saturatedFat'))) warnings.push(`High in ${name}`);
  }
  if (category === 'OIL_FAT' && industrialTransFat) warnings.push(COOKING_FAT.industrialNote);
  if (cookingFat && satFatRatio !== null && !unsaturatedOil) warnings.push(COOKING_FAT.saturatedNote);
  if (cookingFat) warnings.push(COOKING_FAT.advice);
  if (notWhole) warnings.push('Not an unprocessed food: too much saturated fat or salt (fried or salted)');
  if (industrialTransFat) warnings.push(`Contains trans fat (${transFat} g per ${unit})`);
  if (novaGroup === 4) warnings.push('Ultra-processed food');
  if (whoExceeded.length && !cookingFat) warnings.push(`Above WHO limit for ${listJoin(whoExceeded.map((c) => WhoSearo.NUTRIENT_NAMES[c.nutrient]))}`);
  if (who.status === 'FAIL' && who.exclusions.length) warnings.push(`Not within WHO limits: ${listJoin(who.exclusions.map(lowerFirst))}`);
  if (who.status === 'PASS' && !WHO_CATEGORY_PERMITTED.includes(who.category?.code ?? '')) {
    highlights.push(`Within WHO limits for ${who.category!.name.toLowerCase()}`);
  }
  if (hfss.isHfss) warnings.push(`High in fat, sugar or salt by FSSAI (${listJoin(hfss.over)})`);
  if (rule?.cap) warnings.push(rule.cap.reason);
  if (category === 'REFINED_GRAIN') warnings.push('Refined grain (ICMR-NIN advises whole grains and millets)');
  if (concerning.length) warnings.push(`Additives to watch: ${listJoin(concerning.map(additiveName))}`);
  // Limits set by FSSAI, WHO and ICMR-NIN are the reasons shown first.
  const standard = (w: string) => /by FSSAI|WHO|ICMR-NIN|trans fat/.test(w);
  const ordered = [...warnings.filter(standard), ...warnings.filter((w) => !standard(w))];
  warnings.length = 0;
  warnings.push(...ordered);
  const concerns = [...warnings];
  const allergens = input.allergens ?? [];
  if (allergens.length) warnings.push(`Contains ${listJoin(allergens.map(lower))}`);

  return {
    scoreVersion: version,
    eatProteinScore: rated ? score : null,
    grade: gradeInfo.grade,
    color: TONE_COLORS[gradeInfo.tone],
    tone: gradeInfo.tone,
    label: gradeInfo.label,
    advice: gradeInfo.advice,
    verdict: conclude(gradeInfo.verdict, highlights, concerns, modestReasons(novaGroup, isProteinSource, p.fiber ?? 0, freshDish, salt, servingGrams)),
    ingredients: Additives.describeIngredients(ingredientsText),
    missingFacts,
    ignoredFacts: [],
    breakdown: { score, base: WEIGHTS.base, positives, penalties, caps, floor },
    highlights,
    warnings,
    trafficLights,
    nutriScore: nutri,
    who,
    // FSSAI HFSS check (packaged food); applies false for fresh, loose or unprocessed food.
    fssaiHfss: hfss,
    nova: novaGroup ? { group: novaGroup, label: Additives.NOVA_LABELS[novaGroup], estimated: declaredNova === null } : null,
    additives: {
      status: additiveStatus,
      color: TONE_COLORS[ADDITIVE_STATUS[additiveStatus].tone],
      label: wholeFood && !juice && additiveStatus === 'NONE' ? 'Whole food, no additives' : ADDITIVE_STATUS[additiveStatus].label,
      items: additives,
    },
    allergens: [...allergens],
    protein: {
      per100: p.protein,
      perServing: proteinPerServing,
      density,
      score: proteinScore(p),
      source: proteinSourceType,
      pdcaas,
      pdcaasEstimated: (input.pdcaas ?? null) === null && pdcaas !== null,
      isComplete: source?.complete ?? null,
      limitingAminoAcid: source?.limiting ?? null,
      dailyContributionPct: Math.round(((proteinPerServing ?? p.protein) * 100) / REFERENCE_DAILY_PROTEIN_G),
    },
    micronutrients,
    micronutrientDensity: { mds, known: microDensity.known, of: Micronutrients.MDS_NUTRIENTS.length, complete: microComplete },
    foodCategory: category ? { code: category, name: categoryName, inferred: declaredCategory === null } : null,
    dataCompleteness,
    confidence: confidenceOf(dataCompleteness, rated, input.provenance ?? null, notMeasured, category),
    notMeasured,
  };
}

/** Compact form for list screens. */
export function badge(r: Record<string, any>) {
  return {
    eatProteinScore: r.eatProteinScore,
    grade: r.grade,
    color: r.color,
    label: r.label,
    verdict: r.verdict.code,
    missingFacts: r.missingFacts,
    ignoredFacts: r.ignoredFacts,
    nutriScore: r.nutriScore?.grade ?? null,
    novaGroup: r.nova?.group ?? null,
    additiveStatus: r.additives.status,
    confidence: r.confidence.level,
  };
}

/** Share (0–100) of the facts that make a grade trustworthy. */
function completeness(input: HealthInput, category: string | null, nova: unknown): number {
  const checks = [
    category !== null,
    (input.per100.sugar ?? null) !== null,
    (input.saturatedFat ?? null) !== null,
    (input.sodium ?? null) !== null,
    (input.per100.fiber ?? null) !== null,
    (input.transFat ?? null) !== null,
    hasText(input.ingredients ?? null) || nova === 1,
    !!input.proteinSource || (input.pdcaas ?? null) !== null,
    Object.keys(input.micronutrients ?? {}).length > 0,
    !!input.servingGrams,
  ];
  return Math.trunc(Math.round((checks.filter(Boolean).length * 100) / checks.length));
}

const FACT_NAMES: Record<string, string> = { sugar: 'sugar', saturatedFat: 'saturated fat', sodium: 'sodium' };
const CONFIDENCE_ORDER = ['LOW', 'MEDIUM', 'HIGH'];

function confidenceOf(dataCompleteness: number, rated: boolean, provenance: HealthInput['provenance'], notMeasured: string[], category: string | null) {
  const reasons: string[] = [];
  let lvl = dataCompleteness >= 75 ? 'HIGH' : dataCompleteness >= 50 ? 'MEDIUM' : 'LOW';
  if (lvl !== 'HIGH') reasons.push(`Only ${dataCompleteness}% of the nutrition details are known`);
  const atMost = (max: string, reason: string) => {
    if (CONFIDENCE_ORDER.indexOf(lvl) > CONFIDENCE_ORDER.indexOf(max)) lvl = max;
    reasons.push(reason);
  };
  if (!rated) atMost('LOW', 'Sugar, saturated fat or sodium is missing');
  if (notMeasured.length && category) {
    const names = notMeasured.map((f) => FACT_NAMES[f]).join(' and ');
    atMost('MEDIUM', `Graded as unprocessed ${FoodCategory.NAMES[category].toLowerCase()}; ${names} not measured (naturally low)`);
  }
  const source = provenance?.source ?? null;
  const verified = !!provenance?.verified;
  const needsReview = !!provenance?.needsReview;
  if (needsReview) atMost('LOW', 'Matched by name from a food database, not yet checked against the pack');
  else if (!verified && !TRUSTED_SOURCES.includes(source ?? '')) {
    atMost('MEDIUM', source ? `Values from ${lower(source)}, not yet verified` : 'Values not yet verified');
  }
  return { level: lvl, reasons };
}
