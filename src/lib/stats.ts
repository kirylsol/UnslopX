import { browser } from 'wxt/browser';
import type { Spend } from './cost';
import type { Outcome, Stats } from './types';

/** Today's tweets: id → what happened to it. Kept by id so reloads and second tabs don't count twice. */
interface Day {
  date: string;
  /** Version 0.1.0 stored true for filtered and false for shown. */
  tweets: Record<string, Outcome | boolean>;
  /** Model → what it used. */
  spend?: Record<string, Spend>;
}

const today = () => new Date().toLocaleDateString('en-CA');

async function readDay(): Promise<Day> {
  const { day } = (await browser.storage.local.get('day')) as { day?: Day };
  return day?.date === today() ? day : { date: today(), tweets: {} };
}

let queue: Promise<unknown> = Promise.resolve();

/** Writes run one at a time so tabs can't overwrite each other. */
function updateDay(change: (day: Day) => Partial<Day>): Promise<unknown> {
  queue = queue
    .catch(() => {})
    .then(async () => {
      const day = await readDay();
      await browser.storage.local.set({ day: { ...day, ...change(day) } });
    });
  return queue;
}

export const recordSeen = (tweets: Record<string, Outcome>): Promise<unknown> =>
  updateDay((day) => ({ tweets: { ...day.tweets, ...tweets } }));

/** Adds one request. Without a known cost, it counts the tokens instead. Never fails, so scoring can go on. */
export const recordSpend = (model: string, usd: number | undefined, tokens: number): Promise<unknown> =>
  updateDay(({ spend = {} }) => {
    const before = spend[model] ?? { usd: 0, unpriced: 0 };
    const unpriced = before.unpriced + (usd === undefined ? tokens : 0);
    return { spend: { ...spend, [model]: { usd: before.usd + (usd ?? 0), unpriced } } };
  }).catch((e) => console.warn('Unslop could not save the cost.', e));

export async function getStats(): Promise<Stats> {
  const { date, tweets, spend = {} } = await readDay();
  const all = Object.values(tweets);
  return {
    date,
    seen: all.length,
    filtered: all.filter((o) => o === 'filtered' || o === true).length,
    highlighted: all.filter((o) => o === 'highlighted').length,
    spend,
  };
}
