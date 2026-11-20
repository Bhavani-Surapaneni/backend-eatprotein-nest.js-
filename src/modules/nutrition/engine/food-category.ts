/** Food categories and their scoring rules (Engine/FoodCategory.php). */
export const ALL = [
  'FRUIT',
  'VEGETABLE',
  'LEGUME',
  'WHOLE_GRAIN',
  'REFINED_GRAIN',
  'DAIRY',
  'EGG',
  'MEAT',
  'FISH',
  'NUT_SEED',
  'OIL_FAT',
  'BEVERAGE',
  'SNACK',
  'BAKERY',
  'BREAKFAST_CEREAL',
  'READY_MEAL',
  'PROCESSED_MEAT',
  'SWEET',
  'SUPPLEMENT',
] as const;

export const PLANT = ['FRUIT', 'VEGETABLE', 'LEGUME', 'WHOLE_GRAIN', 'REFINED_GRAIN', 'NUT_SEED'];
export const NO_FIBER = ['MEAT', 'FISH', 'EGG', 'DAIRY', 'OIL_FAT'];

export const NAMES: Record<string, string> = {
  FRUIT: 'Fruit',
  VEGETABLE: 'Vegetable',
  LEGUME: 'Pulses & legumes',
  WHOLE_GRAIN: 'Whole grain / millet',
  REFINED_GRAIN: 'Refined grain',
  DAIRY: 'Dairy',
  EGG: 'Egg',
  MEAT: 'Meat & poultry',
  FISH: 'Fish & seafood',
  NUT_SEED: 'Nuts & seeds',
  OIL_FAT: 'Oil, ghee & fat',
  BEVERAGE: 'Beverage',
  SNACK: 'Snack',
  BAKERY: 'Biscuit & bakery',
  BREAKFAST_CEREAL: 'Breakfast cereal',
  READY_MEAL: 'Ready meal',
  PROCESSED_MEAT: 'Processed meat',
  SWEET: 'Sweet & confectionery',
  SUPPLEMENT: 'Supplement',
};

export interface CategoryRule {
  foodGroup: number;
  saturatedFat: 'PER_100G' | 'RATIO';
  saturatedFatHigh?: number;
  cap?: { maxScore: number; reason: string };
  floor?: number;
  naturallyLow?: string[];
}

const WHOLE = ['sugar', 'saturatedFat', 'sodium'];

const RULES: Record<string, CategoryRule> = (() => {
  const rules: Record<string, CategoryRule> = {};
  for (const c of ALL) rules[c] = { foodGroup: 0, saturatedFat: 'PER_100G' };
  rules.FRUIT = { foodGroup: 25, saturatedFat: 'PER_100G', floor: 80, naturallyLow: WHOLE };
  rules.VEGETABLE = { foodGroup: 25, saturatedFat: 'PER_100G', floor: 80, naturallyLow: WHOLE };
  rules.LEGUME = { foodGroup: 15, saturatedFat: 'PER_100G', naturallyLow: WHOLE };
  rules.WHOLE_GRAIN = { foodGroup: 15, saturatedFat: 'PER_100G', naturallyLow: WHOLE };
  rules.FISH = { foodGroup: 15, saturatedFat: 'PER_100G', naturallyLow: ['sugar'] };
  rules.NUT_SEED = { foodGroup: 15, saturatedFat: 'RATIO', naturallyLow: ['sugar', 'sodium'] };
  rules.REFINED_GRAIN = { foodGroup: 5, saturatedFat: 'PER_100G', naturallyLow: WHOLE };
  rules.DAIRY = { foodGroup: 15, saturatedFat: 'PER_100G', saturatedFatHigh: 20, naturallyLow: ['sugar'] };
  rules.EGG = { foodGroup: 15, saturatedFat: 'PER_100G', naturallyLow: ['sugar', 'sodium'] };
  rules.MEAT = { foodGroup: 10, saturatedFat: 'PER_100G', naturallyLow: ['sugar', 'sodium'] };
  rules.OIL_FAT = { foodGroup: 0, saturatedFat: 'RATIO' };
  rules.PROCESSED_MEAT = { foodGroup: 0, saturatedFat: 'PER_100G', cap: { maxScore: 49, reason: 'Processed meat (WHO advises limiting it)' } };
  return rules;
})();

export const rules = (): Record<string, CategoryRule> => RULES;
export const rule = (category: string | null | undefined): CategoryRule | null => (category ? RULES[category] : null);

const GROUP_PROCESSING_FACTOR: Record<number, number> = { 1: 1, 2: 1, 3: 0.5, 4: 0 };
const UNKNOWN_PROCESSING_FACTOR = 0.5;

/** Processing scales the food-group points: fruit in a biscuit is not fruit. */
export function foodGroupPoints(category: string | null | undefined, nova: number | null | undefined): number {
  if (!category) return 0;
  const factor = nova ? GROUP_PROCESSING_FACTOR[nova] : UNKNOWN_PROCESSING_FACTOR;
  return RULES[category].foodGroup * factor;
}

/** Saturated fat % of total fat at which the ratio penalty starts / is full (Nutri-Score 2023). */
export const SAT_FAT_RATIO: [number, number] = [10, 64];
const OIL_FAT_MIN_FAT = 80;
const BY_PROTEIN_SOURCE: Record<string, string> = {
  DAIRY: 'DAIRY',
  EGG: 'EGG',
  LEGUME: 'LEGUME',
  SOY: 'LEGUME',
  NUT_SEED: 'NUT_SEED',
  MEAT_FISH: 'MEAT',
  CEREAL: 'REFINED_GRAIN',
};

/** Best guess when no category was set; fruit and vegetables stay unknown. */
export function infer(hints: { fat: number; isBeverage?: boolean; proteinSource?: string | null; nova?: number | null }): string | null {
  const proteinSource = hints.proteinSource ?? null;
  const nova = hints.nova ?? null;
  if (hints.isBeverage) return proteinSource === 'DAIRY' && nova !== 4 ? 'DAIRY' : 'BEVERAGE';
  if (hints.fat >= OIL_FAT_MIN_FAT && hints.fat <= 100) return 'OIL_FAT';
  if (!nova || nova === 4 || (nova === 3 && proteinSource === 'MEAT_FISH')) return null;
  return proteinSource ? BY_PROTEIN_SOURCE[proteinSource] ?? null : null;
}

export const isCategory = (value: unknown): value is string => typeof value === 'string' && (ALL as readonly string[]).includes(value);
