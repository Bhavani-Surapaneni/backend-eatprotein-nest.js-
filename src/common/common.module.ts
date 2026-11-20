import { Global, Module } from '@nestjs/common';
import { AppConfig } from '../config/app-config';
import { DatabaseModule } from './database/database.module';
import { UploadStorage } from './files/upload-storage.service';
import { LegacyValidator } from './validation/legacy-validator';

/** Shared services every feature module uses. */
@Global()
@Module({
  imports: [DatabaseModule],
  providers: [AppConfig, LegacyValidator, UploadStorage],
  exports: [AppConfig, LegacyValidator, UploadStorage, DatabaseModule],
})
export class CommonModule {}
