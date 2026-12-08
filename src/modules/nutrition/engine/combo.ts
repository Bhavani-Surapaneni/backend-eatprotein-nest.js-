import { roundTo, sortStrings } from '../core/js';
import * as FoodCategory from './food-category';
import * as Micronutrients from './micronutrients';
import { Facts, scaleFacts, sumFacts } from './targets-diet-portion';

/**
 * Nutrition of a combo / weekly / monthly pack from its contents
 * (Engine/Combo.php): every fact summed over one pack and stored as one
 * profile on the pack's weight.
 */
const FACT_NAMES: Record<string, string> = {
  fiber: 'fibre',
  sugar: 'sugars',
  saturatedFat: 'saturated fat',
  transFat: 'trans fat',
  addedSugar: 'added sugars',
  sodium: 'sodium',
  cholesterol: 'cholesterol',
};

const factName = (key: string) => FACT_NAMES[key] ?? Micronutrients.ALL[key]?.name ?? key;

export interface ComboPart {
  name: string;
  grams: number;
  profile: Record<string, any>;
  health: Record<string, any>;
  dietType: string | null;
}

/** The product as it counts towards the pack (facts a whole food doesn't have are 0). */
function asCounted(part: ComboPart) {
  const { profile, health } = part;
  const category: string | null = health.foodCategory?.code ?? null;
  const whole = (health.nova?.group ?? null) === 1;
  const plant = category !== null && FoodCategory.PLANT.includes(category);
  const assumed: string[] = [];
  const zeroIf = (key: string, when: boolean) => {
    const value = profile[key] ?? null;
    if (value !== null || !when) return value;
    assumed.push(key);
    return 0;
  };
  const notMeasured: string[] = health.notMeasured;
  const counted = { ...profile };
  counted.sugar = zeroIf('sugar', notMeasured.includes('sugar'));
  counted.saturatedFat = zeroIf('saturatedFat', notMeasured.includes('saturatedFat'));
  counted.sodium = zeroIf('sodium', notMeasured.includes('sodium'));
  counted.fiber = zeroIf('fiber', category !== null && FoodCategory.NO_FIBER.includes(category));
  counted.cholesterol = zeroIf('cholesterol', plant);
  counted.addedSugar = zeroIf('addedSugar', whole);
  counted.transFat = zeroIf('transFat', whole && plant);
  return { profile: counted, assumed };
}

function diet(diets: Array<string | null>): string | null {
  if (diets.includes('NON_VEG')) return 'NON_VEG';
  if (diets.includes(null)) return null;
  return diets.includes('EGG') ? 'EGG' : 'VEG';
}

/** Protein-weighted PDCAAS; unknown when an item giving ≥ 5% of the protein has none. */
function pdcaas(parts: ComboPart[], items: Facts[]): number | null {
  const total = items.reduce((s, i) => s + i.protein, 0);
  if (total <= 0) return null;
  let weighted = 0;
  let counted = 0;
  for (let i = 0; i < parts.length; i++) {
    const protein = items[i].protein;
    const value = parts[i].health.protein.pdcaas;
    if (value === null) {
      if (protein / total >= 0.05) return null;
      continue;
    }
    weighted += value * protein;
    counted += protein;
  }
  return counted > 0 ? roundTo(weighted / counted, 2) : null;
}

function shared<T>(values: T[]): T | null {
  for (const v of values) if (v === null || v !== values[0]) return null;
  return values[0] ?? null;
}

/** Sums the contents of one pack (`parts` not empty, every grams > 0). */
export function comboNutrition(input: ComboPart[]) {
  if (!input.length) throw new Error('A combo needs at least one item');
  const parts = [...input];
  const counted = parts.map(asCounted);
  const items = parts.map((part, i) => scaleFacts(counted[i].profile, part.grams));
  const total = sumFacts(items) as Record<string, any>;
  const incomplete = new Set<string>();
  const partial = new Set<string>();
  for (const f of total.incompleteFacts as string[]) {
    if (Micronutrients.ALL[f]) partial.add(f);
    else incomplete.add(f);
  }
  for (const key of Object.keys(FACT_NAMES)) if (items.some((item) => item[key] === null)) incomplete.add(key);
  const incompleteKeys = [...incomplete];
  const partialKeys = [...partial];
  const known = (key: string) => (incomplete.has(key) ? null : total[key]);
  const micronutrients: Record<string, number> = {};
  for (const m of total.micronutrients as Array<{ code: string; amount: number }>) micronutrients[m.code] = m.amount;
  const lacks = (i: number, key: string) => {
    if (FACT_NAMES[key] !== undefined) return items[i][key] === null;
    return !items[i].micronutrients.some((m) => m.code === key);
  };
  const missing = (key: string) => parts.filter((_, i) => lacks(i, key)).map((p) => p.name);
  const novaGroups: Array<number | null> = parts.map((p) => p.health.nova?.group ?? null);
  // A part whose processing is unknown (a restaurant dish with no ingredient list)
  // counts as prepared food (NOVA 3): guessing from dish names would call the pack unprocessed.
  const novaGroup = novaGroups.length ? Math.max(...novaGroups.map((g) => g ?? 3)) : null;
  let ingredients: string | null = null;
  if (novaGroup !== 1) {
    ingredients = parts
      .map((p) => {
        const text = String(p.profile.ingredients ?? '').trim();
        return text !== '' ? `${p.name} (${text})` : p.name;
      })
      .join(', ');
  }
  let best = 0;
  items.forEach((item, i) => {
    if (item.protein > items[best].protein) best = i;
  });
  const mostProtein = parts[best];
  const allergens = new Set<string>();
  const additives = new Set<string>();
  for (const p of parts) {
    for (const a of p.profile.allergens ?? []) allergens.add(String(a));
    for (const a of p.profile.additives ?? []) additives.add(String(a));
  }
  const assumedZero = counted
    .map((c, i) => (c.assumed.length ? `${parts[i].name}: ${c.assumed.map(factName).join(', ')}` : null))
    .filter((v): v is string => v !== null);
  return {
    values: {
      basisGrams: total.grams,
      servingGrams: total.grams,
      calories: total.calories,
      protein: total.protein,
      carbs: total.carbs,
      fat: total.fat,
      fiber: known('fiber'),
      sugar: known('sugar'),
      saturatedFat: known('saturatedFat'),
      transFat: known('transFat'),
      addedSugar: known('addedSugar'),
      sodium: known('sodium'),
      cholesterol: known('cholesterol'),
      micronutrients: Object.keys(micronutrients).length ? micronutrients : null,
      ingredients,
      allergens: sortStrings([...allergens]),
      additives: sortStrings([...additives]),
      novaGroup,
      proteinSource: mostProtein.profile.proteinSource ?? mostProtein.health.protein?.source ?? null,
      pdcaas: pdcaas(parts, items),
      foodCategory: shared(parts.map((p) => p.health.foodCategory?.code ?? null)),
      isBeverage: parts.every((p) => !!p.profile.isBeverage),
      dietType: diet(parts.map((p) => p.dietType ?? null)),
    },
    items: items.map((item, i) => ({
      ...item,
      name: parts[i].name,
      missing: [...incompleteKeys, ...partialKeys].filter((key) => lacks(i, key)),
    })),
    assumedZero,
    unknown: incompleteKeys.map((fact) => ({ fact, name: factName(fact), missingIn: missing(fact) })),
    partial: partialKeys.map((fact) => ({ fact, name: factName(fact), missingIn: missing(fact) })),
  };
}
