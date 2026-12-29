import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderConfig, createLLMBalancer } from '../src';

function mock(name: string, mockOptions: ProviderConfig['mock'] = {}, extra: Partial<ProviderConfig> = {}): ProviderConfig {
  return { name, type: 'mock', apiKey: 'k', model: `${name}-model`, mock: mockOptions, ...extra };
}

describe('agent strategy', () => {
  it('falls back when the decision is too slow', async () => {
    const llm = createLLMBalancer({
      strategy: 'agent',
      agentTimeoutMs: 5,
      agentFallback: 'failover',
      providers: [mock('a'), mock('b')],
      agentDecide: () => {
        const end = Date.now() + 20;
        while (Date.now() < end) {
        }
        return 'b';
      },
    });
    const response = await llm.request({ prompt: 'hello' });
    assert.equal(response.provider, 'a');
    assert.equal(llm.getAgentDecisions().at(-1)?.fallback, true);
    assert.match(llm.getAgentDecisions().at(-1)?.reason ?? '', /timed out/);
  });

  it('falls back when the agent returns an invalid choice', async () => {
    const llm = createLLMBalancer({
      strategy: 'agent',
      agentFallback: 'failover',
      providers: [mock('a'), mock('b')],
      agentDecide: () => '',
    });
    const response = await llm.request({ prompt: 'hello' });
    assert.equal(response.provider, 'a');
    assert.equal(llm.getAgentDecisions().at(-1)?.reason, 'invalid agent output');
  });

  it('falls back when the agent names an unknown provider', async () => {
    const llm = createLLMBalancer({
      strategy: 'agent',
      agentFallback: 'failover',
      providers: [mock('a'), mock('b')],
      agentDecide: () => 'missing',
    });
    const response = await llm.request({ prompt: 'hello' });
    assert.equal(response.provider, 'a');
    assert.equal(llm.getAgentDecisions().at(-1)?.reason, 'unknown provider');
  });

  for (const [provider, reason] of [
    ['   ', 'invalid agent output'],
    ['missing', 'unknown provider'],
  ]) {
    it(`continues round-robin fallback for object decisions with ${reason}`, async () => {
      const llm = createLLMBalancer({
        strategy: 'agent',
        agentFallback: 'round-robin',
        providers: [mock('a'), mock('b')],
        agentDecide: () => ({ provider, reason: 'custom selection' }),
      });

      const first = await llm.request({ prompt: 'first' });
      const second = await llm.request({ prompt: 'second' });
      assert.deepEqual([first.provider, second.provider], ['a', 'b']);
      assert.deepEqual(llm.getAgentDecisions(), [
        { provider: 'a', reason, fallback: true },
        { provider: 'b', reason, fallback: true },
      ]);
    });
  }

  it('avoids an unhealthy provider', async () => {
    const calls: Record<string, number> = {};
    const llm = createLLMBalancer({
      strategy: 'agent',
      maxRetries: 1,
      providers: [
        mock('a', { alwaysFail: true, onCall: () => { calls.a = (calls.a ?? 0) + 1; } }),
        mock('b', { onCall: () => { calls.b = (calls.b ?? 0) + 1; } }),
      ],
      agentDecide: () => 'a',
    });
    await llm.request({ prompt: 'hello' }).catch(() => undefined);
    await llm.request({ prompt: 'hello' });
    assert.equal(calls.a, 1);
    assert.equal(calls.b, 1);
  });

  it('does not pass prompt text unless asked', async () => {
    let seen: string | undefined = 'unset';
    const llm = createLLMBalancer({
      strategy: 'agent',
      providers: [mock('a')],
      agentDecide: (input) => {
        seen = input.prompt;
        return 'a';
      },
    });
    await llm.request({ prompt: 'private text' });
    assert.equal(seen, undefined);
  });
});
