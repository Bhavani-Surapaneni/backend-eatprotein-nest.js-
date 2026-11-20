import { Injectable } from '@nestjs/common';

/**
 * Small in-process cache with expiry (CodeIgniter's file cache was used for
 * the same things: food-database tokens, lookup blocks, the analysed catalog,
 * throttling). With several Node processes each keeps its own copy, which
 * only means slightly more upstream calls.
 */
@Injectable()
export class MemoryCache {
  private readonly entries = new Map<string, { value: unknown; until: number }>();
  private readonly lastCall = new Map<string, Promise<void>>();

  get<T>(key: string): T | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.until <= Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.value as T;
  }

  set(key: string, value: unknown, ttlSeconds: number): void {
    this.entries.set(key, { value, until: Date.now() + Math.max(1, ttlSeconds) * 1000 });
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  /** Spaces calls with the same key at least `intervalMs` apart (Clients/Http::throttle). */
  async throttle(key: string, intervalMs: number): Promise<void> {
    const previous = this.lastCall.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => (release = resolve));
    this.lastCall.set(key, previous.then(() => next));
    await previous;
    const waitUntil = (this.get<number>(`throttle:${key}`) ?? 0) + intervalMs;
    const wait = waitUntil - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.set(`throttle:${key}`, Date.now(), Math.ceil(intervalMs / 1000) + 60);
    release();
  }
}
