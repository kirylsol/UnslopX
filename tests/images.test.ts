import { afterEach, expect, test, vi } from 'vitest';
import { score } from '../src/lib/backends';
import { DEFAULT_SETTINGS, type Settings } from '../src/lib/settings';
import type { Tweet } from '../src/lib/types';

const filter = DEFAULT_SETTINGS.filters[0]!;
const tweet: Tweet = {
  id: '42',
  author: 'alice',
  text: 'This 👇',
  quoted: 'A chart',
  imageAlt: '',
  media: [
    { type: 'video', url: 'u1', quoted: false, jpeg: 'VIDEO' },
    { type: 'image', url: 'u2', quoted: true, jpeg: 'QUOTED' },
    { type: 'image', url: '', quoted: true },
  ],
};
const described = (first: string, second: string) => [
  `video: ${first}`,
  `image in the quoted tweet: ${second}`,
  'image in the quoted tweet: not shown',
];
const bodyOf = (fetch: ReturnType<typeof vi.fn>, call = 0) => JSON.parse(String(fetch.mock.calls[call]![1].body));
afterEach(() => vi.unstubAllGlobals());

test('Anthropic gets each image after its label', async () => {
  const fetch = vi.fn(async (_url: unknown, _init: RequestInit) =>
    Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"1":{}}' }] }),
  );
  vi.stubGlobal('fetch', fetch);
  await score([tweet], [filter], { ...DEFAULT_SETTINGS, anthropic: { apiKey: 'k', model: 'claude-haiku-5-5' } });
  const { content } = bodyOf(fetch).messages[0];
  expect(JSON.parse(content[0].text)[0].media).toEqual(described('image 1a', 'image 1b'));
  expect(content.slice(1)).toEqual([
    { type: 'text', text: 'image 1a:' },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'VIDEO' } },
    { type: 'text', text: 'image 1b:' },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUOTED' } },
  ]);
});

test('Jev gets images as assets that the tweet refers to, and text only when it rejects them', async () => {
  const settings: Settings = { ...DEFAULT_SETTINGS, backend: 'jev', jev: { apiKey: 'k', model: 'jev-latest' } };
  const fetch = vi.fn(async (_url: unknown, init: RequestInit) =>
    String(init.body).includes('assets')
      ? new Response('bad image', { status: 400 })
      : Response.json({ answers: { slop: { noul: 0.2 } } }),
  );
  vi.stubGlobal('fetch', fetch);
  await expect(score([tweet], [filter], settings)).resolves.toEqual({ '42': { slop: 0.2 } });

  const { assets, state } = bodyOf(fetch);
  const [video, quoted] = Object.keys(assets);
  expect(Object.values(assets).map((a) => (a as { data_base64: string }).data_base64)).toEqual(['VIDEO', 'QUOTED']);
  expect(state.tweet.media).toEqual(described(video!, quoted!));
  expect(fetch.mock.calls[0]![1].headers).toHaveProperty('TypeSafe-Danger-Zone-Images', 'true');

  expect(bodyOf(fetch, 1).state.tweet.media).toEqual(described('not shown', 'not shown'));
  expect(fetch.mock.calls[1]![1].headers).not.toHaveProperty('TypeSafe-Danger-Zone-Images');
});

test('a text-only model is asked again without images, and gets none after that', async () => {
  const openai = { baseUrl: 'https://example.org/v1', apiKey: '', model: 'text', confirmedOrigin: 'https://example.org' };
  const settings: Settings = { ...DEFAULT_SETTINGS, backend: 'openai', openai };
  const fetch = vi.fn(async (_url: unknown, init: RequestInit) =>
    String(init.body).includes('image_url')
      ? new Response('no vision', { status: 400 })
      : Response.json({ choices: [{ message: { content: '{"1":{"slop":0.1}}' } }] }),
  );
  vi.stubGlobal('fetch', fetch);
  await score([tweet], [filter], settings);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(typeof bodyOf(fetch, 1).messages[1].content).toBe('string');
  await score([tweet], [filter], settings);
  expect(fetch).toHaveBeenCalledTimes(3);
});

test('a wrong key is not mistaken for a model that cannot see', async () => {
  const fetch = vi.fn(async () => new Response('', { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  const settings: Settings = { ...DEFAULT_SETTINGS, backend: 'jev', jev: { apiKey: 'k', model: 'jev-latest' } };
  await expect(score([tweet], [filter], settings)).rejects.toThrow('401');
  expect(fetch).toHaveBeenCalledOnce();
});
