import { isNumber } from '../core/js';

/**
 * Vitamins and minerals (Engine/Micronutrients.php). Amounts are stored per
 * profile basis in the unit listed here; `rda` is the ICMR-NIN 2020 adult reference.
 */
export interface Micronutrient {
  name: string;
  unit: string;
  rda: number;
  group: 'VITAMIN' | 'MINERAL';
}

export const ALL: Record<string, Micronutrient> = {
  vitaminA: { name: 'Vitamin A', unit: 'µg', rda: 1000, group: 'VITAMIN' },
  vitaminD: { name: 'Vitamin D', unit: 'µg', rda: 15, group: 'VITAMIN' },
  vitaminE: { name: 'Vitamin E', unit: 'mg', rda: 10, group: 'VITAMIN' },
  vitaminC: { name: 'Vitamin C', unit: 'mg', rda: 80, group: 'VITAMIN' },
  thiamine: { name: 'Thiamine (B1)', unit: 'mg', rda: 1.4, group: 'VITAMIN' },
  riboflavin: { name: 'Riboflavin (B2)', unit: 'mg', rda: 2.0, group: 'VITAMIN' },
  niacin: { name: 'Niacin (B3)', unit: 'mg', rda: 14, group: 'VITAMIN' },
  vitaminB6: { name: 'Vitamin B6', unit: 'mg', rda: 1.9, group: 'VITAMIN' },
  folate: { name: 'Folate', unit: 'µg', rda: 300, group: 'VITAMIN' },
  vitaminB12: { name: 'Vitamin B12', unit: 'µg', rda: 2.5, group: 'VITAMIN' },
  vitaminK: { name: 'Vitamin K', unit: 'µg', rda: 55, group: 'VITAMIN' },
  pantothenicAcid: { name: 'Pantothenic acid (B5)', unit: 'mg', rda: 5, group: 'VITAMIN' },
  biotin: { name: 'Biotin (B7)', unit: 'µg', rda: 40, group: 'VITAMIN' },
  choline: { name: 'Choline', unit: 'mg', rda: 550, group: 'VITAMIN' },
  calcium: { name: 'Calcium', unit: 'mg', rda: 1000, group: 'MINERAL' },
  iron: { name: 'Iron', unit: 'mg', rda: 19, group: 'MINERAL' },
  zinc: { name: 'Zinc', unit: 'mg', rda: 17, group: 'MINERAL' },
  magnesium: { name: 'Magnesium', unit: 'mg', rda: 440, group: 'MINERAL' },
  potassium: { name: 'Potassium', unit: 'mg', rda: 3500, group: 'MINERAL' },
  phosphorus: { name: 'Phosphorus', unit: 'mg', rda: 1000, group: 'MINERAL' },
  iodine: { name: 'Iodine', unit: 'µg', rda: 150, group: 'MINERAL' },
  selenium: { name: 'Selenium', unit: 'µg', rda: 40, group: 'MINERAL' },
  copper: { name: 'Copper', unit: 'mg', rda: 2, group: 'MINERAL' },
  manganese: { name: 'Manganese', unit: 'mg', rda: 4, group: 'MINERAL' },
};

export const codes = (): string[] => Object.keys(ALL);

/** Shown to customers but never scored (added after EP-NUT-2.0). */
export const DISPLAY_ONLY = ['pantothenicAcid', 'biotin', 'choline', 'copper', 'manganese'];

/** The 16 nutrients in the EP-NUT-2.1 Micronutrient Density Score. */
export const MDS_NUTRIENTS = [
  'iron',
  'calcium',
  'magnesium',
  'potassium',
  'zinc',
  'selenium',
  'vitaminA',
  'vitaminC',
  'folate',
  'vitaminB12',
  'thiamine',
  'riboflavin',
  'niacin',
  'vitaminB6',
  'vitaminE',
  'vitaminK',
];

export const MDS_KCAL_FLOOR = 50;

/** EP-NUT-2.1 density: per nutrient, % of need per 100 g and per 100 kcal (each ≤ 100), averaged. */
export function density(per100: Record<string, unknown> | null | undefined, kcal: number) {
  const perKcal = 100 / Math.max(kcal, MDS_KCAL_FLOOR);
  const items: Array<{ code: string; per100gPct: number; per100kcalPct: number; density: number }> = [];
  let sum = 0;
  for (const code of MDS_NUTRIENTS) {
    const value = per100?.[code];
    if (!isNumber(value)) continue;
    const pct = (value * 100) / ALL[code].rda;
    const per100gPct = Math.min(100, pct);
    const per100kcalPct = Math.min(100, pct * perKcal);
    const d = (per100gPct + per100kcalPct) / 2;
    sum += d;
    items.push({ code, per100gPct, per100kcalPct, density: d });
  }
  return { mds: Math.round(sum * 10) / 10, known: items.length, items };
}

/** FSSAI "source of" claim: 15% RDA per 100 g (7.5% per 100 ml for drinks). */
export const SOURCE_OF_RDA_PCT = { solid: 15, beverage: 7.5 };

/** Per-100 g micronutrients with % of RDA, highest first (stable). */
export function describe(per100: Record<string, unknown> | null | undefined, isBeverage = false) {
  if (!per100 || !Object.keys(per100).length) return [];
  const threshold = isBeverage ? SOURCE_OF_RDA_PCT.beverage : SOURCE_OF_RDA_PCT.solid;
  const views: Array<{ code: string; group: string; name: string; unit: string; amount: number; rdaPct: number; significant: boolean }> = [];
  for (const [code, m] of Object.entries(ALL)) {
    const amount = per100[code];
    if (!isNumber(amount)) continue;
    const rdaPct = Math.round((amount * 1000) / m.rda) / 10;
    views.push({ code, group: m.group, name: m.name, unit: m.unit, amount, rdaPct, significant: rdaPct >= threshold });
  }
  return views.map((v, i) => ({ v, i })).sort((a, b) => b.v.rdaPct - a.v.rdaPct || a.i - b.i).map(({ v }) => v);
}
