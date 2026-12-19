import './style.css';
import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { adIdentity, closestTweet, extractTweet, findTweets, isHomeFeed, isPromoted } from '@/lib/selectors';
import { nextRetry } from '@/lib/retry';
import { THRESHOLDS, type FeedSettings } from '@/lib/settings';
import type { FeedState, Message, Misfire, ScoreResponse, Scores, Tweet } from '@/lib/types';

const BATCH_SIZE = 10;
const BATCH_DELAY = 300;
/** Never keep a tweet blurred longer than this, even if the model is slow. */
const MAX_BLUR = 8_000;

type Verdict = { state: 'clean' | 'waiting' } | { state: 'filtered'; filter: string; score: number | null };

export default defineContentScript({
  matches: ['https://x.com/*'],
  async main(ctx) {
    let settings: FeedSettings;
    let misfires = new Set<string>();
    let generation = 0;

    const results = new Map<string, Scores>();
    const requested = new Map<string, number>(); // id → when it was queued
    const retryAt = new Map<string, { at: number; attempts: number }>();
    const revealed = new Set<string>();
    let queue: Tweet[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | undefined;

    // --- Deciding ---------------------------------------------------------

    function judge(el: HTMLElement, tweet: Tweet | null, author: string): Verdict {
      if (settings.allowlist.includes(author.toLowerCase()) || (tweet && misfires.has(tweet.id)))
        return { state: 'clean' };
      if (settings.hidePromoted && isPromoted(el)) return { state: 'filtered', filter: 'Promoted', score: null };

      const filters = settings.filters;
      if (!tweet || !(tweet.text || tweet.quoted || tweet.imageAlt) || !filters.length || !settings.ready)
        return { state: 'clean' };

      const scores = results.get(tweet.id);
      if (!scores) {
        enqueue(tweet);
        const since = requested.get(tweet.id);
        return { state: since && Date.now() - since < MAX_BLUR ? 'waiting' : 'clean' };
      }
      const [hit] = filters
        .filter((f) => (scores[f.id] ?? 0) >= THRESHOLDS[f.strictness])
        .sort((a, b) => scores[b.id]! - scores[a.id]!);
      return hit ? { state: 'filtered', filter: hit.name, score: scores[hit.id]! } : { state: 'clean' };
    }

    // --- Scoring ----------------------------------------------------------

    function enqueue(tweet: Tweet) {
      if (requested.has(tweet.id) || (retryAt.get(tweet.id)?.at ?? 0) > Date.now()) return;
      requested.set(tweet.id, Date.now());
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
      requested.clear();
    }

    async function flush() {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      if (!settings.enabled || !isHomeFeed() || ctx.isInvalid) return cancelPending();
      const tweets = queue;
      queue = [];
      if (!tweets.length) return;

      const current = generation;
      const reply = await send<ScoreResponse>({ type: 'score', tweets, revision: settings.revision }).catch(
        (): ScoreResponse => ({ scores: {} }),
      );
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
      const on = settings.enabled && isHomeFeed();
      if (!on && requested.size) cancelPending();
      for (const el of findTweets()) {
        if (!on) {
          draw(el, '', { state: 'clean' });
          continue;
        }
        const tweet = extractTweet(el);
        const { author, id } = tweet ?? adIdentity(el);
        const verdict = judge(el, tweet, author);
        draw(el, id, verdict, tweet);
        if (tweet && verdict.state !== 'waiting') report(tweet.id, verdict.state === 'filtered');
      }
    }

    function draw(el: HTMLElement, id: string, verdict: Verdict, tweet?: Tweet | null) {
      const look =
        verdict.state === 'waiting'
          ? settings.mode === 'hide'
            ? 'blur'
            : ''
          : verdict.state === 'clean'
            ? ''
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

      const old = el.querySelector<HTMLElement>(':scope > .unslop-badge');
      if (verdict.state !== 'filtered') {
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
      el.append(badge(key, label, id, look === 'shown', verdict, tweet));
    }

    function badge(
      key: string,
      label: string,
      id: string,
      isShown: boolean,
      verdict: Verdict & { state: 'filtered' },
      tweet?: Tweet | null,
    ) {
      const root = document.createElement('div');
      root.className = 'unslop-badge';
      root.dataset.key = key;
      root.addEventListener('click', (e) => e.stopPropagation()); // Don't open the tweet.

      const toggle = button(label, isShown ? 'Filter this tweet again' : 'Show this tweet', () => {
        if (!revealed.delete(id)) revealed.add(id);
        scan();
      });
      root.append(toggle);

      if (tweet) {
        root.append(
          button('Wrong', 'This tweet should not have been filtered', () => {
            misfires.add(id);
            const { filter, score } = verdict;
            const misfire: Misfire = {
              id,
              author: tweet.author,
              text: tweet.text,
              filter,
              score,
              at: new Date().toISOString(),
            };
            void send({ type: 'misfire', misfire });
            scan();
          }),
        );
      }
      return root;
    }

    // --- Stats ------------------------------------------------------------

    const reported = new Map<string, boolean>();
    let unsent: Record<string, boolean> = {};
    let reportTimer: ReturnType<typeof setTimeout> | undefined;

    function report(id: string, filtered: boolean) {
      if (reported.get(id) === filtered) return;
      reported.set(id, filtered);
      unsent[id] = filtered;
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
    async function refresh() {
      const id = ++refreshId;
      const state = await send<FeedState>({ type: 'state' });
      if (id !== refreshId || ctx.isInvalid || !state?.settings) return;
      const before = settings;
      settings = state.settings;
      misfires = new Set(state.misfires);
      if (!before || before.revision !== settings.revision || before.ready !== settings.ready) {
        cancelPending();
        results.clear();
        retryAt.clear();
      } else if (!settings.enabled) {
        cancelPending();
      } else {
        queue = queue.filter((tweet) => {
          if (!settings.allowlist.includes(tweet.author.toLowerCase()) && !misfires.has(tweet.id)) return true;
          requested.delete(tweet.id);
          return false;
        });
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

const send = <T = void>(message: Message): Promise<T> => browser.runtime.sendMessage(message);

function button(text: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}
