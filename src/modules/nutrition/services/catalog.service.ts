import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../../config/app-config';
import { MemoryCache } from '../core/memory-cache.service';
import * as HealthScore from '../engine/health-score';
import { checkPlausibility, checkQuality, classify, energySplit, per100g, proteinDensity, proteinScore, summarize } from '../engine/nutrition-engine';
import { KitBasis, productKit } from '../engine/store-kit';
import { classifyDiet } from '../engine/targets-diet-portion';
import { isVerifiedProfile, Profile, ProfilesRepo, ShopProduct, ShopRepo, sourcesOf } from './repositories';

const CACHE_KEY = 'nutrition_catalog_v1';
const CONDIMENTS = /spice|masala|\boils?\b|pickle|\bghee\b|\bbutter\b(?!\s*milk)/i;
const NOT_EATEN_AS_IS = /\btea\b|\bcoffee\b|\bsalt\b/i;
const UNRANKABLE = ['MACROS_EXCEED_WEIGHT', 'NO_MACROS'];
const MEAL_TAGS: Record<string, string> = { breakfast: 'BREAKFAST', lunch: 'LUNCH', snacks: 'SNACKS', dinner: 'DINNER' };

export type Food = Record<string, any> & {
  productId: number;
  name: string;
  per100g: ReturnType<typeof per100g>;
  verified: boolean;
  kit: KitBasis | null;
};

/** A stored profile as engine input, per 100 g. */
export function healthInput(profile: Profile): HealthScore.HealthInput {
  const factor = 100 / profile.basisGrams;
  const scale = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.round(v * factor * 100) / 100);
  let micronutrients: Record<string, number> | null = profile.micronutrients ?? null;
  if (micronutrients && typeof micronutrients === 'object') {
    const scaled: Record<string, number> = {};
    for (const [code, v] of Object.entries(Array.isArray(micronutrients) ? {} : micronutrients)) scaled[code] = scale(v) as number;
    micronutrients = scaled;
  }
  return {
    per100: per100g(profile as any) as any,
    saturatedFat: scale(profile.saturatedFat),
    transFat: scale(profile.transFat),
    addedSugar: scale(profile.addedSugar),
    sodium: scale(profile.sodium),
    cholesterol: scale(profile.cholesterol),
    micronutrients,
    ingredients: profile.ingredients ?? null,
    additives: profile.additives ?? [],
    allergens: profile.allergens ?? [],
    novaGroup: profile.novaGroup ?? null,
    nutriScoreDeclared: profile.nutriScoreDeclared ?? null,
    fruitVegLegumePct: profile.fruitVegLegumePct ?? null,
    isBeverage: !!profile.isBeverage,
    proteinSource: profile.proteinSource ?? null,
    pdcaas: profile.pdcaas ?? null,
    servingGrams: profile.servingGrams ?? null,
    foodCategory: profile.foodCategory ?? null,
    // Packaged, loose or freshly prepared: FSSAI's HFSS rule is for packaged food.
    productForm: profile.productForm ?? null,
    provenance: { source: profile.source ?? null, verified: isVerifiedProfile(profile), needsReview: profile.needsReview ?? undefined },
  };
}

/** Full health report for a profile. */
export const healthOf = (profile: Profile, version: string = HealthScore.SCORE_VERSION) => HealthScore.report(healthInput(profile), version);

/** The report a customer may see: facts, but no grade until verified. */
export function customerReport(report: Record<string, any>, verified: boolean): Record<string, any> {
  if (verified) return report;
  const p = HealthScore.PENDING_VERIFICATION;
  return {
    ...report,
    eatProteinScore: null,
    grade: p.grade,
    color: p.color,
    tone: 'GREY',
    label: p.label,
    advice: p.advice,
    verdict: { code: p.verdict, label: p.label, summary: `${p.advice}.` },
    breakdown: null,
    nutriScore: null,
    who: null,
  };
}

/** A list badge as a customer may see it: no score, grade or verdict until verified. */
export function customerFood<T extends Record<string, any>>(food: T): T {
  if (food.verified) return food;
  const p = HealthScore.PENDING_VERIFICATION;
  return {
    ...food,
    health: { ...food.health, eatProteinScore: null, grade: p.grade, color: p.color, label: p.label, verdict: p.verdict, nutriScore: null },
  };
}

/** Everything the app shows about a product's nutrition. */
export function analyze(profile: Profile, product: { id: number; name: string; imagePath?: string | null }, dietType: string | null = null, dietGiven = false) {
  const p100 = per100g(profile as any);
  return {
    productId: product.id,
    name: product.name,
    imagePath: product.imagePath ?? null,
    per100g: p100,
    servingGrams: profile.servingGrams,
    dietType: dietGiven ? dietType : profile.dietType,
    energySplit: energySplit(p100),
    labels: classify(p100 as any),
    proteinDensity: proteinDensity(p100 as any),
    proteinScore: proteinScore(p100 as any),
    summary: summarize(product.name, p100 as any),
    quality: checkQuality(p100 as any),
    health: HealthScore.badge(healthOf(profile)),
    source: profile.source,
    sources: sourcesOf(profile),
    isVerified: profile.isVerified,
    verified: isVerifiedProfile(profile),
    needsReview: profile.needsReview,
    matchConfidence: profile.matchConfidence,
    verifiedAt: profile.verifiedAt,
    lastUpdatedAt: profile.updatedAt,
  };
}

/**
 * The analysed view of every active product with nutrition data
 * (Libraries/Nutrition/Catalog.php), cached for nutrition.catalogTtl seconds
 * and invalidated after every edit.
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly cache: MemoryCache,
    private readonly config: AppConfig,
    private readonly shop: ShopRepo,
    private readonly profiles: ProfilesRepo,
  ) {}

  private loading: Promise<Map<number, Food>> | null = null;

  /** Every analysed food, by product id. */
  async all(): Promise<Map<number, Food>> {
    const cached = this.cache.get<Map<number, Food>>(CACHE_KEY);
    if (cached) return cached;
    if (!this.loading) {
      this.loading = this.load()
        .then((foods) => {
          this.cache.set(CACHE_KEY, foods, this.config.nutrition.catalogTtl);
          return foods;
        })
        .finally(() => (this.loading = null));
    }
    return this.loading;
  }

  async get(productId: number): Promise<Food | null> {
    return (await this.all()).get(productId) ?? null;
  }

  /** After any nutrition edit. */
  invalidate(): void {
    this.cache.delete(CACHE_KEY);
  }

  private async load(): Promise<Map<number, Food>> {
    const products = await this.shop.activeProducts();
    const profiles = await this.profiles.all();
    const tags = await this.shop.tagNames([...products.keys()]);
    const foods = new Map<number, Food>();
    for (const profile of profiles) {
      const product: ShopProduct | undefined = products.get(profile.productId);
      if (!product) continue;
      const dietType = profile.dietType ?? classifyDiet({ name: product.name, categoryName: product.categoryName, subCategoryName: product.subCategoryName });
      const view = analyze(profile, product, dietType, true);
      view.quality = [...view.quality, ...checkPlausibility(view.per100g as any, product.subCategoryName)];
      const meals: string[] = [];
      for (const tag of tags.get(product.id) ?? []) {
        const key = String(tag).toLowerCase().replace(/\s+/g, '');
        if (MEAL_TAGS[key]) meals.push(MEAL_TAGS[key]);
      }
      const rankable = !view.quality.some((i) => UNRANKABLE.includes(i.code));
      const kit = productKit(product.name, product.description, profile);
      if (kit?.kind === 'TOTALS') view.labels = [];
      foods.set(product.id, {
        ...view,
        categoryId: product.categoryId,
        subCategoryId: product.subCategoryId,
        meals,
        rankable,
        kit,
        suggestible: !view.quality.length && !CONDIMENTS.test(product.subCategoryName ?? '') && !NOT_EATEN_AS_IS.test(product.name),
      } as Food);
    }
    return foods;
  }
}
