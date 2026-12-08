import { Injectable } from '@nestjs/common';
import { ApiError } from '../core/api-error';
import { localeCompare } from '../core/js';
import { TokenUser } from '../core/nutrition-auth.service';
import { NutritionDb } from '../core/nutrition-db';
import * as HealthScore from '../engine/health-score';
import { hint as storeHint, withProductForm } from '../engine/store-kit';
import { CatalogService, healthOf } from './catalog.service';
import { CombosService, paginate, ScoreHistoryService } from './products.services';
import { Profile, ProfilesRepo, ShopRepo, SourceLinksRepo, sourcesOf } from './repositories';

/** PHP encodes an empty associative array as `[]`. */
export const phpAssoc = (o: Record<string, unknown>): Record<string, unknown> | [] => (Object.keys(o).length ? o : []);

/** PHP usort truncates a float comparator result to int. */
const cmp = (n: number): number => Math.trunc(n);

const SUSPECT = ['MACROS_EXCEED_WEIGHT', 'NO_MACROS', 'CALORIES_MISMATCH', 'IMPLAUSIBLE_FOR_DRY_FOOD'];
const NEEDS_WORK = ['NO_DATA', 'SUSPECT', 'CONFLICT', 'UNRATED', 'REVIEW'];
const ISSUE_HINTS: Record<string, string> = {
  MACROS_EXCEED_WEIGHT: 'Values look like whole-pack totals, not per 100 g',
  NO_MACROS: 'Protein, carbs and fat are all zero',
};
const STATUSES = ['NO_DATA', 'SUSPECT', 'CONFLICT', 'UNRATED', 'REVIEW', 'RATED'];
const zeroCounts = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<string, number>;

export type WorkItem = Record<string, any> & { productId: number; name: string; status: string; categoryId: number; storeCount: number };

function matchesForm(form: string | null, wanted: string | null): boolean {
  if (!wanted) return true;
  if (wanted === 'UNKNOWN') return form === null;
  if (wanted === 'LOOSE_OR_FRESH') return form === 'LOOSE' || form === 'FRESH_PREPARED';
  return form === wanted;
}

function categoryCounts(items: WorkItem[]) {
  const categories = new Map<number, { id: number; name: string; count: number }>();
  for (const item of items) {
    const c = categories.get(item.categoryId) ?? { id: item.categoryId, name: item.categoryName, count: 0 };
    c.count++;
    categories.set(item.categoryId, c);
  }
  const position = new Map([...categories.keys()].map((id, i) => [id, i]));
  return [...categories.values()].sort((a, b) => b.count - a.count || (position.get(a.id) as number) - (position.get(b.id) as number));
}

/** Name or exact product-id search. */
export function searchItems<T extends { name: string; productId: number }>(items: T[], q: string | null): T[] {
  const search = q === null ? '' : q.trim().toLowerCase();
  if (search === '') return items;
  return items.filter((item) => item.name.toLowerCase().includes(search) || String(item.productId) === search);
}

function classify(food: Record<string, any> | null, conflicts: Array<Record<string, any>>) {
  if (!food) {
    return { status: 'NO_DATA', issues: [], conflicts: [], missingFacts: [], grade: null, color: null, source: null, matchConfidence: null };
  }
  const issues: Array<{ code: string; message: string }> = [];
  for (const issue of food.quality) {
    if (SUSPECT.includes(issue.code)) issues.push({ code: issue.code, message: ISSUE_HINTS[issue.code] ?? issue.message });
  }
  const health = food.health;
  const ignored: unknown[] = health.ignoredFacts ?? [];
  const missingFacts = ignored.length ? ignored : health.missingFacts;
  let status: string;
  if (issues.length) status = 'SUSPECT';
  else if (conflicts.length) status = 'CONFLICT';
  else if (health.grade === 'UNRATED' || ignored.length) status = 'UNRATED';
  else if (food.needsReview) status = 'REVIEW';
  else status = 'RATED';
  return { status, issues, conflicts, missingFacts, grade: health.grade, color: health.color, source: food.source, matchConfidence: food.matchConfidence };
}

/** Libraries/Nutrition/Worklist.php: what the nutrition team still has to do. */
@Injectable()
export class WorklistService {
  constructor(
    private readonly shop: ShopRepo,
    private readonly profiles: ProfilesRepo,
    private readonly catalog: CatalogService,
    private readonly sourceLinks: SourceLinksRepo,
  ) {}

  async items(): Promise<WorkItem[]> {
    const products = await this.shop.activeProducts();
    const profiles = new Map((await this.profiles.all()).map((p) => [p.productId, p]));
    const foods = await this.catalog.all();
    const conflicts = await this.sourceLinks.allConflicts();
    const storeCounts = await this.shop.storeCounts();
    const items: WorkItem[] = [];
    for (const p of products.values()) {
      const food = foods.get(p.id) ?? null;
      const profile = profiles.get(p.id) ?? null;
      const h = storeHint(p.categoryName, p.subCategoryName, p.name);
      const micros = profile?.micronutrients ?? null;
      items.push({
        productId: p.id,
        name: p.name,
        imagePath: p.imagePath,
        categoryId: p.categoryId,
        categoryName: String(p.categoryName ?? '').split('\n')[0].trim(),
        storeCount: storeCounts.get(p.id) ?? 0,
        productForm: withProductForm(h, profile).form,
        micronutrientCount: micros && typeof micros === 'object' ? Object.values(micros).filter((v) => typeof v === 'number' && !Number.isNaN(v)).length : 0,
        ...classify(food, conflicts.get(p.id) ?? []),
      });
    }
    return items;
  }

  /** GET admin/worklist */
  async worklist(q: { status: string | null; micronutrients: string | null; form: string | null; categoryId: number | null; q: string | null; page: number; limit: number }) {
    const items = await this.items();
    const wanted = q.status ? [q.status] : NEEDS_WORK;
    const counts = zeroCounts(STATUSES);
    for (const item of items) counts[item.status]++;
    const byStatus = items.filter(
      (item) => wanted.includes(item.status) && (!q.micronutrients || item.micronutrientCount > 0 === (q.micronutrients === 'PRESENT')),
    );
    const forms = zeroCounts(['PACKAGED', 'LOOSE_OR_FRESH', 'LOOSE', 'FRESH_PREPARED', 'UNKNOWN']);
    for (const item of byStatus) {
      if (item.productForm === 'LOOSE' || item.productForm === 'FRESH_PREPARED') forms.LOOSE_OR_FRESH++;
      forms[item.productForm ?? 'UNKNOWN']++;
    }
    const byForm = byStatus.filter((item) => matchesForm(item.productForm, q.form));
    const filtered = searchItems(
      byForm.filter((item) => q.categoryId === null || item.categoryId === q.categoryId),
      q.q,
    ).sort((a, b) => b.storeCount - a.storeCount || localeCompare(a.name, b.name));
    return { counts, forms, categories: categoryCounts(byForm), ...paginate(filtered, q.page, q.limit) };
  }
}

/* ───────────── Review (Libraries/Nutrition/Review.php) ───────────── */

export const SOURCE_GROUPS: Record<string, string[]> = {
  USDA: ['USDA'],
  FATSECRET: ['FATSECRET'],
  FSSAI: ['PRODUCT_LABEL', 'OPEN_FOOD_FACTS'],
  EATPROTEIN: ['MANUAL', 'LAB_TESTED', 'LEGACY_IMPORT', 'ICMR_NIN', 'INDIAN_RECIPE', 'COMBO_CONTENTS'],
};

export function sourceGroup(source: string | null): string | null {
  for (const [group, sources] of Object.entries(SOURCE_GROUPS)) if (sources.includes(source ?? '')) return group;
  return null;
}

function reviewFromRow(r: Record<string, any>) {
  return {
    id: Number(r.id),
    productId: Number(r.product_id),
    status: r.status,
    note: r.note,
    source: r.source,
    score: NutritionDb.int(r.score),
    grade: r.grade,
    reviewedBy: r.reviewed_by,
    reviewedByName: r.reviewed_by_name,
    createdAt: NutritionDb.iso(r.created_at),
  };
}

/** Expert review of nutrition data (approve / reject). */
@Injectable()
export class ReviewService {
  constructor(
    private readonly db: NutritionDb,
    private readonly worklist: WorklistService,
    private readonly profiles: ProfilesRepo,
    private readonly shop: ShopRepo,
    private readonly catalog: CatalogService,
    private readonly combos: CombosService,
  ) {}

  /** GET admin/reviews */
  async list(q: { review: string; source: string | null; categoryId: number | null; q: string | null; page: number; limit: number }) {
    const items = await this.worklist.items();
    const profiles = new Map((await this.profiles.all()).map((p) => [p.productId, p]));
    const rows: WorkItem[] = [];
    for (const item of items) {
      const profile = profiles.get(item.productId);
      if (!profile || item.status === 'NO_DATA') continue;
      rows.push({
        ...item,
        sourceGroup: sourceGroup(item.source),
        isVerified: profile.isVerified,
        review: profile.reviewStatus ?? 'PENDING',
        reviewNote: profile.reviewNote,
        reviewedByName: profile.reviewedByName,
        reviewedAt: profile.reviewedAt,
      });
    }
    const inReview = (r: WorkItem) => q.review === 'ALL' || r.review === q.review;
    const bySource = rows.filter((r) => !q.source || r.sourceGroup === q.source);
    const wanted = bySource.filter(inReview);
    const counts: Record<string, number> = { PENDING: 0, APPROVED: 0, REJECTED: 0, ALL: bySource.length };
    for (const r of bySource) counts[r.review] = (counts[r.review] ?? 0) + 1;
    const sourceCounts = zeroCounts(Object.keys(SOURCE_GROUPS));
    for (const r of rows) if (r.sourceGroup && inReview(r)) sourceCounts[r.sourceGroup]++;
    const categories = new Map<number, { id: number; name: string; count: number }>();
    for (const r of wanted) {
      const c = categories.get(r.categoryId) ?? { id: r.categoryId, name: r.categoryName, count: 0 };
      c.count++;
      categories.set(r.categoryId, c);
    }
    const categoryList = [...categories.values()].sort((a, b) => b.count - a.count);
    const time = (r: WorkItem) => (r.reviewedAt ? Math.floor(Date.parse(r.reviewedAt) / 1000) : 0);
    const filtered = searchItems(
      wanted.filter((r) => q.categoryId === null || r.categoryId === q.categoryId),
      q.q,
    ).sort((a, b) => time(b) - time(a) || b.storeCount - a.storeCount || localeCompare(a.name, b.name));
    return { counts, sourceCounts, categories: categoryList, ...paginate(filtered, q.page, q.limit) };
  }

  /** GET admin/products/:id/reviews */
  async history(productId: number) {
    return (await this.db.rows('SELECT * FROM nutrition_review WHERE product_id = ? ORDER BY created_at DESC, id DESC', [productId])).map(reviewFromRow);
  }

  /** POST admin/products/:id/review */
  async decide(productId: number, status: string, note: string | null, user: TokenUser) {
    const profile = await this.profiles.find(productId);
    if (!profile) throw ApiError.notFound(`Product ${productId} has no nutrition data to review`);
    const reviewedByName = user.name || (await this.shop.userName(user.sub));
    const health = healthOf(profile);
    const now = NutritionDb.now();
    const approved = status === 'APPROVED';
    const reviewNote = note === null || note.trim() === '' ? null : note.trim();
    const id = await this.db.transaction(async () => {
      const id = await this.db.insert('nutrition_review', {
        product_id: productId,
        status,
        note: reviewNote,
        source: profile.source,
        score: health.breakdown.score,
        grade: health.grade,
        reviewed_by: user.sub,
        reviewed_by_name: reviewedByName,
        created_at: now,
      });
      await this.db.exec(
        `UPDATE nutrition_profile SET review_status = ?, review_note = ?, reviewed_by = ?, reviewed_by_name = ?, reviewed_at = ?,
         is_verified = ?, verified_at = ?, needs_review = 0, updated_at = ? WHERE product_id = ?`,
        [status, reviewNote, user.sub, reviewedByName, now, approved ? 1 : 0, approved ? now : null, now, productId],
      );
      return id;
    });
    this.catalog.invalidate();
    await this.combos.recalculateContaining(productId, user.sub);
    return reviewFromRow((await this.db.row('SELECT * FROM nutrition_review WHERE id = ?', [id])) as Record<string, any>);
  }
}

/* ───────────── Intelligence (Libraries/Nutrition/Intelligence.php) ───────────── */

/** Data-health summary, rescoring and score-version comparison. */
@Injectable()
export class IntelligenceService {
  constructor(
    private readonly db: NutritionDb,
    private readonly worklist: WorklistService,
    private readonly profiles: ProfilesRepo,
    private readonly history: ScoreHistoryService,
    private readonly shop: ShopRepo,
  ) {}

  /** GET admin/intelligence */
  async summary() {
    const items = await this.worklist.items();
    const latest = await this.history.latest();
    const active = new Set(items.map((i) => i.productId));
    const profiles = (await this.profiles.all()).filter((p) => active.has(p.productId));
    const status = zeroCounts(STATUSES);
    for (const i of items) status[i.status]++;
    const confidence = zeroCounts(['HIGH', 'MEDIUM', 'LOW']);
    const grades = zeroCounts([...HealthScore.GRADES.map((g) => g.grade), 'UNRATED']);
    const completeness = { complete: 0, partial: 0, sparse: 0 };
    const byCategory: Record<string, number> = {};
    const categories = { declared: 0, inferred: 0, unknown: 0 };
    const sources: Record<string, number> = {};
    let multiSource = 0;
    let completenessSum = 0;
    for (const p of profiles) {
      const r = healthOf(p);
      confidence[r.confidence.level]++;
      grades[r.grade]++;
      completenessSum += r.dataCompleteness;
      if (r.dataCompleteness >= 80) completeness.complete++;
      else if (r.dataCompleteness >= 50) completeness.partial++;
      else completeness.sparse++;
      if (!r.foodCategory) categories.unknown++;
      else {
        categories[r.foodCategory.inferred ? 'inferred' : 'declared']++;
        byCategory[r.foodCategory.code] = (byCategory[r.foodCategory.code] ?? 0) + 1;
      }
      sources[p.source ?? ''] = (sources[p.source ?? ''] ?? 0) + 1;
      if (sourcesOf(p).length > 1) multiSource++;
    }
    const outdated = profiles.filter((p) => latest.get(p.productId)?.scoreVersion !== HealthScore.SCORE_VERSION).length;
    const count = profiles.length;
    const verified = (test: (p: Profile) => boolean) => profiles.filter(test).length;
    return {
      scoreVersion: HealthScore.SCORE_VERSION,
      products: { total: items.length, withNutrition: count, rated: count - grades.UNRATED, unrated: grades.UNRATED },
      status,
      confidence,
      grades,
      completeness: { ...completeness, average: count ? Math.round(completenessSum / count) : 0 },
      categories: { ...categories, byCategory: phpAssoc(byCategory) },
      sources: phpAssoc(sources),
      multiSource,
      verification: {
        verified: verified((p) => !!p.isVerified),
        expertApproved: verified((p) => p.reviewStatus === 'APPROVED'),
        expertRejected: verified((p) => p.reviewStatus === 'REJECTED'),
        autoFilledToCheck: verified((p) => !!p.needsReview),
      },
      history: { current: count - outdated, outdated },
    };
  }

  /** POST admin/rescore: records a score row for every profile not on the live version. */
  async rescore(userId: string | null) {
    const by = userId ?? 'rescore';
    const latest = await this.history.latest();
    const todo = (await this.profiles.all()).filter((p) => latest.get(p.productId)?.scoreVersion !== HealthScore.SCORE_VERSION);
    const changes: Array<{ productId: number; before: { score: number; grade: string } | null; after: { score: number; grade: string } }> = [];
    const rows: Record<string, any>[] = [];
    for (const p of todo) {
      const { row } = this.history.entry(p, 'RESCORE', by);
      const prev = latest.get(p.productId) ?? null;
      changes.push({ productId: p.productId, before: prev ? { score: prev.score, grade: prev.grade } : null, after: { score: row.score, grade: row.grade } });
      rows.push(row);
    }
    for (let i = 0; i < rows.length; i += 500) await this.db.insertMany('nutrition_score_history', rows.slice(i, i + 500));
    const moved = changes.filter((c) => c.before && c.before.score !== c.after.score);
    const regraded = changes.filter((c) => c.before && c.before.grade !== c.after.grade);
    const names = await this.shop.products(regraded.map((c) => c.productId));
    regraded.sort((a, b) => cmp(Math.abs(b.after.score - (b.before?.score ?? 0)) - Math.abs(a.after.score - (a.before?.score ?? 0))));
    return {
      scoreVersion: HealthScore.SCORE_VERSION,
      rescored: rows.length,
      scoreChanged: moved.length,
      gradeChanged: regraded.length,
      firstScored: changes.filter((c) => !c.before).length,
      regraded: regraded.slice(0, 50).map((c) => ({ ...c, name: names.get(c.productId)?.name ?? null })),
    };
  }

  /** GET admin/score-versions: live vs next score version, side by side. */
  async compareVersions() {
    const names = new Map((await this.worklist.items()).map((i) => [i.productId, i.name]));
    const rank = (grade: string) => HealthScore.GRADES.findIndex((g) => g.grade === grade);
    const micro = (r: Record<string, any>) => r.breakdown.positives.find((i: any) => i.code === 'MICRONUTRIENTS')?.points ?? 0;
    const rows: Array<Record<string, any>> = [];
    for (const p of await this.profiles.all()) {
      if (!names.has(p.productId)) continue;
      const live = healthOf(p, HealthScore.SCORE_VERSION);
      const next = healthOf(p, HealthScore.NEXT_SCORE_VERSION);
      rows.push({
        productId: p.productId,
        name: names.get(p.productId),
        live: { score: live.breakdown.score, grade: live.grade, micronutrientPoints: micro(live) },
        next: { score: next.breakdown.score, grade: next.grade, micronutrientPoints: micro(next) },
        micronutrientDensity: next.micronutrientDensity,
      });
    }
    const regraded = rows
      .filter((r) => r.live.grade !== r.next.grade)
      .sort((a, b) => cmp(Math.abs(b.next.score - b.live.score) - Math.abs(a.next.score - a.live.score)));
    return {
      live: HealthScore.SCORE_VERSION,
      next: HealthScore.NEXT_SCORE_VERSION,
      products: rows.length,
      scoreChanged: rows.filter((r) => r.live.score !== r.next.score).length,
      gradeUp: regraded.filter((r) => rank(r.next.grade) < rank(r.live.grade)).length,
      gradeDown: regraded.filter((r) => rank(r.next.grade) > rank(r.live.grade)).length,
      micronutrientsIncomplete: rows.filter((r) => !r.micronutrientDensity.complete).length,
      regraded,
    };
  }
}
