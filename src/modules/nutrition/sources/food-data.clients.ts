import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../../config/app-config';
import { ApiError } from '../core/api-error';
import { MemoryCache } from '../core/memory-cache.service';
import { asArray, mapOpenFoodFacts, OFF_FIELDS, USDA_DATA_TYPES } from './adapters';

const TIMEOUT_MS = 10_000;

interface HttpResult {
  status: number;
  body: any;
  text: string;
}

/** Clients/Http.php: a JSON request with a 10 s timeout. */
async function request(method: string, url: string, headers: Record<string, string> = {}, body?: string): Promise<HttpResult> {
  const res = await fetch(url, { method, headers, body, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed, text };
}

const rateLimitMessage = (source: string, retryAt: number) =>
  `${source} lookup limit reached; ${source} results will be back in about ${Math.max(1, Math.ceil((retryAt - Date.now() / 1000) / 60))} min`;

/**
 * The external food databases: USDA FoodData Central, Open Food Facts and
 * FatSecret (Clients/*.php), with their throttling, rate-limit blocks and
 * FatSecret's OAuth token cache.
 */
@Injectable()
export class FoodDataClients {
  private readonly logger = new Logger('FoodData');

  constructor(private readonly config: AppConfig, private readonly cache: MemoryCache) {}

  private block(source: string, untilSeconds: number, reason: string): void {
    this.cache.set(`nutrition_blocked_${source}`, { until: untilSeconds, reason }, untilSeconds - Date.now() / 1000);
  }

  private blocked(source: string): string | null {
    const b = this.cache.get<{ until: number; reason: string }>(`nutrition_blocked_${source}`);
    return b && b.until > Date.now() / 1000 ? b.reason : null;
  }

  /* ---------- USDA ---------- */

  private usdaKey(): string {
    return this.config.nutrition.usdaApiKey || 'DEMO_KEY';
  }

  usesDemoKey(): boolean {
    return this.usdaKey() === 'DEMO_KEY';
  }

  async usdaSearch(query: string, pageSize = 8): Promise<any[]> {
    if (query.trim() === '') return [];
    const reason = this.blocked('USDA');
    if (reason) throw new Error(reason);
    await this.cache.throttle('usda', 3700);
    const res = await request(
      'POST',
      `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(this.usdaKey())}`,
      { 'Content-Type': 'application/json' },
      JSON.stringify({ query, dataType: USDA_DATA_TYPES, pageSize }),
    );
    if (res.status === 429) {
      const until = Math.floor(Date.now() / 1000) + 3600;
      const message = rateLimitMessage('USDA', until);
      this.block('USDA', until, message);
      this.logger.warn(`USDA rate limit reached${this.usesDemoKey() ? ' (DEMO_KEY: set nutrition.usdaApiKey)' : ''}`);
      throw new Error(message);
    }
    if (res.status < 200 || res.status >= 300) {
      this.logger.warn(`USDA search "${query}" failed: HTTP ${res.status} ${res.text.replace(/\s+/g, ' ').slice(0, 200)}`);
      throw new Error(`USDA search failed: HTTP ${res.status}`);
    }
    return res.body?.foods ?? [];
  }

  /* ---------- Open Food Facts ---------- */

  private async offGet(url: string, notFoundIsEmpty = false): Promise<any> {
    let res: HttpResult;
    try {
      res = await request('GET', url, { 'User-Agent': this.config.nutrition.openFoodFactsUserAgent, Accept: 'application/json' });
    } catch (error) {
      this.logger.warn(`Open Food Facts request failed: ${(error as Error).message}`);
      throw new Error('Open Food Facts is not reachable');
    }
    if (res.status === 404 && notFoundIsEmpty) return null;
    if (res.status === 429) throw new Error(rateLimitMessage('Open Food Facts', Date.now() / 1000 + 60));
    if (res.status < 200 || res.status >= 300) throw new Error(`Open Food Facts HTTP ${res.status}`);
    return res.body;
  }

  async offFetchProduct(barcode: string): Promise<any | null> {
    if (!/^\d{8,14}$/.test(barcode)) throw ApiError.badRequest('Barcode must be 8-14 digits (EAN/UPC)');
    await this.cache.throttle('off-product', 700);
    const base = (this.config.nutrition.openFoodFactsBaseUrl.trim() || 'https://world.openfoodfacts.org').replace(/\/+$/, '');
    const body = await this.offGet(`${base}/api/v2/product/${barcode}.json?fields=${OFF_FIELDS}`, true);
    return body?.status === 1 && body.product ? body.product : null;
  }

  async offSearch(query: string, pageSize = 8): Promise<any[]> {
    if (query.trim() === '') return [];
    await this.cache.throttle('off-search', 6500);
    const params = new URLSearchParams({ q: query, page_size: String(pageSize), fields: OFF_FIELDS });
    const hits: any[] = (await this.offGet(`https://search.openfoodfacts.org/search?${params}`))?.hits ?? [];
    const india = (p: any) => (p.countries_tags ?? []).includes('en:india');
    return [...hits.filter(india), ...hits.filter((p) => !india(p))];
  }

  /** GET admin/lookup/barcode/:code */
  async offLookup(barcode: string): Promise<Record<string, unknown>> {
    let product: any;
    try {
      product = await this.offFetchProduct(barcode);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw ApiError.badGateway('Open Food Facts is not reachable right now; try again');
    }
    if (!product) return { found: false, barcode };
    return { found: true, barcode, source: 'OPEN_FOOD_FACTS', ...mapOpenFoodFacts(product) };
  }

  /* ---------- FatSecret ---------- */

  fatSecretConfigured(): boolean {
    return this.config.nutrition.fatsecretClientId !== '' && this.config.nutrition.fatsecretClientSecret !== '';
  }

  async fatSecretSearch(query: string, maxResults = 8): Promise<any[]> {
    if (!this.fatSecretConfigured() || query.trim() === '') return [];
    const body = await this.fatSecretCall({ method: 'foods.search', search_expression: query, max_results: String(maxResults) });
    return asArray(body?.foods?.food ?? null);
  }

  async fatSecretGet(foodId: string): Promise<any | null> {
    const body = await this.fatSecretCall({ method: 'food.get.v5', food_id: foodId });
    return body?.food ? { ...body.food, apiVersion: 'v5' } : null;
  }

  private async fatSecretCall(params: Record<string, string>): Promise<any> {
    const reason = this.blocked('FatSecret');
    if (reason) throw new Error(reason);
    await this.cache.throttle('fatsecret', 400);
    const url = `https://platform.fatsecret.com/rest/server.api?${new URLSearchParams({ ...params, format: 'json' })}`;
    let res: HttpResult;
    try {
      res = await request('GET', url, { Authorization: `Bearer ${await this.fatSecretToken()}` });
    } catch (error) {
      this.logger.warn(`FatSecret request failed: ${(error as Error).message}`);
      throw new Error('FatSecret is not reachable');
    }
    if (res.status === 401) this.cache.delete('nutrition_fatsecret_token');
    if (res.status < 200 || res.status >= 300) throw new Error(`FatSecret HTTP ${res.status}`);
    const body = res.body ?? {};
    if (body.error) {
      const code = body.error.code ?? null;
      const message = String(body.error.message ?? '').trim();
      if (code === 21) {
        const blockReason = `FatSecret refused this server's IP; allow it in the FatSecret dashboard (${message})`;
        this.block('FatSecret', Math.floor(Date.now() / 1000) + 600, blockReason);
        this.logger.warn(blockReason);
        throw new Error(blockReason);
      }
      if (code === 12 || code === 22) throw new Error(rateLimitMessage('FatSecret', Date.now() / 1000 + 60));
      throw new Error(`FatSecret error ${code}: ${message}`);
    }
    return body;
  }

  private async fatSecretToken(): Promise<string> {
    const cached = this.cache.get<string>('nutrition_fatsecret_token');
    if (cached) return cached;
    const { fatsecretClientId: id, fatsecretClientSecret: secret } = this.config.nutrition;
    const res = await request(
      'POST',
      'https://oauth.fatsecret.com/connect/token',
      {
        Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      new URLSearchParams({ grant_type: 'client_credentials', scope: 'basic' }).toString(),
    );
    const token = res.body?.access_token ?? null;
    if (res.status < 200 || res.status >= 300 || !token) {
      const error = res.body?.error ?? `HTTP ${res.status}`;
      throw new Error(`FatSecret sign-in failed: ${error}; check nutrition.fatsecretClientId/Secret`);
    }
    this.cache.set('nutrition_fatsecret_token', token, Math.max(60, Number(res.body?.expires_in ?? 86400) - 300));
    return token;
  }
}
