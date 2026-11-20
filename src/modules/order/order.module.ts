import { Module } from '@nestjs/common';
import { CartModule } from '../cart/cart.module';
import { UserModule } from '../user/user.module';
import { OrderController } from './order.controller';
import { OrderService } from './order.service';
import { PaymentReportService, PaymentsController } from './payments.controller';

/** Orders (placing, status changes, cancellation, wallet refunds) and payment reports. */
@Module({
  imports: [CartModule, UserModule],
  controllers: [OrderController, PaymentsController],
  providers: [OrderService, PaymentReportService],
  exports: [OrderService],
})
export class OrderModule {}
