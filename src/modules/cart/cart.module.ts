import { Module } from '@nestjs/common';
import { CartController, PromoCodeController, RatingsController, WishlistController } from './cart.controllers';
import { CartService } from './cart.service';

/** Cart and checkout totals, wish list, ratings, promo codes. */
@Module({
  controllers: [CartController, WishlistController, RatingsController, PromoCodeController],
  providers: [CartService],
  exports: [CartService],
})
export class CartModule {}
