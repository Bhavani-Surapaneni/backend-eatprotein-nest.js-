import { Injectable } from '@nestjs/common';
import { Db, legacyPaginateLoose, Row } from '../../common/database/db.service';
import { distanceBindings, distanceSql } from '../../common/database/geo';
import { CouponModel, UserAddressModel, UserDeletedModel, UserModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { verifyPassword } from '../../common/php/password';
import { empty, looseEquals } from '../../common/php/php';

export const PASSWORD_MISMATCH = 'Password doest not match';
export const USER_NOT_FOUND = 'User does not exist';

/** User data access (Models/UserModel.php, UserWalletModel, WalletLogModel, UserAddressModel). */
@Injectable()
export class UserService {
  constructor(private readonly models: Models, private readonly db: Db) {}

  get users() {
    return this.models.of(UserModel);
  }
  get addresses() {
    return this.models.of(UserAddressModel);
  }

  /** UserModel::login(): the user (without password) or one of the two error strings. */
  async login(username: unknown, password: unknown): Promise<Row | string> {
    const rows: Row[] = await this.db
      .table('user u')
      .whereRaw('(u.email = ? OR u.phone = ?)', [String(username ?? ''), String(username ?? '')])
      .select(
        this.db.raw(
          'u.id,u.name,u.email,u.phone,u.password,u.referralcode,u.image_path,u.role_id,r.name as roleName,u.organization_id as orgId, s.name as storeName,s.image_path as storeImage',
        ),
      )
      .leftJoin('role as r', 'r.id', 'u.role_id')
      .leftJoin('store as s', 's.id', 'u.organization_id')
      .limit(1);
    const user = rows[0];
    if (!user) return USER_NOT_FOUND;
    if (!(await verifyPassword(password, user.password))) return PASSWORD_MISMATCH;
    delete user.password;
    return user;
  }

  /** UserModel::checkPassword() */
  async checkPassword(userId: unknown, password: unknown): Promise<Row | string> {
    const rows: Row[] = await this.db
      .table('user u')
      .whereRaw('(u.id = ?)', [String(userId ?? '')])
      .select('u.id', 'u.name', 'u.password')
      .leftJoin('role as r', 'r.id', 'u.role_id')
      .limit(1);
    const user = rows[0];
    if (!user) return USER_NOT_FOUND;
    if (!(await verifyPassword(password, user.password))) return PASSWORD_MISMATCH;
    delete user.password;
    return user;
  }

  /**
   * checkUser (customers only, role 5) / checkUserStore (any role): the user
   * with this email or phone, or "User does not exist".
   */
  async findByLogin(username: unknown, customersOnly: boolean): Promise<Row | string> {
    const qb = this.db
      .table('user u')
      .whereRaw(`(u.email = ? OR u.phone = ?)${customersOnly ? ' AND u.role_id=5' : ''}`, [String(username ?? ''), String(username ?? '')])
      .select(
        this.db.raw('u.id,u.name,u.email,u.phone,u.image_path,u.referralcode,u.password,u.role_id,r.name as roleName,u.organization_id as orgId'),
      )
      .leftJoin('role as r', 'r.id', 'u.role_id')
      .limit(1);
    const rows: Row[] = await qb;
    const user = rows[0];
    if (!user) return USER_NOT_FOUND;
    delete user.password;
    return user;
  }

  /** UserModel::checkReferUser(): { id, name } of the referral code's owner, or null. */
  async referrer(referCode: unknown): Promise<Row | null> {
    const rows: Row[] = await this.db
      .table('user u')
      .whereRaw('(u.referralcode = ?)', [String(referCode ?? '')])
      .select('u.id', 'u.name')
      .leftJoin('role as r', 'r.id', 'u.role_id')
      .limit(1);
    return rows[0] ?? null;
  }

  /** UserModel::getRefUser(): { refer_by } of a user, or null. */
  async referredBy(userId: unknown): Promise<Row | null> {
    const rows: Row[] = await this.db.table('user u').whereRaw('(u.id = ?)', [String(userId ?? '')]).select('u.refer_by').limit(1);
    return rows[0] ?? null;
  }

  /** UserModel::getUsers() */
  list(id: unknown, role: unknown, limit: unknown, offset: unknown, orgId: unknown, superUserId: unknown): Promise<Row[]> {
    const qb = this.db.table('user u');
    if (!empty(id)) qb.where('u.id', id as string);
    if (!empty(role)) qb.where('u.role_id', role as string);
    if (!empty(orgId)) qb.where('u.organization_id', orgId as string);
    if (!empty(superUserId)) qb.where('u.super_user_id', superUserId as string);
    qb.select(
      this.db.raw(
        "u.id,u.os_type,u.name,u.email,u.phone,u.created_at as created_date,u.super_user_id as fid,IFNULL(u.city,'N/A') as city,u.image_path,u.referralcode,u.role_id,u.status, IFNULL(od.name,'N/A') as orgName,od.id as orgId, od.image_path as orgImage, r.name as roleName,IFNULL(u.name,'N/A') as franchiseOwner, u.fo_share,u.radius,u.db_latitude as latitude,u.db_longitude as longitude,u.db_status",
      ),
    )
      .leftJoin('store as od', 'od.id', 'u.organization_id')
      .leftJoin('role as r', 'r.id', 'u.role_id');
    return legacyPaginateLoose(qb, limit, offset);
  }

  /**
   * UserModel::getNearbyUsers(): active users (e.g. delivery boys) within 5 km.
   * The PHP filtered superUserId on a table alias that did not exist (`u.`),
   * so passing it failed with a database error; that is kept.
   */
  async nearby(latitude: unknown, longitude: unknown, city: unknown, superUserId: unknown, roleId: unknown): Promise<Row[] | null> {
    const qb = this.db
      .table('user s')
      .select(this.db.raw(`s.id,s.name,s.phone,s.db_status,${distanceSql('s.db_latitude', 's.db_longitude')} as distance`, distanceBindings(latitude, longitude)));
    if (!empty(superUserId)) qb.where('u.super_user_id', superUserId as string);
    if (!empty(roleId)) {
      qb.where('s.role_id', roleId as string);
      if (looseEquals(roleId, 7)) qb.where('s.db_status', 'AVAILABLE');
    }
    if (!empty(city)) qb.where('s.city', city as string);
    qb.where('s.status', 'ACTIVE').havingRaw('distance <= 5');
    const rows: Row[] = await qb;
    return rows.length ? rows : null;
  }

  /** `onlyDeleted()->findAll()`: users with deleted_at set (full rows, as before). */
  deletedUsers(): Promise<Row[]> {
    return this.db.table('user').whereNotNull('user.deleted_at');
  }

  /** UserWalletModel::getWalletAmount(): available_total of the first wallet row, else "0". */
  async walletAmount(userId: unknown): Promise<string> {
    const qb = this.db.table('user_wallet uc').select('uc.*');
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    const rows: Row[] = await qb.limit(1);
    return rows.length ? rows[0].available_total : '0';
  }

  /** WalletLogModel::getWalletTransactions(): newest first. */
  walletTransactions(userId: unknown): Promise<Row[]> {
    const qb = this.db.table('wallet_transaction uc').select('uc.*');
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    return qb.orderBy('uc.created_at', 'desc');
  }

  /**
   * Deletes a user: keeps the phone in user_deleted, removes addresses and
   * coupons, clears referrals pointing at the user, then deletes the row.
   */
  async deleteUser(id: unknown, user: Row): Promise<void> {
    await this.models.of(UserDeletedModel).insert({ phone: user.phone });
    await this.addresses.deleteWhere((qb) => qb.where('user_id', id as string));
    await this.users.updateWhere((qb) => qb.where('refer_by', id as string), { referrer_code: '', refer_by: '' });
    await this.models.of(CouponModel).deleteWhere((qb) => qb.where('user_id', id as string));
    await this.addresses.deleteWhere((qb) => qb.where('user_id', id as string));
    await this.users.delete(id as string);
  }

  /** UserAddressModel::getAddressList() */
  addressList(limit: unknown, offset: unknown, filters: Record<string, unknown>): Promise<Row[]> {
    const qb = this.db.table('user_address ps').select('ps.*');
    const columns: Record<string, string> = { status: 'status', city: 'city', state: 'state', area: 'area', userId: 'user_id', landmark: 'landmark' };
    for (const [key, column] of Object.entries(columns)) {
      if (!empty(filters[key])) qb.where(`ps.${column}`, filters[key] as string);
    }
    return legacyPaginateLoose(qb, limit, offset);
  }

  /** UserAddressModel::getAddress() */
  async address(addressId: unknown): Promise<Row | null> {
    const qb = this.db.table('user_address ps').select('ps.*');
    if (!empty(addressId)) qb.where('ps.id', addressId as string);
    const rows: Row[] = await qb.limit(1);
    return rows[0] ?? null;
  }
}
