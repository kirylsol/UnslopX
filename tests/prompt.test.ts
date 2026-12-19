import { expect, test } from 'vitest';
import { parseScores, systemPrompt, userPrompt } from '../src/lib/prompt';
import { DEFAULT_SETTINGS } from '../src/lib/settings';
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
  const reply = 'Sure!\n```json\n{"1": {"slop": 7, "doom": "0.5", "other": 1}}\n```';
  expect(parseScores(reply, [tweet('111')], filters)).toEqual({ '111': { slop: 1, doom: 0.5 } });
});

test('leaves out tweets the model skipped', () => {
  expect(parseScores('{"2": {}}', [tweet('111'), tweet('222')], filters)).toEqual({ '222': { slop: 0, doom: 0 } });
});

test('rejects replies that are not JSON', () => {
  expect(() => parseScores('I cannot do that', [tweet('1')], filters)).toThrow(/valid JSON/);
});

test('prompts contain the filters, and long tweets are shortened', () => {
  expect(systemPrompt(filters)).toContain(filters[1]!.description);
  expect(userPrompt([tweet('1', 'x'.repeat(5000))]).length).toBeLessThan(1200);
});
