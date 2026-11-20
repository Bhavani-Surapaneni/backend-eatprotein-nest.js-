/**
 * WHO Nutrient Profile Model for South-East Asia (WHO SEARO 2017),
 * Engine/WhoSearo.php: per-100 g/ml thresholds by product category.
 */
export const NUTRIENT_NAMES: Record<string, string> = {
  totalFat: 'total fat',
  saturatedFat: 'saturated fat',
  totalSugars: 'total sugars',
  addedSugars: 'added sugars',
  sodium: 'sodium',
  energy: 'energy',
};

export const NUTRIENT_UNITS: Record<string, string> = {
  totalFat: 'g',
  saturatedFat: 'g',
  totalSugars: 'g',
  addedSugars: 'g',
  sodium: 'mg',
  energy: 'kcal',
};

interface WhoCategory {
  code: string;
  name: string;
  limits: Record<string, number>;
  permitted?: boolean;
}

/** Keys kept as strings with insertion order (lookups only). */
export const CATEGORIES: Record<string, WhoCategory> = {
  '1': { code: '1', name: 'Confectionery', limits: { totalFat: 8, totalSugars: 6, energy: 230 } },
  '2': { code: '2', name: 'Fine bakery wares', limits: { totalFat: 8, totalSugars: 6, sodium: 250, energy: 230 } },
  '3': { code: '3', name: 'Bread and ordinary bakery wares', limits: { totalFat: 8, totalSugars: 6, sodium: 250 } },
  '4': { code: '4', name: 'Cereals', limits: { totalFat: 12, totalSugars: 9, sodium: 350 } },
  '5a': { code: '5a', name: 'Savoury snacks', limits: { totalFat: 8, addedSugars: 0, sodium: 250, energy: 230 } },
  '5b': { code: '5b', name: 'Processed nuts', limits: { addedSugars: 0, sodium: 50 } },
  '6a': { code: '6a', name: 'Juices', limits: { totalSugars: 6, addedSugars: 0 } },
  '6b': { code: '6b', name: 'Milk and dairy-based drinks', limits: { totalFat: 7, addedSugars: 0 } },
  '6c': { code: '6c', name: 'Water-based flavoured drinks', limits: { totalSugars: 2, sodium: 300 } },
  '6d': { code: '6d', name: 'Coffee, tea, herbal infusions', limits: { totalSugars: 2 } },
  '6e': { code: '6e', name: 'Cereal, grain and nut-based beverages', limits: { totalSugars: 6, sodium: 200 } },
  '7': { code: '7', name: 'Frozen dairy desserts and edible ices', limits: { totalFat: 8, totalSugars: 12, sodium: 100, energy: 230 } },
  '8': { code: '8', name: 'Curded dairy-based desserts', limits: { totalFat: 7, totalSugars: 6, sodium: 100, energy: 230 } },
  '9': { code: '9', name: 'Cheese and analogues (incl. paneer)', limits: { totalFat: 20, addedSugars: 0, sodium: 600 } },
  '10': { code: '10', name: 'Composite foods (ready meals)', limits: { totalFat: 8, saturatedFat: 3.5, totalSugars: 9, sodium: 350 } },
  '11': { code: '11', name: 'Fats, oils and fat emulsions', limits: { saturatedFat: 35, sodium: 100 } },
  '12': { code: '12', name: 'Pasta, noodles and like products', limits: { totalFat: 3, sodium: 250 } },
  '13': { code: '13', name: 'Fresh and frozen meat, poultry, fish and seafood', limits: { totalFat: 15 } },
  '14a': { code: '14a', name: 'Processed meat, poultry and game', limits: { totalFat: 8, sodium: 400 } },
  '14b': { code: '14b', name: 'Processed fish and seafood', limits: { totalFat: 8, saturatedFat: 3, sodium: 400 } },
  '15': { code: '15', name: 'Fresh or frozen fruits, vegetables, legumes, nuts and seeds', limits: {}, permitted: true },
  '16': { code: '16', name: 'Processed fruits and vegetables', limits: { addedSugars: 0, sodium: 400 } },
  '17': { code: '17', name: 'Solid-form soybean products', limits: { totalFat: 12, totalSugars: 5, addedSugars: 0, sodium: 100 } },
  '18': { code: '18', name: 'Sauces, dips and dressings', limits: { totalFat: 12, totalSugars: 10, sodium: 300 } },
};

const NON_SUGAR_SWEETENERS = /^INS (420|421|950|951|952|953|954|955|960[a-d]?|961|962|965|966|967|968|969)/i;
const TRANS_FAT_PER_SERVING_G = 0.5;
const NATURAL_TRANS_FAT = ['6b', '9', '13'];

export interface WhoHints {
  isBeverage?: boolean;
  nova?: number | null;
  proteinSource?: string | null;
}

/** The SEARO category for an EatProtein food category (null: not covered). */
export function categoryFor(category: string, hints: WhoHints): string | null {
  const isBeverage = !!hints.isBeverage;
  const nova = hints.nova ?? null;
  const processed = nova === 3 || nova === 4;
  switch (category) {
    case 'FRUIT':
    case 'VEGETABLE':
      return isBeverage ? '6a' : nova === 1 ? '15' : '16';
    case 'LEGUME':
      if (isBeverage) return '6e';
      if (nova === 1) return '15';
      return hints.proteinSource === 'SOY' ? '17' : '16';
    case 'WHOLE_GRAIN':
    case 'REFINED_GRAIN':
    case 'BREAKFAST_CEREAL':
      return isBeverage ? '6e' : '4';
    case 'NUT_SEED':
      return isBeverage ? '6e' : nova === 1 ? '15' : '5b';
    case 'DAIRY':
      return isBeverage ? '6b' : '9';
    case 'MEAT':
      return processed ? '14a' : '13';
    case 'FISH':
      return processed ? '14b' : '13';
    case 'OIL_FAT':
      return '11';
    case 'BEVERAGE':
      return '6c';
    case 'SNACK':
      return '5a';
    case 'BAKERY':
      return '2';
    case 'READY_MEAL':
      return '10';
    case 'PROCESSED_MEAT':
      return '14a';
    case 'SWEET':
      return '1';
    default:
      return null;
  }
}

export interface WhoCheck {
  nutrient: string;
  limit: number;
  value: number | null;
  exceeds: boolean | null;
}

export interface WhoProfile {
  status: 'PASS' | 'FAIL' | 'INCOMPLETE' | 'NOT_COVERED' | 'UNKNOWN_CATEGORY';
  category: { code: string; name: string } | null;
  checks: WhoCheck[];
  exclusions: string[];
}

/** Checks a product against its SEARO category thresholds. */
export function profile(
  input: {
    calories: number;
    fat: number;
    sugar?: number | null;
    saturatedFat?: number | null;
    addedSugar?: number | null;
    sodium?: number | null;
    transFat?: number | null;
    naturalTransFat?: boolean;
    additives?: string[];
    servingGrams?: number | null;
  },
  category: string | null,
  hints: WhoHints,
): WhoProfile {
  if (!category) return { status: 'UNKNOWN_CATEGORY', category: null, checks: [], exclusions: [] };
  const code = categoryFor(category, hints);
  if (!code) return { status: 'NOT_COVERED', category: null, checks: [], exclusions: [] };
  const who = CATEGORIES[code];
  const addedSugar = input.addedSugar ?? ((hints.nova ?? null) === 1 ? 0 : null);
  const values: Record<string, number | null> = {
    totalFat: input.fat,
    saturatedFat: input.saturatedFat ?? null,
    totalSugars: input.sugar ?? null,
    addedSugars: addedSugar,
    sodium: input.sodium ?? null,
    energy: input.calories,
  };
  const checks: WhoCheck[] = Object.entries(who.limits).map(([nutrient, limit]) => {
    const value = values[nutrient];
    return { nutrient, limit, value, exceeds: value === null ? null : value > limit };
  });
  const exclusions: string[] = [];
  const transFat = input.transFat ?? 0;
  if (!NATURAL_TRANS_FAT.includes(code) && !input.naturalTransFat) {
    const serving = input.servingGrams ?? null;
    const perServing = serving ? (transFat * serving) / 100 : 0;
    if (transFat * 9 > input.calories * 0.01) {
      exclusions.push(`Trans fat above 1% of energy (${input.transFat ?? null} g per 100 g)`);
    } else if (perServing > TRANS_FAT_PER_SERVING_G) {
      exclusions.push(`Trans fat above ${TRANS_FAT_PER_SERVING_G} g a serving (${Math.round(perServing * 100) / 100} g)`);
    }
  }
  const sweeteners = (input.additives ?? []).filter((a) => NON_SUGAR_SWEETENERS.test(a));
  if (sweeteners.length) exclusions.push(`Contains non-sugar sweetener (${sweeteners.join(', ')})`);
  const exceeds = checks.some((c) => c.exceeds === true);
  const missing = checks.some((c) => c.exceeds === null);
  const status = who.permitted ? (exclusions.length ? 'FAIL' : 'PASS') : exclusions.length || exceeds ? 'FAIL' : missing ? 'INCOMPLETE' : 'PASS';
  return { status, category: { code: who.code, name: who.name }, checks, exclusions };
}

/** "sodium 520 mg (WHO limit 350 mg)" */
export function describeCheck(check: WhoCheck): string {
  const unit = NUTRIENT_UNITS[check.nutrient];
  return `${NUTRIENT_NAMES[check.nutrient]} ${check.value} ${unit} (WHO limit ${check.limit} ${unit})`;
}
