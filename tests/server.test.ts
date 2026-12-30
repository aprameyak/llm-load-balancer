import assert from 'node:assert/strict';
import { once } from 'node:events';
import { AddressInfo } from 'node:net';
import { after, before, it } from 'node:test';
import { createChatServer, createLLMBalancer, createProvider, OpenRouterProvider } from '../src';

const messages = [
  { role: 'system', content: 'Reply with JSON' },
  { role: 'user', content: 'One' },
  { role: 'assistant', content: 'Two' },
  { role: 'user', content: 'Three' },
];
const model = 'pool';
const balancer = createLLMBalancer({
  strategy: 'failover', maxRetries: 1,
  providers: [{ name: 'mock', model, apiKey: '', mock: { response: 'answer' } }],
});
const server = createChatServer(balancer, { apiKey: 'test', model });
let url: string;

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
});

after(() => { server.close(); });

function send(body: unknown, key = 'test') {
  return fetch(url, { method: 'POST', body: JSON.stringify(body), headers: { Authorization: 'Bearer ' + key } });
}

it('rejects bad credentials and unsupported requests before calling a provider', async () => {
  const valid = { model, messages: messages.slice(-1) };
  assert.equal((await send(valid, 'wrong')).status, 401);
  for (const fields of [{ stream: true }, { tools: [] }, { messages: [] }, { model: 'other' },
    { max_tokens: -1 }, { messages: [{ role: 'user', content: [] }] }]) {
    assert.equal((await send({ ...valid, ...fields })).status, 400);
  }
  assert.equal((await send({ ...valid, extra: 'x'.repeat(1024 * 1024) })).status, 413);
  assert.equal(balancer.getStats().mock.totalRequests, 0);
});

it('returns chat completions and hides unsupported provider errors', async () => {
  const res = await send({ model, messages: messages.slice(-1) });
  assert.equal(res.status, 200);
  const data = await res.json() as { choices: { message: unknown }[] };
  assert.deepEqual(data.choices[0].message, { role: 'assistant', content: 'answer' });
  assert.equal((await send({ model, messages })).status, 502);
});

it('supports OpenRouter with a server-side model', () => {
  assert.ok(createProvider({ name: 'openrouter', model: 'test', apiKey: 'key' }) instanceof OpenRouterProvider);
});
