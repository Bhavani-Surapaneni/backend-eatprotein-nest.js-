import { Controller } from '@nestjs/common';
import { saveRecord } from '../../common/database/crud';
import { Db, legacyPaginate, Row } from '../../common/database/db.service';
import { AppVersionModel, BrandModel, UomModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { UploadStorage } from '../../common/files/upload-storage.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { empty } from '../../common/php/php';
import { listReply } from './sub-category.controller';

/** Controllers/Brand.php */
@Controller('Brand')
export class BrandController {
  constructor(private readonly models: Models, private readonly db: Db, private readonly storage: UploadStorage) {}

  private get model() {
    return this.models.of(BrandModel);
  }

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.name)) data.name = input.name;
    // section_id is echoed back but not saved (not an allowed field), as before.
    if (!empty(input.sectionId)) data.section_id = input.sectionId;
    if (!empty(input.status)) data.status = input.status;
    data.id = await saveRecord(this.model, input.id, data);
    return R.saved(data);
  }

  /** BrandModel::getList($limit, $offset): includes soft-deleted brands (query builder, not the model). */
  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const qb = this.db.table('brand cc').select('cc.*');
    legacyPaginate(qb, req.getVar('limit'), req.getVar('offset'));
    return listReply(await qb);
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.model.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.model.update(id, { status: 'DISABLED' });
    await this.model.delete(id);
    return R.deleted();
  }

  /** No validation here in PHP: a request without a file failed with a 500. */
  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!file) throw new Error('Brand/imageUpload: no file uploaded');
    const stored = await this.storage.store(file, 'images/brand/', `${id}.jpg`);
    return R.saved(await this.model.update(id, { image_path: this.storage.publicPath(stored) }));
  }
}

/** Controllers/Uom.php */
@Controller('Uom')
export class UomController {
  constructor(private readonly models: Models, private readonly db: Db) {}

  private get model() {
    return this.models.of(UomModel);
  }

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.name)) data.name = input.name;
    data.id = await saveRecord(this.model, input.id, data);
    return R.saved(data);
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.db.table('uom mc').distinct(this.db.raw('mc.*')));
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.model.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.model.delete(id);
    return R.deleted();
  }
}

/** Controllers/AppVersion.php */
@Controller('AppVersion')
export class AppVersionController {
  constructor(private readonly models: Models, private readonly db: Db) {}

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.aev)) data.android_employee_version = input.aev;
    if (!empty(input.av)) data.android_version = input.av;
    if (!empty(input.iev)) data.ios_employee_version = input.iev;
    if (!empty(input.iv)) data.ios_version = input.iv;
    data.id = await saveRecord(this.models.of(AppVersionModel), input.id, data);
    return R.saved(data);
  }

  /** The first app_version row (null when there is none). */
  @LegacyRoute('appVersionInfo')
  async appVersionInfo(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const rows: Row[] = await this.db.table('app_version').select('*').limit(1);
    return R.result(true, rows[0] ?? null, 'Records Retrived Successfully', Http.OK);
  }
}
