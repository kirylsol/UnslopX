import { afterEach, expect, test, vi } from 'vitest';
import { score } from '../src/lib/backends';
import { DEFAULT_SETTINGS, type Settings } from '../src/lib/settings';
import type { Tweet } from '../src/lib/types';

const filters = DEFAULT_SETTINGS.filters.slice(0, 2); // slop, doom
const settings: Settings = { ...DEFAULT_SETTINGS, backend: 'jev', jev: { apiKey: 'test-key', model: 'jev-latest' } };
const tweet = (id: string, text: string): Tweet => ({ id, author: 'a', text, quoted: '', imageAlt: '' });

afterEach(() => vi.unstubAllGlobals());

test('asks Jev one yes/no question per filter and reads the probabilities', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ answers: { slop: { type: 'noul', noul: 0.98 }, doom: { type: 'noul', noul: 0.03 } } }),
  );
  vi.stubGlobal('fetch', fetch);

  expect(await score([tweet('111', 'Agree?')], filters, settings)).toEqual({ '111': { slop: 0.98, doom: 0.03 } });

  const [url, init] = fetch.mock.calls[0]!;
  const body = JSON.parse(init.body as string);
  expect(url).toBe('https://api.typesafe.ai/v1/systemone');
  expect(init.headers).toMatchObject({ Authorization: 'Bearer test-key' });
  expect(body).toMatchObject({ model: 'jev-latest', state: { tweet: { author: '@a', text: 'Agree?' } } });
  expect(body.questions.slop).toMatchObject({ type: 'noul', criteria: { true: filters[0]!.description } });
});

test('keeps the tweets that worked when one request fails', async () => {
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) =>
    (init.body as string).includes('second')
      ? new Response('overloaded', { status: 529 })
      : Response.json({ answers: { slop: { noul: 0.5 }, doom: { noul: 0 } } }),
  );
  const tweets = [tweet('1', 'first'), tweet('2', 'second')];
  await expect(score(tweets, filters, settings)).rejects.toMatchObject({ scores: { '1': { slop: 0.5, doom: 0 } } });
  await expect(score([tweets[1]!], filters, settings)).rejects.toThrow(/529 from Jev/);
});

test('rejects empty Jev answers instead of caching zeroes', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ answers: {} }));
  await expect(score([tweet('1', 'hi')], filters, settings)).rejects.toThrow(/incomplete/);
});
