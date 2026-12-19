import './style.css';
import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  adIdentity,
  closestTweet,
  extractTweet,
  findOpenedTweet,
  findTweets,
  isHomeFeed,
  isPromoted,
  openedTweetId,
} from '@/lib/selectors';
import { nextRetry } from '@/lib/retry';
import { HIGHLIGHT_THRESHOLDS, THRESHOLDS, type FeedSettings } from '@/lib/settings';
import type { FeedState, Message, Misfire, Outcome, ScoreResponse, Scores, Tweet } from '@/lib/types';

const BATCH_SIZE = 10;
const BATCH_DELAY = 300;
/** Never keep a tweet blurred longer than this, even if the model is slow. */
const MAX_BLUR = 8_000;
/** X often adds photos about a second after the tweet. Score without them after this long. */
const MEDIA_WAIT = 1_500;

type Match = { state: 'filtered' | 'highlighted'; filter: string; score: number | null };
type Verdict =
  | { state: 'clean'; uncounted?: boolean }
  // It can be blurred only if it may end up hidden.
  | { state: 'waiting'; blur: boolean }
  | Match;

export default defineContentScript({
  matches: ['https://x.com/*'],
  async main(ctx) {
    let settings: FeedSettings;
    let misfires = new Set<string>();
    let wrongHighlights = new Set<string>();
    let generation = 0;

    const results = new Map<string, Scores>();
    const requested = new Map<string, number>(); // id → when it was queued
    const mediaSince = new Map<string, number>(); // id → when we started waiting for its photos
    const retryAt = new Map<string, { at: number; attempts: number }>();
    const revealed = new Set<string>();
    let queue: Tweet[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | undefined;

    // --- Where to filter --------------------------------------------------

    const isActive = () => isHomeFeed() || openedTweetId() !== null;

    /** The opened tweet. Kept after X removes it from the page, which happens when you scroll down. */
    let opened: { id: string; author: string; text: string; above: Set<string> } | undefined;
    let openedEl: Element | undefined;

    function readOpened() {
      const id = openedTweetId();
      openedEl = undefined;
      if (!id) return;
      if (opened?.id !== id) opened = undefined;
      const found = findOpenedTweet(id);
      if (!found) return;
      openedEl = found.el;
      opened = { id, author: found.author, text: found.text, above: opened?.above ?? new Set() };
    }

    /** You chose to read the opened tweet, so the tweets it replies to and its author's replies are not filtered. */
    function isPartOfOpened(el: HTMLElement, id: string, author: string): boolean {
      if (!opened) return false;
      if (openedEl) {
        const position = openedEl.compareDocumentPosition(el);
        const below = position & Node.DOCUMENT_POSITION_FOLLOWING && !(position & Node.DOCUMENT_POSITION_CONTAINED_BY);
        if (!below) opened.above.add(id);
      }
      return opened.above.has(id) || author === opened.author;
    }

    // --- Deciding ---------------------------------------------------------

    function judge(el: HTMLElement, tweet: Tweet | null, id: string, author: string): Verdict {
      const onOpenedTweet = openedTweetId() !== null;
      // Leave the opened tweet alone. Until it has loaded, we can't tell which tweets are replies to it.
      if (onOpenedTweet && (!opened || id === opened.id)) return { state: 'clean', uncounted: true };

      const promoted = isPromoted(el);
      const inThread = onOpenedTweet && !promoted && isPartOfOpened(el, id, author);
      const canFilter = !inThread && !misfires.has(id) && !settings.allowlist.includes(author.toLowerCase());
      const canHighlight = !promoted && !wrongHighlights.has(id);
      if (promoted && canFilter && settings.hidePromoted && settings.mode !== 'off')
        return { state: 'filtered', filter: 'Promoted', score: null };

      const clean: Verdict = { state: 'clean', uncounted: inThread };
      const filters = settings.filters.filter((f) => (f.highlight ? canHighlight : canFilter));
      const empty = !tweet || !(tweet.text || tweet.quoted || tweet.imageAlt || tweet.media?.length);
      if (empty || !filters.length || !settings.ready) return clean;

      const scores = results.get(tweet.id);
      if (!scores) {
        if (!isActive()) return clean;
        enqueue(onOpenedTweet ? { ...tweet, replyTo: opened?.text } : tweet);
        const since = requested.get(tweet.id);
        if (!since || Date.now() - since >= MAX_BLUR) return clean;
        return { state: 'waiting', blur: filters.some((f) => !f.highlight) };
      }
      // A highlight wins over a filter: hiding a good tweet is worse than showing a bad one.
      const [hit] = filters
        .filter((f) => (scores[f.id] ?? 0) >= (f.highlight ? HIGHLIGHT_THRESHOLDS : THRESHOLDS)[f.strictness])
        .sort((a, b) => Number(b.highlight) - Number(a.highlight) || scores[b.id]! - scores[a.id]!);
      if (!hit) return clean;
      return { state: hit.highlight ? 'highlighted' : 'filtered', filter: hit.name, score: scores[hit.id]! };
    }

    // --- Scoring ----------------------------------------------------------

    function enqueue(tweet: Tweet) {
      if ((retryAt.get(tweet.id)?.at ?? 0) > Date.now()) return;
      const queued = queue.findIndex((t) => t.id === tweet.id);
      if (queued >= 0) queue[queued] = tweet; // X may have added more of it since.
      if (queued >= 0 || (requested.has(tweet.id) && !mediaSince.has(tweet.id))) return;

      if (!requested.has(tweet.id)) requested.set(tweet.id, Date.now());
      if (settings.images && tweet.media?.some((m) => !m.url)) {
        const since = mediaSince.get(tweet.id);
        if (since === undefined) {
          mediaSince.set(tweet.id, Date.now());
          ctx.setTimeout(scheduleScan, MEDIA_WAIT + 50);
        }
        if (Date.now() - (since ?? Date.now()) < MEDIA_WAIT) return;
      }
      mediaSince.delete(tweet.id);
      queue.push(tweet);
      if (queue.length >= BATCH_SIZE) void flush();
      else flushTimer ??= setTimeout(flush, BATCH_DELAY);
      ctx.setTimeout(scheduleScan, MAX_BLUR + 50);
    }

    function cancelPending() {
      generation++;
      clearTimeout(flushTimer);
      flushTimer = undefined;
      queue = [];
      mediaSince.clear();
      requested.clear();
    }

    async function flush() {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      if (!settings.enabled || !isActive() || ctx.isInvalid) return cancelPending();
      const tweets = queue;
      queue = [];
      if (!tweets.length) return;

      const current = generation;
      const request = send<ScoreResponse | undefined>({ type: 'score', tweets, revision: settings.revision });
      const reply = (await request.catch(() => undefined)) ?? { scores: {}, retryable: true };
      if (current !== generation || ctx.isInvalid) return;

      const delays = new Set<number>();
      for (const { id } of tweets) {
        requested.delete(id);
        const scores = reply.scores[id];
        if (scores) {
          results.set(id, scores);
          retryAt.delete(id);
        } else {
          const attempts = retryAt.get(id)?.attempts ?? 0;
          const delay = nextRetry(attempts, !!reply.retryable);
          retryAt.set(id, { at: delay === null ? Infinity : Date.now() + delay, attempts: attempts + 1 });
          if (delay !== null) delays.add(delay);
        }
      }
      for (const delay of delays) ctx.setTimeout(scheduleScan, delay + 50);
      scan();
    }

    // --- Drawing ----------------------------------------------------------

    function scan() {
      if (!settings) return;
      const active = isActive();
      if (!(settings.enabled && active) && requested.size) cancelPending();
      readOpened();
      for (const el of findTweets()) {
        const tweet = extractTweet(el);
        const { author, id } = tweet ?? adIdentity(el);
        // The composer and photos change the URL but leave the feed on the page behind them.
        // Tweets filtered there stay filtered. Nothing else is touched on other pages.
        const filterable = active || badgeOf(el)?.dataset.key?.startsWith(`${id}|`);
        if (!settings.enabled || !filterable) {
          draw(el, '', { state: 'clean' });
          continue;
        }
        const verdict = judge(el, tweet, id, author);
        draw(el, id, verdict, tweet);
        if (!tweet || verdict.state === 'waiting') continue;
        if (verdict.state !== 'clean') report(tweet.id, verdict.state);
        else if (!verdict.uncounted) report(tweet.id, 'shown');
      }
    }

    function draw(el: HTMLElement, id: string, verdict: Verdict, tweet?: Tweet | null) {
      const look =
        verdict.state === 'waiting'
          ? settings.mode === 'hide' && verdict.blur
            ? 'blur'
            : ''
          : verdict.state === 'clean'
            ? ''
            : verdict.state === 'highlighted'
              ? 'highlight'
              : revealed.has(id)
                ? 'shown'
                : settings.mode === 'dim'
                  ? 'dim'
                  : settings.showBar
                    ? 'bar'
                    : 'gone';

      // Only touch the page when something changed, or the MutationObserver would loop.
      if ((el.dataset.unslop ?? '') !== look) {
        if (look) el.dataset.unslop = look;
        else delete el.dataset.unslop;
      }

      const old = badgeOf(el);
      if (verdict.state === 'clean' || verdict.state === 'waiting') {
        old?.remove();
        return;
      }
      const label =
        look === 'bar'
          ? `Hidden: ${verdict.filter}`
          : verdict.filter + (verdict.score === null ? '' : ` · ${verdict.score.toFixed(2)}`);
      const key = `${id}|${look}|${label}`;
      if (old?.dataset.key === key) return;
      old?.remove();
      el.append(badge(key, label, id, look, verdict, tweet));
    }

    function badge(
      key: string,
      label: string,
      id: string,
      look: string,
      verdict: Match,
      tweet?: Tweet | null,
    ) {
      const root = document.createElement('div');
      root.className = 'unslop-badge';
      root.dataset.key = key;
      root.addEventListener('click', (e) => e.stopPropagation()); // Don't open the tweet.

      const highlight = verdict.state === 'highlighted';
      if (highlight) {
        const text = document.createElement('span');
        text.textContent = label;
        root.append(text);
      } else {
        const toggle = button(label, look === 'shown' ? 'Filter this tweet again' : 'Show this tweet', () => {
          if (!revealed.delete(id)) revealed.add(id);
          scan();
        });
        root.append(toggle);
      }

      if (tweet) {
        root.append(
          button('Wrong', `This tweet should not have been ${highlight ? 'highlighted' : 'filtered'}`, () => {
            (highlight ? wrongHighlights : misfires).add(id);
            const { filter, score } = verdict;
            const misfire: Misfire = {
              id,
              author: tweet.author,
              text: tweet.text,
              filter,
              score,
              at: new Date().toISOString(),
              ...(highlight && { highlight }),
            };
            void send({ type: 'misfire', misfire });
            scan();
          }),
        );
      }
      return root;
    }

    // --- Stats ------------------------------------------------------------

    const reported = new Map<string, Outcome>();
    let unsent: Record<string, Outcome> = {};
    let reportTimer: ReturnType<typeof setTimeout> | undefined;

    function report(id: string, outcome: Outcome) {
      if (reported.get(id) === outcome) return;
      reported.set(id, outcome);
      unsent[id] = outcome;
      reportTimer ??= setTimeout(() => {
        reportTimer = undefined;
        void send({ type: 'seen', tweets: unsent }).catch(() => {});
        unsent = {};
      }, 1000);
    }

    // --- Wiring -----------------------------------------------------------

    let scanQueued = false;
    function scheduleScan() {
      if (scanQueued || ctx.isInvalid) return;
      scanQueued = true;
      ctx.requestAnimationFrame(() => {
        scanQueued = false;
        scan();
      });
    }

    // First click on a dimmed tweet reveals it instead of opening it.
    ctx.addEventListener(
      document,
      'click',
      (e) => {
        const target = e.target as Element;
        const el = closestTweet(target);
        if (el?.dataset.unslop !== 'dim' || target.closest('.unslop-badge')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        el.querySelector<HTMLElement>(':scope > .unslop-badge button')?.click();
      },
      { capture: true },
    );

    let refreshId = 0;
    async function refresh(retryDelay = 1000) {
      const id = ++refreshId;
      const state = await send<FeedState | undefined>({ type: 'state' }).catch(() => undefined);
      if (id !== refreshId || ctx.isInvalid) return;
      if (!state?.settings) {
        ctx.setTimeout(() => {
          if (id === refreshId) void refresh(Math.min(retryDelay * 2, 30_000));
        }, retryDelay);
        return;
      }
      const before = settings;
      settings = state.settings;
      misfires = new Set(state.misfires);
      wrongHighlights = new Set(state.wrongHighlights);
      if (!before || before.revision !== settings.revision || before.ready !== settings.ready) {
        cancelPending();
        results.clear();
        retryAt.clear();
      } else if (!settings.enabled) {
        cancelPending();
      } else {
        // Some queued tweets may not need a score any more. The scan below queues the others again.
        for (const { id } of queue) requested.delete(id);
        queue = [];
      }
      scan();
    }
    const onMessage = (message: { type: string }) => {
      if (message.type === 'refresh') void refresh();
    };
    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(onMessage));
    ctx.addEventListener(window, 'wxt:locationchange', scheduleScan);

    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-href'], // X may reuse an element for another tweet.
    });
    ctx.onInvalidated(() => observer.disconnect());
    await refresh();
  },
});

const send = async <T = void>(message: Message): Promise<T> => browser.runtime.sendMessage(message);

const badgeOf = (el: HTMLElement) => el.querySelector<HTMLElement>(':scope > .unslop-badge');

function button(text: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}
