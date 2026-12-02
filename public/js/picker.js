import { fetchMe, fetchRepos } from './api.js';
import { h, svg } from './dom.js';

const YEARS_SHOWN = 5;

function yearField(selected) {
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: YEARS_SHOWN }, (_, i) => thisYear - i);
  const current = years.includes(selected) ? selected : thisYear;
  return h('fieldset', { class: 'years' }, h('legend', { class: 'sr' }, 'Year'), years.map((value) => h('label', {},
    h('input', { type: 'radio', name: 'year', value, checked: value === current }), h('span', {}, String(value)))));
}

function entryForm({ title, accent, intro, name, label, placeholder, value, year, problem, switchLabel, onSwitch, onSubmit, oninput, account }) {
  const input = h('input', { name, value, placeholder, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': label, oninput });
  const submit = (text) => {
    const trimmed = text.trim();
    if (!trimmed) return input.focus();
    onSubmit(trimmed, Number(new FormData(form).get('year')));
  };
  const form = h('form', { class: 'picker-main', onsubmit: (event) => { event.preventDefault(); submit(input.value); } },
    h('h1', {}, `${title} `, h('span', {}, accent)),
    h('p', { class: 'picker-lede' }, intro),
    h('div', { class: 'prompt' }, h('span', { class: 'prompt-sign', 'aria-hidden': 'true' }, '$ recap'), input, h('button', { class: 'run', type: 'submit' }, 'Play recap')),
    yearField(year),
    problem && h('p', { class: 'problem', role: 'alert' }, problem),
    h('button', { class: 'switch', type: 'button', onclick: onSwitch }, switchLabel),
    account && h('p', { class: 'account' }, `Signed in as ${account.login}. `, h('button', { class: 'switch', type: 'button', onclick: account.onSignOut }, 'Sign out')));
  return { form, input, submit };
}

function branchArt() {
  const lanes = [
    ['var(--violet)', 'M 980 -20 V 380 C 980 500 1120 470 1120 590 V 920', 980, 200],
    ['var(--mint)', 'M 1120 -20 V 120 C 1120 240 1260 210 1260 330 V 920', 1120, 60],
    ['var(--coral)', 'M 1260 -20 V 90 C 1260 200 980 230 980 380', 1260, 50],
    ['var(--sun)', 'M 1380 -20 V 420 C 1380 560 1260 540 1260 680 V 920', 1380, 260],
  ];
  return svg('svg', { class: 'graph', viewBox: '0 0 1440 900', preserveAspectRatio: 'xMaxYMid slice', 'aria-hidden': 'true' },
    ...lanes.map(([color, d]) => svg('path', { d, pathLength: 1, style: `--c:${color}` })),
    ...lanes.map(([color, , cx, cy]) => svg('circle', { cx, cy, r: 24, style: `--c:${color}` })),
    svg('circle', { cx: 1120, cy: 680, r: 24, style: '--c:var(--violet)' }),
    svg('circle', { cx: 1260, cy: 760, r: 24, style: '--c:var(--sun)' }));
}

export function mountSignIn(root, { problem, onSignIn }) {
  root.replaceChildren(h('div', { class: 'picker single' }, branchArt(), h('div', { class: 'picker-main' },
    h('h1', {}, 'Every repo. One year. ', h('span', {}, 'All yours.')),
    h('p', { class: 'picker-lede' }, 'Sign in with GitHub to play your year. The recap only shows what your own account can already see.'),
    h('a', { class: 'run signin', href: '/auth/login', onclick: onSignIn }, 'Sign in with GitHub'),
    problem && h('p', { class: 'problem', role: 'alert' }, problem))));
}

export function mountUserPicker(root, { login = '', year, problem, account, onSubmit, onSwitch }) {
  const { form, input } = entryForm({
    title: 'Every repo. One year.', accent: 'All yours.', name: 'login', label: 'GitHub username', placeholder: 'github username',
    intro: 'Type a GitHub username. The recap finds the organization they worked in most and adds up every repository in it.',
    value: login, year, problem, account, onSubmit, onSwitch, switchLabel: 'Recap a single repository instead',
  });
  root.replaceChildren(h('div', { class: 'picker single' }, branchArt(), form));
  input.focus();
  if (login) return;
  // Suggesting the signed-in login is a convenience, so a failure just leaves the box empty.
  fetchMe().then((me) => {
    if (input.value || !input.isConnected) return;
    input.value = me;
    input.select();
  }).catch(() => {});
}

function relativeDay(iso) {
  if (!iso) return '';
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (days < 1) return 'pushed today';
  if (days < 60) return `pushed ${days}d ago`;
  return `pushed ${iso.slice(0, 7)}`;
}

function repoRow(repo, onPick) {
  const meta = [repo.language, repo.isPrivate ? 'private' : null].filter(Boolean).join(' · ');
  return h('li', {}, h('button', { type: 'button', onclick: () => onPick(repo.name) },
    h('b', {}, repo.name), h('small', {}, relativeDay(repo.pushedAt)), meta && h('small', { class: 'meta' }, meta)));
}

export function mountRepoPicker(root, { repo = '', year, problem, account, onSubmit, onSwitch }) {
  let repos = [];
  const list = h('ul', { class: 'repo-list' });
  const note = h('p', { class: 'repo-note' }, 'Loading your repositories…');
  const { form, input, submit } = entryForm({
    title: 'One repo. One year.', accent: 'Replayed.', name: 'repo', label: 'Repository', placeholder: 'owner/name',
    intro: 'Pick a repository and get its year as a story: the commits, the people, the late nights and the releases.',
    value: repo, year, problem, account, onSubmit, onSwitch, switchLabel: 'Recap a person across their organization instead', oninput: renderList,
  });

  function renderList() {
    const needle = input.value.trim().toLowerCase();
    const matches = repos.filter((item) => item.name.toLowerCase().includes(needle));
    list.replaceChildren(...matches.map((item) => repoRow(item, submit)));
    note.hidden = matches.length > 0;
    if (repos.length > 0) note.textContent = 'Not in your recent repositories. Press Play recap to look it up on GitHub.';
  }

  root.replaceChildren(h('div', { class: 'picker' }, form,
    h('section', { class: 'repo-panel', 'aria-label': 'Your recent repositories' }, h('h2', {}, 'Your recently pushed repositories'), note, list)));
  input.focus();

  fetchRepos().then((result) => {
    repos = result;
    if (repos.length === 0) note.textContent = 'No repositories on this login yet. Type any public one.';
    renderList();
  }).catch((error) => { note.textContent = error.message; });
}
