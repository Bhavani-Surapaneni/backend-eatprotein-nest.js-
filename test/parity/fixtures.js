// Deterministic pseudo-random product fixtures for engine parity tests.
let seed = 42;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const maybe = (v, p = 0.75) => (rnd() < p ? v : null);
const r1 = (v) => Math.round(v * 10) / 10;
const cats = [null, 'FRUIT','VEGETABLE','LEGUME','WHOLE_GRAIN','REFINED_GRAIN','DAIRY','EGG','MEAT','FISH','NUT_SEED','OIL_FAT','BEVERAGE','SNACK','BAKERY','BREAKFAST_CEREAL','READY_MEAL','PROCESSED_MEAT','SWEET','SUPPLEMENT'];
const ingredients = [null, '', 'Water', 'Refined wheat flour (maida), sugar, palm oil, salt, raising agents [503(ii), 500(ii)], emulsifier (322), artificial flavour', 'Chickpeas, water, salt', 'Milk solids, sugar, cocoa butter, emulsifier (INS 476), E102, E211', 'Peanuts, salt, hydrogenated vegetable oil', 'Whole wheat flour, ghee, jaggery. Contains wheat and milk.', 'Mutton, salt, spices', 'Apple, beetroot, carrot', 'Sucralose, water, citric acid (330), sodium benzoate', 'Oats, almonds, honey, glucose syrup, maltodextrin', 'Paneer (milk, citric acid)', 'Packaged drinking water'];
const additives = [[], ['INS 330'], ['INS 211', 'INS 330'], ['INS 102', 'INS 621'], ['INS 955'], ['INS 471', 'INS 322'], ['INS 950', 'INS 951']];
const sources = [null, 'MEAT_FISH','DAIRY','EGG','SOY','LEGUME','NUT_SEED','CEREAL','MIXED_PLANT','NONE'];
const out = [];
for (let i = 0; i < 400; i++) {
  const protein = r1(rnd() * (rnd() < 0.2 ? 80 : 30));
  const carbs = r1(rnd() * 80);
  const fat = r1(rnd() < 0.1 ? 85 + rnd() * 15 : rnd() * 40);
  const calories = Math.round((protein * 4 + carbs * 4 + fat * 9) * (0.7 + rnd() * 0.6));
  const micros = rnd() < 0.5 ? null : Object.fromEntries(['vitaminA','vitaminC','iron','calcium','zinc','folate','vitaminB12','magnesium','potassium','biotin','choline'].filter(() => rnd() < 0.5).map((k) => [k, r1(rnd() * 200)]));
  out.push({
    per100: { calories, protein, carbs, fat, fiber: maybe(r1(rnd() * 15)), sugar: maybe(r1(rnd() * 40)) },
    saturatedFat: maybe(r1(rnd() * Math.max(fat, 0.1))), transFat: maybe(r1(rnd() * 1.5)), addedSugar: maybe(r1(rnd() * 20), 0.4),
    sodium: maybe(Math.round(rnd() * 1500)), cholesterol: maybe(Math.round(rnd() * 200), 0.3), micronutrients: micros,
    ingredients: pick(ingredients), additives: pick(additives), allergens: rnd() < 0.3 ? ['MILK', 'TREE_NUT'] : [],
    novaGroup: pick([null, 1, 2, 3, 4]), nutriScoreDeclared: pick([null, 'A', 'C', 'X']), fruitVegLegumePct: maybe(Math.round(rnd() * 100), 0.2),
    isBeverage: rnd() < 0.2, proteinSource: pick(sources), pdcaas: maybe(r1(rnd()), 0.2), servingGrams: maybe(Math.round(rnd() * 200), 0.5),
    foodCategory: pick(cats), provenance: rnd() < 0.5 ? null : { source: pick([null, 'PRODUCT_LABEL', 'USDA', 'OPEN_FOOD_FACTS']), verified: rnd() < 0.5, needsReview: rnd() < 0.2 },
  });
}
process.stdout.write(JSON.stringify(out));
