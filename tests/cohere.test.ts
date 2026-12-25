import assert from 'node:assert/strict';
import { it } from 'node:test';
import { CohereProvider } from '../src';

it('cohere sends a chat request and reads the reply', async () => {
  const provider = new CohereProvider({ name: 'cohere', apiKey: 'k', model: 'm' });
  let sent: { url: string; body: any } | undefined;
  (provider as any).client.post = async (url: string, body: any) => {
    sent = { url, body };
    return {
      data: {
        finish_reason: 'COMPLETE',
        message: { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'hi' }] },
        usage: { billed_units: { input_tokens: 2, output_tokens: 3 } },
      },
    };
  };
  const res = await provider.makeRequest({ prompt: 'hello' });
  assert.equal(sent?.url, 'https://api.cohere.com/v2/chat');
  assert.deepEqual(sent?.body.messages, [{ role: 'user', content: 'hello' }]);
  assert.equal(res.content, 'hi');
  assert.equal(res.usage?.totalTokens, 5);
});
