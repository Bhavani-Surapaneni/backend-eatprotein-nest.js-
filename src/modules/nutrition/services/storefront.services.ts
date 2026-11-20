import { Injectable } from '@nestjs/common';
import { ApiError } from '../core/api-error';
import { localeCompare, roundTo, unique } from '../core/js';
import { NutritionDb } from '../core/nutrition-db';
import { benefitsFor } from '../engine/advice';
import * as HealthScore from '../engine/health-score';
import { energySplit, packGrams, per100g } from '../engine/nutrition-engine';
import { kitAmount, KitBasis, kitDuration, kitPackGrams, productKit } from '../engine/store-kit';
import { scaleFacts } from '../engine/targets-diet-portion';
import { CatalogService, healthOf } from './catalog.service';
import { paginate } from './products.services';
import { isVerifiedProfile, likeEscape, Profile, ProfilesRepo, ShopPrice, ShopProduct, ShopRepo } from './repositories';

/* ───────────── Recipes (Libraries/Nutrition/Recipes.php) ───────────── */

const RECIPE_COLUMNS: Record<string, string> = {
  name: 'name',
  imagePath: 'image_path',
  imageCredit: 'image_credit',
  cookMinutes: 'cook_minutes',
  servings: 'servings',
  description: 'description',
  ingredients: 'ingredients',
  steps: 'steps',
  isActive: 'is_active',
};

const intOf = (v: unknown) => Math.trunc(Number(v ?? 0)) || 0;

function recipeFromRow(r: Record<string, any>) {
  return {
    id: intOf(r.id),
    name: r.name,
    imagePath: r.image_path,
    imageCredit: r.image_credit,
    cookMinutes: intOf(r.cook_minutes),
    servings: NutritionDb.int(r.servings),
    description: r.description,
    ingredients: NutritionDb.decode(r.ingredients) ?? [],
    steps: NutritionDb.decode(r.steps) ?? [],
    isActive: !!Number(r.is_active),
    updatedBy: r.updated_by,
    createdAt: NutritionDb.iso(r.created_at),
    updatedAt: NutritionDb.iso(r.updated_at),
    deletedAt: NutritionDb.iso(r.deleted_at),
  };
}

const recipeCard = (r: Record<string, any>) => ({
  id: intOf(r.id),
  name: r.name,
  imagePath: r.image_path,
  cookMinutes: intOf(r.cook_minutes),
  servings: NutritionDb.int(r.servings),
});

function recipeToRow(data: Record<string, any>): Record<string, any> {
  const row: Record<string, any> = {};
  for (const [field, value] of Object.entries(data)) {
    if (!RECIPE_COLUMNS[field]) continue;
    let v = value;
    if (field === 'ingredients' || field === 'steps') v = NutritionDb.json(Object.values(v ?? []));
    if (field === 'isActive') v = v ? 1 : 0;
    row[RECIPE_COLUMNS[field]] = v;
  }
  return row;
}

@Injectable()
export class RecipesService {
  constructor(
    private readonly db: NutritionDb,
    private readonly shop: ShopRepo,
  ) {}

  async forProduct(productId: number, limit: number) {
    const from = `FROM nutrition_recipe_product rp JOIN nutrition_recipe r ON r.id = rp.recipe_id
      WHERE rp.product_id = ? AND r.deleted_at IS NULL AND r.is_active = 1`;
    const rows = await this.db.rows(`SELECT r.* ${from} ORDER BY rp.sort_order, r.name LIMIT ?`, [productId, limit]);
    const total = intOf((await this.db.row(`SELECT COUNT(*) AS n ${from}`, [productId]))?.n);
    return { items: rows.map(recipeCard), total };
  }

  async get(id: number) {
    const row = await this.db.row('SELECT * FROM nutrition_recipe WHERE id = ? AND deleted_at IS NULL AND is_active = 1', [id]);
    if (!row) throw ApiError.notFound(`Recipe ${id} not found`);
    return recipeFromRow(row);
  }

  async list(q: { q: string | null; productId: number | null; page: number; limit: number }) {
    let where = 'r.deleted_at IS NULL';
    const binds: unknown[] = [];
    if (q.q) {
      where += " AND r.name LIKE ? ESCAPE '!'";
      binds.push(`%${likeEscape(q.q)}%`);
    }
    if (q.productId) {
      where += ' AND EXISTS (SELECT 1 FROM nutrition_recipe_product rp WHERE rp.recipe_id = r.id AND rp.product_id = ?)';
      binds.push(q.productId);
    }
    const total = intOf((await this.db.row(`SELECT COUNT(*) AS n FROM nutrition_recipe r WHERE ${where}`, binds))?.n);
    const rows = await this.db.rows(`SELECT r.* FROM nutrition_recipe r WHERE ${where} ORDER BY r.updated_at DESC, r.id DESC LIMIT ? OFFSET ?`, [
      ...binds,
      q.limit,
      (q.page - 1) * q.limit,
    ]);
    const ids = rows.map((r) => intOf(r.id));
    const links = ids.length
      ? await this.db.rows(`SELECT recipe_id, product_id FROM nutrition_recipe_product WHERE recipe_id IN ${NutritionDb.in(ids)} ORDER BY sort_order`, ids)
      : [];
    const names = await this.shop.products(unique(links.map((l) => intOf(l.product_id))));
    const byRecipe = new Map<number, Array<{ id: number; name: string | null }>>();
    for (const l of links) {
      const list = byRecipe.get(intOf(l.recipe_id)) ?? [];
      list.push({ id: intOf(l.product_id), name: names.get(intOf(l.product_id))?.name ?? null });
      byRecipe.set(intOf(l.recipe_id), list);
    }
    return {
      items: rows.map((r) => ({ ...recipeFromRow(r), products: byRecipe.get(intOf(r.id)) ?? [] })),
      page: q.page,
      limit: q.limit,
      total,
      totalPages: Math.ceil(total / q.limit),
    };
  }

  private async linkProducts(recipeId: number, productIds: number[]): Promise<void> {
    await this.db.exec('DELETE FROM nutrition_recipe_product WHERE recipe_id = ?', [recipeId]);
    for (const [sortOrder, productId] of productIds.entries()) {
      await this.db.insert('nutrition_recipe_product', { recipe_id: recipeId, product_id: productId, sort_order: sortOrder });
    }
  }

  async create(dto: Record<string, any>, user: { sub: string }) {
    await this.assertProducts(dto.productIds);
    const now = NutritionDb.now();
    const id = await this.db.transaction(async () => {
      const id = await this.db.insert(
        'nutrition_recipe',
        union(recipeToRow(dto), { ingredients: '[]', steps: '[]', is_active: 1, updated_by: user.sub, created_at: now, updated_at: now }),
      );
      await this.linkProducts(id, dto.productIds);
      return id;
    });
    return recipeFromRow((await this.db.row('SELECT * FROM nutrition_recipe WHERE id = ?', [id])) as Record<string, any>);
  }

  async update(id: number, dto: Record<string, any>, user: { sub: string }) {
    await this.findForAdmin(id);
    if (dto.productIds !== undefined && dto.productIds !== null) await this.assertProducts(dto.productIds);
    await this.db.transaction(async () => {
      await this.db.db.knex('nutrition_recipe').where('id', id).update({ ...recipeToRow(dto), updated_by: user.sub, updated_at: NutritionDb.now() });
      if (dto.productIds !== undefined && dto.productIds !== null) await this.linkProducts(id, dto.productIds);
    });
    return recipeFromRow((await this.db.row('SELECT * FROM nutrition_recipe WHERE id = ?', [id])) as Record<string, any>);
  }

  async remove(id: number, user: { sub: string }): Promise<void> {
    await this.findForAdmin(id);
    const now = NutritionDb.now();
    await this.db.exec('UPDATE nutrition_recipe SET deleted_at = ?, is_active = 0, updated_by = ?, updated_at = ? WHERE id = ?', [now, user.sub, now, id]);
  }

  private async findForAdmin(id: number) {
    const row = await this.db.row('SELECT * FROM nutrition_recipe WHERE id = ? AND deleted_at IS NULL', [id]);
    if (!row) throw ApiError.notFound(`Recipe ${id} not found`);
    return row;
  }

  private async assertProducts(productIds: number[]): Promise<void> {
    if (!productIds?.length) throw ApiError.badRequest('Link the recipe to at least one product');
    const found = await this.shop.products(productIds);
    const missing = productIds.filter((id) => !found.has(id));
    if (missing.length) throw ApiError.badRequest(`Products not on this platform: ${missing.join(', ')}`);
  }
}

/** PHP `$a + $b`. */
function union(a: Record<string, any>, b: Record<string, any>): Record<string, any> {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) if (!(k in out)) out[k] = v;
  return out;
}

/* ───────────── Storefront (Libraries/Nutrition/Storefront.php) ───────────── */

export const FILTERS = ['ALL', 'HIGH_PROTEIN', 'LOW_GI', 'ORGANIC', 'GLUTEN_FREE'];
export const SORTS = ['relevance', 'price_asc', 'price_desc', 'protein', 'eatprotein_score'];
export const ATTRIBUTES = ['ORGANIC', 'GLUTEN_FREE', 'LOW_GI', 'UNPOLISHED', 'NO_ADDITIVES', 'NATURAL', 'FARM_FRESH', 'VEGAN'];
const ORGANIC_NAME = /\borganic\b/i;
const RECIPE_PREVIEW = 3;
const NEW_DAYS = 30;
const KIT_NOT_RATED = 'Kits with dishes we cannot weigh are not rated; the values are for the whole kit';
const LOCAL_SCRIPT = /[ఀ-౿]/u;
const BRACKETED = /\s*\(([^()]*)\)\s*$/u;
const NO_DETAILS = { localName: null as string | null, qualityTags: [] as unknown[], attributes: [] as string[], badge: null as string | null };
type Details = typeof NO_DETAILS;

/** "Toor Dal (కందిపప్పు)" → { name: "Toor Dal", localName: "కందిపప్పు" }. */
export function splitLocalName(fullName: string, storedLocalName: string | null = null): { name: string; localName: string | null } {
  const name = fullName.replace(/\s+/gu, ' ').trim();
  const m = BRACKETED.exec(name);
  const local = m && LOCAL_SCRIPT.test(m[1]) ? m : null;
  const stored = storedLocalName === null ? '' : storedLocalName.trim();
  return {
    name: local ? name.slice(0, local.index).trim() : name,
    localName: stored !== '' ? stored : local ? local[1].trim() : null,
  };
}

/** Selling price, the higher reference price shown struck out, and the discount. */
export function packPricing(row: { offerPrice: number; price: number; mrp: number }) {
  const selling = row.offerPrice > 0 ? row.offerPrice : row.price;
  const original = row.mrp > selling ? row.mrp : row.price > selling ? row.price : null;
  return { price: selling, mrp: original, discountPct: original ? Math.round(((original - selling) * 100) / original) : 0 };
}

const per100Fact = (value: number | null, basisGrams: number, dp: number) => (value === null ? null : roundTo((value * 100) / basisGrams, dp));

function kitFacts(profile: Record<string, any>, kit: KitBasis, share = 1) {
  const facts: Record<string, any> = scaleFacts(profile, kitAmount(kit, profile) * share);
  if (kit.kind !== 'WEIGHED') facts.grams = null;
  return facts;
}

function toPack(row: ShopPrice, servingGrams: number | null, profile: Record<string, any> | null, kit: KitBasis | null) {
  const grams = kitPackGrams(kit, row.quantity, row.measure, servingGrams);
  const wholeKit = kit?.kind === 'TOTALS' && packGrams(row.quantity, row.measure) === null;
  let nutrition: Record<string, any> | null = null;
  if (profile && grams !== null) nutrition = scaleFacts(profile, grams);
  else if (profile && kit && wholeKit) nutrition = kitFacts(profile, kit);
  return { priceId: row.id, label: row.label, quantity: row.quantity, measure: row.measure, grams, nutrition, ...packPricing(row) };
}

const spaceship = (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0);

function toPacks(rows: ShopPrice[], servingGrams: number | null, profile: Record<string, any> | null, kit: KitBasis | null) {
  return rows
    .map((row) => toPack(row, servingGrams, profile, kit))
    .sort((a, b) => spaceship(a.grams ?? Infinity, b.grams ?? Infinity) || spaceship(a.price, b.price));
}

type Cart = Map<number, { cartId: number; cartQuantity: number }>;
type Pack = ReturnType<typeof toPack> & { cartId: number | null; cartQuantity: number };

const withCart = (packs: ReturnType<typeof toPacks>, cart: Cart): Pack[] => packs.map((pack) => ({ ...pack, ...(cart.get(pack.priceId) ?? { cartId: null, cartQuantity: 0 }) }));
const cartQuantity = (packs: Pack[]) => packs.reduce((sum, p) => sum + p.cartQuantity, 0);

function perDay(profile: Record<string, any>, name: string, kit: KitBasis | null, combo: { days: number | null; people: number | null } | null) {
  const fromName = kitDuration(name);
  const comboDays = combo?.days ?? fromName?.days ?? null;
  const duration = comboDays ? { days: comboDays, people: combo?.people ?? fromName?.people ?? 1 } : null;
  if (!duration || !kit) return null;
  const { days, people } = duration;
  return { days, people, total: kitFacts(profile, kit, 1 / days), perPerson: kitFacts(profile, kit, 1 / days / people) };
}

function matches(card: Record<string, any>, filter: string): boolean {
  switch (filter) {
    case 'HIGH_PROTEIN':
      return (card.nutrition?.labels ?? []).includes('HIGH_PROTEIN');
    case 'ORGANIC':
      return card.attributes.includes('ORGANIC') || ORGANIC_NAME.test(card.name);
    case 'LOW_GI':
      return card.attributes.includes('LOW_GI');
    case 'GLUTEN_FREE':
      return card.attributes.includes('GLUTEN_FREE');
    default:
      return true;
  }
}

function comparator(sort: string): (a: Record<string, any>, b: Record<string, any>) => number {
  const by = (pick: (c: Record<string, any>) => number | null, dir: number) => (a: Record<string, any>, b: Record<string, any>) => {
    const x = pick(a);
    const y = pick(b);
    if (x === null || y === null) return x === null && y === null ? localeCompare(a.name, b.name) : x === null ? 1 : -1;
    const d = dir * (x - y);
    return (d > 0 ? 1 : d < 0 ? -1 : 0) || localeCompare(a.name, b.name);
  };
  switch (sort) {
    case 'price_asc':
      return by((c) => c.pack?.price ?? null, 1);
    case 'price_desc':
      return by((c) => c.pack?.price ?? null, -1);
    case 'protein':
      return by((c) => c.nutrition?.per100g?.protein ?? null, -1);
    case 'eatprotein_score':
      return by((c) => c.nutrition?.health?.eatProteinScore ?? null, -1);
    default:
      return (a, b) => Number(b.inStock) - Number(a.inStock) || localeCompare(a.name, b.name);
  }
}

function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

/** The nutrition-aware shop: product cards and product pages per store. */
@Injectable()
export class StorefrontService {
  constructor(
    private readonly db: NutritionDb,
    private readonly shop: ShopRepo,
    private readonly profiles: ProfilesRepo,
    private readonly catalog: CatalogService,
    private readonly recipes: RecipesService,
  ) {}

  private async shopDetails(ids: number[]): Promise<Map<number, Details>> {
    const out = new Map<number, Details>();
    if (!ids.length) return out;
    for (const r of await this.db.rows(`SELECT * FROM nutrition_product_shop WHERE product_id IN ${NutritionDb.in(ids)}`, ids)) {
      out.set(intOf(r.product_id), {
        localName: r.local_name,
        qualityTags: NutritionDb.decode(r.quality_tags) ?? [],
        attributes: NutritionDb.decode(r.attributes) ?? [],
        badge: r.badge,
      });
    }
    return out;
  }

  private async images(ids: number[]): Promise<Map<number, string[]>> {
    const out = new Map<number, string[]>();
    if (!ids.length) return out;
    for (const r of await this.db.rows(`SELECT product_id, image_path FROM product_image WHERE product_id IN ${NutritionDb.in(ids)} ORDER BY id`, ids)) {
      if (String(r.image_path ?? '').trim() !== '') out.set(intOf(r.product_id), [...(out.get(intOf(r.product_id)) ?? []), r.image_path]);
    }
    return out;
  }

  private async store(storeId: number) {
    const store = await this.shop.store(storeId);
    if (!store) throw ApiError.notFound(`Store ${storeId} not found`);
    return store;
  }

  private async listings(storeId: number, q: Record<string, any>): Promise<Map<number, { inStock: boolean; isNew: boolean }>> {
    let sql = `SELECT sp.product_id, MAX(sp.stock_availability = 'YES') AS in_stock, MIN(sp.created_at) AS listed_at
      FROM store_product sp JOIN product_nutrition p ON p.id = sp.product_id
      WHERE sp.store_id = ? AND sp.status = 'YES' AND sp.product_availability = 'YES' AND p.status = 'ACTIVE'
      AND EXISTS (SELECT 1 FROM product_price pp WHERE pp.product_id = p.id AND pp.store_id = sp.store_id AND pp.status = 'YES')`;
    const binds: unknown[] = [storeId];
    if (q.categoryId !== null) {
      sql += ' AND p.category_id = ?';
      binds.push(q.categoryId);
    }
    if (q.subCategoryId !== null) {
      sql += ' AND p.subcategory_id = ?';
      binds.push(q.subCategoryId);
    }
    const search = q.search === null ? '' : String(q.search).trim();
    if (search !== '') {
      sql += " AND (p.product_name LIKE ? ESCAPE '!' OR EXISTS (SELECT 1 FROM nutrition_product_shop s WHERE s.product_id = p.id AND s.local_name LIKE ? ESCAPE '!'))";
      const like = `%${likeEscape(search)}%`;
      binds.push(like, like);
    }
    const out = new Map<number, { inStock: boolean; isNew: boolean }>();
    const now = Math.floor(Date.now() / 1000);
    for (const r of await this.db.rows(`${sql} GROUP BY sp.product_id`, binds)) {
      // created_at is a local (IST) datetime, as PHP's strtotime read it.
      const listedAt = r.listed_at ? Math.floor(new Date(String(r.listed_at).replace(' ', 'T')).getTime() / 1000) : NaN;
      out.set(intOf(r.product_id), { inStock: !!Number(r.in_stock), isNew: !Number.isNaN(listedAt) && listedAt >= now - NEW_DAYS * 86400 });
    }
    return out;
  }

  private async cart(userId: number | null, storeId: number, productIds: number[]): Promise<Cart> {
    const out: Cart = new Map();
    if (userId === null || !productIds.length) return out;
    const rows = await this.db.rows(
      `SELECT id, price_id, quantity FROM user_cart WHERE user_id = ? AND store_id = ? AND product_id IN ${NutritionDb.in(productIds)} ORDER BY id`,
      [userId, storeId, ...productIds],
    );
    for (const r of rows) {
      const priceId = intOf(r.price_id);
      const current = out.get(priceId);
      out.set(priceId, { cartId: current?.cartId ?? intOf(r.id), cartQuantity: (current?.cartQuantity ?? 0) + intOf(r.quantity) });
    }
    return out;
  }

  /** GET shop/stores/:storeId/products */
  async listProducts(storeId: number, q: Record<string, any>) {
    await this.store(storeId);
    const listings = await this.listings(storeId, q);
    const ids = [...listings.keys()];
    const products = await this.shop.products(ids);
    const prices = new Map<number, ShopPrice[]>();
    for (const p of await this.shop.prices(ids, storeId)) prices.set(p.productId, [...(prices.get(p.productId) ?? []), p]);
    const details = await this.shopDetails(ids);
    const images = await this.images(ids);
    const cart = await this.cart(q.userId, storeId, ids);
    const cards: Array<Record<string, any>> = [];
    for (const [id, listing] of listings) {
      const product = products.get(id);
      if (!product) continue;
      cards.push(await this.card(product, listing, prices.get(id) ?? [], details.get(id) ?? NO_DETAILS, images.get(id) ?? [], cart));
    }
    const filters = FILTERS.map((code) => ({ code, count: code === 'ALL' ? cards.length : cards.filter((c) => matches(c, code)).length }));
    const shown = cards.filter((c) => matches(c, q.filter)).sort(comparator(q.sort));
    const subCategory = q.subCategoryId === null ? null : await this.shop.subCategory(q.subCategoryId);
    return {
      subCategory: subCategory ? { ...subCategory, ...splitLocalName(subCategory.name) } : null,
      filters,
      filter: q.filter,
      sort: q.sort,
      ...paginate(shown, q.page, q.limit),
    };
  }

  private async card(product: ShopProduct, listing: { inStock: boolean; isNew: boolean }, prices: ShopPrice[], details: Details, images: string[], cart: Cart) {
    const food = await this.catalog.get(product.id);
    const names = splitLocalName(product.name, details.localName);
    const profile = food ? { ...food.per100g, basisGrams: 100 } : null;
    const kit = food?.kit ?? null;
    const packs = withCart(toPacks(prices, food?.servingGrams ?? null, profile, kit), cart);
    const totalsOnly = kit?.kind === 'TOTALS';
    const perKit = profile && kit ? kitFacts(profile, kit) : null;
    const pending = HealthScore.PENDING_VERIFICATION;
    return {
      productId: product.id,
      name: names.name,
      localName: names.localName,
      imagePath: product.imagePath ?? images[0] ?? null,
      badge: details.badge,
      isNew: listing.isNew,
      attributes: details.attributes,
      inStock: listing.inStock,
      pack: packs[0] ?? null,
      packCount: packs.length,
      cartQuantity: cartQuantity(packs),
      nutrition: food
        ? {
            per100g: totalsOnly ? null : food.per100g,
            perKit: perKit ? { grams: perKit.grams, calories: perKit.calories, protein: perKit.protein, carbs: perKit.carbs, fat: perKit.fat } : null,
            labels: totalsOnly ? [] : food.labels,
            health:
              food.verified && !totalsOnly
                ? {
                    verified: true,
                    eatProteinScore: food.health.eatProteinScore,
                    grade: food.health.grade,
                    color: food.health.color,
                    label: food.health.label,
                    verdict: food.health.verdict,
                    nutriScore: food.health.nutriScore,
                  }
                : { verified: false, eatProteinScore: null, grade: pending.grade, color: pending.color, label: pending.label, verdict: pending.verdict, nutriScore: null },
          }
        : null,
    };
  }

  /** GET shop/stores/:storeId/products/:productId */
  async getProduct(storeId: number, productId: number, q: { userId: number | null; lat: number | null; lng: number | null }) {
    const store = await this.store(storeId);
    const listing = await this.db.row(
      `SELECT MAX(sp.stock_availability = 'YES') AS in_stock FROM store_product sp JOIN product_nutrition p ON p.id = sp.product_id
       WHERE sp.store_id = ? AND sp.product_id = ? AND sp.status = 'YES' AND p.status = 'ACTIVE' GROUP BY sp.product_id`,
      [storeId, productId],
    );
    if (!listing) throw ApiError.notFound(`Product ${productId} is not sold in this store`);
    const product = (await this.shop.findProduct(productId)) as ShopProduct;
    const details = (await this.shopDetails([productId])).get(productId) ?? NO_DETAILS;
    const images = (await this.images([productId])).get(productId) ?? [];
    const profile = await this.profiles.find(productId);
    const food = await this.catalog.get(productId);
    const recipes = await this.recipes.forProduct(productId, RECIPE_PREVIEW);
    const comboRow = await this.db.row('SELECT days, people FROM nutrition_combo WHERE product_id = ?', [productId]);
    const combo = comboRow ? { days: NutritionDb.int(comboRow.days), people: NutritionDb.int(comboRow.people) } : null;
    const kit = profile ? productKit(product.name, product.description, profile) : null;
    const nutrition = profile ? this.nutrition(profile, product, food, kit, combo) : null;
    const packs = withCart(toPacks(await this.shop.prices([productId], storeId), profile?.servingGrams ?? null, profile, kit), await this.cart(q.userId, storeId, [productId]));
    const names = splitLocalName(product.name, details.localName);
    const subCategory = product.subCategoryId ? { id: product.subCategoryId, name: product.subCategoryName } : null;
    const distance = q.lat === null || q.lng === null ? null : Math.round(distanceKm(q.lat, q.lng, store.latitude, store.longitude) * 10) / 10;
    return {
      productId: product.id,
      name: names.name,
      localName: names.localName,
      description: product.description,
      qualityTags: details.qualityTags,
      attributes: details.attributes,
      badge: details.badge,
      imagePath: product.imagePath ?? images[0] ?? null,
      images: unique([product.imagePath, ...images].filter((i): i is string => !!i)),
      category: { id: product.categoryId, name: product.categoryName },
      subCategory: subCategory ? { ...subCategory, ...splitLocalName(String(subCategory.name ?? '')) } : null,
      inStock: !!Number(listing.in_stock),
      packs,
      cartQuantity: cartQuantity(packs),
      nutrition,
      delivery: {
        storeId: store.id,
        storeName: store.name,
        deliveryTime: store.deliveryTime,
        deliveryCharge: store.deliveryCharge,
        freeDeliveryMin: store.freeDeliveryMin,
        distanceKm: distance,
      },
      recipes,
    };
  }

  private nutrition(profile: Profile, product: ShopProduct, food: Record<string, any> | null, kit: KitBasis | null, combo: { days: number | null; people: number | null } | null) {
    const report = healthOf(profile);
    const verified = isVerifiedProfile(profile);
    const totalsOnly = kit?.kind === 'TOTALS';
    const kitTotal = kit ? kitFacts(profile, kit) : null;
    const per100 = totalsOnly ? null : per100g(profile as any);
    const transFat = profile.transFat === null || profile.transFat === undefined ? null : (profile.transFat * 100) / profile.basisGrams;
    const pending = HealthScore.PENDING_VERIFICATION;
    const unrated = HealthScore.UNRATED;
    let health: Record<string, any>;
    if (totalsOnly) {
      health = {
        verified,
        notRatedReason: KIT_NOT_RATED,
        eatProteinScore: null,
        grade: unrated.grade,
        color: pending.color,
        label: unrated.label,
        advice: KIT_NOT_RATED,
        verdict: { code: unrated.verdict, label: unrated.label, summary: `${KIT_NOT_RATED}.` },
        nutriScore: null,
        scoreVersion: report.scoreVersion,
        nova: report.nova,
        missingFacts: [],
        ignoredFacts: [],
        highlights: [],
        warnings: [],
        dataCompleteness: report.dataCompleteness,
      };
    } else {
      const grade = verified
        ? {
            eatProteinScore: report.eatProteinScore,
            grade: report.grade,
            color: report.color,
            label: report.label,
            advice: report.advice,
            verdict: report.verdict,
            nutriScore: report.nutriScore,
          }
        : {
            eatProteinScore: null,
            grade: pending.grade,
            color: pending.color,
            label: pending.label,
            advice: pending.advice,
            verdict: { code: pending.verdict, label: pending.label, summary: `${pending.advice}.` },
            nutriScore: null,
          };
      health = {
        verified,
        notRatedReason: null,
        ...grade,
        scoreVersion: report.scoreVersion,
        nova: report.nova,
        missingFacts: report.missingFacts,
        ignoredFacts: report.ignoredFacts,
        highlights: report.highlights,
        warnings: report.warnings,
        dataCompleteness: report.dataCompleteness,
      };
    }
    return {
      basisGrams: 100,
      basisUnit: profile.isBeverage ? 'ml' : 'g',
      per100g: per100,
      energySplit: energySplit((per100 ?? kitTotal) as any),
      labels: totalsOnly ? [] : (food?.labels ?? []),
      servingGrams: profile.servingGrams,
      kit: kitTotal ? { grams: kitTotal.grams, total: kitTotal } : null,
      wholePack: !kit && profile.basisGrams > 100 ? { grams: profile.basisGrams, total: scaleFacts(profile, profile.basisGrams) } : null,
      perServing: kitTotal ?? (profile.servingGrams ? scaleFacts(profile, profile.servingGrams) : null),
      perDay: perDay(profile, product.name, kit, combo),
      health,
      micronutrients: totalsOnly ? [] : report.micronutrients,
      trafficLights: totalsOnly ? null : (report.trafficLights ?? null),
      label: totalsOnly
        ? {
            saturatedFat: kitTotal?.saturatedFat ?? null,
            sodium: kitTotal?.sodium ?? null,
            transFat: kitTotal?.transFat ?? null,
            addedSugar: kitTotal?.addedSugar ?? null,
            cholesterol: kitTotal?.cholesterol ?? null,
            allergens: report.allergens,
          }
        : {
            saturatedFat: report.trafficLights.saturatedFat.per100,
            sodium: profile.sodium === null || profile.sodium === undefined ? null : Math.round((profile.sodium * 100) / profile.basisGrams),
            transFat,
            addedSugar: per100Fact(profile.addedSugar ?? null, profile.basisGrams, 1),
            cholesterol: per100Fact(profile.cholesterol ?? null, profile.basisGrams, 0),
            allergens: report.allergens,
          },
      benefits: per100 ? benefitsFor(report, per100, transFat) : [],
      quality: food?.quality ?? [],
      source: profile.source,
      isVerified: profile.isVerified,
      reviewStatus: profile.reviewStatus,
      lastUpdatedAt: profile.updatedAt,
    };
  }
}

/* ───────────── FamilyPacks (Libraries/Nutrition/FamilyPacks.php) ───────────── */

@Injectable()
export class FamilyPacksService {
  constructor(
    private readonly db: NutritionDb,
    private readonly shop: ShopRepo,
  ) {}

  /** Active packs that can be bought now, for the family planner. */
  async forPlanner() {
    const rows = await this.db.rows(
      `SELECT f.*, p.product_name, p.image_path AS product_image, p.status AS product_status
       FROM nutrition_family_pack f JOIN product_nutrition p ON p.id = f.product_id
       WHERE f.active = 1 AND p.status = 'ACTIVE'
       ORDER BY f.sort_order, f.id`,
    );
    const out: Array<Record<string, any>> = [];
    for (const r of rows) {
      const price = await this.price(intOf(r.product_id), r.price_id !== null ? intOf(r.price_id) : null);
      if (!price) continue;
      out.push(present(r, price));
    }
    return out;
  }

  /** GET admin/family-packs */
  async all() {
    const rows = await this.db.rows(
      `SELECT f.*, p.product_name, p.image_path AS product_image, p.status AS product_status
       FROM nutrition_family_pack f LEFT JOIN product_nutrition p ON p.id = f.product_id
       ORDER BY f.sort_order, f.id`,
    );
    const out: Array<Record<string, any>> = [];
    for (const r of rows) {
      const price = await this.price(intOf(r.product_id), r.price_id !== null ? intOf(r.price_id) : null);
      out.push({ ...present(r, price), active: !!Number(r.active), sortOrder: intOf(r.sort_order) });
    }
    return out;
  }

  /** PUT admin/family-packs: replaces the whole list. */
  async replace(packs: Array<Record<string, any>>) {
    const ids = unique(packs.map((p) => p.productId));
    const found = await this.shop.products(ids);
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length) throw ApiError.badRequest(`Products not on this platform: ${missing.join(', ')}`);
    await this.db.transaction(async () => {
      await this.db.exec('DELETE FROM nutrition_family_pack');
      const now = NutritionDb.now();
      for (const [i, p] of packs.entries()) {
        await this.db.insert('nutrition_family_pack', {
          product_id: p.productId,
          price_id: p.priceId ?? null,
          title: p.title ?? null,
          subtitle: p.subtitle ?? null,
          image_path: p.imagePath ?? null,
          badge: p.badge ?? null,
          tags: NutritionDb.json(p.tags ?? []),
          sort_order: i,
          active: p.active !== undefined && p.active !== null ? (p.active ? 1 : 0) : 1,
          created_at: now,
          updated_at: now,
        });
      }
    });
    return this.all();
  }

  /** The cheapest live pack (or the chosen one). */
  private async price(productId: number, priceId: number | null) {
    const rows = await this.db.rows(
      `SELECT id, quantity, price, offer_price, mrp FROM product_price WHERE product_id = ? AND status = 'YES'${priceId !== null ? ' AND id = ?' : ''}`,
      priceId !== null ? [productId, priceId] : [productId],
    );
    let best: Record<string, any> | null = null;
    for (const r of rows) {
      const pricing = packPricing({ offerPrice: Number(r.offer_price) || 0, price: Number(r.price) || 0, mrp: Number(r.mrp) || 0 });
      if (pricing.price <= 0) continue;
      if (best === null || pricing.price < best.price) best = { priceId: intOf(r.id), quantity: String(r.quantity ?? '').trim(), ...pricing };
    }
    return best;
  }
}

function present(r: Record<string, any>, price: Record<string, any> | null) {
  const name = splitLocalName(String(r.product_name ?? '')).name;
  const image = String(r.image_path || (r.product_image ?? '')).trim();
  const tags = NutritionDb.decode(r.tags);
  return {
    id: intOf(r.id),
    productId: intOf(r.product_id),
    priceId: price?.priceId ?? null,
    name: r.title || name,
    subtitle: r.subtitle,
    imagePath: image === '' ? null : image,
    badge: r.badge,
    tags: tags && (!Array.isArray(tags) || tags.length) && (typeof tags !== 'object' || Object.keys(tags).length) ? tags : [],
    quantity: price?.quantity ?? null,
    price: price?.price ?? null,
    mrp: price?.mrp ?? null,
    discountPct: price?.discountPct ?? 0,
  };
}
