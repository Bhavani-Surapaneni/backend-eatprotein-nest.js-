import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { CommonModule } from './common/common.module';
import { ApiKeyGuard } from './common/http/api-key.guard';
import { ReplyFilter } from './common/http/reply.filter';
import { FEATURE_MODULES } from './modules';

@Module({
  imports: [CommonModule, ...FEATURE_MODULES],
  providers: [
    { provide: APP_GUARD, useClass: ApiKeyGuard },
    { provide: APP_FILTER, useClass: ReplyFilter },
  ],
})
export class AppModule {}
