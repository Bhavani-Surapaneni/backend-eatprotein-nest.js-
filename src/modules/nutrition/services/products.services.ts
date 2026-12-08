import { Injectable } from '@nestjs/common';
import { Row } from '../../../common/database/db.service';
import { ApiError } from '../core/api-error';
import { iso, isNumber, localeCompare, sortStrings, unique } from '../core/js';
import { NutritionDb } from '../core/nutrition-db';
import { TokenUser, NutritionAuth } from '../core/nutrition-auth.service';
import * as Additives from '../engine/additives';
import { explainScoreChange } from '../engine/advice';
import { comboNutrition, ComboPart } from '../engine/combo';
import * as HealthScore from '../engine/health-score';
import { energySplit, packGrams, per100g, proteinDensity, proteinScore, scaleMacros, sumMacros } from '../engine/nutrition-engine';
import { hint, hintDefaults, itemGrams, kitDuration, kitPackGrams, productKit, withProductForm } from '../engine/store-kit';
import { allowedDiets, coverage, daily, scaleFacts, sumFacts } from '../engine/targets-diet-portion';
import { flatten, provenanceAfterEdit, sameValue } from '../sources/identity-merge';
import { analyze, CatalogService, customerFood, customerReport, Food, healthInput, healthOf } from './catalog.service';
import {
  CLEARED_REVIEW,
  isVerifiedProfile,
  Profile,
  profileLabelValues,
  ProfilesRepo,
  provenanceOf,
  ShopPrice,
  ShopProduct,
  ShopRepo,
  SourceLinksRepo,
} from './repositories';

/* ───────────── ScoreHistory (Libraries/Nutrition/ScoreHistory.php) ───────────── */

export function historyFromRow(r: Row, withInputs = false): Record<string, any> {
  const out: Record<string, any> = {
    id: Number(r.id),
    productId: Number(r.product_id),
    scoreVersion: r.score_version,
    score: parseInt(r.score, 10),
    grade: r.grade,
    nutriScore: r.nutri_score,
    novaGroup: NutritionDb.int(r.nova_group),
    updatedBy: r.updated_by,
    reason: r.reason,
    confidence: r.confidence,
    dataCompleteness: NutritionDb.int(r.data_completeness),
    foodCategory: r.food_category,
    breakdown: NutritionDb.decode(r.breakdown),
    createdAt: NutritionDb.iso(r.created_at),
  };
  if (withInputs) out.inputs = NutritionDb.decode(r.inputs);
  return out;
}

/** History newest first, each entry with why it differs from the one before. */
export function withChanges(newestFirst: Array<Record<string, any>>): Array<Record<string, any>> {
  return newestFirst.map((entry, i) => {
    const previous = newestFirst[i + 1] ?? null;
    return { ...entry, change: previous ? explainScoreChange(previous as any, entry as any) : null };
  });
}

@Injectable()
export class ScoreHistoryService {
  constructor(private readonly db: NutritionDb) {}

  /** The row to save and the health report it came from (reason: EDIT / AUTO_FILL / RESCORE / COMBO). */
  entry(profile: Profile, reason: string, updatedBy: string | null) {
    const inputs = healthInput(profile);
    const health = HealthScore.report(inputs);
    const fieldProvenance = provenanceOf(profile);
    const row: Row = {
      product_id: profile.productId,
      score_version: HealthScore.SCORE_VERSION,
      score: health.breakdown.score,
      grade: health.grade,
      nutri_score: health.nutriScore?.grade ?? null,
      nova_group: health.nova?.group ?? null,
      updated_by: updatedBy,
      reason,
      confidence: health.confidence.level,
      data_completeness: health.dataCompleteness,
      food_category: health.foodCategory?.code ?? null,
      inputs: NutritionDb.json({ ...inputs, fieldProvenance: Object.keys(fieldProvenance).length ? fieldProvenance : {} }),
      breakdown: NutritionDb.json(health.breakdown),
      created_at: NutritionDb.now(),
    };
    return { row, health };
  }

  async record(profile: Profile, reason: string, updatedBy: string | null): Promise<Record<string, any>> {
    const { row, health } = this.entry(profile, reason, updatedBy);
    await this.db.insert('nutrition_score_history', row);
    return health;
  }

  /** Latest history row per product. */
  async latest(): Promise<Map<number, { scoreVersion: string; score: number; grade: string }>> {
    const rows = await this.db.rows(
      `SELECT h.product_id, h.score_version, h.score, h.grade FROM nutrition_score_history h
       JOIN (SELECT product_id, MAX(id) AS id FROM nutrition_score_history GROUP BY product_id) last ON last.id = h.id`,
    );
    const out = new Map<number, { scoreVersion: string; score: number; grade: string }>();
    for (const r of rows) out.set(Number(r.product_id), { scoreVersion: r.score_version, score: parseInt(r.score, 10), grade: r.grade });
    return out;
  }
}

/* ───────────── Combos (Libraries/Nutrition/Combos.php) ───────────── */

interface ComboItem {
  productId: number;
  priceId: number | null;
  grams: number | null;
  quantity: number;
}

/** Same values whatever the key order. */
function canonical(value: unknown): string {
  const sort = (v: any): any => {
    if (!v || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(sort);
    const keys = Object.keys(v);
    if (keys.length === 0) return [];
    return Object.fromEntries(keys.sort().map((k) => [k, sort(v[k])]));
  };
  return JSON.stringify(sort(value) ?? null);
}

function differs(existing: Record<string, any>, values: Record<string, any>): boolean {
  for (const [key, after] of Object.entries(values)) {
    const before = existing[key] ?? null;
    if (isNumber(before) && isNumber(after)) {
      if (Math.abs(before - after) > 1e-6) return true;
      continue;
    }
    if (Array.isArray(before) && before.length === 0 && after === null) continue;
    if (canonical(before) !== canonical(after)) return true;
  }
  return false;
}

@Injectable()
export class CombosService {
  constructor(
    private readonly db: NutritionDb,
    private readonly shop: ShopRepo,
    private readonly profiles: ProfilesRepo,
    private readonly catalog: CatalogService,
    private readonly history: ScoreHistoryService,
  ) {}

  private async combo(productId: number) {
    const row = await this.db.row('SELECT * FROM nutrition_combo WHERE product_id = ?', [productId]);
    if (!row) return null;
    const items = (await this.db.rows('SELECT * FROM nutrition_combo_item WHERE combo_id = ? ORDER BY sort_order, id', [productId])).map((i) => ({
      productId: Number(i.product_id),
      priceId: NutritionDb.int(i.price_id),
      grams: NutritionDb.num(i.grams),
      quantity: Number(i.quantity),
    }));
    return {
      productId: Number(row.product_id),
      days: NutritionDb.int(row.days),
      people: NutritionDb.int(row.people),
      problem: row.problem,
      updatedAt: NutritionDb.iso(row.updated_at),
      items,
    };
  }

  private async pricesByProduct(ids: number[]): Promise<Map<number, ShopPrice[]>> {
    const out = new Map<number, ShopPrice[]>();
    for (const price of await this.shop.prices(ids)) out.set(price.productId, [...(out.get(price.productId) ?? []), price]);
    return out;
  }

  /** Grams of one pack: its weight, or count × serving size; counted packs without a serving get the usual kit weight (estimated). */
  private packWeight(product: ShopProduct, profile: Profile | null, price: ShopPrice): { grams: number | null; estimated: boolean } {
    const kit = profile ? productKit(product.name, product.description, profile) : null;
    const grams = profile ? kitPackGrams(kit, price.quantity, price.measure, profile.servingGrams) : packGrams(price.quantity, price.measure);
    if (grams !== null || kit) return { grams, estimated: false };
    const usual = itemGrams(`${product.name} ${price.label}`);
    return { grams: usual, estimated: usual !== null };
  }

  /** Each pack size once ("500g" = "500 g"), lightest first. */
  private packsOf(product: ShopProduct, prices: ShopPrice[], profile: Profile | null) {
    const unique = new Map<string, ShopPrice>();
    for (const price of prices) unique.set(price.label.toLowerCase().replace(/\s+/g, ''), price);
    return [...unique.values()]
      .map((price) => ({ priceId: price.id, label: price.label, ...this.packWeight(product, profile, price) }))
      .map((p, i) => ({ p, i }))
      .sort((a, b) => (a.p.grams ?? Infinity) - (b.p.grams ?? Infinity) || a.i - b.i)
      .map(({ p }) => p);
  }

  /** Products to add to a combo, with packs and nutrition status. */
  async searchProducts(q: { search: string; limit: number; ready: boolean }) {
    const products = await this.shop.searchProducts(q.search.trim(), q.ready ? 300 : q.limit);
    const ids = products.map((p) => p.id);
    const profiles = new Map((await this.profiles.all(ids)).map((p) => [p.productId, p]));
    const combos = new Set(
      ids.length ? (await this.db.rows(`SELECT product_id FROM nutrition_combo WHERE product_id IN ${NutritionDb.in(ids)}`, ids)).map((r) => Number(r.product_id)) : [],
    );
    const prices = await this.pricesByProduct(ids);
    const all = products.map((product) => {
      const profile = profiles.get(product.id) ?? null;
      const missing = profile ? healthOf(profile).missingFacts : [];
      const verified = !!profile && isVerifiedProfile(profile);
      return {
        id: product.id,
        name: product.name,
        imagePath: product.imagePath,
        hasNutrition: !!profile,
        verified,
        missing,
        ready: verified && !missing.length,
        servingGrams: profile?.servingGrams ?? null,
        per100g: profile ? per100g(profile as any) : null,
        isCombo: combos.has(product.id),
        packs: this.packsOf(product, prices.get(product.id) ?? [], profile),
      };
    });
    const items = q.ready ? all.filter((p) => p.ready).slice(0, q.limit) : all;
    return { items, hidden: q.ready ? all.filter((p) => !p.ready).length : 0 };
  }

  /** The combo's contents and its nutrition worked out from them. */
  async get(productId: number) {
    const product = await this.shop.findProduct(productId);
    if (!product) throw ApiError.notFound(`Product ${productId} is not on this platform yet; save the product first`);
    const combo = await this.combo(productId);
    const profile = await this.profiles.find(productId);
    const fromName = kitDuration(product.name);
    const calculation = combo ? await this.calculate(combo.items) : null;
    if (calculation) {
      const ids = calculation.items.map((i) => i.productId);
      const products = await this.shop.products(ids);
      const profiles = new Map((await this.profiles.all(ids)).map((p) => [p.productId, p]));
      const prices = await this.pricesByProduct(ids);
      for (const row of calculation.items as Array<Record<string, any>>) {
        const item = products.get(row.productId);
        row.packs = item ? this.packsOf(item, prices.get(item.id) ?? [], profiles.get(item.id) ?? null) : [];
      }
    }
    return {
      productId,
      name: product.name,
      combo: combo ? { days: combo.days, people: combo.people, problem: combo.problem, updatedAt: combo.updatedAt } : null,
      fromName,
      ...(calculation ?? { items: [], problems: [], nutrition: null }),
      saved: profile
        ? { source: profile.source, verified: isVerifiedProfile(profile), reviewStatus: profile.reviewStatus, updatedAt: profile.updatedAt }
        : null,
    };
  }

  /** Nutrition of a list of items, without saving (live preview). */
  async calculate(items: ComboItem[]) {
    const resolved = await this.resolve(items);
    if (resolved.problems.length || !resolved.parts.length) return { items: resolved.rows, problems: resolved.problems, nutrition: null };
    const result = comboNutrition(resolved.parts);
    const verified = resolved.parts.every((p) => isVerifiedProfile(p.profile));
    const health = healthOf({ ...result.values, nutriScoreDeclared: null, fruitVegLegumePct: null, source: 'COMBO_CONTENTS', isVerified: verified } as any);
    return {
      items: resolved.rows,
      problems: resolved.problems,
      nutrition: {
        total: { ...result.values, micronutrients: result.values.micronutrients ?? [] },
        per100g: per100g(result.values as any),
        items: result.items,
        assumedZero: result.assumedZero,
        unknown: result.unknown,
        partial: result.partial,
        verified,
        health,
      },
    };
  }

  /** Replaces the combo's contents and recalculates its nutrition. */
  async save(productId: number, dto: { items: ComboItem[]; days: number | null; people: number | null }, user: TokenUser) {
    if (!(await this.shop.findProduct(productId))) throw ApiError.notFound(`Product ${productId} not found`);
    await this.assertNoCycle(productId, dto.items.map((i) => i.productId));
    await this.db.transaction(async () => {
      const now = NutritionDb.now();
      if (await this.db.row('SELECT product_id FROM nutrition_combo WHERE product_id = ?', [productId])) {
        await this.db.exec('UPDATE nutrition_combo SET days = ?, people = ?, updated_by = ?, updated_at = ? WHERE product_id = ?', [
          dto.days,
          dto.people,
          user.sub,
          now,
          productId,
        ]);
      } else {
        await this.db.insert('nutrition_combo', { product_id: productId, days: dto.days, people: dto.people, updated_by: user.sub, created_at: now, updated_at: now });
      }
      await this.db.exec('DELETE FROM nutrition_combo_item WHERE combo_id = ?', [productId]);
      for (const [sortOrder, item] of dto.items.entries()) {
        await this.db.insert('nutrition_combo_item', {
          combo_id: productId,
          product_id: item.productId,
          price_id: item.priceId,
          grams: item.priceId === null ? item.grams : null,
          quantity: item.quantity,
          sort_order: sortOrder,
        });
      }
    });
    await this.recalculate(productId, user.sub);
    return this.get(productId);
  }

  /** Stops building the product's nutrition from contents (last values stay, editable by hand). */
  async remove(productId: number): Promise<void> {
    await this.db.exec('DELETE FROM nutrition_combo WHERE product_id = ?', [productId]);
  }

  async isCombo(productId: number): Promise<boolean> {
    return !!(await this.db.row('SELECT 1 AS yes FROM nutrition_combo WHERE product_id = ?', [productId]));
  }

  async comboIds(): Promise<number[]> {
    return (await this.db.rows('SELECT product_id FROM nutrition_combo')).map((r) => Number(r.product_id));
  }

  /** Recalculates every combo holding the product, after its nutrition changed. */
  async recalculateContaining(productId: number, userId: string | null, path: number[] = []): Promise<void> {
    for (const r of await this.db.rows('SELECT DISTINCT combo_id FROM nutrition_combo_item WHERE product_id = ?', [productId])) {
      await this.recalculate(Number(r.combo_id), userId, path);
    }
  }

  /** Sums the combo's items into its profile (or records why it can't). */
  async recalculate(comboId: number, userId: string | null, path: number[] = []): Promise<void> {
    if (path.includes(comboId)) return;
    const combo = await this.combo(comboId);
    if (!combo) return;
    const resolved = await this.resolve(combo.items);
    const problems = [...resolved.problems];
    if (!resolved.parts.length && !problems.length) problems.push('Add at least one product');
    if (problems.length) {
      await this.db.exec('UPDATE nutrition_combo SET problem = ? WHERE product_id = ?', [problems.join('; '), comboId]);
      return;
    }
    const values = comboNutrition(resolved.parts).values;
    const verified = resolved.parts.every((p) => isVerifiedProfile(p.profile));
    const existing = await this.profiles.find(comboId);
    if (!existing || existing.source !== 'COMBO_CONTENTS' || differs(existing, values)) {
      const data = {
        ...values,
        nutriScoreDeclared: null,
        fruitVegLegumePct: null,
        source: 'COMBO_CONTENTS',
        isVerified: verified,
        verifiedAt: verified ? iso(Math.floor(Date.now() / 1000)) : null,
        sourceRecordId: null,
        matchConfidence: null,
        provenance: null,
        needsReview: false,
        updatedBy: userId,
        ...CLEARED_REVIEW,
      };
      const profile = await this.profiles.upsert(comboId, data);
      await this.history.record(profile, 'COMBO', userId);
    } else if (existing.isVerified !== verified) {
      await this.profiles.update(comboId, { isVerified: verified, verifiedAt: verified ? iso(Math.floor(Date.now() / 1000)) : null });
    }
    await this.db.exec('UPDATE nutrition_combo SET problem = NULL WHERE product_id = ?', [comboId]);
    this.catalog.invalidate();
    await this.recalculateContaining(comboId, userId, [...path, comboId]);
  }

  /** Each item's product, nutrition and grams in one pack. */
  private async resolve(items: ComboItem[]) {
    const ids = unique(items.map((i) => i.productId));
    const priceIds = items.map((i) => i.priceId ?? null).filter((id): id is number => id !== null);
    const products = await this.shop.products(ids);
    const profiles = new Map((await this.profiles.all(ids)).map((p) => [p.productId, p]));
    const prices = await this.shop.pricesById(priceIds);
    const rows: Array<Record<string, any>> = [];
    const parts: Array<ComboPart & { profile: Profile }> = [];
    const problems: string[] = [];
    for (const item of items) {
      const product = products.get(item.productId) ?? null;
      const profile = profiles.get(item.productId) ?? null;
      const priceId = item.priceId ?? null;
      const price = priceId === null ? null : prices.get(priceId) ?? null;
      const row: Record<string, any> = {
        productId: item.productId,
        name: product?.name ?? null,
        priceId,
        packLabel: price?.label ?? null,
        grams: item.grams ?? null,
        quantity: item.quantity,
        totalGrams: null,
        estimated: false,
        hasNutrition: !!profile,
        verified: !!profile && isVerifiedProfile(profile),
      };
      if (!product) {
        rows.push(row);
        problems.push(`Product ${item.productId} is not on this platform (or was deleted)`);
        continue;
      }
      if (priceId !== null && (price?.productId ?? null) !== product.id) {
        rows.push(row);
        problems.push(`Pack ${priceId} is not a pack of ${product.name}: pick it again`);
        continue;
      }
      const weight = price ? this.packWeight(product, profile, price) : null;
      const unit = weight?.grams ? weight.grams : item.grams ?? profile?.servingGrams ?? null;
      row.estimated = !!weight?.estimated;
      row.totalGrams = unit === null ? null : Math.round(unit * item.quantity * 10) / 10;
      rows.push(row);
      if (!profile) problems.push(`${product.name} has no nutrition yet: add it on that product first`);
      else if (row.totalGrams === null || row.totalGrams <= 0) {
        problems.push(
          price
            ? `Weight of ${product.name} "${price.label}" is unknown: enter grams instead, or set its serving size`
            : `Enter the grams of ${product.name} (it has no serving size)`,
        );
      } else {
        parts.push({
          name: product.name,
          grams: row.totalGrams,
          profile,
          health: healthOf(profile),
          dietType: profile.dietType ?? (await this.catalog.get(product.id))?.dietType ?? null,
        });
      }
    }
    return { rows, parts, problems };
  }

  /** A combo cannot hold itself, directly or through another combo. */
  private async assertNoCycle(comboId: number, itemIds: number[]): Promise<void> {
    const seen = new Set<number>();
    let level = unique(itemIds);
    while (level.length) {
      if (level.includes(comboId)) throw ApiError.badRequest('A combo cannot contain itself (directly or inside another combo)');
      for (const id of level) seen.add(id);
      const rows = await this.db.rows(`SELECT DISTINCT product_id FROM nutrition_combo_item WHERE combo_id IN ${NutritionDb.in(level)}`, level);
      level = rows.map((r) => Number(r.product_id)).filter((id) => !seen.has(id));
    }
  }
}

/* ───────────── NutritionService (Libraries/Nutrition/NutritionService.php) ───────────── */

const GOAL_SORT: Record<string, string> = { MUSCLE_GAIN: 'protein', WEIGHT_LOSS: 'protein_density', MAINTENANCE: 'protein_score' };

export function paginate<T>(items: T[], page: number, limit: number) {
  return { items: items.slice((page - 1) * limit, (page - 1) * limit + limit), page, limit, total: items.length, totalPages: Math.ceil(items.length / limit) };
}

function comparator(sort: string): (a: Food, b: Food) => number {
  const by = (pick: (f: Food) => number, dir: number) => (a: Food, b: Food) => {
    const d = dir * (pick(a) - pick(b));
    return (d > 0 ? 1 : d < 0 ? -1 : 0) || localeCompare(a.name, b.name);
  };
  switch (sort) {
    case 'protein':
      return by((f) => f.per100g.protein, -1);
    case 'eatprotein_score':
      return by((f) => f.health.eatProteinScore ?? -1, -1);
    case 'protein_density':
      return by((f) => f.proteinDensity, -1);
    case 'calories_asc':
      return by((f) => f.per100g.calories, 1);
    case 'calories_desc':
      return by((f) => f.per100g.calories, -1);
    default:
      return by((f) => f.proteinScore, -1);
  }
}

/** Raw label facts for the product screen, per 100 g. */
function labelFacts(profile: Profile) {
  const factor = 100 / profile.basisGrams;
  const scale = (v: number | null) => (v === null || v === undefined ? null : Math.round(v * factor * 100) / 100);
  return {
    saturatedFat: scale(profile.saturatedFat),
    transFat: scale(profile.transFat),
    addedSugar: scale(profile.addedSugar),
    sodium: scale(profile.sodium),
    cholesterol: scale(profile.cholesterol),
    ingredients: profile.ingredients,
    brandName: profile.brandName,
    barcode: profile.barcode,
    isBeverage: profile.isBeverage,
    productForm: profile.productForm,
  };
}

/** Additives and allergens = declared + found in the ingredient text (recomputed only when changing). */
function ingredientFacts(l: Record<string, any>, existing: Profile | null) {
  const ingredients = Object.prototype.hasOwnProperty.call(l, 'ingredients') ? l.ingredients : existing?.ingredients ?? null;
  const changed = (field: string) => Object.prototype.hasOwnProperty.call(l, 'ingredients') || Object.prototype.hasOwnProperty.call(l, field);
  const declaredAdditives = ((l.additives ?? existing?.additives ?? []) as string[]).map(Additives.normalize).filter((c): c is string => c !== null);
  const declaredAllergens = (l.allergens ?? existing?.allergens ?? []) as string[];
  return {
    additives: changed('additives') ? sortStrings(unique([...declaredAdditives, ...Additives.extract(ingredients)])) : null,
    allergens: changed('allergens') ? unique([...declaredAllergens, ...Additives.detectAllergens(ingredients)]) : null,
  };
}

function labelData(l: Record<string, any> | null, existing: Profile | null): Record<string, any> {
  if (!l) return {};
  const data = { ...l };
  for (const [key, value] of Object.entries(ingredientFacts(l, existing))) if (value !== null) data[key] = value;
  return data;
}

@Injectable()
export class NutritionService {
  constructor(
    private readonly db: NutritionDb,
    private readonly shop: ShopRepo,
    private readonly profiles: ProfilesRepo,
    private readonly catalog: CatalogService,
    private readonly sourceLinks: SourceLinksRepo,
    private readonly history: ScoreHistoryService,
    private readonly combos: CombosService,
    private readonly auth: NutritionAuth,
  ) {}

  /** The product, or 404. */
  async product(productId: number): Promise<ShopProduct> {
    const product = await this.shop.findProduct(productId);
    if (!product) throw ApiError.notFound(`Product ${productId} not found`);
    return product;
  }

  /** [product, profile]; 404 when either is missing. */
  async load(productId: number): Promise<[ShopProduct, Profile]> {
    const product = await this.product(productId);
    const profile = await this.profiles.find(productId);
    if (!profile) throw ApiError.notFound(`No nutrition data for product ${productId}`);
    return [product, profile];
  }

  /** Full nutrition card with the customer-safe report; storeId adds per-pack nutrition. */
  async getProduct(productId: number, storeId: number | null) {
    const [product, profile] = await this.load(productId);
    const cached = await this.catalog.get(productId);
    const view: Record<string, any> = {
      ...analyze(profile, product, profile.dietType ?? cached?.dietType ?? null, true),
      health: customerReport(healthOf(profile), isVerifiedProfile(profile)),
      label: labelFacts(profile),
    };
    if (storeId === null) return view;
    const kit = cached?.kit ?? null;
    view.packs = (await this.shop.prices([productId], storeId)).map((price) => {
      const grams = kitPackGrams(kit, price.quantity, price.measure, profile.servingGrams);
      return {
        priceId: price.id,
        label: price.label,
        grams,
        nutrition: grams === null ? null : scaleMacros(profile as any, grams),
        facts: grams === null ? null : scaleFacts(profile, grams),
      };
    });
    return view;
  }

  /** Products without nutrition data are left out. */
  async getProducts(ids: number[]) {
    const out: Food[] = [];
    for (const id of ids) {
      const food = await this.catalog.get(id);
      if (food) out.push(customerFood(food));
    }
    return out;
  }

  async portion(productId: number, query: Record<string, any>) {
    const [product, profile] = await this.load(productId);
    const item = await this.resolveItem({ productId, ...query }, profile, product);
    return { ...item, energySplit: energySplit(item.nutrition) };
  }

  /** Admin save of a product's full label (score recorded in history). */
  async upsert(productId: number, dto: Record<string, any>, user: TokenUser) {
    if (await this.combos.isCombo(productId)) {
      throw ApiError.conflict(`Product ${productId} is a combo: its nutrition is calculated from its contents. Edit the contents instead`);
    }
    const product = await this.product(productId);
    const existing = await this.profiles.find(productId);
    const input = { ...dto };
    if (!this.auth.isReviewer(user)) input.isVerified = false;
    const l = input.label ?? null;
    const facts = Object.fromEntries(Object.entries(input).filter(([k]) => !['label', 'isVerified', 'source', 'product', 'fills', 'calculatedFields'].includes(k)));
    const data: Record<string, any> = {
      ...facts,
      ...labelData(l, existing),
      source: input.source ?? 'MANUAL',
      needsReview: false,
      updatedBy: user.sub,
      ...CLEARED_REVIEW,
    };
    if (Object.prototype.hasOwnProperty.call(input, 'isVerified')) {
      data.isVerified = input.isVerified;
      data.verifiedAt = input.isVerified ? iso(Math.floor(Date.now() / 1000)) : null;
    }
    const saved = await this.profiles.upsert(productId, data);
    const provenance = await this.savedProvenance(existing, saved, user.sub, input.fills ?? [], input.calculatedFields ?? []);
    const h = withProductForm(hint(product.categoryName, product.subCategoryName, product.name), saved);
    const profile = await this.profiles.update(productId, { provenance, ...hintDefaults(h, saved) });
    this.catalog.invalidate();
    const health = await this.history.record(profile, 'EDIT', user.sub);
    await this.combos.recalculateContaining(productId, user.sub);
    return { ...analyze(profile, product), health, label: labelFacts(profile) };
  }

  /** Where each saved value came from (unchanged keep their origin). */
  private async savedProvenance(existing: Profile | null, saved: Profile, userId: string, fills: Array<{ recordId: number; confidence: number }>, calculatedFields: string[]) {
    const record = saved.sourceRecordId ? await this.sourceLinks.findRecord(saved.sourceRecordId) : null;
    if (record && record.id !== (existing?.sourceRecordId ?? null)) {
      const barcode = record.source === 'OPEN_FOOD_FACTS' && /^\d{8,14}$/.test(record.externalId);
      await this.sourceLinks.link(saved.productId, [{ recordId: record.id, kind: barcode ? 'BARCODE' : 'ADMIN_PICK', confidence: 1 }], userId);
    }
    const fillRecords = fills.length ? await this.sourceLinks.records(fills.map((f) => f.recordId)) : [];
    if (fillRecords.length) {
      await this.sourceLinks.link(
        saved.productId,
        fillRecords.map((r) => ({ recordId: r.id, kind: 'NAME_MATCH', confidence: (fills.find((f) => f.recordId === r.id) as { confidence: number }).confidence })),
        userId,
      );
    }
    const fromRecord = record ? flatten(record.values) : {};
    const fromFills = fillRecords.map((r) => ({ r, flat: flatten(r.values) }));
    const typedSource = saved.source === (record?.source ?? null) ? 'MANUAL' : saved.source;
    return provenanceAfterEdit(
      existing ? flatten(profileLabelValues(existing)) : {},
      flatten(profileLabelValues(saved)),
      existing ? provenanceOf(existing) : {},
      (field, value) => {
        if (record && Object.prototype.hasOwnProperty.call(fromRecord, field) && sameValue(fromRecord[field], value)) return { source: record.source, recordId: record.id };
        const fill = fromFills.find((f) => Object.prototype.hasOwnProperty.call(f.flat, field) && sameValue(f.flat[field], value));
        if (fill) return { source: fill.r.source, recordId: fill.r.id };
        if (calculatedFields.includes(field)) return { source: 'CALCULATED', recordId: null };
        return { source: typedSource, recordId: null };
      },
    );
  }

  /** Raw stored values for the admin edit form (never 404s). */
  async adminProduct(productId: number) {
    const found = await this.shop.findProduct(productId);
    const product = found
      ? { id: found.id, name: found.name, description: found.description, categoryId: found.categoryId, subCategoryId: found.subCategoryId }
      : null;
    const profile = await this.profiles.find(productId);
    if (!profile) return { product, profile: null, health: null, ingredientFacts: null };
    const detectedAdditives = Additives.extract(profile.ingredients);
    const detectedAllergens = Additives.detectAllergens(profile.ingredients);
    return {
      product,
      profile,
      health: healthOf(profile),
      ingredientFacts: {
        detectedAdditives,
        extraAdditives: (profile.additives as string[]).filter((c) => !detectedAdditives.includes(c)),
        detectedAllergens,
        declaredAllergens: (profile.allergens as string[]).filter((a) => !detectedAllergens.includes(a)),
      },
    };
  }

  /**
   * Grade a label without saving it (admin form preview). Fields left on "auto" get the
   * same store-category defaults a save applies, so the preview is the grade customers see.
   */
  async previewScore(dto: Record<string, any>) {
    let l = dto.label ?? {};
    const product = dto.product ?? null;
    if (product && String(product.name ?? '').trim() !== '') {
      const subCategory = await this.shop.subCategory(product.categoryId ? (product.subCategoryId ?? null) : (product.subCategoryId ?? null));
      const categoryName = await this.shop.categoryName(product.categoryId ?? null);
      const h = withProductForm(hint(categoryName, subCategory?.name ?? null, product.name), { productForm: l.productForm ?? null, barcode: dto.barcode ?? null });
      l = { ...l, ...hintDefaults(h, { foodCategory: l.foodCategory ?? null, novaGroup: l.novaGroup ?? null, ingredients: l.ingredients ?? null, productForm: l.productForm ?? null }) };
    }
    const facts = ingredientFacts(l, null);
    return healthOf({
      basisGrams: dto.basisGrams ?? 100,
      calories: dto.calories,
      protein: dto.protein,
      carbs: dto.carbs,
      fat: dto.fat,
      fiber: dto.fiber ?? null,
      sugar: dto.sugar ?? null,
      servingGrams: dto.servingGrams ?? null,
      saturatedFat: l.saturatedFat ?? null,
      transFat: l.transFat ?? null,
      addedSugar: l.addedSugar ?? null,
      sodium: l.sodium ?? null,
      cholesterol: l.cholesterol ?? null,
      micronutrients: l.micronutrients ?? null,
      ingredients: l.ingredients ?? null,
      additives: facts.additives ?? [],
      allergens: facts.allergens ?? [],
      novaGroup: l.novaGroup ?? null,
      nutriScoreDeclared: l.nutriScoreDeclared ?? null,
      fruitVegLegumePct: l.fruitVegLegumePct ?? null,
      isBeverage: l.isBeverage ?? false,
      proteinSource: l.proteinSource ?? null,
      pdcaas: l.pdcaas ?? null,
      foodCategory: l.foodCategory ?? null,
      productForm: l.productForm ?? null,
      source: dto.source ?? null,
      isVerified: dto.isVerified ?? null,
    } as any);
  }

  /** Score changes over time, newest first (50, each with its explanation). */
  async scoreHistory(productId: number) {
    const rows = await this.db.rows('SELECT * FROM nutrition_score_history WHERE product_id = ? ORDER BY created_at DESC, id DESC LIMIT 51', [productId]);
    return withChanges(rows.map((r) => historyFromRow(r))).slice(0, 50);
  }

  /** Discover / rank foods by category, store, labels and goal. */
  async listFoods(q: Record<string, any>) {
    const inStore = q.storeId ? new Set(await this.shop.storeProductIds(q.storeId)) : null;
    const diets = q.diet ? allowedDiets(q.diet) : null;
    const labels: string[] = q.labels;
    const foods: Food[] = [];
    for (const raw of (await this.catalog.all()).values()) {
      const food = customerFood(raw);
      if (
        food.rankable &&
        (q.categoryId === null || food.categoryId === q.categoryId) &&
        (q.subCategoryId === null || food.subCategoryId === q.subCategoryId) &&
        (inStore === null || inStore.has(food.productId)) &&
        (diets === null || diets.includes(food.dietType)) &&
        labels.every((l) => food.labels.includes(l)) &&
        (q.minProtein === null || food.per100g.protein >= q.minProtein) &&
        (q.maxCalories === null || food.per100g.calories <= q.maxCalories)
      ) {
        foods.push(food);
      }
    }
    const sort = q.sort ?? (q.goal ? GOAL_SORT[q.goal] : 'protein_score');
    foods.sort(comparator(sort));
    return { ...paginate(foods, q.page, q.limit), sort };
  }

  async calculateMeal(dto: { items: Record<string, any>[]; profile: Record<string, any> | null }) {
    const resolved = [];
    for (const item of dto.items) resolved.push(await this.resolveItem(item));
    const totals = sumMacros(resolved.map((r) => r.nutrition));
    const result: Record<string, any> = {
      items: resolved,
      totals,
      totalFacts: sumFacts(resolved.map((r) => r.facts)),
      energySplit: energySplit(totals),
      proteinDensity: proteinDensity(totals),
      proteinScore: proteinScore(totals),
    };
    if (dto.profile) {
      const targets = daily(dto.profile as any);
      result.targets = targets;
      result.coverage = coverage(totals, targets as any);
    }
    return result;
  }

  /** Catalog rows whose nutrition data looks wrong. */
  async dataQuality(q: { code: string | null; page: number; limit: number }) {
    const flagged: Array<Record<string, any>> = [];
    const counts: Record<string, number> = {};
    for (const food of (await this.catalog.all()).values()) {
      for (const issue of food.quality) counts[issue.code] = (counts[issue.code] ?? 0) + 1;
      const match = q.code ? food.quality.some((i: { code: string }) => i.code === q.code) : food.quality.length > 0;
      if (match) flagged.push({ productId: food.productId, name: food.name, per100g: food.per100g, issues: food.quality, source: food.source });
    }
    flagged.sort((a, b) => a.productId - b.productId);
    return { counts: Object.keys(counts).length ? counts : [], ...paginate(flagged, q.page, q.limit) };
  }

  /** A meal item (grams of a product, N packs or N servings) → macros and full facts. */
  async resolveItem(item: Record<string, any>, knownProfile: Profile | null = null, knownProduct: ShopProduct | null = null) {
    const quantity = item.quantity ?? 1;
    if (item.priceId !== undefined && item.priceId !== null) {
      const price = await this.shop.findPrice(item.priceId);
      if (!price || (item.productId !== undefined && item.productId !== null && price.productId !== item.productId)) {
        throw ApiError.notFound(`Pack ${item.priceId} not found`);
      }
      const [product, profile] = knownProfile && knownProduct ? [knownProduct, knownProfile] : await this.load(price.productId);
      const kit = (await this.catalog.get(product.id))?.kit ?? null;
      const perPack = kitPackGrams(kit, price.quantity, price.measure, profile.servingGrams);
      if (perPack === null) {
        throw ApiError.unprocessable(
          kit?.kind === 'TOTALS'
            ? `Kit ${product.id} has whole-kit totals but no weight; enter the kit weight to log it`
            : `Weight of pack "${price.label}" is unknown; set servingGrams for product ${product.id}`,
        );
      }
      const grams = perPack * quantity;
      return {
        productId: product.id,
        name: product.name,
        priceId: price.id,
        label: price.label,
        quantity,
        grams,
        nutrition: scaleMacros(profile as any, grams),
        facts: scaleFacts(profile, grams),
      };
    }
    if (item.productId === undefined || item.productId === null || ((item.grams === undefined || item.grams === null) && (item.quantity === undefined || item.quantity === null))) {
      throw ApiError.badRequest('Each item needs productId + grams, productId + quantity (servings), or priceId');
    }
    const [product, profile] = knownProfile && knownProduct ? [knownProduct, knownProfile] : await this.load(item.productId);
    let grams = item.grams ?? null;
    if (grams === null) {
      if (!profile.servingGrams) throw ApiError.unprocessable(`Serving size unknown for product ${product.id}; send grams instead`);
      grams = profile.servingGrams * quantity;
    }
    return {
      productId: product.id,
      name: product.name,
      quantity,
      grams,
      nutrition: scaleMacros(profile as any, grams),
      facts: scaleFacts(profile, grams),
    };
  }
}
