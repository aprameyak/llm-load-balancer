import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Message, TextBlock } from '@strands-agents/sdk';
import { createLLMBalancer } from '../src';
import { BalancedModel } from '../src/strands-model';

function userMessage(text: string): Message {
  return new Message({ role: 'user', content: [new TextBlock(text)] });
}

async function collect(model: BalancedModel, messages: Message[], options?: any) {
  const events = [];
  for await (const event of model.stream(messages, options)) events.push(event);
  return events;
}

it('answers from the configured mock provider', async () => {
  const llm = createLLMBalancer({
    strategy: 'failover',
    providers: [
      {
        name: 'a',
        type: 'mock',
        apiKey: 'k',
        model: 'a-model',
        mock: { response: 'hi there', completionTokens: 2 },
      },
    ],
  });
  const model = new BalancedModel(llm);

  const events = await collect(model, [userMessage('hello')]);

  assert.equal(events[0].type, 'modelMessageStartEvent');
  const delta = events.find((e) => e.type === 'modelContentBlockDeltaEvent');
  assert.equal((delta as any).delta.text, 'hi there');
  const stop = events[events.length - 1];
  assert.equal(stop.type, 'modelMessageStopEvent');
});

it('refuses tool calls instead of silently dropping them', async () => {
  const llm = createLLMBalancer({
    strategy: 'failover',
    providers: [{ name: 'a', type: 'mock', apiKey: 'k', model: 'a-model', mock: { response: 'hi' } }],
  });
  const model = new BalancedModel(llm);

  await assert.rejects(
    () => collect(model, [userMessage('hello')], { toolSpecs: [{ name: 't', description: 'd', inputSchema: {} }] } as any),
    /does not support tool calls/
  );
});

it('getConfig returns what updateConfig set', () => {
  const llm = createLLMBalancer({ strategy: 'failover', providers: [{ name: 'a', type: 'mock', apiKey: 'k', model: 'm' }] });
  const model = new BalancedModel(llm);
  model.updateConfig({ maxTokens: 500 });
  assert.equal(model.getConfig().maxTokens, 500);
});
