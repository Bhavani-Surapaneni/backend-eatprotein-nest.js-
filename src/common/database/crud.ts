import { empty } from '../php/php';
import { CiModel } from './ci-model';
import { Row } from './db.service';

/**
 * The legacy "update" endpoints' save step: update the row when the input has
 * an id, else insert. Returns the value the controllers echo back as `id`
 * (the id as the client sent it, or the new auto-increment id).
 */
export async function saveRecord(model: CiModel, id: unknown, data: Row): Promise<unknown> {
  if (!empty(id)) {
    await model.update(id as string, data);
    return id;
  }
  return model.insert(data);
}
