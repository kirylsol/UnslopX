import { browser } from 'wxt/browser';
import { $, toggle } from '@/lib/dom';
import { getSettings, setupProblem, updateSettings, type Mode } from '@/lib/settings';
import { getStats } from '@/lib/stats';

async function render() {
  const s = await getSettings();

  $('master').replaceChildren(toggle('Unslop', s.enabled, (enabled) => void updateSettings({ enabled })));

  for (const radio of document.querySelectorAll<HTMLInputElement>('[name="mode"]')) {
    radio.checked = radio.value === s.mode;
    radio.onchange = () => void updateSettings({ mode: radio.value as Mode });
  }

  $('filters').replaceChildren(
    ...s.filters.map((f) =>
      toggle(f.name, f.enabled, async (enabled) => {
        const { filters } = await getSettings();
        await updateSettings({ filters: filters.map((x) => (x.id === f.id ? { ...x, enabled } : x)) });
      }),
    ),
    toggle('Promoted', s.hidePromoted, (hidePromoted) => void updateSettings({ hidePromoted })),
  );
}

async function renderStatus() {
  const { lastError } = (await browser.storage.local.get('lastError')) as { lastError?: string };
  const problem = setupProblem(await getSettings()) ?? lastError;
  $('problem').hidden = !problem;
  $('problem').textContent = problem ?? '';

  const { seen, filtered } = await getStats();
  $('stats').textContent = `Filtered ${filtered} of ${seen} today`;
}

$('options').onclick = () => void browser.runtime.openOptionsPage();
browser.storage.local.onChanged.addListener(() => void renderStatus());
void render();
void renderStatus();
