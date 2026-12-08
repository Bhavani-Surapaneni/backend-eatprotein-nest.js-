import { checkQuality, packGrams as basePackGrams, per100g } from './nutrition-engine';

/* ───────────── StoreCategory (Engine/StoreCategory.php) ───────────── */

export const PRODUCT_FORMS = ['LOOSE', 'FRESH_PREPARED', 'PACKAGED'] as const;

export interface Hint {
  foodCategory: string | null;
  wholeFood: boolean;
  form: string | null;
  isBeverage: boolean;
  /** Processing default for a fat with no ingredient list (ghee, butter, pressed oil: NOVA 2). */
  nova?: number;
}

export const NO_HINT: Hint = { foodCategory: null, wholeFood: false, form: null, isBeverage: false };

const PREPARED =
  /pickle|achar|fry|fried|curry(?! ?cut)|\b65\b|tikka|kebab|kabab|marinat|nugget|sausage|salami|\bham\b|bacon|smoked|roast|masala|biryani|cutlet|popcorn|ready|instant|chips|powder|juice|pulp|jam|sweet|candy|salted|coated|choco|honey|flavou?r|frozen|cooked|boiled|spicy|peri|tandoori|lollipop|crispy|mix\b|pack\b|\bwith\b| 'n' |cereal|muesli|granola|flakes|noodle|pasta|vermicelli|biscuit|cookie|\bbars?\b/i;
const WHOLE_GRAIN =
  /whole|atta|brown|ragi|jowar|bajra|millet|korra|samai|arika|sama|oats?\b|barley|quinoa|dalia|broken wheat|wheat\b|red rice|black rice|kodo|foxtail|barnyard|teff|amaranth|rajgira|buckwheat|kuttu|sorghum|multigrain/i;
const PULSE_FLOUR = /besan|gram flour|chana flour|sattu/i;
const DRIED_FRUIT = /raisin|kishmish|dates?\b|khajur|fig|anjeer|apricot|prune|cranberr|berr(y|ies)/i;
/** Hydrogenated and blended fats: industrial trans fat, ultra-processed (never "natural" ghee). */
const HYDROGENATED_FAT = /vanaspati|dalda|vegetable ghee|veg ghee|margarine|hydrogenated|shortening|bakery fat|vanaspathi/i;
/** Soy, almond, oat... "milk": a processed plant drink, not dairy. */
const PLANT_MILK = /(soy|soya|almond|oat|rice|coconut|cashew|peanut|plant)\s*(based\s*)?milk/i;
const PLAIN_DAIRY_EXCEPTIONS = /flavou?r|fruit|strawberry|mango|sweet|mishti|chocolate|shake|lassi/i;
const VEGETABLE_JUICE =
  /beet|carrot|cucumber|lauki|bottle ?gourd|ash ?gourd|petha|aloe|wheat ?grass|spinach|palak|karela|bitter ?gourd|tomato|celery|kale|amla|gooseberry|ginger|mint|pudina|coriander|curry leaf|moringa|drumstick/;
const FRUIT_IN_JUICE =
  /apple|orange|mosambi|sweet ?lime|grape|mango|banana|pomegranate|guava|kiwi|melon|papaya|sapota|sapodilla|chikoo|dragon|berr|lemon|lime|pear|plum|litchi|lychee|jamun|fig|anjeer|dates?\b|karjura|kharjura|khajur|avocado|coconut|cherry|peach|apricot|jackfruit|custard apple|sitaphal|fruit/;
const NOT_A_JUICE = /dry ?fruit|badam|milk|shake|lassi|soda|mojito|lemonade|jal ?jeera|cocktail|drink|nectar|squash|syrup|sharbat|sherbet|falooda/;
const ADDED_TO_JUICE = /sweet(ened)?\b(?! ?lime)|sugar|honey|jaggery|masala|salt|flavou?r|ice cream/;

const clean = (s: string | null | undefined) => (s ?? '').split('\n')[0].trim().toLowerCase();

/** Vegetable juice only when there is no fruit in it (the stricter fruit rule otherwise). */
export function juiceCategory(name: string): string {
  const text = clean(name);
  return VEGETABLE_JUICE.test(text) && !FRUIT_IN_JUICE.test(text) ? 'VEGETABLE' : 'FRUIT';
}

function juiceHint(name: string, freshCounter: boolean): Hint {
  if (NOT_A_JUICE.test(name)) return { foodCategory: 'BEVERAGE', wholeFood: false, form: null, isBeverage: true };
  return {
    foodCategory: juiceCategory(name),
    wholeFood: freshCounter && !ADDED_TO_JUICE.test(name),
    form: freshCounter ? 'FRESH_PREPARED' : null,
    isBeverage: true,
  };
}

/** Food category and whole-food flag from the store category, sub-category and product name. */
export function hint(category: string | null, subCategory: string | null, productName: string): Hint {
  const cat = clean(category);
  const sub = clean(subCategory);
  const name = clean(productName);
  const prepared = PREPARED.test(name);
  const whole = (foodCategory: string): Hint => ({ foodCategory, wholeFood: !prepared, form: prepared ? null : 'LOOSE', isBeverage: false });
  const only = (foodCategory: string | null): Hint => ({ foodCategory, wholeFood: false, form: null, isBeverage: false });
  if (/pack$/.test(sub)) return only(null);
  if (cat === 'restaurants') return { ...only(/mock ?tail/.test(sub) ? 'BEVERAGE' : 'READY_MEAL'), form: 'FRESH_PREPARED' };
  switch (sub) {
    case 'vegetables':
      return whole('VEGETABLE');
    case 'fruits':
      return whole('FRUIT');
    case 'juices':
      return juiceHint(name, cat === 'fruits & vegetables');
    case 'chicken':
    case 'mutton':
    case 'birds':
      return prepared ? only(null) : whole('MEAT');
    case 'fish':
    case 'prawns':
    case 'sea foods':
      return prepared ? only(null) : whole('FISH');
    case 'country eggs':
    case 'white eggs':
      return whole('EGG');
    case 'lentils/pulses':
    case 'legumes':
      return whole('LEGUME');
    case 'millets':
      return whole('WHOLE_GRAIN');
    case 'grains':
    case 'cerals':
    case 'cereals':
    case 'flours & sooji':
      if (PULSE_FLOUR.test(name)) return whole('LEGUME');
      if (/flax|linseed|chia|seed/.test(name)) return whole('NUT_SEED');
      if (/\bmix\b|mixture/.test(name)) return only(null);
      return whole(WHOLE_GRAIN.test(name) && !/maida|sooji|rava|semolina|refined/.test(name) ? 'WHOLE_GRAIN' : 'REFINED_GRAIN');
    case 'nuts':
    case 'seeds':
    case 'dry fruits':
      return whole(DRIED_FRUIT.test(name) ? 'FRUIT' : 'NUT_SEED');
    case 'oils':
    case 'ghee':
    case 'butter':
      // Ghee, butter and pressed oils are processed culinary ingredients (NOVA 2):
      // their trans fat is natural milk fat, not vanaspati.
      if (HYDROGENATED_FAT.test(name)) return only('OIL_FAT');
      return { ...only('OIL_FAT'), nova: 2 };
    case 'milk':
    case 'curd':
    case 'yogurt':
    case 'butter milk':
      if (PLANT_MILK.test(name)) return only('BEVERAGE');
      return PLAIN_DAIRY_EXCEPTIONS.test(name) ? only('DAIRY') : whole('DAIRY');
    case 'paneer':
    case 'cheese':
    case 'lassi':
      return only('DAIRY');
    case 'milk shakes':
    case 'mock tails':
      return only('BEVERAGE');
    case 'sweets':
    case 'ice creams':
    case 'chocolates':
      return only('SWEET');
    case 'snacks':
      return only('SNACK');
    case 'cakes':
    case 'home baking':
      return only('BAKERY');
    case 'ready to eat':
      return only('READY_MEAL');
    default:
      return only(null);
  }
}

/** The form an admin set wins; a barcode means a sealed pack (a packed juice is never "whole"). */
export function withProductForm(h: Hint, profile: Record<string, any> | null): Hint {
  const form = profile?.productForm || (profile?.barcode ? 'PACKAGED' : h.form);
  if (form === h.form) return h;
  return { ...h, form, wholeFood: form === 'PACKAGED' && h.isBeverage ? false : h.wholeFood };
}

/** Defaults for empty fields: food category, and NOVA 1 for an unlabelled whole food. */
export function hintDefaults(h: Hint, profile: Record<string, any>): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  if (!profile.foodCategory && h.foodCategory) defaults.foodCategory = h.foodCategory;
  // Loose or freshly prepared, as the store category says (a barcode means packaged).
  if (!profile.productForm && h.form) defaults.productForm = h.form;
  const ingredients = profile.ingredients ?? null;
  const noIngredients = ingredients === null || String(ingredients).trim() === '';
  if ((profile.novaGroup ?? null) === null && h.wholeFood && noIngredients) defaults.novaGroup = 1;
  else if ((profile.novaGroup ?? null) === null && h.nova && noIngredients) defaults.novaGroup = h.nova;
  return defaults;
}

/* ───────────── KitContents (Engine/KitContents.php) ───────────── */

const GRAMS: Record<string, number> = {
  g: 1,
  gm: 1,
  gms: 1,
  gram: 1,
  grams: 1,
  kg: 1000,
  kgs: 1000,
  ml: 1,
  l: 1000,
  ltr: 1000,
  litre: 1000,
  liter: 1000,
};
const EGG_GRAMS = 50;
const EGGS_PER = { tray: 30, dozen: 12 };
const PORTION_GRAMS: Record<string, number> = { full: 500, half: 250, plate: 500 };
const PIECE_GRAMS: Array<[RegExp, number]> = [
  [/\b(chapat(i|hi)s?|rotis?|phulkas?)\b/i, 40],
  [/\bpesarattus?\b/i, 100],
  [/\b(parathas?|parottas?)\b/i, 80],
  [/\bidl(i|y|is)\b/i, 40],
  [/\bdosas?\b/i, 100],
  [/\b(puris?|pooris?)\b/i, 25],
  [/\b(vadas?|vadais?)\b/i, 50],
];
const SERVING_DISH = /pongal|upma|poha|khichdi|kichdi|uggani|bisi\s*bele|curd\s*rice|lemon\s*rice|pulihora|tamarind\s*rice/i;
const SERVING_GRAMS = 200;
const WEIGHT = /(\d+(?:\.\d+)?)\s*(kgs?|gms?|grams?|g|ml|ltr|litre|liter|l)\b/i;
const TIMES = /\(\s*(\d+)\s*(?:nos?|pcs|packs?)\s*\)/i;
const COUNT = /(\d+(?:\.\d+)?)\s*(nos?|pcs|pieces?|dozens?|trays?|traes)\b/i;
const PORTION = /(\d+(?:\.\d+)?)\s*(full|half|plates?)\b/i;
const SERVINGS = /(\d+(?:\.\d+)?)\s*(servings?|bowls?|cups?)\b/i;
const BARE_COUNT = /(\d+(?:\.\d+)?)\s*$/;

/** Weight of one listed item ("Chicken Breast 500g", "Eggs 1 Tray", "Chapati 8"), or null. */
export function itemGrams(text: string): number | null {
  const weight = WEIGHT.exec(text);
  if (weight) {
    const t = TIMES.exec(text.slice(weight.index));
    const times = t ? parseFloat(t[1]) : 1;
    return parseFloat(weight[1]) * GRAMS[weight[2].toLowerCase()] * times;
  }
  const count = COUNT.exec(text);
  if (count && /\beggs?\b/i.test(text)) {
    const unit = count[2].toLowerCase();
    const eggs = unit.startsWith('tra') ? EGGS_PER.tray : unit.startsWith('dozen') ? EGGS_PER.dozen : 1;
    return parseFloat(count[1]) * eggs * EGG_GRAMS;
  }
  const portion = PORTION.exec(text);
  if (portion) return parseFloat(portion[1]) * PORTION_GRAMS[portion[2].toLowerCase().replace(/s$/, '')];
  const servings = SERVINGS.exec(text);
  if (servings && SERVING_DISH.test(text)) return parseFloat(servings[1]) * SERVING_GRAMS;
  const piece = PIECE_GRAMS.find(([re]) => re.test(text));
  const pieces = count ?? BARE_COUNT.exec(text);
  if (piece && pieces) return parseFloat(pieces[1]) * piece[1];
  return null;
}

/** The items of a comma-separated contents list, with their weight when known. */
export function parseKit(description: string | null | undefined): Array<{ name: string; grams: number | null }> {
  return (description ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((name) => ({ name, grams: itemGrams(name) }));
}

/** Total kit weight, or null unless every item can be weighed. */
export function kitGrams(description: string | null | undefined): number | null {
  const items = parseKit(description);
  if (!items.length || items.some((i) => i.grams === null)) return null;
  return Math.round(items.reduce((s, i) => s + (i.grams as number), 0));
}

/** Values no 100 g of food can have: more than 100 g of macros or 900 kcal. */
export function exceedsHundredGrams(values: { calories: number; protein: number; carbs: number; fat: number }): boolean {
  return values.calories > 900 || checkQuality(values).some((i) => i.code === 'MACROS_EXCEED_WEIGHT');
}

/** For legacy "per 100 g" values that are really kit totals: the weight they refer to, or null. */
export function kitTotalsBasis(values: { calories: number; protein: number; carbs: number; fat: number }, description: string | null): number | null {
  if (!exceedsHundredGrams(values)) return null;
  const grams = kitGrams(description);
  if (grams === null) return null;
  const factor = 100 / grams;
  const per100 = { calories: values.calories * factor, protein: values.protein * factor, carbs: values.carbs * factor, fat: values.fat * factor };
  return exceedsHundredGrams(per100) ? null : grams;
}

const FAMILY_SIZE = 4;

/** How long a kit lasts and for how many, from its name. */
export function kitDuration(name: string): { days: number; people: number } | null {
  let days: number | null = null;
  let m = /\b(\d+)\s*months?\b/i.exec(name);
  if (m) days = parseInt(m[1], 10) * 30;
  else if ((m = /\b(\d+)\s*weeks?\b/i.exec(name))) days = parseInt(m[1], 10) * 7;
  else if (/\bmonth(ly)?\b/i.test(name)) days = 30;
  else if (/\bweek(ly)?\b/i.test(name)) days = 7;
  if (!days) return null;
  return { days, people: /\bfamily\b/i.test(name) ? FAMILY_SIZE : 1 };
}

const KIT_NAME = /\b(kits?|packs?|combo)\b/i;

/** A kit or combo pack named so, with its contents listed in the description. */
export function isKit(name: string, description: string | null): boolean {
  const items = parseKit(description);
  return KIT_NAME.test(name) && (items.length >= 2 || (items.length === 1 && kitDuration(name) !== null));
}

export type KitBasis = { kind: 'WEIGHED'; grams: number } | { kind: 'TOTALS' };

export function kitBasis(name: string, description: string | null, profile: Record<string, any>): KitBasis | null {
  if (!isKit(name, description)) return null;
  const items = parseKit(description);
  if (exceedsHundredGrams(per100g(profile as any))) return items.length >= 2 ? { kind: 'TOTALS' } : null;
  const grams = kitGrams(description) ?? (profile.basisGrams != 100 ? profile.basisGrams : null);
  return grams ? { kind: 'WEIGHED', grams } : null;
}

/** How one kit relates to the profile; a combo built from catalog products is on its own weight. */
export function productKit(name: string, description: string | null, profile: Record<string, any>): KitBasis | null {
  if (profile.source === 'COMBO_CONTENTS') return { kind: 'WEIGHED', grams: profile.basisGrams };
  return kitBasis(name, description, profile);
}

export const kitAmount = (kit: KitBasis, profile: Record<string, any>): number => (kit.kind === 'WEIGHED' ? kit.grams : profile.basisGrams);

/** Weight of one pack (a counted pack of a kit is one kit). */
export function kitPackGrams(kit: KitBasis | null, quantity: number, measure: string, servingGrams: number | null = null): number | null {
  if (!kit) return basePackGrams(quantity, measure, servingGrams);
  const weighed = basePackGrams(quantity, measure);
  if (kit.kind === 'TOTALS') return null;
  return weighed ?? kit.grams;
}
