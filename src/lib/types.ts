import type { Spend } from './cost';
import type { Connection, FeedSettings, Settings } from './settings';

export interface Media {
  type: 'image' | 'video';
  /** Empty when X has not loaded it. */
  url: string;
  quoted: boolean;
  /** Base64 JPEG, added by the background. For a video, its preview frame. */
  jpeg?: string;
}

export interface Tweet {
  id: string;
  /** Handle without the @. */
  author: string;
  text: string;
  quoted: string;
  imageAlt: string;
  media?: Media[];
  /** X shows only the start of the text, with a "Show more" link. */
  cut?: boolean;
  /** On an opened tweet's page: the text of that tweet, as context for judging a reply. */
  replyTo?: string;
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
  /** It should not have been highlighted. Otherwise, it should not have been filtered. */
  highlight?: boolean;
}

export type Outcome = 'filtered' | 'highlighted' | 'shown';

export interface Stats {
  date: string;
  seen: number;
  filtered: number;
  highlighted: number;
  /** Model → what it used today. */
  spend: Record<string, Spend>;
}

export interface FeedState {
  settings: FeedSettings;
  /** Tweets marked Wrong after being filtered. */
  misfires: string[];
  /** Tweets marked Wrong after being highlighted. */
  wrongHighlights: string[];
}

/** What the popup can change. */
export type PopupChange =
  | Partial<Pick<Settings, 'enabled' | 'mode' | 'hidePromoted' | 'highlight'>>
  | { filterId: string; filterEnabled: boolean };

export type Message =
  | { type: 'state' }
  | { type: 'score'; tweets: Tweet[]; revision: string }
  | { type: 'seen'; tweets: Record<string, Outcome> }
  | { type: 'misfire'; misfire: Misfire }
  | { type: 'test'; connection: Connection }
  | { type: 'change'; change: PopupChange };

export interface ScoreResponse {
  /** Tweet id → scores. Tweets the model skipped are missing. */
  scores: Record<string, Scores>;
  error?: string;
  retryable?: boolean;
}
