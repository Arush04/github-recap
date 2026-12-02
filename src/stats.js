const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const CONVENTIONAL = /^(\w+)(?:\([^)]*\))?!?:\s/;
const TYPE_ALIASES = { feature: 'feat', bugfix: 'fix', hotfix: 'fix', doc: 'docs', tests: 'test', deps: 'chore' };
const KNOWN_TYPES = new Set(['feat', 'fix', 'docs', 'chore', 'refactor', 'test', 'perf', 'ci', 'build', 'style', 'revert']);
const BOT_NAMES = /\[bot\]$|^(dependabot|renovate|github-actions|copilot|web-flow)$/i;

export const sumBy = (items, pick) => items.reduce((total, item) => total + pick(item), 0);
export const share = (part, whole) => (whole > 0 ? part / whole : 0);

export const isBot = (name, typename) => typename === 'Bot' || BOT_NAMES.test(name ?? '');

export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function classifyCommit(headline) {
  const match = CONVENTIONAL.exec(headline);
  if (!match) return null;
  const raw = match[1].toLowerCase();
  const type = TYPE_ALIASES[raw] ?? raw;
  return KNOWN_TYPES.has(type) ? type : null;
}

/**
 * Commits made under an unlinked email carry only a name. Fold them into the
 * linked account with the same name or email so nobody is ranked twice.
 */
export function rankContributors(commits) {
  const loginByAlias = new Map();
  for (const { author } of commits) {
    if (!author?.user) continue;
    if (author.email) loginByAlias.set(author.email.toLowerCase(), author.user);
    if (author.name) loginByAlias.set(author.name.toLowerCase(), author.user);
  }

  const people = new Map();
  for (const { author, additions, deletions } of commits) {
    const name = author?.name ?? 'unknown';
    const user = author?.user
      ?? loginByAlias.get(author?.email?.toLowerCase())
      ?? loginByAlias.get(name.toLowerCase());
    const key = user?.login ?? name;
    const person = people.get(key) ?? {
      name: key, avatarUrl: user?.avatarUrl ?? null, isBot: isBot(key) || isBot(name), commits: 0, additions: 0, deletions: 0,
    };
    person.commits += 1;
    person.additions += additions;
    person.deletions += deletions;
    people.set(key, person);
  }
  return [...people.values()].sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name));
}

export function dailyCounts(timestamps, { since, until }) {
  const days = [];
  const counts = new Map();
  for (const timestamp of timestamps) {
    const date = timestamp.slice(0, 10);
    counts.set(date, (counts.get(date) ?? 0) + 1);
  }
  const last = until.slice(0, 10);
  for (let time = Date.parse(since); ; time += DAY_MS) {
    const date = new Date(time).toISOString().slice(0, 10);
    if (date > last) break;
    days.push({ date, count: counts.get(date) ?? 0 });
  }
  return days;
}

export function longestRun(days, matches) {
  let best = null;
  let start = null;
  let length = 0;
  for (const day of days) {
    if (!matches(day)) { length = 0; continue; }
    if (length === 0) start = day.date;
    length += 1;
    if (!best || length > best.length) best = { length, start, end: day.date };
  }
  return best;
}

/** Hour and weekday on the author's own clock, read from the UTC offset git stored. */
export function localClock(timestamp) {
  const [year, month, day] = timestamp.slice(0, 10).split('-').map(Number);
  return { hour: Number(timestamp.slice(11, 13)), weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

/** `timestamps` carry local wall-clock time; `days` are the daily totals for the same events. */
export function summarizeRhythm(timestamps, days) {
  const hours = new Array(24).fill(0);
  const weekdays = new Array(7).fill(0);
  for (const timestamp of timestamps) {
    const { hour, weekday } = localClock(timestamp);
    hours[hour] += 1;
    weekdays[weekday] += 1;
  }
  const total = timestamps.length;
  const nightCommits = sumBy(hours.filter((_, hour) => hour >= 22 || hour < 5), (count) => count);
  const peakWeekday = weekdays.indexOf(Math.max(...weekdays));
  return {
    hours,
    weekdays,
    peakHour: hours.indexOf(Math.max(...hours)),
    peakWeekday: WEEKDAYS[peakWeekday],
    peakWeekdayShare: share(weekdays[peakWeekday], total),
    nightShare: share(nightCommits, total),
    weekendShare: share(weekdays[0] + weekdays[6], total),
    busiestDay: days.reduce((best, day) => (day.count > best.count ? day : best), days[0]),
    activeDays: days.filter((day) => day.count > 0).length,
    streak: longestRun(days, (day) => day.count > 0),
    quietest: longestRun(days, (day) => day.count === 0),
  };
}

export function summarizeTypes(headlines) {
  const counts = new Map();
  for (const headline of headlines) {
    const type = classifyCommit(headline);
    if (type) counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  const classified = sumBy([...counts.values()], (count) => count);
  return {
    classified,
    coverage: share(classified, headlines.length),
    top: [...counts].map(([type, count]) => ({ type, count, share: share(count, classified) }))
      .sort((a, b) => b.count - a.count).slice(0, 6),
  };
}

function summarizePulls(pulls, opened) {
  const human = pulls.nodes.filter((pull) => !isBot(pull.author?.login, pull.author?.__typename));
  const timed = human.map((pull) => ({
    number: pull.number,
    title: pull.title,
    url: pull.url,
    author: pull.author?.login ?? 'ghost',
    hours: (Date.parse(pull.mergedAt) - Date.parse(pull.createdAt)) / HOUR_MS,
  })).sort((a, b) => a.hours - b.hours);

  const reviewers = new Map();
  for (const pull of pulls.nodes) {
    const authors = new Map();
    for (const { author } of pull.reviews.nodes) {
      const isSelf = author?.login === pull.author?.login;
      if (author && !isSelf && !isBot(author.login, author.__typename)) authors.set(author.login, author);
    }
    for (const [login, author] of authors) {
      const entry = reviewers.get(login) ?? { name: login, avatarUrl: author.avatarUrl, pulls: 0 };
      entry.pulls += 1;
      reviewers.set(login, entry);
    }
  }

  return {
    opened,
    merged: pulls.total,
    sampled: pulls.truncated,
    sampleSize: pulls.nodes.length,
    timedCount: timed.length,
    medianHours: median(timed.map((pull) => pull.hours)),
    sameDayShare: share(timed.filter((pull) => pull.hours <= 24).length, timed.length),
    fastest: timed[0] ?? null,
    slowest: timed.at(-1) ?? null,
    reviewers: [...reviewers.values()].sort((a, b) => b.pulls - a.pulls || a.name.localeCompare(b.name)).slice(0, 5),
  };
}

function topDiscussions({ topIssues, topPrs }) {
  const toEntry = (kind, node, comments) => ({
    kind, number: node.number, title: node.title, url: node.url, author: node.author?.login ?? 'ghost', comments,
  });
  const visible = (nodes) => nodes.filter((node) => node?.number);
  return [
    ...visible(topIssues.nodes).map((node) => toEntry('issue', node, node.comments.totalCount)),
    ...visible(topPrs.nodes).map((node) => toEntry('pr', node, node.totalCommentsCount)),
  ].filter((entry) => entry.comments > 0).sort((a, b) => b.comments - a.comments).slice(0, 5);
}

function summarizeReleases(nodes, { since, until }) {
  const shipped = nodes.filter((release) => {
    const published = release.publishedAt && Date.parse(release.publishedAt);
    return !release.isDraft && published >= Date.parse(since) && published <= Date.parse(until);
  }).sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
  const stable = shipped.filter((release) => !release.isPrerelease);
  return {
    total: shipped.length,
    stable: stable.length,
    prereleases: shipped.length - stable.length,
    first: shipped[0]?.tagName ?? null,
    latest: (stable.at(-1) ?? shipped.at(-1))?.tagName ?? null,
    list: shipped.map(({ tagName, url, publishedAt, isPrerelease }) => ({ tagName, url, publishedAt, isPrerelease })),
  };
}

function summarizeLanguages({ totalSize, edges }) {
  return edges.map(({ size, node }) => ({ name: node.name, share: share(size, totalSize) })).slice(0, 6);
}

export const percent = (value) => `${Math.round(value * 100)}%`;

/** Each trait is scored against the point where it becomes notable; the strongest wins. */
export function pickPersonality(recap) {
  const { commits, rhythm, types, pulls, releases, people, churn } = recap;
  if (commits.total === 0) {
    return { id: 'idle', name: 'The Idle Process', line: 'Sleeping, not terminated.', evidence: 'no commits on the default branch' };
  }
  const typeShare = (type) => (types.coverage >= 0.3 ? types.top.find((t) => t.type === type)?.share ?? 0 : 0);
  const topShare = share(people.top[0]?.commits ?? 0, people.humanCommits);
  const candidates = [
    { id: 'night', name: 'The Night Daemon', line: 'Runs in the background. Does its best work while everyone else sleeps.',
      score: rhythm.nightShare / 0.22, evidence: `${percent(rhythm.nightShare)} of commits landed between 10 pm and 5 am` },
    { id: 'weekend', name: 'The Weekend Cron', line: 'Scheduled for Saturday. Never misses a run.',
      score: rhythm.weekendShare / 0.24, evidence: `${percent(rhythm.weekendShare)} of commits came on a weekend` },
    { id: 'fixer', name: 'The Exterminator', line: 'Sees a stack trace, rolls up its sleeves.',
      score: typeShare('fix') / 0.4, evidence: `${percent(typeShare('fix'))} of typed commits were fixes` },
    { id: 'builder', name: 'The Feature Factory', line: 'Always one more thing on the branch.',
      score: typeShare('feat') / 0.38, evidence: `${percent(typeShare('feat'))} of typed commits were features` },
    { id: 'collector', name: 'The Garbage Collector', line: 'The best code is the code that got deleted.',
      score: share(churn.deletions, churn.additions) / 1, evidence: `${percent(share(churn.deletions, churn.additions + churn.deletions))} of changed lines were deletions` },
    { id: 'train', name: 'The Release Train', line: 'Departs on time, whether or not you are on it.',
      score: releases.stable / 18, evidence: `${releases.stable} stable releases` },
    { id: 'forward', name: 'The Fast-Forward', line: 'No conflicts. No waiting. Straight to main.',
      score: pulls.timedCount >= 10 && pulls.medianHours > 0 ? Math.min(6 / pulls.medianHours, 2.5) : 0,
      evidence: pulls.medianHours === null ? '' : `half of all pull requests merged within ${formatHours(pulls.medianHours)}` },
    { id: 'solo', name: 'The Single Thread', line: 'One core, pinned at 100%.',
      score: topShare / 0.6, evidence: `${people.top[0]?.name ?? 'One person'} wrote ${percent(topShare)} of human commits` },
    { id: 'swarm', name: 'The Distributed System', line: 'No single point of failure in sight.',
      score: people.count / 40, evidence: `${people.count} people committed` },
    { id: 'autopilot', name: 'The Autopilot', line: 'The humans are mostly here to approve.',
      score: people.botShare / 0.3, evidence: `${percent(people.botShare)} of commits came from bots` },
  ];
  return strongestTrait(candidates, `active on ${rhythm.activeDays} days with ${commits.total} commits`);
}

export function strongestTrait(candidates, steadyEvidence) {
  const best = candidates.reduce((top, candidate) => (candidate.score > top.score ? candidate : top));
  if (best.score >= 1) return { id: best.id, name: best.name, line: best.line, evidence: best.evidence };
  return { id: 'steady', name: 'The Steady State', line: 'Balanced load, predictable latency, no drama.', evidence: steadyEvidence };
}

export function formatHours(hours) {
  const plural = (value, unit) => `${value} ${unit}${value === 1 ? '' : 's'}`;
  if (hours < 1) return plural(Math.max(1, Math.round(hours * 60)), 'minute');
  if (hours < 48) return plural(Math.round(hours), 'hour');
  return plural(Math.round(hours / 24), 'day');
}

export function buildRecap({ repository, commits: rawCommits, pulls: rawPulls, counts, releases, forks }, period) {
  // A merge commit repeats its branch's line counts, so it would double the churn.
  const commits = rawCommits.nodes.filter((commit) => commit.parents.totalCount < 2);
  const target = repository.defaultBranchRef?.target;
  const days = dailyCounts(commits.map((commit) => commit.committedDate), period);
  const contributors = rankContributors(commits);
  const humans = contributors.filter((person) => !person.isBot);
  const bots = contributors.filter((person) => person.isBot);
  const biggest = commits.reduce((best, commit) => {
    const size = commit.additions + commit.deletions;
    return !best || size > best.size ? { size, headline: commit.messageHeadline, oid: commit.oid.slice(0, 7) } : best;
  }, null);
  const inPeriod = (iso) => Date.parse(iso) >= Date.parse(period.since) && Date.parse(iso) <= Date.parse(period.until);

  const recap = {
    period,
    generatedAt: new Date().toISOString(),
    repo: {
      name: repository.nameWithOwner,
      description: repository.description,
      url: repository.url,
      isPrivate: repository.isPrivate,
      createdAt: repository.createdAt,
      avatarUrl: repository.owner.avatarUrl,
      branch: repository.defaultBranchRef?.name ?? null,
      stars: repository.stargazerCount,
      forks: repository.forkCount,
    },
    commits: {
      total: commits.length,
      merges: rawCommits.nodes.length - commits.length,
      sampled: rawCommits.truncated,
      allIncludingMerges: target?.current?.totalCount ?? 0,
      previousIncludingMerges: target?.previous?.totalCount ?? 0,
    },
    churn: { additions: sumBy(commits, (c) => c.additions), deletions: sumBy(commits, (c) => c.deletions), biggest },
    days,
    rhythm: summarizeRhythm(commits.map((commit) => commit.author?.date ?? commit.committedDate), days),
    types: summarizeTypes(commits.map((commit) => commit.messageHeadline)),
    people: {
      count: humans.length,
      humanCommits: sumBy(humans, (p) => p.commits),
      top: humans.slice(0, 5),
      bots: bots.slice(0, 3).map(({ name, commits: count }) => ({ name, commits: count })),
      botShare: share(sumBy(bots, (p) => p.commits), commits.length),
    },
    pulls: summarizePulls(rawPulls, counts.prsOpened.issueCount),
    issues: { opened: counts.opened.issueCount, closed: counts.closed.issueCount },
    discussions: topDiscussions(counts),
    releases: summarizeReleases(releases.nodes, period),
    languages: summarizeLanguages(repository.languages),
    newForks: { count: forks.nodes.filter((fork) => inPeriod(fork.createdAt)).length, sampled: forks.truncated },
  };
  return { ...recap, personality: pickPersonality(recap) };
}
