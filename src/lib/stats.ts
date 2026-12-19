import { browser } from 'wxt/browser';
import type { Outcome, Stats } from './types';

/** Today's tweets: id → what happened to it. Kept by id so reloads and second tabs don't count twice. */
interface Day {
  date: string;
  /** Version 0.1.0 stored true for filtered and false for shown. */
  tweets: Record<string, Outcome | boolean>;
}

const today = () => new Date().toLocaleDateString('en-CA');

async function readDay(): Promise<Day> {
  const { day } = (await browser.storage.local.get('day')) as { day?: Day };
  return day?.date === today() ? day : { date: today(), tweets: {} };
}

let queue: Promise<unknown> = Promise.resolve();

/** Writes run one at a time so tabs can't overwrite each other. */
export function recordSeen(tweets: Record<string, Outcome>): Promise<unknown> {
  queue = queue
    .catch(() => {})
    .then(async () => {
      const day = await readDay();
      await browser.storage.local.set({ day: { ...day, tweets: { ...day.tweets, ...tweets } } });
    });
  return queue;
}

export async function getStats(): Promise<Stats> {
  const { date, tweets } = await readDay();
  const all = Object.values(tweets);
  return {
    date,
    seen: all.length,
    filtered: all.filter((o) => o === 'filtered' || o === true).length,
    highlighted: all.filter((o) => o === 'highlighted').length,
  };
}
