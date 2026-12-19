export interface Usage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/**
 * US dollars per million tokens: input, cache read, output. The first match wins.
 * Standard prices on 19 December 2026, so discounts are not included. Please update them when they change:
 * https://platform.claude.com/docs/en/about-claude/pricing and https://docs.typesafe.ai/models
 */
const PRICES: [RegExp, number, number, number][] = [
  [/^jev-/, 0.042, 0.042, 0],
  [/^claude-haiku-5-5/, 0.1, 0.01, 0.5], // Costs more above 100,000 tokens, which a batch of 10 tweets doesn't reach.
  [/^claude-haiku-4-5/, 1, 0.1, 5],
  [/^claude-sonnet-5-5/, 2, 0.1, 10],
  [/^claude-sonnet-5/, 2, 0.2, 10],
  [/^claude-sonnet-4-/, 3, 0.3, 15],
  [/^claude-opus-5-5/, 4, 0.2, 20],
  [/^claude-opus-(5|4-[5-8])/, 5, 0.5, 25],
  [/^claude-fable-5-2/, 8, 0.2, 40],
  [/^claude-fable-5-1/, 10, 0.25, 50],
  [/^claude-fable-5/, 10, 1, 50],
];

/** Cost in US dollars, or undefined for a model without a known price. */
export function costOf(model: string, u: Usage): number | undefined {
  const price = PRICES.find(([name]) => name.test(model));
  if (!price) return undefined;
  const [, input, cacheRead, output] = price;
  const total =
    u.input * input + (u.cacheWrite ?? 0) * input * 1.25 + (u.cacheRead ?? 0) * cacheRead + u.output * output;
  return total / 1_000_000;
}

/** What one model used today. */
export interface Spend {
  usd: number;
  /** Tokens without a known price. They are not part of `usd`. */
  unpriced: number;
}

export function spendText(name: string, { usd, unpriced }: Spend): string {
  const tokens = `${unpriced.toLocaleString('en-US')} tokens`;
  if (unpriced && !usd) return `${name}: ${tokens} today, price unknown`;
  const cost = usd === 0 ? '$0.00' : usd < 0.01 ? 'under $0.01' : `about $${usd.toFixed(2)}`;
  return `${name}: ${cost} today${unpriced ? ` + ${tokens}, price unknown` : ''}`;
}
