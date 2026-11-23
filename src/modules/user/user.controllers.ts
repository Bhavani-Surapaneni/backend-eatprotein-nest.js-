import { Controller } from '@nestjs/common';
import { saveRecord } from '../../common/database/crud';
import { Row } from '../../common/database/db.service';
import { UploadStorage } from '../../common/files/upload-storage.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { at, empty } from '../../common/php/php';
import { LegacyValidator } from '../../common/validation/legacy-validator';
import { listReply } from '../catalog/sub-category.controller';
import { NotificationsService } from '../notifications/notifications.service';
import { PASSWORD_MISMATCH, USER_NOT_FOUND, UserService } from './user.service';

const OPTIONAL_USER_FIELDS: Array<[string, string]> = [
  ['superUserId', 'super_user_id'],
  ['organizationId', 'organization_id'],
  ['status', 'status'],
  ['token', 'notification_token'],
  ['foShare', 'fo_share'],
  ['osType', 'os_type'],
  ['referBy', 'refer_by'],
  ['referCode', 'referrer_code'],
];

const isLoginError = (value: unknown) => value === PASSWORD_MISMATCH || value === USER_NOT_FOUND;

/** The legacy "empty body" outcome: CodeIgniter sent a 200 with no content. */
const EMPTY_200 = () => R.raw(undefined);

/** Controllers/User.php */
@Controller('User')
export class UserController {
  constructor(
    private readonly service: UserService,
    private readonly validator: LegacyValidator,
    private readonly storage: UploadStorage,
    private readonly notifications: NotificationsService,
  ) {}

  /** Sign-up with the "signup" rules (unique email and phone). Errors: 405 with the field errors. */
  @LegacyRoute('addiOSUser')
  async addiOSUser(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const errors = await this.validator.validate(input, 'signup');
    if (Object.keys(errors).length > 0) return R.result(false, errors, Msg.ERROR_FORM_FIELDS_REQUIRED, Http.METHOD_NOT_ALLOWED);
    const data: Row = {
      name: input.name,
      email: input.email,
      phone: input.phone,
      role_id: input.role_id,
      password: input.password,
    };
    for (const [key, column] of OPTIONAL_USER_FIELDS) if (!empty(input[key])) data[column] = input[key];
    data.id = await this.service.users.insert(data);
    delete data.password;
    return R.saved(data);
  }

  /** Creates a user without validation; the referral code is "EPU" + last 2 letters of the name + last 4 digits of the phone. */
  @LegacyRoute('addUser')
  async addUser(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'post');
    if (!req.hasJson()) return EMPTY_200();
    const input = req.input();
    const data: Row = {
      name: at(input, 'name'),
      email: at(input, 'email'),
      phone: at(input, 'phone'),
      role_id: at(input, 'role_id'),
      password: at(input, 'password'),
    };
    if (!empty(input.superUserId)) data.super_user_id = input.superUserId;
    if (!empty(input.city)) data.city = input.city;
    if (!empty(input.dbLat)) data.db_latitude = input.dbLat;
    if (!empty(input.dbLng)) data.db_longitude = input.dbLng;
    if (!empty(input.foShare)) data.fo_share = input.foShare;
    if (!empty(input.radius)) data.radius = input.radius;
    if (!empty(input.organizationId)) data.organization_id = input.organizationId;
    if (!empty(input.status)) data.status = input.status;
    if (!empty(input.token)) data.notification_token = input.token;
    if (!empty(input.osType)) data.os_type = input.osType;
    if (!empty(input.referBy)) data.refer_by = input.referBy;
    if (!empty(input.referCode)) data.referrer_code = input.referCode;
    data.referralcode = 'EPU' + String(input.name ?? '').slice(-2).toUpperCase() + String(input.phone ?? '').slice(-4);
    data.id = await this.service.users.insert(data);
    delete data.password;
    return R.saved(data);
  }

  /** Email-or-phone + password login. Wrong input: 405 with errors; bad credentials: 400 with the reason. */
  @LegacyRoute('login')
  async login(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req, 'post', Http.BAD_REQUEST, Msg.NO_RECORDS);
    const errors = await this.validator.validate(input, 'login');
    if (Object.keys(errors).length > 0) return R.result(false, errors, Msg.ERROR_FORM_FIELDS_REQUIRED, Http.METHOD_NOT_ALLOWED);
    const user = await this.service.login(input.username, input.password);
    if (isLoginError(user)) return R.result(false, user, user, Http.BAD_REQUEST);
    return R.result(true, user, Msg.USER_LOGIN_SUCCESS, Http.OK);
  }

  @LegacyRoute('checkUser')
  checkUser(@Legacy() req: LegacyRequest) {
    return this.lookup(req, true);
  }

  @LegacyRoute('checkStoreUser')
  checkStoreUser(@Legacy() req: LegacyRequest) {
    return this.lookup(req, false);
  }

  private async lookup(req: LegacyRequest, customersOnly: boolean) {
    const input = requireJsonBody(req, 'post', Http.BAD_REQUEST, Msg.NO_RECORDS);
    const errors = await this.validator.validate(input, 'mobile');
    if (Object.keys(errors).length > 0) return R.result(false, errors, Msg.ERROR_FORM_FIELDS_REQUIRED, Http.METHOD_NOT_ALLOWED);
    const user = await this.service.findByLogin(input.username, customersOnly);
    if (isLoginError(user)) return R.result(false, null, user, Http.BAD_REQUEST);
    return R.result(true, user, Msg.USER_LOGIN_SUCCESS, Http.OK);
  }

  /** PUT: updates a user by id (a password is hashed and not echoed back). */
  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req, 'put');
    const data: Row = {};
    const fields: Array<[string, string]> = [
      ['name', 'name'],
      ['email', 'email'],
      ['radius', 'radius'],
      ['phone', 'phone'],
      ['roleId', 'role_id'],
      ['foShare', 'fo_share'],
      ['password', 'password'],
      ['superUserId', 'super_user_id'],
      ['organizationId', 'organization_id'],
      ['token', 'notification_token'],
      ['osType', 'os_type'],
      ['deviceMeta', 'device_meta'],
      ['status', 'status'],
      ['dbLat', 'db_latitude'],
      ['dbLng', 'db_longitude'],
      ['city', 'city'],
      ['db_status', 'db_status'],
    ];
    for (const [key, column] of fields) if (!empty(input[key])) data[column] = input[key];
    const id = at(input, 'id');
    await this.service.users.update(id, data);
    data.id = id;
    if (!empty(input.password)) delete data.password;
    return R.saved(data);
  }

  @LegacyRoute('checkReferCode')
  async checkReferCode(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const user = await this.service.referrer(req.getVar('referCode'));
    if (!empty(user)) return R.ok(user);
    return R.result(false, null, Msg.NO_RECORDS, Http.OK, Http.NO_CONTENT);
  }

  @LegacyRoute('userWallet')
  async userWallet(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return R.ok(await this.service.walletAmount(req.getVar('userId')));
  }

  @LegacyRoute('walletTransactions')
  async walletTransactions(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const rows = await this.service.walletTransactions(req.getVar('userId'));
    if (!empty(rows)) return R.ok(rows);
    return R.result(false, null, Msg.NO_RECORDS, Http.OK, Http.NO_CONTENT);
  }

  @LegacyRoute('listDeletedUsers')
  async listDeletedUsers(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const rows = await this.service.deletedUsers();
    if (!empty(rows)) return R.ok(rows);
    return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
  }

  @LegacyRoute('listUsers')
  async listUsers(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(
      await this.service.list(
        req.getVar('id'),
        req.getVar('role'),
        req.getVar('limit'),
        req.getVar('offset'),
        req.getVar('orgId'),
        req.getVar('superUserId'),
      ),
    );
  }

  @LegacyRoute('getNearbyUsers')
  async getNearbyUsers(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(
      await this.service.nearby(req.getVar('lat'), req.getVar('lng'), req.getVar('city'), req.getVar('superUserId'), req.getVar('roleId')),
    );
  }

  /** GET ?id: deletes a user and their addresses and coupons. */
  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const user = await this.service.users.find(id);
    if (empty(user)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.service.deleteUser(id, user!);
    return R.deleted();
  }

  /** Changes the password after checking the old one. Without oldPassword the PHP sent an empty 200. */
  @LegacyRoute('updatePassword')
  async updatePassword(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    if (empty(input.oldPassword)) return EMPTY_200();
    const check = await this.service.checkPassword(at(input, 'id'), input.oldPassword);
    if (isLoginError(check)) return R.result(false, null, check, Http.OK);
    const data: Row = {};
    if (!empty(input.password)) data.password = input.password;
    await this.service.users.update(input.id, data);
    data.id = input.id;
    delete data.password;
    return R.saved(data);
  }

  /** Sets a new password without the old one (as before: no extra check). Without password: empty 200. */
  @LegacyRoute('resetPassword')
  async resetPassword(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    if (empty(input.password)) return EMPTY_200();
    const data: Row = { password: input.password };
    const id = at(input, 'id');
    await this.service.users.update(id, data);
    return R.saved({ id });
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!this.validator.validateUpload(file, { mimeIn: ['image/jpg', 'image/jpeg', 'image/png'], maxSizeKb: 5024 })) {
      return R.fieldsRequired();
    }
    const stored = await this.storage.store(file!, 'images/user/', `${id ?? ''}.jpg`);
    return R.saved(await this.service.users.update(id, { image_path: this.storage.publicPath(stored) }));
  }

  /**
   * Test push to a fixed device token. The PHP replied with the FCM OAuth
   * token in `status`; that credential is no longer exposed (status is true).
   */
  @LegacyRoute('sendNotification')
  async sendNotification(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    await this.notifications.send(
      'fFP4c4RoWMvDJYmxC7Oo3o:APA91bGjuV805nPLFRtfJ4riTi5y57EGg1xnkDpBBoXmoiRPDUYcx03-LMKftZKG2ijyyhGgRDQoZPyWDchaeegsrww_eRv7ZGFU703lu8eMtlqMEvSNi6hqmMl1khCZJZiXM9PQDPsw',
      'Order Request',
      'body',
    );
    return R.ok(null);
  }
}

/** Controllers/UserAddress.php */
@Controller('UserAddress')
export class UserAddressController {
  constructor(private readonly service: UserService, private readonly validator: LegacyValidator, private readonly storage: UploadStorage) {}

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    const fields: Array<[string, string]> = [
      ['userId', 'user_id'],
      ['name', 'name'],
      ['phone', 'phone'],
      ['type', 'type'],
      ['area', 'area'],
      ['city', 'city'],
      ['location', 'location'],
      ['state', 'state'],
      ['address', 'address'],
      ['pincode', 'pincode'],
      ['placeId', 'place_id'],
      ['latitude', 'latitude'],
      ['longitude', 'longitude'],
      ['flatApartment', 'flat_apartment'],
      ['landmark', 'landmark'],
      ['status', 'status'],
    ];
    for (const [key, column] of fields) if (!empty(input[key])) data[column] = input[key];
    data.id = await saveRecord(this.service.addresses, input.id, data);
    return R.saved(data);
  }

  /** The user's addresses; without userId: HTTP 400 with statusCode 200 (as before). */
  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const userId = req.getVar('userId');
    if (empty(userId)) return R.result(false, null, Msg.NO_RECORDS, Http.BAD_REQUEST, Http.OK);
    const filters = Object.fromEntries(['status', 'city', 'state', 'area', 'landmark'].map((k) => [k, req.getVar(k)]));
    return listReply(await this.service.addressList(req.getVar('limit'), req.getVar('offset'), { ...filters, userId }));
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.service.addresses.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.service.addresses.delete(id);
    return R.deleted();
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!this.validator.validateUpload(file, { mimeIn: ['image/jpg', 'image/jpeg', 'image/png'], maxSizeKb: 1024 })) {
      return R.fieldsRequired();
    }
    const stored = await this.storage.store(file!, 'images/event/', `${id ?? ''}.jpg`);
    return R.saved(await this.service.addresses.update(id, { image_path: this.storage.publicPath(stored) }));
  }
}
