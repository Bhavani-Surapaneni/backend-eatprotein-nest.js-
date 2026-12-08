import { Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../core/api-error';
import { iso, sortStrings, unique } from '../core/js';
import { NutritionDb } from '../core/nutrition-db';
import * as Additives from '../engine/additives';
import { Hint, hint as storeHint, withProductForm } from '../engine/store-kit';
import { mapFatSecret, mapOpenFoodFacts, mapUsda, parseRecipe, RecipeError, sumRecipe } from '../sources/adapters';
import { FoodDataClients } from '../sources/food-data.clients';
import { checkIdentity, COMPARED_FIELDS, deriveValues, flatten, LabelValues, mergedFields, mergeSources, NAME_SEARCH_ORDER, SourceInput } from '../sources/identity-merge';
import * as Matching from '../sources/matching';
import { Dish, DISH_SOURCE, Ifct, IFCT_SOURCE, IfctFood, IndianDishes } from '../sources/indian-sources';
import { CatalogService, healthOf } from './catalog.service';
import { WorklistService } from './admin.services';
import { CombosService, NutritionService, ScoreHistoryService } from './products.services';
import { CLEARED_REVIEW, Profile, ProfilesRepo, ShopRepo, SourceLinksRepo, SourceRecord } from './repositories';

const SOURCE_LABELS: Record<string, string> = { INDIAN_RECIPE: 'Indian recipe (IFCT 2017)', ICMR_NIN: 'ICMR-NIN (IFCT 2017)', OPEN_FOOD_FACTS: 'Open Food Facts', USDA: 'USDA', FATSECRET: 'FatSecret' };
const STEP_NAMES: Record<string, string> = { ...SOURCE_LABELS, BARCODE: 'Barcode' };
const FATSECRET_DETAILS = 3;
const SHOWN_PER_SOURCE = 2;
const SAME_FOOD = { ok: true, reasons: [] as string[] };
const ADMIN_SOURCES = ['MANUAL', 'LAB_TESTED', 'PRODUCT_LABEL', 'COMBO_CONTENTS'];
const BARCODE_CACHE_SECONDS = 30 * 24 * 3600;
const RESTAURANT = /restaurant|biryani|curry|meal|thali|tiffin|dish|cafe/i;
const SYSTEM_USER = 'auto-fill';
const MANUAL_ENTRY =
  'Not found as this exact food in the Indian recipes, IFCT 2017, USDA, Open Food Facts or FatSecret: enter the values by hand ' +
  '(from the pack label or a lab report)';
const NOT_GAPS = ['servingGrams', 'ingredients', 'novaGroup', 'nutriScoreDeclared', 'proteinSource', 'foodCategory'];

type Identity = { ok: boolean; reasons: string[] };
type IdentityProduct = { name: string; form: string | null; isDish: boolean };
export type Candidate = Record<string, any> & {
  _ref: number;
  recordId: number;
  source: string;
  name: string;
  confidence: number;
  byBarcode: boolean;
  values: LabelValues;
  identity: Identity;
};
type Hit = { kind: 'usda' | 'off' | 'fatsecret' | 'ifct' | 'recipe'; raw: Record<string, any>; mapped: Record<string, any> };
type Scored = { hit: Hit; confidence: number; identity: Identity };
type Step = { source: string; outcome: string; detail: string };

let refs = 0;

const gmDateTime = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
const nowSeconds = () => Math.floor(Date.now() / 1000);
const mbSubstr = (text: string, length: number) => [...text].slice(0, length).join('');
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** PHP `$a + $b`: keys of b that a lacks are appended. */
function union<T extends Record<string, any>>(a: Record<string, any>, b: T): T {
  const out: Record<string, any> = { ...a };
  for (const [k, v] of Object.entries(b)) if (!(k in out)) out[k] = v;
  return out as T;
}

/** Removes the internal `_ref` keys before a candidate leaves the API. */
export function clean<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clean) as T;
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value as Record<string, any>)) if (k !== '_ref') out[k] = clean(v);
  return out as T;
}

const hasMacros = (v: Record<string, any>): boolean => v.calories != null && v.protein != null && v.carbs != null && v.fat != null;

export const ownLabelMicros = (form: string | null, wholeFood: boolean): boolean => form === 'PACKAGED' || (!form && !wholeFood);

export function fillableGaps(v: LabelValues, ownLabelOnly: boolean): string[] {
  const flat = flatten(v);
  return mergedFields().filter((f) => !NOT_GAPS.includes(f) && (flat[f] ?? null) === null && !(ownLabelOnly && f.startsWith('micronutrients.')));
}

function fieldName(field: string): string {
  const code = field.replace(/micronutrients\./g, '');
  if (COMPARED_FIELDS[code]) return COMPARED_FIELDS[code].name.toLowerCase();
  return code.replace(/([A-Z])/g, ' $1').toLowerCase();
}

export function describeSteps(steps: Step[]): string {
  return steps
    .filter((s) => s.outcome !== 'SKIPPED')
    .map((s) => `${STEP_NAMES[s.source]}: ${s.outcome === 'MATCHED' ? `matched ${s.detail}` : s.detail}`)
    .join(' -> ');
}

export function sourceBonus(kind: string, countries: string[] | null, isDish: boolean, branded = false, isFresh = false, packaged = false): number {
  // A standard recipe is the dish itself; a pack has its own label.
  if (kind === 'recipe') return packaged ? -0.2 : isDish ? 0.08 : 0.03;
  // IFCT measured the Indian raw food: best for loose food, never a dish, a suggestion for a pack.
  if (kind === 'ifct') return isDish ? -0.2 : packaged ? -0.15 : isFresh ? 0.08 : 0.04;
  if (kind === 'usda') return isDish || isFresh ? 0.05 : 0;
  if (kind === 'fatsecret') return branded ? -0.1 : isFresh ? 0.02 : 0;
  const indian = (countries ?? []).includes('en:india');
  return (indian ? 0.03 : -0.2) + (isDish ? -0.05 : 0) + (isFresh ? -0.1 : 0);
}

function byConfidence(scored: Scored[]): Scored[] {
  return scored
    .map((s, i) => ({ s, i }))
    .sort((a, b) => {
      const d = b.s.confidence - a.s.confidence;
      return (d > 0 ? 1 : d < 0 ? -1 : 0) || a.s.hit.mapped.missing.length - b.s.hit.mapped.missing.length || a.i - b.i;
    })
    .map(({ s }) => s);
}

function asInput(c: Candidate): SourceInput {
  return { source: c.source, recordId: c.recordId, kind: c.byBarcode ? 'BARCODE' : 'NAME_MATCH', confidence: c.confidence, values: c.values };
}

function completeFrom(best: Candidate, fillers: Candidate[], ownLabelOnly: boolean) {
  const merged = mergeSources([{ ...asInput(best), source: 'LAB_TESTED' }, ...fillers.map(asInput)], { packaged: ownLabelOnly });
  if (!merged) throw new Error('A match always has the macros');
  const provenance: Record<string, any> = {};
  for (const [f, p] of Object.entries(merged.provenance as Record<string, any>)) {
    provenance[f] = p.recordId === best.recordId ? { source: best.source, recordId: best.recordId } : p;
  }
  return { values: merged.values as LabelValues, provenance };
}

const calculatedProvenance = (calculated: Record<string, string>) =>
  Object.fromEntries(Object.keys(calculated).map((f) => [f, { source: 'CALCULATED', recordId: null }]));

/** The merged, derived values a product would get from a match and its gap fillers. */
export function completeValues(best: Candidate, fillers: Candidate[], h: Pick<Hint, 'form' | 'wholeFood' | 'foodCategory'>) {
  const ownLabelOnly = ownLabelMicros(h.form, h.wholeFood);
  const merged = completeFrom(best, fillers, ownLabelOnly);
  const rawFood = h.wholeFood && !best.byBarcode;
  let values = merged.values;
  if (rawFood) values = { ...values, label: { ...values.label, ingredients: null, allergens: [], additives: [] } };
  const derived = deriveValues(values, { wholeFood: rawFood, form: h.form, foodCategory: h.foodCategory });
  const provenance = { ...merged.provenance, ...calculatedProvenance(derived.calculated) };
  const fills: Array<{ candidate: Candidate; fields: string[] }> = [];
  for (const candidate of fillers) {
    const fields = Object.entries(provenance)
      .filter(([, p]) => p.recordId === candidate.recordId)
      .map(([f]) => f);
    if (fields.length) fills.push({ candidate, fields });
  }
  return { values: derived.values, provenance, calculated: derived.calculated, fills, missing: fillableGaps(derived.values, ownLabelOnly) };
}

function identityOf(hit: Hit) {
  const label = hit.mapped.values.label;
  return {
    name: hit.mapped.name ?? '',
    brand: hit.kind === 'usda' || hit.kind === 'ifct' || hit.kind === 'recipe' ? null : hit.mapped.values.brandName,
    branded: hit.kind === 'off' || (hit.kind === 'fatsecret' && (hit.raw.food_type ?? null) === 'Brand'),
    ingredients: label.ingredients,
    additives: label.additives,
    novaGroup: label.novaGroup,
  };
}

function recordIdentity(record: SourceRecord) {
  const label: Record<string, any> = record.values?.label ?? {};
  return {
    name: record.name,
    brand: record.brand,
    branded: record.source === 'OPEN_FOOD_FACTS' || (record.source === 'FATSECRET' && record.dataType === 'Brand'),
    ingredients: label.ingredients ?? null,
    additives: label.additives ?? [],
    novaGroup: label.novaGroup ?? null,
  };
}

function keptCategory(existing: string | null, h: Hint): string | null {
  const juice = h.isBeverage && (h.foodCategory === 'FRUIT' || h.foodCategory === 'VEGETABLE');
  return juice && existing === 'BEVERAGE' ? null : existing;
}

function toCandidate(record: SourceRecord, confidence: number, byBarcode: boolean, identity: Identity): Candidate {
  const values = record.values;
  const missing: string[] = [];
  if (values.sugar === null) missing.push('sugar');
  if (values.label.saturatedFat === null) missing.push('saturatedFat');
  if (values.label.sodium === null) missing.push('sodium');
  const url =
    record.source === IFCT_SOURCE || record.source === DISH_SOURCE
      ? null
      : record.source === 'USDA'
      ? `https://fdc.nal.usda.gov/food-details/${record.externalId}/nutrients`
      : record.source === 'FATSECRET'
        ? (record.payload?.food_url ?? null)
        : `https://world.openfoodfacts.org/product/${record.externalId}`;
  return {
    _ref: ++refs,
    recordId: record.id,
    source: record.source,
    externalId: record.externalId,
    name: record.name,
    brand: record.brand,
    dataType: record.dataType,
    url,
    imageUrl: null,
    confidence: Math.round(confidence * 100) / 100,
    byBarcode,
    values,
    missing,
    identity,
  };
}

const emptyProgress = () => ({
  running: false,
  startedAt: null as string | null,
  finishedAt: null as string | null,
  total: 0,
  processed: 0,
  applied: 0,
  suggested: 0,
  noMatch: 0,
  errors: 0,
  current: null as string | null,
  warnings: [] as string[],
});
type Progress = ReturnType<typeof emptyProgress>;
type Batch = { running: boolean; cancel: boolean; todo: Array<{ id: number; name: string }>; progress: Progress };

/**
 * Libraries/Nutrition/Enrichment.php: finds a product's nutrition in USDA,
 * Open Food Facts and FatSecret, links the records that are surely this food,
 * merges them into the profile, and runs the resumable admin auto-fill batch.
 */
@Injectable()
export class EnrichmentService {
  private readonly logger = new Logger('Enrichment');

  constructor(
    private readonly db: NutritionDb,
    private readonly clients: FoodDataClients,
    private readonly shop: ShopRepo,
    private readonly profiles: ProfilesRepo,
    private readonly sourceLinks: SourceLinksRepo,
    private readonly catalog: CatalogService,
    private readonly history: ScoreHistoryService,
    private readonly combos: CombosService,
    private readonly nutrition: NutritionService,
    private readonly worklist: WorklistService,
  ) {}

  /** Barcode first, then the name in each database; later databases only fill gaps. */
  async lookup(input: { barcode?: string | null; name?: string | null; form?: string | null; isDish?: boolean; wholeFood?: boolean }) {
    const barcode = input.barcode ?? null;
    const name = input.name ?? null;
    const form = input.form ?? null;
    let warnings: string[] = [];
    let candidates: Candidate[] = [];
    const steps: Step[] = [];
    let best: Candidate | null = null;

    if (barcode) {
      let byBarcode: Candidate | null;
      try {
        byBarcode = await this.barcodeCandidate(barcode);
      } catch (e) {
        if (e instanceof ApiError) throw e;
        warnings.push(errorMessage(e));
        byBarcode = null;
      }
      if (byBarcode) candidates.push(byBarcode);
      if (byBarcode && hasMacros(byBarcode.values)) {
        best = byBarcode;
        steps.push({ source: 'BARCODE', outcome: 'MATCHED', detail: `${byBarcode.name} (barcode ${barcode})` });
      } else {
        steps.push({
          source: 'BARCODE',
          outcome: byBarcode ? 'POSSIBLE' : 'NOT_FOUND',
          detail: byBarcode ? `${byBarcode.name} has no calories/macros on record` : `Barcode ${barcode} not in Open Food Facts`,
        });
      }
    }

    const product: IdentityProduct = { name: name ?? '', form, isDish: !!input.isDish };
    const ownLabelOnly = ownLabelMicros(form, !!input.wholeFood);
    const fillers: Candidate[] = [];
    const sources = name && Matching.cleanName(name) !== '' ? NAME_SEARCH_ORDER : [];
    for (const source of sources) {
      if (best) {
        const gaps = fillableGaps(completeFrom(best, fillers, ownLabelOnly).values, ownLabelOnly);
        if (!gaps.length) {
          steps.push({ source, outcome: 'SKIPPED', detail: 'Already found, nothing missing' });
          continue;
        }
        const filler = await this.gapFiller(source, product, warnings);
        const gives = filler ? gaps.filter((f) => (flatten(filler.values)[f] ?? null) !== null) : [];
        if (filler && gives.length) {
          fillers.push(filler);
          candidates.push(filler);
          steps.push({ source, outcome: 'FILLED', detail: `${filler.name}: ${gives.map(fieldName).join(', ')}` });
        } else {
          steps.push({ source, outcome: 'SKIPPED', detail: 'No exact entry with the missing values' });
        }
        continue;
      }
      const errors: string[] = [];
      const hits = await this.search(source, product, errors);
      warnings = [...warnings, ...errors];
      const scored = byConfidence(
        hits.map((hit) => this.score(hit, product)).filter((c) => c.confidence >= Matching.MIN_SUGGEST_CONFIDENCE && hasMacros(c.hit.mapped.values)),
      );
      const same = scored.filter((c) => c.identity.ok);
      const confirmed = same.filter((c) => c.confidence >= Matching.AUTO_APPLY_CONFIDENCE);
      const different = scored.filter((c) => !c.identity.ok);
      const shown = confirmed.length ? confirmed.slice(0, 3) : [...same.slice(0, SHOWN_PER_SOURCE), ...different.slice(0, SHOWN_PER_SOURCE)];
      const stored: Candidate[] = [];
      for (const c of shown) stored.push(await this.store(c.hit, c.confidence, c.identity));
      candidates = [...candidates, ...stored];
      if (confirmed.length) {
        best = stored[0];
        steps.push({ source, outcome: 'MATCHED', detail: best.name });
      } else if (errors.length && !scored.length) {
        steps.push({ source, outcome: 'ERROR', detail: errors.join('; ') });
      } else if (same.length) {
        steps.push({ source, outcome: 'POSSIBLE', detail: `"${same[0].hit.mapped.name}" may be it (${Math.round(same[0].confidence * 100)}% similar name)` });
      } else if (different.length) {
        const first = different[0];
        steps.push({ source, outcome: 'REJECTED', detail: `"${first.hit.mapped.name}" ${first.identity.reasons.join(', ')}` });
      } else {
        steps.push({ source, outcome: 'NOT_FOUND', detail: 'No entry with this name' });
      }
    }

    const fillerRefs = fillers.map((f) => f._ref);
    const rank = (c: Candidate) => {
      if (best && c._ref === best._ref) return 0;
      if (fillerRefs.includes(c._ref)) return 1;
      return c.identity.ok ? 2 : 3;
    };
    candidates = candidates
      .map((c, i) => ({ c, i }))
      .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
      .map(({ c }) => c);

    return {
      query: { barcode, name, searchedAs: name ? Matching.searchQuery(name) : null, form },
      best,
      fillers,
      candidates,
      steps,
      warnings: unique(warnings),
    };
  }

  private async hintFor(categoryId: number | null, subCategoryId: number | null, name: string, productForm: string | null, barcode: string | null): Promise<[Hint, string | null]> {
    const subCategory = await this.shop.subCategory(subCategoryId);
    const categoryName = await this.shop.categoryName(categoryId);
    return [withProductForm(storeHint(categoryName, subCategory?.name ?? null, name), { productForm, barcode }), categoryName];
  }

  /** POST admin/lookup: what the databases have for a product being created or edited. */
  async lookupForProduct(dto: Record<string, any>) {
    const name: string = dto.name ?? '';
    const [h, categoryName] = await this.hintFor(dto.categoryId, dto.subCategoryId, name, dto.productForm, dto.barcode);
    const isDish = RESTAURANT.test(`${categoryName ?? ''} ${name}`);
    const found = await this.lookup({ barcode: dto.barcode, name: dto.name, isDish, form: h.form, wholeFood: h.wholeFood });
    const complete = found.best ? completeValues(found.best, found.fillers, h) : null;
    return clean(union(found, { complete, hint: h }));
  }

  /** POST admin/estimate: per-100 g values added up from an ingredient list with shares. */
  async estimateFromIngredients(dto: Record<string, any>) {
    let lines: Array<{ name: string; share: number }>;
    try {
      lines = parseRecipe(dto.ingredients);
    } catch (e) {
      if (e instanceof RecipeError) throw ApiError.badRequest(e.message);
      throw e;
    }
    let warnings: string[] = [];
    const parts: Array<Record<string, any>> = [];
    for (const line of lines) {
      const found = await this.lookup({ name: line.name, form: 'LOOSE', wholeFood: true });
      warnings = [...warnings, ...found.warnings];
      const values = found.best
        ? completeValues(found.best, found.fillers, { form: 'LOOSE', wholeFood: true, foodCategory: found.best.values.label.foodCategory ?? null }).values
        : null;
      parts.push(
        union(line, {
          values,
          match: found.best,
          possible: found.candidates
            .filter((c) => c.identity.ok)
            .slice(0, 3)
            .map((c) => c.name),
        }),
      );
    }
    const summary = parts.map((p) => ({
      name: p.name,
      percent: Math.round(p.share * 1000) / 10,
      match: p.match ? { recordId: p.match.recordId, source: p.match.source, name: p.match.name, url: p.match.url } : null,
      possible: p.match ? [] : p.possible,
    }));
    if (parts.some((p) => !p.values)) return { estimate: null, parts: summary, warnings: unique(warnings) };

    let sum: ReturnType<typeof sumRecipe>;
    try {
      sum = sumRecipe(parts as any, dto.ingredients);
    } catch (e) {
      if (e instanceof RecipeError) throw ApiError.badRequest(e.message);
      throw e;
    }
    const subCategory = await this.shop.subCategory(dto.subCategoryId);
    const h = storeHint(await this.shop.categoryName(dto.categoryId), subCategory?.name ?? null, dto.name ?? '');
    const derived = deriveValues(sum.values as LabelValues, { wholeFood: false, form: h.form, foodCategory: h.foodCategory });
    const calculated: Record<string, string> = {};
    for (const [f, v] of Object.entries(flatten(sum.values as LabelValues))) if (v !== null && v !== undefined && f !== 'ingredients') calculated[f] = 'added up from the ingredients';
    return {
      estimate: { values: derived.values, calculated: { ...calculated, ...derived.calculated }, assumedZero: sum.assumedZero, unknown: sum.unknown },
      parts: summary,
      warnings: unique(warnings),
    };
  }

  private async gapFiller(source: string, product: IdentityProduct, warnings: string[]): Promise<Candidate | null> {
    const hits = await this.search(source, product, warnings);
    const confirmed = byConfidence(
      hits
        .map((hit) => this.score(hit, product))
        .filter((c) => c.identity.ok && c.confidence >= Matching.AUTO_APPLY_CONFIDENCE && hasMacros(c.hit.mapped.values)),
    );
    return confirmed.length ? this.store(confirmed[0].hit, confirmed[0].confidence, confirmed[0].identity) : null;
  }

  private async search(source: string, product: IdentityProduct, warnings: string[]): Promise<Hit[]> {
    try {
      switch (source) {
        case 'INDIAN_RECIPE':
          // Scored and checked against the name or alias that matched ("kodi biryani").
          return IndianDishes.search(Matching.cleanName(product.name)).map((d) => ({
            kind: 'recipe' as const, raw: d, mapped: { ...IndianDishes.map(d), name: d.matchName },
          }));
        case 'ICMR_NIN':
          return Ifct.search(Matching.cleanName(product.name)).map((f) => ({
            kind: 'ifct' as const, raw: f, mapped: { ...Ifct.map(f), name: f.matchName },
          }));
        case 'USDA':
          return (await this.clients.usdaSearch(Matching.searchQuery(product.name))).map((f) => ({ kind: 'usda' as const, raw: f, mapped: mapUsda(f) }));
        case 'OPEN_FOOD_FACTS':
          return (await this.clients.offSearch(Matching.cleanName(product.name))).map((p) => ({ kind: 'off' as const, raw: p, mapped: mapOpenFoodFacts(p) }));
        case 'FATSECRET':
          return (await this.fatSecretFoods(product, warnings)).map((f) => ({ kind: 'fatsecret' as const, raw: f, mapped: mapFatSecret(f) }));
      }
      return [];
    } catch (e) {
      if (e instanceof ApiError) throw e;
      warnings.push(errorMessage(e));
      return [];
    }
  }

  private score(hit: Hit, product: IdentityProduct): Scored {
    const brand = hit.kind === 'usda' || hit.kind === 'ifct' || hit.kind === 'recipe' ? null : hit.mapped.values.brandName;
    const fresh = product.form === 'LOOSE' || product.form === 'FRESH_PREPARED';
    const name: string = hit.mapped.name ?? '';
    // "SP Chicken Biryani" is scored as "chicken biryani" against a recipe.
    const base = Matching.score(hit.kind === 'recipe' ? IndianDishes.dishWords(product.name) : product.name, name, brand);
    const bonus =
      Matching.preparationBonus(name, product.isDish) +
      sourceBonus(hit.kind, hit.kind === 'off' ? (hit.raw.countries_tags ?? null) : null, product.isDish, !!brand, fresh, product.form === 'PACKAGED');
    // A recipe must be this dish, word for word ("paneer butter masala dosa" is not the curry).
    const identity = hit.kind === 'recipe' ? IndianDishes.sameDish(product.name, name) : checkIdentity(product, identityOf(hit));
    return { hit, confidence: Math.min(0.99, Math.max(0, base + bonus)), identity };
  }

  private store(hit: Hit, confidence: number, identity: Identity): Promise<Candidate> {
    switch (hit.kind) {
      case 'off':
        return this.storeOff(hit.raw, confidence, false, identity);
      case 'usda':
        return this.storeUsda(hit.raw, confidence, identity);
      case 'ifct':
        return this.storeIfct(hit.raw as IfctFood, confidence, identity);
      case 'recipe':
        return this.storeRecipe(hit.raw as Dish, confidence, identity);
      default:
        return this.storeFatSecret(hit.raw, confidence, identity);
    }
  }

  /** POST admin/products/:id/auto-fill (and each batch item). */
  async autoFill(productId: number, opts: { barcode?: string | null; sourceRecordId?: number | null; force?: boolean; userId?: string | null }) {
    const product = await this.nutrition.product(productId);
    if (await this.combos.isCombo(productId)) {
      throw ApiError.conflict(`Product ${productId} is a combo: its nutrition is calculated from its contents`);
    }
    const existing = await this.profiles.find(productId);
    const barcode = opts.barcode || existing?.barcode || null;
    const isDish = RESTAURANT.test(`${product.categoryName ?? ''} ${product.name}`);
    const h = withProductForm(storeHint(product.categoryName, product.subCategoryName, product.name), { productForm: existing?.productForm ?? null, barcode });
    const identityProduct: IdentityProduct = { name: product.name, form: h.form, isDish };
    const userId = opts.userId ?? SYSTEM_USER;

    let chosen: Candidate | null = null;
    let candidates: Candidate[] = [];
    let steps: Step[] = [];
    let warnings: string[] = [];
    let status: string;
    let note: string;

    try {
      const isProtected = !!existing && (!!existing.isVerified || ADMIN_SOURCES.includes(existing.source));
      const unlinked = await this.unlinkOtherFoods(productId, identityProduct);

      if (opts.sourceRecordId) {
        chosen = await this.recordCandidate(opts.sourceRecordId, identityProduct);
        candidates = [chosen];
      } else {
        const found = await this.lookup({ barcode, name: product.name, isDish, form: h.form, wholeFood: h.wholeFood });
        chosen = found.best ?? found.candidates.find((c) => c.identity.ok) ?? null;
        candidates = found.candidates;
        steps = found.steps;
        warnings = found.warnings;
      }

      const confirmed = opts.sourceRecordId
        ? candidates
        : candidates.filter((c) => c.identity.ok && (c.byBarcode || c.confidence >= Matching.AUTO_APPLY_CONFIDENCE));
      await this.sourceLinks.link(
        productId,
        confirmed
          .filter((c) => hasMacros(c.values))
          .map((c) => ({
            recordId: c.recordId,
            kind: c.byBarcode ? 'BARCODE' : opts.sourceRecordId ? 'ADMIN_PICK' : 'NAME_MATCH',
            confidence: opts.sourceRecordId ? 1 : c.confidence,
          })),
        userId,
      );
      const trail = steps.length ? ` [${describeSteps(steps)}]` : '';
      const removed = unlinked.length ? ` Removed earlier match ${unlinked.map((n) => `"${n}"`).join(', ')}: a different food.` : '';
      const isConfirmed = !!chosen && confirmed.some((c) => c._ref === (chosen as Candidate)._ref);

      if (chosen && !hasMacros(chosen.values)) {
        status = 'SUGGESTED';
        note = `"${chosen.name}" has no calories/protein/carbs/fat on record; enter them from the pack`;
      } else if (!chosen) {
        status = 'NO_MATCH';
        note = MANUAL_ENTRY + trail;
      } else if (isProtected && !opts.force) {
        status = 'SUGGESTED';
        note = 'Match found; kept the values an admin entered';
      } else if (!isConfirmed) {
        status = 'SUGGESTED';
        note = `Possible match "${chosen.name}" (${Math.round(chosen.confidence * 100)}% similar); not saved automatically${trail}`;
      } else {
        const merged = await this.apply(productId, existing, userId, h);
        const others = merged.sources.filter((s) => s !== merged.core.source);
        status = 'APPLIED';
        note =
          `Filled from ${SOURCE_LABELS[merged.core.source] ?? merged.core.source}` +
          (merged.core.recordId === chosen.recordId ? `: ${chosen.name}` : '') +
          (others.length ? `; gaps filled from ${others.map((s) => SOURCE_LABELS[s] ?? s).join(', ')}` : '');
      }

      // The values on the product came from a food that is not this one.
      if (status !== 'APPLIED' && unlinked.length && existing && !isProtected) {
        if (mergeSources(await this.sourceLinks.inputs(productId))) await this.apply(productId, existing, userId, h);
        else await this.profiles.update(productId, { needsReview: true });
      }
      note += removed;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) throw e;
      status = 'ERROR';
      note = errorMessage(e);
      if (!(e instanceof ApiError)) this.logger.warn(`Auto-fill ${productId} failed: ${note}`);
    }

    const row = {
      status,
      query: mbSubstr(product.name, 500),
      source_record_id: chosen?.recordId ?? null,
      confidence: chosen?.confidence ?? null,
      message: mbSubstr(note, 500),
      attempted_at: NutritionDb.now(),
    };
    if (await this.db.row('SELECT product_id FROM nutrition_enrichment WHERE product_id = ?', [productId])) {
      await this.db.db.knex('nutrition_enrichment').where('product_id', productId).update(row);
    } else {
      await this.db.insert('nutrition_enrichment', { ...row, product_id: productId });
    }
    const profile = await this.profiles.find(productId);
    return clean({
      status,
      message: note,
      match: chosen,
      candidates,
      steps,
      form: h.form,
      warnings,
      profile,
      health: profile ? healthOf(profile) : null,
    });
  }

  /** Re-merges the linked records (after a link is removed). */
  async remerge(productId: number, userId: string): Promise<boolean> {
    const existing = await this.profiles.find(productId);
    if (!existing || existing.isVerified || ADMIN_SOURCES.includes(existing.source)) return false;
    if (!mergeSources(await this.sourceLinks.inputs(productId))) return false;
    const product = await this.nutrition.product(productId);
    const h = withProductForm(storeHint(product.categoryName, product.subCategoryName, product.name), existing);
    await this.apply(productId, existing, userId, h);
    return true;
  }

  private async unlinkOtherFoods(productId: number, product: IdentityProduct): Promise<string[]> {
    const wrong = (await this.sourceLinks.productLinks(productId)).filter(
      (l) => l.kind === 'NAME_MATCH' && l.linkedBy === SYSTEM_USER && !checkIdentity(product, recordIdentity(l.sourceRecord)).ok,
    );
    if (!wrong.length) return [];
    const ids = wrong.map((l) => l.id);
    await this.db.exec(`DELETE FROM nutrition_source_link WHERE id IN ${NutritionDb.in(ids)}`, ids);
    return wrong.map((l) => l.sourceRecord.name);
  }

  /* ---------- batch ---------- */

  private async batchRow(): Promise<Batch> {
    let row = await this.db.row('SELECT * FROM nutrition_autofill_batch WHERE id = 1');
    if (!row) {
      await this.db.insert('nutrition_autofill_batch', { id: 1, todo: '[]', progress: NutritionDb.json(emptyProgress()), updated_at: NutritionDb.now() });
      row = await this.db.row('SELECT * FROM nutrition_autofill_batch WHERE id = 1');
    }
    const r = row as Record<string, any>;
    const decoded = NutritionDb.decode<Record<string, any>>(r.progress);
    return {
      running: !!Number(r.running),
      cancel: !!Number(r.cancel),
      todo: NutritionDb.decode(r.todo) ?? [],
      progress: union(decoded && typeof decoded === 'object' && Object.keys(decoded).length ? decoded : {}, emptyProgress()),
    };
  }

  private async saveBatch(b: Batch): Promise<void> {
    b.progress.running = b.running;
    await this.db.exec('UPDATE nutrition_autofill_batch SET running = ?, cancel = ?, todo = ?, progress = ?, updated_at = ? WHERE id = 1', [
      b.running ? 1 : 0,
      b.cancel ? 1 : 0,
      NutritionDb.json(b.todo),
      NutritionDb.json(b.progress),
      NutritionDb.now(),
    ]);
  }

  /** POST admin/auto-fill/batch */
  async startBatch(opts: { retryAfterDays?: number | null; limit?: number | null }) {
    const batch = await this.batchRow();
    if (batch.running) throw ApiError.conflict('Auto-fill is already running');
    const since = gmDateTime(nowSeconds() - (opts.retryAfterDays ?? 7) * 86400);
    const recentlyTried = new Set(
      (await this.db.rows('SELECT product_id FROM nutrition_enrichment WHERE attempted_at >= ?', [since])).map((r) => Math.trunc(Number(r.product_id))),
    );
    const combos = new Set(await this.combos.comboIds());
    const todo = (await this.worklist.items())
      .filter((i) => ['NO_DATA', 'SUSPECT', 'UNRATED'].includes(i.status) && !recentlyTried.has(i.productId) && !combos.has(i.productId))
      .sort((a, b) => b.storeCount - a.storeCount)
      .slice(0, opts.limit ?? 500);
    const progress: Progress = { ...emptyProgress(), running: true, startedAt: iso(nowSeconds()), total: todo.length };
    if (this.clients.usesDemoKey()) {
      progress.warnings.push('USDA is using DEMO_KEY (a few lookups per hour); set nutrition.usdaApiKey for generic foods');
    }
    await this.saveBatch({ running: true, cancel: false, todo: todo.map((i) => ({ id: i.productId, name: i.name })), progress });
    return progress;
  }

  /** DELETE admin/auto-fill/batch */
  async cancelBatch() {
    await this.db.exec('UPDATE nutrition_autofill_batch SET cancel = 1 WHERE id = 1');
    return (await this.batchRow()).progress;
  }

  /**
   * GET admin/auto-fill/batch: works through the queue for up to `seconds`
   * (one worker at a time), then reports progress. The CLI job calls it too.
   */
  async batchProgress(seconds: number) {
    const deadline = Date.now() + seconds * 1000;
    if (seconds <= 0 || !(await this.batchRow()).running) return (await this.batchRow()).progress;

    const lockUntil = gmDateTime(nowSeconds() + seconds + 60);
    const taken = await this.db.exec(
      'UPDATE nutrition_autofill_batch SET locked_until = ? WHERE id = 1 AND running = 1 AND (locked_until IS NULL OR locked_until < ?)',
      [lockUntil, gmDateTime(nowSeconds())],
    );
    if (!taken) return (await this.batchRow()).progress;

    try {
      while (Date.now() < deadline) {
        const batch = await this.batchRow();
        if (!batch.running) break;
        if (batch.cancel) {
          batch.progress.warnings.push('Stopped by an admin');
          batch.todo = [];
        }
        const item = batch.todo.shift();
        if (!item) {
          batch.running = false;
          batch.cancel = false;
          batch.progress.current = null;
          batch.progress.finishedAt = iso(nowSeconds());
          await this.saveBatch(batch);
          const p = batch.progress;
          this.logger.log(`Auto-fill finished: ${p.applied} filled, ${p.suggested} suggestions, ${p.noMatch} not found, ${p.errors} errors`);
          break;
        }
        batch.progress.current = item.name;
        await this.saveBatch(batch);

        try {
          const result = await this.autoFill(Math.trunc(Number(item.id)), {});
          const key = ({ APPLIED: 'applied', SUGGESTED: 'suggested', NO_MATCH: 'noMatch' } as const)[result.status as 'APPLIED'] ?? 'errors';
          batch.progress[key]++;
          for (const w of result.warnings) {
            if (!batch.progress.warnings.includes(w) && batch.progress.warnings.length < 10) batch.progress.warnings.push(w);
          }
        } catch (e) {
          batch.progress.errors++;
          this.logger.warn(`Batch auto-fill ${item.id} failed: ${errorMessage(e)}`);
        }
        batch.progress.processed++;
        // Re-read the cancel flag set by another request meanwhile.
        batch.cancel = (await this.batchRow()).cancel;
        await this.saveBatch(batch);
      }
    } finally {
      await this.db.exec('UPDATE nutrition_autofill_batch SET locked_until = NULL WHERE id = 1');
    }
    return (await this.batchRow()).progress;
  }

  /* ---------- records ---------- */

  private async barcodeCandidate(barcode: string): Promise<Candidate | null> {
    const cached = await this.sourceLinks.findRecordBy('OPEN_FOOD_FACTS', barcode);
    if (cached && cached.updatedAt && nowSeconds() - Math.floor(Date.parse(cached.updatedAt) / 1000) < BARCODE_CACHE_SECONDS) {
      return toCandidate(cached, 1, true, SAME_FOOD);
    }
    const product = await this.clients.offFetchProduct(barcode);
    return product ? this.storeOff(product, 1, true) : null;
  }

  private async recordCandidate(recordId: number, product: IdentityProduct): Promise<Candidate> {
    const record = await this.sourceLinks.findRecord(recordId);
    if (!record) throw ApiError.notFound(`Source record ${recordId} not found`);
    const byBarcode = record.source === 'OPEN_FOOD_FACTS' && /^\d{8,14}$/.test(record.externalId);
    return toCandidate(record, 1, byBarcode, byBarcode ? SAME_FOOD : checkIdentity(product, recordIdentity(record)));
  }

  private async storeOff(product: Record<string, any>, confidence: number, byBarcode: boolean, identity: Identity = SAME_FOOD): Promise<Candidate> {
    const mapped = mapOpenFoodFacts(product);
    const record = await this.sourceLinks.upsertRecord({
      source: 'OPEN_FOOD_FACTS',
      externalId: String(product.code ?? mapped.name ?? 'unknown'),
      name: mapped.name ?? product.code ?? 'Unnamed product',
      brand: mapped.values.brandName,
      dataType: null,
      payload: product,
      values: mapped.values,
    });
    return { ...toCandidate(record, confidence, byBarcode, identity), imageUrl: mapped.imageUrl };
  }

  private async storeRecipe(dish: Dish, confidence: number, identity: Identity): Promise<Candidate> {
    const mapped = IndianDishes.map(dish);
    const record = await this.sourceLinks.upsertRecord({
      source: DISH_SOURCE,
      externalId: mapped.externalId,
      name: dish.name,
      brand: null,
      dataType: mapped.dataType,
      // The recipe itself, so the calculated values can be audited.
      payload: IndianDishes.payload(dish),
      values: mapped.values,
    });
    return toCandidate(record, confidence, false, identity);
  }

  private async storeIfct(food: IfctFood & { matchName?: string }, confidence: number, identity: Identity): Promise<Candidate> {
    const { matchName: _match, ...plain } = food;
    const mapped = Ifct.map(plain);
    const record = await this.sourceLinks.upsertRecord({
      source: IFCT_SOURCE,
      externalId: mapped.externalId,
      name: Ifct.displayName(plain),
      brand: null,
      dataType: mapped.dataType,
      payload: plain,
      values: mapped.values,
    });
    return toCandidate(record, confidence, false, identity);
  }

  private async storeUsda(food: Record<string, any>, confidence: number, identity: Identity): Promise<Candidate> {
    const mapped = mapUsda(food);
    const record = await this.sourceLinks.upsertRecord({
      source: 'USDA',
      externalId: mapped.externalId,
      name: mapped.name,
      brand: null,
      dataType: mapped.dataType,
      payload: food,
      values: mapped.values,
    });
    return toCandidate(record, confidence, false, identity);
  }

  private async fatSecretFoods(product: IdentityProduct, warnings: string[]): Promise<Record<string, any>[]> {
    const name = product.name;
    try {
      const hits = (await this.clients.fatSecretSearch(Matching.searchQuery(name)))
        .map((f, i) => ({ f, i, score: Matching.score(name, f.food_name, (f.food_type ?? null) === 'Brand' ? (f.brand_name ?? null) : null) }))
        .filter((h) => h.score >= Matching.MIN_SUGGEST_CONFIDENCE && checkIdentity({ ...product, form: null }, { name: h.f.food_name }).ok)
        .sort((a, b) => {
          const d = b.score - a.score;
          return (d > 0 ? 1 : d < 0 ? -1 : 0) || a.i - b.i;
        });
      const foods: Record<string, any>[] = [];
      for (const h of hits.slice(0, FATSECRET_DETAILS)) {
        const food = await this.clients.fatSecretGet(String(h.f.food_id));
        if (food) foods.push(food);
      }
      return foods;
    } catch (e) {
      warnings.push(errorMessage(e));
      return [];
    }
  }

  private async storeFatSecret(food: Record<string, any>, confidence: number, identity: Identity): Promise<Candidate> {
    const mapped = mapFatSecret(food);
    const record = await this.sourceLinks.upsertRecord({
      source: 'FATSECRET',
      externalId: mapped.externalId,
      name: mapped.name,
      brand: mapped.brand,
      dataType: mapped.dataType,
      payload: food,
      values: mapped.values,
    });
    return toCandidate(record, confidence, false, identity);
  }

  /** Merges every linked record into the profile and records the new score. */
  private async apply(productId: number, existing: Profile | null, userId: string, h: Hint) {
    const inputs = await this.sourceLinks.inputs(productId);
    const merged = mergeSources(inputs, { packaged: ownLabelMicros(h.form, h.wholeFood) });
    if (!merged) throw new Error('No linked record has energy, protein, carbs and fat');
    const kindOf = (from: { recordId: number | null }) => inputs.find((i) => i.recordId === from.recordId)?.kind ?? null;
    let needsReview = false;
    const provenance0 = merged.provenance as Record<string, any>;
    for (const [field, from] of Object.entries(provenance0)) {
      if ((COMPARED_FIELDS[field] || field === 'ingredients') && kindOf(from) === 'NAME_MATCH') needsReview = true;
    }
    const ownLabel = !!provenance0.ingredients && kindOf(provenance0.ingredients) === 'BARCODE';
    const rawFood = h.wholeFood && !ownLabel;
    const values = merged.values as LabelValues;
    const ingredients = rawFood ? null : (values.label.ingredients ?? null);
    const derived = deriveValues({ ...values, label: { ...values.label, ingredients } }, { wholeFood: rawFood, form: h.form, foodCategory: h.foodCategory });
    const v = derived.values as Record<string, any>;
    const provenance = { ...provenance0, ...calculatedProvenance(derived.calculated) };
    const core = merged.core as Record<string, any>;
    const profile = await this.profiles.upsert(productId, {
      basisGrams: 100,
      calories: v.calories,
      protein: v.protein,
      carbs: v.carbs,
      fat: v.fat,
      fiber: v.fiber,
      sugar: v.sugar,
      servingGrams: v.servingGrams ?? existing?.servingGrams ?? null,
      saturatedFat: v.label.saturatedFat,
      transFat: v.label.transFat,
      addedSugar: v.label.addedSugar,
      sodium: v.label.sodium,
      cholesterol: v.label.cholesterol,
      micronutrients: v.label.micronutrients,
      ingredients,
      allergens: rawFood ? [] : unique([...v.label.allergens, ...Additives.detectAllergens(ingredients)]),
      additives: rawFood ? [] : sortStrings(unique([...v.label.additives, ...Additives.extract(ingredients)])),
      novaGroup: rawFood ? 1 : v.label.novaGroup,
      nutriScoreDeclared: v.label.nutriScoreDeclared,
      isBeverage: h.isBeverage || !!v.label.isBeverage,
      proteinSource: v.label.proteinSource ?? existing?.proteinSource ?? null,
      // An admin's choice, then a matched recipe's own dish category, then the store category, then the source.
      foodCategory:
        keptCategory(existing?.foodCategory ?? null, h) ??
        (core.source === DISH_SOURCE ? v.label.foodCategory : null) ??
        h.foodCategory ??
        v.label.foodCategory ??
        null,
      // Loose, freshly prepared or packaged: an admin's choice, else the store category (a barcode means packaged).
      productForm: existing?.productForm || (v.barcode ? 'PACKAGED' : h.form),
      barcode: v.barcode ?? existing?.barcode ?? null,
      brandName: v.brandName ?? existing?.brandName ?? null,
      source: core.source,
      isVerified: false,
      verifiedAt: null,
      sourceRecordId: core.recordId,
      matchConfidence: core.confidence ?? null,
      provenance,
      needsReview,
      updatedBy: userId,
      ...CLEARED_REVIEW,
    });
    this.catalog.invalidate();
    await this.history.record(profile, 'AUTO_FILL', userId);
    await this.combos.recalculateContaining(productId, userId);
    const sources = unique(Object.values(provenance0).map((p: any) => p.source as string));
    return { core, sources };
  }
}
