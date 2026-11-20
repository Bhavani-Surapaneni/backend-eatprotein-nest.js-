import { Injectable } from '@nestjs/common';
import { Row } from '../../../common/database/db.service';
import { ApiError } from '../core/api-error';
import { NutritionDb } from '../core/nutrition-db';
import { findConflicts, flatten, LabelValues, normalizeValues, SourceInput, sourceRank, wholeProvenance, COMPARED_FIELDS } from '../sources/identity-merge';

const isEmptyJson = (v: unknown) => v === null || v === undefined || (Array.isArray(v) ? v.length === 0 : typeof v === 'object' && Object.keys(v as object).length === 0);

/* ───────────── Profiles (Libraries/Nutrition/Profiles.php) ───────────── */

export const PROFILE_COLUMNS: Record<string, string> = {
  productId: 'product_id',
  basisGrams: 'basis_grams',
  calories: 'calories',
  protein: 'protein',
  carbs: 'carbs',
  fat: 'fat',
  fiber: 'fiber',
  sugar: 'sugar',
  servingGrams: 'serving_grams',
  dietType: 'diet_type',
  saturatedFat: 'saturated_fat',
  transFat: 'trans_fat',
  addedSugar: 'added_sugar',
  sodium: 'sodium',
  cholesterol: 'cholesterol',
  micronutrients: 'micronutrients',
  ingredients: 'ingredients',
  allergens: 'allergens',
  additives: 'additives',
  novaGroup: 'nova_group',
  nutriScoreDeclared: 'nutri_score_declared',
  fruitVegLegumePct: 'fruit_veg_legume_pct',
  isBeverage: 'is_beverage',
  proteinSource: 'protein_source',
  pdcaas: 'pdcaas',
  foodCategory: 'food_category',
  productForm: 'product_form',
  barcode: 'barcode',
  brandName: 'brand_name',
  sourceRecordId: 'source_record_id',
  matchConfidence: 'match_confidence',
  needsReview: 'needs_review',
  provenance: 'provenance',
  source: 'source',
  isVerified: 'is_verified',
  verifiedAt: 'verified_at',
  updatedBy: 'updated_by',
  reviewStatus: 'review_status',
  reviewNote: 'review_note',
  reviewedBy: 'reviewed_by',
  reviewedByName: 'reviewed_by_name',
  reviewedAt: 'reviewed_at',
};

const NUMBERS = ['basisGrams', 'calories', 'protein', 'carbs', 'fat', 'fiber', 'sugar', 'servingGrams', 'saturatedFat', 'transFat', 'addedSugar', 'sodium', 'cholesterol', 'fruitVegLegumePct', 'pdcaas', 'matchConfidence'];
const INTS = ['productId', 'novaGroup', 'sourceRecordId'];
const BOOLS = ['isBeverage', 'needsReview', 'isVerified'];
const JSON_FIELDS = ['micronutrients', 'provenance'];
const LISTS = ['allergens', 'additives'];
const DATES = ['verifiedAt', 'reviewedAt'];

export type Profile = Record<string, any> & { productId: number; basisGrams: number };

export const CLEARED_REVIEW = { reviewStatus: null, reviewNote: null, reviewedBy: null, reviewedByName: null, reviewedAt: null };

/** Values an admin checked against the pack, or a nutrition expert approved. */
export const isVerifiedProfile = (profile: Record<string, any>): boolean => !!profile.isVerified || profile.reviewStatus === 'APPROVED';

export function profileFromRow(row: Row | null): Profile | null {
  if (!row) return null;
  const p: Record<string, any> = { id: Number(row.id) };
  for (const [field, column] of Object.entries(PROFILE_COLUMNS)) {
    let v = row[column] ?? null;
    if (NUMBERS.includes(field)) v = NutritionDb.num(v);
    else if (INTS.includes(field)) v = NutritionDb.int(v);
    else if (BOOLS.includes(field)) v = v !== null && v !== '0' && v !== '' && v !== 0;
    else if (JSON_FIELDS.includes(field)) v = NutritionDb.decode(v);
    else if (LISTS.includes(field)) v = NutritionDb.decode(v) ?? [];
    else if (DATES.includes(field)) v = NutritionDb.iso(v);
    p[field] = v;
  }
  // An empty JSON object is the same as none ({} and [] alike).
  if (p.micronutrients && isEmptyJson(p.micronutrients)) p.micronutrients = [];
  if (p.provenance && isEmptyJson(p.provenance)) p.provenance = [];
  p.createdAt = NutritionDb.iso(row.created_at);
  p.updatedAt = NutritionDb.iso(row.updated_at);
  return p as Profile;
}

export function profileToRow(data: Record<string, any>): Row {
  const row: Row = {};
  for (const [field, raw] of Object.entries(data)) {
    const column = PROFILE_COLUMNS[field];
    if (!column) continue;
    let v = raw;
    if (BOOLS.includes(field)) v = v ? 1 : 0;
    else if (JSON_FIELDS.includes(field)) v = v === null || v === undefined ? null : NutritionDb.json(isEmptyJson(v) ? {} : v);
    else if (LISTS.includes(field)) v = NutritionDb.json(Array.isArray(v) ? v : Object.values(v ?? {}));
    else if (DATES.includes(field)) v = v === null || v === undefined ? null : NutritionDb.toDb(v);
    row[column] = v ?? null;
  }
  return row;
}

@Injectable()
export class ProfilesRepo {
  constructor(private readonly db: NutritionDb) {}

  async find(productId: number): Promise<Profile | null> {
    return profileFromRow(await this.db.row('SELECT * FROM nutrition_profile WHERE product_id = ?', [productId]));
  }

  /** Every profile, or those of the given products. */
  async all(productIds: number[] | null = null): Promise<Profile[]> {
    if (productIds !== null && !productIds.length) return [];
    const rows =
      productIds === null
        ? await this.db.rows('SELECT * FROM nutrition_profile')
        : await this.db.rows(`SELECT * FROM nutrition_profile WHERE product_id IN ${NutritionDb.in(productIds)}`, productIds);
    return rows.map((r) => profileFromRow(r) as Profile);
  }

  /** Insert or update by product; returns the saved profile. */
  async upsert(productId: number, data: Record<string, any>): Promise<Profile> {
    const row = profileToRow(data);
    const now = NutritionDb.now();
    const exists = await this.db.row('SELECT id FROM nutrition_profile WHERE product_id = ?', [productId]);
    if (exists) {
      row.updated_at = now;
      await this.db.db.knex('nutrition_profile').where('product_id', productId).update(row);
    } else {
      const insert: Row = { ...row, product_id: row.product_id ?? productId, created_at: row.created_at ?? now, updated_at: row.updated_at ?? now };
      insert.allergens = insert.allergens ?? '[]';
      insert.additives = insert.additives ?? '[]';
      await this.db.insert('nutrition_profile', insert);
    }
    return (await this.find(productId)) as Profile;
  }

  async update(productId: number, data: Record<string, any>): Promise<Profile> {
    const row = profileToRow(data);
    row.updated_at = NutritionDb.now();
    await this.db.exec(
      `UPDATE nutrition_profile SET ${Object.keys(row).map((c) => `\`${c}\` = ?`).join(', ')} WHERE product_id = ?`,
      [...Object.values(row), productId],
    );
    return (await this.find(productId)) as Profile;
  }
}

/* ───────────── Shop (Libraries/Nutrition/Shop.php) ───────────── */

export interface ShopProduct {
  id: number;
  name: string;
  description: string | null;
  imagePath: string | null;
  categoryId: number;
  subCategoryId: number | null;
  categoryName: string | null;
  subCategoryName: string | null;
  isActive: boolean;
}

export interface ShopPrice {
  id: number;
  productId: number;
  storeId: number;
  label: string;
  quantity: number;
  measure: string;
  mrp: number;
  price: number;
  offerPrice: number;
  isActive: boolean;
}

const PRODUCT_SELECT = `SELECT p.id, p.product_name, p.description, p.image_path, p.category_id, p.subcategory_id, p.status,
  c.name AS category_name, s.name AS sub_category_name
  FROM product_nutrition p
  LEFT JOIN category c ON c.id = p.category_id
  LEFT JOIN sub_category s ON s.id = p.subcategory_id`;

const numericText = (v: unknown) => /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(String(v ?? ''));

function toProduct(r: Row): ShopProduct {
  const description = String(r.description ?? '').trim();
  const image = String(r.image_path ?? '').trim();
  const sub = parseInt(String(r.subcategory_id ?? '0'), 10) || 0;
  return {
    id: Number(r.id),
    name: String(r.product_name ?? '').trim(),
    description: description === '' ? null : description,
    imagePath: image === '' ? null : image,
    categoryId: parseInt(String(r.category_id ?? '0'), 10) || 0,
    subCategoryId: sub && r.sub_category_name !== null && r.sub_category_name !== undefined ? sub : null,
    categoryName: r.category_name ?? null,
    subCategoryName: r.sub_category_name ?? null,
    isActive: r.status === 'YES' || r.status === 'ACTIVE',
  };
}

function toPrice(r: Row): ShopPrice {
  const money = (v: unknown) => (numericText(v) ? Number(String(v).trim()) : 0);
  return {
    id: Number(r.id),
    productId: Number(r.product_id),
    storeId: Number(r.store_id),
    label: String(r.quantity ?? '').trim(),
    quantity: numericText(r.qty) ? Number(r.qty) : 0,
    measure: String(r.measure ?? '').trim(),
    mrp: money(r.mrp),
    price: money(r.price),
    offerPrice: money(r.offer_price),
    isActive: r.status === 'YES',
  };
}

export const likeEscape = (text: string) => text.replace(/!/g, '!!').replace(/%/g, '!%').replace(/_/g, '!_');

/** Read-only access to the legacy shop tables (live = status YES / ACTIVE). */
@Injectable()
export class ShopRepo {
  constructor(private readonly db: NutritionDb) {}

  async findProduct(id: number): Promise<ShopProduct | null> {
    const row = await this.db.row(`${PRODUCT_SELECT} WHERE p.id = ?`, [id]);
    return row ? toProduct(row) : null;
  }

  async products(ids: number[]): Promise<Map<number, ShopProduct>> {
    const out = new Map<number, ShopProduct>();
    if (!ids.length) return out;
    for (const r of await this.db.rows(`${PRODUCT_SELECT} WHERE p.id IN ${NutritionDb.in(ids)}`, ids)) {
      const p = toProduct(r);
      out.set(p.id, p);
    }
    return out;
  }

  async activeProducts(): Promise<Map<number, ShopProduct>> {
    const out = new Map<number, ShopProduct>();
    for (const r of await this.db.rows(`${PRODUCT_SELECT} WHERE p.status = 'ACTIVE' ORDER BY p.id`)) {
      const p = toProduct(r);
      out.set(p.id, p);
    }
    return out;
  }

  async searchProducts(search: string, limit: number): Promise<ShopProduct[]> {
    const binds: unknown[] = [`%${likeEscape(search)}%`];
    let byId = '';
    if (/^\d+$/.test(search)) {
      byId = ' OR p.id = ?';
      binds.push(parseInt(search, 10));
    }
    binds.push(limit);
    const rows = await this.db.rows(`${PRODUCT_SELECT} WHERE p.status = 'ACTIVE' AND (p.product_name LIKE ? ESCAPE '!'${byId}) ORDER BY p.product_name LIMIT ?`, binds);
    return rows.map(toProduct);
  }

  /** Meal tags (breakfast, lunch...) by product id. */
  async tagNames(productIds: number[]): Promise<Map<number, string[]>> {
    const out = new Map<number, string[]>();
    if (!productIds.length) return out;
    const rows = await this.db.rows(
      `SELECT DISTINCT pt.product_id, t.name FROM product_tag pt JOIN tag t ON t.id = pt.tag_id WHERE pt.product_id IN ${NutritionDb.in(productIds)}`,
      productIds,
    );
    for (const r of rows) {
      const id = Number(r.product_id);
      out.set(id, [...(out.get(id) ?? []), r.name]);
    }
    return out;
  }

  /** Stores listing each product (a popularity proxy). */
  async storeCounts(): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    for (const r of await this.db.rows("SELECT product_id, COUNT(DISTINCT store_id) AS n FROM store_product WHERE status = 'YES' GROUP BY product_id")) {
      out.set(Number(r.product_id), Number(r.n));
    }
    return out;
  }

  /** Products a store sells (available and in stock). */
  async storeProductIds(storeId: number): Promise<number[]> {
    const rows = await this.db.rows(
      "SELECT DISTINCT product_id FROM store_product WHERE store_id = ? AND status = 'YES' AND product_availability = 'YES' AND stock_availability = 'YES'",
      [storeId],
    );
    return rows.map((r) => Number(r.product_id));
  }

  async findPrice(id: number): Promise<ShopPrice | null> {
    const row = await this.db.row('SELECT * FROM product_price WHERE id = ?', [id]);
    return row ? toPrice(row) : null;
  }

  async pricesById(ids: number[]): Promise<Map<number, ShopPrice>> {
    const out = new Map<number, ShopPrice>();
    if (!ids.length) return out;
    for (const r of await this.db.rows(`SELECT * FROM product_price WHERE id IN ${NutritionDb.in(ids)}`, ids)) {
      const p = toPrice(r);
      out.set(p.id, p);
    }
    return out;
  }

  /** Live packs of products, optionally in one store, smallest quantity first. */
  async prices(productIds: number[], storeId: number | null = null): Promise<ShopPrice[]> {
    if (!productIds.length) return [];
    let sql = `SELECT * FROM product_price WHERE status = 'YES' AND product_id IN ${NutritionDb.in(productIds)}`;
    const binds: unknown[] = [...productIds];
    if (storeId !== null) {
      sql += ' AND store_id = ?';
      binds.push(storeId);
    }
    return (await this.db.rows(`${sql} ORDER BY qty, id`, binds)).map(toPrice);
  }

  async categoryName(id: number | null): Promise<string | null> {
    if (!id) return null;
    return (await this.db.row('SELECT name FROM category WHERE id = ?', [id]))?.name ?? null;
  }

  async subCategory(id: number | null): Promise<{ id: number; name: string; categoryId: number } | null> {
    if (!id) return null;
    const row = await this.db.row('SELECT id, name, category_id, status FROM sub_category WHERE id = ?', [id]);
    return row ? { id: Number(row.id), name: row.name, categoryId: Number(row.category_id) } : null;
  }

  async store(id: number) {
    const r = await this.db.row("SELECT * FROM store WHERE id = ? AND status IN ('YES', 'ACTIVE')", [id]);
    if (!r) return null;
    return {
      id: Number(r.id),
      name: r.name,
      deliveryTime: (r.delivery_time ?? '') === '' ? null : r.delivery_time,
      deliveryCharge: Number(r.delivery_charge ?? 0) || 0,
      freeDeliveryMin: Number(r.free_delivery_min ?? 0) || 0,
      latitude: Number(r.latitude ?? 0) || 0,
      longitude: Number(r.longitude ?? 0) || 0,
    };
  }

  /** A user's display name, for review records. */
  async userName(userId: string): Promise<string | null> {
    if (!/^\d+$/.test(userId)) return null;
    const r = await this.db.row('SELECT name, email, phone FROM user WHERE id = ?', [parseInt(userId, 10)]);
    if (!r) return null;
    for (const f of ['name', 'email', 'phone']) {
      const v = String(r[f] ?? '').trim();
      if (v !== '') return v;
    }
    return null;
  }
}

/* ───────────── SourceLinks (Libraries/Nutrition/SourceLinks.php) ───────────── */

const KIND_STRENGTH: Record<string, number> = { NAME_MATCH: 0, ADMIN_PICK: 1, BARCODE: 2 };

export interface SourceRecord {
  id: number;
  source: string;
  externalId: string;
  name: string;
  brand: string | null;
  dataType: string | null;
  payload: any;
  values: LabelValues;
  fetchedAt: string | null;
  updatedAt: string | null;
}

export function toSourceRecord(r: Row | null): SourceRecord | null {
  if (!r) return null;
  return {
    id: Number(r.id),
    source: r.source,
    externalId: r.external_id,
    name: r.name,
    brand: r.brand,
    dataType: r.data_type,
    payload: NutritionDb.decode(r.payload),
    values: normalizeValues(NutritionDb.decode(r.label_values)),
    fetchedAt: NutritionDb.iso(r.fetched_at),
    updatedAt: NutritionDb.iso(r.updated_at),
  };
}

export interface ProductLink {
  id: number;
  productId: number;
  sourceRecordId: number;
  kind: string;
  confidence: number;
  linkedBy: string;
  createdAt: string | null;
  sourceRecord: SourceRecord;
}

/** A stored profile as per-100 g label values, comparable with source records. */
export function profileLabelValues(p: Profile): LabelValues {
  const factor = 100 / p.basisGrams;
  const scale = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.round(v * factor * 100) / 100);
  const micros: Record<string, number> = {};
  for (const [c, v] of Object.entries(p.micronutrients && !Array.isArray(p.micronutrients) ? p.micronutrients : {})) micros[c] = scale(v as number) as number;
  return {
    basisGrams: 100,
    calories: scale(p.calories),
    protein: scale(p.protein),
    carbs: scale(p.carbs),
    fat: scale(p.fat),
    fiber: scale(p.fiber),
    sugar: scale(p.sugar),
    servingGrams: p.servingGrams,
    label: {
      saturatedFat: scale(p.saturatedFat),
      transFat: scale(p.transFat),
      addedSugar: scale(p.addedSugar),
      sodium: scale(p.sodium),
      cholesterol: scale(p.cholesterol),
      micronutrients: micros,
      ingredients: p.ingredients,
      allergens: p.allergens,
      additives: p.additives,
      novaGroup: p.novaGroup,
      nutriScoreDeclared: p.nutriScoreDeclared,
      isBeverage: p.isBeverage,
      proteinSource: p.proteinSource,
      foodCategory: p.foodCategory,
    },
    brandName: p.brandName,
    barcode: p.barcode,
  };
}

/** Field origins; profiles saved before provenance was tracked have one source for everything. */
export function provenanceOf(profile: Profile): Record<string, any> {
  if (profile.provenance && !isEmptyJson(profile.provenance)) return profile.provenance;
  const from = { source: profile.source, recordId: profile.sourceRecordId };
  return wholeProvenance(flatten(profileLabelValues(profile)), from);
}

/** Distinct sources behind a product's values, most used first. */
export function sourcesOf(profile: Profile): string[] {
  const counts = new Map<string, number>();
  for (const p of Object.values(provenanceOf(profile))) counts.set(String(p.source), (counts.get(String(p.source)) ?? 0) + 1);
  const order = [...counts.keys()];
  return order.map((s, i) => ({ s, i })).sort((a, b) => (counts.get(b.s) as number) - (counts.get(a.s) as number) || a.i - b.i).map(({ s }) => s);
}

export const toInput = (link: ProductLink): SourceInput => ({
  source: link.sourceRecord.source,
  recordId: link.sourceRecordId,
  kind: link.kind,
  confidence: link.confidence,
  values: link.sourceRecord.values,
});

@Injectable()
export class SourceLinksRepo {
  constructor(private readonly db: NutritionDb, private readonly profiles: ProfilesRepo) {}

  async findRecord(id: number): Promise<SourceRecord | null> {
    return toSourceRecord(await this.db.row('SELECT * FROM nutrition_source_record WHERE id = ?', [id]));
  }

  async findRecordBy(source: string, externalId: string): Promise<SourceRecord | null> {
    return toSourceRecord(await this.db.row('SELECT * FROM nutrition_source_record WHERE source = ? AND external_id = ?', [source, externalId]));
  }

  async records(ids: number[]): Promise<SourceRecord[]> {
    if (!ids.length) return [];
    return (await this.db.rows(`SELECT * FROM nutrition_source_record WHERE id IN ${NutritionDb.in(ids)}`, ids)).map((r) => toSourceRecord(r) as SourceRecord);
  }

  /** Insert or update by (source, externalId). */
  async upsertRecord(data: { source: string; externalId: string; name: string; brand: string | null; dataType: string | null; payload: unknown; values: LabelValues }): Promise<SourceRecord> {
    const now = NutritionDb.now();
    const values = { ...data.values, label: { ...data.values.label, micronutrients: data.values.label.micronutrients ?? {} } };
    const row: Row = {
      name: [...String(data.name)].slice(0, 500).join(''),
      brand: data.brand === null ? null : [...data.brand].slice(0, 255).join(''),
      data_type: data.dataType,
      payload: NutritionDb.json(data.payload),
      label_values: NutritionDb.json(values),
      updated_at: now,
    };
    const existing = await this.db.row('SELECT id FROM nutrition_source_record WHERE source = ? AND external_id = ?', [data.source, data.externalId]);
    if (existing) {
      await this.db.db.knex('nutrition_source_record').where('id', existing.id).update(row);
      return (await this.findRecord(Number(existing.id))) as SourceRecord;
    }
    const id = await this.db.insert('nutrition_source_record', {
      ...row,
      source: data.source,
      external_id: [...data.externalId].slice(0, 191).join(''),
      fetched_at: now,
    });
    return (await this.findRecord(id)) as SourceRecord;
  }

  private async links(productId: number | null = null): Promise<ProductLink[]> {
    const sql = `SELECT l.id AS link_id, l.product_id, l.source_record_id, l.kind, l.confidence, l.linked_by, l.created_at AS linked_at, r.*
      FROM nutrition_source_link l JOIN nutrition_source_record r ON r.id = l.source_record_id`;
    const rows = productId === null ? await this.db.rows(sql) : await this.db.rows(`${sql} WHERE l.product_id = ? ORDER BY l.id`, [productId]);
    return rows.map((r) => ({
      id: Number(r.link_id),
      productId: Number(r.product_id),
      sourceRecordId: Number(r.source_record_id),
      kind: r.kind,
      confidence: Number(r.confidence),
      linkedBy: r.linked_by,
      createdAt: NutritionDb.iso(r.linked_at),
      sourceRecord: toSourceRecord(r) as SourceRecord,
    }));
  }

  productLinks(productId: number): Promise<ProductLink[]> {
    return this.links(productId);
  }

  /** Adds links; an existing link only ever gets stronger (name match → admin pick → barcode). */
  async link(productId: number, links: Array<{ recordId: number; kind: string; confidence: number }>, userId: string): Promise<void> {
    const existing: Array<Record<string, any>> = await this.db.rows('SELECT * FROM nutrition_source_link WHERE product_id = ?', [productId]);
    for (const l of links) {
      const found = existing.find((e) => Number(e.source_record_id) === l.recordId);
      if (!found) {
        await this.db.insert('nutrition_source_link', {
          product_id: productId,
          source_record_id: l.recordId,
          kind: l.kind,
          confidence: l.confidence,
          linked_by: userId,
          created_at: NutritionDb.now(),
        });
        existing.push({ source_record_id: l.recordId, kind: l.kind, confidence: l.confidence, id: null });
      } else if (found.id !== null && KIND_STRENGTH[l.kind] > KIND_STRENGTH[found.kind]) {
        await this.db.exec('UPDATE nutrition_source_link SET kind = ?, confidence = ?, linked_by = ? WHERE id = ?', [
          l.kind,
          Math.max(Number(found.confidence), l.confidence),
          userId,
          found.id,
        ]);
      }
    }
  }

  async unlink(productId: number, recordId: number): Promise<void> {
    const count = await this.db.exec('DELETE FROM nutrition_source_link WHERE product_id = ? AND source_record_id = ?', [productId, recordId]);
    if (!count) throw ApiError.notFound(`Record ${recordId} is not linked to product ${productId}`);
  }

  async inputs(productId: number): Promise<SourceInput[]> {
    return (await this.links(productId)).map(toInput);
  }

  /** The admin "Sources" panel: linked records best first, value per field with its origin, conflicts. */
  async comparison(productId: number) {
    const profile = await this.profiles.find(productId);
    const links = await this.links(productId);
    const inputs = links.map(toInput);
    const sorted = links
      .map((l, i) => ({ l, i }))
      .sort((a, b) => sourceRank(inputs[a.i]) - sourceRank(inputs[b.i]) || a.i - b.i)
      .map(({ l }) => l);
    const current = profile ? flatten(profileLabelValues(profile)) : null;
    const provenance = profile ? provenanceOf(profile) : {};
    const conflicts = current ? findConflicts(current, provenance, inputs) : [];
    const fields = Object.entries(COMPARED_FIELDS).map(([field, info]) => {
      const bySource: Record<string, unknown> = {};
      for (const l of sorted) bySource[String(l.sourceRecordId)] = flatten(l.sourceRecord.values)[field];
      return {
        field,
        name: info.name,
        unit: info.unit,
        value: current?.[field] ?? null,
        from: provenance[field] ?? null,
        bySource: Object.keys(bySource).length ? bySource : [],
        conflict: conflicts.some((c) => c.field === field),
      };
    });
    return {
      sources: sorted.map((l) => ({
        recordId: l.sourceRecordId,
        source: l.sourceRecord.source,
        kind: l.kind,
        confidence: l.confidence,
        name: l.sourceRecord.name,
        brand: l.sourceRecord.brand,
        externalId: l.sourceRecord.externalId,
        linkedAt: l.createdAt,
        fetchedAt: l.sourceRecord.fetchedAt,
      })),
      fields,
      provenance: Object.keys(provenance).length ? provenance : [],
      conflicts,
    };
  }

  /** Conflicts for every product with linked records, by product id. */
  async allConflicts(): Promise<Map<number, Array<Record<string, any>>>> {
    const byProduct = new Map<number, SourceInput[]>();
    for (const l of await this.links()) byProduct.set(l.productId, [...(byProduct.get(l.productId) ?? []), toInput(l)]);
    const result = new Map<number, Array<Record<string, any>>>();
    for (const p of await this.profiles.all([...byProduct.keys()])) {
      const conflicts = findConflicts(flatten(profileLabelValues(p)), provenanceOf(p), byProduct.get(p.productId) ?? []);
      if (conflicts.length) result.set(p.productId, conflicts);
    }
    return result;
  }
}
