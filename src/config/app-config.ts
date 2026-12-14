import { Injectable } from '@nestjs/common';
import * as path from 'node:path';

/**
 * Reads settings from the environment. Each setting has a Nest-style name
 * (DB_HOST) and also accepts the CodeIgniter .env name (database.default.hostname),
 * so the PHP server's existing .env values can be reused as they are during
 * the migration.
 */
function env(names: string[], fallback?: string): string | undefined {
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined && value !== '') return value.replace(/^['"]|['"]$/g, '');
  }
  return fallback;
}

function envInt(names: string[], fallback: number): number {
  const value = env(names);
  const parsed = value === undefined ? NaN : parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envBool(names: string[], fallback: boolean): boolean {
  const value = env(names);
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

@Injectable()
export class AppConfig {
  readonly environment = env(['NODE_ENV', 'CI_ENVIRONMENT'], 'production')!;
  readonly port = envInt(['PORT'], 3000);

  /** The shared key every app sends in the `api-access-key` header. */
  readonly apiAccessKey = env(['API_ACCESS_KEY'], '')!;

  /** Public base URL of the PHP site (CodeIgniter app.baseURL); file URLs are built from it. */
  readonly baseUrl = env(['APP_BASE_URL', 'app.baseURL'], 'https://testapi.eatprotein.in/')!;

  /**
   * CodeIgniter ran with DBDebug off in production: a failed legacy model
   * write returned false (e.g. "id": false in the reply) instead of an error.
   * On by default in production to keep that contract; every swallowed error
   * is logged. Nutrition and subscription code always reports errors.
   */
  readonly legacySilentDbErrors = envBool(['LEGACY_SILENT_DB_ERRORS'], (env(['NODE_ENV', 'CI_ENVIRONMENT'], 'production') ?? 'production') === 'production');

  readonly db = {
    /** mysql2 (default) or pg. pg is not ready yet: see database.module.ts. */
    client: (env(['DB_CLIENT'], 'mysql2') === 'pg' ? 'pg' : 'mysql2') as 'pg' | 'mysql2',
    /** pg only: full connection string (takes priority over the DB_* fields). */
    url: env(['DATABASE_URL'], undefined),
    /** pg only: set true when DATABASE_URL is a managed cloud DB that requires TLS. */
    ssl: envBool(['DATABASE_SSL'], false),
    host: env(['DB_HOST', 'database.default.hostname'], '127.0.0.1')!,
    port: envInt(['DB_PORT', 'database.default.port'], env(['DB_CLIENT']) === 'pg' ? 5432 : 3306),
    user: env(['DB_USER', 'database.default.username'], 'root')!,
    password: env(['DB_PASSWORD', 'database.default.password'], '')!,
    database: env(['DB_NAME', 'database.default.database'], '')!,
    poolMax: envInt(['DB_POOL_MAX'], 10),
    debug: envBool(['DB_DEBUG'], false),
  };

  /**
   * CodeIgniter's WRITEPATH ("api/writable"). Uploads go to `<writablePath>/uploads`
   * and are served by the web server at `api/writable/uploads/...`, so during
   * the migration both apps must point at the same folder.
   */
  readonly writablePath = path.resolve(env(['WRITABLE_PATH'], path.join(process.cwd(), 'writable'))!);

  /**
   * The PHP site's document root (CodeIgniter FCPATH), where stored paths like
   * "api/writable/uploads/..." resolve. Defaults to two levels above WRITABLE_PATH.
   */
  readonly publicRoot = path.resolve(env(['PUBLIC_ROOT'], path.resolve(this.writablePath, '..', '..'))!);

  readonly firebase = {
    /** Service-account JSON file used for FCM (was api/writable/fcm/*.json). */
    serviceAccountPath: env(['FIREBASE_SERVICE_ACCOUNT', 'nutrition.firebaseServiceAccount'], ''),
    /** Service-account JSON for nutrition photo storage (was app/Config/serviceKey.json). */
    storageServiceAccountPath: env(['FIREBASE_STORAGE_SERVICE_ACCOUNT'], ''),
  };

  readonly razorpay = {
    keyId: env(['RAZORPAY_KEY_ID', 'razorpay.keyId'], '')!,
    keySecret: env(['RAZORPAY_KEY_SECRET', 'razorpay.keySecret'], '')!,
    /** Local tests only: secret for the fake gateway, and a switch to make fake refunds fail. */
    fakeSecret: env(['RAZORPAY_FAKE_SECRET', 'razorpay.fakeSecret'], '')!,
    fakeRefundFail: envBool(['RAZORPAY_FAKE_REFUND_FAIL', 'razorpay.fakeRefundFail'], false),
  };

  /** SMTP for the order emails (was hard-coded in Order::sendMail). */
  readonly mail = {
    host: env(['SMTP_HOST'], 'smtp.gmail.com')!,
    port: envInt(['SMTP_PORT'], 587),
    secure: envBool(['SMTP_SECURE'], false),
    user: env(['SMTP_USER'], '')!,
    password: env(['SMTP_PASSWORD'], '')!,
    from: env(['MAIL_FROM', 'SMTP_USER'], '')!,
    fromName: env(['MAIL_FROM_NAME'], 'EatProtein')!,
    /** Who receives "New Order Received" (comma-separated). */
    orderRecipients: (env(['ORDER_EMAIL_TO'], '') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };

  /** app/Config/Nutrition.php */
  readonly nutrition = {
    jwtSecret: env(['NUTRITION_JWT_SECRET', 'nutrition.jwtSecret'], '')!,
    tokenHours: envInt(['NUTRITION_TOKEN_HOURS', 'nutrition.tokenHours'], 12),
    usdaApiKey: env(['NUTRITION_USDA_API_KEY', 'nutrition.usdaApiKey'], 'DEMO_KEY')!,
    fatsecretClientId: env(['NUTRITION_FATSECRET_CLIENT_ID', 'nutrition.fatsecretClientId'], '')!,
    fatsecretClientSecret: env(['NUTRITION_FATSECRET_CLIENT_SECRET', 'nutrition.fatsecretClientSecret'], '')!,
    openFoodFactsUserAgent: env(['NUTRITION_OFF_USER_AGENT', 'nutrition.openFoodFactsUserAgent'], 'EatProtein Admin/1.0 (https://eatprotein.in)')!,
    openFoodFactsBaseUrl: env(['NUTRITION_OFF_BASE_URL', 'nutrition.openFoodFactsBaseUrl'], 'https://world.openfoodfacts.org')!,
    adminRoles: ['SUPER_ADMIN', 'ADMIN'],
    rolePermissions: {
      NUTRITION_EXPERT: ['NUTRITION_REVIEW'],
      CMS_EMPLOYEE: ['PRODUCT_UPDATE'],
    } as Record<string, string[]>,
    catalogTtl: envInt(['NUTRITION_CATALOG_TTL', 'nutrition.catalogTtl'], 300),
    batchSecondsPerRequest: envInt(['NUTRITION_BATCH_SECONDS', 'nutrition.batchSecondsPerRequest'], 20),
    photoUrlSeconds: envInt(['NUTRITION_PHOTO_URL_SECONDS', 'nutrition.photoUrlSeconds'], 3600),
    publicRateLimit: envInt(['NUTRITION_PUBLIC_RATE_LIMIT', 'nutrition.publicRateLimit'], 30),
    publicRateWindowSeconds: envInt(['NUTRITION_PUBLIC_RATE_WINDOW', 'nutrition.publicRateWindowSeconds'], 60),
  };

  /** app/Config/Subscription.php */
  readonly subscription = {
    cutoffTime: env(['SUBSCRIPTION_CUTOFF_TIME', 'subscription.cutoffTime'], '22:00')!,
    scheduleDays: envInt(['SUBSCRIPTION_SCHEDULE_DAYS', 'subscription.scheduleDays'], 14),
    maxPeriodDays: envInt(['SUBSCRIPTION_MAX_PERIOD_DAYS', 'subscription.maxPeriodDays'], 366),
    maxItems: envInt(['SUBSCRIPTION_MAX_ITEMS', 'subscription.maxItems'], 20),
    maxQuantity: envInt(['SUBSCRIPTION_MAX_QUANTITY', 'subscription.maxQuantity'], 50),
    maxRangeDays: envInt(['SUBSCRIPTION_MAX_RANGE_DAYS', 'subscription.maxRangeDays'], 62),
    notifications: envBool(['SUBSCRIPTION_NOTIFICATIONS', 'subscription.notifications'], true),
    ordersPerRun: envInt(['SUBSCRIPTION_ORDERS_PER_RUN', 'subscription.ordersPerRun'], 500),
    plans: env(['SUBSCRIPTION_PLANS', 'subscription.plans'], '7,15,30')!,
    paymentGateway: env(['SUBSCRIPTION_PAYMENT_GATEWAY', 'subscription.paymentGateway'], 'razorpay')!,
    paymentWindowHours: envInt(['SUBSCRIPTION_PAYMENT_WINDOW_HOURS', 'subscription.paymentWindowHours'], 24),
    refundAttempts: envInt(['SUBSCRIPTION_REFUND_ATTEMPTS', 'subscription.refundAttempts'], 5),
    merchantName: env(['SUBSCRIPTION_MERCHANT_NAME', 'subscription.merchantName'], 'EatProtein')!,
  };

  get isProduction(): boolean {
    return this.environment === 'production';
  }

  /** Prepaid plan sizes, ascending (Subscription::planSizes()). */
  planSizes(): number[] {
    const sizes = [...new Set(String(this.subscription.plans).split(',').map((s) => parseInt(s, 10) || 0))]
      .filter((n) => n > 0 && n <= 366)
      .sort((a, b) => a - b);
    return sizes.length ? sizes : [7, 15, 30];
  }

  /** base_url($path) */
  url(relative = ''): string {
    return this.baseUrl.replace(/\/+$/, '') + '/' + relative.replace(/^\/+/, '');
  }

  /** Startup check: refuse to boot without the settings every request needs. */
  assertValid(): void {
    const missing: string[] = [];
    if (!this.apiAccessKey) missing.push('API_ACCESS_KEY');
    if (!(this.db.client === 'pg' && this.db.url) && !this.db.database) missing.push('DB_NAME (or DATABASE_URL with DB_CLIENT=pg)');
    if (missing.length) throw new Error(`Missing required settings: ${missing.join(', ')}`);
  }
}
