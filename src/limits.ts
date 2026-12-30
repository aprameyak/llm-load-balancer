import { LLMRequest } from './types';

export const WINDOW_MS = 60000;
export const DEFAULT_COMPLETION_ESTIMATE = 256;
const MAX_TENANTS = 10000;

export function estimatePromptTokens(request: LLMRequest): number {
  const historyLength = request.history?.length ? JSON.stringify(request.history).length : 0;
  return Math.ceil((request.prompt.length + historyLength) / 4);
}

export function estimateTokens(request: LLMRequest): number {
  return estimatePromptTokens(request) + (request.maxTokens ?? DEFAULT_COMPLETION_ESTIMATE);
}

interface Entry {
  at: number;
  tokens: number;
}

export interface Reservation {
  entry: Entry;
}

export class SlidingWindow {
  private entries: Entry[] = [];

  private prune(now: number) {
    const cutoff = now - WINDOW_MS;
    let drop = 0;
    while (drop < this.entries.length && this.entries[drop].at <= cutoff) drop++;
    if (drop > 0) this.entries.splice(0, drop);
  }

  tokens(now: number): number {
    this.prune(now);
    return this.entries.reduce((sum, entry) => sum + entry.tokens, 0);
  }

  requests(now: number): number {
    this.prune(now);
    return this.entries.length;
  }

  retryAfter(now: number): number {
    this.prune(now);
    return this.entries.length === 0 ? 0 : Math.max(this.entries[0].at + WINDOW_MS - now, 0);
  }

  isEmpty(now: number): boolean {
    this.prune(now);
    return this.entries.length === 0;
  }

  reserve(tokens: number, now: number): Reservation {
    this.prune(now);
    const entry = { at: now, tokens };
    this.entries.push(entry);
    return { entry };
  }
}

export interface Limits {
  requestsPerMinute?: number;
  tokensPerMinute?: number;
}

export interface Headroom {
  allowed: boolean;
  fraction: number;
}

function validCount(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function remainingFraction(limit: number, used: number, needed: number): number | undefined {
  if (!Number.isFinite(limit) || limit <= 0 || !validCount(used) || !validCount(needed)) {
    return undefined;
  }
  const left = limit - used;
  return left < needed ? undefined : left / limit;
}

export function headroom(window: SlidingWindow, limits: Limits, estimate: number, now: number): Headroom {
  // An omitted limit is unlimited. An invalid configured limit cannot admit requests.
  const tokens = limits.tokensPerMinute === undefined
    ? 1
    : remainingFraction(limits.tokensPerMinute, window.tokens(now), estimate);
  if (tokens === undefined) return { allowed: false, fraction: 0 };
  const requests = limits.requestsPerMinute === undefined
    ? 1
    : remainingFraction(limits.requestsPerMinute, window.requests(now), 1);
  if (requests === undefined) return { allowed: false, fraction: 0 };
  return { allowed: true, fraction: Math.min(tokens, requests) };
}

export class ProviderLimiter {
  private windows = new Map<string, SlidingWindow>();

  private window(name: string): SlidingWindow {
    let window = this.windows.get(name);
    if (!window) {
      window = new SlidingWindow();
      this.windows.set(name, window);
    }
    return window;
  }

  check(name: string, limits: Limits, estimate: number, now: number): Headroom {
    return headroom(this.window(name), limits, estimate, now);
  }

  reserve(name: string, estimate: number, now: number): Reservation {
    return this.window(name).reserve(estimate, now);
  }

  usage(name: string, now: number): { tokens: number; requests: number } {
    const window = this.window(name);
    return { tokens: window.tokens(now), requests: window.requests(now) };
  }

  retryAfter(name: string, now: number): number {
    return this.window(name).retryAfter(now);
  }

  remove(name: string) {
    this.windows.delete(name);
  }
}

export function settle(reservation: Reservation, actualTokens = 0) {
  // Keep the estimate if the provider returned a malformed usage count.
  if (validCount(actualTokens)) reservation.entry.tokens = actualTokens;
}

export class RateLimitError extends Error {
  constructor(message: string, public tenantId: string, public retryAfterMs: number) {
    super(message);
    this.name = 'RateLimitError';
  }
}

export class TenantLimiter {
  private windows = new Map<string, SlidingWindow>();

  constructor(private limits: Limits) { }

  private window(tenantId: string, now: number): SlidingWindow {
    let window = this.windows.get(tenantId);
    if (!window) {
      if (this.windows.size >= MAX_TENANTS) this.evict(now);
      window = new SlidingWindow();
      this.windows.set(tenantId, window);
    } else {
      this.windows.delete(tenantId);
      this.windows.set(tenantId, window);
    }
    return window;
  }

  private evict(now: number) {
    for (const [id, window] of this.windows) {
      if (window.isEmpty(now)) this.windows.delete(id);
    }
    while (this.windows.size >= MAX_TENANTS) {
      const oldest = this.windows.keys().next().value;
      if (oldest === undefined) break;
      this.windows.delete(oldest);
    }
  }

  admit(tenantId: string, estimate: number, now: number): Reservation {
    const window = this.window(tenantId, now);
    const result = headroom(window, this.limits, estimate, now);
    if (!result.allowed) {
      throw new RateLimitError(
        `Rate limit reached for tenant ${tenantId}`,
        tenantId,
        window.retryAfter(now)
      );
    }
    return window.reserve(estimate, now);
  }

  tenants(): number {
    return this.windows.size;
  }
}
