import { Controller } from '@nestjs/common';
import { Row } from '../../common/database/db.service';
import { UploadStorage } from '../../common/files/upload-storage.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { phpDate } from '../../common/php/date';
import { empty, looseEquals, phpAdd } from '../../common/php/php';
import { listReply } from '../catalog/sub-category.controller';
import { inputOr, StoreService } from './store.service';

/** "No rows" for the nearby endpoints: status false and an empty array (not null). */
function nearbyReply(list: unknown) {
  if (!empty(list)) return R.ok(list);
  return R.result(false, [], Msg.NO_RECORDS, Http.OK, Http.NO_CONTENT);
}

/** Controllers/Store.php */
@Controller('Store')
export class StoreController {
  constructor(private readonly service: StoreService, private readonly storage: UploadStorage) {}

  /**
   * Creates or updates a store. A new store (only created when sectionId is
   * given) also gets a store-owner user (role 4) whose password is the
   * contact phone, as before.
   */
  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    const user: Row = {};
    if (!empty(input.name)) data.name = input.name;
    data.store_type = !empty(input.storeType) ? input.storeType : 'NEAR_BY';
    if (!empty(input.city)) data.city = input.city;
    if (!empty(input.address)) data.address = input.address;
    if (!empty(input.latitude)) data.latitude = input.latitude;
    if (!empty(input.createdBy)) data.created_by = input.createdBy;
    if (!empty(input.longitude)) data.longitude = input.longitude;
    if (!empty(input.mail)) data.mail = input.mail;
    if (!empty(input.landmark)) {
      data.landmark = input.landmark;
      data.location_name = input.landmark;
    }
    if (!empty(input.dCharge)) data.delivery_charge = input.dCharge;
    if (!empty(input.free_delivery_min)) data.free_delivery_min = input.free_delivery_min;
    if (!empty(input.carryBag)) data.carry_bag = input.carryBag;
    if (!empty(input.deliveryTime)) data.delivery_time = input.deliveryTime;
    if (!empty(input.gstNumber)) data.gst = input.gstNumber;
    if (!empty(input.fssai)) data.fssai = input.fssai;
    if (!empty(input.franchiseId)) data.franchise_id = input.franchiseId;
    if (!empty(input.radius)) data.radius = input.radius;
    if (!empty(input.sectionId)) data.section_id = input.sectionId;
    if (!empty(input.categoryId)) data.category_id = input.categoryId;
    if (!empty(input.cName)) {
      data.contact_name = input.cName;
      user.name = input.cName;
    }
    if (!empty(input.phoneOne)) {
      data.contact_one = input.phoneOne;
      user.phone = input.phoneOne;
      user.password = input.phoneOne;
    }
    if (!empty(input.phoneTwo)) data.contact_two = input.phoneTwo;
    if (!empty(input.status)) data.status = input.status;
    if (!empty(input.servingStatus)) data.serving_status = input.servingStatus;
    if (!empty(input.timeSlot)) data.time_slot = input.timeSlot;
    data.is_veg = !empty(input.isVeg) ? input.isVeg : 'YES';

    if (!empty(input.id)) {
      await this.service.model.update(input.id, data);
      data.id = input.id;
    } else if (!empty(input.sectionId)) {
      const storeId = await this.service.model.insert(data);
      data.id = storeId;
      await this.service.users.insert({ ...user, role_id: '4', organization_id: storeId });
    }
    return R.saved(data);
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(
      await this.service.list(
        req.getVar('limit'),
        req.getVar('offset'),
        req.getVar('frId') ?? '',
        req.getVar('catId') ?? '',
        req.getVar('cityName') ?? '',
        req.getVar('area') ?? '',
      ),
    );
  }

  @LegacyRoute('info')
  async info(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.model.find(req.getVar('id')));
  }

  @LegacyRoute('nearByStore')
  async nearByStore(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const store = await this.service.nearbyStore(req.getVar('latitude'), req.getVar('longitude'));
    if (!empty(store)) return R.ok(store);
    return R.result(false, null, Msg.NO_RECORDS, Http.OK, Http.NO_CONTENT);
  }

  @LegacyRoute('nearbyStores')
  async nearbyStores(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return nearbyReply(
      await this.service.nearbyStores(
        req.getVar('latitude'),
        req.getVar('longitude'),
        req.getVar('limit'),
        req.getVar('offset'),
        req.getVar('categoryId'),
        req.getVar('sectionId'),
        req.getVar('tags') ?? '',
        req.getVar('foId') ?? '',
      ),
    );
  }

  @LegacyRoute('newNearbyStores')
  async newNearbyStores(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const limit = !empty(req.getVar('limit')) ? req.getVar('limit') : '';
    const offset = !empty(req.getVar('offset')) ? req.getVar('offset') : 0;
    return nearbyReply(
      await this.service.newNearbyStores(
        req.getVar('latitude'),
        req.getVar('longitude'),
        limit,
        offset,
        req.getVar('categoryId'),
        req.getVar('sectionId'),
        req.getVar('tags') ?? '',
        req.getVar('foId') ?? '',
      ),
    );
  }

  @LegacyRoute('storesByEmployee')
  async storesByEmployee(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return nearbyReply(await this.service.storesByEmployee(req.getVar('empId')));
  }

  @LegacyRoute('storeCategories')
  async storeCategories(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.storeIdsForCategory(req.getVar('categoryId')));
  }

  @LegacyRoute('nearbyStoresToprated')
  async nearbyStoresToprated(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.topRated(req.getVar('latitude'), req.getVar('longitude')));
  }

  /** StoreModel::getNearbyTopOffer() returned an empty list. */
  @LegacyRoute('getNearbyTopOfferStores')
  async getNearbyTopOfferStores(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply([]);
  }

  @LegacyRoute('searchStores')
  async searchStores(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(
      await this.service.searchStores(req.getVar('latitude'), req.getVar('longitude'), req.getVar('limit'), req.getVar('offset'), req.getVar('keyword')),
    );
  }

  @LegacyRoute('searchStoresAdmin')
  async searchStoresAdmin(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req, 'post', Http.BAD_REQUEST, Msg.NO_RECORDS);
    return listReply(await this.service.adminSearch(input.searchValue));
  }

  @LegacyRoute('newSearchStoresAdmin')
  async newSearchStoresAdmin(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req, 'post', Http.BAD_REQUEST, Msg.NO_RECORDS);
    const limit = !empty(input.limit) ? input.limit : '';
    const offset = !empty(input.offset) ? input.offset : 0;
    return listReply(await this.service.newAdminSearch(input.searchValue, limit, offset));
  }

  @LegacyRoute('wishListStores')
  async wishListStores(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.wishList(req.getVar('limit'), req.getVar('offset'), req.getVar('userId')));
  }

  @LegacyRoute('recentStores')
  async recentStores(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.recentList(req.getVar('limit'), req.getVar('offset')));
  }

  @LegacyRoute('timeSlots')
  timeSlots(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(this.service.timeSlots());
  }

  @LegacyRoute('getStoreCities')
  async getStoreCities(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.cityList());
  }

  @LegacyRoute('getStoreLocations')
  async getStoreLocations(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.storeLocations(req.getVar('foId') ?? ''));
  }

  @LegacyRoute('availableLocations')
  async availableLocations(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.availableLocations());
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.service.model.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.service.model.update(id, { status: 'NO' });
    await this.service.model.delete(id);
    return R.deleted();
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!file) throw new Error('Store/imageUpload: no file uploaded');
    const stored = await this.storage.store(file, 'images/store/', `${id ?? ''}.jpg`);
    return R.saved(await this.service.model.update(id, { image_path: this.storage.publicPath(stored) }));
  }

  /** Saves a store section/category on-off row (section_store_id). */
  @LegacyRoute('updateStatus')
  async updateStatus(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.storeId)) data.store_id = input.storeId;
    if (!empty(input.ssId)) data.store_section_id = input.ssId;
    if (!empty(input.scId)) data.store_category_id = input.scId;
    if (!empty(input.status)) data.status = input.status;
    if (!empty(input.id)) {
      await this.service.sectionCats.update(input.id, data);
      data.id = input.id;
    } else {
      data.id = await this.service.sectionCats.insert(data);
    }
    return R.saved(data);
  }

  @LegacyRoute('updateServingStatus')
  async updateServingStatus(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.servingStatus)) data.serving_status = input.servingStatus;
    if (!empty(input.id)) {
      await this.service.model.update(input.id, data);
      data.id = input.id;
    } else {
      data.id = await this.service.model.insert(data);
    }
    return R.saved(data);
  }

  @LegacyRoute('servingStatus')
  async servingStatus(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.servingStatus(req.getVar('storeId')));
  }

  @LegacyRoute('spTags')
  async spTags(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.productTags(req.getVar('storeId')));
  }

  @LegacyRoute('newList')
  async newList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const limit = !empty(req.getVar('limit')) ? req.getVar('limit') : '';
    const offset = !empty(req.getVar('offset')) ? req.getVar('offset') : 0;
    return listReply(
      await this.service.newList(
        limit,
        offset,
        req.getVar('frId') ?? '',
        req.getVar('catId') ?? '',
        req.getVar('cityName') ?? '',
        req.getVar('area') ?? '',
      ),
    );
  }

  /**
   * Daily settlement per store, merging each store's COD and ONLINE rows.
   * The loop is a line-for-line port of the PHP, including its quirks (a store
   * with one row in first position is skipped; total_tax is a formatted string
   * like "1,234.50", which PHP arithmetic reads as 1).
   */
  @LegacyRoute('getStoreSettlements')
  async getStoreSettlements(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req, 'post', Http.BAD_REQUEST, Msg.NO_RECORDS);
    const date = inputOr(input, 'date', phpDate('Y-m-d'));
    const list = await this.service.settlements(date);
    const formatted: Row[] = [];
    if (!empty(list)) {
      for (let i = 0; i <= list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          if (looseEquals(b.store_id, a.store_id)) {
            a.order_count = phpAdd(a.order_count, b.order_count);
            a.COD = a.pay_mode == 'COD' ? a.total_order : b.total_order;
            a.ONLINE = a.pay_mode == 'ONLINE' ? a.total_order : b.total_order;
            a.total_order = phpAdd(a.total_order, b.total_order);
            a.total_tax = phpAdd(a.total_tax, b.total_tax);
            formatted.push(a);
            if (i <= list.length) i++;
          } else {
            b.COD = b.pay_mode == 'COD' ? b.total_order : 0;
            b.ONLINE = b.pay_mode == 'ONLINE' ? b.total_order : 0;
            formatted.push(b);
          }
          break;
        }
      }
    }
    return listReply(formatted);
  }

  @LegacyRoute('getStoresByMarketingExe')
  async getStoresByMarketingExe(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const limit = !empty(req.getVar('limit')) ? req.getVar('limit') : '';
    const offset = !empty(req.getVar('offset')) ? req.getVar('offset') : 0;
    const executiveId = !empty(req.getVar('executive_id')) ? req.getVar('executive_id') : '';
    return listReply(await this.service.byMarketingExecutive(limit, offset, executiveId));
  }

  @LegacyRoute('getStoreDashboard')
  async getStoreDashboard(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const storeId = req.getVar('storeId') ?? '';
    const date = req.getVar('date') ?? '';
    const totalStoreAmount = await this.service.storeAmount(storeId);
    const todayStoreAmount = await this.service.storeAmount(storeId, date);
    return R.result(true, { totalStoreAmount, todayStoreAmount }, 'Records Retrived Successfully', Http.OK);
  }
}
