import { UserFacingError } from './github.js';

const REPO_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const FIRST_GITHUB_YEAR = 2008;

/** Accepts "owner/name" or any github.com URL pointing into the repository. */
export function parseRepo(input) {
  const cleaned = String(input ?? '')
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .split(/[?#]/)[0]
    .split('/')
    .slice(0, 2)
    .join('/')
    .replace(/\.git$/i, '');
  if (!REPO_PATTERN.test(cleaned)) {
    throw new UserFacingError('Enter a repository as owner/name.');
  }
  const [owner, name] = cleaned.split('/');
  return { owner, name };
}

// Underscores appear in enterprise-managed logins such as "ada_acme".
const LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62})$/;

/** Accepts "login", "@login" or a github.com profile URL. */
export function parseLogin(input) {
  const cleaned = String(input ?? '').trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
    .replace(/^@/, '')
    .replace(/\/$/, '');
  if (!LOGIN_PATTERN.test(cleaned)) throw new UserFacingError('Enter a GitHub username, such as octocat.');
  return cleaned;
}

export function parseYear(input, now = new Date()) {
  const year = Number(input);
  const isValid = Number.isInteger(year) && year >= FIRST_GITHUB_YEAR && year <= now.getUTCFullYear();
  if (!isValid) throw new UserFacingError(`Pick a year from ${FIRST_GITHUB_YEAR} to ${now.getUTCFullYear()}.`);
  return year;
}

export const toTimestamp = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** UTC bounds for the year, clipped to now when the year is still running. */
export function yearPeriod(year, now = new Date()) {
  const start = new Date(Date.UTC(year, 0, 1));
  const yearEnd = new Date(Date.UTC(year, 11, 31, 23, 59, 59));
  const isPartial = now < yearEnd;
  const end = isPartial ? now : yearEnd;
  return { year, isPartial, since: toTimestamp(start), until: toTimestamp(end) };
}

/** The same stretch one year earlier, so a running year is compared fairly. */
export function previousPeriod({ since, until }) {
  const shift = (iso) => {
    const date = new Date(iso);
    const month = date.getUTCMonth();
    date.setUTCFullYear(date.getUTCFullYear() - 1);
    // Feb 29 rolls over to Mar 1 in a non-leap year; pull it back to Feb 28.
    if (date.getUTCMonth() !== month) date.setUTCDate(0);
    return toTimestamp(date);
  };
  return { since: shift(since), until: shift(until) };
}

/** Month-sized windows, so large years can be fetched in parallel. */
export function monthWindows({ year, until }) {
  const end = new Date(until);
  const windows = [];
  for (let month = 0; month < 12; month += 1) {
    const start = new Date(Date.UTC(year, month, 1));
    if (start > end) break;
    const monthEnd = new Date(Date.UTC(year, month + 1, 1) - 1000);
    windows.push({ since: toTimestamp(start), until: toTimestamp(monthEnd < end ? monthEnd : end) });
  }
  return windows;
}
