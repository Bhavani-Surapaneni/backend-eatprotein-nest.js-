import { Controller, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { Db, legacyPaginate, Row } from '../../common/database/db.service';
import { requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { R } from '../../common/http/reply';
import { empty } from '../../common/php/php';
import { listReply } from '../catalog/sub-category.controller';

const SUMS =
  'SUM(cc.total_app_share) as appPayment,SUM(cc.order_amount) as orderPayment, SUM(cc.store_payment) as storePayment, SUM(cc.fo_payment) as foPayment,SUM(cc.delivery_charges) as deliveryCharges,SUM(cc.coupon_cost) as couponCost,SUM(cc.package_charge) as packageCharge,SUM(cc.platform_fee) as platformFee,SUM(ROUND((cc.total_app_share - cc.platform_fee - cc.package_charge - cc.coupon_cost - cc.actual_db_charge))) as finalPayShare';

interface ReportFilters {
  limit: unknown;
  offset: unknown;
  storeId: unknown;
  dbId: unknown;
  foId: unknown;
  startDate: unknown;
  endDate: unknown;
}

/** Payment reports over payment_fo (Models/FoPaymentModel, StorePaymentModel, DbPaymentModel). */
@Injectable()
export class PaymentReportService {
  constructor(private readonly db: Db) {}

  private dateRange(qb: Knex.QueryBuilder, start: unknown, end: unknown): void {
    if (!empty(start) && !empty(end)) {
      qb.whereRaw("DATE_FORMAT(cc.dated,'%Y-%m-%d') >= ?", [start as string]).whereRaw("DATE_FORMAT(cc.dated,'%Y-%m-%d') <= ?", [end as string]);
    }
  }

  private foBase(withFoId: boolean): Knex.QueryBuilder {
    return this.db
      .table('payment_fo cc')
      .leftJoin('user as u', 'u.id', 'cc.fo_id')
      .leftJoin('user_order as o', 'o.id', 'cc.order_id')
      .leftJoin('user as c', 'c.id', 'o.user_id')
      .leftJoin('order_address as oa', 'oa.order_id', 'o.user_id')
      .leftJoin('store as s', 's.id', 'cc.store_id')
      .select(
        this.db.raw(
          `c.name as customerName,cc.order_id,${withFoId ? 'cc.fo_id,' : ''}oa.landmark as address,o.payment_type as paymentType,s.name as storeName,s.id as storeId,o.order_status as orderStatus,
u.name as foName,DATE_FORMAT(cc.dated, '%M %Y') as duration,cc.dated, ${SUMS}`,
        ),
      );
  }

  /** FoPaymentModel::getList(): franchise-owner shares per order. */
  foOrders(f: ReportFilters): Promise<Row[]> {
    const qb = this.foBase(false);
    if (!empty(f.foId)) qb.where('cc.fo_id', f.foId as string);
    if (!empty(f.storeId)) qb.where('cc.store_id', f.storeId as string);
    qb.where('cc.status', 'ORDER_PROCESSED');
    this.dateRange(qb, f.startDate, f.endDate);
    legacyPaginate(qb, f.limit, f.offset);
    return qb.orderBy('cc.id', 'desc').groupBy('cc.dated').groupBy('cc.fo_id').groupBy('cc.order_id');
  }

  /** FoPaymentModel::adminFoList(): franchise-owner shares per month. */
  foMonthly(f: ReportFilters): Promise<Row[]> {
    const qb = this.foBase(true);
    if (!empty(f.foId)) qb.where('cc.fo_id', f.foId as string);
    if (!empty(f.storeId)) qb.where('cc.store_id', f.storeId as string);
    qb.where('cc.status', 'ORDER_PROCESSED');
    this.dateRange(qb, f.startDate, f.endDate);
    legacyPaginate(qb, f.limit, f.offset);
    return qb.orderBy('cc.id', 'desc').groupByRaw('MONTH(cc.dated)').groupBy('cc.fo_id');
  }

  /** FoPaymentModel::adminPaymentList(): per store per day. */
  adminDaily(f: ReportFilters): Promise<Row[]> {
    const qb = this.db
      .table('payment_fo cc')
      .leftJoin('store as s', 's.id', 'cc.store_id')
      .select(
        this.db.raw(
          `s.name as storeName,s.id as storeId, COUNT(cc.order_id) as ordersCount, SUM(cc.actual_db_charge) as dbCharges, DATE_FORMAT(dated, '%d %M %Y') as duration, ${SUMS}`,
        ),
      )
      .where('cc.status', 'ORDER_PROCESSED');
    if (!empty(f.foId)) qb.where('cc.fo_id', f.foId as string);
    if (!empty(f.storeId)) qb.where('cc.store_id', f.storeId as string);
    this.dateRange(qb, f.startDate, f.endDate);
    legacyPaginate(qb, f.limit, f.offset);
    return qb.orderBy('cc.id', 'desc').groupBy('cc.dated').groupBy('cc.store_id');
  }

  /** StorePaymentModel::storePayments(): one row per processed order of a store. */
  storeOrders(f: ReportFilters): Promise<Row[]> {
    const qb = this.db
      .table('payment_fo cc')
      .leftJoin('user as u', 'u.id', 'cc.fo_id')
      .leftJoin('store as s', 's.id', 'cc.store_id')
      .joinRaw('LEFT JOIN store_order so ON so.store_id = cc.store_id AND cc.order_id= so.order_id')
      .select(
        this.db.raw(
          "so.tax,so.status,so.store_price,s.name as storeName,cc.order_id,u.name as foName,cc.dated,DATE_FORMAT(cc.dated, '%d %M, %Y') as duration, cc.total_app_share as appPayment,cc.order_amount as orderPayment, cc.store_payment as storePayment, cc.fo_payment as foPayment,cc.delivery_charges as deliveryCharges,cc.coupon_cost as couponCost,cc.package_charge as packageCharge,cc.platform_fee as platformFee,(cc.total_app_share - cc.platform_fee - cc.package_charge - cc.coupon_cost - cc.actual_db_charge) as finalPayShare",
        ),
      )
      .where('cc.status', 'ORDER_PROCESSED');
    if (!empty(f.storeId)) qb.where('cc.store_id', f.storeId as string);
    if (!empty(f.startDate) && !empty(f.endDate)) this.dateRange(qb, f.startDate, f.endDate);
    else if (!empty(f.startDate)) qb.whereRaw("DATE_FORMAT(cc.dated,'%Y-%m-%d') = ?", [f.startDate as string]);
    else if (!empty(f.endDate)) qb.whereRaw("DATE_FORMAT(cc.dated,'%Y-%m-%d') = ?", [f.endDate as string]);
    return qb.orderBy('cc.id', 'desc');
  }

  /** StorePaymentModel::getList(): per store per day. */
  storeDaily(f: ReportFilters): Promise<Row[]> {
    const qb = this.db
      .table('payment_fo cc')
      .leftJoin('store as s', 's.id', 'cc.store_id')
      .joinRaw('LEFT JOIN store_order so ON so.store_id = cc.store_id AND cc.order_id= so.order_id')
      .select(
        this.db.raw(
          `SUM(so.tax) as tax,SUM(so.store_price) as store_price,s.name as storeName,s.id as storeId, COUNT(cc.order_id) as ordersCount, SUM(cc.actual_db_charge) as dbCharges,cc.dated, DATE_FORMAT(cc.dated, '%d %M %Y') as duration, ${SUMS}`,
        ),
      )
      .where('cc.status', 'ORDER_PROCESSED');
    if (!empty(f.storeId)) qb.where('cc.store_id', f.storeId as string);
    this.dateRange(qb, f.startDate, f.endDate);
    legacyPaginate(qb, f.limit, f.offset);
    return qb.orderBy('cc.id', 'desc').groupBy('cc.dated').groupBy('cc.store_id');
  }

  /** DbPaymentModel::getList(): per delivery boy per week. */
  deliveryWeekly(f: ReportFilters): Promise<Row[]> {
    const qb = this.db
      .table('payment_fo cc')
      .leftJoin('user as u', 'u.id', 'cc.db_id')
      .leftJoin('store as s', 's.id', 'cc.store_id')
      .joinRaw('LEFT JOIN store_order so ON so.store_id = cc.store_id AND cc.order_id= so.order_id')
      .select(
        this.db.raw(
          `date_add(cc.dated, interval -WEEKDAY(cc.dated) day) FirstDayOfWeek, date_add(date_add(cc.dated, interval -WEEKDAY(cc.dated) day), interval 6 day) LastDayOfWeek,u.name as dbName,SUM(so.tax) as tax,SUM(so.store_price) as store_price,s.name as storeName,s.id as storeId, COUNT(cc.order_id) as ordersCount, SUM(cc.actual_db_charge) as dbCharges,cc.dated, DATE_FORMAT(cc.dated, '%d %M %Y') as duration, ${SUMS}`,
        ),
      );
    if (!empty(f.dbId)) qb.where('cc.db_id', f.dbId as string);
    qb.where('cc.status', 'ORDER_PROCESSED');
    this.dateRange(qb, f.startDate, f.endDate);
    legacyPaginate(qb, f.limit, f.offset);
    return qb.orderBy('LastDayOfWeek', 'desc').groupByRaw('week(cc.dated)').groupBy('cc.db_id');
  }
}

function filtersOf(req: LegacyRequest): ReportFilters {
  return {
    limit: req.getVar('limit'),
    offset: req.getVar('offset'),
    storeId: req.getVar('storeId') ?? '',
    dbId: req.getVar('dbId') ?? '',
    foId: req.getVar('foId') ?? '',
    startDate: req.getVar('fromDate') ?? '',
    endDate: req.getVar('toDate') ?? '',
  };
}

/** Controllers/Payments.php (reports; type = fo | store | db, anything else → no rows). */
@Controller('Payments')
export class PaymentsController {
  constructor(private readonly reports: PaymentReportService) {}

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const type = req.getVar('type') ?? 'app';
    const f = filtersOf(req);
    let list: Row[] = [];
    if (type === 'fo') list = await this.reports.foOrders(f);
    else if (type === 'store') list = (req.getVar('sort') ?? '') === 'order' ? await this.reports.storeOrders(f) : await this.reports.storeDaily(f);
    else if (type === 'db') list = await this.reports.deliveryWeekly(f);
    return listReply(list);
  }

  @LegacyRoute('adminPaymentList')
  async adminPaymentList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.reports.adminDaily(filtersOf(req)));
  }

  @LegacyRoute('foPaymentlist')
  async foPaymentlist(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.reports.foMonthly(filtersOf(req)));
  }

  /**
   * The report as bare JSON (no envelope) for download. For type store/db the
   * PHP called getList() with too few arguments (a fatal error in PHP 8), so
   * those fail with a 500 here too; type fo works.
   */
  @LegacyRoute('downloadFile')
  async downloadFile(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const type = req.getVar('type') ?? 'app';
    let list: Row[] = [];
    if (type === 'fo') list = await this.reports.foOrders(filtersOf(req));
    else if (type === 'store' || type === 'db') throw new Error(`Payments/downloadFile type=${type}: getList() was called with too few arguments in PHP`);
    if (!empty(list)) return R.raw(list);
    return listReply(list);
  }
}
