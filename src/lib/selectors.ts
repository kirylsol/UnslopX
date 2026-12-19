/**
 * Everything that knows about X's markup lives here. When X changes its DOM, this is the file to fix.
 *
 * X currently serves two layouts, and we support both:
 *  - classic: <article data-testid="tweet"> with data-testid hooks inside
 *  - new:     <div role="article" data-href="/user/status/123"> with ids like "_r_1_-text" inside
 */
import { mediaUrl } from './media';
import type { Media, Tweet } from './types';

const CLASSIC = 'article[data-testid="tweet"]';
const NEW = '[role="article"][data-href*="/status/"]';

export const isHomeFeed = (path = location.pathname): boolean => path === '/home';

/** The id in the URL of an opened tweet. Null for photos and other pages under it. */
export const openedTweetId = (path = location.pathname): string | null =>
  path.match(/^\/[^/]+\/status\/(\d+)\/?$/)?.[1] ?? null;

/** The opened tweet itself. In the new layout it has no data-href, so findTweets() doesn't return it. */
export function findOpenedTweet(id: string) {
  const link = document.querySelector(`article a[href$="/status/${id}"]`);
  const el = link?.closest('article');
  if (!el) return null;
  const text = textOf(el.querySelector('[data-testid="tweetText"], [id$="-text"], [lang]'));
  return { el, author: handleFromHref(link), text };
}

export const findTweets = (root: ParentNode = document): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(`${CLASSIC}, ${NEW}`),
];

export const closestTweet = (el: Element): HTMLElement | null => el.closest<HTMLElement>(`${CLASSIC}, ${NEW}`);

export function extractTweet(el: HTMLElement): Tweet | null {
  return el.matches(CLASSIC) ? extractClassic(el) : extractNew(el);
}

export function isPromoted(el: HTMLElement): boolean {
  if (!el.matches(CLASSIC)) return !!el.querySelector('[id$="-promoted"]');
  return (
    !!el.closest('[data-testid="placementTracking"]') ||
    // Ads have no timestamp, and carry a bare "Ad" label (English UI only).
    (!el.querySelector('time') && [...el.querySelectorAll('span')].some((s) => s.textContent === 'Ad'))
  );
}

// Classic ads often have an author but no status link. Never use injected badge text as identity.
export function adIdentity(el: HTMLElement) {
  const author = handleFromHref(
    el.querySelector('[data-testid="User-Name"] a[href^="/"], [id$="-author"] a[href^="/"]'),
  );
  const text = textOf(el.querySelector('[data-testid="tweetText"], [id$="-text"]'));
  return { author, id: `ad:${author}:${text}` };
}

function extractClassic(el: HTMLElement): Tweet | null {
  // A quoted tweet has a time without a link, and on an opened tweet's page it comes first.
  const permalink = el.querySelector('a[href*="/status/"] time')?.closest('a') ?? el.querySelector('a[href*="/status/"]');
  const id = statusId(permalink?.getAttribute('href'));
  if (!id) return null;
  const [text, ...quoted] = el.querySelectorAll('[data-testid="tweetText"]');
  // A tweet with no text of its own that quotes another one only has the quoted text node.
  const textIsQuoted = !!text?.closest('div[role="link"]');
  return {
    id,
    author: handleFromHref(el.querySelector('[data-testid="User-Name"] a[href^="/"]')),
    text: textIsQuoted ? '' : textOf(text),
    quoted: (textIsQuoted ? [text, ...quoted] : quoted).map(textOf).join('\n'),
    imageAlt: altTexts(el.querySelectorAll('[data-testid="tweetPhoto"] img[alt]')),
    media: mediaOf(
      el,
      [...el.querySelectorAll('[data-testid="tweetPhoto"], [data-testid="videoPlayer"]')].filter(
        (slot) => !slot.parentElement?.closest('[data-testid="tweetPhoto"]'),
      ),
    ),
    cut: [...el.querySelectorAll('[data-testid="tweet-text-show-more-link"]')].some((n) => !isQuoted(el, n)),
  };
}

function extractNew(el: HTMLElement): Tweet | null {
  const id = statusId(el.dataset.href);
  if (!id) return null;
  return {
    id,
    author: handleFromHref(el.querySelector('[id$="-author"] a[href^="/"]')),
    text: textOf(el.querySelector('[id$="-text"]')),
    quoted: [...el.querySelectorAll('[id$="-attachments"] [lang]')]
      .filter((n) => !n.closest('button'))
      .map(textOf)
      .join('\n'),
    imageAlt: altTexts(el.querySelectorAll('[id$="-attachments"] img[alt]')),
    media: mediaOf(
      el,
      [...el.querySelectorAll('[id$="-attachments"] img, [id$="-attachments"] video')].filter((n) => sourceOf(n)),
    ),
  };
}

const isQuoted = (el: Element, node: Element): boolean => {
  const quote = node.closest('div[role="link"]');
  return !!quote && quote !== el && el.contains(quote);
};

/** The photo, or the preview frame of a video. */
function sourceOf(slot: Element): string | null {
  const candidates = slot.matches('img, video') ? [slot] : [...slot.querySelectorAll('video[poster], img[src]')];
  for (const n of candidates) {
    const url = mediaUrl(n.getAttribute('poster') ?? n.getAttribute('src'));
    if (url) return url;
  }
  return null;
}

/** The tweet's own media first, then the quoted tweet's. X allows four per tweet, and four is enough to judge. */
function mediaOf(el: Element, slots: Element[]): Media[] {
  const media = slots.map((slot): Media => {
    const url = sourceOf(slot) ?? '';
    const video = slot.matches('video, [data-testid="videoPlayer"]') || !!slot.querySelector('video') || /_thumb\//.test(url);
    return { type: video ? 'video' : 'image', url, quoted: isQuoted(el, slot) };
  });
  return media
    .filter((m, i) => !m.url || media.findIndex((other) => other.url === m.url) === i)
    .sort((a, b) => Number(a.quoted) - Number(b.quoted))
    .slice(0, 4);
}

const statusId = (href?: string | null): string | null => href?.match(/\/status\/(\d+)/)?.[1] ?? null;

const handleFromHref = (a: Element | null): string => a?.getAttribute('href')?.split('/')[1] ?? '';

/** Like textContent, but keeps emoji, which X often renders as <img alt="🧵">. */
function textOf(node?: Node | null): string {
  if (!node) return '';
  if (node.nodeType === 3) return node.textContent ?? '';
  if (node.nodeName === 'IMG') return (node as HTMLImageElement).alt;
  if (node.nodeName === 'BR') return '\n';
  return [...node.childNodes].map(textOf).join('');
}

/** Skips avatars ("@handle") and X's placeholder alts. */
const altTexts = (imgs: Iterable<Element>): string =>
  [...imgs]
    .map((i) => i.getAttribute('alt') ?? '')
    .filter((alt) => alt && !/^(@\w+|Image|Video thumbnail|Embedded video)$/.test(alt))
    .join('\n');
