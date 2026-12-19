import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const stored = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: async (key: string) => structuredClone({ [key]: stored.data[key] }),
        set: async (items: object) => void Object.assign(stored.data, structuredClone(items)),
      },
    },
  },
}));

import { score } from '../src/lib/backends';
import { costOf, spendText } from '../src/lib/cost';
import { DEFAULT_SETTINGS, type Settings } from '../src/lib/settings';
import { getStats, recordSeen } from '../src/lib/stats';
import type { Tweet } from '../src/lib/types';

const filters = DEFAULT_SETTINGS.filters.slice(0, 1);
const tweet = (id: string): Tweet => ({ id, author: 'a', text: 'Agree?', quoted: '', imageAlt: '' });
const jev: Settings = { ...DEFAULT_SETTINGS, backend: 'jev', jev: { apiKey: 'k', model: 'jev-latest' } };
const openai = (origin: string, model: string): Settings => ({
  ...DEFAULT_SETTINGS,
  backend: 'openai',
  openai: { baseUrl: `${origin}/v1`, apiKey: '', model, confirmedOrigin: origin },
});
const reply = (body: object) => vi.stubGlobal('fetch', async () => Response.json(body));
const spend = async () => (await getStats()).spend;

beforeEach(() => void (stored.data = {}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('adds up parallel Jev requests, and starts again the next day', async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 19, 12), toFake: ['Date'] });
  reply({ answers: { slop: { noul: 0.5 } }, usage: { input_tokens: 1_000_000, output_tokens: 9 } });
  await Promise.all([score([tweet('1'), tweet('2'), tweet('3')], filters, jev), recordSeen({ '1': 'shown' })]);
  await recordSeen({ '2': 'filtered' });
  expect((await spend()).Jev!.usd).toBeCloseTo(0.126);
  expect(await getStats()).toMatchObject({ seen: 2, filtered: 1 });

  vi.setSystemTime(new Date(2026, 11, 20, 0, 1));
  expect(await spend()).toEqual({});
});

test('counts a reply that cannot be used, because it was paid for', async () => {
  reply({ answers: {}, usage: { input_tokens: 1_000_000 } });
  await expect(score([tweet('1')], filters, jev)).rejects.toThrow('incomplete');
  await recordSeen({});
  expect((await spend()).Jev!.usd).toBeCloseTo(0.042);
});

test('counts cached Anthropic tokens at their own price', async () => {
  reply({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: '{"1":{"slop":0.1}}' }],
    usage: {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
      cache_creation_input_tokens: 1_000_000,
    },
  });
  await score([tweet('1')], filters, { ...DEFAULT_SETTINGS, anthropic: { apiKey: 'k', model: 'claude-haiku-5-5' } });
  await recordSeen({});
  expect((await spend())['claude-haiku-5-5']!.usd).toBeCloseTo(0.1 + 0.5 + 0.01 + 0.125);
});

test('uses the cost an endpoint reports, counts tokens without one, and leaves out local models', async () => {
  const choices = [{ message: { content: '{"1":{"slop":0.1}}' } }];
  reply({ choices, usage: { total_tokens: 500, cost: 0.02 } });
  await score([tweet('1')], filters, openai('https://openrouter.ai', 'router'));
  reply({ choices, usage: { total_tokens: 500 } });
  await score([tweet('1')], filters, openai('https://example.org', 'other'));
  await score([tweet('1')], filters, openai('http://localhost:11434', 'local'));
  await recordSeen({});
  expect(await spend()).toEqual({ router: { usd: 0.02, unpriced: 0 }, other: { usd: 0, unpriced: 500 } });
});

test('picks the right price for similar model names', () => {
  const input = (model: string) => costOf(model, { input: 1_000_000, output: 0 });
  expect(input(DEFAULT_SETTINGS.anthropic.model)).toBeCloseTo(0.1);
  expect(input(DEFAULT_SETTINGS.jev.model)).toBeCloseTo(0.042);
  expect(input('claude-opus-5-5')).toBe(4);
  expect(input('claude-opus-5')).toBe(5);
  expect(input('some-new-model')).toBeUndefined();
});

test('describes the cost in plain words', () => {
  expect(spendText('Jev', { usd: 0, unpriced: 0 })).toBe('Jev: $0.00 today');
  expect(spendText('Jev', { usd: 0.004, unpriced: 0 })).toBe('Jev: under $0.01 today');
  expect(spendText('Jev', { usd: 50, unpriced: 0 })).toBe('Jev: about $50.00 today');
  expect(spendText('x', { usd: 0, unpriced: 12000 })).toBe('x: 12,000 tokens today, price unknown');
  expect(spendText('x', { usd: 1, unpriced: 12000 })).toBe('x: about $1.00 today + 12,000 tokens, price unknown');
});
