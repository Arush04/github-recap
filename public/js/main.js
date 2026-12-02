import { fetchRecap } from './api.js';
import { h, mountTooltip } from './dom.js';
import { mountRepoPicker, mountUserPicker } from './picker.js';
import { repoSlides } from './repo-slides.js';
import { mountStory } from './story.js';
import { userSlides } from './user-slides.js';

const root = document.getElementById('app');
const hideTip = mountTooltip(document.getElementById('tip'));
// "@" cannot start a repository owner, so the two routes never collide.
const USER_ROUTE = /^#\/@([^/]+)\/([^/]+)\/(\d{4})(?:\/(\d+))?$/;
const REPO_ROUTE = /^#\/([^/@][^/]*\/[^/]+)\/(\d{4})(?:\/(\d+))?$/;
const REPO_PICKER_HASH = '#/repo';

let story = null;
let loading = null;

function leaveCurrentView() {
  story?.destroy();
  story = null;
  loading?.abort();
  loading = null;
}

function setUrl(hash) {
  history.replaceState(null, '', hash || location.pathname);
}

function showUserPicker(options = {}) {
  leaveCurrentView();
  document.title = 'GitHub Recap';
  setUrl('');
  mountUserPicker(root, { ...options, onSwitch: () => showRepoPicker(), onSubmit: (login, year) => playUser({ login, year }) });
}

function showRepoPicker(options = {}) {
  leaveCurrentView();
  document.title = 'GitHub Recap';
  setUrl(REPO_PICKER_HASH);
  mountRepoPicker(root, { ...options, onSwitch: () => showUserPicker(), onSubmit: (repo, year) => playRepo({ repo, year }) });
}

function showLoading(title, onCancel) {
  const rows = new Map();
  const list = h('ol', { 'aria-live': 'polite' });
  const onProgress = ({ label, step }) => {
    let row = rows.get(step);
    if (!row) { row = h('li'); rows.set(step, row); list.append(row); }
    row.textContent = label;
    const [, done, total] = /(\d+)\/(\d+)$/.exec(label) ?? [];
    row.classList.toggle('done', done === total);
  };
  root.replaceChildren(h('div', { class: 'loading' }, h('div', { class: 'boot' }, h('h1', {}, title), list,
    h('button', { type: 'button', onclick: onCancel }, 'Cancel'))));
  onProgress({ label: 'connecting to GitHub', step: 'overview' });
  list.firstChild.classList.remove('done');
  return onProgress;
}

/** Shared flow: load with progress, then hand the recap to `open`, or return to the picker with the problem. */
async function load({ title, path, params, backToPicker, open }) {
  leaveCurrentView();
  const controller = new AbortController();
  loading = controller;
  const onProgress = showLoading(title, () => backToPicker());
  try {
    const recap = await fetchRecap(path, params, { onProgress, signal: controller.signal });
    if (controller.signal.aborted) return;
    loading = null;
    open(recap);
  } catch (error) {
    if (!controller.signal.aborted) backToPicker(error.message);
  }
}

function playUser({ login, org, year, startAt = 0 }) {
  const backToPicker = (problem) => showUserPicker({ login, year, problem });
  return load({
    title: `Reading ${login.replace(/^@/, '')}, ${year}`,
    path: '/api/user-recap',
    params: org ? { user: login, org, year } : { user: login, year },
    backToPicker,
    open: (recap) => {
      const label = `${recap.user.login} at ${recap.org.login}`;
      document.title = `${label} · ${year} recap`;
      story = mountStory(root, recap, {
        slides: userSlides(recap), label, startAt, hideTip,
        onExit: () => showUserPicker({ login: recap.user.login, year }),
        onOpenOrg: (other) => playUser({ login: recap.user.login, org: other, year }),
        onSlide: (index) => setUrl(`#/@${recap.user.login}/${recap.org.login}/${year}/${index + 1}`),
      });
    },
  });
}

const isEmptyRepo = (r) => r.commits.total + r.pulls.merged + r.issues.opened + r.issues.closed + r.releases.total === 0;

function playRepo({ repo, year, startAt = 0 }) {
  const backToPicker = (problem) => showRepoPicker({ repo, year, problem });
  return load({
    title: `Reading ${repo}, ${year}`,
    path: '/api/recap',
    params: { repo, year },
    backToPicker,
    open: (recap) => {
      if (isEmptyRepo(recap)) return backToPicker(`${recap.repo.name} had no activity in ${year}. Try another year.`);
      document.title = `${recap.repo.name} · ${year} recap`;
      story = mountStory(root, recap, {
        slides: repoSlides(recap), label: recap.repo.name, startAt, hideTip,
        onExit: () => showRepoPicker({ repo: recap.repo.name, year }),
        onSlide: (index) => setUrl(`#/${recap.repo.name}/${year}/${index + 1}`),
      });
    },
  });
}

function openFromUrl() {
  const { hash } = location;
  const slide = (text) => Number(text ?? 1) - 1;
  const user = USER_ROUTE.exec(hash);
  if (user) return playUser({ login: user[1], org: user[2], year: Number(user[3]), startAt: slide(user[4]) });
  const repo = REPO_ROUTE.exec(hash);
  if (repo) return playRepo({ repo: repo[1], year: Number(repo[2]), startAt: slide(repo[3]) });
  if (hash === REPO_PICKER_HASH) return showRepoPicker();
  return showUserPicker();
}

addEventListener('hashchange', openFromUrl);
openFromUrl();
