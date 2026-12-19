// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import { extractTweet, findOpenedTweet, findTweets, isHomeFeed, isPromoted, openedTweetId } from '../src/lib/selectors';

const get = (id: string) => document.getElementById(id)!;

beforeAll(() => {
  document.documentElement.innerHTML = readFileSync('tests/fixtures/home.html', 'utf8');
});

test('finds each tweet once, without quoted tweets', () => {
  expect(findTweets().map((el) => el.id)).toEqual([
    'classic-bait', 'classic-quote', 'classic-ad', 'new-doom', 'new-quote', 'new-ad',
  ]);
});

test('classic layout: keeps emoji that are rendered as images', () => {
  expect(extractTweet(get('classic-bait'))).toEqual({
    id: '1001', author: 'growthguru', text: 'This is huge 🧵👇 Agree?', quoted: '', imageAlt: '',
  });
});

test('classic layout: quoted tweet and image description', () => {
  expect(extractTweet(get('classic-quote'))).toEqual({
    id: '1002',
    author: 'alice',
    text: 'Good write-up on how the new parser works.',
    quoted: 'We cut parse time by 40%. Notes inside.',
    imageAlt: 'Bar chart of parse times',
  });
});

test('new layout: quoted tweet and image description, without buttons or avatars', () => {
  expect(extractTweet(get('new-quote'))).toEqual({
    id: '2002',
    author: 'carol',
    text: 'Trying this recipe tonight.',
    quoted: 'Slow-roasted tomatoes, 3 hours at 120°C.',
    imageAlt: 'A tray of roasted tomatoes',
  });
});

test('detects promoted tweets in both layouts', () => {
  expect(findTweets().filter(isPromoted).map((el) => el.id)).toEqual(['classic-ad', 'new-ad']);
});

test('only runs on the home feed', () => {
  expect(isHomeFeed('/home')).toBe(true);
  expect(isHomeFeed('/NASA')).toBe(false);
});

test('recognizes the page of an opened tweet, but not photos or lists under it', () => {
  expect(openedTweetId('/alice/status/123')).toBe('123');
  for (const path of ['/home', '/alice', '/alice/status/123/photo/1', '/alice/status/123/quotes'])
    expect(openedTweetId(path)).toBeNull();
});

test('finds the opened tweet in both layouts', () => {
  document.body.innerHTML = readFileSync('tests/fixtures/thread.html', 'utf8');
  expect(findOpenedTweet('4002')).toMatchObject({ el: get('opened'), author: 'alice', text: 'Huge news. Agree?' });
  expect(extractTweet(get('opened'))?.id).toBe('4002'); // Not the quoted tweet, whose time comes first.

  document.body.innerHTML =
    '<article id="new-opened"><div lang="en">Hello</div><a href="/alice/status/4002">4:06 PM</a></article>';
  expect(findOpenedTweet('4002')).toMatchObject({ el: get('new-opened'), author: 'alice', text: 'Hello' });
  expect(findOpenedTweet('9')).toBeNull();
});
