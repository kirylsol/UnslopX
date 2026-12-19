/**
 * End-to-end smoke test: loads the built extension in a temporary Chrome profile, serves
 * tests/fixtures/home.html as https://x.com/home, and scores tweets with a fake model server.
 * Needs Google Chrome. Set HEADFUL=1 to watch, SHOTS=dir to save screenshots.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const fixture = readFileSync('tests/fixtures/home.html', 'utf8');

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
  const tweets = JSON.parse(messages[1].content);
  requests.push({ system: messages[0].content, tweets });
  const scores = Object.fromEntries(
    tweets.map((t) => [t.id, /Agree\?/.test(t.text) ? { slop: 0.91 } : /doomed/.test(t.text) ? { doom: 0.7 } : {}]),
  );
  res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(empty ? {} : scores) } }] }));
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

  const setSettings = (patch) =>
    worker.evaluate(async (patch) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, ...patch } });
    }, patch);
  const getStore = (key) => worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key], key);
  const shot = async (page, name) => {
    if (!process.env.SHOTS) return;
    const file = path.join(process.env.SHOTS, name + '.png');
    if (name === 'dim' || name === 'hide') {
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
      r.url().startsWith('https://x.com/') ? r.respond({ contentType: 'text/html', body: fixture }) : r.continue(),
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
    await popup.click('#master input');
    await popup.close();
  });

  await step('switching Unslop off restores the feed', async () => {
    await expectLooks(page, { 'classic-bait': '', 'new-doom': '', ...ads('') });
    assert.equal(await page.$$eval('.unslop-badge', (b) => b.length), 0);
    await setSettings({ enabled: true });
  });

  await step('does nothing outside the home feed', async () => {
    const profile = await openX('/growthguru');
    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual(Object.values(await looks(profile)).filter(Boolean), []);
  });

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
    options.once('dialog', (d) => d.accept());
    await options.click('#forget');
    await until(async () => !(await getStore('settings')).openai.apiKey);
    assert.equal((await state()).settings.ready, false);
  });

  console.log('\nAll good.');
} finally {
  await browser.close();
  server.close();
  other.close();
}
