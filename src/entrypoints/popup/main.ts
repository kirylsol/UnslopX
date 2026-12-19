import { browser } from 'wxt/browser';
import { spendText } from '@/lib/cost';
import { $, toggle } from '@/lib/dom';
import { getSettings, setupProblem, type Filter, type Mode } from '@/lib/settings';
import { getStats } from '@/lib/stats';
import type { Message, PopupChange } from '@/lib/types';

/** The background saves it, so the change isn't lost when the popup closes right after a click. */
const change = (change: PopupChange) =>
  browser.runtime.sendMessage({ type: 'change', change } satisfies Message).catch(() => {});

const filterToggle = (f: Filter) =>
  toggle(f.name, f.enabled, (filterEnabled) => void change({ filterId: f.id, filterEnabled }));

/** Each list is shown only while it is in use. */
async function renderLists() {
  const s = await getSettings();
  $('filters').hidden = s.mode === 'off';
  $('filters').replaceChildren(
    ...s.filters.map(filterToggle),
    toggle('Promoted', s.hidePromoted, (hidePromoted) => void change({ hidePromoted })),
  );
  $('highlights').hidden = !s.highlight;
  $('highlights').replaceChildren(...s.highlights.map(filterToggle));
}

async function render() {
  const s = await getSettings();
  $('master').replaceChildren(toggle('Unslop', s.enabled, (enabled) => void change({ enabled })));
  for (const radio of document.querySelectorAll<HTMLInputElement>('[name="mode"]')) {
    radio.checked = radio.value === s.mode;
    radio.onchange = () => void change({ mode: radio.value as Mode }).then(renderLists);
  }
  $('highlight').replaceChildren(
    toggle('Highlight the best', s.highlight, (highlight) => void change({ highlight }).then(renderLists)),
  );
  await renderLists();
}

async function renderStatus() {
  const { lastError } = (await browser.storage.local.get('lastError')) as { lastError?: string };
  const s = await getSettings();
  const problem = setupProblem(s) ?? lastError;
  $('problem').hidden = !problem;
  $('problem').textContent = problem ?? '';

  const { seen, filtered, highlighted, spend } = await getStats();
  const counts = [s.mode !== 'off' && `Filtered ${filtered}`, s.highlight && `Highlighted ${highlighted}`];
  $('stats').textContent = counts.some(Boolean)
    ? `${counts.filter(Boolean).join(' · ')} of ${seen} today`
    : `${seen} tweets today`;

  // A paid model is listed before its first request, so the cost is easy to find.
  const paid = s.backend === 'jev' ? 'Jev' : s.backend === 'anthropic' ? s.anthropic.model : undefined;
  const models = { ...(paid && !setupProblem(s) && { [paid]: { usd: 0, unpriced: 0 } }), ...spend };
  $('cost').replaceChildren(
    ...Object.entries(models).map(([name, used]) => {
      const line = document.createElement('div');
      line.textContent = spendText(name, used);
      return line;
    }),
  );
}

$('options').onclick = () => void browser.runtime.openOptionsPage();
browser.storage.local.onChanged.addListener(() => void renderStatus());
void render();
void renderStatus();
