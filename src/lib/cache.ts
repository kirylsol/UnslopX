import type { Filter, Settings } from './settings';
import type { Scores } from './types';

/**
 * Score cache in IndexedDB, keyed by tweet, provider, model and filter,
 * so editing a filter or switching models re-scores, while toggling or changing strictness does not.
 */
const STORE = 'scores';
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;

interface Entry {
  id: [string, string];
  at: number;
  score: number;
}

let dbPromise: Promise<IDBDatabase> | undefined;
const forget = () => {
  dbPromise = undefined;
};
function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('unslop', 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' }).createIndex('at', 'at');
      req.onsuccess = () => {
        req.result.onclose = forget;
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    });
    dbPromise.catch(forget); // Open it again next time instead of remembering the failure.
  }
  return dbPromise;
}

const done = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

export function cacheKey(f: Filter, s: Settings): string {
  return JSON.stringify([
    3, // Raise this to drop old scores. Version 2 was scored without images.
    s.images,
    s.backend,
    s.backend === 'openai' ? s.openai.baseUrl.replace(/\/+$/, '') : null,
    s.backend === 'chrome' ? null : s[s.backend].model,
    f.id,
    f.name,
    f.description.trim(),
  ]);
}

/** Legacy entries have string keys and will expire without matching these compound keys. */
export async function readCache(ids: string[], filters: Filter[], s: Settings): Promise<Record<string, Scores>> {
  const store = (await db()).transaction(STORE).objectStore(STORE);
  const keys = filters.map((f) => cacheKey(f, s));
  const out: Record<string, Scores> = {};
  await Promise.all(
    ids.map(async (id) => {
      const entries = await Promise.all(keys.map((key) => done<Entry | undefined>(store.get([id, key]))));
      if (entries.some((entry) => !entry || entry.at < Date.now() - MAX_AGE)) return;
      out[id] = Object.fromEntries(filters.map((f, i) => [f.id, entries[i]!.score]));
    }),
  );
  return out;
}

export async function writeCache(scores: Record<string, Scores>, filters: Filter[], s: Settings): Promise<void> {
  const store = (await db()).transaction(STORE, 'readwrite').objectStore(STORE);
  const at = Date.now();
  await Promise.all(
    filters.flatMap((f) => {
      const key = cacheKey(f, s);
      return Object.entries(scores).map(([id, tweet]) =>
        done(store.put({ id: [id, key], at, score: tweet[f.id] ?? 0 } satisfies Entry)),
      );
    }),
  );
}

export async function pruneCache(): Promise<void> {
  const store = (await db()).transaction(STORE, 'readwrite').objectStore(STORE);
  const req = store.index('at').openCursor(IDBKeyRange.upperBound(Date.now() - MAX_AGE));
  req.onsuccess = () => {
    req.result?.delete();
    req.result?.continue();
  };
}
