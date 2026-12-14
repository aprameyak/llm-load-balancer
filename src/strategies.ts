import { ProviderConfig, ProviderStats } from './types';

/** Extra signals a strategy may use when choosing a provider. */
export interface SelectionContext {
  headroom: { [providerName: string]: number };
  promptLength?: number;
  prompt?: string;
}

/**
 * Chooses one configured provider for the next request.
 *
 * @example
 * const strategy: LoadBalancingStrategy = new RoundRobinStrategy();
 * const provider = strategy.selectProvider(providers, stats);
 */
export interface LoadBalancingStrategy {
  selectProvider(
    providers: ProviderConfig[],
    stats: { [key: string]: ProviderStats },
    context?: SelectionContext
  ): ProviderConfig;
}

/** Cycles through providers in order. */
export class RoundRobinStrategy implements LoadBalancingStrategy {
  private currentIndex = 0;

  selectProvider(providers: ProviderConfig[]): ProviderConfig {
    if (providers.length === 0) {
      throw new Error('No providers available');
    }

    const provider = providers[this.currentIndex % providers.length];
    this.currentIndex = (this.currentIndex + 1) % Number.MAX_SAFE_INTEGER;
    return provider;
  }
}

/** Uses the first healthy provider, or the first provider if none are healthy. */
export class FailoverStrategy implements LoadBalancingStrategy {
  selectProvider(providers: ProviderConfig[], stats: { [key: string]: ProviderStats }): ProviderConfig {
    if (providers.length === 0) {
      throw new Error('No providers available');
    }

    for (const provider of providers) {
      const providerStats = stats[provider.name];
      if (!providerStats || providerStats.isHealthy) {
        return provider;
      }
    }

    return providers[0];
  }
}

/** Picks a provider at random, with probability proportional to weight. */
export class WeightedStrategy implements LoadBalancingStrategy {
  selectProvider(providers: ProviderConfig[]): ProviderConfig {
    if (providers.length === 0) {
      throw new Error('No providers available');
    }

    const weights = providers.map((provider) => Math.max(provider.weight ?? 1, 0));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total <= 0) {
      return providers[0];
    }

    const random = Math.random() * total;
    let cumulative = 0;
    for (let i = 0; i < providers.length; i++) {
      cumulative += weights[i];
      if (random < cumulative) {
        return providers[i];
      }
    }

    return providers[providers.length - 1];
  }
}

/** Successful samples collected before latency routing prefers the fastest provider. */
export const LATENCY_WARMUP_SAMPLES = 3;

/** Prefers the provider with the lowest recent latency after a short warmup. */
export class LatencyStrategy implements LoadBalancingStrategy {
  private warmupIndex = 0;

  constructor(private exploration = 0.05) { }

  selectProvider(providers: ProviderConfig[], stats: { [key: string]: ProviderStats }): ProviderConfig {
    if (providers.length === 0) {
      throw new Error('No providers available');
    }

    const cold = providers.filter(
      (provider) => (stats[provider.name]?.successfulRequests ?? 0) < LATENCY_WARMUP_SAMPLES
    );
    if (cold.length > 0) {
      const provider = cold[this.warmupIndex % cold.length];
      this.warmupIndex++;
      return provider;
    }

    if (providers.length > 1 && Math.random() < this.exploration) {
      return providers[Math.floor(Math.random() * providers.length)];
    }

    let best = providers[0];
    let bestLatency = latencyOf(stats[best.name]);
    for (const provider of providers.slice(1)) {
      const latency = latencyOf(stats[provider.name]);
      if (latency < bestLatency) {
        best = provider;
        bestLatency = latency;
      }
    }
    return best;
  }
}

function latencyOf(stats?: ProviderStats): number {
  return stats?.ewmaLatency ?? stats?.averageResponseTime ?? Number.POSITIVE_INFINITY;
}

/** Prefers the provider with the most remaining token or request headroom. */
export class TokenAwareStrategy implements LoadBalancingStrategy {
  private tieBreaker = 0;

  selectProvider(
    providers: ProviderConfig[],
    _stats: { [key: string]: ProviderStats },
    context?: SelectionContext
  ): ProviderConfig {
    if (providers.length === 0) {
      throw new Error('No providers available');
    }

    const score = (provider: ProviderConfig) =>
      (context?.headroom[provider.name] ?? 1) * Math.max(provider.weight ?? 1, 0);
    const best = Math.max(...providers.map(score));
    const leaders = providers.filter((provider) => score(provider) >= best - 1e-9);
    const provider = leaders[this.tieBreaker % leaders.length];
    this.tieBreaker++;
    return provider;
  }
}

/**
 * Delegates provider choice to a caller-supplied function.
 *
 * @example
 * const strategy = new CustomStrategy((providers) => providers[0]);
 */
export class CustomStrategy implements LoadBalancingStrategy {
  constructor(private strategyFunction: (providers: ProviderConfig[]) => ProviderConfig) { }

  selectProvider(providers: ProviderConfig[]): ProviderConfig {
    return this.strategyFunction(providers);
  }
}

/** Optional settings passed through when a named strategy is created. */
export interface StrategyOptions {
  latencyExploration?: number;
}

export interface AgentDecision {
  provider: string;
  reason?: string;
}

export interface AgentDecisionInput {
  promptLength: number;
  prompt?: string;
  providers: ProviderConfig[];
  stats: { [key: string]: ProviderStats };
}

export interface AgentDecisionLog {
  provider: string;
  reason: string;
  fallback: boolean;
}

/** Picks a provider from local request features and falls back when the decision is unusable. */
export class AgentStrategy implements LoadBalancingStrategy {
  readonly decisions: AgentDecisionLog[] = [];
  private fallback: LoadBalancingStrategy;

  constructor(
    private decide?: (input: AgentDecisionInput) => AgentDecision | string,
    private timeoutMs = 500,
    fallback: LoadBalancingStrategy = new WeightedStrategy(),
    private sendPrompt = false,
    private onDecision?: (decision: AgentDecisionLog) => void
  ) {
    this.fallback = fallback;
  }

  selectProvider(
    providers: ProviderConfig[],
    stats: { [key: string]: ProviderStats },
    context?: SelectionContext
  ): ProviderConfig {
    if (providers.length === 0) {
      throw new Error('No providers available');
    }
    const healthy = providers.filter((provider) => stats[provider.name]?.isHealthy !== false);
    const pool = healthy.length > 0 ? healthy : providers;
    const started = Date.now();
    try {
      const chosen = this.decide
        ? this.decide({
            promptLength: context?.promptLength ?? context?.prompt?.length ?? 0,
            prompt: this.sendPrompt ? context?.prompt : undefined,
            providers: pool,
            stats,
          })
        : this.route(pool, stats, context?.promptLength ?? 0);
      if (Date.now() - started > this.timeoutMs) {
        return this.useFallback(pool, stats, context, 'decision timed out');
      }
      const name = typeof chosen === 'string' ? chosen : chosen?.provider;
      const reason = typeof chosen === 'string' ? 'agent choice' : chosen?.reason || 'agent choice';
      if (typeof name !== 'string' || name.trim() === '') {
        return this.useFallback(pool, stats, context, 'invalid agent output');
      }
      const match = pool.find((provider) => provider.name === name);
      if (!match) {
        return this.useFallback(pool, stats, context, 'unknown provider');
      }
      this.record({ provider: match.name, reason, fallback: false });
      return match;
    } catch {
      return this.useFallback(pool, stats, context, 'agent error');
    }
  }

  private route(
    providers: ProviderConfig[],
    stats: { [key: string]: ProviderStats },
    promptLength: number
  ): AgentDecision {
    const ranked = [...providers].sort((a, b) => {
      const latencyA = stats[a.name]?.averageResponseTime || Number.POSITIVE_INFINITY;
      const latencyB = stats[b.name]?.averageResponseTime || Number.POSITIVE_INFINITY;
      if (latencyA !== latencyB) return latencyA - latencyB;
      const weightA = a.weight ?? 1;
      const weightB = b.weight ?? 1;
      if (weightA !== weightB) return weightB - weightA;
      return a.name.localeCompare(b.name);
    });
    const pick = promptLength > 2000 ? ranked[ranked.length - 1] : ranked[0];
    return { provider: pick.name, reason: promptLength > 2000 ? 'long prompt' : 'lowest latency' };
  }

  private useFallback(
    providers: ProviderConfig[],
    stats: { [key: string]: ProviderStats },
    context: SelectionContext | undefined,
    reason: string
  ): ProviderConfig {
    const provider = this.fallback.selectProvider(providers, stats, context);
    this.record({ provider: provider.name, reason, fallback: true });
    return provider;
  }

  private record(decision: AgentDecisionLog) {
    this.decisions.push(decision);
    if (this.decisions.length > 50) this.decisions.shift();
    this.onDecision?.(decision);
  }
}

const strategyMap: Record<
  string,
  (
    providers: ProviderConfig[],
    customStrategy?: (providers: ProviderConfig[]) => ProviderConfig,
    options?: StrategyOptions
  ) => LoadBalancingStrategy
> = {
  'round-robin': () => new RoundRobinStrategy(),
  'failover': () => new FailoverStrategy(),
  'weighted': () => new WeightedStrategy(),
  'token-aware': () => new TokenAwareStrategy(),
  'latency': (_providers, _custom, options) => new LatencyStrategy(options?.latencyExploration),
  'agent': () => new AgentStrategy(),
  'custom': (providers, customStrategy) => {
    if (!customStrategy) {
      throw new Error('Custom strategy function is required for custom strategy type');
    }
    return new CustomStrategy(customStrategy);
  },
};

/**
 * Builds a strategy by name.
 *
 * @example
 * const strategy = createStrategy('round-robin', providers);
 */
export function createStrategy(
  strategyType: string,
  providers: ProviderConfig[],
  customStrategy?: (providers: ProviderConfig[]) => ProviderConfig,
  options?: StrategyOptions
): LoadBalancingStrategy {
  const strategyFactory = strategyMap[strategyType];
  if (!strategyFactory) {
    throw new Error(`Unsupported strategy: ${strategyType}`);
  }
  return strategyFactory(providers, customStrategy, options);
}
