import { browser } from 'wxt/browser';
import { endpoint } from './endpoint';

export type Strictness = 'low' | 'medium' | 'high';
/** What happens to tweets that match a filter. */
export type Mode = 'off' | 'dim' | 'hide';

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
  /** Mark tweets that match a highlight. Works alongside any mode. */
  highlight: boolean;
  /** Like filters, but for tweets worth reading. */
  highlights: Filter[];
  /** Lowercase handles without the @. */
  allowlist: string[];
  /** Rotated only when a connection is confirmed. Never send credentials to the feed. */
  connectionId?: string;
  backend: 'anthropic' | 'jev' | 'openai' | 'chrome';
  anthropic: { apiKey: string; model: string };
  jev: { apiKey: string; model: string };
  openai: { baseUrl: string; apiKey: string; model: string; confirmedOrigin?: string };
  /** Send photos and video previews to the model. The on-device model gets text only. */
  images: boolean;
}

/** A tweet is filtered when any score reaches the threshold for that filter. */
export const THRESHOLDS: Record<Strictness, number> = { low: 0.8, medium: 0.6, high: 0.4 };
/** For highlights, stricter means pickier. */
export const HIGHLIGHT_THRESHOLDS: Record<Strictness, number> = { low: 0.6, medium: 0.75, high: 0.9 };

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
  highlight: false,
  highlights: [
    {
      id: 'h_learn',
      name: 'Learn something new',
      description:
        'Teaches me something: a fact, idea, explanation, technique or first-hand experience, with enough detail to learn from the tweet itself. Headlines, teasers and bare opinions do not count.',
      enabled: true,
      strictness: 'medium',
    },
    {
      id: 'h_better',
      name: 'Makes my life better',
      description:
        'Something I can act on: concrete advice, a useful tool or resource, or an opportunity that could improve my work, health, money or relationships. Generic motivation, vague tips and self-promotion do not count.',
      enabled: true,
      strictness: 'medium',
    },
  ],
  allowlist: [],
  backend: 'anthropic',
  anthropic: { apiKey: '', model: 'claude-haiku-5-5' },
  jev: { apiKey: '', model: 'jev-latest' },
  openai: { baseUrl: 'http://localhost:11434/v1', apiKey: '', model: '' },
  images: true,
};

export async function getSettings(): Promise<Settings> {
  const { settings } = await browser.storage.local.get('settings');
  const stored = settings as Partial<Settings> | undefined;
  // Early builds had Highlight as a mode of its own.
  if ((stored?.mode as string) === 'highlight') return { ...DEFAULT_SETTINGS, ...stored, mode: 'off', highlight: true };
  return { ...DEFAULT_SETTINGS, ...stored };
}

/** The lock covers every extension page, so the popup and the settings page can't overwrite each other. */
export const updateSettings = (patch: (s: Settings) => Partial<Settings>): Promise<Settings> =>
  navigator.locks.request('settings', async () => {
    const current = await getSettings();
    const settings = { ...current, ...patch(current) };
    await browser.storage.local.set({ settings });
    return settings;
  });

export type ActiveFilter = Filter & { highlight?: boolean };

/** Filters and highlights that need a model call. One request scores both. */
export const activeFilters = (s: Settings): ActiveFilter[] =>
  [
    ...(s.mode === 'off' ? [] : s.filters),
    ...(s.highlight ? s.highlights.map((f) => ({ ...f, highlight: true })) : []),
  ].filter((f) => f.enabled && f.description.trim());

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
    s.images,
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
    images: s.images && s.backend !== 'chrome',
    allowlist: s.allowlist,
    filters: filters.map(({ id, name, strictness, highlight = false }) => ({ id, name, strictness, highlight })),
    ready: !setupProblem(s),
    revision: Array.from(new Uint8Array(digest)).join('.'),
  };
}

export type FeedSettings = Awaited<ReturnType<typeof feedSettings>>;
