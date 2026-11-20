import { Module } from '@nestjs/common';
import { StoreController } from './store.controller';
import { StoreService } from './store.service';
import {
  StoreBannerController,
  StoreCategoryController,
  StoreLikeController,
  StoreRatingController,
  StoreRecentController,
  StoreSectionController,
} from './store-extras.controllers';

/** Stores and their banners, categories, sections, ratings and recent views. */
@Module({
  controllers: [
    StoreController,
    StoreBannerController,
    StoreCategoryController,
    StoreSectionController,
    StoreLikeController,
    StoreRatingController,
    StoreRecentController,
  ],
  providers: [StoreService],
  exports: [StoreService],
})
export class StoreModule {}
