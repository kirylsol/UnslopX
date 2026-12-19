import { browser } from 'wxt/browser';
import { endpoint } from './endpoint';

export type Strictness = 'low' | 'medium' | 'high';
export type Mode = 'dim' | 'hide';

export interface Filter {
  id: string;
  name: string;
  /** Plain-English description sent to the model. */
  description: string;
  enabled: boolean;
  strictness: Strictness;
}

export interface Settings {
  enabled: boolean;
  mode: Mode;
  /** Hide mode: leave a thin "Hidden: …" bar behind, or remove the tweet completely. */
  showBar: boolean;
  /** Promoted tweets are detected from the page, so this filter needs no model. */
  hidePromoted: boolean;
  filters: Filter[];
  /** Lowercase handles without the @. */
  allowlist: string[];
  /** Rotated only when a connection is confirmed. Never send credentials to the feed. */
  connectionId?: string;
  backend: 'anthropic' | 'jev' | 'openai' | 'chrome';
  anthropic: { apiKey: string; model: string };
  jev: { apiKey: string; model: string };
  openai: { baseUrl: string; apiKey: string; model: string; confirmedOrigin?: string };
}

/** A tweet is filtered when any score reaches the threshold for that filter. */
export const THRESHOLDS: Record<Strictness, number> = { low: 0.8, medium: 0.6, high: 0.4 };

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  mode: 'dim',
  showBar: true,
  hidePromoted: true,
  filters: [
    {
      id: 'slop',
      name: 'Slop',
      description:
        'Engagement bait and recycled viral formats: "Agree?", "This is huge 🧵👇", fake hot takes, generic listicles, begging for replies, likes or follows.',
      enabled: true,
      strictness: 'medium',
    },
    {
      id: 'doom',
      name: 'Doom',
      description:
        'Doom and outrage: content written mainly to make the reader anxious, angry or hopeless. Calm, factual reporting of bad news does not count.',
      enabled: true,
      strictness: 'medium',
    },
    {
      id: 'nothing',
      name: 'Nothingburger',
      description:
        'Says nothing: no information, insight or humor. A short tweet that is funny, personal or useful does not count.',
      enabled: true,
      strictness: 'medium',
    },
    {
      id: 'politics',
      name: 'Rage politics',
      description:
        'Partisan political content meant to enrage or dunk on the other side. Neutral policy discussion and factual political news do not count.',
      enabled: true,
      strictness: 'medium',
    },
  ],
  allowlist: [],
  backend: 'anthropic',
  anthropic: { apiKey: '', model: 'claude-haiku-5-5' },
  jev: { apiKey: '', model: 'jev-latest' },
  openai: { baseUrl: 'http://localhost:11434/v1', apiKey: '', model: '' },
};

export async function getSettings(): Promise<Settings> {
  const { settings } = await browser.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings as Partial<Settings> | undefined) };
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const settings = { ...(await getSettings()), ...patch };
  await browser.storage.local.set({ settings });
  return settings;
}

/** Filters that need a model call. */
export const activeFilters = (s: Settings): Filter[] => s.filters.filter((f) => f.enabled && f.description.trim());

/** Explains what is missing before tweets can be scored, or null when ready. */
export function setupProblem(s: Settings): string | null {
  if (s.backend === 'anthropic' && !s.anthropic.apiKey) return 'Add your Anthropic API key in settings.';
  if (s.backend === 'jev' && !s.jev.apiKey) return 'Add your Jev API key in settings.';
  if ((s.backend === 'anthropic' || s.backend === 'jev') && !s[s.backend].model) return 'Choose a model in settings.';
  if (s.backend === 'openai' && !(s.openai.baseUrl && s.openai.model))
    return 'Set the endpoint URL and model in settings.';
  if (s.backend === 'openai') {
    try {
      if (endpoint(s.openai.baseUrl).origin !== s.openai.confirmedOrigin)
        return 'Confirm the endpoint with Connect and test in settings.';
    } catch (error) {
      return (error as Error).message;
    }
  }
  return null;
}

export const normalizeHandle = (h: string): string => h.trim().replace(/^@/, '').toLowerCase();

export type Connection =
  | { backend: 'anthropic'; anthropic: Settings['anthropic'] }
  | { backend: 'jev'; jev: Settings['jev'] }
  | { backend: 'openai'; openai: Settings['openai'] }
  | { backend: 'chrome' };

/** An explicit allowlist of fields usable by the X content script. */
export async function feedSettings(s: Settings) {
  const filters = activeFilters(s);
  const identity = JSON.stringify([
    s.backend,
    s.connectionId,
    s.backend === 'openai' && s.openai.baseUrl,
    s.backend !== 'chrome' && s[s.backend].model,
    filters.map((f) => [f.id, f.name, f.description]),
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  return {
    enabled: s.enabled,
    mode: s.mode,
    showBar: s.showBar,
    hidePromoted: s.hidePromoted,
    allowlist: s.allowlist,
    filters: filters.map(({ id, name, strictness }) => ({ id, name, strictness })),
    ready: !setupProblem(s),
    revision: Array.from(new Uint8Array(digest)).join('.'),
  };
}

export type FeedSettings = Awaited<ReturnType<typeof feedSettings>>;
