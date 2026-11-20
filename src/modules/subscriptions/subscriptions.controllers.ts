import { Controller, Delete, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { Legacy } from '../../common/http/legacy-route.decorator';
import { LegacyRequest } from '../../common/http/legacy-request';
import { AppConfig } from '../../config/app-config';
import { ApiError } from '../nutrition/core/api-error';
import { Input } from '../nutrition/core/input';
import { PRODUCT_UPDATE } from '../nutrition/core/nutrition-auth.service';
import { body as jsonBody, DELETED, handle, NutritionHttp, query as queryOf, SAVED } from '../nutrition/http/nutrition-http';
import * as Schedule from './schedule';
import { SubscriptionDto } from './subscription-dto';
import { PlansService, SchedulerService, StoreSubscriptionsService, SubscriptionAdminService, SubscriptionsService } from './subscriptions.services';

/* Static paths are declared before ":id", and the admin/store controllers before the customer one (Config/SubscriptionRoutes.php order). */

@Controller('subscriptions/admin')
export class SubscriptionAdminController {
  constructor(
    private readonly http: NutritionHttp,
    private readonly dto: SubscriptionDto,
    private readonly admin: SubscriptionAdminService,
    private readonly scheduler: SchedulerService,
  ) {}

  private staff(req: LegacyRequest): void {
    this.http.requireAll(req, PRODUCT_UPDATE);
  }

  @Get('time-slots')
  timeSlots(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.staff(req);
      return this.admin.timeSlots();
    });
  }

  @Post('time-slots')
  createTimeSlot(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.staff(req);
      return this.admin.createTimeSlot(this.dto.timeSlot(jsonBody(req), false));
    }, SAVED);
  }

  @Patch('time-slots/:id')
  updateTimeSlot(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      this.staff(req);
      if (!SubscriptionDto.isUuid(id)) throw ApiError.notFound('Time slot not found');
      return this.admin.updateTimeSlot(id.toLowerCase(), this.dto.timeSlot(jsonBody(req), true));
    }, SAVED);
  }

  @Get('holidays')
  holidays(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.staff(req);
      return this.admin.holidays(this.dto.holidayQuery(queryOf(req), Schedule.today()));
    });
  }

  @Post('holidays')
  addHoliday(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.staff(req);
      return this.admin.addHoliday(this.dto.holiday(jsonBody(req)));
    }, SAVED);
  }

  @Delete('holidays/:id')
  removeHoliday(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(() => {
      this.staff(req);
      if (!SubscriptionDto.isUuid(id)) throw ApiError.notFound('Holiday not found');
      return this.admin.removeHoliday(id.toLowerCase());
    }, DELETED);
  }

  @Get('deliveries')
  deliveries(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.staff(req);
      return this.admin.deliveriesSheet(this.dto.adminDeliveries(queryOf(req), Schedule.today()));
    });
  }

  @Post('scheduler/run')
  runScheduler(@Legacy() req: LegacyRequest) {
    return handle(() => {
      this.staff(req);
      return this.scheduler.run();
    });
  }
}

/** The store app: storeId comes in the body or the query, as in Controllers/Subscriptions/Store.php. */
@Controller('subscriptions/store')
export class SubscriptionStoreController {
  constructor(
    private readonly dto: SubscriptionDto,
    private readonly store: StoreSubscriptionsService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  private async storeId(req: LegacyRequest): Promise<number> {
    const raw = jsonBody(req);
    const input = new Input({ storeId: raw.storeId ?? req.getGet('storeId') });
    const id = input.int('storeId', { required: true, positive: true, query: true }) as number;
    input.done();
    await this.store.assertStore(id);
    return id;
  }

  private body(req: LegacyRequest) {
    const b = jsonBody(req);
    delete b.storeId;
    return b;
  }

  private query(req: LegacyRequest) {
    const q = queryOf(req);
    delete q.storeId;
    return q;
  }

  @Get('counts')
  counts(@Legacy() req: LegacyRequest) {
    return handle(async () => this.store.counts(await this.storeId(req)));
  }

  @Get()
  index(@Legacy() req: LegacyRequest) {
    return handle(async () => this.subscriptions.forStore(await this.storeId(req), this.dto.listQuery(this.query(req))));
  }

  @Get(':id')
  show(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => this.subscriptions.storeDetails(await this.storeId(req), SubscriptionDto.id(id)));
  }

  @Patch(':id/accept')
  accept(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const storeId = await this.storeId(req);
      const input = new Input(this.body(req));
      input.rejectUnknown([]);
      input.done();
      return this.store.accept(storeId, SubscriptionDto.id(id));
    }, 'Subscription accepted. The customer has been notified');
  }

  @Patch(':id/reject')
  reject(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const storeId = await this.storeId(req);
      return this.store.reject(storeId, SubscriptionDto.id(id), this.dto.cancel(this.body(req)));
    }, 'Subscription rejected. The customer gets a full refund');
  }
}

/** The customer app: the signed-in user, or `userId` in the body / query. */
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(
    private readonly http: NutritionHttp,
    private readonly config: AppConfig,
    private readonly dto: SubscriptionDto,
    private readonly subscriptions: SubscriptionsService,
    private readonly plans: PlansService,
  ) {}

  private async userId(req: LegacyRequest): Promise<number> {
    const raw = jsonBody(req);
    return parseInt(await this.http.customerId(req, raw.userId ?? req.getGet('userId')), 10);
  }

  private body(req: LegacyRequest) {
    const b = jsonBody(req);
    delete b.userId;
    return b;
  }

  private query(req: LegacyRequest) {
    const q = queryOf(req);
    delete q.userId;
    return q;
  }

  @Get('time-slots')
  timeSlots() {
    return handle(async () => ({
      timeSlots: await this.subscriptions.timeSlots(),
      weekdays: Schedule.weekdayOptions(),
      plans: this.config.planSizes().map((n) => ({ deliveries: n, label: `${n} deliveries` })),
      scheduleTypes: [
        { value: 'EVERY_DAY', label: 'Every day' },
        { value: 'ALTERNATE_DAYS', label: 'Alternate days' },
        { value: 'SELECTED_DAYS', label: 'Selected days' },
      ],
      changeCutoff: this.config.subscription.cutoffTime,
      paymentMethod: 'ONLINE',
    }));
  }

  @Get('tomorrow')
  tomorrow(@Legacy() req: LegacyRequest) {
    return handle(async () => this.subscriptions.tomorrow(await this.userId(req)));
  }

  @Post('preview')
  preview(@Legacy() req: LegacyRequest) {
    return handle(async () => this.subscriptions.preview(await this.userId(req), this.dto.create(this.body(req))));
  }

  @Get('my')
  mine(@Legacy() req: LegacyRequest) {
    return handle(async () => this.subscriptions.mine(await this.userId(req), this.dto.listQuery(this.query(req))));
  }

  @Post()
  create(@Legacy() req: LegacyRequest) {
    return handle(async () => this.subscriptions.create(await this.userId(req), this.dto.create(this.body(req))), 'Subscription created. Complete the payment to start it');
  }

  @Get(':id')
  show(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => this.subscriptions.details(await this.userId(req), SubscriptionDto.id(id)));
  }

  @Put(':id')
  update(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const userId = await this.userId(req);
      return this.subscriptions.update(userId, SubscriptionDto.id(id), this.dto.update(this.body(req)));
    }, 'Subscription updated successfully');
  }

  @Patch(':id/pause')
  pause(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const userId = await this.userId(req);
      return this.subscriptions.pause(userId, SubscriptionDto.id(id), this.dto.pause(this.body(req)));
    }, 'Subscription paused');
  }

  @Patch(':id/resume')
  resume(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => this.subscriptions.resume(await this.userId(req), SubscriptionDto.id(id)), 'Subscription resumed');
  }

  @Patch(':id/cancel')
  cancel(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const userId = await this.userId(req);
      return this.subscriptions.cancel(userId, SubscriptionDto.id(id), this.dto.cancel(this.body(req)));
    }, 'Subscription cancelled');
  }

  @Post(':id/skip')
  skip(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const userId = await this.userId(req);
      return this.subscriptions.skip(userId, SubscriptionDto.id(id), this.dto.skip(this.body(req)));
    }, 'Delivery skipped');
  }

  @Post(':id/unskip')
  unskip(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const userId = await this.userId(req);
      return this.subscriptions.unskip(userId, SubscriptionDto.id(id), this.dto.skip(this.body(req), false));
    }, 'Delivery scheduled again');
  }

  @Post(':id/payment/confirm')
  confirmPayment(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const userId = await this.userId(req);
      const sid = SubscriptionDto.id(id);
      await this.plans.confirm(userId, sid, this.dto.confirmPayment(this.body(req)));
      return this.subscriptions.details(userId, sid);
    }, 'Payment received. Your subscription starts once the store accepts it');
  }

  @Get(':id/calendar')
  calendar(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const userId = await this.userId(req);
      return this.subscriptions.calendar(userId, SubscriptionDto.id(id), this.dto.calendarQuery(this.query(req), Schedule.today()));
    });
  }

  @Get(':id/deliveries')
  deliveries(@Legacy() req: LegacyRequest, @Param('id') id: string) {
    return handle(async () => {
      const userId = await this.userId(req);
      return this.subscriptions.deliveriesList(userId, SubscriptionDto.id(id), this.dto.deliveriesQuery(this.query(req), Schedule.today()));
    });
  }
}
