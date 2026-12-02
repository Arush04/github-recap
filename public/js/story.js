import { h, icon, svg } from './dom.js';
import { count } from './format.js';

const SLIDE_MS = 9000;
const COUNT_MS = 1100;
const HOLD_MS = 260;
const SWIPE_PX = 48;
const ICONS = {
  pause: 'M7 5h4v14H7zM13 5h4v14h-4z',
  play: 'M8 5l12 7-12 7z',
  close: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4z',
};
const prefersStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Background branch lines; the slide number seeds the shape so each slide differs. */
function branchGraph(seed) {
  const lanes = [1010, 1110, 1210, 1310];
  const art = svg('svg', { class: 'graph', viewBox: '0 0 1440 900', preserveAspectRatio: 'xMaxYMid slice', 'aria-hidden': 'true' });
  lanes.forEach((x, lane) => {
    const target = lanes[(lane + 1 + (seed % 3)) % lanes.length];
    const bend = 150 + ((seed * 137 + lane * 211) % 480);
    art.append(svg('path', { pathLength: 1, d: `M ${x} -20 V ${bend} C ${x} ${bend + 110} ${target} ${bend + 60} ${target} ${bend + 170} V 920` }));
    art.append(svg('circle', { cx: x, cy: bend - 40, r: 24 }));
  });
  return art;
}

function countUp(node) {
  const target = Number(node.dataset.countTo);
  if (!target || prefersStill()) return;
  const { prefix, suffix } = node.dataset;
  const started = performance.now();
  const tick = (now) => {
    const t = Math.min((now - started) / COUNT_MS, 1);
    node.textContent = `${prefix}${count(Math.round(target * (1 - (1 - t) ** 4)))}${suffix}`;
    if (t < 1 && node.isConnected) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export function mountStory(root, recap, { slides, label, startAt = 0, onExit, onSlide, onOpenOrg, hideTip }) {
  let index = -1;
  let elapsed = 0;
  let isPaused = prefersStill();
  let isHeld = false;
  let isOverData = false;
  let lastFrame = performance.now();
  let frame = 0;
  let pointer = null;

  const segments = slides.map((slide, i) => h('button', { class: 'seg', type: 'button', 'aria-label': `Slide ${i + 1} of ${slides.length}: ${slide.id}`, onclick: () => show(i) },
    h('span', { class: 'node' }), h('span', { class: 'line' }, h('i'))));
  const pauseButton = h('button', { type: 'button', onclick: () => setPaused(!isPaused) });
  const stage = h('div', { class: 'stage' });
  const live = h('p', { class: 'sr', 'aria-live': 'polite' });
  const backdrop = h('div', { 'aria-hidden': 'true' });
  const view = h('section', { class: 'story', 'aria-label': `${label} recap` }, backdrop,
    h('nav', { class: 'rail', 'aria-label': 'Slides' }, h('div', { class: 'track' }, segments),
      h('div', { class: 'ctl' }, pauseButton, h('button', { type: 'button', 'aria-label': 'Close recap', onclick: exit }, icon(ICONS.close)))),
    stage, live);

  function setPaused(value) {
    isPaused = value;
    pauseButton.replaceChildren(icon(isPaused ? ICONS.play : ICONS.pause));
    pauseButton.setAttribute('aria-label', isPaused ? 'Play' : 'Pause');
  }

  function show(next) {
    const target = Math.max(0, Math.min(next, slides.length - 1));
    if (target === index) { elapsed = 0; return; }
    index = target;
    elapsed = 0;
    isOverData = false;
    hideTip();
    const slide = slides[index];
    view.className = `story t-${slide.theme}`;
    backdrop.replaceChildren(branchGraph(index));
    stage.replaceChildren(slide.render(recap, { onReplay: () => { setPaused(prefersStill()); show(0); }, onExit: exit, onOpenOrg }));
    stage.scrollTop = 0;
    stage.querySelectorAll('[data-count-to]').forEach(countUp);
    segments.forEach((segment, i) => {
      segment.classList.toggle('past', i < index);
      segment.classList.toggle('now', i === index);
      segment.style.setProperty('--p', i < index ? 1 : 0);
      if (i === index) segment.setAttribute('aria-current', 'step');
      else segment.removeAttribute('aria-current');
    });
    live.textContent = [...stage.querySelectorAll('.hero, .lead')].map((node) => (node.dataset.countTo ? count(Number(node.dataset.countTo)) : node.textContent)).join(' ');
    onSlide(index);
  }

  function loop(now) {
    const delta = now - lastFrame;
    lastFrame = now;
    const isRunning = !isPaused && !isHeld && !isOverData && !document.hidden && !slides[index].final;
    if (isRunning) {
      // A long gap means the tab slept; do not skip slides to catch up.
      elapsed += Math.min(delta, 100);
      if (elapsed >= SLIDE_MS) show(index + 1);
      else segments[index].style.setProperty('--p', elapsed / SLIDE_MS);
    }
    frame = requestAnimationFrame(loop);
  }

  const isInteractive = (target) => Boolean(target.closest('a, button, [data-tip], canvas'));

  function onPointerDown(event) {
    if (event.button !== 0 || isInteractive(event.target)) return;
    pointer = { x: event.clientX, y: event.clientY, at: performance.now() };
    isHeld = true;
  }
  function onPointerUp(event) {
    isHeld = false;
    if (!pointer) return;
    const start = pointer;
    pointer = null;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) return show(index + (dx < 0 ? 1 : -1));
    const isTap = Math.abs(dx) < 10 && Math.abs(dy) < 10 && performance.now() - start.at < HOLD_MS;
    if (isTap) show(index + (event.clientX < innerWidth * 0.3 ? -1 : 1));
  }
  function onPointerCancel() { isHeld = false; pointer = null; }
  function onPointerOver(event) { isOverData = Boolean(event.target.closest('[data-tip]')); }
  function onPointerLeave() { isOverData = false; }

  function onKey(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const actions = {
      ArrowRight: () => show(index + 1), ArrowLeft: () => show(index - 1),
      Home: () => show(0), End: () => show(slides.length - 1), Escape: exit,
      ' ': () => setPaused(!isPaused),
    };
    const isButtonSpace = event.key === ' ' && event.target.closest?.('button, a');
    if (!actions[event.key] || isButtonSpace) return;
    event.preventDefault();
    actions[event.key]();
  }

  function destroy() {
    cancelAnimationFrame(frame);
    removeEventListener('keydown', onKey);
    removeEventListener('pointerup', onPointerUp);
    removeEventListener('pointercancel', onPointerCancel);
    hideTip();
  }
  function exit() { destroy(); onExit(); }

  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointerover', onPointerOver);
  stage.addEventListener('pointerleave', onPointerLeave);
  addEventListener('pointerup', onPointerUp);
  addEventListener('pointercancel', onPointerCancel);
  addEventListener('keydown', onKey);

  root.replaceChildren(view);
  setPaused(isPaused);
  show(startAt);
  frame = requestAnimationFrame(loop);
  return { destroy };
}
