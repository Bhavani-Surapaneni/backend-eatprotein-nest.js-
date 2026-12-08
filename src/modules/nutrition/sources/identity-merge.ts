import { isNumber, unique } from '../core/js';
import * as Additives from '../engine/additives';
import * as FoodCategory from '../engine/food-category';
import * as Micronutrients from '../engine/micronutrients';
import { tokens } from './matching';

/* ───────────── Identity (Sources/Identity.php) ───────────── */

export const NAME_SEARCH_ORDER = ['INDIAN_RECIPE', 'ICMR_NIN', 'USDA', 'OPEN_FOOD_FACTS', 'FATSECRET'];

export const RULES = [
  'Every food word of the product is in the entry (brand and pack words are not required)',
  'No other fruit or vegetable in the entry ("apple-banana" is not banana); no baby food',
  'Same form: a juice matches only a juice, the whole food only the whole food',
  'Loose and freshly made food: not sweetened, not a juice drink, nectar or concentrate',
  'Loose raw food: not canned, dried, frozen, cooked or fried',
  'A packaged product stands in for fresh food only if its ingredients show no added sugar, no additives, NOVA 1',
];

const PRODUCE = [
  'apple', 'apricot', 'avocado', 'banana', 'blackberry', 'blueberry', 'cherry', 'coconut', 'cranberry', 'date',
  'fig', 'grape', 'grapefruit', 'guava', 'jackfruit', 'kiwi', 'kiwifruit', 'lemon', 'lime', 'litchi', 'lychee',
  'mango', 'muskmelon', 'cantaloupe', 'watermelon', 'orange', 'papaya', 'passion', 'peach', 'pear',
  'pineapple', 'plum', 'pomegranate', 'prune', 'raspberry', 'sapodilla', 'strawberry', 'tangerine',
  'beet', 'carrot', 'cucumber', 'celery', 'tomato', 'spinach', 'kale', 'cabbage', 'cauliflower', 'broccoli',
  'potato', 'onion', 'garlic', 'ginger', 'pumpkin', 'gourd', 'okra', 'eggplant', 'radish', 'turnip',
  'corn', 'mushroom', 'lettuce', 'aloe', 'wheatgrass', 'amla', 'gooseberry',
];
const FOOD_WORDS = [
  'chicken', 'lamb', 'goat', 'mutton', 'beef', 'pork', 'fish', 'shrimp', 'crab', 'egg', 'liver',
  'rice', 'wheat', 'flour', 'oat', 'millet', 'sorghum', 'barley', 'quinoa', 'semolina',
  'mung', 'pigeon', 'chickpea', 'kidney', 'lentil', 'mungo', 'soybean', 'tofu',
  'milk', 'yogurt', 'paneer', 'cheese', 'butter', 'ghee', 'cream', 'oil',
  'almond', 'cashew', 'peanut', 'walnut', 'pistachio', 'raisin', 'seed', 'flax', 'chia', 'sesame',
];
const OTHER_PRODUCT = /\b(baby ?food|infant|toddler|formula)\b/i;
const JUICE_LIKE = /\b(juice|drink|nectar|smoothie|cocktail|beverage|squash)\b/i;
const NOT_PRESSED = /\b(drink|nectar|cocktail|squash|ade|beverage|punch|concentrate|powder|frozen)\b/i;
const SWEETENED = /(?<!un)sweetened|added sugar|with sugar|sugar added|\bsyrup\b|\bhoney\b|\bcandied\b/i;
const NOT_RAW =
  /\b(canned|bottled|pickled|dried|dehydrated|frozen|powder|candied|fried|cooked|boiled|roasted|baked|stewed|grilled|braised|breaded|battered|cured|smoked|salted|sauce|soup|puree|paste|chips|dish)\b/i;
const SUGAR_INGREDIENT = /\b(sugar|sucrose|glucose|fructose|dextrose|syrup|honey|jaggery|maltodextrin|sweetener)\b/i;

const isFoodWord = (w: string) => PRODUCE.includes(w) || FOOD_WORDS.includes(w);

/** Is a database entry the same food as our product (lenient wording, strict identity)? */
export function checkIdentity(
  product: { name: string; form?: string | null; isDish?: boolean },
  candidate: { name: string; brand?: string | null; branded?: boolean; ingredients?: string | null; additives?: string[]; novaGroup?: number | null },
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const productName = product.name.toLowerCase();
  const candidateName = `${candidate.name} ${candidate.brand ?? ''}`.toLowerCase();
  const productWords = tokens(product.name);
  const candidateWords = tokens(candidateName);
  const missing = productWords.filter((w) => isFoodWord(w) && !candidateWords.includes(w));
  if (missing.length) reasons.push(`does not mention ${missing.join(', ')}`);
  const otherProduce = candidateWords.filter((w) => PRODUCE.includes(w) && !productWords.includes(w));
  if (otherProduce.length) reasons.push(`also contains ${otherProduce.join(', ')}`);
  if (OTHER_PRODUCT.test(candidateName) && !OTHER_PRODUCT.test(productName)) reasons.push('is baby food');
  const productIsJuice = JUICE_LIKE.test(productName);
  const candidateIsJuice = JUICE_LIKE.test(candidateName);
  if (productIsJuice !== candidateIsJuice) reasons.push(productIsJuice ? 'is the whole food, not a juice' : 'is a drink, not the whole food');
  const form = product.form ?? null;
  if (form === 'LOOSE' || form === 'FRESH_PREPARED') {
    if (SWEETENED.test(candidateName) && !SWEETENED.test(productName)) reasons.push('is sweetened');
    if (productIsJuice && NOT_PRESSED.test(candidateName) && !NOT_PRESSED.test(productName)) {
      reasons.push('is a juice drink or concentrate, not a pressed juice');
    }
    if (form === 'LOOSE' && !product.isDish) {
      const m = NOT_RAW.exec(candidateName);
      if (m && !productName.includes(m[1])) reasons.push(`is ${m[1]}, not the raw food`);
    }
    if (candidate.branded) reasons.push(...packedProductReasons(candidate));
  }
  return { ok: reasons.length === 0, reasons: unique(reasons) };
}

function packedProductReasons(candidate: { ingredients?: string | null; additives?: string[]; novaGroup?: number | null }): string[] {
  const reasons: string[] = [];
  const ingredients = String(candidate.ingredients ?? '').trim();
  if (ingredients === '') return ['is a packaged product with no ingredient list'];
  if (SUGAR_INGREDIENT.test(ingredients)) reasons.push('is a packaged product with added sugar');
  if (candidate.additives && candidate.additives.length) reasons.push('is a packaged product with additives');
  const nova = candidate.novaGroup ?? null;
  if ((nova ?? 1) > 1) reasons.push(`is a processed packaged product (NOVA ${nova})`);
  return reasons;
}

/* ───────────── LabelValues (Sources/LabelValues.php) ───────────── */

export interface LabelValues {
  basisGrams: number;
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  fiber: number | null;
  sugar: number | null;
  servingGrams: number | null;
  label: {
    saturatedFat: number | null;
    transFat: number | null;
    addedSugar: number | null;
    sodium: number | null;
    cholesterol: number | null;
    micronutrients: Record<string, number>;
    ingredients: string | null;
    allergens: string[];
    additives: string[];
    novaGroup: number | null;
    nutriScoreDeclared: string | null;
    isBeverage: boolean;
    proteinSource: string | null;
    foodCategory: string | null;
    [k: string]: unknown;
  };
  brandName: string | null;
  barcode: string | null;
}

/** Facts still needed for a grade: calories, protein, carbs, fat, sugar, saturatedFat, sodium. */
export function missingFacts(v: LabelValues): string[] {
  const missing: string[] = [];
  for (const f of ['calories', 'protein', 'carbs', 'fat', 'sugar'] as const) if (v[f] === null) missing.push(f);
  if (v.label.saturatedFat === null) missing.push('saturatedFat');
  if (v.label.sodium === null) missing.push('sodium');
  return missing;
}

/** Calories from macros (4/4/9) when a source gives macros but no energy. */
export function withCalories(v: LabelValues): LabelValues {
  if (v.calories !== null || v.protein === null || v.carbs === null || v.fat === null) return v;
  return { ...v, calories: Math.round(v.protein * 4 + v.carbs * 4 + v.fat * 9) };
}

/** Stored JSON → values with every key present. */
export function normalizeValues(values: unknown): LabelValues {
  let v: Record<string, any> = {};
  if (values && typeof values === 'object') v = values as Record<string, any>;
  else if (typeof values === 'string') {
    try {
      v = JSON.parse(values) ?? {};
    } catch {
      v = {};
    }
  }
  const label = v.label ?? {};
  return {
    basisGrams: 100,
    calories: v.calories ?? null,
    protein: v.protein ?? null,
    carbs: v.carbs ?? null,
    fat: v.fat ?? null,
    fiber: v.fiber ?? null,
    sugar: v.sugar ?? null,
    servingGrams: v.servingGrams ?? null,
    label: {
      saturatedFat: label.saturatedFat ?? null,
      transFat: label.transFat ?? null,
      addedSugar: label.addedSugar ?? null,
      sodium: label.sodium ?? null,
      cholesterol: label.cholesterol ?? null,
      micronutrients: label.micronutrients && !Array.isArray(label.micronutrients) ? label.micronutrients : {},
      ingredients: label.ingredients ?? null,
      allergens: label.allergens ?? [],
      additives: label.additives ?? [],
      novaGroup: label.novaGroup ?? null,
      nutriScoreDeclared: label.nutriScoreDeclared ?? null,
      isBeverage: label.isBeverage ?? false,
      proteinSource: label.proteinSource ?? null,
      foodCategory: label.foodCategory ?? null,
    },
    brandName: v.brandName ?? null,
    barcode: v.barcode ?? null,
  };
}

/* ───────────── Merge (Sources/Merge.php) ───────────── */

export const SOURCE_PRIORITY = [
  'LAB_TESTED',
  'PRODUCT_LABEL',
  'OPEN_FOOD_FACTS:BARCODE',
  'ICMR_NIN',
  'MANUAL',
  // Calculated from IFCT 2017 ingredients; a restaurant's own recipe can differ.
  'INDIAN_RECIPE',
  'USDA',
  'OPEN_FOOD_FACTS',
  'FATSECRET',
  'LEGACY_IMPORT',
];
const KIND_ORDER: Array<string | null> = ['BARCODE', 'ADMIN_PICK', null, 'NAME_MATCH'];

export interface SourceInput {
  source: string;
  recordId: number | null;
  kind?: string | null;
  confidence?: number | null;
  values: LabelValues;
}

export function sourceRank(input: SourceInput): number {
  const exact = SOURCE_PRIORITY.indexOf(`${input.source}:${input.kind ?? 'null'}`);
  const rank = exact !== -1 ? exact : SOURCE_PRIORITY.indexOf(input.source);
  return rank !== -1 ? rank : SOURCE_PRIORITY.length;
}

const kindIndex = (kind: string | null | undefined) => KIND_ORDER.indexOf(kind ?? null);

/** Stable sort by priority, then link kind. */
export function sortByPriority(inputs: SourceInput[]): SourceInput[] {
  return inputs
    .map((input, i) => ({ input, i }))
    .sort((a, b) => sourceRank(a.input) - sourceRank(b.input) || kindIndex(a.input.kind) - kindIndex(b.input.kind) || a.i - b.i)
    .map(({ input }) => input);
}

export const CORE_FIELDS = ['calories', 'protein', 'carbs', 'fat'] as const;

export const COMPARED_FIELDS: Record<string, { name: string; unit: string; minDiff: number }> = {
  calories: { name: 'Energy', unit: 'kcal', minDiff: 25 },
  protein: { name: 'Protein', unit: 'g', minDiff: 1.5 },
  carbs: { name: 'Carbohydrates', unit: 'g', minDiff: 3 },
  fat: { name: 'Fat', unit: 'g', minDiff: 1.5 },
  fiber: { name: 'Fibre', unit: 'g', minDiff: 1.5 },
  sugar: { name: 'Sugars', unit: 'g', minDiff: 2 },
  saturatedFat: { name: 'Saturated fat', unit: 'g', minDiff: 1 },
  transFat: { name: 'Trans fat', unit: 'g', minDiff: 0.3 },
  addedSugar: { name: 'Added sugars', unit: 'g', minDiff: 2 },
  sodium: { name: 'Sodium', unit: 'mg', minDiff: 60 },
  cholesterol: { name: 'Cholesterol', unit: 'mg', minDiff: 15 },
};

export const CONFLICT_RATIO = 0.2;

const LABEL_FIELDS = ['saturatedFat', 'transFat', 'addedSugar', 'sodium', 'cholesterol', 'ingredients', 'novaGroup', 'nutriScoreDeclared', 'proteinSource', 'foodCategory'];

export const mergedFields = (): string[] => ['fiber', 'sugar', 'servingGrams', ...LABEL_FIELDS, ...Micronutrients.codes().map((c) => `micronutrients.${c}`)];

/** LabelValues → { field: value }, nulls included. */
export function flatten(v: LabelValues): Record<string, any> {
  const flat: Record<string, any> = {
    calories: v.calories ?? null,
    protein: v.protein ?? null,
    carbs: v.carbs ?? null,
    fat: v.fat ?? null,
    fiber: v.fiber ?? null,
    sugar: v.sugar ?? null,
    servingGrams: v.servingGrams ?? null,
  };
  for (const f of LABEL_FIELDS) flat[f] = v.label?.[f] ?? null;
  for (const c of Micronutrients.codes()) flat[`micronutrients.${c}`] = v.label?.micronutrients?.[c] ?? null;
  return flat;
}

const at = (i: SourceInput) => ({ source: i.source, recordId: i.recordId });

/** Merged values with provenance, or null when no source has all four core facts. */
export function mergeSources(inputs: SourceInput[], opts: { packaged?: boolean } = {}) {
  const sorted = sortByPriority(inputs);
  const coreIndex = sorted.findIndex((input) => CORE_FIELDS.every((f) => (input.values[f] ?? null) !== null));
  if (coreIndex === -1) return null;
  const core = sorted[coreIndex];
  const provenance: Record<string, { source: string; recordId: number | null }> = {};
  const flat = flatten(core.values);
  for (const f of CORE_FIELDS) provenance[f] = at(core);
  const flats = sorted.map((i) => flatten(i.values));
  const ownLabel = (index: number) => {
    const i = sorted[index];
    return index === coreIndex || i.kind === 'BARCODE' || i.kind === 'ADMIN_PICK' || i.recordId === null;
  };
  for (const field of mergedFields()) {
    const onlyOwn = !!opts.packaged && field.startsWith('micronutrients.');
    let fromIndex: number | null = null;
    for (let index = 0; index < sorted.length; index++) {
      if (onlyOwn && !ownLabel(index)) continue;
      if (flats[index][field] !== null) {
        fromIndex = index;
        break;
      }
    }
    flat[field] = fromIndex === null ? null : flats[fromIndex][field];
    if (fromIndex !== null) provenance[field] = at(sorted[fromIndex]);
  }
  const micronutrients: Record<string, number> = {};
  for (const c of Micronutrients.codes()) {
    const v = flat[`micronutrients.${c}`];
    if (isNumber(v)) micronutrients[c] = v;
  }
  const label = core.values.label;
  const ingredientsFrom = provenance.ingredients ? valuesOf(sorted, provenance.ingredients) : null;
  const barcodeInput = sorted.find((i) => i.kind === 'BARCODE') ?? null;
  return {
    core,
    provenance,
    values: {
      basisGrams: 100,
      calories: flat.calories,
      protein: flat.protein,
      carbs: flat.carbs,
      fat: flat.fat,
      fiber: flat.fiber,
      sugar: flat.sugar,
      servingGrams: flat.servingGrams,
      label: {
        ...label,
        saturatedFat: flat.saturatedFat,
        transFat: flat.transFat,
        addedSugar: flat.addedSugar,
        sodium: flat.sodium,
        cholesterol: flat.cholesterol,
        micronutrients,
        ingredients: flat.ingredients,
        additives: ingredientsFrom ? ingredientsFrom.label.additives : label.additives,
        allergens: ingredientsFrom ? ingredientsFrom.label.allergens : label.allergens,
        novaGroup: flat.novaGroup,
        nutriScoreDeclared: flat.nutriScoreDeclared,
        proteinSource: flat.proteinSource,
        foodCategory: flat.foodCategory,
      },
      brandName: barcodeInput?.values.brandName ?? null,
      barcode: barcodeInput?.values.barcode ?? null,
    } as LabelValues,
  };
}

function valuesOf(inputs: SourceInput[], from: { source: string; recordId: number | null }): LabelValues {
  const found = inputs.find((i) => i.source === from.source && i.recordId === from.recordId);
  return (found ?? inputs[0]).values;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Fields where a linked source disagrees with the product's current value. */
export function findConflicts(current: Record<string, any>, provenance: Record<string, any>, sources: SourceInput[]) {
  const conflicts: Array<Record<string, any>> = [];
  for (const [field, info] of Object.entries(COMPARED_FIELDS)) {
    const value = current[field] ?? null;
    if (!isNumber(value)) continue;
    const from = provenance[field] ?? { source: 'MANUAL', recordId: null };
    const others: Array<Record<string, any>> = [];
    for (const s of sources) {
      if (s.recordId !== null && s.recordId === (from.recordId ?? null)) continue;
      const other = flatten(s.values)[field];
      if (!isNumber(other)) continue;
      const diff = Math.abs(other - value);
      const difference = diff / Math.max(Math.abs(value), Math.abs(other), 1e-9);
      if (difference > CONFLICT_RATIO && diff > info.minDiff) {
        others.push({ source: s.source, recordId: s.recordId, value: other, difference: round2(difference) });
      }
    }
    if (others.length) conflicts.push({ field, name: info.name, unit: info.unit, current: { ...from, value }, others });
  }
  return conflicts;
}

/** `===` between values that may have round-tripped through JSON (2 vs 2.0). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (isNumber(a) && isNumber(b)) return a == b;
  if (Array.isArray(a) && Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
  if (a && b && typeof a === 'object' && typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

/** Provenance after an admin saves: unchanged values keep their origin; `credit` says where changed ones came from. */
export function provenanceAfterEdit(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  previous: Record<string, any>,
  credit: (field: string, value: unknown) => unknown,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(after)) {
    if (value === null || value === undefined) continue;
    const same = Object.prototype.hasOwnProperty.call(before, field) && sameValue(before[field], value);
    next[field] = same && previous[field] ? previous[field] : credit(field, value);
  }
  return next;
}

/** Provenance of a product saved before it was tracked: everything from its one source. */
export function wholeProvenance(values: Record<string, unknown>, from: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [f, v] of Object.entries(values)) if (v !== null && v !== undefined) out[f] = from;
  return out;
}

/* ───────────── Derive (Sources/Derive.php) ───────────── */

const ADDED_SUGAR = /sugar|jaggery|\bgur\b|khandsari|misri|honey|syrup|molasses|treacle|dextrose|glucose|fructose|sucrose|maltose|invert|caramel|fruit juice concentrate/i;
const ANIMAL = /ghee|butter|lard|tallow|\bmeat\b|chicken|mutton|beef|pork|gelatin/i;
export const ENERGY_FORMULA = '4 × protein + 4 × carbohydrate + 9 × fat';

/** Fills empty fields that follow from what is known (only empty fields, each with its reason). */
export function deriveValues(input: LabelValues, ctx: { wholeFood?: boolean; form?: string | null; foodCategory?: string | null }) {
  const v: LabelValues = { ...input, label: { ...input.label } };
  const calculated: Record<string, string> = {};
  const text = String(v.label.ingredients ?? '').trim();
  const ingredients = ctx.wholeFood ? null : text !== '' ? text : null;
  const category = ctx.foodCategory ?? v.label.foodCategory ?? null;
  const fill = (field: 'calories' | 'sugar' | 'fiber', value: number | null, why: string) => {
    if (v[field] !== null || value === null) return;
    v[field] = value;
    calculated[field] = why;
  };
  const fillLabel = (field: string, value: unknown, why: string) => {
    if (v.label[field] !== null || value === null || value === undefined) return;
    v.label[field] = value;
    calculated[field] = why;
  };
  if (v.protein !== null && v.carbs !== null && v.fat !== null) fill('calories', Math.round(v.protein * 4 + v.carbs * 4 + v.fat * 9), ENERGY_FORMULA);
  if (ingredients) {
    if (!v.label.allergens.length) {
      const found = Additives.detectAllergens(ingredients);
      if (found.length) {
        v.label.allergens = found;
        calculated.allergens = 'read from the ingredients';
      }
    }
    if (!v.label.additives.length) {
      const found = Additives.extract(ingredients);
      if (found.length) {
        v.label.additives = found;
        calculated.additives = 'INS numbers in the ingredients';
      }
    }
  }
  fillLabel(
    'novaGroup',
    ctx.wholeFood ? 1 : Additives.estimateNova(ingredients, v.label.additives),
    ctx.wholeFood ? 'sold as the whole, unprocessed food' : 'estimated from the ingredients',
  );
  const whole = !!ctx.wholeFood || v.label.novaGroup === 1;
  if (v.carbs !== null && v.carbs == 0) {
    fill('sugar', 0, 'no carbohydrate');
    fill('fiber', 0, 'no carbohydrate');
    fillLabel('addedSugar', 0, 'no carbohydrate');
  }
  if (v.fat !== null && v.fat == 0) {
    fillLabel('saturatedFat', 0, 'no fat');
    fillLabel('transFat', 0, 'no fat');
  }
  const plant = category !== null && FoodCategory.PLANT.includes(category);
  const animalIngredient =
    ingredients !== null && (ANIMAL.test(ingredients) || Additives.detectAllergens(ingredients).some((a) => ['MILK', 'EGG', 'FISH', 'CRUSTACEAN'].includes(a)));
  if (plant && !animalIngredient) fillLabel('cholesterol', 0, 'plant food: no cholesterol');
  if (category !== null && FoodCategory.NO_FIBER.includes(category) && (whole || v.label.novaGroup === 2)) fill('fiber', 0, 'animal food or oil: no fibre');
  if (whole) {
    fillLabel('addedSugar', 0, 'whole food: nothing added');
    if (plant) fillLabel('transFat', 0, 'unprocessed plant food: no trans fat');
  } else if (ingredients && !ADDED_SUGAR.test(ingredients)) {
    fillLabel('addedSugar', 0, 'no sugar, jaggery, honey or syrup in the ingredients');
  }
  return { values: v, calculated };
}
