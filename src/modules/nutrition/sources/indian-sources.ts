/**
 * Indian reference sources, read from data files (no network call):
 *
 * IFCT 2017 (Indian Food Composition Tables, ICMR-National Institute of
 * Nutrition): 542 Indian foods analysed in six regions, per 100 g edible portion.
 *
 * Indian dishes: EatProtein standard recipes for restaurant and home dishes.
 * Nutrition per 100 g is calculated from the IFCT values of the raw ingredients
 * divided by the cooked weight (INDB method), never typed in.
 */
import * as fs from 'fs';
import * as path from 'path';
import { LabelValues, missingFacts, withCalories } from './identity-merge';
import * as Matching from './matching';

const DATA = path.join(__dirname, '../data');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8'));
const MAX_HITS = 10;

/** PHP round(): half away from zero, after removing float noise. */
export function round(v: number, places = 0): number {
  const f = 10 ** places;
  const x = Number((Math.abs(v) * f).toPrecision(15));
  return (Math.sign(v) * Math.round(x)) / f;
}

/** Best-matching name (English name or alias) per entry, best entries first. */
function searchNames<T>(query: string, items: T[], names: (t: T) => string[], primary: (t: T) => string, primaryWinsTie: boolean): Array<T & { matchName: string }> {
  const q = query.trim();
  if (!q) return [];
  const hits: { score: number; english: number; item: T & { matchName: string } }[] = [];
  for (const item of items) {
    let best = 0;
    let bestName = primary(item);
    for (const name of names(item)) {
      const s = Matching.score(q, name);
      if (s > best) {
        best = s;
        bestName = name;
      }
    }
    // On equal scores a match on the primary name comes first ("Spinach" over Agathi, also called spinach).
    if (best >= Matching.MIN_SUGGEST_CONFIDENCE) hits.push({ score: best, english: primaryWinsTie && bestName === primary(item) ? 1 : 0, item: { ...item, matchName: bestName } });
  }
  hits.sort((a, b) => b.score - a.score || b.english - a.english);
  return hits.slice(0, MAX_HITS).map((h) => h.item);
}

function label(overrides: Partial<LabelValues['label']>): LabelValues['label'] {
  return {
    saturatedFat: null, transFat: null, addedSugar: null, sodium: null, cholesterol: null, micronutrients: {},
    ingredients: null, allergens: [], additives: [], novaGroup: null, nutriScoreDeclared: null, isBeverage: false,
    proteinSource: null, foodCategory: null, ...overrides,
  };
}

/* ───────────── IFCT 2017 ───────────── */

export interface IfctFood {
  code: string;
  name: string;
  local: string[];
  group: string;
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  fiber: number | null;
  sugar: number | null;
  saturatedFat: number | null;
  transFat: number | null;
  sodium: number | null;
  cholesterol: number | null;
}

export const IFCT_SOURCE = 'ICMR_NIN';
const IFCT_DATA_TYPE = 'IFCT 2017';
const IFCT_CATEGORY: Record<string, string> = {
  'Cereals and Millets': 'WHOLE_GRAIN', 'Grain Legumes': 'LEGUME', 'Green Leafy Vegetables': 'VEGETABLE', 'Other Vegetables': 'VEGETABLE',
  'Roots and Tubers': 'VEGETABLE', Mushrooms: 'VEGETABLE', Fruits: 'FRUIT', 'Nuts and Oil Seeds': 'NUT_SEED', 'Milk and Milk Products': 'DAIRY',
  'Egg and Egg Products': 'EGG', Poultry: 'MEAT', 'Animal Meat': 'MEAT', 'Marine Fish': 'FISH', 'Marine Shellfish': 'FISH', 'Marine Mollusks': 'FISH',
  'Fresh Water Fish and Shellfish': 'FISH', 'Edible Oils and Fats': 'OIL_FAT',
};
const IFCT_PROTEIN_SOURCE: Record<string, string> = {
  'Cereals and Millets': 'CEREAL', 'Grain Legumes': 'LEGUME', 'Nuts and Oil Seeds': 'NUT_SEED', 'Milk and Milk Products': 'DAIRY',
  'Egg and Egg Products': 'EGG', Poultry: 'MEAT_FISH', 'Animal Meat': 'MEAT_FISH', 'Marine Fish': 'MEAT_FISH', 'Marine Shellfish': 'MEAT_FISH',
  'Marine Mollusks': 'MEAT_FISH', 'Fresh Water Fish and Shellfish': 'MEAT_FISH',
};
const REFINED = /\b(refined|polished|maida|flour, refined|semolina|rava|suji|vermicelli|flakes|puffed)\b/i;

let ifctFoods: IfctFood[] | null = null;
export const Ifct = {
  foods(): IfctFood[] {
    return (ifctFoods ??= readJson('ifct2017.json').foods ?? []);
  },
  find(code: string): IfctFood | null {
    return Ifct.foods().find((f) => f.code === code) ?? null;
  },
  search(query: string) {
    return searchNames(query, Ifct.foods(), (f) => [f.name, ...(f.local ?? [])], (f) => f.name, true);
  },
  map(food: IfctFood) {
    const group = food.group ?? '';
    let category: string | null = IFCT_CATEGORY[group] ?? null;
    if (category === 'WHOLE_GRAIN' && REFINED.test(food.name)) category = 'REFINED_GRAIN';
    if (group === 'Sugars') category = 'SWEET';
    const values = withCalories({
      basisGrams: 100, calories: food.calories, protein: food.protein, carbs: food.carbs, fat: food.fat, fiber: food.fiber, sugar: food.sugar,
      servingGrams: null,
      label: label({
        saturatedFat: food.saturatedFat, transFat: food.transFat, sodium: food.sodium, cholesterol: food.cholesterol,
        // Natural foods: the tables measure no added sugar.
        addedSugar: group === 'Sugars' ? null : 0,
        novaGroup: ['Edible Oils and Fats', 'Sugars', 'Miscellaneous Foods', 'Condiments and Spices'].includes(group) ? null : 1,
        proteinSource: IFCT_PROTEIN_SOURCE[group] ?? null,
        foodCategory: category,
      }),
      brandName: null,
      barcode: null,
    });
    return { name: food.name, externalId: food.code, dataType: IFCT_DATA_TYPE, url: null, values, missing: missingFacts(values) };
  },
  /** "Paneer (Chena, Cottage Cheese, Chhena)": the Indian names help an admin confirm the match. */
  displayName(food: IfctFood): string {
    const local = (food.local ?? []).slice(0, 3);
    return food.name + (local.length ? ` (${local.join(', ')})` : '');
  },
};

/* ───────────── Indian dishes ───────────── */

export interface Dish {
  id: string;
  name: string;
  aliases?: string[];
  category?: string;
  proteinSource?: string | null;
  nova?: number;
  serving?: number;
  cooked: number;
  ing: Array<[string, number]>;
  cookedNote?: string;
}

export const DISH_SOURCE = 'INDIAN_RECIPE';
const DISH_DATA_TYPE = 'EatProtein recipe (IFCT 2017)';
const NUTRIENTS = ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sugar', 'saturatedFat', 'transFat', 'sodium'] as const;
type Per100 = Record<(typeof NUTRIENTS)[number], number | null>;
/** An ingredient this share of the batch or more must have a value for the dish to have one. */
const UNKNOWN_SHARE = 0.1;
/** Menu words that do not change the dish: rice variety, size, "special", boneless (BL). */
const IGNORED_WORDS = ['basmati', 'special', 'sp', 'spl', 'double', 'single', 'classic', 'regular', 'full', 'half', 'mini', 'jumbo', 'family',
  'boneless', 'bonless', 'bl', 'b', 'home', 'made', 'homemade', 'style', 'fresh', 'hot', 'plate'];

let dishData: { dishes: Map<string, Dish>; standard: Record<string, any> } | null = null;
const per100Cache = new Map<string, Per100>();
const data = () => {
  if (!dishData) {
    const raw = readJson('indian_dishes.json');
    dishData = { dishes: new Map((raw.dishes ?? []).map((d: Dish) => [d.id, d])), standard: raw.standardIngredients ?? {} };
  }
  return dishData;
};

function ingredient(code: string): { name: string; values: Per100 } {
  if (code.startsWith('dish:')) {
    const dish = IndianDishes.find(code.slice(5));
    if (!dish) throw new Error(`Unknown dish ${code}`);
    return { name: dish.name, values: IndianDishes.per100(dish) };
  }
  const standard = data().standard[code];
  if (standard) {
    const values = {} as Per100;
    for (const n of NUTRIENTS) values[n] = standard[n] ?? 0;
    return { name: standard.name, values };
  }
  const food = Ifct.find(code);
  if (!food) throw new Error(`Unknown IFCT code ${code}`);
  const values = {} as Per100;
  for (const n of NUTRIENTS) values[n] = (food as any)[n] ?? null;
  return { name: food.name, values };
}

/** "Rice, raw, milled" -> "Rice": the first words name the food. */
const shortName = (name: string) => name.split(',')[0].trim().replace(/\s*\(.*$/, '') || name;

export const IndianDishes = {
  all(): Dish[] {
    return [...data().dishes.values()];
  },
  find(id: string): Dish | null {
    return data().dishes.get(id) ?? null;
  },
  /** Per 100 g as served: the ingredients added up, divided by the cooked weight. */
  per100(dish: Dish): Per100 {
    const cached = per100Cache.get(dish.id);
    if (cached) return cached;
    const raw = dish.ing.reduce((s, i) => s + i[1], 0);
    const totals = Object.fromEntries(NUTRIENTS.map((n) => [n, 0])) as Record<string, number>;
    const unknown = new Set<string>();
    for (const [code, grams] of dish.ing) {
      const { values } = ingredient(code);
      for (const n of NUTRIENTS) {
        if (values[n] === null) {
          if (grams >= UNKNOWN_SHARE * raw) unknown.add(n);
          continue;
        }
        totals[n] += ((values[n] as number) * grams) / 100;
      }
    }
    const out = {} as Per100;
    for (const n of NUTRIENTS) out[n] = unknown.has(n) ? null : round((totals[n] * 100) / dish.cooked, n === 'calories' || n === 'sodium' ? 0 : 2);
    per100Cache.set(dish.id, out);
    return out;
  },
  /** Ingredient list as on a pack: heaviest first, each name once. */
  ingredientsText(dish: Dish): string {
    const names: string[] = [];
    for (const [code] of [...dish.ing].sort((a, b) => b[1] - a[1])) {
      const name = shortName(ingredient(code).name);
      if (!names.includes(name)) names.push(name);
    }
    return names.join(', ');
  },
  search(query: string) {
    return searchNames(query, IndianDishes.all(), (d) => [d.name, ...(d.aliases ?? [])], (d) => d.name, false);
  },
  /** "SP Chicken Biryani (Bonless)" -> "chicken biryani": the words that name the dish. */
  dishWords(productName: string): string {
    return Matching.cleanName(productName).split(' ').filter((w) => w && !IGNORED_WORDS.includes(w) && !/^\d+$/.test(w)).join(' ');
  },
  /** A recipe is this dish only when every word of the menu name is in the matched name or alias. */
  sameDish(productName: string, matchName: string): { ok: boolean; reasons: string[] } {
    const recipe = Matching.tokens(matchName);
    const missing = Matching.tokens(productName).filter((w) => !recipe.includes(w) && !IGNORED_WORDS.includes(w) && !/^\d+$/.test(w));
    return missing.length
      ? { ok: false, reasons: [`Not the same dish: "${missing.join(' ')}" is not in the recipe ${matchName}`] }
      : { ok: true, reasons: [] };
  },
  map(dish: Dish) {
    const v = IndianDishes.per100(dish);
    const values = withCalories({
      basisGrams: 100, calories: v.calories, protein: v.protein, carbs: v.carbs, fat: v.fat, fiber: v.fiber, sugar: v.sugar,
      servingGrams: dish.serving ?? null,
      label: label({
        saturatedFat: v.saturatedFat, transFat: v.transFat, sodium: v.sodium,
        ingredients: IndianDishes.ingredientsText(dish),
        // Cooked from whole foods with oil, salt and sugar: processed (NOVA 3) unless the recipe says otherwise.
        novaGroup: dish.nova ?? 3,
        proteinSource: dish.proteinSource ?? null,
        foodCategory: dish.category ?? null,
      }),
      brandName: null,
      barcode: null,
    });
    return { name: dish.name, externalId: dish.id, dataType: DISH_DATA_TYPE, url: null, values, missing: missingFacts(values) };
  },
  /** The recipe stored with a matched record, so the calculated values can be audited. */
  payload(dish: Dish) {
    return {
      id: dish.id, name: dish.name, cookedGrams: dish.cooked, servingGrams: dish.serving ?? null,
      recipe: dish.ing.map(([code, grams]) => ({ code, name: ingredient(code).name, grams })),
      note: dish.cookedNote ?? null, per100g: IndianDishes.per100(dish),
    };
  },
};
