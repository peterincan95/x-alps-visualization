import { CONFIG } from './config.js';
import { COPY } from './strings.js';

const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';

function pad(n) { return String(n).padStart(2, '0'); }

// Playback state + the scrubber bar along the bottom of the screen.
export function createTimeline(root, { duration, startTime }) {
  const start = new Date(startTime);
  const clock = (t) => {
    const d = new Date(start.getTime() + t * 1000);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };

  root.innerHTML = `
    <button class="tl-btn tl-play" type="button"></button>
    <span class="tl-time tl-now"></span>
    <div class="tl-track">
      <input class="tl-range" type="range" min="0" max="${duration}" step="any" value="0">
    </div>
    <span class="tl-time tl-end">${clock(duration)}</span>
    <button class="tl-btn tl-speed" type="button"></button>
  `;

  const playBtn = root.querySelector('.tl-play');
  const speedBtn = root.querySelector('.tl-speed');
  const range = root.querySelector('.tl-range');
  const nowLabel = root.querySelector('.tl-now');
  range.setAttribute('aria-label', COPY.timelineLabel);
  speedBtn.setAttribute('aria-label', COPY.speedLabel);

  const state = {
    time: 0,
    playing: false,
    speed: CONFIG.defaultSpeed,
  };

  function renderPlay() {
    playBtn.innerHTML = state.playing ? ICON_PAUSE : ICON_PLAY;
    playBtn.setAttribute('aria-label', state.playing ? COPY.pauseLabel : COPY.playLabel);
  }
  function renderSpeed() { speedBtn.textContent = `${state.speed}×`; }
  function renderTime() {
    range.value = state.time;
    range.style.setProperty('--progress', `${(state.time / duration) * 100}%`);
    nowLabel.textContent = clock(state.time);
  }

  function setTime(t) {
    state.time = Math.min(Math.max(t, 0), duration);
    renderTime();
  }
  function setPlaying(p) {
    if (p && state.time >= duration) setTime(0);
    state.playing = p;
    renderPlay();
  }

  playBtn.addEventListener('click', () => setPlaying(!state.playing));
  speedBtn.addEventListener('click', () => {
    const i = CONFIG.speeds.indexOf(state.speed);
    state.speed = CONFIG.speeds[(i + 1) % CONFIG.speeds.length];
    renderSpeed();
  });
  range.addEventListener('input', () => setTime(parseFloat(range.value)));

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement && e.target !== range) return;
    if (e.code === 'Space') {
      e.preventDefault();
      setPlaying(!state.playing);
    } else if (e.code === 'ArrowLeft' && e.target !== range) {
      setTime(state.time - CONFIG.keyboardStep);
    } else if (e.code === 'ArrowRight' && e.target !== range) {
      setTime(state.time + CONFIG.keyboardStep);
    }
  });

  renderPlay();
  renderSpeed();
  renderTime();

  return {
    state,
    // Advance by wall-clock seconds; returns current data time
    tick(dt) {
      if (state.playing) {
        setTime(state.time + dt * state.speed);
        if (state.time >= duration) setPlaying(false);
      }
      return state.time;
    },
  };
}
