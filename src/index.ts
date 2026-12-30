import { LLMLoadBalancer } from './load-balancer';
import {
  LoadBalancerConfig,
  LLMRequest,
  LLMResponse,
  ProviderConfig,
  ProviderStats,
  LoadBalancerStats,
  LLMError,
  LoadBalancerError,
} from './types';

export async function singleModelRequest(
  provider: 'openai' | 'claude' | 'gemini' | 'cohere' | 'mistral' | 'perplexity' | 'ollama' | 'together' | 'groq',
  request: LLMRequest,
  model?: string
): Promise<LLMResponse> {
  const apiKey = process.env[`${provider.toUpperCase()}_API_KEY`];
  if (!apiKey) {
    throw new Error(`Missing ${provider.toUpperCase()}_API_KEY environment variable`);
  }

  const config: ProviderConfig = {
    name: provider,
    apiKey,
    model: model || getDefaultModel(provider),
  };

  const llm = createLLMBalancer({
    strategy: 'failover',
    providers: [config],
  });

  return await llm.request(request);
}

export function createLLMBalancer(config: LoadBalancerConfig): LLMLoadBalancer {
  return new LLMLoadBalancer(config);
}

export function createAutoBalancer(
  strategy: 'round-robin' | 'failover' | 'weighted' | 'latency' | 'token-aware' | 'custom' = 'round-robin',
  customStrategy?: (providers: ProviderConfig[]) => ProviderConfig
): LLMLoadBalancer {
  const providers: ProviderConfig[] = [];
  
  const providerConfigs = [
    { name: 'openai', envKey: 'OPENAI_API_KEY', defaultModel: 'gpt-3.5-turbo' },
    { name: 'claude', envKey: 'CLAUDE_API_KEY', defaultModel: 'claude-haiku-5-5' },
    { name: 'gemini', envKey: 'GEMINI_API_KEY', defaultModel: 'gemini-3.8-flash' },
    { name: 'cohere', envKey: 'COHERE_API_KEY', defaultModel: 'command-a-03-2025' },
    { name: 'mistral', envKey: 'MISTRAL_API_KEY', defaultModel: 'mistral-small' },
    { name: 'perplexity', envKey: 'PERPLEXITY_API_KEY', defaultModel: 'sonar' },
    { name: 'groq', envKey: 'GROQ_API_KEY', defaultModel: 'openai/gpt-oss-120b' },
    { name: 'together', envKey: 'TOGETHER_API_KEY', defaultModel: 'llama-2-70b' },
  ];

  for (const config of providerConfigs) {
    const apiKey = process.env[config.envKey];
    if (apiKey) {
      providers.push({ name: config.name as keyof typeof defaultModels, apiKey, model: config.defaultModel });
    }
  }

  if (process.env.OLLAMA_MODEL) {
    providers.push({
      name: 'ollama',
      apiKey: '',
      model: process.env.OLLAMA_MODEL,
      baseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434',
    });
  }

  if (process.env.VLLM_BASE_URL && process.env.VLLM_MODEL) {
    providers.push({
      name: 'vllm',
      apiKey: process.env.VLLM_API_KEY || '',
      model: process.env.VLLM_MODEL,
      baseUrl: process.env.VLLM_BASE_URL,
    });
  }

  if (providers.length === 0) {
    throw new Error('No provider API keys found in environment variables');
  }

  return createLLMBalancer({ strategy, providers, customStrategy });
}

const defaultModels: Record<string, string> = {
  openai: 'gpt-3.5-turbo',
  claude: 'claude-haiku-5-5',
  gemini: 'gemini-3.8-flash',
  cohere: 'command-a-03-2025',
  mistral: 'mistral-small',
  perplexity: 'sonar',
  groq: 'openai/gpt-oss-120b',
  together: 'llama-2-70b',
  ollama: 'llama2',
};

function getDefaultModel(provider: string): string {
  return defaultModels[provider] || 'gpt-3.5-turbo';
}

export {
  LLMLoadBalancer,
  LoadBalancerConfig,
  LLMRequest,
  LLMResponse,
  ProviderConfig,
  ProviderStats,
  LoadBalancerStats,
  LLMError,
  LoadBalancerError,
};

export {
  BaseProvider,
  OpenAIProvider,
  ClaudeProvider,
  GeminiProvider,
  CohereProvider,
  MistralProvider,
  PerplexityProvider,
  OllamaProvider,
  TogetherProvider,
  GroqProvider,
  OpenRouterProvider,
  MockProvider,
  OpenAICompatibleProvider,
  createProvider,
} from './providers';

export {
  LoadBalancingStrategy,
  RoundRobinStrategy,
  FailoverStrategy,
  WeightedStrategy,
  LatencyStrategy,
  TokenAwareStrategy,
  CustomStrategy,
  AgentStrategy,
  createStrategy,
} from './strategies';

export { RateLimitError, estimateTokens } from './limits';
export { BalancerEvent, EventListener } from './events';
export { escapeLabel } from './metrics';
export { CacheOptions, ResponseCache, SemanticOptions, cosine } from './cache';

export type { ChatMessage } from './types';
export { createChatServer } from './server';
