import { Controller, Header, Injectable } from '@nestjs/common';
import { Db, Row } from '../../common/database/db.service';
import { requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute, SkipApiKey } from '../../common/http/legacy-route.decorator';
import { Http } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { empty, explode } from '../../common/php/php';
import { LegacyValidator } from '../../common/validation/legacy-validator';
import { NotificationsService } from '../notifications/notifications.service';

/**
 * Controllers/Home.php (extended BaseCommonController: no api-access-key check).
 * Not ported: dumpStorePrices (an unauthenticated script that copied store 62's
 * prices into every store); it now answers 404.
 */
@SkipApiKey()
@Controller('Home')
export class HomeController {
  constructor(private readonly validator: LegacyValidator, private readonly notifications: NotificationsService) {}

  @LegacyRoute('')
  @Header('Content-Type', 'text/html; charset=UTF-8')
  index() {
    return '<!DOCTYPE html><html><head><title>EatProtein API</title></head><body><h1>EatProtein API</h1></body></html>';
  }

  @LegacyRoute('index')
  @Header('Content-Type', 'text/html; charset=UTF-8')
  indexNamed() {
    return this.index();
  }

  @LegacyRoute('refreshFcmeAuthToken')
  async refreshFcmeAuthToken() {
    await this.notifications.refreshAuthToken();
    return '';
  }

  /** Always 400: the PHP validated an undefined $input against the "city" rules. */
  @LegacyRoute('getInfo')
  async getInfo(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const errors = await this.validator.validate(null, 'city');
    if (!empty(errors)) return R.result(false, errors, 'Required Parms are missing', Http.BAD_REQUEST);
    return R.result(true, null, 'Records Retrived Successfully', Http.OK);
  }

  @LegacyRoute('refreshFAuthToken')
  async refreshFAuthToken(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    await this.notifications.refreshAuthToken();
    return R.result(true, null, 'Records Retrived Successfully', Http.OK);
  }

  /** Looks a pincode up on api.postalpincode.in. */
  @LegacyRoute('getLocationInfo')
  async getLocationInfo(@Legacy() req: LegacyRequest) {
    const pincode = req.getVar('pincode') ?? '';
    let data: any = null;
    try {
      const res = await fetch(`https://api.postalpincode.in/pincode/${encodeURIComponent(String(pincode))}`, {
        signal: AbortSignal.timeout(15000),
      });
      data = await res.json();
    } catch {
      data = null;
    }
    if (!empty(data) && data?.[0]?.Status === 'Success') {
      const office = data[0].PostOffice?.[0] ?? {};
      return R.result(
        true,
        {
          TotalAreas: data[0].Message,
          Mandal: office.Block ?? null,
          District: office.District ?? null,
          State: office.State ?? null,
          Country: office.Country ?? null,
          places: data,
        },
        'Records Retrived Successfully',
        Http.OK,
      );
    }
    return R.result(false, null, 'No Location Found', Http.OK);
  }
}

@Injectable()
export class DashboardService {
  constructor(private readonly db: Db) {}

  /** count → the PHP's `!empty($n) ? strval($n) : $n` (0 stays the number 0). */
  private countValue(n: number): string | number {
    return n === 0 ? 0 : String(n);
  }

  async ordersCount(foId: unknown) {
    const qb = this.db.table('user_order uo');
    if (!empty(foId)) {
      qb.leftJoin('store_order as so', 'so.order_id', 'uo.id').leftJoin('store as s', 's.id', 'so.store_id').where('s.franchise_id', foId as string);
    }
    return this.countValue(await this.db.countAllResults(qb));
  }

  async employeesCount(foId: unknown) {
    const qb = this.db.table('user uo');
    if (!empty(foId)) qb.where('uo.super_user_id', foId as string);
    qb.whereIn('uo.role_id', ['3', '6', '7', '10']);
    return this.countValue(await this.db.countAllResults(qb));
  }

  async customerCount() {
    return this.countValue(await this.db.countAllResults(this.db.table('user uo').where('uo.role_id', '5')));
  }

  async locationsCount(foId: unknown) {
    const qb = this.db.table('store cc').distinct('cc.*');
    if (!empty(foId)) qb.where('cc.franchise_id', foId as string);
    qb.groupBy('cc.location_name');
    return this.countValue(await this.db.countAllResults(qb));
  }

  async storesCount(foId: unknown) {
    const qb = this.db.table('store uo');
    if (!empty(foId)) qb.where('uo.franchise_id', foId as string);
    return this.countValue(await this.db.countAllResults(qb));
  }

  async productsCount() {
    return this.countValue(await this.db.countAllResults(this.db.table('product_nutrition uo')));
  }

  private async sum(select: string, where: (qb: any) => void): Promise<string | null> {
    const qb = this.db.table('payment_fo fo').select(this.db.raw(select));
    where(qb);
    const rows: Row[] = await qb;
    const row = rows[0];
    return row ? (Object.values(row)[0] as string | null) : null;
  }

  foAmount(foId: unknown) {
    return this.sum('ROUND(SUM(fo.fo_payment)) as foPayment', (qb) => {
      if (!empty(foId)) qb.where('fo.fo_id', foId);
      qb.where('fo.status', 'ORDER_PROCESSED');
    });
  }

  ordersAmount() {
    return this.sum('ROUND(SUM(fo.order_amount)) as total_order_amount', (qb) => qb.where('fo.status', 'ORDER_PROCESSED'));
  }

  appAmount() {
    return this.sum('ROUND(SUM(fo.app_payment)) as total_appPayment', (qb) => qb.where('fo.status', 'ORDER_PROCESSED'));
  }

  deliveryBoyTotal(dbId: unknown, weekStart = '', weekEnd = '') {
    return this.sum('ROUND(SUM(fo.actual_db_charge)) as db_total_payment', (qb) => {
      if (!empty(dbId)) qb.where('fo.db_id', dbId);
      if (!empty(weekStart)) qb.whereRaw('fo.updated_at BETWEEN ? AND ?', [weekStart, weekEnd ?? '']);
      qb.where('fo.status', 'ORDER_PROCESSED');
    });
  }

  /** DashboardModel::getFoStoreList() */
  foStoreList(foId: unknown, month: string, year: string): Promise<Row[]> {
    const qb = this.db
      .table('payment_fo fo')
      .leftJoin('store as s', 's.id', 'fo.store_id')
      .select(
        this.db.raw(
          'ROUND(SUM(ROUND((fo.total_app_share - fo.platform_fee - fo.package_charge - fo.coupon_cost - fo.actual_db_charge)))) as totalAmount,ROUND(SUM(fo.fo_payment)) as foPayment,s.id as storeId,s.name as storeName,COUNT(fo.order_id) as ordersCount',
        ),
      );
    if (!empty(foId)) qb.where('fo.fo_id', foId as string);
    if (!empty(month) && !empty(year)) {
      qb.whereRaw('MONTHNAME(fo.updated_at) = ?', [month]).whereRaw('YEAR(fo.updated_at) = ?', [year]);
    }
    return qb.where('fo.status', 'ORDER_PROCESSED').orderBy('fo.created_at', 'desc').groupBy('fo.store_id');
  }
}

/** PHP numeric-string subtraction ("1200" - "200" = 1000, null counts as 0). */
function phpSubtract(a: unknown, b: unknown): number {
  const n = (v: unknown) => (v === null || v === undefined || v === '' ? 0 : Number(v));
  return n(a) - n(b);
}

/** Controllers/Dashboard.php */
@Controller('Dashboard')
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @LegacyRoute('getInfo')
  async getInfo(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const foId = req.getVar('foId') ?? '';
    const s = this.service;
    const totalOrders = await s.ordersCount(foId);
    const totalProducts = await s.productsCount();
    const totalLocations = await s.locationsCount(foId);
    const totalStoresCount = await s.storesCount(foId);
    const totalEmployees = await s.employeesCount(foId);
    const totalCustomers = await s.customerCount();
    const foPaymentPending = await s.foAmount(foId);
    const foPaymentTotal = await s.foAmount(foId);
    const totalOrdersAmount = await s.ordersAmount();
    const totalAppAmount = await s.appAmount();
    return R.result(
      true,
      {
        totalOrders,
        totalProducts,
        totalLocations,
        totalStoresCount,
        totalEmployees,
        totalCustomers,
        totalPayments: totalOrdersAmount,
        totalAppAmount: phpSubtract(totalAppAmount, foPaymentTotal),
        foPaymentTotal,
        foPaymentSettled: 0,
        foPaymentPending,
      },
      'Records Retrived Successfully',
      Http.OK,
    );
  }

  @LegacyRoute('getFoStoreList')
  async getFoStoreList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const foId = req.getVar('foId') ?? '';
    const monthYear = req.getVar('monthYear') ?? '';
    let month = '';
    let year = '';
    if (!empty(monthYear)) {
      const parts = explode('-', monthYear);
      month = parts[0];
      year = parts[1] ?? '';
    }
    return R.result(true, await this.service.foStoreList(foId, month, year), 'Records Retrived Successfully', Http.OK);
  }

  @LegacyRoute('getDboyPayments')
  async getDboyPayments(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const dbId = req.getVar('dbId') ?? '';
    const week = req.getVar('week') ?? '';
    let weekStart = '';
    let weekEnd = '';
    if (!empty(week)) {
      const parts = explode('to', week);
      weekStart = parts[0];
      weekEnd = parts[1] ?? '';
    }
    const totalAmount = await this.service.deliveryBoyTotal(dbId);
    const weeklyAmount = await this.service.deliveryBoyTotal(dbId, weekStart, weekEnd);
    return R.result(true, { totalAmount, weeklyAmount }, 'Records Retrived Successfully', Http.OK);
  }
}
