/** A prompt sent through the load balancer. */
export interface LLMRequest {
  prompt: string;
  /** Maximum tokens the provider should generate. */
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  /** Streaming is accepted on the request. Providers currently return a full response. */
  stream?: boolean;
  /** Overrides the provider timeout for this request, in milliseconds. */
  timeout?: number;
  /** Separates cache entries and rate limits for one caller. */
  tenantId?: string;
  /** Skips the response cache for this request. */
  bypassCache?: boolean;
}

/** A completed provider response. */
export interface LLMResponse {
  content: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  model: string;
  provider: string;
  finishReason?: string;
  /** True when the response came from the cache. */
  cached?: boolean;
}

import type { CacheOptions } from './cache';
import type { EventListener } from './events';

/** Controls a mock provider used in tests. */
export interface MockOptions {
  latencyMs?: number;
  failFirst?: number;
  alwaysFail?: boolean;
  statusCode?: number;
  response?: string;
  completionTokens?: number;
  onCall?: (request: LLMRequest) => void;
}

/** One provider the balancer can send a request to. */
export interface ProviderConfig {
  name: 'openai' | 'claude' | 'gemini' | 'cohere' | 'mistral' | 'perplexity' | 'ollama' | 'together' | 'groq' | string;
  type?: string;
  apiKey: string;
  model: string;
  baseUrl?: string;
  /** Relative share used by the weighted strategy. Defaults to 1. */
  weight?: number;
  /** Request timeout in milliseconds. Defaults to 30000. */
  timeout?: number;
  /** When true, the timeout follows recent latency within the min and max bounds. */
  adaptiveTimeout?: boolean;
  /** Lower bound for an adaptive timeout, in milliseconds. */
  minTimeout?: number;
  /** Upper bound for an adaptive timeout, in milliseconds. */
  maxTimeout?: number;
  maxRetries?: number;
  tokensPerMinute?: number;
  requestsPerMinute?: number;
  mock?: MockOptions;
}

/**
 * Configuration for a load balancer.
 *
 * @example
 * const config: LoadBalancerConfig = {
 *   strategy: 'round-robin',
 *   providers: [{ name: 'openai', apiKey: 'key', model: 'gpt-3.5-turbo', timeout: 15000 }],
 * };
 */
export interface LoadBalancerConfig {
  strategy: 'round-robin' | 'failover' | 'weighted' | 'latency' | 'token-aware' | 'custom' | 'agent';
  providers: ProviderConfig[];
  customStrategy?: (providers: ProviderConfig[]) => ProviderConfig;
  /** Fallback timeout in milliseconds when a provider has none. */
  globalTimeout?: number;
  maxRetries?: number;
  retryDelay?: number;
  crossProviderFailover?: boolean;
  onEvent?: EventListener;
  cache?: CacheOptions;
  healthAware?: boolean;
  healthWindow?: number;
  healthCooldownMs?: number;
  latencyExploration?: number;
  agentTimeoutMs?: number;
  agentFallback?: 'round-robin' | 'failover' | 'weighted' | 'latency' | 'token-aware';
  /** When true, the decision function receives the prompt text. Off by default. */
  agentSendPrompt?: boolean;
  agentDecide?: (input: {
    promptLength: number;
    prompt?: string;
    providers: ProviderConfig[];
    stats: { [key: string]: ProviderStats };
  }) => { provider: string; reason?: string } | string;
  onAgentDecision?: (decision: { provider: string; reason: string; fallback: boolean }) => void;
  tenantLimits?: {
    requestsPerMinute?: number;
    tokensPerMinute?: number;
  };
}

/** Running totals for one provider. */
export interface ProviderStats {
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  averageResponseTime: number;
  ewmaLatency?: number;
  lastRequestTime?: Date;
  lastFailureTime?: Date;
  isHealthy: boolean;
}

/** Provider stats keyed by provider name. */
export interface LoadBalancerStats {
  [providerName: string]: ProviderStats;
}

/** An error returned by one provider call. */
export class LLMError extends Error {
  constructor(
    message: string,
    public provider: string,
    public statusCode?: number,
    public originalError?: Error
  ) {
    super(message);
    this.name = 'LLMError';
  }
}

/** An error raised when the balancer cannot complete a request. */
export class LoadBalancerError extends Error {
  constructor(message: string, public errors: LLMError[] = [], public retryAfterMs?: number) {
    super(message);
    this.name = 'LoadBalancerError';
  }
}
