import type { Connection, FeedSettings } from './settings';

export interface Tweet {
  id: string;
  /** Handle without the @. */
  author: string;
  text: string;
  quoted: string;
  imageAlt: string;
}

/** Filter id → score from 0 to 1. */
export type Scores = Record<string, number>;

export interface Misfire {
  id: string;
  author: string;
  text: string;
  filter: string;
  score: number | null;
  at: string;
}

export interface Stats {
  date: string;
  seen: number;
  filtered: number;
}

export interface FeedState {
  settings: FeedSettings;
  misfires: string[];
}

export type Message =
  | { type: 'state' }
  | { type: 'score'; tweets: Tweet[]; revision: string }
  | { type: 'seen'; tweets: Record<string, boolean> }
  | { type: 'misfire'; misfire: Misfire }
  | { type: 'test'; connection: Connection };

export interface ScoreResponse {
  /** Tweet id → scores. Tweets the model skipped are missing. */
  scores: Record<string, Scores>;
  error?: string;
  retryable?: boolean;
}
