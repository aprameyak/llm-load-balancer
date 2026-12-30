import { Model, BaseModelConfig, StreamOptions, Message, TextBlock } from '@strands-agents/sdk';
import type { ModelStreamEvent } from '@strands-agents/sdk';
import { LLMLoadBalancer } from './load-balancer';

export interface BalancedModelConfig extends BaseModelConfig {
  maxTokens?: number;
  temperature?: number;
  topP?: number;
}

function messagesToPrompt(messages: Message[], systemPrompt?: string): string {
  const lines: string[] = [];
  if (systemPrompt) lines.push(`System: ${systemPrompt}`);
  for (const message of messages) {
    const text = message.content
      .filter((block): block is TextBlock => block instanceof TextBlock)
      .map((block) => block.text)
      .join('\n');
    if (text) lines.push(`${message.role === 'user' ? 'User' : 'Assistant'}: ${text}`);
  }
  return lines.join('\n\n');
}

/**
 * Routes a Strands Agent's calls through an LLMLoadBalancer instead of a single provider.
 *
 * Supports plain text completion only: no tool calls, structured output, or true token-by-token
 * streaming (the balancer's `request()` is not streaming, so the full reply is emitted as one delta).
 * Pass `toolSpecs` and this model throws, rather than silently dropping tools an agent relies on.
 */
export class BalancedModel extends Model<BalancedModelConfig> {
  private config: BalancedModelConfig;

  constructor(
    private readonly balancer: LLMLoadBalancer,
    config: BalancedModelConfig = {}
  ) {
    super();
    this.config = config;
  }

  updateConfig(modelConfig: BalancedModelConfig): void {
    this.config = { ...this.config, ...modelConfig };
  }

  getConfig(): BalancedModelConfig {
    return this.config;
  }

  async *stream(messages: Message[], options?: StreamOptions): AsyncIterable<ModelStreamEvent> {
    if (options?.toolSpecs && options.toolSpecs.length > 0) {
      throw new Error('BalancedModel does not support tool calls; use a single-provider Model for agents with tools.');
    }

    const systemPrompt = typeof options?.systemPrompt === 'string' ? options.systemPrompt : undefined;
    const prompt = messagesToPrompt(messages, systemPrompt);

    const response = await this.balancer.request({
      prompt,
      maxTokens: this.config.maxTokens,
      temperature: this.config.temperature,
      topP: this.config.topP,
    });

    yield { type: 'modelMessageStartEvent', role: 'assistant' };
    yield { type: 'modelContentBlockStartEvent' };
    yield { type: 'modelContentBlockDeltaEvent', delta: { type: 'textDelta', text: response.content } };
    yield { type: 'modelContentBlockStopEvent' };
    if (response.usage) {
      yield {
        type: 'modelMetadataEvent',
        usage: {
          inputTokens: response.usage.promptTokens,
          outputTokens: response.usage.completionTokens,
          totalTokens: response.usage.totalTokens,
        },
      };
    }
    yield { type: 'modelMessageStopEvent', stopReason: 'endTurn' };
  }
}
