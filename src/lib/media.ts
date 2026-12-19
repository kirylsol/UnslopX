import type { Tweet } from './types';

const MEDIA_PATH = /^\/(media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//;

/** A medium-size URL of a photo or video preview on X's image server. Null for avatars and anything else. */
export function mediaUrl(value: string | null | undefined): string | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.host !== 'pbs.twimg.com' || !MEDIA_PATH.test(url.pathname)) return null;
  const sized = url.searchParams.has('format');
  return `https://pbs.twimg.com${url.pathname}${sized ? '?format=jpg&name=medium' : ''}`;
}

/** Jev accepts 280 to 1568 pixels a side. The upper limit also keeps the cost down. */
const MIN_SIDE = 280;
const MAX_SIDE = 1000;

/** Downloads an image and returns it as a plain JPEG in base64, which every provider accepts. */
async function loadJpeg(value: string): Promise<string> {
  const url = mediaUrl(value);
  if (!url) throw new Error('Not a tweet image.');
  const res = await fetch(url, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`${res.status} from the image server`);
  const bitmap = await createImageBitmap(await res.blob());
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(Math.max(MIN_SIDE, width), Math.max(MIN_SIDE, height));
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
  bitmap.close();
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

/** Adds the image data. An image that can't be loaded is left out, and the model is told it is missing. */
export const attachImages = (tweets: Tweet[]): Promise<Tweet[]> =>
  Promise.all(
    tweets.map(async (tweet) => ({
      ...tweet,
      media: await Promise.all(
        (tweet.media ?? []).map(async (m) => ({ ...m, jpeg: await loadJpeg(m.url).catch(() => undefined) })),
      ),
    })),
  );

export const withoutImages = (tweets: Tweet[]): Tweet[] =>
  tweets.map((tweet) => ({ ...tweet, media: tweet.media?.map(({ jpeg: _, ...m }) => m) }));

export const hasImages = (tweets: Tweet[]): boolean => tweets.some((t) => t.media?.some((m) => m.jpeg));
