/**
 * End-to-end smoke test: loads the built extension in a temporary Chrome profile, serves
 * tests/fixtures as https://x.com, and scores tweets with a fake model server.
 * Needs Google Chrome. Set HEADFUL=1 to watch, SHOTS=dir to save screenshots.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import puppeteer from 'puppeteer-core';

const fixture = readFileSync('tests/fixtures/home.html', 'utf8');
const thread = readFileSync('tests/fixtures/thread.html', 'utf8');

// --- Fake OpenAI-compatible server ---
const requests = [];
let failing = false;
let empty = false;
const attempts = [];
let delay = 0;
const handle = async (req, res) => {
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
  if (req.method === 'OPTIONS') return res.writeHead(204, headers).end();
  attempts.push({ host: req.headers.host, auth: req.headers.authorization });
  let body = '';
  for await (const chunk of req) body += chunk;
  await new Promise((r) => setTimeout(r, delay));
  if (failing) return res.writeHead(500, headers).end('model crashed');
  const { messages } = JSON.parse(body);
  const { content } = messages[1];
  const parts = typeof content === 'string' ? [{ text: content }] : content;
  const tweets = JSON.parse(parts[0].text);
  const images = parts.flatMap((p) => (p.image_url ? [p.image_url.url] : []));
  requests.push({ system: messages[0].content, tweets, images });
  const scoreOf = (text) => ({
    ...(/Agree\?/.test(text) && { slop: 0.91 }),
    ...(/doomed/.test(text) && { doom: 0.7 }),
    ...(/write-up|wrong unit/.test(text) && { h_learn: 0.92 }),
  });
  // Like a real model, score only what the prompt asks for.
  const asked = ([id]) => messages[0].content.includes(`"${id}" (`);
  const scores = Object.fromEntries(
    tweets.map((t) => [t.id, Object.fromEntries(Object.entries(scoreOf(t.text)).filter(asked))]),
  );
  res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
  const usage = { total_tokens: 1000, cost: 0.25 };
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(empty ? {} : scores) } }], usage }));
};
const server = createServer(handle);
const other = createServer(handle);
await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
const secondUrl = `http://127.0.0.1:${other.address().port}/v1`;
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

// --- Browser ---
const browser = await puppeteer.launch({
  channel: 'chrome',
  headless: !process.env.HEADFUL,
  pipe: true,
  enableExtensions: [path.resolve(process.env.EXTENSION_DIR ?? '.output/chrome-mv3')],
});

async function step(name, fn) {
  await fn();
  console.log(`✓ ${name}`);
}

try {
  const target = await browser.waitForTarget((t) => t.type() === 'service_worker');
  const worker = await target.worker();
  const extension = `chrome-extension://${new URL(target.url()).host}`;

  // Simulate Chrome's optional host permission in this headless profile.
  const allowLocalServer = (granted) =>
    worker.evaluate((granted) => {
      chrome.permissions.contains = async ({ origins }) => granted && origins[0] === 'http://127.0.0.1/*';
    }, granted);
  await allowLocalServer(true);

  // Invented images in place of X's image server. One of them is missing.
  await worker.evaluate(() => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (!String(url).startsWith('https://pbs.twimg.com/')) return realFetch(url, init);
      if (String(url).includes('second')) return new Response(null, { status: 404 });
      const canvas = new OffscreenCanvas(2000, 100);
      canvas.getContext('2d').fillRect(0, 0, 2000, 100);
      return new Response(await canvas.convertToBlob({ type: 'image/png' }));
    };
  });

  const setSettings = (patch) =>
    worker.evaluate(async (patch) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, ...patch } });
    }, patch);
  const getStore = (key) => worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key], key);
  const shot = async (page, name) => {
    if (!process.env.SHOTS) return;
    const file = path.join(process.env.SHOTS, name + '.png');
    if (['dim', 'hide', 'highlight'].includes(name)) {
      await page.bringToFront();
      const clip = await page.$eval('main', (el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x, y, width, height };
      });
      await page.screenshot({ path: file, clip });
    } else await page.screenshot({ path: file, fullPage: true });
  };

  async function openX(pathname = '/home') {
    const page = await browser.newPage();
    await page.setViewport({ width: 800, height: 960, deviceScaleFactor: 2 });
    await page.setRequestInterception(true);
    page.on('request', (r) =>
      r.url().startsWith('https://pbs.twimg.com/') ? r.respond({ status: 404 }) : r.url().startsWith('https://x.com/') ? r.respond({ contentType: 'text/html', body: r.url().includes('/status/') ? thread : fixture }) : r.continue(),
    );
    await page.goto(`https://x.com${pathname}`);
    return page;
  }
  async function openOptions() {
    const options = await browser.newPage();
    await options.goto(`${extension}/options.html`);
    await options.waitForSelector('.filter'); // Drawn last, so the page is ready.
    return options;
  }
  const looks = (page) =>
    page.$$eval('.post', (els) => Object.fromEntries(els.map((el) => [el.id, el.dataset.unslop ?? ''])));
  async function expectLooks(page, expected) {
    const want = { 'classic-quote': '', 'new-quote': '', ...expected };
    const deadline = Date.now() + 5000;
    for (;;) {
      const got = await looks(page);
      try {
        return assert.deepEqual(got, want);
      } catch (e) {
        if (Date.now() > deadline) throw e;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  }
  const until = async (check) => {
    for (let i = 0; i < 100 && !(await check()); i++) await new Promise((r) => setTimeout(r, 50));
    assert(await check());
  };

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let page;
  await step('without a model set up, only promoted tweets are filtered', async () => {
    page = await openX();
    await expectLooks(page, { 'classic-bait': '', 'classic-ad': 'dim', 'new-doom': '', 'new-ad': 'dim' });
    assert.equal(requests.length, 0);
  });

  const ads = (look) => ({ 'classic-ad': look, 'new-ad': look });
  await step('dims tweets the model scores above the threshold, in one batch', async () => {
    await setSettings({
      backend: 'openai',
      openai: { baseUrl, apiKey: 'dummy-A', model: 'fake', confirmedOrigin: new URL(baseUrl).origin },
    });
    await expectLooks(page, { 'classic-bait': 'dim', 'new-doom': 'dim', ...ads('dim') });
    assert.equal(requests.length, 1);
    assert.deepEqual(
      requests[0].tweets.map((t) => t.author),
      ['@growthguru', '@alice', '@worried', '@carol'],
    );
    assert.equal(await page.$eval('#classic-bait .unslop-badge button', (b) => b.textContent), 'Slop · 0.91');
    await shot(page, 'dim');
  });

  await step('the model sees images in quoted tweets, resized, and knows about one that failed to load', async () => {
    const [{ tweets, images }] = requests;
    assert.deepEqual(tweets[1].media, ['image in the quoted tweet: image 2a', 'image in the quoted tweet: not shown']);
    assert.deepEqual(tweets[3].media, ['image in the quoted tweet: image 4a']);
    assert.equal(images.length, 2);
    const size = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }, images[0]);
    assert.deepEqual(size, [1000, 280]); // From 2000 × 100, scaled down and padded to the minimum height.
  });

  await step('strictness applies without calling the model again', async () => {
    const strictness = (value) =>
      worker.evaluate(async (value) => {
        const { settings } = await chrome.storage.local.get('settings');
        settings.filters = settings.filters?.map((f) => ({ ...f, strictness: value }));
        await chrome.storage.local.set({ settings });
      }, value);
    const options = await openOptions();
    await options.select('.filter:nth-child(2) select', 'low'); // Doom: 0.7 is now under 0.8
    await expectLooks(page, { 'classic-bait': 'dim', 'new-doom': '', ...ads('dim') });
    await strictness('medium');
    await expectLooks(page, { 'classic-bait': 'dim', 'new-doom': 'dim', ...ads('dim') });
    assert.equal(requests.length, 1);
    await options.close();
  });

  await step('clicking a dimmed tweet reveals it instead of opening it', async () => {
    await page.bringToFront();
    await page.click('#classic-bait time');
    await expectLooks(page, { 'classic-bait': 'shown', 'new-doom': 'dim', ...ads('dim') });
    assert.equal(page.url(), 'https://x.com/home');
    await page.click('#classic-bait .unslop-badge button');
    await expectLooks(page, { 'classic-bait': 'dim', 'new-doom': 'dim', ...ads('dim') });
  });

  await step('a reload uses the cache', async () => {
    await page.reload();
    await expectLooks(page, { 'classic-bait': 'dim', 'new-doom': 'dim', ...ads('dim') });
    assert.equal(requests.length, 1);
  });

  await step('Hide mode shows a bar, or nothing', async () => {
    await setSettings({ mode: 'hide' });
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': 'bar', ...ads('bar') });
    assert.equal(await page.$eval('#new-doom .unslop-badge button', (b) => b.textContent), 'Hidden: Doom');
    await shot(page, 'hide');
    await setSettings({ showBar: false });
    await expectLooks(page, { 'classic-bait': 'gone', 'new-doom': 'gone', ...ads('gone') });
    await setSettings({ showBar: true });
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': 'bar', ...ads('bar') });
  });

  await step('an ad without a status ID can be revealed, hidden again and allowlisted', async () => {
    const toggle = '#classic-ad .unslop-badge button';
    await page.click(toggle);
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': 'bar', ...ads('bar'), 'classic-ad': 'shown' });
    await page.click(toggle);
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': 'bar', ...ads('bar') });
    await setSettings({ allowlist: ['somebrand'] });
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': 'bar', ...ads('bar'), 'classic-ad': '' });
    await setSettings({ allowlist: [] });
  });

  await step('"Wrong" restores the tweet and logs it', async () => {
    await page.click('#new-doom .unslop-badge button:last-child');
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': '', ...ads('bar') });
    await until(async () => (await getStore('misfires'))?.length === 1);
    const [m] = await getStore('misfires');
    assert.deepEqual([m.id, m.author, m.filter, m.score], ['2001', 'worried', 'Doom', 0.7]);
  });

  await step('allowlisted accounts are never filtered', async () => {
    await setSettings({ allowlist: ['growthguru'] });
    await expectLooks(page, { 'classic-bait': '', 'new-doom': '', ...ads('bar') });
    await setSettings({ allowlist: [] });
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': '', ...ads('bar') });
  });

  await step('editing a filter re-scores, and tweets are blurred only while waiting in Hide mode', async () => {
    const options = await openOptions();
    await options.click('#add-filter');
    await options.waitForSelector('.filter:nth-child(5)');
    await options.type('.filter:nth-child(5) textarea', 'Tweets about recipes');
    delay = 1000;
    await options.click('h1'); // Leave the field to save it.
    await page.bringToFront();
    await expectLooks(page, {
      'classic-bait': 'blur',
      'classic-quote': 'blur',
      'new-quote': 'blur',
      'new-doom': '',
      ...ads('bar'),
    });
    await until(() => requests.length === 2);
    delay = 0;
    assert.match(requests[1].system, /Tweets about recipes/);
    await shot(options, 'options');
    await options.close();
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': '', ...ads('bar') });
  });

  await step('handles an element that X reuses for another tweet', async () => {
    await page.bringToFront();
    await page.$eval('#new-quote', (el) => {
      el.dataset.href = '/carol/status/2999';
      el.querySelector('[id$="-text"]').textContent = 'New tweet, who dis. Agree?';
    });
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': '', 'new-quote': 'bar', ...ads('bar') });
  });

  await step('a failing model leaves tweets visible and shows the error in the popup', async () => {
    failing = true;
    await page.$eval('#new-quote', (el) => (el.dataset.href = '/carol/status/3000'));
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': '', ...ads('bar') });
    const popup = await browser.newPage();
    await popup.setViewport({ width: 280, height: 360 });
    await popup.goto(`${extension}/popup.html`);
    await popup.waitForSelector('#problem:not([hidden])');
    assert.match(await popup.$eval('#problem', (p) => p.textContent), /500 from 127\.0\.0\.1/);
    failing = false;
    await shot(popup, 'popup');
    // 7 tweets: five in the fixture have an id, plus the two swapped in above.
    await until(async () => (await popup.$eval('#stats', (p) => p.textContent)) === 'Filtered 3 of 7 today');
    // Every answered request so far, at the cost the fake server reports.
    const cost = `fake: about $${(requests.length * 0.25).toFixed(2)} today`;
    await until(async () => (await popup.$eval('#cost', (el) => el.textContent)) === cost);
    await popup.click('#master input');
    await popup.close();
  });

  await step('switching Unslop off restores the feed', async () => {
    await expectLooks(page, { 'classic-bait': '', 'new-doom': '', ...ads('') });
    assert.equal(await page.$$eval('.unslop-badge', (b) => b.length), 0);
    await setSettings({ enabled: true });
  });

  await step('does nothing on other pages, such as profiles', async () => {
    const profile = await openX('/growthguru');
    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual(Object.values(await looks(profile)).filter(Boolean), []);
  });

  await step('filtered tweets stay filtered behind the composer, which changes the URL', async () => {
    const go = (url) => page.evaluate((url) => history.pushState({}, '', url), url);
    const filtered = { 'classic-bait': 'bar', 'new-doom': '', ...ads('bar') };
    await page.bringToFront();
    await expectLooks(page, filtered);
    await go('/compose/post');
    await pause(600);
    await expectLooks(page, filtered);
    // An element reused for another tweet must not stay filtered outside the home feed.
    const reuse = (id) => page.$eval('#new-ad', (el, id) => (el.dataset.href = `/otherbrand/status/${id}`), id);
    await reuse(2999);
    await expectLooks(page, { ...filtered, 'new-ad': '' });
    await reuse(2003);
    await go('/home');
    await expectLooks(page, filtered);
  });

  await step('on an opened tweet, filters replies but not the tweet, its parent or its author', async () => {
    const before = requests.length;
    const tab = await openX('/alice/status/4002');
    const expected = {
      parent: '', opened: '', 'own-reply': '', 'bait-reply': 'bar', 'good-reply': '', 'reply-ad': 'bar',
    };
    await until(async () => isDeepStrictEqual(await looks(tab), expected));
    assert.equal(requests.length, before + 1);
    assert.deepEqual(
      requests.at(-1).tweets.map((t) => [t.author, t.replyTo]),
      [['@growthguru', 'Huge news. Agree?'], ['@carol', 'Huge news. Agree?']],
    );

    // X removes the opened tweet when you scroll down, and adds more replies.
    await tab.evaluate(() => {
      document.getElementById('opened').remove();
      const more = document.getElementById('good-reply').cloneNode(true);
      more.id = 'late-reply';
      more.querySelector('time').closest('a').href = '/dave/status/4006';
      more.querySelector('[data-testid="tweetText"]').textContent = 'Wow. Agree?';
      document.querySelector('main').append(more);
    });
    const { opened: _, ...rest } = expected;
    await until(async () => isDeepStrictEqual(await looks(tab), { ...rest, 'late-reply': 'bar' }));
    await tab.close();
  });

  await step('highlights the best tweets while hiding slop, with one request for both', async () => {
    // The "Always show" list protects tweets from being hidden. It must not stop a highlight.
    await setSettings({ allowlist: ['alice'] });
    // This one matches a filter and a highlight. The highlight wins.
    await page.$eval('#new-quote', (el) => {
      el.dataset.href = '/carol/status/3090';
      el.querySelector('[id$="-text"]').textContent = 'A write-up on roasting tomatoes. Agree?';
    });
    const before = requests.length;
    const popup = await browser.newPage();
    await popup.setViewport({ width: 280, height: 440 });
    await popup.goto(`${extension}/popup.html`);
    await popup.waitForSelector('#highlight input');
    assert.equal(await popup.$eval('#highlights', (el) => el.hidden), true);
    await popup.click('#highlight input');
    await popup.waitForSelector('#highlights:not([hidden])');
    await page.bringToFront();
    const both = {
      'classic-bait': 'bar', 'classic-quote': 'highlight', 'new-doom': '', 'new-quote': 'highlight', ...ads('bar'),
    };
    await expectLooks(page, both);
    const combined = requests.slice(before).filter((r) => /h_learn/.test(r.system));
    assert.equal(combined.length, 1);
    assert.match(combined[0].system, /"slop"/);
    assert.equal(await page.$eval('#classic-quote .unslop-badge span', (el) => el.textContent), 'Learn something new · 0.92');
    await shot(page, 'highlight');
    await popup.bringToFront();
    await until(async () => /^Filtered \d+ · Highlighted 2 of \d+ today$/.test(await popup.$eval('#stats', (el) => el.textContent)));
    await shot(popup, 'popup-highlight');

    const tab = await openX('/alice/status/4002');
    await until(async () =>
      isDeepStrictEqual(await looks(tab), {
        parent: '', opened: '', 'own-reply': '', 'bait-reply': 'bar', 'good-reply': 'highlight', 'reply-ad': 'bar',
      }),
    );
    await tab.close();

    // "Wrong" takes back only the highlight, so the filter applies again.
    await page.bringToFront();
    await page.click('#new-quote .unslop-badge button');
    await expectLooks(page, { ...both, 'new-quote': 'bar' });
    await until(async () => (await getStore('misfires'))[0].highlight === true);

    // Highlights only.
    await popup.bringToFront();
    await popup.click('[name="mode"][value="off"]');
    await popup.waitForSelector('#filters[hidden]');
    await page.bringToFront();
    await expectLooks(page, { 'classic-bait': '', 'classic-quote': 'highlight', 'new-doom': '', ...ads('') });

    await popup.bringToFront();
    await popup.click('[name="mode"][value="hide"]');
    await popup.click('#highlight input');
    await popup.waitForSelector('#highlights[hidden]');
    await popup.close();
    await setSettings({ allowlist: [] });
    await page.bringToFront();
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': '', 'new-quote': 'bar', ...ads('bar') });
  });

  await step('waits for a photo that X adds after the tweet, and can leave images out', async () => {
    await page.bringToFront();
    await pause(600);
    const swap = (id, photo) =>
      page.$eval(
        '#classic-quote',
        async (el, id, photo) => {
          el.querySelector('.quote').remove();
          el.querySelector('time').closest('a').href = `/alice/status/${id}`;
          el.insertAdjacentHTML('beforeend', '<div class="quote"><div data-testid="tweetPhoto"></div></div>');
          await new Promise((r) => setTimeout(r, 700));
          el.querySelector('[data-testid="tweetPhoto"]').innerHTML = `<img src="${photo}">`;
        },
        id,
        photo,
      );
    const photo = 'https://pbs.twimg.com/media/late?format=jpg&name=small';
    const original = await page.$eval('#classic-quote', (el) => el.innerHTML);
    let before = requests.length;
    await swap(3500, photo);
    await until(() => requests.length > before);
    assert.deepEqual(requests.at(-1).tweets[0].media, ['image: image 1a']);
    assert.equal(requests.at(-1).images.length, 1);

    await setSettings({ images: false });
    await until(() => requests.length > before + 1); // Scored again without images.
    await pause(600);
    assert(requests.slice(before + 1).every((r) => r.images.length === 0));
    assert(requests.at(-1).tweets.some((t) => t.media?.[0] === 'image: not shown'));
    await setSettings({ images: true });
    await page.$eval('#classic-quote', (el, html) => (el.innerHTML = html), original);
    await pause(600);
  });

  await step('scores are used even when the cache cannot be read or written', async () => {
    await worker.evaluate(() => {
      const { get, put } = IDBObjectStore.prototype;
      globalThis.restoreCache = () => void Object.assign(IDBObjectStore.prototype, { get, put });
      IDBObjectStore.prototype.get = IDBObjectStore.prototype.put = () => {
        throw new DOMException('disk full', 'QuotaExceededError');
      };
    });
    await page.$eval('#new-quote', (el) => (el.dataset.href = '/carol/status/3100'));
    await page.bringToFront();
    await expectLooks(page, { 'classic-bait': 'bar', 'new-doom': '', 'new-quote': 'bar', ...ads('bar') });
    await worker.evaluate(() => globalThis.restoreCache());
  });

  await step('a tab recovers when its first settings request fails', async () => {
    await worker.evaluate(() => {
      const { local } = chrome.storage;
      const get = local.get;
      local.get = function (key) {
        if (key !== 'misfires') return get.call(local, key);
        local.get = get;
        globalThis.failedOnce = true;
        return Promise.reject(new Error('temporary failure'));
      };
    });
    const tab = await openX();
    await expectLooks(tab, { 'classic-bait': 'bar', 'new-doom': '', ...ads('bar') });
    assert(await worker.evaluate(() => globalThis.failedOnce));
    await tab.close();
  });

  await step('quick changes do not overwrite each other, and a failed save does not block the next', async () => {
    const enabled = async () => (await getStore('settings')).filters.map((f) => f.enabled);
    const before = await enabled();
    const popup = await browser.newPage();
    await popup.goto(`${extension}/popup.html`);
    await popup.waitForSelector('#filters input');
    const toggleAll = () =>
      popup.$$eval('#filters input', (els, n) => els.slice(0, n).forEach((el) => el.click()), before.length);
    await toggleAll();
    await until(async () => (await enabled()).every((on, i) => on !== before[i]));
    await toggleAll();
    await until(async () => (await enabled()).every((on, i) => on === before[i]));
    await popup.close();

    const tab = await openOptions();
    const misfire = (id) => ({ id, author: 'a', text: '', filter: 'Slop', score: 1, at: '' });
    await tab.evaluate(
      (list) => Promise.all(list.map((misfire) => chrome.runtime.sendMessage({ type: 'misfire', misfire }))),
      [misfire('9001'), misfire('9002')],
    );
    await tab.click('#add-highlight');
    await tab.waitForSelector('#highlights .filter:nth-child(3)');
    const { filters, highlights } = await getStore('settings');
    assert.deepEqual([filters.length, highlights.length], [before.length, 3]);
    const ids = (await getStore('misfires')).map((m) => m.id);
    assert(ids.includes('9001') && ids.includes('9002'));

    await tab.evaluate(() => {
      const { local } = chrome.storage;
      const set = local.set;
      local.set = () => {
        local.set = set;
        return Promise.reject(new Error('temporary failure'));
      };
    });
    await tab.click('.filter:nth-child(3) .switch');
    await tab.waitForSelector('#save-error:not([hidden])');
    await tab.click('.filter:nth-child(4) .switch');
    await until(async () => (await enabled())[3] === false);
    await tab.waitForSelector('#save-error[hidden]');
    assert.equal((await enabled())[2], true);
    await tab.click('.filter:nth-child(4) .switch');
    await until(async () => (await enabled())[3] === true);
    await tab.close();
  });

  const options = await openOptions();
  const state = () => options.evaluate(() => chrome.runtime.sendMessage({ type: 'state' }));
  await step('the feed receives no credentials, endpoint or filter descriptions', async () => {
    const feed = JSON.stringify(await state());
    assert.doesNotMatch(feed, /dummy-A|apiKey|description|baseUrl|127\.0\.0\.1/);
  });

  await step('disable cancels queued scoring and the worker rejects stale requests', async () => {
    await page.bringToFront();
    await pause(600);
    const before = attempts.length;
    const { settings } = await state();
    await page.$eval('#new-quote', (el) => {
      el.dataset.href = '/carol/status/3001';
    });
    await page.waitForSelector('#new-quote[data-unslop="blur"]');
    await setSettings({ enabled: false });
    await page.waitForSelector('#new-quote:not([data-unslop])');
    const reply = await options.evaluate(
      (revision) =>
        chrome.runtime.sendMessage({
          type: 'score',
          revision,
          tweets: [{ id: '3001', author: 'carol', text: 'test', quoted: '', imageAlt: '' }],
        }),
      settings.revision,
    );
    assert.deepEqual(reply.scores, {});
    await pause(500);
    assert.equal(attempts.length, before);
  });

  await step(
    'editing the endpoint clears the key, denied and failed tests leave the active connection intact',
    async () => {
      await options.bringToFront();
      const before = attempts.length;
      await options.$eval(
        '#openai-url',
        (el, url) => {
          el.value = url;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        },
        secondUrl,
      );
      assert.equal(await options.$eval('#openai-key', (el) => el.value), '');
      await setSettings({ enabled: true });
      await page.bringToFront();
      await until(() => attempts.length > before);
      assert.deepEqual(attempts.at(-1), { host: new URL(baseUrl).host, auth: 'Bearer dummy-A' });
      await options.bringToFront();
      // Mock only the native permission dialog. The local servers support CORS.
      await options.evaluate(() => {
        chrome.permissions.request = async () => false;
      });
      await options.click('#test');
      await options.waitForSelector('#test-result.error', { timeout: 5000 });
      assert.match(await options.$eval('#test-result', (el) => el.textContent), /needs access/);
      await options.evaluate(() => {
        chrome.permissions.request = async () => true;
      });
      failing = true;
      await options.click('#test');
      await until(async () => (await options.$eval('#test-result', (el) => el.textContent)).includes('500'));
      failing = false;
      assert.deepEqual(attempts.at(-1), { host: new URL(secondUrl).host, auth: undefined });
      assert.equal((await getStore('settings')).openai.baseUrl, baseUrl);
    },
  );

  await step('Connect and test commits the new key and recomputes cached scores at a new endpoint', async () => {
    await options.type('#openai-key', 'dummy-B');
    const before = requests.length;
    await options.click('#test');
    await options.waitForSelector('#test-result.ok', { timeout: 5000 });
    await page.bringToFront();
    await until(() => requests.length >= before + 2);
    assert.equal((await getStore('settings')).openai.baseUrl, secondUrl);
    assert.equal(requests[before].tweets.length, 1);
    assert.equal(requests[before + 1].tweets.length, 3);
    for (const req of attempts.slice(-2))
      assert.deepEqual(req, { host: new URL(secondUrl).host, auth: 'Bearer dummy-B' });
  });

  await step('a model returning no scores reports an error and leaves tweets visible', async () => {
    empty = true;
    await page.$eval('#new-quote', (el) => {
      el.dataset.href = '/carol/status/3002';
    });
    await until(async () => (await getStore('lastError'))?.includes('no scores'));
    await page.waitForSelector('#new-quote:not([data-unslop])');
    empty = false;
  });

  await step('revoking site access stops feed requests even if the endpoint allows CORS', async () => {
    const before = attempts.length;
    await allowLocalServer(false);
    await page.$eval('#new-quote', (el) => {
      el.dataset.href = '/carol/status/3003';
    });
    await until(async () => (await getStore('lastError'))?.includes('Site access removed'));
    assert.equal(attempts.length, before);
  });

  await step('forgetting the connection removes the key and stops model scoring', async () => {
    await options.bringToFront();
    await options.evaluate(() => {
      chrome.permissions.remove = async ({ origins }) => {
        globalThis.removedSite = origins[0];
        return true;
      };
    });
    options.once('dialog', (d) => d.accept());
    await options.click('#forget');
    await until(async () => !(await getStore('settings')).openai.apiKey);
    assert.equal((await state()).settings.ready, false);
    await until(() => options.evaluate(() => globalThis.removedSite === 'http://127.0.0.1/*'));
  });

  console.log('\nAll good.');
} finally {
  await browser.close();
  server.close();
  other.close();
}
