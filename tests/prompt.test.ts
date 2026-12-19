import { expect, test } from 'vitest';
import { parseScores, systemPrompt, userPrompt } from '../src/lib/prompt';
import { activeFilters, DEFAULT_SETTINGS, feedSettings, type Settings } from '../src/lib/settings';
import type { Tweet } from '../src/lib/types';

const filters = DEFAULT_SETTINGS.filters.slice(0, 2); // slop, doom
const tweet = (id: string, text = 'hi'): Tweet => ({ id, author: 'a', text, quoted: '', imageAlt: '' });

test('maps numbered replies back to tweet ids and fills in missing filters', () => {
  expect(parseScores('{"1": {"slop": 0.91}, "2": {}}', [tweet('111'), tweet('222')], filters)).toEqual({
    '111': { slop: 0.91, doom: 0 },
    '222': { slop: 0, doom: 0 },
  });
});

test('accepts code fences and surrounding text, and clamps scores', () => {
  const reply = 'Sure!\n```json\n{"1": {"slop": 7, "doom": "0.5"}}\n```';
  expect(parseScores(reply, [tweet('111')], filters)).toEqual({ '111': { slop: 1, doom: 0.5 } });
});

test('leaves out tweets the model skipped', () => {
  expect(parseScores('{"2": {}}', [tweet('111'), tweet('222')], filters)).toEqual({ '222': { slop: 0, doom: 0 } });
});

test.each(['{"Slop": 0.95}', '{"slop": 0.9, "other": 1}', '{"slop": "high"}', '{"slop": null}', '{"slop": ""}', '[0.9]'])(
  'leaves out a tweet with scores it cannot read, instead of scoring it 0: %s',
  (scores) => expect(parseScores(`{"1": ${scores}, "2": {}}`, [tweet('1'), tweet('2')], filters)).toEqual({ '2': { slop: 0, doom: 0 } }),
);

test('rejects replies that are not JSON', () => {
  expect(() => parseScores('I cannot do that', [tweet('1')], filters)).toThrow(/valid JSON/);
});

test('prompts contain the filters, and long tweets are shortened', () => {
  expect(systemPrompt(filters)).toContain(filters[1]!.description);
  expect(userPrompt([tweet('1', 'x'.repeat(5000))]).length).toBeLessThan(1200);
});

test('highlights work with the filters or without them', async () => {
  const ids = (patch: Partial<Settings>) => activeFilters({ ...DEFAULT_SETTINGS, ...patch }).map((f) => f.id);
  const slop = ['slop', 'doom', 'nothing', 'politics'];
  const best = ['h_learn', 'h_better'];
  expect(ids({})).toEqual(slop);
  expect(ids({ highlight: true })).toEqual([...slop, ...best]);
  expect(ids({ mode: 'off', highlight: true })).toEqual(best);
  expect(ids({ mode: 'off' })).toEqual([]);

  // Dim and Hide share scores. Turning on highlights needs new ones.
  const revision = async (patch: Partial<Settings>) => (await feedSettings({ ...DEFAULT_SETTINGS, ...patch })).revision;
  expect(await revision({ mode: 'hide' })).toBe(await revision({ mode: 'dim' }));
  expect(await revision({ highlight: true })).not.toBe(await revision({}));
});

test('the prompt only mentions what is turned on', () => {
  const prompt = (patch: Partial<Settings>) => systemPrompt(activeFilters({ ...DEFAULT_SETTINGS, ...patch }));
  const skip = /wants to skip/;
  const notice = /wants to notice/;
  expect(prompt({})).toMatch(skip);
  expect(prompt({})).not.toMatch(notice);
  expect(prompt({ mode: 'off', highlight: true })).not.toMatch(skip);
  expect(prompt({ mode: 'off', highlight: true })).toMatch(notice);
  const both = prompt({ highlight: true });
  expect(both).toMatch(skip);
  expect(both).toMatch(notice);
  expect(both).toMatch(/each filter and each highlight/);
});
