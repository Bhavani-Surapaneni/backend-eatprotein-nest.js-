import { Controller, Delete, Get, Logger, Param, Patch, Post, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Legacy, SkipApiKey } from '../../../common/http/legacy-route.decorator';
import { LegacyRequest } from '../../../common/http/legacy-request';
import { verifyPassword } from '../../../common/php/password';
import { AppConfig } from '../../../config/app-config';
import { ApiError } from '../core/api-error';
import * as Dto from '../core/dto';
import { Input } from '../core/input';
import * as MeDto from '../core/me-dto';
import { NUTRITION_REVIEW, NutritionAuth, PRODUCT_UPDATE } from '../core/nutrition-auth.service';
import { NutritionDb } from '../core/nutrition-db';
import { forCalculator } from '../engine/protein-calculator';
import { scoring } from '../engine/rules';
import { daily } from '../engine/targets-diet-portion';
import { FoodDataClients } from '../sources/food-data.clients';
import { IntelligenceService, ReviewService, WorklistService } from '../services/admin.services';
import { EnrichmentService } from '../services/enrichment.service';
import { AccountsService, badge, FamilyService, MyNutritionService, PhotoUrls, REMOVING_ACTIONS, UserProfilesService, DiaryService } from '../services/people.services';
import { CombosService, NutritionService } from '../services/products.services';
import { ShopRepo, SourceLinksRepo } from '../services/repositories';
import { ATTRIBUTES, FamilyPacksService, RecipesService, StorefrontService } from '../services/storefront.services';
import { body, DELETED, handle, LOGIN, num, NutritionHttp, query, SAVED } from './nutrition-http';

/* ───────────── Account (auth) ───────────── */

@Controller('nutrition')
export class NutritionAccountController {
  constructor(
    private readonly http: NutritionHttp,
    private readonly auth: NutritionAuth,
    private readonly db: NutritionDb,
    private readonly accounts: AccountsService,
    private readonly profiles: UserProfilesService,
    private readonly config: AppConfig,
  ) {}

  private userRow(where: string, binds: unknown[]) {
    return this.db.row(
      `SELECT u.id, u.name, u.email, u.phone, u.password, u.status, r.name AS role
       FROM user u LEFT JOIN role r ON r.id = u.role_id WHERE ${where} LIMIT 1`,
      binds,
    );
  }

  private issue(row: Record<string, any>) {
    if ((row.status ?? 'ACTIVE') !== 'ACTIVE') throw ApiError.forbidden('This account is not active');
    return this.auth.issue({ id: row.id, name: row.name || row.email || row.phone, role: row.role });
  }

  @Post('auth/login')
  login(@Legacy() req: LegacyRequest) {
    return handle(async () => {
      const input = new Input(body(req));
      const username = input.string('username', { required: true, notEmpty: true, max: 256 }) as string;
      const password = input.string('password', { required: true, notEmpty: true, max: 256 }) as string;
      input.done();
      const row = await this.userRow('(u.email = ? OR u.phone = ?)', [username.trim(), username.trim()]);
      if (!row || !row.password || !(await verifyPassword(password, row.password))) throw ApiError.unauthorized('Username or password is incorrect');
      return this.issue(row);
    }, LOGIN);
  }

  @Post('auth/firebase')
  firebase(@Legacy() req: LegacyRequest) {
    return handle(async () => {
      const input = new Input(body(req));
      const idToken = input.string('idToken', { required: true, notEmpty: true }) as string;
      const osType = input.oneOf('osType', ['ANDROID', 'IOS', 'WEB']);
      input.done();
      let phone: string;
      try {
        phone = String((await this.verifyIdToken(idToken)).phone_number ?? '');
      } catch {
        throw ApiError.unauthorized('Invalid or expired Firebase token');
      }
      const digits = phone.replace(/\D/g, '').slice(-10);
      if (digits.length !== 10) throw ApiError.unauthorized('The Firebase account has no phone number');
      const row = await this.accounts.findOrCreateForPhone(digits, osType);
      const token = this.issue(row);
      const userId = String(row.id);
      if ((await this.profiles.selfId(userId)) === null) await this.profiles.syncSelf(userId);
      return { ...token, onboarding: { accountCreated: row.created, ...(await this.profiles.onboarding(userId)) } };
    }, LOGIN);
  }

  private async verifyIdToken(idToken: string): Promise<Record<string, unknown>> {
    const { cert, getApps, initializeApp } = await import('firebase-admin/app');
    const { getAuth } = await import('firebase-admin/auth');
    const file = this.config.firebase.serviceAccountPath;
    if (!file) throw new Error('nutrition.firebaseServiceAccount is not set');
    const app = getApps().find((a) => a.name === 'nutrition-auth') ?? initializeApp({ credential: cert(JSON.parse(readFileSync(file, 'utf8'))) }, 'nutrition-auth');
    return (await getAuth(app).verifyIdToken(idToken)) as unknown as Record<string, unknown>;
  }

  @Get('auth/me')
  me(@Legacy() req: LegacyRequest) {
    return handle(() => {
      const user = this.http.user(req);
      return { id: user.sub, name: user.name, role: user.role, permissions: user.permissions };
    });
  }
}

/* ───────────── Products, foods, calculators, recipes, storefront ───────────── */

@Controller('nutrition')
export class NutritionProductsController {
  constructor(
    private readonly http: NutritionHttp,
    private readonly nutrition: NutritionService,
    private readonly recipes: RecipesService,
    private readonly storefront: StorefrontService,
    private readonly people: MyNutritionService,
  ) {}

  @Get('products')
  batch(@Legacy() req: LegacyRequest) {
    return handle(() => this.nutrition.getProducts(Dto.batchIds(query(req)) as number[]));
  }

  @Get('products/:id')
  show(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => this.nutrition.getProduct(num(id), Dto.storeIdQuery(query(req))));
  }

  @Get('products/:id/portion')
  portion(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => this.nutrition.portion(num(id), Dto.portionQuery(query(req))));
  }

  @Get('products/:id/recipes')
  productRecipes(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => this.recipes.forProduct(num(id), Dto.productRecipes(query(req))));
  }

  @Get('recipes/:id')
  recipe(@Param('id') id: string) {
    return handle(() => this.recipes.get(num(id)));
  }

  @Get('foods')
  foods(@Legacy() req: LegacyRequest) {
    return handle(() => this.nutrition.listFoods(Dto.listFoods(query(req))));
  }

  @Post('meals/calculate')
  calculateMeal(@Legacy() req: LegacyRequest) {
    return handle(() => this.nutrition.calculateMeal(Dto.calculateMeal(body(req)) as any));
  }

  @Post('targets')
  targets(@Legacy() req: LegacyRequest) {
    return handle(() => daily(Dto.targets(body(req)) as any));
  }

  @Post('protein-calculator')
  calculator(@Legacy() req: LegacyRequest) {
    return handle(() => forCalculator(Dto.proteinCalculator(body(req)) as any));
  }

  @Post('protein')
  saveProtein(@Legacy() req: LegacyRequest) {
    return handle(async () => {
      const data = body(req);
      const userId = await this.http.customerId(req, data.userId ?? null);
      delete data.userId;
      return this.people.savePerson(userId, MeDto.person(data, badge));
    }, SAVED);
  }

  @Get('protein')
  protein(@Legacy() req: LegacyRequest) {
    return handle(async () => {
      const q = query(req);
      // A guest (no login token, no userId) has no saved people yet: an empty list, not an error.
      const guest = req.header('Authorization').trim() === '' && (q.userId === undefined || q.userId === null || String(q.userId).trim() === '');
      if (guest) {
        delete q.userId;
        Dto.dayQuery(q);
        return [];
      }
      const userId = await this.http.customerId(req, q.userId ?? null);
      delete q.userId;
      return this.people.people(userId, Dto.dayQuery(q));
    });
  }

  @Get('storefront/stores/:storeId/products')
  shopProducts(@Legacy() req: LegacyRequest, @Param('storeId') storeId: string) {
    return handle(() => this.storefront.listProducts(num(storeId), Dto.shopProducts(query(req))));
  }

  @Get('storefront/stores/:storeId/products/:productId')
  shopProduct(@Legacy() req: LegacyRequest, @Param('storeId') storeId: string, @Param('productId') productId: string) {
    return handle(() => this.storefront.getProduct(num(storeId), num(productId), Dto.shopProduct(query(req)) as any));
  }

  /* admin: product nutrition */

  @Put('products/:id')
  save(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      const user = this.http.requireAny(req, PRODUCT_UPDATE, NUTRITION_REVIEW);
      return this.nutrition.upsert(productId, Dto.upsertProductNutrition(body(req)), user);
    }, SAVED);
  }

  @Get('products/:id/score-history')
  history(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      this.http.requireAny(req, PRODUCT_UPDATE, NUTRITION_REVIEW);
      return this.nutrition.scoreHistory(productId);
    });
  }

  @Post('score/preview')
  preview(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAny(req, PRODUCT_UPDATE, NUTRITION_REVIEW);
      return this.nutrition.previewScore(Dto.scorePreview(body(req)));
    });
  }
}

/* ───────────── Admin ───────────── */

@Controller('nutrition/admin')
export class NutritionAdminController {
  constructor(
    private readonly http: NutritionHttp,
    private readonly config: AppConfig,
    private readonly db: NutritionDb,
    private readonly worklist: WorklistService,
    private readonly clients: FoodDataClients,
    private readonly enrichment: EnrichmentService,
    private readonly nutrition: NutritionService,
    private readonly sourceLinks: SourceLinksRepo,
    private readonly intelligence: IntelligenceService,
    private readonly shop: ShopRepo,
    private readonly reviews: ReviewService,
    private readonly combos: CombosService,
    private readonly recipes: RecipesService,
    private readonly packs: FamilyPacksService,
    private readonly auth: NutritionAuth,
  ) {}

  @Get('worklist')
  worklistView(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.worklist.worklist(Dto.worklist(query(req)) as any);
    });
  }

  @Get('lookup/barcode/:barcode')
  lookupBarcode(@Legacy() req: LegacyRequest, @Param('barcode') barcode: string) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.clients.offLookup(String(barcode));
    });
  }

  @Post('lookup')
  lookup(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.enrichment.lookupForProduct(Dto.lookup(body(req)));
    });
  }

  @Post('estimate-from-ingredients')
  estimate(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.enrichment.estimateFromIngredients(Dto.estimateRecipe(body(req)));
    });
  }

  @Post('products/:id/auto-fill')
  autoFill(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      const user = this.http.requireAll(req, PRODUCT_UPDATE);
      const dto = Dto.autoFill(body(req));
      return this.enrichment.autoFill(productId, { barcode: dto.barcode, sourceRecordId: dto.sourceRecordId, force: dto.force, userId: user.sub });
    });
  }

  @Get('auto-fill/batch')
  batchProgress(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.enrichment.batchProgress(Math.trunc(this.config.nutrition.batchSecondsPerRequest));
    });
  }

  @Post('auto-fill/batch')
  startBatch(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.enrichment.startBatch(Dto.startBatch(body(req)));
    });
  }

  @Post('auto-fill/batch/cancel')
  cancelBatch(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.enrichment.cancelBatch();
    });
  }

  @Get('products/:id')
  product(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      this.http.requireAny(req, PRODUCT_UPDATE, NUTRITION_REVIEW);
      return this.nutrition.adminProduct(productId);
    });
  }

  @Get('products/:id/sources')
  sources(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      this.http.requireAny(req, PRODUCT_UPDATE, NUTRITION_REVIEW);
      return this.sourceLinks.comparison(productId);
    });
  }

  @Delete('products/:id/sources/:recordId')
  unlinkSource(@Legacy() req: LegacyRequest, @Param('id') id: string, @Param('recordId') recordId: string) {
    return handle(async () => {
      const productId = num(id);
      const record = num(recordId);
      const user = this.http.requireAll(req, PRODUCT_UPDATE);
      await this.sourceLinks.unlink(productId, record);
      await this.enrichment.remerge(productId, user.sub);
      return this.sourceLinks.comparison(productId);
    }, DELETED);
  }

  @Get('products/:id/shop-details')
  shopDetails(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.readShopDetails(productId);
    });
  }

  @Put('products/:id/shop-details')
  saveShopDetails(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const productId = num(id);
      this.http.requireAll(req, PRODUCT_UPDATE);
      if (!(await this.shop.findProduct(productId))) throw ApiError.notFound(`Product ${productId} not found`);
      const input = new Input(body(req));
      const tags = input.list('qualityTags', {
        max: 10,
        each: (t) => (typeof t === 'string' && [...t].length <= 40 ? null : 'each value must be a string of at most 40 characters'),
      });
      const attributes = input.list('attributes', {
        unique: true,
        each: (a) => (ATTRIBUTES.includes(a as string) ? null : `each value must be one of: ${ATTRIBUTES.join(', ')}`),
      });
      const row = {
        local_name: input.string('localName', { max: 255 }),
        badge: input.string('badge', { max: 60 }),
        quality_tags: NutritionDb.json(tags ?? []),
        attributes: NutritionDb.json(attributes ?? []),
        updated_at: NutritionDb.now(),
      };
      input.done();
      if (await this.db.row('SELECT product_id FROM nutrition_product_shop WHERE product_id = ?', [productId])) {
        await this.db.db.knex('nutrition_product_shop').where('product_id', productId).update(row);
      } else {
        await this.db.insert('nutrition_product_shop', { ...row, product_id: productId });
      }
      return this.readShopDetails(productId);
    }, SAVED);
  }

  private async readShopDetails(id: number) {
    const r = await this.db.row('SELECT * FROM nutrition_product_shop WHERE product_id = ?', [id]);
    return {
      productId: id,
      localName: r?.local_name ?? null,
      qualityTags: NutritionDb.decode(r?.quality_tags ?? null) ?? [],
      attributes: NutritionDb.decode(r?.attributes ?? null) ?? [],
      badge: r?.badge ?? null,
    };
  }

  @Get('intelligence/summary')
  summary(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAny(req, PRODUCT_UPDATE, NUTRITION_REVIEW);
      return this.intelligence.summary();
    });
  }

  @Post('intelligence/rescore')
  rescore(@Legacy() req: LegacyRequest) {
    return handle(() => {
      const user = this.http.requireAll(req, PRODUCT_UPDATE);
      return this.intelligence.rescore(user.sub);
    });
  }

  @Get('intelligence/compare')
  compare(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAny(req, PRODUCT_UPDATE, NUTRITION_REVIEW);
      return this.intelligence.compareVersions();
    });
  }

  @Get('rules')
  rules(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAny(req, PRODUCT_UPDATE, NUTRITION_REVIEW);
      return scoring();
    });
  }

  @Get('data-quality')
  dataQuality(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.nutrition.dataQuality(Dto.dataQuality(query(req)) as any);
    });
  }

  /* reviews */

  @Get('reviews')
  reviewList(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAny(req, NUTRITION_REVIEW, PRODUCT_UPDATE);
      return this.reviews.list(Dto.reviews(query(req)) as any);
    });
  }

  @Get('reviews/:id')
  reviewHistory(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      this.http.requireAny(req, NUTRITION_REVIEW, PRODUCT_UPDATE);
      return this.reviews.history(productId);
    });
  }

  @Post('reviews/:id/approve')
  approve(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      const user = this.http.user(req);
      this.auth.requireReviewer(user);
      return this.reviews.decide(productId, 'APPROVED', Dto.reviewNote(body(req), false), user);
    }, SAVED);
  }

  @Post('reviews/:id/reject')
  reject(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      const user = this.http.user(req);
      this.auth.requireReviewer(user);
      return this.reviews.decide(productId, 'REJECTED', Dto.reviewNote(body(req), true), user);
    }, SAVED);
  }

  /* combos */

  @Get('combo-products')
  comboProducts(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.combos.searchProducts(Dto.comboProductSearch(query(req)));
    });
  }

  @Post('combos/preview')
  comboPreview(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAny(req, PRODUCT_UPDATE, NUTRITION_REVIEW);
      return this.combos.calculate(Dto.previewCombo(body(req)) as any);
    });
  }

  @Get('combos/:id')
  combo(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      this.http.requireAny(req, PRODUCT_UPDATE, NUTRITION_REVIEW);
      return this.combos.get(productId);
    });
  }

  @Put('combos/:id')
  saveCombo(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const productId = num(id);
      const user = this.http.requireAll(req, PRODUCT_UPDATE);
      return this.combos.save(productId, Dto.saveCombo(body(req)) as any, user);
    }, SAVED);
  }

  @Delete('combos/:id')
  removeCombo(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const productId = num(id);
      this.http.requireAll(req, PRODUCT_UPDATE);
      await this.combos.remove(productId);
      return null;
    }, DELETED);
  }

  /* recipes */

  @Get('recipes')
  recipeList(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.recipes.list(Dto.listRecipes(query(req)) as any);
    });
  }

  @Post('recipes')
  createRecipe(@Legacy() req: LegacyRequest) {
    return handle(() => {
      const user = this.http.requireAll(req, PRODUCT_UPDATE);
      return this.recipes.create(Dto.recipe(body(req), false), user);
    }, SAVED);
  }

  @Patch('recipes/:id')
  updateRecipe(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const recipeId = num(id);
      const user = this.http.requireAll(req, PRODUCT_UPDATE);
      return this.recipes.update(recipeId, Dto.recipe(body(req), true), user);
    }, SAVED);
  }

  @Delete('recipes/:id')
  removeRecipe(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const recipeId = num(id);
      const user = this.http.requireAll(req, PRODUCT_UPDATE);
      await this.recipes.remove(recipeId, user);
      return null;
    }, DELETED);
  }

  /* family packs */

  @Get('family-packs')
  familyPacks(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.packs.all();
    });
  }

  @Put('family-packs')
  saveFamilyPacks(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.http.requireAll(req, PRODUCT_UPDATE);
      return this.packs.replace(Dto.familyPacks(body(req)));
    }, SAVED);
  }
}

/* ───────────── Me: profile, diary, family ───────────── */

const LOG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function logId(id: string): string {
  if (!LOG_ID.test(id)) throw ApiError.badRequest('Validation failed (uuid is expected)');
  return id.toLowerCase();
}

@Controller('nutrition/me')
export class NutritionMeController {
  constructor(
    private readonly http: NutritionHttp,
    private readonly profiles: UserProfilesService,
    private readonly diary: DiaryService,
    private readonly family: FamilyService,
    private readonly my: MyNutritionService,
  ) {}

  @Get()
  overview(@Legacy() req: LegacyRequest) {
    return handle(() => this.my.overview(this.http.user(req).sub, Dto.dayQuery(query(req))));
  }

  @Post()
  command(@Legacy() req: LegacyRequest) {
    let message: string = SAVED;
    return handle(
      () => {
        const userId = this.http.user(req).sub;
        const multipart = this.http.multipart(req);
        const cmd = MeDto.command(multipart ? (req.getPost() ?? {}) : body(req), multipart);
        if (REMOVING_ACTIONS.includes(cmd.action)) message = DELETED;
        return this.my.run(userId, cmd, multipart ? req.getFile('photo') : null);
      },
      () => message,
    );
  }

  @Get('profile')
  profile(@Legacy() req: LegacyRequest) {
    return handle(async () => {
      const user = this.http.user(req);
      const profile = await this.profiles.tryGet(user.sub);
      return this.profiles.forApi({ profile: await this.profiles.find(user.sub), ...(profile.missingFields ? { profileIncomplete: profile } : profile) });
    });
  }

  @Put('profile')
  saveProfile(@Legacy() req: LegacyRequest) {
    return handle(() => this.profiles.save(this.http.user(req).sub, Dto.userProfile(body(req))), SAVED);
  }

  @Get('targets')
  targets(@Legacy() req: LegacyRequest) {
    return handle(async () => {
      const profile = await this.profiles.get(this.http.user(req).sub);
      const bodyProfile = profile.body as Record<string, any>;
      return {
        targets: profile.targets,
        targetsUnavailable: profile.targetsUnavailable,
        goal: bodyProfile.goal,
        activityLevel: bodyProfile.activityLevel,
        diet: profile.diet,
        assumed: profile.assumed,
      };
    });
  }

  @Get('health-summary')
  healthSummary(@Legacy() req: LegacyRequest) {
    return handle(() => this.my.health(this.http.user(req).sub, Dto.dayQuery(query(req))));
  }

  @Get('day')
  day(@Legacy() req: LegacyRequest) {
    return handle(() => this.diary.day(this.http.user(req).sub, Dto.dayQuery(query(req))));
  }

  @Get('trends')
  trends(@Legacy() req: LegacyRequest) {
    return handle(() => this.diary.trends(this.http.user(req).sub, Dto.trends(query(req))));
  }

  @Get('recommendations')
  recommendations(@Legacy() req: LegacyRequest) {
    return handle(() => this.diary.recommendations(this.http.user(req).sub, Dto.recommendations(query(req))));
  }

  @Post('logs')
  log(@Legacy() req: LegacyRequest) {
    return handle(() => this.diary.log(this.http.user(req).sub, Dto.createFoodLog(body(req))), SAVED);
  }

  @Patch('logs/:id')
  updateLog(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => this.diary.update(this.http.user(req).sub, logId(id), Dto.updateFoodLog(body(req))), SAVED);
  }

  @Delete('logs/:id')
  removeLog(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      await this.diary.remove(this.http.user(req).sub, logId(id));
      return null;
    }, DELETED);
  }

  @Get('family')
  familyIndex(@Legacy() req: LegacyRequest) {
    return handle(() => this.my.familyView(this.http.user(req).sub, Dto.dayQuery(query(req))));
  }

  @Get('family/planner')
  planner(@Legacy() req: LegacyRequest) {
    return handle(() => this.family.planner(this.http.user(req).sub, Dto.dayQuery(query(req))));
  }

  @Post('family')
  addMember(@Legacy() req: LegacyRequest) {
    let message: string = SAVED;
    return handle(
      () => {
        const userId = this.http.user(req).sub;
        const multipart = this.http.multipart(req);
        const data = multipart ? (req.getPost() ?? {}) : body(req);
        if (!multipart && !('action' in data)) return this.family.create(userId, Dto.familyMember(data, false));
        const cmd = MeDto.command(data, multipart);
        if (REMOVING_ACTIONS.includes(cmd.action)) message = DELETED;
        return this.my.runFamily(userId, cmd, multipart ? req.getFile('photo') : null);
      },
      () => message,
    );
  }

  @Put('family/goal')
  goal(@Legacy() req: LegacyRequest) {
    return handle(() => {
      const dto = Dto.familyGoal(body(req));
      return this.family.setGoal(this.http.user(req).sub, dto.proteinGoal);
    }, SAVED);
  }

  @Patch('family/:id')
  editMember(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const memberId = num(id);
      return this.family.update(this.http.user(req).sub, memberId, Dto.familyMember(body(req), true));
    }, SAVED);
  }

  @Delete('family/:id')
  removeMember(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const memberId = num(id);
      const userId = this.http.user(req).sub;
      await this.family.remove(userId, memberId);
      return this.family.summary(userId);
    }, DELETED);
  }

  @Post('family/:id/photo')
  uploadPhoto(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const memberId = num(id);
      return this.family.setPhoto(this.http.user(req).sub, memberId, req.getFile('photo'));
    }, SAVED);
  }

  @Delete('family/:id/photo')
  removePhoto(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      const memberId = num(id);
      return this.family.removePhoto(this.http.user(req).sub, memberId);
    }, DELETED);
  }
}

/* ───────────── Family photos (signed links; no api-access-key, as FamilyPhoto extended Controller) ───────────── */

const PHOTO_TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

@SkipApiKey()
@Controller('nutrition/photo')
export class NutritionPhotoController {
  private readonly logger = new Logger('FamilyPhoto');

  constructor(
    private readonly family: FamilyService,
    private readonly photos: PhotoUrls,
  ) {}

  @Get(':id')
  async show(@Legacy() req: LegacyRequest, @Param('id') memberId: string, @Res() res: Response): Promise<void> {
    const id = num(memberId);
    const expires = req.getGet('exp');
    const photo = id > 0 ? await this.family.storedPhoto(id) : null;
    const type = photo ? (PHOTO_TYPES[path.extname(photo.file).slice(1).toLowerCase()] ?? null) : null;
    if (!photo || !type || !this.photos.isValid(id, photo.path, expires, req.getGet('sig'))) {
      res
        .status(404)
        .type('application/json')
        .send(JSON.stringify({ status: false, statusCode: 404, responseCode: 404, result: null, message: 'Photo not found or link expired', errorCode: 'NOT_FOUND', errors: null }));
      return;
    }
    const maxAge = Math.max(0, parseInt(String(expires), 10) - Math.floor(Date.now() / 1000));
    let data: Buffer;
    try {
      data = readFileSync(photo.file);
    } catch (e) {
      this.logger.warn(`Photo ${id} unreadable: ${(e as Error).message}`);
      res.status(404).end();
      return;
    }
    res.status(200).type(type).set('Cache-control', `private, max-age=${maxAge}`).set('X-Content-Type-Options', 'nosniff').send(data);
  }
}
