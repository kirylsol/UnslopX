import { browser } from 'wxt/browser';
import { CHROME_MODEL_OPTIONS, chromeModel } from '@/lib/backends';
import { $, h, toggle } from '@/lib/dom';
import { endpoint, endpointPermission } from '@/lib/endpoint';
import {
  DEFAULT_SETTINGS,
  setupProblem,
  type Connection,
  getSettings,
  normalizeHandle,
  updateSettings,
  type Filter,
  type Settings,
  type Strictness,
} from '@/lib/settings';
import type { Message, Misfire, ScoreResponse } from '@/lib/types';

let s: Settings = await getSettings();

let saving: Promise<void> = Promise.resolve();

/** Saves run in order, so quick edits can't overwrite each other. */
function save(patch: (s: Settings) => Partial<Settings>): Promise<void> {
  saving = saving.then(async () => {
    s = await updateSettings(patch(await getSettings()));
  });
  return saving;
}

// --- Model ----------------------------------------------------------------

let selected = s.backend;
const input = (id: string) => $<HTMLInputElement>(id);
const form = $<HTMLFieldSetElement>('connection');
const result = $('test-result');

function loadConnection() {
  for (const provider of ['anthropic', 'jev', 'openai'] as const) {
    input(`${provider}-model`).value = s[provider].model;
    input(`${provider}-key`).value = s[provider].apiKey;
  }
  input('openai-url').value = s.openai.baseUrl;
  // Old installations didn't bind keys to origins. Never reuse an unverified key.
  if (setupProblem({ ...s, backend: 'openai' })) input('openai-key').value = '';
  const active =
    s.backend === 'chrome'
      ? 'On-device'
      : s.backend === 'openai'
        ? `${s.openai.model} at ${s.openai.baseUrl}`
        : s[s.backend].model;
  $('active-model').textContent = setupProblem(s) ? 'No model connected.' : `Current model — ${active}`;
}

function showBackend() {
  for (const el of document.querySelectorAll<HTMLElement>('[data-backend]'))
    el.hidden = el.dataset.backend !== selected;
  $('forget').hidden = selected === 'chrome';
  result.textContent = '';
  if (selected === 'chrome') void showChromeStatus();
}

for (const radio of document.querySelectorAll<HTMLInputElement>('[name="backend"]')) {
  radio.checked = radio.value === selected;
  radio.onchange = () => {
    selected = radio.value as Settings['backend'];
    showBackend();
  };
}

const currentOrigin = () => {
  try {
    return endpoint(input('openai-url').value.trim()).origin;
  } catch {
    return undefined;
  }
};

$('ollama-origin').textContent = `OLLAMA_ORIGINS=chrome-extension://${browser.runtime.id}`;
loadConnection();
let keyOrigin = currentOrigin();
input('openai-key').oninput = () => {
  keyOrigin = currentOrigin();
};
function checkOrigin() {
  const origin = currentOrigin();
  if (!origin || origin !== keyOrigin) input('openai-key').value = '';
  keyOrigin = origin;
}
input('openai-url').oninput = checkOrigin;
input('openai-url').onchange = checkOrigin;
form.oninput = () => {
  result.textContent = '';
};

function draft(): Connection {
  if (selected === 'chrome') return { backend: 'chrome' };
  if (selected === 'openai') checkOrigin();
  const apiKey = input(`${selected}-key`).value.trim();
  const model = input(`${selected}-model`).value.trim();
  if (selected === 'anthropic') return { backend: 'anthropic', anthropic: { apiKey, model } };
  if (selected === 'jev') return { backend: 'jev', jev: { apiKey, model } };
  const url = endpoint(input('openai-url').value.trim());
  return { backend: 'openai', openai: { baseUrl: url.href, apiKey, model, confirmedOrigin: url.origin } };
}

$('test').onclick = async () => {
  result.className = 'muted';
  result.textContent = 'Testing…';
  form.disabled = true;
  try {
    const connection = draft();
    const problem = setupProblem({ ...s, ...connection });
    if (problem) throw new Error(problem);
    // Request access directly from the click, before waiting for any background work.
    if (connection.backend === 'openai') {
      const { hostname } = endpoint(connection.openai.baseUrl);
      const granted = await browser.permissions.request(endpointPermission(connection.openai.baseUrl));
      if (!granted) throw new Error(`Unslop needs access to ${hostname} to score tweets there.`);
    }
    await saving;
    const reply: ScoreResponse = await browser.runtime.sendMessage({ type: 'test', connection } satisfies Message);
    if (reply.error) throw new Error(reply.error);
    if (!reply.scores.test) throw new Error('The model did not score the test tweet.');
    await save(() => ({ ...connection, connectionId: crypto.randomUUID() }));
    loadConnection();
    keyOrigin = currentOrigin();
    const scores = Object.entries(reply.scores.test)
      .filter(([, n]) => n > 0)
      .map(([id, n]) => `${s.filters.find((f) => f.id === id)?.name ?? id} ${n.toFixed(2)}`);
    result.className = 'ok';
    result.textContent = `Connected. Sample score — ${scores.join(', ') || 'no match'}`;
  } catch (e) {
    result.className = 'error';
    result.textContent = e instanceof Error ? e.message : String(e);
  } finally {
    form.disabled = false;
  }
};

$('forget').onclick = async () => {
  if (selected === 'chrome' || !confirm('Remove this provider’s saved key and model settings?')) return;
  const provider = selected;
  await save(() => ({ [provider]: DEFAULT_SETTINGS[provider] }));
  loadConnection();
  keyOrigin = currentOrigin();
  result.className = 'muted';
  result.textContent = 'Saved connection removed.';
};

async function showChromeStatus() {
  const state = (await chromeModel()?.availability(CHROME_MODEL_OPTIONS)) ?? 'unavailable';
  $('chrome-status').textContent = {
    available: 'The model is ready.',
    downloadable: 'The model is not downloaded yet.',
    downloading: 'Chrome is downloading the model.',
    unavailable: 'Not available on this computer.',
  }[state];
  $('chrome-download').hidden = state === 'available' || state === 'unavailable';
}

$('chrome-download').onclick = async () => {
  $('chrome-download').hidden = true;
  try {
    const session = await chromeModel()!.create({
      ...CHROME_MODEL_OPTIONS,
      monitor(m: EventTarget) {
        m.addEventListener('downloadprogress', (e) => {
          $('chrome-status').textContent = `Downloading: ${Math.round((e as ProgressEvent).loaded * 100)}%`;
        });
      },
    });
    session.destroy();
    await showChromeStatus();
  } catch (e) {
    $('chrome-status').textContent = `Download failed: ${e instanceof Error ? e.message : e}`;
    $('chrome-download').hidden = false;
  }
};

// --- Filters --------------------------------------------------------------

const saveFilter = (id: string, patch: Partial<Filter>) =>
  save((s) => ({ filters: s.filters.map((f) => (f.id === id ? { ...f, ...patch } : f)) }));

function filterEditor(f: Filter): HTMLElement {
  const enabled = h('input', { type: 'checkbox', className: 'switch', checked: f.enabled, ariaLabel: 'Filter on' });
  enabled.onchange = () => void saveFilter(f.id, { enabled: enabled.checked });

  const name = h('input', { value: f.name, ariaLabel: 'Filter name' });
  name.onchange = () => void saveFilter(f.id, { name: name.value.trim() || 'Untitled' });

  const strictness = h(
    'select',
    { ariaLabel: 'Strictness' },
    ...(['low', 'medium', 'high'] as const).map((v) =>
      h('option', { value: v, selected: v === f.strictness }, v[0]!.toUpperCase() + v.slice(1)),
    ),
  );
  strictness.onchange = () => void saveFilter(f.id, { strictness: strictness.value as Strictness });

  const description = h('textarea', {
    value: f.description,
    ariaLabel: 'Description',
    placeholder: 'Example: Tweets that are vague hype about AI with no concrete detail.',
  });
  description.onchange = () => void saveFilter(f.id, { description: description.value });

  const remove = h('button', { type: 'button', className: 'link' }, 'Delete');
  remove.onclick = async () => {
    if (!confirm(`Delete the “${f.name}” filter?`)) return;
    await save((s) => ({ filters: s.filters.filter((x) => x.id !== f.id) }));
    renderFilters();
  };

  return h(
    'div',
    { className: 'filter' },
    h('div', { className: 'filter-head' }, enabled, name, strictness, remove),
    description,
  );
}

const renderFilters = () => $('filters').replaceChildren(...s.filters.map(filterEditor));

$('add-filter').onclick = async () => {
  const id = `custom_${Date.now().toString(36)}`;
  await save((s) => ({
    filters: [...s.filters, { id, name: 'New filter', description: '', enabled: true, strictness: 'medium' }],
  }));
  renderFilters();
  $('filters').querySelector<HTMLInputElement>('.filter:last-child input:not(.switch)')?.select();
};

// --- Display and allowlist ------------------------------------------------

$('display').append(
  toggle('Filter promoted tweets', s.hidePromoted, (hidePromoted) => void save(() => ({ hidePromoted }))),
  toggle(
    'In Hide mode, leave a thin bar in place of each tweet',
    s.showBar,
    (showBar) => void save(() => ({ showBar })),
  ),
);

const allowlist = $<HTMLTextAreaElement>('allowlist');
allowlist.value = s.allowlist.map((handle) => `@${handle}`).join('\n');
allowlist.onchange = () =>
  void save(() => ({
    allowlist: [
      ...new Set(
        allowlist.value
          .split(/[\s,]+/)
          .map(normalizeHandle)
          .filter(Boolean),
      ),
    ],
  }));

// --- Misfires -------------------------------------------------------------

async function getMisfires(): Promise<Misfire[]> {
  const { misfires = [] } = (await browser.storage.local.get('misfires')) as { misfires?: Misfire[] };
  return misfires;
}

async function renderMisfires() {
  const misfires = await getMisfires();
  $('misfires').replaceChildren(
    ...(misfires.length
      ? misfires.map((m) =>
          h(
            'li',
            {},
            h(
              'div',
              { className: 'muted' },
              `${m.filter}${m.score === null ? '' : ` · ${m.score.toFixed(2)}`} · `,
              h('a', { href: `https://x.com/i/status/${m.id}`, target: '_blank' }, `@${m.author}`),
            ),
            m.text,
          ),
        )
      : [h('li', { className: 'muted' }, 'None yet.')]),
  );
  $<HTMLButtonElement>('export-misfires').disabled = $<HTMLButtonElement>('clear-misfires').disabled = !misfires.length;
}

$('export-misfires').onclick = async () => {
  const blob = new Blob([JSON.stringify(await getMisfires(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  h('a', { href: url, download: 'unslop-wrong-calls.json' }).click();
  URL.revokeObjectURL(url);
};
$('clear-misfires').onclick = async () => {
  if (confirm('Clear the list? These tweets can be filtered again.')) await browser.storage.local.remove('misfires');
};

browser.storage.local.onChanged.addListener((changes) => {
  if (changes.misfires) void renderMisfires();
});

showBackend();
renderFilters();
void renderMisfires();
