import { Module } from '@nestjs/common';
import { PriceShareController, ProductController, ProductPriceController } from './product.controllers';
import { ProductService } from './product.service';

/** Products, prices, product images and tags, price-share configuration. */
@Module({
  controllers: [ProductController, ProductPriceController, PriceShareController],
  providers: [ProductService],
  exports: [ProductService],
})
export class ProductModule {}
