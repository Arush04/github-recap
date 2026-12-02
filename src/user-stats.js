import {
  dailyCounts, formatHours, isBot, median, percent, share, strongestTrait, sumBy, summarizeRhythm, summarizeTypes,
} from './stats.js';
import { toTimestamp } from './period.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const TOP = 5;

const byCount = (key) => (a, b) => b[key] - a[key] || a.name.localeCompare(b.name);

function offsetMinutes(timestamp) {
  const match = /([+-])(\d{2}):(\d{2})$/.exec(timestamp);
  if (!match) return 0;
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
}

/**
 * Pull requests and reviews are stamped in UTC, but commits keep the author's
 * offset. The most common one stands in for the person's timezone.
 */
export function usualOffset(commits) {
  const counts = new Map();
  for (const { author } of commits) {
    if (!author?.date) continue;
    const offset = offsetMinutes(author.date);
    counts.set(offset, (counts.get(offset) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

const toLocal = (iso, offset) => toTimestamp(new Date(Date.parse(iso) + offset * MINUTE_MS));

export function offsetLabel(offset) {
  const sign = offset < 0 ? '-' : '+';
  const minutes = Math.abs(offset) % 60;
  const hours = Math.floor(Math.abs(offset) / 60);
  return `UTC${sign}${hours}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''}`;
}

/** Local days for the period, without spilling into the next year. */
function localPeriod({ year, since, until }, offset) {
  const lastSecond = `${year}-12-31T23:59:59Z`;
  const localUntil = toLocal(until, offset);
  return { since, until: localUntil < lastSecond ? localUntil : lastSecond };
}

function tally(entries, limit = TOP) {
  const people = new Map();
  for (const { login, avatarUrl } of entries) {
    const person = people.get(login) ?? { name: login, avatarUrl, pulls: 0 };
    person.pulls += 1;
    people.set(login, person);
  }
  return { count: people.size, top: [...people.values()].sort(byCount('pulls')).slice(0, limit) };
}

function summarizeRepos(merged, commits, reviews) {
  const repos = new Map();
  const entry = (repository) => {
    const found = repos.get(repository.nameWithOwner) ?? {
      name: repository.name, isPrivate: repository.isPrivate, merged: 0, commits: 0, reviewed: 0,
    };
    repos.set(repository.nameWithOwner, found);
    return found;
  };
  for (const pull of merged) entry(pull.repository).merged += 1;
  for (const commit of commits) entry(commit.repository).commits += 1;
  for (const review of reviews) entry(review.repository).reviewed += 1;
  const list = [...repos.values()].sort((a, b) => b.merged - a.merged || b.commits - a.commits || b.reviewed - a.reviewed || a.name.localeCompare(b.name));
  // Rank by merged work; fall back to all work for people who merged nothing.
  const isRanked = merged.length > 0 ? (repo) => repo.merged > 0 : () => true;
  return { count: list.length, privateCount: list.filter((repo) => repo.isPrivate).length, top: list.filter(isRanked).slice(0, TOP) };
}

function summarizeMerged(merged) {
  const timed = merged.map((pull) => ({
    number: pull.number, title: pull.title, repo: pull.repository.name,
    hours: (Date.parse(pull.mergedAt) - Date.parse(pull.createdAt)) / HOUR_MS,
    size: pull.additions + pull.deletions,
  })).sort((a, b) => a.hours - b.hours);
  return {
    medianHours: median(timed.map((pull) => pull.hours)),
    sameDayShare: share(timed.filter((pull) => pull.hours <= 24).length, timed.length),
    fastest: timed[0] ?? null,
    slowest: timed.at(-1) ?? null,
    medianSize: median(timed.map((pull) => pull.size)),
    biggest: timed.reduce((best, pull) => (!best || pull.size > best.size ? pull : best), null),
  };
}

function summarizeLanguages(merged) {
  const counts = new Map();
  for (const { repository } of merged) {
    const name = repository.primaryLanguage?.name;
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const total = sumBy([...counts.values()], (value) => value);
  return [...counts].map(([name, count]) => ({ name, count, share: share(count, total) }))
    .sort(byCount('count')).slice(0, 6);
}

function summarizeReviews(nodes, inPeriod) {
  const reviewed = nodes
    .map((pull) => ({ ...pull, submitted: pull.reviews.nodes.filter((review) => review.submittedAt && inPeriod(review.submittedAt)) }))
    .filter((pull) => pull.submitted.length > 0);
  const hasState = (state) => reviewed.filter((pull) => pull.submitted.some((review) => review.state === state)).length;
  const authors = reviewed.map((pull) => pull.author).filter((author) => author && !isBot(author.login, author.__typename));
  return {
    reviewed,
    summary: { pulls: reviewed.length, approved: hasState('APPROVED'), changesRequested: hasState('CHANGES_REQUESTED'), authors: tally(authors) },
  };
}

function summarizeReviewers(merged, login) {
  return tally(merged.flatMap((pull) => {
    const unique = new Map();
    for (const { author } of pull.reviews.nodes) {
      if (author && author.login !== login && !isBot(author.login, author.__typename)) unique.set(author.login, author);
    }
    return [...unique.values()];
  }));
}

function topDiscussions(pulls, issues) {
  const entry = (kind, node, comments) => ({
    kind, number: node.number, title: node.title, url: node.url, repo: node.repository.name, comments,
  });
  return [
    ...pulls.map((pull) => entry('pr', pull, pull.totalCommentsCount)),
    ...issues.map((issue) => entry('issue', issue, issue.comments.totalCount)),
  ].filter((item) => item.comments > 0).sort((a, b) => b.comments - a.comments).slice(0, TOP);
}

export function pickUserPersonality({ pulls, rhythm, types, reviews, repos, churn }) {
  const typeShare = (type) => (types.coverage >= 0.3 ? types.top.find((t) => t.type === type)?.share ?? 0 : 0);
  const hasSample = pulls.merged >= 10;
  const topRepoShare = share(repos.top[0]?.merged ?? 0, pulls.merged);
  return strongestTrait([
    { id: 'night', name: 'The Night Daemon', line: 'Runs in the background. Does its best work while everyone else sleeps.',
      score: rhythm.nightShare / 0.22, evidence: `${percent(rhythm.nightShare)} of activity fell between 10 pm and 5 am` },
    { id: 'weekend', name: 'The Weekend Cron', line: 'Scheduled for Saturday. Never misses a run.',
      score: rhythm.weekendShare / 0.2, evidence: `${percent(rhythm.weekendShare)} of activity came on a weekend` },
    { id: 'fixer', name: 'The Exterminator', line: 'Sees a stack trace, rolls up its sleeves.',
      score: hasSample ? typeShare('fix') / 0.4 : 0, evidence: `${percent(typeShare('fix'))} of typed pull requests were fixes` },
    { id: 'builder', name: 'The Feature Factory', line: 'Always one more thing on the branch.',
      score: hasSample ? typeShare('feat') / 0.4 : 0, evidence: `${percent(typeShare('feat'))} of typed pull requests were features` },
    { id: 'gate', name: 'The Gatekeeper', line: 'Nothing reaches main without a second pair of eyes.',
      score: reviews.pulls >= 10 ? Math.min(share(reviews.pulls, Math.max(pulls.merged, 1)), 2) : 0, evidence: `reviewed ${reviews.pulls} pull requests and merged ${pulls.merged}` },
    { id: 'mesh', name: 'The Service Mesh', line: 'Connected to everything, all the time.',
      score: repos.count / 14, evidence: `worked across ${repos.count} repositories` },
    { id: 'thread', name: 'The Single Thread', line: 'One core, pinned at 100%.',
      score: hasSample ? topRepoShare / 0.75 : 0, evidence: `${percent(topRepoShare)} of merged pull requests went to one repository` },
    { id: 'forward', name: 'The Fast-Forward', line: 'No conflicts. No waiting. Straight in.',
      score: hasSample && pulls.medianHours > 0 ? Math.min(2 / pulls.medianHours, 1.8) : 0,
      evidence: pulls.medianHours === null ? '' : `half of all pull requests merged within ${formatHours(pulls.medianHours)}` },
    { id: 'collector', name: 'The Garbage Collector', line: 'The best code is the code that got deleted.',
      score: hasSample ? share(churn.deletions, churn.additions) : 0,
      evidence: `${percent(share(churn.deletions, churn.additions + churn.deletions))} of changed lines were deletions` },
    { id: 'machine', name: 'The Merge Machine', line: 'Queue depth: zero. Throughput: maximum.',
      score: pulls.merged / 200, evidence: `${pulls.merged} pull requests merged` },
    { id: 'uptime', name: 'The Uptime Monitor', line: 'Five nines, and then some.',
      score: (rhythm.streak?.length ?? 0) / 14, evidence: `${rhythm.streak?.length ?? 0} active days in a row` },
  ], `active on ${rhythm.activeDays} days with ${pulls.merged} merged pull requests`);
}

export function buildUserRecap(raw, period) {
  const inPeriod = (iso) => Date.parse(iso) >= Date.parse(period.since) && Date.parse(iso) <= Date.parse(period.until);
  const commits = raw.commits.nodes.filter((commit) => commit.parents.totalCount < 2);
  const opened = raw.pulls.nodes.filter((pull) => inPeriod(pull.createdAt));
  const merged = raw.pulls.nodes.filter((pull) => pull.mergedAt && inPeriod(pull.mergedAt));
  const { reviewed, summary: reviews } = summarizeReviews(raw.reviews.nodes, inPeriod);

  const knownOffset = usualOffset(commits);
  const offset = knownOffset ?? 0;
  const timestamps = [
    ...commits.map((commit) => toLocal(commit.committedDate, commit.author?.date ? offsetMinutes(commit.author.date) : offset)),
    ...opened.map((pull) => toLocal(pull.createdAt, offset)),
    ...reviewed.flatMap((pull) => pull.submitted.map((review) => toLocal(review.submittedAt, offset))),
    ...raw.issues.nodes.map((issue) => toLocal(issue.createdAt, offset)),
  ];
  const local = localPeriod(period, offset);
  const days = dailyCounts(timestamps, local);

  const monthlyMerged = new Array(12).fill(0);
  for (const pull of merged) monthlyMerged[Number(toLocal(pull.mergedAt, offset).slice(5, 7)) - 1] += 1;

  const recap = {
    kind: 'user',
    period,
    generatedAt: new Date().toISOString(),
    user: { login: raw.user.login, name: raw.user.name, avatarUrl: raw.user.avatarUrl },
    org: raw.org,
    otherOrgs: raw.orgs.filter((org) => org.login.toLowerCase() !== raw.org.login.toLowerCase()).map((org) => org.login),
    timezone: knownOffset === null ? null : offsetLabel(offset),
    pulls: {
      opened: opened.length,
      merged: merged.length,
      previousMerged: raw.previousMerged,
      monthlyMerged,
      sampled: raw.pulls.truncated,
      ...summarizeMerged(merged),
    },
    commits: { total: commits.length, sampled: raw.commits.truncated },
    churn: { additions: sumBy(merged, (p) => p.additions), deletions: sumBy(merged, (p) => p.deletions) },
    repos: summarizeRepos(merged, commits, reviewed),
    reviews: { ...reviews, sampled: raw.reviews.truncated },
    reviewers: summarizeReviewers(merged, raw.user.login),
    issues: { opened: raw.issues.nodes.length },
    discussions: topDiscussions(opened, raw.issues.nodes),
    types: summarizeTypes(merged.map((pull) => pull.title)),
    languages: summarizeLanguages(merged),
    days,
    activity: { total: timestamps.length },
    rhythm: summarizeRhythm(timestamps, days),
  };
  return { ...recap, personality: pickUserPersonality(recap) };
}
