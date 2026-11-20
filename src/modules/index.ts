import { CartModule } from './cart/cart.module';
import { CatalogModule } from './catalog/catalog.module';
import { HomeModule } from './home/home.module';
import { NutritionModule } from './nutrition/nutrition.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OrderModule } from './order/order.module';
import { ProductModule } from './product/product.module';
import { StoreModule } from './store/store.module';
import { UserModule } from './user/user.module';

/** Feature modules, in the order they were migrated. */
export const FEATURE_MODULES = [NotificationsModule, HomeModule, CatalogModule, StoreModule, ProductModule, UserModule, CartModule, OrderModule, NutritionModule, SubscriptionsModule];
