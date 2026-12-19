import Anthropic from '@anthropic-ai/sdk';
import { endpoint } from './endpoint';
import { isTransient, ProviderError } from './retry';
import { jevRequest, parseScores, replySchema, systemPrompt, userPrompt } from './prompt';
import type { ActiveFilter, Settings } from './settings';
import type { Scores, Tweet } from './types';

type Backend = (tweets: Tweet[], filters: ActiveFilter[], s: Settings) => Promise<Record<string, Scores>>;

export const score: Backend = (tweets, filters, s) => BACKENDS[s.backend](tweets, filters, s);

const anthropic: Backend = async (tweets, filters, s) => {
  const client = new Anthropic({
    apiKey: s.anthropic.apiKey,
    // The user supplies the key in a trusted extension page.
    dangerouslyAllowBrowser: true,
    timeout: 25_000,
    maxRetries: 0,
    fetchOptions: { redirect: 'error' },
  });
  const { model } = s.anthropic;
  const res = await client.messages
    .create({
      model,
      max_tokens: 4000,
      system: [{ type: 'text', text: systemPrompt(filters), cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: userPrompt(tweets) }],
      // Keeps thinking short. The 4.5 models reject this setting.
      ...(!model.includes('-4-5') && { output_config: { effort: 'low' as const } }),
    })
    .catch((error) => {
      if (error instanceof Anthropic.APIError && error.status)
        throw new ProviderError(`${error.status} from Anthropic. Check your model, key and quota.`, error.status);
      throw error;
    });
  if (res.stop_reason === 'refusal') throw new Error('The model declined to score these tweets.');
  const reply = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  return parseScores(reply, tweets, filters);
};

export class PartialFailure extends Error {
  constructor(
    readonly scores: Record<string, Scores>,
    readonly failure: unknown,
  ) {
    super(failure instanceof Error ? failure.message : 'Some tweets could not be scored.');
  }
}

/** Keeps the scores that worked, but doesn't ask for a retry if any failure was permanent. */
function throwFailures(scores: Record<string, Scores>, reasons: unknown[]) {
  if (reasons.length) throw new PartialFailure(scores, reasons.find((r) => !isTransient(r)) ?? reasons[0]);
}

/** Jev by TypeSafe, a small decision model. It scores one tweet per request, so a batch runs in parallel. */
const jev: Backend = async (tweets, filters, s) => {
  const out: Record<string, Scores> = {};
  const results = await Promise.allSettled(
    tweets.map(async (tweet) => {
      const res = await fetch('https://api.typesafe.ai/v1/systemone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.jev.apiKey}` },
        body: JSON.stringify(jevRequest(tweet, filters, s.jev.model)),
        redirect: 'error',
        signal: AbortSignal.timeout(25_000),
      }).catch(() => {
        throw new ProviderError('Could not reach Jev.', 503);
      });
      if (!res.ok) throw new ProviderError(`${res.status} from Jev`, res.status);
      const { answers } = (await res.json()) as { answers: Record<string, { noul?: number }> };
      out[tweet.id] = Object.fromEntries(
        filters.map((f) => {
          const value = answers?.[f.id]?.noul;
          if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
            throw new Error('Jev returned an incomplete or invalid answer.');
          return [f.id, value];
        }),
      );
    }),
  );
  throwFailures(
    out,
    results.filter((r) => r.status === 'rejected').map((r) => r.reason),
  );
  return out;
};

/** Any OpenAI-compatible endpoint: OpenAI, OpenRouter, Ollama, LM Studio… */
const openai: Backend = async (tweets, filters, s) => {
  const { baseUrl, apiKey, model } = s.openai;
  const url = endpoint(baseUrl);
  if (url.origin !== s.openai.confirmedOrigin) throw new Error('Reconnect this endpoint in settings.');
  const res = await fetch(`${url.href.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt(filters) },
        { role: 'user', content: userPrompt(tweets) },
      ],
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(25_000),
  }).catch((e) => {
    if (e.name === 'TimeoutError') throw new ProviderError(`${url.host} took too long to reply.`, 408);
    throw new ProviderError(`Could not reach ${url.host}. Check the endpoint in settings.`, 503);
  });
  if (!res.ok) {
    const hint =
      res.status === 403 && /localhost|127\.0\.0\.1/.test(baseUrl)
        ? ' If this is Ollama, allow the extension origin shown in settings and restart it.'
        : '';
    throw new ProviderError(`${res.status} from ${url.host}.${hint}`, res.status);
  }
  const data = await res.json();
  return parseScores(data.choices?.[0]?.message?.content ?? '', tweets, filters);
};

/** Chrome's Prompt API. Not in TypeScript's DOM types yet, so this covers only what we use. */
interface LanguageModelSession {
  prompt(input: string, options?: { responseConstraint?: object; signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}
interface LanguageModelApi {
  availability(options?: object): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
  create(options?: object): Promise<LanguageModelSession>;
}
export const chromeModel = (): LanguageModelApi | undefined =>
  (globalThis as { LanguageModel?: LanguageModelApi }).LanguageModel;

export const CHROME_MODEL_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

/** Per group of tweets. Generous, because the first one may have to load the model. */
const CHROME_TIMEOUT = 60_000;

const chrome: Backend = async (tweets, filters) => {
  const api = chromeModel();
  const state = (await api?.availability(CHROME_MODEL_OPTIONS)) ?? 'unavailable';
  if (!api || state === 'unavailable') throw new Error('Chrome’s built-in model is not available on this computer.');
  if (state !== 'available') throw new Error('Download Chrome’s built-in model from settings first.');

  // A small model does better with a few tweets at a time.
  const out: Record<string, Scores> = {};
  const failures: unknown[] = [];
  for (let i = 0; i < tweets.length; i += 3) {
    const chunk = tweets.slice(i, i + 3);
    const signal = AbortSignal.timeout(CHROME_TIMEOUT);
    let session: LanguageModelSession | undefined;
    try {
      session = await api.create({
        ...CHROME_MODEL_OPTIONS,
        initialPrompts: [{ role: 'system', content: systemPrompt(filters) }],
        signal,
      });
      const reply = await session.prompt(userPrompt(chunk), {
        responseConstraint: replySchema(chunk.length, filters),
        signal,
      });
      Object.assign(out, parseScores(reply, chunk, filters));
    } catch (e) {
      failures.push(e);
    } finally {
      session?.destroy();
    }
  }
  throwFailures(out, failures);
  return out;
};

const BACKENDS: Record<Settings['backend'], Backend> = { anthropic, jev, openai, chrome };
