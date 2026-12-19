import { afterEach, expect, test, vi } from 'vitest';
import { score } from '../src/lib/backends';
import { cacheKey, readCache } from '../src/lib/cache';
import { endpoint } from '../src/lib/endpoint';
import { isTransient, nextRetry, ProviderError } from '../src/lib/retry';
import { DEFAULT_SETTINGS, feedSettings, setupProblem, type Settings } from '../src/lib/settings';

const settings: Settings = {
  ...DEFAULT_SETTINGS,
  backend: 'openai',
  openai: {
    baseUrl: 'https://example.org/v1',
    model: 'fake',
    apiKey: 'dummy-secret',
    confirmedOrigin: 'https://example.org',
  },
};
const filter = settings.filters[0]!;
const tweet = { id: '42', author: 'alice', text: 'Agree?', quoted: '', imageAlt: '' };
afterEach(() => vi.unstubAllGlobals());

test.each(['http://localhost:11434/v1', 'http://127.0.0.1/v1', 'http://[::1]:1234/v1', 'https://example.org/v1'])(
  'allows HTTPS and local endpoints %s',
  (url) => expect(endpoint(url).href).toBe(url),
);

test.each([
  'http://example.org/v1',
  'http://localhost.example.org',
  'http://127.0.0.1@example.org',
  'ftp://localhost',
  'https://user:pass@example.org',
  'https://example.org/?key=abc',
  'https://example.org/#fragment',
  'https://*.example.org/',
  'invalid',
])('rejects unsafe endpoint %s', (url) => expect(() => endpoint(url)).toThrow());

test('a key cannot be sent to an unconfirmed origin, even when loaded from older settings', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const confirmedOrigin of [undefined, 'https://example.org:8443']) {
    const s = { ...settings, openai: { ...settings.openai, confirmedOrigin } };
    expect(setupProblem(s)).toMatch(/Confirm/);
    await expect(score([tweet], [filter], s)).rejects.toThrow(/Reconnect/);
  }
  expect(fetch).not.toHaveBeenCalled();
});

test('only sends authorization to the approved endpoint and refuses redirects', async () => {
  const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: '{"1":{}}' } }] }));
  vi.stubGlobal('fetch', fetch);
  await expect(score([tweet], [filter], settings)).resolves.toEqual({ '42': { slop: 0 } });
  expect(fetch).toHaveBeenCalledWith(
    'https://example.org/v1/chat/completions',
    expect.objectContaining({
      redirect: 'error',
      headers: expect.objectContaining({ Authorization: 'Bearer dummy-secret' }),
    }),
  );
});

test('feed settings exclude all credentials and private connection fields', async () => {
  const state = await feedSettings(settings);
  expect(state.ready).toBe(true);
  expect(JSON.stringify(state)).not.toMatch(/dummy-secret|apiKey|example.org|description|baseUrl/);
  expect((await feedSettings({ ...settings, connectionId: 'different' })).revision).not.toBe(state.revision);
});

test('cache separates provider, endpoint, model and filter text but ignores key and strictness', () => {
  const key = cacheKey(filter, settings);
  const change = (patch: Partial<Settings['openai']>) =>
    cacheKey(filter, { ...settings, openai: { ...settings.openai, ...patch } });
  expect(change({ baseUrl: 'https://other.example/v1' })).not.toBe(key);
  expect(change({ model: 'other' })).not.toBe(key);
  expect(cacheKey(filter, { ...settings, backend: 'jev', jev: { model: 'fake', apiKey: '' } })).not.toBe(key);
  expect(cacheKey({ ...filter, name: 'Other' }, settings)).not.toBe(key);
  expect(cacheKey({ ...filter, description: 'Other' }, settings)).not.toBe(key);
  expect(cacheKey({ ...filter, strictness: 'high' }, settings)).toBe(key);
  expect(change({ apiKey: 'new-key' })).toBe(key);
  expect(key).not.toContain('dummy-secret');
});

test('retries only transient failures, twice, with exponential backoff', () => {
  expect([0, 1, 2, 3].map((n) => nextRetry(n, true))).toEqual([30_000, 60_000, null, null]);
  expect(nextRetry(0, false)).toBeNull();
  for (const code of [400, 401, 403, 404, 422]) expect(isTransient(new ProviderError('error', code))).toBe(false);
  for (const code of [408, 429, 500, 529]) expect(isTransient(new ProviderError('error', code))).toBe(true);
  expect(isTransient(new Error('Invalid JSON'))).toBe(false);
});

test('provider error bodies are not copied to the popup', async () => {
  vi.stubGlobal('fetch', async () => new Response('dummy-secret', { status: 401 }));
  await expect(score([tweet], [filter], settings)).rejects.toMatchObject({
    message: '401 from example.org.',
    status: 401,
  });
});

test('Anthropic sends the selected model and maps a text response back to the tweet', async () => {
  const fetch = vi.fn(async (_url: unknown, _init: RequestInit) =>
    Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"1":{"slop":0.9}}' }] }),
  );
  vi.stubGlobal('fetch', fetch);
  const s = { ...DEFAULT_SETTINGS, anthropic: { model: 'claude-haiku-5-5', apiKey: 'dummy-secret' } };
  await expect(score([tweet], [filter], s)).resolves.toEqual({ '42': { slop: 0.9 } });
  expect(fetch).toHaveBeenCalledOnce();
  const [url, init] = fetch.mock.calls[0]!;
  expect(String(url)).toBe('https://api.anthropic.com/v1/messages');
  expect(JSON.parse(String(init.body))).toMatchObject({ model: s.anthropic.model, output_config: { effort: 'low' } });
});

test('on-device scoring closes the session and never calls fetch', async () => {
  const fetch = vi.fn();
  const destroy = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('LanguageModel', {
    availability: async () => 'available',
    create: async () => ({ prompt: async () => '{"1":{"slop":0.8}}', destroy }),
  });
  await expect(score([tweet], [filter], { ...settings, backend: 'chrome' })).resolves.toEqual({ '42': { slop: 0.8 } });
  expect(destroy).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test('on-device scoring keeps finished groups when a later one fails, and allows a retry', async () => {
  let call = 0;
  const destroy = vi.fn();
  const prompt = vi.fn(async (_input: string, _options: { signal?: AbortSignal }) => {
    if (++call === 2) throw new DOMException('The model process crashed', 'UnknownError');
    return '{"1":{"slop":0.8},"2":{},"3":{}}';
  });
  vi.stubGlobal('LanguageModel', { availability: async () => 'available', create: async () => ({ prompt, destroy }) });
  const tweets = Array.from({ length: 7 }, (_, i) => ({ ...tweet, id: String(i) }));
  const error = await score(tweets, [filter], { ...settings, backend: 'chrome' }).catch((e) => e);
  expect(Object.keys(error.scores)).toEqual(['0', '1', '2', '6']);
  expect(isTransient(error.failure)).toBe(true);
  expect(destroy).toHaveBeenCalledTimes(3);
  expect(prompt.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
});

test('opens the score cache again after a failure', async () => {
  const open = vi.fn(() => {
    const req = { error: new Error('disk error'), onerror: () => {} };
    queueMicrotask(() => req.onerror());
    return req;
  });
  vi.stubGlobal('indexedDB', { open });
  await expect(readCache(['1'], [filter], settings)).rejects.toThrow('disk error');
  await expect(readCache(['1'], [filter], settings)).rejects.toThrow('disk error');
  expect(open).toHaveBeenCalledTimes(2);
});
