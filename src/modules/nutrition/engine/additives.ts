import { sortStrings, upperFirst } from '../core/js';

/**
 * Ingredient intelligence (Engine/Additives.php): additives (INS numbers),
 * allergens and NOVA processing level from the ingredient text on the pack.
 */

/** Additives with a known concern; any other INS number is LOW. */
export const KNOWN: Record<string, [string, 'HIGH' | 'MODERATE' | 'LOW']> = {
  '102': ['Tartrazine', 'HIGH'],
  '104': ['Quinoline yellow', 'HIGH'],
  '110': ['Sunset yellow', 'HIGH'],
  '122': ['Carmoisine', 'HIGH'],
  '124': ['Ponceau 4R', 'HIGH'],
  '127': ['Erythrosine', 'HIGH'],
  '129': ['Allura red', 'HIGH'],
  '171': ['Titanium dioxide', 'HIGH'],
  '249': ['Potassium nitrite', 'HIGH'],
  '250': ['Sodium nitrite', 'HIGH'],
  '251': ['Sodium nitrate', 'HIGH'],
  '252': ['Potassium nitrate', 'HIGH'],
  '320': ['BHA', 'HIGH'],
  '924': ['Potassium bromate', 'HIGH'],
  '133': ['Brilliant blue', 'MODERATE'],
  '150c': ['Ammonia caramel', 'MODERATE'],
  '150d': ['Sulphite ammonia caramel', 'MODERATE'],
  '210': ['Benzoic acid', 'MODERATE'],
  '211': ['Sodium benzoate', 'MODERATE'],
  '212': ['Potassium benzoate', 'MODERATE'],
  '220': ['Sulphur dioxide', 'MODERATE'],
  '223': ['Sodium metabisulphite', 'MODERATE'],
  '224': ['Potassium metabisulphite', 'MODERATE'],
  '319': ['TBHQ', 'MODERATE'],
  '321': ['BHT', 'MODERATE'],
  '407': ['Carrageenan', 'MODERATE'],
  '433': ['Polysorbate 80', 'MODERATE'],
  '450': ['Diphosphates', 'MODERATE'],
  '451': ['Triphosphates', 'MODERATE'],
  '452': ['Polyphosphates', 'MODERATE'],
  '466': ['Carboxymethyl cellulose', 'MODERATE'],
  '621': ['Monosodium glutamate (MSG)', 'MODERATE'],
  '627': ['Disodium guanylate', 'MODERATE'],
  '631': ['Disodium inosinate', 'MODERATE'],
  '635': ['Disodium ribonucleotides', 'MODERATE'],
  '950': ['Acesulfame K', 'MODERATE'],
  '951': ['Aspartame', 'MODERATE'],
  '954': ['Saccharin', 'MODERATE'],
  '955': ['Sucralose', 'MODERATE'],
  '100': ['Curcumin', 'LOW'],
  '160a': ['Beta-carotene', 'LOW'],
  '202': ['Potassium sorbate', 'LOW'],
  '260': ['Acetic acid', 'LOW'],
  '270': ['Lactic acid', 'LOW'],
  '296': ['Malic acid', 'LOW'],
  '300': ['Ascorbic acid (vitamin C)', 'LOW'],
  '306': ['Tocopherols (vitamin E)', 'LOW'],
  '322': ['Lecithin', 'LOW'],
  '330': ['Citric acid', 'LOW'],
  '331': ['Sodium citrate', 'LOW'],
  '412': ['Guar gum', 'LOW'],
  '415': ['Xanthan gum', 'LOW'],
  '440': ['Pectin', 'LOW'],
  '500': ['Sodium bicarbonate', 'LOW'],
  '503': ['Ammonium bicarbonate', 'LOW'],
  '960': ['Steviol glycosides (stevia)', 'LOW'],
};

const NAMES: Array<[RegExp, string]> = [
  [/tartrazine/, '102'],
  [/sunset yellow/, '110'],
  [/carmoisine/, '122'],
  [/titanium dioxide/, '171'],
  [/sodium nitrite/, '250'],
  [/sodium benzoate/, '211'],
  [/potassium sorbate/, '202'],
  [/\bbha\b|butylated hydroxyanisole/, '320'],
  [/\bbht\b|butylated hydroxytoluene/, '321'],
  [/\btbhq\b/, '319'],
  [/carrageenan/, '407'],
  [/\bmsg\b|monosodium glutamate/, '621'],
  [/acesulfame/, '950'],
  [/aspartame/, '951'],
  [/saccharin/, '954'],
  [/sucralose/, '955'],
];

const INS_CODE = /\b(?:ins|e)\s*[-:]?\s*(\d{3,4}[a-d]?)\b/gi;
/** Bare numbers with a sub-index are always INS codes: "503(ii)". */
const INDEXED_CODE = /\b(\d{3,4}[a-d]?)\s*\((?:i{1,3}|iv|vi{0,3})\)/gi;
/** "raising agents [503(ii), 500(ii)]", "emulsifier (471, 322)". */
const CLASS_LIST =
  /(?:raising agents?|emulsifiers?|stabili[sz]ers?|preservatives?|acidity regulators?|colou?rs?|antioxidants?|thickeners?|thickening agents?|flavou?r enhancers?|sweeteners?|humectants?|anti-?caking agents?|gelling agents?|firming agents?)\s*(?:[([]\s*((?:[^()[\]]|\([ivx]+\))*)|:\s*((?:\d{3,4}[a-d]?(?:\s*\([ivx]+\))?(?=\s*(?:[,&;)\]]|$))[\s,&]*)+))/gi;

/** "INS 211" from any spelling: "E211", "ins-211", "211". */
export function normalize(code: string): string | null {
  const m = /(\d{3,4}[a-d]?)/i.exec(code);
  return m ? `INS ${m[1].toLowerCase()}` : null;
}

/** INS codes found in an ingredient list, e.g. ["INS 211", "INS 330"]. */
export function extract(ingredients: string | null | undefined): string[] {
  if (!ingredients) return [];
  const text = ingredients.toLowerCase();
  const codes = new Set<string>();
  for (const m of text.matchAll(INS_CODE)) codes.add(`INS ${m[1]}`);
  for (const m of text.matchAll(INDEXED_CODE)) codes.add(`INS ${m[1]}`);
  for (const m of text.matchAll(CLASS_LIST)) {
    const list = m[1] ?? m[2] ?? '';
    for (const n of list.matchAll(/\b\d{3,4}[a-d]?\b/g)) codes.add(`INS ${n[0]}`);
  }
  for (const [pattern, code] of NAMES) if (pattern.test(text)) codes.add(`INS ${code}`);
  return sortStrings([...codes]);
}

const ADVICE = { HIGH: 'Best avoided', MODERATE: 'Best limited', LOW: 'No known concern' } as const;

const PURPOSES: Array<[number, number, string]> = [
  [100, 199, 'Colour'],
  [200, 299, 'Preservative'],
  [300, 399, 'Antioxidant or acidity regulator'],
  [400, 499, 'Thickener, stabiliser or emulsifier'],
  [500, 599, 'Acidity regulator or raising agent'],
  [600, 699, 'Flavour enhancer'],
  [900, 919, 'Glazing agent'],
  [920, 929, 'Flour treatment agent'],
  [950, 969, 'Sweetener'],
  [1400, 1459, 'Modified starch'],
];

export interface AdditiveView {
  code: string;
  name: string | null;
  concern: 'HIGH' | 'MODERATE' | 'LOW';
  purpose: string | null;
  advice: string;
}

export function describe(code: string): AdditiveView {
  const number = code.replace(/^INS\s*/i, '');
  const info = KNOWN[number];
  const concern = info?.[1] ?? 'LOW';
  let purpose: string | null = null;
  if (/^\s*[-+]?\d/.test(number)) {
    const n = parseInt(number, 10);
    const hit = PURPOSES.find(([from, to]) => n >= from && n <= to);
    purpose = hit ? hit[2] : null;
  }
  return { code, name: info?.[0] ?? null, concern, purpose, advice: ADVICE[concern] };
}

/** FSSAI (Labelling and Display) 2020 mandatory allergen declarations. */
export const ALLERGENS = ['GLUTEN', 'CRUSTACEAN', 'MILK', 'EGG', 'FISH', 'PEANUT', 'TREE_NUT', 'SOY', 'SULPHITE'] as const;

const ALLERGEN_PATTERNS: Record<string, RegExp> = {
  GLUTEN: /wheat|barley|\brye\b|\boats?\b|maida|\batta\b|semolina|sooji|suji|rava|gluten|spelt/,
  CRUSTACEAN: /prawn|shrimp|crab|lobster|crustacean/,
  MILK: /milk|whey|casein|butter|ghee|cheese|paneer|\bcurd\b|yog(h)?urt|cream|lactose|khoa|khoya/,
  EGG: /\beggs?\b|albumin/,
  FISH: /\bfish\b|anchov|tuna|salmon|sardine/,
  PEANUT: /peanut|groundnut/,
  TREE_NUT: /almond|cashew|walnut|pistachio|hazelnut|pecan|macadamia|brazil nut/,
  SOY: /\bsoy|\bsoya/,
  SULPHITE: /sulphite|sulfite|metabisulphite|sulphur dioxide|\bins\s*22[0-8]\b/,
};

/** Allergens suggested by the ingredient text (may over-report, never under). */
export function detectAllergens(ingredients: string | null | undefined): string[] {
  if (!ingredients) return [];
  const text = ingredients.toLowerCase().replace(/\begg\s?less\b|\bwithout egg\b/g, '');
  return ALLERGENS.filter((a) => ALLERGEN_PATTERNS[a].test(text));
}

export const NOVA_LABELS: Record<number, string> = {
  1: 'Unprocessed or minimally processed',
  2: 'Processed culinary ingredient',
  3: 'Processed food',
  4: 'Ultra-processed food',
};

const ULTRA_PROCESSED =
  /artificial(ly)? flavou?r|nature[\s-]identical|flavou?r(ing)?s?\b(?! of)|hydrogenated|interesterified|high[\s-]fructose|invert sugar|glucose syrup|corn syrup|maltodextrin|dextrose|protein isolate|hydroly[sz]ed|modified starch|emulsifier|stabili[sz]er|thickener|colou?r\b|sweetener/;
const UPF_ADDITIVE = /^INS (1\d\d|4\d\d|6[2-4]\d|90\d|9[56]\d)/;
const CULINARY = /^(refined |cold[\s-]pressed |iodi[sz]ed |rock |sea )*(\w+ )?(oil|ghee|butter|sugar|salt|jaggery|honey|vinegar|starch)$/;

/** Raw top-level parts of "a, b (c, d), e". */
export function splitTopLevel(ingredients: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of ingredients) {
    if (char === '(' || char === '[') depth++;
    if (char === ')' || char === ']') depth = Math.max(0, depth - 1);
    if ((char === ',' || char === ';') && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

/** String.prototype.trim. */
export const trim = (text: string): string => text.trim();

function cleanIngredient(raw: string): string {
  let text = raw.replace(/\(.*?\)|\[.*?\]/g, '');
  text = text.replace(/\d+(\.\d+)?\s*%/g, '');
  text = text.replace(/^\s*ingredients?\s*:/i, '');
  return text.trim().toLowerCase();
}

/** Splits "a, b (c, d), e" at top-level commas. */
export function splitIngredients(ingredients: string): string[] {
  return splitTopLevel(ingredients)
    .map(cleanIngredient)
    .filter((s) => s.length > 0);
}

const INGREDIENT_NOTES: Array<[RegExp, 'AVOID' | 'LIMIT', string]> = [
  [/hydrogenated|interesterified|vanaspati|margarine|shortening/, 'AVOID', 'Hydrogenated fat, a source of trans fat'],
  [/\bsugar\b|sucrose|fructose|glucose|dextrose|corn syrup|invert syrup/, 'LIMIT', 'Added sugar'],
  [/maltodextrin|modified starch/, 'LIMIT', 'Highly processed starch'],
  [/\bpalm(olein)?\b/, 'LIMIT', 'Palm oil, high in saturated fat'],
  [/maida|refined (wheat )?flour/, 'LIMIT', 'Refined flour, low in fibre'],
  [/artificial|nature[\s-]identical|synthetic/, 'LIMIT', 'Artificial flavour or colour'],
];

const STATEMENT_START = /\.\s+(?=\(?\s*(?:numbers? in brackets|contains\b|may contain|allergen))/i;
const INGREDIENT_STATEMENT = /^contains (?=added|permitted|artificial|natural)/i;

export interface IngredientView {
  name: string;
  flag: 'OK' | 'LIMIT' | 'AVOID';
  note: string | null;
}

/** The ingredient list as customers read it, flagged where guidance says to limit or avoid. */
export function describeIngredients(ingredients: string | null | undefined): IngredientView[] {
  if (ingredients === null || ingredients === undefined || ingredients.trim() === '') return [];
  const pieces = ingredients.split(STATEMENT_START);
  const list = pieces.shift() ?? '';
  const extra = pieces.filter((s) => INGREDIENT_STATEMENT.test(s)).map((s) => s.replace(INGREDIENT_STATEMENT, ''));
  const seen = new Set<string>();
  const items: IngredientView[] = [];
  for (const raw of [...splitTopLevel(list), ...extra]) {
    let name = cleanIngredient(raw);
    name = name.replace(/[()[\]]/g, ' ');
    name = name.replace(/\s+\d{3,4}[a-d]?\b/g, '');
    name = name.replace(/\s+,/g, ',');
    name = name.replace(/\s{2,}/g, ' ');
    name = name.replace(/[.\s]+$/, '');
    name = name.trim();
    if (name === '' || /^\d/.test(name) || seen.has(name)) continue;
    seen.add(name);
    items.push({ name: upperFirst(name), ...flagIngredient(raw.toLowerCase()) });
  }
  return items;
}

function flagIngredient(raw: string): { flag: 'OK' | 'LIMIT' | 'AVOID'; note: string | null } {
  const additives = extract(raw).map(describe);
  const worst = additives.find((a) => a.concern === 'HIGH') ?? additives.find((a) => a.concern === 'MODERATE') ?? null;
  const known = INGREDIENT_NOTES.find(([re]) => re.test(raw)) ?? null;
  if (worst && (worst.concern === 'HIGH' || !known)) {
    return {
      flag: worst.concern === 'HIGH' ? 'AVOID' : 'LIMIT',
      note: `Contains ${worst.name ?? worst.code}, ${worst.advice.toLowerCase()}`,
    };
  }
  return known ? { flag: known[1], note: known[2] } : { flag: 'OK', note: null };
}

/** NOVA group estimated from the ingredient list; null without a list. */
export function estimateNova(ingredients: string | null | undefined, additives: string[] | null = []): number | null {
  if (ingredients === null || ingredients === undefined || ingredients.trim() === '') return null;
  const codes = additives ?? [];
  const text = ingredients.toLowerCase();
  if (ULTRA_PROCESSED.test(text) || codes.some((code) => UPF_ADDITIVE.test(code))) return 4;
  const items = splitIngredients(ingredients);
  const culinary = items.filter((item) => CULINARY.test(item));
  if (culinary.length === items.length) return 2;
  if (culinary.length > 0 || codes.length > 0) return 3;
  return 1;
}
