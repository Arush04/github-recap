import { h } from './dom.js';
import { count, day, plural } from './format.js';

const HEAT_STEPS = ['0%', '28%', '50%', '74%', '100%'];
const DAYS_PER_WEEK = 7;

/** Single-series columns; only the peak carries a direct label. */
export function columns({ values, labels, tip, summary }) {
  const max = Math.max(...values, 1);
  const peak = values.indexOf(Math.max(...values));
  return h('div', { role: 'img', 'aria-label': summary },
    h('div', { class: 'cols' }, values.map((value, index) => h('div', {
      class: index === peak ? 'col peak' : 'col', 'data-tip': tip(value, index),
    }, index === peak && h('b', {}, count(value)), h('i', { vars: { h: `${(value / max) * 88}%` } })))),
    h('div', { class: 'axis', 'aria-hidden': 'true' }, labels.map((label) => h('span', {}, label))));
}

export function ranking(rows, { kind = '' } = {}) {
  const max = Math.max(...rows.map((row) => row.value), 1);
  return h('ol', { class: `rank ${kind}` }, rows.map((row, index) => h('li', { vars: { i: index } },
    kind === 'pair' ? null : h('span', { class: 'n' }, String(index + 1)),
    kind ? null : avatar(row),
    h('span', { class: 'who' }, row.name),
    h('span', { class: 'val' }, row.label),
    h('span', { class: 'bar', 'data-tip': row.tip }, h('i', { vars: { w: `${(row.value / max) * 100}%` } })))));
}

function avatar({ avatarUrl, name }) {
  // The initial shows until the picture loads, and stays if it never does.
  return h('span', { class: 'avatar', 'aria-hidden': 'true' }, name[0]?.toUpperCase() ?? '?',
    avatarUrl && h('img', { src: avatarUrl, alt: '', width: 44, height: 44, onerror: (event) => event.target.remove() }));
}

function heatLevel(value, max) {
  if (value === 0) return HEAT_STEPS[0];
  return HEAT_STEPS[Math.min(4, Math.max(1, Math.ceil((value / max) * 4)))];
}

function heatBlock(days, max, noun) {
  const lead = new Date(`${days[0].date}T00:00:00Z`).getUTCDay() % DAYS_PER_WEEK;
  return h('div', { class: 'heat', 'aria-hidden': 'true' },
    Array.from({ length: lead }, () => h('i', { class: 'off' })),
    days.map(({ date, count: value }) => h('i', {
      vars: { l: heatLevel(value, max) }, 'data-tip': `${day(date)}: ${plural(value, noun)}`,
    })));
}

/** Two half-year blocks, so cells stay readable on a phone. */
export function heatmap(days, summary, noun = 'commit') {
  const max = Math.max(...days.map((d) => d.count), 1);
  const halves = [
    ['Jan to Jun', days.filter((d) => d.date.slice(5, 7) <= '06')],
    ['Jul to Dec', days.filter((d) => d.date.slice(5, 7) > '06')],
  ].filter(([, list]) => list.length > 0);
  return h('div', { role: 'img', 'aria-label': summary },
    halves.map(([label, list]) => [h('p', { class: 'heat-label' }, label), heatBlock(list, max, noun)]).flat(),
    h('div', { class: 'key', 'aria-hidden': 'true' }, 'fewer', HEAT_STEPS.map((step) => h('i', { vars: { l: step } })), 'more'));
}
