import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { PartialFailure, score } from '@/lib/backends';
import { pruneCache, readCache, writeCache } from '@/lib/cache';
import { endpointPermission } from '@/lib/endpoint';
import { attachImages, withoutImages } from '@/lib/media';
import { isTransient } from '@/lib/retry';
import {
  activeFilters,
  feedSettings,
  getSettings,
  setupProblem,
  updateSettings,
  type Connection,
  type Filter,
} from '@/lib/settings';
import { recordSeen } from '@/lib/stats';
import type { FeedState, Message, Misfire, ScoreResponse, Scores, Tweet } from '@/lib/types';

const MAX_MISFIRES = 500;

export default defineBackground(() => {
  const trusted = browser.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  browser.storage.local.onChanged.addListener((changes) => {
    if (changes.settings || changes.misfires) void notifyFeeds();
  });
  browser.runtime.onInstalled.addListener(async ({ reason }) => {
    if (reason === 'install') await browser.runtime.openOptionsPage();
  });
  browser.runtime.onStartup.addListener(() => void pruneCache());

  browser.runtime.onMessage.addListener((message: Message, sender, sendResponse) => {
    const options = sender.url === browser.runtime.getURL('/options.html');
    if (message.type === 'test' && !options) return false;
    if (message.type === 'change' && sender.url !== browser.runtime.getURL('/popup.html')) return false;
    trusted
      .then(() => handle(message))
      .then(sendResponse, (e) => {
        sendResponse({ scores: {}, error: options ? errorText(e) : 'Extension request failed.', retryable: true });
      });
    return true; // Keeps the channel open for the async reply.
  });
});

// Send only a notification. No tabs permission or access to other sites' URLs is needed.
async function notifyFeeds() {
  for (const { id } of await browser.tabs.query({})) {
    if (id !== undefined) void browser.tabs.sendMessage(id, { type: 'refresh' }).catch(() => {});
  }
}

async function handle(message: Message): Promise<ScoreResponse | FeedState | void> {
  switch (message.type) {
    case 'state': {
      const { misfires = [] } = (await browser.storage.local.get('misfires')) as { misfires?: Misfire[] };
      // A tweet wrongly highlighted can still be filtered, and the other way round.
      const ids = (highlight: boolean) => misfires.filter((m) => !!m.highlight === highlight).map((m) => m.id);
      return { settings: await feedSettings(await getSettings()), misfires: ids(false), wrongHighlights: ids(true) };
    }
    case 'score':
      return scoreTweets(message.tweets, message.revision);
    case 'seen':
      await recordSeen(message.tweets);
      return;
    case 'misfire':
      return saveMisfire(message.misfire);
    case 'test':
      return testBackend(message.connection);
    case 'change': {
      const { change } = message;
      await updateSettings(({ filters, highlights }) => {
        if (!('filterId' in change)) return change;
        const apply = (f: Filter) => (f.id === change.filterId ? { ...f, enabled: change.filterEnabled } : f);
        return { filters: filters.map(apply), highlights: highlights.map(apply) };
      });
      return;
    }
  }
}

async function scoreTweets(tweets: Tweet[], revision: string): Promise<ScoreResponse> {
  const s = await getSettings();
  const filters = activeFilters(s);
  if (!s.enabled || !filters.length || setupProblem(s) || (await feedSettings(s)).revision !== revision)
    return { scores: {}, retryable: true };

  // The cache only saves money. Scoring works without it, for example when the disk is full.
  const scores = await readCache(
    tweets.map((t) => t.id),
    filters,
    s,
  ).catch((): Record<string, Scores> => ({}));
  const remember = (fresh: Record<string, Scores>) =>
    writeCache(fresh, filters, s).catch((e) => console.warn('Unslop could not save scores.', e));
  if (s.backend === 'openai' && !(await browser.permissions.contains(endpointPermission(s.openai.baseUrl)))) {
    await browser.storage.local.set({ lastError: 'Site access removed. Use Connect and test to grant access again.' });
    return { scores };
  }
  // A pause, allowlist edit or provider switch can happen during the IndexedDB lookup.
  const latest = await getSettings();
  if (!latest.enabled || setupProblem(latest) || (await feedSettings(latest)).revision !== revision)
    return { scores: {}, retryable: true };
  // "Always show" accounts are never filtered, so they need scores only for highlights.
  const skipped = filters.some((f) => f.highlight) ? [] : latest.allowlist;
  const missing = tweets.filter((t) => !scores[t.id] && !skipped.includes(t.author.toLowerCase()));
  if (!missing.length) return { scores };

  try {
    const send = latest.images && latest.backend !== 'chrome' ? await attachImages(missing) : withoutImages(missing);
    const fresh = await score(send, filters, latest);
    const count = Object.keys(fresh).length;
    if (!count) throw new Error('The model returned no scores. Check the model and retry in settings.');
    await remember(fresh);
    if (count < missing.length) {
      await browser.storage.local.set({ lastError: 'The model skipped some tweets.' });
      return { scores: { ...scores, ...fresh }, retryable: true };
    }
    await browser.storage.local.remove('lastError');
    return { scores: { ...scores, ...fresh } };
  } catch (e) {
    const partial = e instanceof PartialFailure ? e.scores : {};
    if (Object.keys(partial).length) await remember(partial);
    await browser.storage.local.set({ lastError: errorText(e) });
    // Provider messages may echo private request data. Keep them out of the content script.
    return { scores: { ...scores, ...partial }, retryable: isTransient(e instanceof PartialFailure ? e.failure : e) };
  }
}

async function testBackend(connection: Connection): Promise<ScoreResponse> {
  const s = { ...(await getSettings()), ...connection };
  const problem = setupProblem(s);
  if (problem) throw new Error(problem);
  const filters = activeFilters(s);
  if (!filters.length) throw new Error('Turn on at least one filter or highlight first.');
  const scores = await score(
    [
      {
        id: 'test',
        author: 'growthguru',
        text: 'This is HUGE 🧵👇 Most people will ignore it. Agree?',
        quoted: '',
        imageAlt: '',
      },
    ],
    filters,
    s,
  );
  if (!scores.test) throw new Error('The model replied, but did not score the tweet. Try a different model.');
  await browser.storage.local.remove('lastError');
  return { scores };
}

const saveMisfire = (misfire: Misfire): Promise<void> =>
  navigator.locks.request('misfires', async () => {
    const { misfires = [] } = (await browser.storage.local.get('misfires')) as { misfires?: Misfire[] };
    const rest = misfires.filter((m) => m.id !== misfire.id || !!m.highlight !== !!misfire.highlight);
    await browser.storage.local.set({ misfires: [misfire, ...rest].slice(0, MAX_MISFIRES) });
  });

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
