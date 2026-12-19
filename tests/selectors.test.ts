// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import { mediaUrl } from '../src/lib/media';
import { extractTweet, findOpenedTweet, findTweets, isHomeFeed, isPromoted, openedTweetId } from '../src/lib/selectors';

const photo = (name: string, quoted = false) => ({
  type: 'image',
  url: `https://pbs.twimg.com/media/${name}?format=jpg&name=medium`,
  quoted,
});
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
    id: '1001', author: 'growthguru', text: 'This is huge 🧵👇 Agree?', quoted: '', imageAlt: '', media: [], cut: false,
  });
});

test('classic layout: quoted tweet and image description', () => {
  expect(extractTweet(get('classic-quote'))).toEqual({
    id: '1002',
    author: 'alice',
    text: 'Good write-up on how the new parser works.',
    quoted: 'We cut parse time by 40%. Notes inside.',
    imageAlt: 'Bar chart of parse times',
    media: [photo('chart', true), photo('second', true)],
    cut: false,
  });
});

test('new layout: quoted tweet and image description, without buttons or avatars', () => {
  expect(extractTweet(get('new-quote'))).toEqual({
    id: '2002',
    author: 'carol',
    text: 'Trying this recipe tonight.',
    quoted: 'Slow-roasted tomatoes, 3 hours at 120°C.',
    imageAlt: 'A tray of roasted tomatoes',
    media: [photo('tray', true)],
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

test('finds videos, photos that are still loading and text that is cut off', () => {
  const thumb = 'https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg';
  document.body.innerHTML = `<article data-testid="tweet">
    <div data-testid="tweetText">Look at this</div><button data-testid="tweet-text-show-more-link">Show more</button>
    <div role="link"><div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/q?format=jpg&name=small"></div></div>
    <div data-testid="tweetPhoto"><div data-testid="videoPlayer"><video poster="${thumb}"></video></div></div>
    <div data-testid="tweetPhoto"></div>
    <a href="/a/status/1"><time>1h</time></a>
  </article>`;
  expect(extractTweet(findTweets()[0]!)).toMatchObject({
    cut: true,
    media: [{ type: 'video', url: thumb, quoted: false }, { type: 'image', url: '', quoted: false }, photo('q', true)],
  });
});

test('only loads tweet media from the image server of X', () => {
  expect(mediaUrl('https://pbs.twimg.com/media/a?format=webp&name=360x360')).toBe(photo('a').url);
  for (const url of [
    'https://pbs.twimg.com/profile_images/1/a.jpg', 'http://pbs.twimg.com/media/a', 'https://evil.example/media/a',
    'https://pbs.twimg.com.evil.example/media/a', 'data:image/png;base64,AA', '', null,
  ]) expect(mediaUrl(url)).toBeNull();
});
