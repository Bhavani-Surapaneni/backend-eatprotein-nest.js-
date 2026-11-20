import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../config/app-config';
import { CiModel, ModelDefinition } from './ci-model';
import { Db } from './db.service';

/** `model('App\Models\XModel')`: one shared CiModel per definition. */
@Injectable()
export class Models {
  private readonly cache = new Map<ModelDefinition, CiModel>();
  private readonly logger = new Logger('LegacyQuery');

  constructor(private readonly db: Db, private readonly config: AppConfig) {}

  of(def: ModelDefinition): CiModel {
    let model = this.cache.get(def);
    if (!model) {
      model = new CiModel(this.db, def, this.config.legacySilentDbErrors);
      this.cache.set(def, model);
    }
    return model;
  }

  /**
   * `$db->query($sql)` for a legacy write statement. With LEGACY_SILENT_DB_ERRORS
   * a failing statement is logged and ignored, as CodeIgniter did in production.
   */
  async rawWrite(sql: string, bindings: readonly unknown[] = []): Promise<boolean> {
    try {
      await this.db.exec(sql, bindings);
      return true;
    } catch (error) {
      if (!this.config.legacySilentDbErrors) throw error;
      this.logger.error(`Statement failed (ignored as CodeIgniter did): ${(error as Error).message}`);
      return false;
    }
  }
}
