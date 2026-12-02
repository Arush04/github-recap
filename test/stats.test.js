import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRecap, classifyCommit, dailyCounts, formatHours, isBot, localClock, longestRun, median, rankContributors } from '../src/stats.js';
import { monthWindows, parseRepo, parseYear, previousPeriod, yearPeriod } from '../src/period.js';

const commit = (overrides = {}) => ({
  oid: 'abcdef1234567', committedDate: '2026-03-02T10:00:00Z', messageHeadline: 'feat: thing', additions: 10, deletions: 2,
  parents: { totalCount: 1 },
  author: { name: 'Ada', email: 'ada@example.com', date: '2026-03-02T10:00:00Z', user: { login: 'ada', avatarUrl: 'a' } },
  ...overrides,
});
const emptySearch = { issueCount: 0, nodes: [] };
const rawRepo = (overrides = {}) => ({
  repository: {
    nameWithOwner: 'o/r', description: null, url: 'u', createdAt: '2020-01-01T00:00:00Z', isPrivate: false,
    stargazerCount: 1, forkCount: 0, owner: { avatarUrl: 'x' }, languages: { totalSize: 0, edges: [] }, defaultBranchRef: null,
  },
  commits: { nodes: [], truncated: false },
  pulls: { nodes: [], total: 0, truncated: false },
  counts: { opened: emptySearch, closed: emptySearch, prsOpened: emptySearch, topIssues: emptySearch, topPrs: emptySearch },
  releases: { nodes: [] }, forks: { nodes: [], truncated: false },
  ...overrides,
});
const period = yearPeriod(2026, new Date('2026-12-02T00:00:00Z'));

test('parseRepo accepts names and URLs, rejects anything else', () => {
  const expected = { owner: 'o-x', name: 'r.js' };
  for (const input of ['o-x/r.js', 'https://github.com/o-x/r.js', 'github.com/o-x/r.js/pull/3', 'git@github.com:o-x/r.js.git']) {
    assert.deepEqual(parseRepo(input), expected, input);
  }
  for (const input of ['', null, 'justname', 'a/b c', 'a/"b', '-a/b']) assert.throws(() => parseRepo(input), /owner\/name/);
});

test('parseYear bounds', () => {
  const now = new Date('2026-12-02');
  assert.equal(parseYear('2026', now), 2026);
  for (const input of ['2027', '1999', 'x', null]) assert.throws(() => parseYear(input, now));
});

test('a running year is clipped to now, a finished one is not', () => {
  assert.equal(period.isPartial, true);
  assert.equal(period.until, '2026-12-02T00:00:00Z');
  assert.equal(yearPeriod(2025, new Date('2026-12-02')).until, '2025-12-31T23:59:59Z');
});

test('previousPeriod handles leap day', () => {
  assert.equal(previousPeriod({ since: '2024-01-01T00:00:00Z', until: '2024-02-29T12:00:00Z' }).until, '2023-02-28T12:00:00Z');
});

test('monthWindows are contiguous and stop at the period end', () => {
  const windows = monthWindows(period);
  assert.equal(windows.length, 12);
  assert.deepEqual(windows[1], { since: '2026-02-01T00:00:00Z', until: '2026-02-28T23:59:59Z' });
  assert.equal(windows.at(-1).until, period.until);
});

test('localClock uses the author offset, not UTC', () => {
  assert.deepEqual(localClock('2026-03-01T23:30:00+05:30'), { hour: 23, weekday: 0 });
});

test('classifyCommit understands conventional commits only', () => {
  assert.equal(classifyCommit('fix(api)!: boom'), 'fix');
  assert.equal(classifyCommit('Feature: x'), 'feat');
  assert.equal(classifyCommit('note: x'), null);
  assert.equal(classifyCommit('fixed a bug'), null);
});

test('rankContributors folds unlinked commits into the linked account', () => {
  const unlinked = commit({ author: { name: 'Ada', email: 'old@example.com', date: '2026-03-02T10:00:00Z', user: null } });
  const ranked = rankContributors([commit(), unlinked]);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].commits, 2);
});

test('bots are recognised', () => {
  assert.ok(isBot('dependabot[bot]') && isBot('x', 'Bot') && isBot('renovate'));
  assert.ok(!isBot('robothead') && !isBot(null));
});

test('dailyCounts covers every day and longestRun finds streaks', () => {
  const days = dailyCounts(['2026-03-02T10:00:00Z', '2026-03-03T01:00:00Z'], period);
  assert.equal(days.length, 336);
  assert.deepEqual(longestRun(days, (d) => d.count > 0), { length: 2, start: '2026-03-02', end: '2026-03-03' });
});

test('median and formatHours', () => {
  assert.equal(median([]), null);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(formatHours(0.001), '1 minute');
  assert.equal(formatHours(47), '47 hours');
  assert.equal(formatHours(72), '3 days');
});

test('merge commits do not count toward commits or churn', () => {
  const merge = commit({ parents: { totalCount: 2 }, additions: 500 });
  const recap = buildRecap(rawRepo({ commits: { nodes: [commit(), merge], truncated: false } }), period);
  assert.equal(recap.commits.total, 1);
  assert.equal(recap.commits.merges, 1);
  assert.equal(recap.churn.additions, 10);
});

test('reviewers exclude self reviews and bots, and count a pull once', () => {
  const review = (login, __typename = 'User') => ({ author: { login, __typename, avatarUrl: '' } });
  const pull = {
    number: 1, title: 't', url: 'u', createdAt: '2026-01-01T00:00:00Z', mergedAt: '2026-01-01T06:00:00Z',
    author: { login: 'ada', __typename: 'User' },
    reviews: { nodes: [review('ada'), review('bob'), review('bob'), review('ci', 'Bot'), { author: null }] },
  };
  const { pulls } = buildRecap(rawRepo({ pulls: { nodes: [pull], total: 1, truncated: false } }), period);
  assert.deepEqual(pulls.reviewers.map((r) => [r.name, r.pulls]), [['bob', 1]]);
  assert.equal(pulls.medianHours, 6);
});

test('an empty repository still builds without NaN', () => {
  const recap = buildRecap(rawRepo(), period);
  assert.equal(recap.commits.total, 0);
  assert.equal(recap.personality.id, 'idle');
  assert.ok(!JSON.stringify(recap).includes('null,null'));
  assert.equal(recap.rhythm.nightShare, 0);
});

test('releases outside the period and drafts are ignored', () => {
  const release = (publishedAt, extra = {}) => ({ tagName: publishedAt, url: '', publishedAt, isPrerelease: false, isDraft: false, ...extra });
  const nodes = [release('2026-05-01T00:00:00Z'), release('2025-05-01T00:00:00Z'), release(null), release('2026-06-01T00:00:00Z', { isDraft: true })];
  assert.equal(buildRecap(rawRepo({ releases: { nodes } }), period).releases.total, 1);
});
