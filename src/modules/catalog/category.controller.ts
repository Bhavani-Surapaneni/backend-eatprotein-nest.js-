import { Controller } from '@nestjs/common';
import { UploadStorage } from '../../common/files/upload-storage.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { empty } from '../../common/php/php';
import { LegacyValidator } from '../../common/validation/legacy-validator';
import { CategoryService } from './category.service';

/** Controllers/Category.php */
@Controller('Category')
export class CategoryController {
  constructor(
    private readonly service: CategoryService,
    private readonly validator: LegacyValidator,
    private readonly storage: UploadStorage,
  ) {}

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Record<string, unknown> = {};
    if (!empty(input.name)) data.name = input.name;
    if (!empty(input.status)) data.status = input.status;
    data.id = await this.service.save(input.id, data);
    return R.saved(data);
  }

  @LegacyRoute('updateOrder')
  async updateOrder(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    await this.service.updateOrder(Array.isArray(input) ? input : Object.values(input));
    return R.saved(input);
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const list = await this.service.list(req.getVar('limit'), req.getVar('offset'), req.getVar('status'));
    if (!empty(list)) return R.ok(list);
    return R.result(true, null, Msg.NO_RECORDS, Http.OK, Http.NO_CONTENT);
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.service.find(id, true);
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.service.delete(id);
    return R.deleted();
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!this.validator.validateUpload(file, { mimeIn: ['image/jpg', 'image/jpeg', 'image/png'], maxSizeKb: 1024 })) {
      return R.fieldsRequired();
    }
    const stored = await this.storage.store(file!, 'images/category/', `${id}.jpg`);
    const result = await this.service.setImage(id, this.storage.publicPath(stored));
    return R.saved(result);
  }

  @LegacyRoute('updateTags')
  async updateTags(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Record<string, unknown> = {};
    if (!empty(input.categoryId)) data.category_id = input.categoryId;
    if (!empty(input.tagIds)) await this.service.replaceTags(input.categoryId, input.tagIds);
    return R.saved(data);
  }
}
