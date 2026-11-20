import { Module } from '@nestjs/common';
import { NutritionModule } from '../nutrition/nutrition.module';
import { SubscriptionDto } from './subscription-dto';
import { SubscriptionAdminController, SubscriptionsController, SubscriptionStoreController } from './subscriptions.controllers';
import {
  DeliveriesService,
  GatewayService,
  NotifierService,
  PlansService,
  PricingService,
  SchedulerService,
  StoreSubscriptionsService,
  SubscriptionAdminService,
  SubscriptionOrdersService,
  SubscriptionsService,
} from './subscriptions.services';

/**
 * Recurring deliveries under /subscriptions (Config/SubscriptionRoutes.php):
 * prepaid N-delivery plans paid with Razorpay, store acceptance, skip / pause,
 * holidays, and the scheduler that turns each day into a normal store order.
 */
@Module({
  imports: [NutritionModule],
  controllers: [SubscriptionAdminController, SubscriptionStoreController, SubscriptionsController],
  providers: [
    SubscriptionDto,
    PricingService,
    DeliveriesService,
    GatewayService,
    NotifierService,
    PlansService,
    SubscriptionOrdersService,
    SubscriptionsService,
    StoreSubscriptionsService,
    SubscriptionAdminService,
    SchedulerService,
  ],
  exports: [SchedulerService],
})
export class SubscriptionsModule {}
