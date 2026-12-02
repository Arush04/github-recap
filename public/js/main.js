import { fetchRecap, fetchSession, signOut } from './api.js';
import { h, mountTooltip } from './dom.js';
import { mountRepoPicker, mountSignIn, mountUserPicker } from './picker.js';
import { repoSlides } from './repo-slides.js';
import { mountStory } from './story.js';
import { userSlides } from './user-slides.js';

const root = document.getElementById('app');
const hideTip = mountTooltip(document.getElementById('tip'));
// "@" cannot start a repository owner, so the two routes never collide.
const USER_ROUTE = /^#\/@([^/]+)\/([^/]+)\/(\d{4})(?:\/(\d+))?$/;
const REPO_ROUTE = /^#\/([^/@][^/]*\/[^/]+)\/(\d{4})(?:\/(\d+))?$/;
const REPO_PICKER_HASH = '#/repo';
const RETURN_KEY = 'recap-return-to';
const UNAUTHORIZED = 401;

let story = null;
let loading = null;
let session = { hosted: false, login: null };

function leaveCurrentView() {
  story?.destroy();
  story = null;
  loading?.abort();
  loading = null;
}

function setUrl(hash) {
  history.replaceState(null, '', hash || location.pathname);
}

/** The hash never reaches the server, so it is kept here across the trip to GitHub. */
function rememberPlace(hash) {
  try {
    sessionStorage.setItem(RETURN_KEY, hash);
  } catch {
    // Storage can be blocked; sign-in still works and lands on the start page.
  }
}

function recallPlace() {
  try {
    const hash = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    return hash;
  } catch {
    return null;
  }
}

function showSignIn(problem) {
  leaveCurrentView();
  document.title = 'GitHub Recap';
  const place = location.hash;
  mountSignIn(root, { problem, onSignIn: () => rememberPlace(place) });
}

function account() {
  if (!session.hosted) return null;
  return {
    login: session.login,
    onSignOut: async () => {
      try {
        await signOut();
        session = { ...session, login: null };
        showSignIn();
      } catch (error) {
        showUserPicker({ problem: error.message });
      }
    },
  };
}

function showUserPicker(options = {}) {
  leaveCurrentView();
  document.title = 'GitHub Recap';
  setUrl('');
  mountUserPicker(root, { ...options, account: account(), onSwitch: () => showRepoPicker(), onSubmit: (login, year) => playUser({ login, year }) });
}

function showRepoPicker(options = {}) {
  leaveCurrentView();
  document.title = 'GitHub Recap';
  setUrl(REPO_PICKER_HASH);
  mountRepoPicker(root, { ...options, account: account(), onSwitch: () => showUserPicker(), onSubmit: (repo, year) => playRepo({ repo, year }) });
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
    if (controller.signal.aborted) return;
    if (session.hosted && error.status === UNAUTHORIZED) showSignIn('Your sign-in expired. Sign in again to continue.');
    else backToPicker(error.message);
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

async function boot() {
  const signin = new URLSearchParams(location.search).get('signin');
  if (signin) {
    const place = signin === 'ok' ? recallPlace() : null;
    history.replaceState(null, '', `${location.pathname}${place ?? ''}`);
  }
  try {
    session = await fetchSession();
  } catch {
    return showSignIn('Could not reach the server. Reload to try again.');
  }
  if (session.hosted && !session.login) return showSignIn(signin === 'failed' ? 'GitHub sign-in did not complete. Try again.' : undefined);
  addEventListener('hashchange', openFromUrl);
  return openFromUrl();
}

boot();
