import { isNumber, roundTo, sortStrings, unique } from '../core/js';
import * as Additives from '../engine/additives';
import * as Micronutrients from '../engine/micronutrients';
import { flatten, LabelValues, missingFacts, withCalories } from './identity-merge';

/** An ingredient list that cannot be turned into shares (message shown to the admin). */
export class RecipeError extends Error {}

const emptyLabel = (): LabelValues['label'] => ({
  saturatedFat: null,
  transFat: null,
  addedSugar: null,
  sodium: null,
  cholesterol: null,
  micronutrients: {},
  ingredients: null,
  allergens: [],
  additives: [],
  novaGroup: null,
  nutriScoreDeclared: null,
  isBeverage: false,
  proteinSource: null,
  foodCategory: null,
});

/* ───────────── USDA FoodData Central (Sources/Usda.php) ───────────── */

export const USDA_DATA_TYPES = ['Foundation', 'SR Legacy', 'Survey (FNDDS)'];
const N = {
  energyKcal: '208',
  energyAtwaterGeneral: '957',
  protein: '203',
  carbs: '205',
  fat: '204',
  fiber: '291',
  sugars: '269',
  saturatedFat: '606',
  transFat: '605',
  sodium: '307',
  cholesterol: '601',
};
const MICRO_NUMBERS: Record<string, string> = {
  vitaminA: '320', vitaminD: '328', vitaminE: '323', vitaminC: '401', thiamine: '404', riboflavin: '405', niacin: '406',
  vitaminB6: '415', folate: '435', vitaminB12: '418', vitaminK: '430', pantothenicAcid: '410', biotin: '416', choline: '421',
  calcium: '301', iron: '303', zinc: '309', magnesium: '304', potassium: '306', phosphorus: '305', iodine: '314',
  selenium: '317', copper: '312', manganese: '315',
};
const FACTOR: Record<string, Record<string, number>> = {
  g: { G: 1, MG: 1e-3, UG: 1e-6 },
  mg: { G: 1e3, MG: 1, UG: 1e-3 },
  'µg': { G: 1e6, MG: 1e3, UG: 1 },
  kcal: { KCAL: 1, KJ: 1 / 4.184 },
};
const PROTEIN_SOURCE_BY_CATEGORY: Array<[RegExp, string]> = [
  [/poultry|beef|pork|lamb|veal|game|sausages|luncheon|finfish|shellfish|fish|chicken|meat/i, 'MEAT_FISH'],
  [/egg/i, 'EGG'],
  [/dairy|milk|cheese|yogurt/i, 'DAIRY'],
  [/legume/i, 'LEGUME'],
  [/nut and seed|nuts|seeds/i, 'NUT_SEED'],
  [/cereal|grain|pasta|baked|bread|rice(?! mixed)/i, 'CEREAL'],
];
const FOOD_CATEGORY_BY_USDA: Array<[RegExp, string]> = [
  [/sausage|luncheon|cold cut|frankfurter|bacon/i, 'PROCESSED_MEAT'],
  [/beverage|soft drink|coffee|\btea\b|drink/i, 'BEVERAGE'],
  [/sweets|candy|confection|chocolate|ice cream|dessert/i, 'SWEET'],
  [/snack|chips|crackers/i, 'SNACK'],
  [/breakfast cereal|ready-to-eat cereal/i, 'BREAKFAST_CEREAL'],
  [/baked|bread|cookie|biscuit|cake|pastr/i, 'BAKERY'],
  [/mixed dish|sandwich|pizza|soup|entree|meal/i, 'READY_MEAL'],
  [/fats and oils|\boils?\b|butter|margarine/i, 'OIL_FAT'],
  [/finfish|shellfish|fish|seafood/i, 'FISH'],
  [/poultry|beef|pork|lamb|veal|game|meat|chicken/i, 'MEAT'],
  [/milk|cheese|yogurt|dairy|cream/i, 'DAIRY'],
  [/egg/i, 'EGG'],
  [/legume|beans|lentil/i, 'LEGUME'],
  [/nut and seed|nuts|seeds/i, 'NUT_SEED'],
  [/fruit/i, 'FRUIT'],
  [/vegetable/i, 'VEGETABLE'],
  [/cereal grain|grain|pasta|rice/i, 'REFINED_GRAIN'],
];
const USDA_WHOLE_GRAIN = /whole|brown|\boats?\b|millet|bajra|jowar|ragi|barley|quinoa|buckwheat|bulgur/i;

const categoryText = (food: Record<string, any>) => {
  const c = food.foodCategory ?? '';
  return c && typeof c === 'object' ? String(c.description ?? '') : String(c);
};

export function usdaFoodCategory(food: Record<string, any>): string | null {
  const description = String(food.description ?? '');
  const usdaCategory = categoryText(food);
  if (/\bjuice\b/i.test(description)) return 'BEVERAGE';
  if (/dairy and egg/i.test(usdaCategory)) return /^egg/i.test(description) ? 'EGG' : 'DAIRY';
  const hit = FOOD_CATEGORY_BY_USDA.find(([re]) => re.test(usdaCategory));
  const category = hit ? hit[1] : null;
  return category === 'REFINED_GRAIN' && USDA_WHOLE_GRAIN.test(description) ? 'WHOLE_GRAIN' : category;
}

function usdaProteinSource(food: Record<string, any>): string | null {
  const description = String(food.description ?? '');
  const usdaCategory = categoryText(food);
  const text = `${usdaCategory} ${description}`;
  if (/mixed dish|sandwich|pizza|soup|salad/i.test(usdaCategory)) return null;
  if (/^soy|tofu|soybean/i.test(description)) return 'SOY';
  if (/^egg/i.test(description)) return 'EGG';
  const hit = PROTEIN_SOURCE_BY_CATEGORY.find(([re]) => re.test(text));
  return hit ? hit[1] : null;
}

export function mapUsda(food: Record<string, any>) {
  const byNumber = new Map<string, Record<string, any>>();
  for (const n of food.foodNutrients ?? []) {
    const value = n.value ?? null;
    if (n.nutrientNumber && isNumber(value) && value >= 0) byNumber.set(String(n.nutrientNumber), n);
  }
  const amount = (number: string, unit = 'g'): number | null => {
    const n = byNumber.get(number);
    if (!n) return null;
    const factor = FACTOR[unit]?.[String(n.unitName ?? '').toUpperCase()];
    return factor === undefined ? null : roundTo(n.value * factor, 2);
  };
  const micronutrients: Record<string, number> = {};
  for (const [code, number] of Object.entries(MICRO_NUMBERS)) {
    const v = amount(number, Micronutrients.ALL[code].unit);
    if (v !== null) micronutrients[code] = v;
  }
  const description = String(food.description ?? '');
  const dataType = food.dataType ?? null;
  const generic = dataType === 'Foundation' || dataType === 'SR Legacy';
  const values = withCalories({
    basisGrams: 100,
    calories: amount(N.energyKcal, 'kcal') ?? amount(N.energyAtwaterGeneral, 'kcal'),
    protein: amount(N.protein),
    carbs: amount(N.carbs),
    fat: amount(N.fat),
    fiber: amount(N.fiber),
    sugar: amount(N.sugars),
    servingGrams: null,
    label: {
      ...emptyLabel(),
      saturatedFat: amount(N.saturatedFat),
      transFat: amount(N.transFat),
      sodium: amount(N.sodium, 'mg'),
      cholesterol: amount(N.cholesterol, 'mg'),
      micronutrients,
      novaGroup: generic && /\braw\b|\bfresh\b/i.test(description) ? 1 : null,
      isBeverage: /beverage|juice|drink/i.test(categoryText(food)),
      proteinSource: usdaProteinSource(food),
      foodCategory: usdaFoodCategory(food),
    },
    brandName: null,
    barcode: null,
  });
  return {
    name: description,
    externalId: String(food.fdcId),
    dataType,
    url: `https://fdc.nal.usda.gov/food-details/${food.fdcId}/nutrients`,
    values,
    missing: missingFacts(values),
  };
}

/* ───────────── Open Food Facts (Sources/OpenFoodFacts.php) ───────────── */

export const OFF_FIELDS =
  'code,product_name,product_name_en,brands,image_front_url,serving_quantity,categories_tags,countries_tags,nutriments,ingredients_text,ingredients_text_en,additives_tags,allergens_tags,nova_group,nutriscore_grade';

const OFF_FOOD_CATEGORIES: Array<[string, string[]]> = [
  ['SWEET', ['en:confectioneries', 'en:chocolates', 'en:candies', 'en:desserts', 'en:ice-creams', 'en:indian-sweets']],
  ['BAKERY', ['en:biscuits', 'en:cookies', 'en:cakes', 'en:breads', 'en:pastries', 'en:biscuits-and-cakes']],
  ['BREAKFAST_CEREAL', ['en:breakfast-cereals']],
  ['SNACK', ['en:salty-snacks', 'en:chips-and-fries', 'en:crisps', 'en:snacks']],
  ['READY_MEAL', ['en:meals', 'en:prepared-meals', 'en:instant-noodles', 'en:noodles']],
  ['PROCESSED_MEAT', ['en:sausages', 'en:hams', 'en:prepared-meats', 'en:cured-meats']],
  ['SUPPLEMENT', ['en:dietary-supplements', 'en:bodybuilding-supplements', 'en:protein-powders']],
  ['OIL_FAT', ['en:fats', 'en:vegetable-oils', 'en:ghee', 'en:butters']],
  ['DAIRY', ['en:dairies', 'en:milks', 'en:yogurts', 'en:cheeses', 'en:paneer']],
  ['BEVERAGE', ['en:beverages']],
  ['EGG', ['en:eggs']],
  ['FISH', ['en:fishes', 'en:seafood']],
  ['MEAT', ['en:meats', 'en:poultries']],
  ['NUT_SEED', ['en:nuts', 'en:seeds']],
  ['LEGUME', ['en:legumes', 'en:pulses']],
  ['FRUIT', ['en:fruits']],
  ['VEGETABLE', ['en:vegetables']],
  ['WHOLE_GRAIN', ['en:whole-grain-flours', 'en:oat-flakes', 'en:millets']],
  ['REFINED_GRAIN', ['en:rices', 'en:flours', 'en:pastas', 'en:cereals-and-their-products']],
];

export function offFoodCategory(tags: string[] | null | undefined): string | null {
  const list = tags ?? [];
  const hit = OFF_FOOD_CATEGORIES.find(([, match]) => match.some((t) => list.includes(t)));
  return hit ? hit[0] : null;
}

const OFF_ALLERGENS: Record<string, string> = {
  'en:gluten': 'GLUTEN',
  'en:milk': 'MILK',
  'en:eggs': 'EGG',
  'en:peanuts': 'PEANUT',
  'en:nuts': 'TREE_NUT',
  'en:soybeans': 'SOY',
  'en:fish': 'FISH',
  'en:crustaceans': 'CRUSTACEAN',
  'en:sulphur-dioxide-and-sulphites': 'SULPHITE',
};
const OFF_MICRONUTRIENTS: Record<string, string> = {
  vitaminA: 'vitamin-a', vitaminD: 'vitamin-d', vitaminE: 'vitamin-e', vitaminC: 'vitamin-c', thiamine: 'vitamin-b1',
  riboflavin: 'vitamin-b2', niacin: 'vitamin-pp', vitaminB6: 'vitamin-b6', folate: 'vitamin-b9', vitaminB12: 'vitamin-b12',
  vitaminK: 'vitamin-k', pantothenicAcid: 'pantothenic-acid', biotin: 'biotin', choline: 'choline', calcium: 'calcium',
  iron: 'iron', zinc: 'zinc', magnesium: 'magnesium', potassium: 'potassium', phosphorus: 'phosphorus', iodine: 'iodine',
  selenium: 'selenium', copper: 'copper', manganese: 'manganese',
};
const GRAMS_TO_UNIT: Record<string, number> = { mg: 1e3, 'µg': 1e6 };

/** A non-negative finite number from OFF data (numeric strings accepted). */
export function offNum(value: unknown): number | null {
  let v = value;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t === '' || !/^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(t)) return null;
    v = Number(t);
  }
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function brandOf(product: Record<string, any>): string | null {
  const brands = product.brands ?? null;
  if (brands === null) return null;
  const list = Array.isArray(brands) ? brands : String(brands).split(',');
  const first = String(list[0] ?? '').trim();
  return first !== '' ? first : null;
}

export function mapOpenFoodFacts(product: Record<string, any>) {
  const n = product.nutriments ?? {};
  const raw = (key: string) => offNum(n[`${key}_100g`] ?? null);
  const g = (key: string) => {
    const v = raw(key);
    return v === null ? null : roundTo(v, 2);
  };
  const energy = g('energy');
  const kcal = g('energy-kcal') ?? (energy === null ? null : roundTo(energy / 4.184, 0));
  const salt = raw('salt');
  const sodiumG = raw('sodium') ?? (salt === null ? null : salt / 2.5);
  const cholesterolG = raw('cholesterol');
  const micronutrients: Record<string, number> = {};
  for (const [code, offKey] of Object.entries(OFF_MICRONUTRIENTS)) {
    const grams = raw(offKey);
    if (grams !== null) micronutrients[code] = roundTo(grams * GRAMS_TO_UNIT[Micronutrients.ALL[code].unit], 2);
  }
  const nova = offNum(product.nova_group ?? null);
  const grade = typeof product.nutriscore_grade === 'string' ? product.nutriscore_grade.toUpperCase() : null;
  const ingredients = String(product.ingredients_text_en || product.ingredients_text || '').trim();
  const allergens: string[] = [];
  for (const tag of product.allergens_tags ?? []) if (OFF_ALLERGENS[tag]) allergens.push(OFF_ALLERGENS[tag]);
  const additives: string[] = [];
  for (const tag of product.additives_tags ?? []) {
    const code = Additives.normalize(String(tag).replace(/^en:e/i, ''));
    if (code !== null) additives.push(code);
  }
  const categories: string[] = product.categories_tags ?? [];
  const values = withCalories({
    basisGrams: 100,
    calories: kcal,
    protein: g('proteins'),
    carbs: g('carbohydrates'),
    fat: g('fat'),
    fiber: g('fiber'),
    sugar: g('sugars'),
    servingGrams: offNum(product.serving_quantity ?? null) || null,
    label: {
      ...emptyLabel(),
      saturatedFat: g('saturated-fat'),
      transFat: g('trans-fat'),
      addedSugar: g('added-sugars'),
      sodium: sodiumG === null ? null : roundTo(sodiumG * 1000, 1),
      cholesterol: cholesterolG === null ? null : roundTo(cholesterolG * 1000, 1),
      micronutrients,
      ingredients: ingredients !== '' ? ingredients : null,
      allergens: unique(allergens),
      additives: sortStrings(unique(additives)),
      novaGroup: nova !== null && nova >= 1 && nova <= 4 ? Math.trunc(nova) : null,
      nutriScoreDeclared: grade && /^[A-E]$/.test(grade) ? grade : null,
      isBeverage: categories.includes('en:beverages'),
      foodCategory: offFoodCategory(categories),
    },
    brandName: brandOf(product),
    barcode: product.code ?? null,
  });
  return {
    name: product.product_name_en || product.product_name || null,
    imageUrl: product.image_front_url ?? null,
    url: product.code ? `https://world.openfoodfacts.org/product/${product.code}` : null,
    values,
    missing: missingFacts(values),
  };
}

/* ───────────── FatSecret (Sources/FatSecret.php) ───────────── */

/** FatSecret returns one object instead of a one-item list. */
export function asArray<T = any>(value: unknown): T[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value as T[];
  return [value as T];
}

function fsNum(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'string' && !/^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(value)) return null;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function metricAmount(s: Record<string, any>): number | null {
  const unit = String(s.metric_serving_unit ?? '').toLowerCase();
  const amount = fsNum(s.metric_serving_amount ?? null);
  return (unit === 'g' || unit === 'ml') && amount ? amount : null;
}

export function pickServing(servings: Array<Record<string, any>>): Record<string, any> | null {
  const metric = servings.filter((s) => metricAmount(s) !== null);
  return metric.find((s) => metricAmount(s) == 100) ?? metric.find((s) => s.is_default === '1') ?? metric[0] ?? null;
}

const encodeUriComponentJs = (text: string) => encodeURIComponent(text);

export function mapFatSecret(food: Record<string, any>) {
  const servings = asArray<Record<string, any>>(food.servings?.serving ?? null);
  const serving = pickServing(servings);
  const scale = serving ? 100 / (metricAmount(serving) as number) : 0;
  const per100 = (value: unknown) => {
    const n = serving ? fsNum(value) : null;
    return n === null ? null : roundTo(n * scale, 2);
  };
  const micronutrients: Record<string, number> = {};
  let amounts: Array<[string, unknown]> = [['potassium', serving?.potassium ?? null]];
  if (food.apiVersion === 'v5') {
    amounts = [
      ...amounts,
      ['vitaminA', serving?.vitamin_a ?? null],
      ['vitaminC', serving?.vitamin_c ?? null],
      ['vitaminD', serving?.vitamin_d ?? null],
      ['calcium', serving?.calcium ?? null],
      ['iron', serving?.iron ?? null],
    ];
  }
  for (const [code, value] of amounts) {
    const a = per100(value);
    if (a !== null) micronutrients[code] = a;
  }
  const portion = servings.find((s) => s.is_default === '1' && metricAmount(s) != 100) ?? null;
  const brandName = food.food_type === 'Brand' ? String(food.brand_name ?? '').trim() || null : null;
  const values = withCalories({
    basisGrams: 100,
    calories: per100(serving?.calories),
    protein: per100(serving?.protein),
    carbs: per100(serving?.carbohydrate),
    fat: per100(serving?.fat),
    fiber: per100(serving?.fiber),
    sugar: per100(serving?.sugar),
    servingGrams: portion ? metricAmount(portion) : null,
    label: {
      ...emptyLabel(),
      saturatedFat: per100(serving?.saturated_fat),
      transFat: per100(serving?.trans_fat),
      addedSugar: per100(serving?.added_sugars),
      sodium: per100(serving?.sodium),
      cholesterol: per100(serving?.cholesterol),
      micronutrients,
      isBeverage: String(serving?.metric_serving_unit ?? '').toLowerCase() === 'ml',
    },
    brandName,
    barcode: null,
  });
  return {
    name: food.food_name,
    externalId: String(food.food_id),
    brand: brandName,
    dataType: food.food_type ?? null,
    url: food.food_url ?? `https://foods.fatsecret.com/calories-nutrition/search?q=${encodeUriComponentJs(food.food_name)}`,
    values,
    missing: missingFacts(values),
  };
}

/* ───────────── RecipeEstimate (Sources/RecipeEstimate.php) ───────────── */

export const MAX_INGREDIENTS = 15;
const SHARE_TOLERANCE = 5;
export const MINOR_SHARE = 0.05;
const PERCENT = /(\d+(?:\.\d+)?)\s*%/;
const WEIGHT = /(\d+(?:\.\d+)?)\s*(kg|g|gm|gms|grams?|ml|l|ltr|litres?)\b/i;
const RECIPE_GRAMS: Record<string, number> = { kg: 1000, l: 1000, ltr: 1000, litre: 1000, litres: 1000 };

function recipeCleanName(raw: string): string {
  let text = raw.replace(PERCENT, '');
  text = text.replace(WEIGHT, '');
  text = text.replace(/\(.*?\)|\[.*?\]/g, '');
  text = text.replace(/^\s*ingredients?\s*:/i, '');
  text = text.replace(/\s+/g, ' ');
  return text.trim();
}

/** "Rice 60%, Moong dal 30%, Ghee 5%, Salt" → [{name, share}] (one ingredient may be the rest). */
export function parseRecipe(text: string): Array<{ name: string; share: number }> {
  const parts: Array<{ name: string; percent: number | null; grams: number | null }> = [];
  for (const raw of Additives.splitTopLevel(text)) {
    const name = recipeCleanName(raw);
    if (name === '') continue;
    const pct = PERCENT.exec(raw);
    const w = WEIGHT.exec(raw);
    parts.push({
      name,
      percent: pct ? parseFloat(pct[1]) : null,
      grams: w ? parseFloat(w[1]) * (RECIPE_GRAMS[w[2].toLowerCase()] ?? 1) : null,
    });
  }
  if (!parts.length) throw new RecipeError('List the ingredients, e.g. "Rice 60%, Moong dal 30%, Ghee 5%, Salt"');
  if (parts.length > MAX_INGREDIENTS) throw new RecipeError(`At most ${MAX_INGREDIENTS} ingredients; group the spices as one "spices" line`);
  if (parts.every((p) => p.grams !== null)) {
    const total = parts.reduce((s, p) => s + (p.grams as number), 0);
    if (total <= 0) throw new RecipeError('The weights add up to 0');
    return parts.map((p) => ({ name: p.name, share: (p.grams as number) / total }));
  }
  const open = parts.filter((p) => p.percent === null);
  const given = parts.reduce((s, p) => s + (p.percent ?? 0), 0);
  if (open.length > 1) throw new RecipeError(`Give a % (or a weight) for every ingredient but one; missing for ${open.map((p) => p.name).join(', ')}`);
  if (open.length === 1 && given >= 100) throw new RecipeError(`The other ingredients already make ${given}%: nothing is left for ${open[0].name}`);
  if (!open.length && Math.abs(given - 100) > SHARE_TOLERANCE) throw new RecipeError(`The percentages add up to ${given}%, not 100%`);
  const total = open.length ? 100 : given;
  return parts.map((p) => ({ name: p.name, share: (p.percent ?? 100 - given) / total }));
}

const SUMMED = ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sugar', 'saturatedFat', 'transFat', 'addedSugar', 'sodium', 'cholesterol'];

/** Adds up the parts by share (energy and macros need every ingredient). */
export function sumRecipe(parts: Array<{ name: string; share: number; values: LabelValues | null }>, ingredientsText: string) {
  const unfound = parts.filter((p) => !p.values).map((p) => p.name);
  if (unfound.length) throw new RecipeError(`No nutrition found for ${unfound.join(', ')}: enter the values by hand`);
  const flats = parts.map((p) => flatten(p.values as LabelValues));
  const fields = [...SUMMED, ...Micronutrients.codes().map((c) => `micronutrients.${c}`)];
  const totals: Record<string, number | null> = {};
  const assumed = new Map<string, string[]>();
  const unknown: Array<{ field: string; missingIn: string[] }> = [];
  for (const field of fields) {
    const lacking = parts.filter((_, i) => flats[i][field] === null);
    const core = ['calories', 'protein', 'carbs', 'fat'].includes(field);
    if (lacking.some((p) => core || p.share >= MINOR_SHARE)) {
      totals[field] = null;
      if (lacking.length < parts.length) unknown.push({ field, missingIn: lacking.map((p) => p.name) });
      continue;
    }
    if (lacking.length === parts.length) {
      totals[field] = null;
      continue;
    }
    for (const p of lacking) {
      const list = assumed.get(p.name) ?? [];
      list.push(field.replace('micronutrients.', ''));
      assumed.set(p.name, list);
    }
    let sum = 0;
    parts.forEach((p, i) => {
      sum += p.share * (flats[i][field] ?? 0);
    });
    totals[field] = roundTo(sum, 2);
  }
  const micronutrients: Record<string, number> = {};
  for (const c of Micronutrients.codes()) {
    const v = totals[`micronutrients.${c}`];
    if (isNumber(v)) micronutrients[c] = v;
  }
  const whole = (v: number | null) => (v === null ? null : Math.round(v));
  return {
    values: {
      basisGrams: 100,
      calories: whole(totals.calories),
      protein: totals.protein,
      carbs: totals.carbs,
      fat: totals.fat,
      fiber: totals.fiber,
      sugar: totals.sugar,
      servingGrams: null,
      label: {
        ...emptyLabel(),
        saturatedFat: totals.saturatedFat,
        transFat: totals.transFat,
        addedSugar: totals.addedSugar,
        sodium: whole(totals.sodium),
        cholesterol: whole(totals.cholesterol),
        micronutrients,
        ingredients: ingredientsText.trim(),
      },
      brandName: null,
      barcode: null,
    } as LabelValues,
    assumedZero: [...assumed.entries()].map(([name, list]) => `${name}: ${list.join(', ')}`),
    unknown,
  };
}
