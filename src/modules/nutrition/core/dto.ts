import { ApiError } from './api-error';
import { Input } from './input';
import * as Additives from '../engine/additives';
import { addDays as _addDays, birthDateForAge, isDay, todayIst } from '../engine/dates';
import * as FoodCategory from '../engine/food-category';
import { PROTEIN_SOURCES } from '../engine/health-score';
import * as Micronutrients from '../engine/micronutrients';
import { GRADES as NUTRI_GRADES } from '../engine/nutri-score';
import { LABELS } from '../engine/nutrition-engine';
import { CATEGORIES as CALC_CATEGORIES, GENDERS as CALC_GENDERS, personProblems } from '../engine/protein-calculator';
import { MEALS } from '../engine/advice';
import { PRODUCT_FORMS } from '../engine/store-kit';
import { ACTIVITY_FACTOR, DIETS, GENDERS } from '../engine/targets-diet-portion';

/**
 * Request bodies and query strings (Libraries/Nutrition/Dto.php), validated
 * as the original NestJS DTOs were: each reader returns the cleaned values or
 * throws a 400 listing every problem.
 */
export const SOURCES = ['LEGACY_IMPORT', 'MANUAL', 'LAB_TESTED', 'PRODUCT_LABEL', 'OPEN_FOOD_FACTS', 'USDA', 'ICMR_NIN', 'INDIAN_RECIPE', 'FATSECRET', 'COMBO_CONTENTS'];
export const ADMIN_SOURCES = ['MANUAL', 'LAB_TESTED', 'PRODUCT_LABEL', 'OPEN_FOOD_FACTS', 'USDA', 'ICMR_NIN', 'INDIAN_RECIPE', 'FATSECRET'];
export const FOOD_SORTS = ['protein_score', 'eatprotein_score', 'protein', 'protein_density', 'calories_asc', 'calories_desc'];
export const GOALS = ['WEIGHT_LOSS', 'MAINTENANCE', 'MUSCLE_GAIN'];
export const WORKLIST_STATUSES = ['NO_DATA', 'SUSPECT', 'CONFLICT', 'UNRATED', 'REVIEW', 'RATED'];
export const WORKLIST_FORMS = ['PACKAGED', 'LOOSE_OR_FRESH', 'LOOSE', 'FRESH_PREPARED', 'UNKNOWN'];
export const RELATIONS = ['SELF', 'SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'OTHER'];
export const REVIEW_SOURCE_GROUPS: Record<string, string[]> = {
  USDA: ['USDA'],
  FATSECRET: ['FATSECRET'],
  FSSAI: ['PRODUCT_LABEL', 'OPEN_FOOD_FACTS'],
  EATPROTEIN: ['MANUAL', 'LAB_TESTED', 'LEGACY_IMPORT', 'ICMR_NIN', 'INDIAN_RECIPE', 'COMBO_CONTENTS'],
};
export const SHOP_FILTERS = ['ALL', 'HIGH_PROTEIN', 'LOW_GI', 'ORGANIC', 'GLUTEN_FREE'];
export const SHOP_SORTS = ['relevance', 'price_asc', 'price_desc', 'protein', 'eatprotein_score'];

const BARCODE = /^\d{8,14}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LABEL_LIMITS_PER_100G: Record<string, number> = { saturatedFat: 100, transFat: 100, addedSugar: 100, sodium: 40000, cholesterol: 5000 };
const MEMBER_REQUIRED = ['name', 'relation', 'gender', 'weightKg', 'heightCm'];

type Body = Record<string, any>;
const asBody = (body: unknown): Body => (body && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : {});
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const compact = <T extends Record<string, unknown>>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as Partial<T>;

function basisOf(body: Body): number {
  const basis = body.basisGrams ?? null;
  return isNum(basis) && basis > 0 ? basis : 100;
}

function maxPer100g(input: Input, key: string, value: number | null | undefined, limit: number, basis: number): void {
  if (value !== null && value !== undefined && (value * 100) / basis > limit) {
    input.fail(key, `must not be greater than ${Math.round(((limit * basis) / 100) * 10) / 10} per ${basis} g`);
  }
}

function nutrition(input: Input, body: Body): Body {
  const basis = basisOf(body);
  const out: Body = {};
  for (const [key, limit] of [
    ['calories', 1000],
    ['protein', 100],
    ['carbs', 100],
    ['fat', 100],
  ] as const) {
    out[key] = input.number(key, { required: true, min: 0 });
    maxPer100g(input, key, out[key], limit, basis);
  }
  for (const key of ['fiber', 'sugar']) {
    if (!input.has(key)) continue;
    out[key] = input.number(key, { min: 0 });
    maxPer100g(input, key, out[key], 100, basis);
  }
  if (input.has('basisGrams')) out.basisGrams = input.number('basisGrams', { min: 1 });
  if (input.has('servingGrams')) out.servingGrams = input.number('servingGrams', { min: 1 });
  if (input.has('dietType')) out.dietType = input.oneOf('dietType', DIETS);
  if (input.has('isVerified')) out.isVerified = input.bool('isVerified');
  return out;
}

/** Everything on a pack's label beyond the macros (only the fields sent). */
export function label(l: Input): Body {
  const out: Body = {};
  for (const key of ['saturatedFat', 'transFat', 'addedSugar', 'sodium', 'cholesterol']) {
    if (l.has(key)) out[key] = l.number(key, { min: 0 });
  }
  if (l.has('micronutrients')) {
    out.micronutrients = l.object('micronutrients', (m) => {
      const micros: Record<string, number | null> = {};
      for (const code of Micronutrients.codes()) if (m.has(code)) micros[code] = m.number(code, { min: 0 });
      return micros;
    });
  }
  if (l.has('ingredients')) out.ingredients = l.string('ingredients', { max: 5000 });
  if (l.has('allergens')) {
    out.allergens = l.list('allergens', {
      each: (a) => ((Additives.ALLERGENS as readonly unknown[]).includes(a) ? null : `must be one of the following values: ${Additives.ALLERGENS.join(', ')}`),
    });
  }
  if (l.has('additives')) {
    out.additives = l.list('additives', {
      each: (a) => (typeof a === 'string' && /^(ins|e)?\s*-?\s*\d{3,4}[a-d]?$/i.test(a) ? null : 'each value must be an INS number like "INS 211"'),
    });
  }
  if (l.has('novaGroup')) out.novaGroup = l.int('novaGroup', { min: 1, max: 4 });
  if (l.has('nutriScoreDeclared')) out.nutriScoreDeclared = l.oneOf('nutriScoreDeclared', NUTRI_GRADES);
  if (l.has('fruitVegLegumePct')) out.fruitVegLegumePct = l.number('fruitVegLegumePct', { min: 0, max: 100 });
  if (l.has('isBeverage')) out.isBeverage = l.bool('isBeverage');
  if (l.has('proteinSource')) out.proteinSource = l.oneOf('proteinSource', Object.keys(PROTEIN_SOURCES));
  if (l.has('foodCategory')) out.foodCategory = l.oneOf('foodCategory', FoodCategory.ALL);
  if (l.sent('productForm')) out.productForm = l.has('productForm') ? l.oneOf('productForm', PRODUCT_FORMS) : null;
  if (l.has('pdcaas')) out.pdcaas = l.number('pdcaas', { min: 0, max: 1 });
  return out;
}

function labelWithLimits(input: Input, body: Body): Body | null {
  if (!input.has('label')) return null;
  const basis = basisOf(body);
  const value = input.object('label', label);
  if (value && typeof value === 'object') {
    for (const [field, limit] of Object.entries(LABEL_LIMITS_PER_100G)) maxPer100g(input, `label.${field}`, value[field] ?? null, limit, basis);
  }
  return value;
}

/** name, categoryId, subCategoryId?, description? */
export function productBasics(p: Input): Body {
  return {
    name: p.string('name', { required: true, max: 255 }),
    categoryId: p.int('categoryId', { required: true }),
    subCategoryId: p.int('subCategoryId'),
    description: p.string('description', { max: 5000 }),
  };
}

/** PUT /nutrition/products/:productId */
export function upsertProductNutrition(raw: unknown): Body {
  const body = asBody(raw);
  const input = new Input(body);
  const out = nutrition(input, body);
  if (input.has('product')) out.product = input.object('product', productBasics);
  const l = labelWithLimits(input, body);
  if (l !== null) out.label = l;
  if (input.has('barcode')) out.barcode = input.string('barcode', { max: 32 });
  if (input.has('brandName')) out.brandName = input.string('brandName', { max: 120 });
  if (input.has('source')) out.source = input.oneOf('source', ADMIN_SOURCES);
  if (input.has('sourceRecordId')) out.sourceRecordId = input.int('sourceRecordId');
  if (input.has('matchConfidence')) out.matchConfidence = input.number('matchConfidence', { min: 0, max: 1 });
  if (input.has('fills')) {
    out.fills = input.list('fills', {
      max: 5,
      each: (f: any) =>
        f && typeof f === 'object' && Number.isInteger(f.recordId) && isNum(f.confidence) && f.confidence >= 0 && f.confidence <= 1
          ? null
          : 'each item needs recordId (integer) and confidence (0-1)',
    });
  }
  if (input.has('calculatedFields')) {
    out.calculatedFields = input.list('calculatedFields', {
      max: 60,
      each: (f) => (typeof f === 'string' && [...f].length <= 40 ? null : 'each value must be a string of at most 40 characters'),
    });
  }
  input.done();
  return out;
}

/** POST /nutrition/score/preview */
export function scorePreview(raw: unknown): Body {
  const body = asBody(raw);
  const input = new Input(body);
  const out = nutrition(input, body);
  const l = labelWithLimits(input, body);
  if (l !== null) out.label = l;
  if (input.has('source')) out.source = input.oneOf('source', SOURCES);
  // The product being edited: its store category fills fields left on "auto", as a save does.
  if (input.has('product')) out.product = input.object('product', productBasics);
  if (input.has('barcode')) out.barcode = input.string('barcode', { max: 32 });
  input.done();
  return out;
}

/** ?ids=1,2,3 */
export function batchIds(query: Body): number[] {
  const ids = String(query.ids ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter((v) => /^-?\d+$/.test(v))
    .map((v) => parseInt(v, 10));
  if (ids.length < 1) throw ApiError.badRequest('ids must contain at least 1 elements');
  if (ids.length > 100) throw ApiError.badRequest('ids must contain no more than 100 elements');
  return ids;
}

export function storeIdQuery(query: Body): number | null {
  const input = new Input(query);
  const storeId = input.int('storeId', { query: true });
  input.done();
  return storeId;
}

/** grams | priceId + quantity | quantity (servings) */
export function portionQuery(query: Body): Body {
  const input = new Input(query);
  const out = {
    grams: input.number('grams', { query: true, min: 1, max: 200000 }),
    priceId: input.int('priceId', { query: true }),
    quantity: input.number('quantity', { query: true, min: 0.1, max: 100 }),
  };
  input.done();
  return compact(out);
}

/** One meal item: productId + grams, productId + quantity, or priceId + quantity. */
export function mealItem(i: Input): Body {
  return compact({
    productId: i.int('productId'),
    grams: i.number('grams', { min: 1, max: 200000 }),
    priceId: i.int('priceId'),
    quantity: i.number('quantity', { min: 0.1, max: 100 }),
  });
}

export function bodyProfile(b: Input): Body {
  return {
    weightKg: b.number('weightKg', { required: true, min: 25, max: 300 }),
    heightCm: b.number('heightCm', { required: true, min: 100, max: 250 }),
    age: b.int('age', { required: true, min: 18, max: 100 }),
    gender: b.oneOf('gender', GENDERS, { required: true }),
    activityLevel: b.oneOf('activityLevel', Object.keys(ACTIVITY_FACTOR), { required: true }),
    goal: b.oneOf('goal', GOALS, { required: true }),
  };
}

/** POST /nutrition/targets */
export function targets(body: unknown): Body {
  const input = new Input(body);
  const out = bodyProfile(input);
  input.done();
  return out;
}

/** The `category` field as [stored life stage, category sent]; ADULT / KID are stored as NONE. */
function category(input: Input, required = false): [string, string | null] {
  const value = input.oneOf('category', CALC_CATEGORIES, { required });
  if (value === null) return ['NONE', null];
  return [value === 'ADULT' || value === 'KID' ? 'NONE' : value, value];
}

/** Adds the age / gender / life stage / BMI problems (skipping fields that already failed). */
function checkPerson(input: Input, age: number | null, gender: string | null, lifeStage: string | null, weightKg: number | null, heightCm: number | null): void {
  const failed = input.errors().map((e) => e.field);
  const known = <T>(field: string, v: T): T | null => (failed.includes(field) ? null : v);
  input.failAll(personProblems(known('age', age), known('gender', gender), lifeStage, known('weightKg', weightKg), known('heightCm', heightCm)));
}

/** POST /nutrition/protein-calculator */
export function proteinCalculator(body: unknown): Body {
  const input = new Input(body);
  const [lifeStage, requestedCategory] = category(input, true);
  const expectant = lifeStage === 'PREGNANT' || lifeStage === 'LACTATING';
  let gender = input.oneOf('gender', CALC_GENDERS, { required: !expectant });
  const age = input.int('age', { required: true, min: 1, max: 120 });
  const weightKg = input.number('weightKg', { required: true, min: 2, max: 400 });
  const heightCm = input.number('heightCm', { required: true, min: 30, max: 260 });
  if (expectant && gender === null && !input.has('gender')) gender = 'FEMALE';
  checkPerson(input, age, gender, lifeStage, weightKg, heightCm);
  input.done();
  return { lifeStage, requestedCategory, gender, age, weightKg, heightCm };
}

function checkBirthDate(input: Input, dob: string | null): void {
  if (dob === null) return;
  if (!isDay(dob)) {
    input.fail('dateOfBirth', 'is not a valid date');
    return;
  }
  const today = todayIst();
  if (dob > today) input.fail('dateOfBirth', 'cannot be in the future');
  else if (dob < `${parseInt(today.slice(0, 4), 10) - 120}${today.slice(4)}`) input.fail('dateOfBirth', 'is more than 120 years ago');
}

/** dateOfBirth, or age turned into an estimated birth date; {} when neither was sent. */
function birthDateOrAge(input: Input, required: boolean, clearable: boolean): Body {
  const dobSent = input.sent('dateOfBirth');
  const ageSent = input.sent('age');
  if (input.has('dateOfBirth') && input.has('age')) {
    input.fail('age', 'cannot be sent together with dateOfBirth', 'CONFLICTING_FIELDS');
    return {};
  }
  if (input.has('age')) {
    const age = input.int('age', { min: 1, max: 120 });
    return age === null ? {} : { dateOfBirth: birthDateForAge(age), dobEstimated: 1 };
  }
  if (input.has('dateOfBirth')) {
    const dob = input.string('dateOfBirth', { pattern: DAY, patternMessage: 'must be YYYY-MM-DD' });
    checkBirthDate(input, dob);
    return dob === null ? {} : { dateOfBirth: dob, dobEstimated: 0 };
  }
  if (required) input.fail('age', 'is required (or send dateOfBirth)', 'REQUIRED');
  else if (dobSent || ageSent) {
    if (clearable) return { dateOfBirth: null, dobEstimated: 0 };
    input.fail('age', 'cannot be cleared', 'REQUIRED');
  }
  return {};
}

/** A family member: all required fields on create; on update only the fields sent. */
export function familyMember(body: unknown, partial: boolean): Body {
  const input = new Input(body);
  const out: Body = {};
  const req = !partial;
  const read: Record<string, () => unknown> = {
    name: () => input.string('name', { required: req, notEmpty: true, max: 100 }),
    relation: () => input.oneOf('relation', RELATIONS, { required: req }),
    gender: () => input.oneOf('gender', GENDERS, { required: req }),
    weightKg: () => input.number('weightKg', { required: req, min: 2, max: 400 }),
    heightCm: () => input.number('heightCm', { required: req, min: 30, max: 260 }),
    activityLevel: () => input.oneOf('activityLevel', Object.keys(ACTIVITY_FACTOR)),
    fitnessGoal: () => input.oneOf('fitnessGoal', [...GOALS, 'HEALTHY_GROWTH']),
    foodPreference: () => input.oneOf('foodPreference', DIETS),
    proteinGoalOverride: () => input.number('proteinGoalOverride', { min: 0, max: 500 }),
  };
  for (const [field, fn] of Object.entries(read)) {
    if (partial && !input.sent(field)) continue;
    if (partial && !input.has(field) && MEMBER_REQUIRED.includes(field)) {
      input.fail(field, 'cannot be cleared', 'REQUIRED');
      continue;
    }
    out[field] = fn();
  }
  if (!partial || input.sent('category')) out.lifeStage = category(input)[0];
  const dob = birthDateOrAge(input, !partial, false);
  for (const [k, v] of Object.entries(dob)) if (!(k in out)) out[k] = v;
  input.done();
  if (partial && !Object.keys(out).length) throw ApiError.badRequest('No fields to update');
  return out;
}

/** PUT /nutrition/admin/family-packs */
export function familyPacks(body: unknown): Body[] {
  const input = new Input(body);
  const packs = input.list('packs', { required: true, max: 20, each: (p) => (p && typeof p === 'object' ? null : 'each value must be an object') });
  const out: Body[] = [];
  (packs ?? []).forEach((p, i) => {
    const n = new Input(p, `packs.${i}.`);
    out.push(
      compact({
        productId: n.int('productId', { required: true, positive: true }),
        priceId: n.int('priceId', { positive: true }),
        title: n.string('title', { max: 100 }),
        subtitle: n.string('subtitle', { max: 150 }),
        imagePath: n.string('imagePath', { max: 500 }),
        badge: n.string('badge', { max: 30 }),
        tags: n.list('tags', { max: 4, each: (t) => (typeof t === 'string' && [...t].length <= 40 ? null : 'each value must be text up to 40 characters') }),
        active: n.bool('active'),
      }),
    );
    input.merge(n);
  });
  input.done();
  return out;
}

/** PUT /nutrition/me/family/goal { proteinGoal } (null clears the manual goal). */
export function familyGoal(body: unknown): { proteinGoal: number | null } {
  const input = new Input(body);
  if (!input.sent('proteinGoal')) input.fail('proteinGoal', 'is required (send null to clear the goal)', 'REQUIRED');
  const goal = input.number('proteinGoal', { min: 0, max: 2000 });
  input.done();
  return { proteinGoal: goal };
}

/** POST /nutrition/meals/calculate */
export function calculateMeal(body: unknown): { items: Body[]; profile: Body | null } {
  const input = new Input(body);
  const items = input.list('items', { required: true, min: 1, max: 50, each: (item) => (item && typeof item === 'object' ? null : 'each value must be an object') });
  const parsed: Body[] = [];
  (items ?? []).forEach((item, i) => {
    const nested = new Input(item, `items.${i}.`);
    parsed.push(mealItem(nested));
    input.merge(nested);
  });
  const profile = input.has('profile') ? input.object('profile', bodyProfile) : null;
  input.done();
  return { items: parsed, profile };
}

function page(input: Input, defaultLimit: number, max: number) {
  return {
    page: input.int('page', { query: true, min: 1, default: 1 }) ?? 1,
    limit: input.int('limit', { query: true, min: 1, max, default: defaultLimit }) ?? defaultLimit,
  };
}

/** GET /nutrition/foods */
export function listFoods(query: Body): Body {
  const input = new Input(query);
  const out = {
    categoryId: input.int('categoryId', { query: true }),
    subCategoryId: input.int('subCategoryId', { query: true }),
    storeId: input.int('storeId', { query: true }),
    labels: input.list('labels', { query: true, each: (l) => (LABELS.includes(l as string) ? null : `each value must be one of: ${LABELS.join(', ')}`) }) ?? [],
    diet: input.oneOf('diet', DIETS),
    goal: input.oneOf('goal', GOALS),
    sort: input.oneOf('sort', FOOD_SORTS),
    minProtein: input.number('minProtein', { query: true }),
    maxCalories: input.number('maxCalories', { query: true }),
    ...page(input, 20, 100),
  };
  input.done();
  return out;
}

export function dataQuality(query: Body): Body {
  const input = new Input(query);
  const out = { code: input.oneOf('code', ['CALORIES_MISMATCH', 'MACROS_EXCEED_WEIGHT', 'NO_MACROS', 'IMPLAUSIBLE_FOR_DRY_FOOD']), ...page(input, 50, 100) };
  input.done();
  return out;
}

export function worklist(query: Body): Body {
  const input = new Input(query);
  const out = {
    status: input.oneOf('status', WORKLIST_STATUSES),
    form: input.oneOf('form', WORKLIST_FORMS),
    micronutrients: input.oneOf('micronutrients', ['MISSING', 'PRESENT']),
    categoryId: input.int('categoryId', { query: true }),
    q: input.string('q', { max: 100 }),
    ...page(input, 25, 100),
  };
  input.done();
  return out;
}

export function reviews(query: Body): Body {
  const input = new Input(query);
  const out = {
    review: input.oneOf('review', ['PENDING', 'APPROVED', 'REJECTED', 'ALL'], { default: 'PENDING' }),
    source: input.oneOf('source', Object.keys(REVIEW_SOURCE_GROUPS)),
    categoryId: input.int('categoryId', { query: true }),
    q: input.string('q', { max: 100 }),
    ...page(input, 25, 100),
  };
  input.done();
  return out;
}

export function lookup(body: unknown): Body {
  const input = new Input(body);
  const out = {
    barcode: input.string('barcode', { pattern: BARCODE, patternMessage: 'must be 8-14 digits' }),
    name: input.string('name', { max: 255 }),
    categoryId: input.int('categoryId', { query: true }),
    subCategoryId: input.int('subCategoryId', { query: true }),
    productForm: input.oneOf('productForm', PRODUCT_FORMS),
  };
  input.done();
  return out;
}

export function estimateRecipe(body: unknown): Body {
  const input = new Input(body);
  const out = {
    ingredients: input.string('ingredients', { required: true, max: 1000 }),
    name: input.string('name', { max: 255 }),
    categoryId: input.int('categoryId', { query: true }),
    subCategoryId: input.int('subCategoryId', { query: true }),
  };
  input.done();
  return out;
}

export function autoFill(body: unknown): Body {
  const input = new Input(body);
  const out = {
    barcode: input.string('barcode', { pattern: BARCODE, patternMessage: 'must be 8-14 digits' }),
    product: input.has('product') ? input.object('product', productBasics) : null,
    sourceRecordId: input.int('sourceRecordId'),
    force: input.bool('force'),
  };
  input.done();
  return out;
}

export function startBatch(body: unknown): Body {
  const input = new Input(body);
  const out = { limit: input.int('limit', { min: 1, max: 5000 }), retryAfterDays: input.int('retryAfterDays', { min: 0, max: 365 }) };
  input.done();
  return out;
}

export interface ComboItemInput {
  productId: number | null;
  priceId: number | null;
  grams: number | null;
  quantity: number;
}

export function comboItems(input: Input): ComboItemInput[] {
  const items = input.list('items', { required: true, min: 1, max: 100, each: (item) => (item && typeof item === 'object' ? null : 'each value must be an object') });
  const parsed: ComboItemInput[] = [];
  (items ?? []).forEach((item, i) => {
    const n = new Input(item, `items.${i}.`);
    parsed.push({
      productId: n.int('productId', { required: true }),
      priceId: n.int('priceId'),
      grams: n.number('grams', { positive: true, max: 100000 }),
      quantity: n.number('quantity', { positive: true, max: 1000 }) ?? 1.0,
    });
    input.merge(n);
  });
  return parsed;
}

export function saveCombo(body: unknown): { items: ComboItemInput[]; days: number | null; people: number | null } {
  const input = new Input(body);
  const out = { items: comboItems(input), days: input.int('days', { min: 1, max: 366 }), people: input.int('people', { min: 1, max: 20 }) };
  input.done();
  return out;
}

export function previewCombo(body: unknown): ComboItemInput[] {
  const input = new Input(body);
  const items = comboItems(input);
  input.done();
  return items;
}

export function comboProductSearch(query: Body): { search: string; limit: number; ready: boolean } {
  const input = new Input(query);
  const out = {
    search: input.string('search', { required: true, min: 2, max: 100 }) as string,
    limit: input.int('limit', { query: true, min: 1, max: 30, default: 15 }) ?? 15,
    ready: query.ready === 'true' || query.ready === true,
  };
  input.done();
  return out;
}

/** POST / PATCH recipes (`partial` for PATCH). */
export function recipe(body: unknown, partial: boolean): Body {
  const input = new Input(body);
  const strings = (maxLength: number) => (s: unknown) =>
    typeof s === 'string' && [...s].length <= maxLength ? null : `each value must be a string of at most ${maxLength} characters`;
  const out: Body = {};
  const fields: Record<string, () => unknown> = {
    name: () => input.string('name', { required: !partial, notEmpty: true, max: 200 }),
    imagePath: () => input.string('imagePath', { max: 1000 }),
    imageCredit: () => input.string('imageCredit', { max: 300 }),
    cookMinutes: () => input.int('cookMinutes', { required: !partial, min: 1, max: 1440 }),
    servings: () => input.int('servings', { min: 1, max: 100 }),
    description: () => input.string('description', { max: 2000 }),
    ingredients: () => input.list('ingredients', { max: 60, each: strings(300) }),
    steps: () => input.list('steps', { max: 60, each: strings(1000) }),
    productIds: () =>
      input.list('productIds', { required: !partial, max: 50, unique: true, each: (id) => (Number.isInteger(id) ? null : 'each value must be an integer number') }),
    isActive: () => input.bool('isActive'),
  };
  for (const [field, readField] of Object.entries(fields)) {
    if (input.has(field) || !partial) {
      const value = readField();
      if (input.has(field)) out[field] = value;
    }
  }
  input.done();
  return out;
}

export function listRecipes(query: Body): Body {
  const input = new Input(query);
  const out = { q: input.string('q', { max: 100 }), productId: input.int('productId', { query: true }), ...page(input, 20, 100) };
  input.done();
  return out;
}

export function productRecipes(query: Body): number {
  const input = new Input(query);
  const limit = input.int('limit', { query: true, min: 1, max: 50, default: 20 }) ?? 20;
  input.done();
  return limit;
}

function day(input: Input, key: string): string | null {
  const value = input.string(key, { pattern: DAY, patternMessage: 'must be YYYY-MM-DD' });
  if (value !== null && !isDay(value)) {
    input.fail(key, 'is not a valid date', 'INVALID_FORMAT');
    return null;
  }
  return value;
}

export function dayQuery(query: Body): string | null {
  const input = new Input(query);
  const date = day(input, 'date');
  input.done();
  return date;
}

/** POST /nutrition/me/logs */
export function createFoodLog(body: unknown): Body {
  const input = new Input(body);
  const out = { ...mealItem(input), ...compact({ date: day(input, 'date'), meal: input.oneOf('meal', MEALS), memberId: input.int('memberId', { positive: true }) }) };
  input.done();
  return out;
}

/** PATCH /nutrition/me/logs/:id */
export function updateFoodLog(body: unknown): Body {
  const input = new Input(body);
  const out = compact({
    meal: input.oneOf('meal', MEALS),
    grams: input.number('grams', { min: 1, max: 10000 }),
    quantity: input.number('quantity', { min: 0.1, max: 100 }),
  });
  input.done();
  return out;
}

export function trends(query: Body): { days: number; endDate: string | null } {
  const input = new Input(query);
  const out = { days: input.oneOf('days', [7, 14, 30, 90], { query: true, default: 7 }) ?? 7, endDate: day(input, 'endDate') };
  input.done();
  return out;
}

export function recommendations(query: Body): { date: string | null; meal: string | null; storeId: number | null; limit: number } {
  const input = new Input(query);
  const out = {
    date: day(input, 'date'),
    meal: input.oneOf('meal', MEALS),
    storeId: input.int('storeId', { query: true }),
    limit: input.int('limit', { query: true, min: 1, max: 20, default: 10 }) ?? 10,
  };
  input.done();
  return out;
}

/** PUT /nutrition/me/profile: every field optional; null clears it. */
export function userProfile(body: unknown): Body {
  const input = new Input(body);
  const out: Body = {};
  if (input.sent('category')) out.lifeStage = category(input)[0];
  const read: Record<string, () => unknown> = {
    weightKg: () => input.number('weightKg', { min: 2, max: 400 }),
    heightCm: () => input.number('heightCm', { min: 30, max: 260 }),
    gender: () => input.oneOf('gender', GENDERS),
    activityLevel: () => input.oneOf('activityLevel', Object.keys(ACTIVITY_FACTOR)),
    fitnessGoal: () => input.oneOf('fitnessGoal', GOALS),
    foodPreference: () => input.oneOf('foodPreference', DIETS),
  };
  for (const [field, fn] of Object.entries(read)) if (input.sent(field)) out[field] = input.has(field) ? fn() : null;
  const dob = birthDateOrAge(input, false, true);
  for (const [k, v] of Object.entries(dob)) if (!(k in out)) out[k] = v;
  input.done();
  return out;
}

export function reviewNote(body: unknown, required: boolean): string | null {
  const input = new Input(body);
  const note = input.string('note', { required, notEmpty: required, max: 1000 });
  input.done();
  return note;
}

export function shopProducts(query: Body): Body {
  const input = new Input(query);
  const out = {
    categoryId: input.int('categoryId', { query: true }),
    subCategoryId: input.int('subCategoryId', { query: true }),
    search: input.string('search', { max: 100 }),
    filter: input.oneOf('filter', SHOP_FILTERS, { default: 'ALL' }) ?? 'ALL',
    sort: input.oneOf('sort', SHOP_SORTS, { default: 'relevance' }) ?? 'relevance',
    userId: input.int('userId', { query: true }),
    ...page(input, 20, 50),
  };
  input.done();
  return out;
}

export function shopProduct(query: Body): Body {
  const input = new Input(query);
  const out = {
    lat: input.number('lat', { query: true, min: -90, max: 90 }),
    lng: input.number('lng', { query: true, min: -180, max: 180 }),
    userId: input.int('userId', { query: true }),
  };
  input.done();
  return out;
}

export { _addDays as addDays };
