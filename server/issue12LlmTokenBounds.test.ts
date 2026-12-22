import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_core/env', () => ({
  ENV: { forgeApiKey: 'fixture-not-a-credential', forgeApiUrl: 'https://llm.fixture.invalid' },
}));

import { invokeLLM, MAX_LLM_OUTPUT_TOKENS } from './_core/llm';

const messages = [{ role: 'user' as const, content: 'Fixture support question' }];
let transport: ReturnType<typeof vi.fn>;

beforeEach(() => {
  transport = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [] }), { status: 200 }));
  vi.stubGlobal('fetch', transport);
});
afterEach(() => vi.unstubAllGlobals());

function payload() {
  expect(transport).toHaveBeenCalledTimes(1);
  return JSON.parse(transport.mock.calls[0][1].body);
}

describe('Issue 12 actual LLM output allocation', () => {
  it('honors chatbot max_tokens=500 without changing the existing model or thinking contract', async () => {
    await invokeLLM({ messages, max_tokens: 500 });
    expect(payload()).toMatchObject({ max_tokens: 500, model: 'gemini-2.5-flash', thinking: { budget_tokens: 128 } });
  });

  it.each([1, 128, 1024, 4096])('honors valid exact max_tokens=%i', async max_tokens => {
    await invokeLLM({ messages, max_tokens });
    expect(payload().max_tokens).toBe(max_tokens);
  });

  it('honors the supported camelCase alias', async () => {
    await invokeLLM({ messages, maxTokens: 700 });
    expect(payload().max_tokens).toBe(700);
  });

  it.each([32768, Number.MAX_SAFE_INTEGER])('clamps oversized safe integer %i to server maximum', async max_tokens => {
    await invokeLLM({ messages, max_tokens });
    expect(MAX_LLM_OUTPUT_TOKENS).toBe(4096);
    expect(payload().max_tokens).toBe(MAX_LLM_OUTPUT_TOKENS);
  });

  it('uses the conservative default when neither alias is supplied', async () => {
    await invokeLLM({ messages });
    expect(payload().max_tokens).toBe(1024);
  });

  it.each([
    { maxTokens: 500, max_tokens: 700 },
    { maxTokens: 700, max_tokens: 500 },
  ])('uses the smaller cap when both aliases are supplied (%o)', async aliases => {
    await invokeLLM({ messages, ...aliases });
    expect(payload().max_tokens).toBe(500);
  });

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, null, '500'])('rejects invalid runtime max_tokens=%s before transport', async value => {
    await expect(invokeLLM({ messages, max_tokens: value as number })).rejects.toThrow('positive safe integer');
    expect(transport).not.toHaveBeenCalled();
  });

  it('does not silently ignore an invalid alias even if the other alias is valid', async () => {
    await expect(invokeLLM({ messages, maxTokens: NaN, max_tokens: 500 })).rejects.toThrow('positive safe integer');
    expect(transport).not.toHaveBeenCalled();
  });

  it('passes the cancellable operation signal to fetch, not to the provider JSON payload', async () => {
    const controller = new AbortController();
    await invokeLLM({ messages, max_tokens: 500, signal: controller.signal });
    expect(transport.mock.calls[0][1].signal).toBe(controller.signal);
    expect(payload()).not.toHaveProperty('signal');
  });
});
