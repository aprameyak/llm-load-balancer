import assert from 'node:assert/strict';
import { it } from 'node:test';
import { GeminiProvider, LLMError } from '../src';

function generate(parts: unknown[]) {
  const provider = new GeminiProvider({ name: 'gemini', model: 'test', apiKey: 'test' });
  provider['client'].defaults.adapter = async config => ({
    config, status: 200, statusText: 'OK', headers: {},
    data: { candidates: [{ content: { parts }, finishReason: 'STOP' }] },
  });
  return provider.makeRequest({ prompt: 'Return JSON' });
}

it('joins Gemini text parts without exposing thoughts', async () => {
  const result = await generate([
    { thought: true, text: 'planning' }, { text: '{"ok":' }, { text: 'true}' },
  ]);
  assert.equal(result.content, '{"ok":true}');
  assert.equal(result.finishReason, 'STOP');
});

it('rejects Gemini responses without visible text', async () => {
  await assert.rejects(generate([{ thought: true, text: 'planning' }]), LLMError);
});
