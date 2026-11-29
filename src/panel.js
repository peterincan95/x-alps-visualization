import { CONFIG } from './config.js';
import { PANEL_COPY } from './strings.js';

// Small appearance panel. Each control writes straight into the live scene and into CONFIG,
// and "copy" puts the current values on the clipboard as a CONFIG snippet.
//
// controls: [{ key, label, min, max, step, apply(value) } | { section: 'Heading' }]
// readouts: [{ label, get() -> string }] — live values, refreshed a few times a second
export function createPanel(root, controls, readouts = []) {
  root.innerHTML = `
    <button class="panel-toggle" type="button" aria-expanded="true">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>
      <span>${PANEL_COPY.panelTitle}</span>
    </button>
    <div class="panel-body"></div>
  `;
  const body = root.querySelector('.panel-body');
  const toggle = root.querySelector('.panel-toggle');
  toggle.addEventListener('click', () => {
    const open = root.classList.toggle('collapsed') === false;
    toggle.setAttribute('aria-expanded', String(open));
  });

  const decimals = (step) => Math.max(0, (String(step).split('.')[1] || '').length);

  const sliders = controls.filter((c) => c.key);
  for (const c of controls) {
    if (c.section) {
      const h = document.createElement('div');
      h.className = 'panel-section';
      h.textContent = c.section;
      body.appendChild(h);
      continue;
    }
    const id = `ctl-${c.key}`;
    const row = document.createElement('div');
    row.className = 'panel-row';
    row.innerHTML = `
      <div class="panel-row-head">
        <label for="${id}">${c.label}</label>
        <output for="${id}"></output>
      </div>
      <input id="${id}" type="range" min="${c.min}" max="${c.max}" step="${c.step}">
    `;
    const input = row.querySelector('input');
    const out = row.querySelector('output');
    const set = (v) => {
      CONFIG[c.key] = v;
      out.textContent = v.toFixed(decimals(c.step));
      input.style.setProperty('--progress', `${((v - c.min) / (c.max - c.min)) * 100}%`);
      c.apply(v);
    };
    input.value = CONFIG[c.key];
    set(CONFIG[c.key]);
    input.addEventListener('input', () => set(parseFloat(input.value)));
    body.appendChild(row);
  }

  for (const r of readouts) {
    const row = document.createElement('div');
    row.className = 'panel-row-head panel-readout';
    row.innerHTML = `<span>${r.label}</span><output></output>`;
    const out = row.querySelector('output');
    const refresh = () => { out.textContent = r.get(); };
    refresh();
    setInterval(refresh, 200);
    body.appendChild(row);
  }

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'panel-copy';
  copyBtn.textContent = PANEL_COPY.copySettings;
  body.appendChild(copyBtn);

  let resetTimer;
  copyBtn.addEventListener('click', async () => {
    const text = sliders
      .map((c) => `  ${c.key}: ${+CONFIG[c.key].toFixed(decimals(c.step))},`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = PANEL_COPY.copied;
    } catch {
      window.prompt(PANEL_COPY.copySettings, text); // fallback where clipboard access is blocked
    }
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => { copyBtn.textContent = PANEL_COPY.copySettings; }, 1500);
  });
}
