import { CARD_COLORS, drawCard, downloadCard } from './card.js';
import { columns } from './charts.js';
import { h } from './dom.js';
import { compact, count, day, hour, MONTH_INITIALS, monthName, percent, plural } from './format.js';

export function hero(value, { prefix = '', suffix = '' } = {}) {
  const text = `${prefix}${compact(value)}${suffix}`;
  const node = h('p', { class: text.length > 5 ? 'hero long' : 'hero' }, text);
  // Only plain integers count up; compact figures would flicker between units.
  if (value >= 10 && value < 10_000) node.dataset.countTo = String(value);
  node.dataset.prefix = prefix;
  node.dataset.suffix = suffix;
  return node;
}
export const heroText = (text) => h('p', { class: 'hero text' }, text);
// Each flag stays on one line; wrapping happens only between them.
export const cmd = (text) => h('p', { class: 'cmd' }, text.split(' ').flatMap((token) => [h('span', {}, token), ' ']));
export const lead = (text) => h('h2', { class: 'lead' }, text);
export const more = (text) => text && h('p', { class: 'more' }, text);
export const fine = (text) => text && h('p', { class: 'fine' }, text);
export const panel = (title, ...children) => h('div', { class: 'panel' }, h('h3', {}, title), children);
export const split = (say, aside) => h('div', { class: 'slide' }, h('div', { class: 'say' }, say), aside);
export const solo = (...say) => h('div', { class: 'slide solo' }, h('div', { class: 'say' }, say));
export const facts = (rows) => h('dl', { class: 'facts' }, rows.filter(Boolean).map(([term, value, note]) => h('div', {},
  h('dt', {}, term), h('dd', {}, value, note && h('small', {}, note)))));

export const range = ({ period }) => `--since=${period.since.slice(0, 10)} --until=${period.until.slice(0, 10)}`;
export const yearLabel = ({ period }) => (period.isPartial ? `${period.year} so far` : String(period.year));
export const searchRange = ({ period }) => `${period.since.slice(0, 10)}..${period.until.slice(0, 10)}`;
export const sampleNote = (sampled, noun) => (sampled ? `Very busy repository: this is based on a capped sample of ${noun} per month.` : null);

export function avatarImage(url) {
  return h('img', { src: url, alt: '', onerror: (event) => event.target.remove() });
}

export function periodLine(period) {
  return period.isPartial
    ? `Everything that happened from January 1 to ${day(period.until)}, replayed one commit at a time.`
    : 'Twelve months of work, replayed one commit at a time.';
}

/** "23% more than the same stretch of 2025", or null when there is nothing to compare. */
export function versusLastYear(now, before, period) {
  if (before === 0) return null;
  const change = (now - before) / before;
  const stretch = period.isPartial ? `the same stretch of ${period.year - 1}` : String(period.year - 1);
  if (Math.abs(change) < 0.02) return `level with ${stretch}`;
  // Past double, a multiple reads better than a percentage.
  if (change >= 1) return `${(now / before).toFixed(1)} times ${stretch}`;
  return `${percent(Math.abs(change))} ${change > 0 ? 'more' : 'less'} than ${stretch}`;
}

export function monthlyPanel(title, months, noun) {
  const top = months.indexOf(Math.max(...months));
  return panel(title, columns({
    values: months, labels: MONTH_INITIALS,
    tip: (value, i) => `${monthName(i)}: ${plural(value, noun)}`,
    summary: `${title}. ${months.map((v, i) => `${monthName(i)} ${v}`).join(', ')}. Peak in ${monthName(top)}.`,
  }));
}

export function hourlyPanel(title, hours, noun) {
  return panel(title, columns({
    values: hours, labels: hours.map((_, i) => (i % 6 === 0 ? hour(i) : '')),
    tip: (value, i) => `${hour(i)}: ${plural(value, noun)}`,
    summary: `${title}. ${hours.map((v, i) => `${hour(i)} ${v}`).join(', ')}.`,
  }));
}

export function churnPanel({ additions, deletions }, biggest) {
  const max = Math.max(additions, deletions, 1);
  const row = (kind, sign, value) => h('div', { class: 'row' }, h('span', {}, `${sign} ${count(value)} lines`),
    h('div', { class: `bar ${kind}` }, h('i', { vars: { w: `${(value / max) * 100}%` } })));
  return panel('Lines changed', h('div', { class: 'diff' }, row('add', '+', additions), row('del', '−', deletions),
    biggest && h('div', { class: 'hunk' }, biggest.label, h('b', {}, biggest.title))));
}

export function threadList(threads, describe) {
  return panel('Top threads by comments', h('ol', { class: 'rank talk' }, threads.map((thread, index) => h('li', { vars: { i: index } },
    h('span', { class: 'n' }, String(index + 1)),
    h('a', { class: 'who', href: thread.url, target: '_blank', rel: 'noopener' }, thread.title),
    h('span', { class: 'val' }, count(thread.comments)),
    h('small', {}, `${thread.kind === 'pr' ? 'Pull request' : 'Issue'} #${thread.number} ${describe(thread)}`)))));
}

export function personalitySlide(personality, intro) {
  return solo(cmd('whoami'), lead(intro), heroText(personality.name), more(personality.line),
    h('p', { class: 'badge' }, personality.evidence));
}

/** Shown in full, not rounded, so the card matches the lines-changed slide. */
export function churnStats({ additions, deletions }) {
  return [
    ['lines added', `+${count(additions)}`, CARD_COLORS.added],
    ['lines deleted', `−${count(deletions)}`, CARD_COLORS.deleted],
  ];
}

export function cardSlide(model, { command, summary, caution, exitLabel }, { onReplay, onExit }) {
  const canvas = h('canvas', { width: 1080, height: 1350, role: 'img', 'aria-label': `Recap card for ${model.title}, ${model.year}` });
  drawCard(canvas, model);
  return split([
    cmd(command),
    heroText('That’s a wrap.'),
    more(summary),
    fine(caution),
    h('div', { class: 'actions' },
      h('button', { class: 'primary', type: 'button', onclick: () => downloadCard(canvas, model) }, 'Download card'),
      h('button', { type: 'button', onclick: onReplay }, 'Replay'),
      h('button', { type: 'button', onclick: onExit }, exitLabel)),
  ], h('div', { class: 'card-wrap' }, canvas));
}
