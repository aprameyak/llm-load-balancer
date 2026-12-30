import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, ServerResponse } from 'node:http';
import { LLMLoadBalancer } from './load-balancer';
import { RateLimitError } from './limits';
import { ChatMessage, LLMRequest, LoadBalancerError } from './types';

const fields = new Set(['model', 'messages', 'temperature', 'top_p', 'max_tokens', 'stream', 'response_format']);

function isMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object') return false;
  const { role, content } = value as ChatMessage;
  return ['user', 'assistant', 'system'].includes(role) && typeof content === 'string' &&
    Object.keys(value).every(key => key === 'role' || key === 'content');
}

function parseRequest(input: unknown, model: string): LLMRequest | undefined {
  if (!input || typeof input !== 'object' || Object.keys(input).some(key => !fields.has(key))) return;
  const data = input as Record<string, unknown>;
  const { messages, temperature, top_p, max_tokens, stream, response_format } = data;
  if (data.model !== model || (stream !== undefined && stream !== false)) return;
  if (!Array.isArray(messages) || !messages.length || !messages.every(isMessage)) return;
  const last = messages[messages.length - 1];
  if (last.role !== 'user' || !last.content.trim()) return;
  if (temperature !== undefined && (typeof temperature !== 'number' || temperature < 0 || temperature > 2)) return;
  if (top_p !== undefined && (typeof top_p !== 'number' || top_p < 0 || top_p > 1)) return;
  if (max_tokens !== undefined && (typeof max_tokens !== 'number' || !Number.isSafeInteger(max_tokens) || max_tokens < 1)) return;
  if (response_format !== undefined && (typeof response_format !== 'object' || !response_format ||
      !('type' in response_format) || response_format.type !== 'json_object' || Object.keys(response_format).length !== 1)) return;
  return {
    prompt: last.content, history: messages.slice(0, -1), temperature,
    topP: top_p, maxTokens: max_tokens, jsonMode: !!response_format,
  };
}

function fail(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message, type: status === 429 ? 'rate_limit_error' :
    status >= 500 ? 'server_error' : 'invalid_request_error' } }));
}

export function createChatServer(balancer: LLMLoadBalancer, options: { apiKey: string; model: string }) {
  if (!options.apiKey?.trim() || !options.model?.trim()) throw new Error('A server key and model alias are required');
  const expected = Buffer.from('Bearer ' + options.apiKey);
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return fail(res, 401, 'Invalid API key');
    if (req.url !== '/v1/chat/completions') return fail(res, 404, 'Unknown endpoint');
    if (req.method !== 'POST') return fail(res, 405, 'POST required');

    const chunks: Buffer[] = [];
    let size = 0;
    let request: LLMRequest | undefined;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024 * 1024) return fail(res, 413, 'Request too large');
        chunks.push(chunk);
      }
      request = parseRequest(JSON.parse(Buffer.concat(chunks).toString()), options.model);
    } catch {
      return fail(res, 400, 'Invalid JSON');
    }
    if (!request) return fail(res, 400, 'Invalid or unsupported chat request');
    try {
      const result = await balancer.request(request);
      const usage = result.usage;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-' + randomUUID(), object: 'chat.completion',
        created: Math.floor(Date.now() / 1000), model: options.model,
        choices: [{ index: 0, message: { role: 'assistant', content: result.content },
          finish_reason: result.finishReason ?? 'stop' }],
        usage: usage && { prompt_tokens: usage.promptTokens, completion_tokens: usage.completionTokens,
          total_tokens: usage.totalTokens },
      }));
    } catch (error) {
      if (error instanceof RateLimitError || (error instanceof LoadBalancerError && error.retryAfterMs !== undefined)) {
        return fail(res, 429, 'Rate limit exceeded');
      }
      fail(res, 502, 'Provider request failed');
    }
  });
}
