import { Module } from '@nestjs/common';
import { BannerController, BannerService, SectionController, SectionService } from './banner-section.controllers';
import { AppVersionController, BrandController, UomController } from './brand-uom-version.controllers';
import { CategoryController } from './category.controller';
import { CategoryService } from './category.service';
import { SubCategoryController, SubCategoryService } from './sub-category.controller';
import { TagController, TagService } from './tag.controller';

/** Catalog: categories, sub-categories, brands, units, tags, banners, sections, app versions. */
@Module({
  controllers: [
    CategoryController,
    SubCategoryController,
    BrandController,
    UomController,
    AppVersionController,
    TagController,
    BannerController,
    SectionController,
  ],
  providers: [CategoryService, SubCategoryService, TagService, BannerService, SectionService],
  exports: [TagService, SectionService],
})
export class CatalogModule {}
