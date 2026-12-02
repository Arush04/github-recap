import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLogin, yearPeriod } from '../src/period.js';
import { buildUserRecap, offsetLabel, usualOffset } from '../src/user-stats.js';

const period = yearPeriod(2026, new Date('2026-12-02T00:00:00Z'));
const repository = { nameWithOwner: 'acme/api', name: 'api', isPrivate: true, primaryLanguage: { name: 'Go' } };
const pull = (overrides = {}) => ({
  id: Math.random().toString(), number: 1, title: 'fix: x', url: 'u', createdAt: '2026-03-02T10:00:00Z', mergedAt: '2026-03-02T12:00:00Z',
  additions: 10, deletions: 4, totalCommentsCount: 0, repository, reviews: { nodes: [] }, ...overrides,
});
const commit = (date, overrides = {}) => ({
  oid: Math.random().toString(), committedDate: new Date(date).toISOString(), parents: { totalCount: 1 }, author: { date }, repository, ...overrides,
});
const raw = (overrides = {}) => ({
  user: { login: 'ada', name: 'Ada', avatarUrl: '' }, org: { login: 'acme', name: 'Acme', avatarUrl: '' },
  orgs: [{ login: 'acme', activity: 5 }, { login: 'other', activity: 1 }], previousMerged: 0,
  pulls: { nodes: [], truncated: false }, reviews: { nodes: [], truncated: false }, issues: { nodes: [] },
  commits: { nodes: [], truncated: false }, ...overrides,
});
const list = (...nodes) => ({ nodes, truncated: false });

test('parseLogin accepts names, handles, URLs and managed users', () => {
  for (const input of ['octo-cat', '@octo-cat', 'https://github.com/octo-cat', 'github.com/octo-cat/']) assert.equal(parseLogin(input), 'octo-cat');
  assert.equal(parseLogin('ada_acme'), 'ada_acme');
  for (const input of ['', null, 'a b', 'a/b', 'a org:evil', '"x"', '-a']) assert.throws(() => parseLogin(input), /username/);
});

test('timezone is the most common commit offset', () => {
  assert.equal(usualOffset([commit('2026-01-01T10:00:00+05:30'), commit('2026-01-02T10:00:00+05:30'), commit('2026-01-02T10:00:00+00:00')]), 330);
  assert.equal(usualOffset([]), null);
  assert.equal(offsetLabel(330), 'UTC+5:30');
  assert.equal(offsetLabel(-480), 'UTC-8');
});

test('activity lands on the local day and hour', () => {
  const recap = buildUserRecap(raw({
    commits: list(commit('2026-03-03T01:30:00+05:30')),
    pulls: list(pull({ createdAt: '2026-03-02T20:00:00Z', mergedAt: null })),
  }), period);
  assert.equal(recap.days.find((d) => d.date === '2026-03-03').count, 2);
  assert.equal(recap.rhythm.hours[1], 2);
  assert.equal(recap.timezone, 'UTC+5:30');
});

test('a pull opened before the year counts as merged but not opened', () => {
  const recap = buildUserRecap(raw({ pulls: list(pull({ createdAt: '2025-12-30T00:00:00Z' }), pull({ mergedAt: null })) }), period);
  assert.equal(recap.pulls.merged, 1);
  assert.equal(recap.pulls.opened, 1);
  assert.equal(recap.churn.additions, 10);
});

test('reviews count once per pull and only when submitted inside the year', () => {
  const reviewed = (...dates) => ({
    id: dates.join(), author: { login: 'bob', __typename: 'User', avatarUrl: '' }, repository,
    reviews: { nodes: dates.map((submittedAt) => ({ submittedAt, state: 'APPROVED' })) },
  });
  const recap = buildUserRecap(raw({ reviews: list(reviewed('2026-02-01T00:00:00Z', '2026-02-02T00:00:00Z'), reviewed('2025-02-01T00:00:00Z')) }), period);
  assert.equal(recap.reviews.pulls, 1);
  assert.deepEqual(recap.reviews.authors.top.map((p) => [p.name, p.pulls]), [['bob', 1]]);
  assert.equal(recap.activity.total, 2);
});

test('merge commits are skipped and repos combine every kind of work', () => {
  const recap = buildUserRecap(raw({
    pulls: list(pull()),
    commits: list(commit('2026-03-02T10:00:00Z'), commit('2026-03-02T10:00:00Z', { parents: { totalCount: 2 } })),
  }), period);
  assert.equal(recap.commits.total, 1);
  assert.deepEqual(recap.repos.top, [{ name: 'api', isPrivate: true, merged: 1, commits: 1, reviewed: 0 }]);
  assert.equal(recap.repos.privateCount, 1);
});

test('reviewers exclude the author and bots; other orgs are listed', () => {
  const by = (login, __typename = 'User') => ({ author: { login, __typename, avatarUrl: '' } });
  const recap = buildUserRecap(raw({ pulls: list(pull({ reviews: { nodes: [by('ada'), by('bob'), by('bob'), by('ci', 'Bot'), { author: null }] } })) }), period);
  assert.deepEqual(recap.reviewers.top.map((p) => [p.name, p.pulls]), [['bob', 1]]);
  assert.deepEqual(recap.otherOrgs, ['other']);
});

test('a person with no activity still builds', () => {
  const recap = buildUserRecap(raw(), period);
  assert.equal(recap.personality.id, 'steady');
  assert.equal(recap.pulls.medianHours, null);
  assert.equal(recap.timezone, null);
});
