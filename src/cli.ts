// The spark commands (app/Commands), for cron:
//   node dist/cli.js subscriptions:schedule        (every few minutes, and after the cutoff)
//   node dist/cli.js nutrition:autofill [seconds]  (default 50)
process.env.TZ = 'Asia/Kolkata';

import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadEnvFile } from './config/load-env';
import { EnrichmentService } from './modules/nutrition/services/enrichment.service';
import { SchedulerService } from './modules/subscriptions/subscriptions.services';

async function main(): Promise<number> {
  loadEnvFile();
  const [command, arg] = process.argv.slice(2);
  if (command !== 'subscriptions:schedule' && command !== 'nutrition:autofill') {
    console.error('Usage: cli.js subscriptions:schedule | nutrition:autofill [seconds]');
    return 2;
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn', 'log'] });
  try {
    if (command === 'subscriptions:schedule') {
      const r = await app.get(SchedulerService).run();
      if (!r.ran) {
        console.log(r.message);
        return 0;
      }
      console.log(
        `today=${r.today} synced=${r.statusesSynced} pausesEnded=${r.pausesEnded} generated=${r.deliveriesGenerated} ordersCreated=${r.ordersCreated} ` +
          `failed=${r.deliveriesFailed} cancelled=${r.deliveriesCancelled} completed=${r.subscriptionsCompleted}`,
      );
      for (const f of r.failures) console.log(` failed delivery ${f.deliveryId}: ${f.reasonCode}`);
    } else {
      const seconds = Math.max(1, parseInt(arg ?? '50', 10) || 50);
      const p = await app.get(EnrichmentService).batchProgress(seconds);
      console.log(
        `running=${p.running ? 'yes' : 'no'} processed=${p.processed}/${p.total} applied=${p.applied} suggested=${p.suggested} noMatch=${p.noMatch} errors=${p.errors}`,
      );
    }
    return 0;
  } finally {
    await app.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
