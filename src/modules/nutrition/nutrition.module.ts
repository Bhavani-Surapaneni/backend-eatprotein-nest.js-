import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { MemoryCache } from './core/memory-cache.service';
import { NutritionAuth } from './core/nutrition-auth.service';
import { NutritionDb } from './core/nutrition-db';
import { NutritionHttp, PublicRateLimitMiddleware } from './http/nutrition-http';
import {
  NutritionAccountController,
  NutritionAdminController,
  NutritionMeController,
  NutritionPhotoController,
  NutritionProductsController,
} from './http/nutrition.controllers';
import { IntelligenceService, ReviewService, WorklistService } from './services/admin.services';
import { CatalogService } from './services/catalog.service';
import { EnrichmentService } from './services/enrichment.service';
import { AccountsService, DiaryService, FamilyService, MyNutritionService, PhotoUrls, UserProfilesService } from './services/people.services';
import { CombosService, NutritionService, ScoreHistoryService } from './services/products.services';
import { ProfilesRepo, ShopRepo, SourceLinksRepo } from './services/repositories';
import { FamilyPacksService, RecipesService, StorefrontService } from './services/storefront.services';
import { FoodDataClients } from './sources/food-data.clients';

/**
 * The nutrition API under /nutrition (Config/NutritionRoutes.php): product
 * nutrition and health scores, the admin data tools (auto-fill from USDA /
 * Open Food Facts / FatSecret, review, combos, recipes), and the customer's
 * profile, food diary and family protein planner.
 */
@Module({
  controllers: [NutritionAccountController, NutritionProductsController, NutritionAdminController, NutritionMeController, NutritionPhotoController],
  providers: [
    NutritionDb,
    NutritionAuth,
    MemoryCache,
    NutritionHttp,
    PublicRateLimitMiddleware,
    FoodDataClients,
    ProfilesRepo,
    ShopRepo,
    SourceLinksRepo,
    CatalogService,
    ScoreHistoryService,
    CombosService,
    NutritionService,
    WorklistService,
    ReviewService,
    IntelligenceService,
    EnrichmentService,
    RecipesService,
    StorefrontService,
    FamilyPacksService,
    PhotoUrls,
    AccountsService,
    UserProfilesService,
    FamilyService,
    DiaryService,
    MyNutritionService,
  ],
  exports: [NutritionDb, NutritionAuth, MemoryCache, NutritionHttp, ShopRepo, EnrichmentService, AccountsService],
})
export class NutritionModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(PublicRateLimitMiddleware).forRoutes({ path: 'nutrition/protein-calculator', method: RequestMethod.ALL }, { path: 'nutrition/targets', method: RequestMethod.ALL });
  }
}
