import { CARD_COLORS } from './card.js';
import { heatmap, ranking } from './charts.js';
import { h } from './dom.js';
import { compact, count, day, duration, hour, monthName, percent, plural } from './format.js';
import {
  avatarImage, cardSlide, churnPanel, churnStats, cmd, facts, fine, hero, heroText, hourlyPanel, lead, monthlyPanel, more, panel, periodLine,
  personalitySlide, range, sampleNote, searchRange, solo, split, threadList, versusLastYear, yearLabel,
} from './slide-kit.js';

const MIN_TYPED_COMMITS = 10;
const MIN_TYPE_COVERAGE = 0.2;

function monthlyTotals(days) {
  const totals = new Array(12).fill(0);
  for (const { date, count: value } of days) totals[Number(date.slice(5, 7)) - 1] += value;
  return totals;
}

function comparison({ commits, period }) {
  const versus = versusLastYear(commits.allIncludingMerges, commits.previousIncludingMerges, period);
  return versus && `Activity on the branch is ${versus}.`;
}

function cardModel(r) {
  const [owner, name] = r.repo.name.split('/');
  const top = r.people.top[0];
  return {
    year: r.period.year, kicker: `${owner}/`, title: name, fileName: `${owner}-${name}-${r.period.year}-recap.png`,
    stats: [
      ['commits', compact(r.commits.total), CARD_COLORS.mint],
      ['people', compact(r.people.count), CARD_COLORS.pink],
      ['PRs merged', compact(r.pulls.merged), CARD_COLORS.sun],
      r.pulls.medianHours === null ? ['issues closed', compact(r.issues.closed), CARD_COLORS.sky] : ['median merge', duration(r.pulls.medianHours), CARD_COLORS.sky],
      ['releases', compact(r.releases.total), CARD_COLORS.coral],
      r.rhythm.streak ? ['day streak', compact(r.rhythm.streak.length), CARD_COLORS.mint] : ['stars today', compact(r.repo.stars), CARD_COLORS.mint],
      ...churnStats(r.churn),
    ],
    credit: top ? `Top contributor: ${top.name} (${percent(top.commits / r.people.humanCommits)})` : r.repo.name,
    personality: r.personality,
  };
}

const hasCommits = (r) => r.commits.total > 0;

const SLIDES = [
  {
    id: 'intro', theme: 'violet',
    render: (r) => solo(
      cmd(`git clone ${r.repo.url}.git`),
      h('div', { class: 'intro-id' }, avatarImage(r.repo.avatarUrl), r.repo.name),
      heroText(`${r.period.year} has been compiled.`),
      more(periodLine(r.period)),
      fine('Tap or use the arrow keys to move. Press space to pause.')),
  },
  {
    id: 'commits', theme: 'mint', when: hasCommits,
    render: (r) => split([
      cmd(`git rev-list --count --no-merges ${range(r)} ${r.repo.branch}`),
      hero(r.commits.total, { suffix: r.commits.sampled ? '+' : '' }),
      lead(`${r.commits.total === 1 ? 'commit' : 'commits'} landed on ${r.repo.branch}`),
      more(comparison(r)),
      fine(sampleNote(r.commits.sampled, 'commits') ?? (r.commits.merges ? `Not counting ${plural(r.commits.merges, 'merge commit')}.` : null)),
    ], monthlyPanel('Commits per month', monthlyTotals(r.days), 'commit')),
  },
  {
    id: 'churn', theme: 'night', when: hasCommits,
    render: (r) => {
      const { additions, deletions, biggest } = r.churn;
      const net = additions - deletions;
      return split([
        cmd(`git log --shortstat --no-merges ${range(r)}`),
        hero(Math.abs(net), { prefix: net < 0 ? '−' : '+' }),
        lead(net < 0 ? 'The codebase got smaller. Somebody cleaned house.' : 'net lines, after all the adding and deleting'),
        fine('Counts every file in every commit, including lockfiles, vendored and generated code.'),
      ], churnPanel(r.churn, biggest && {
        label: `Biggest commit, ${biggest.oid}: ${plural(biggest.size, 'line')} touched`, title: biggest.headline,
      }));
    },
  },
  {
    id: 'streak', theme: 'sun', when: hasCommits,
    render: (r) => {
      const { streak, busiestDay, activeDays, quietest } = r.rhythm;
      return split([
        cmd(`git log --format=%cs ${range(r)} | uniq -c`),
        hero(streak.length),
        lead(`${streak.length === 1 ? 'day' : 'days'} in a row: the longest commit streak`),
        more(streak.length > 1 ? `${day(streak.start)} to ${day(streak.end)}. The busiest single day was ${day(busiestDay.date)}, with ${plural(busiestDay.count, 'commit')}.`
          : `The busiest single day was ${day(busiestDay.date)}, with ${plural(busiestDay.count, 'commit')}.`),
        fine(`Active on ${plural(activeDays, 'day')}.${quietest ? ` Longest quiet spell: ${plural(quietest.length, 'day')}.` : ''}`),
      ], panel('Commits per day (UTC)', heatmap(r.days, `Daily commits. Busiest ${day(busiestDay.date)} with ${busiestDay.count}. Active on ${activeDays} of ${r.days.length} days.`)));
    },
  },
  {
    id: 'clock', theme: 'sky', when: hasCommits,
    render: (r) => {
      const { hours, peakHour, peakWeekday, peakWeekdayShare, nightShare } = r.rhythm;
      return split([
        cmd(`git log --format=%ad --date=format:%H ${range(r)} | sort | uniq -c`),
        heroText(hour(peakHour)),
        lead('is when this repo hits its stride'),
        more(`${peakWeekday} is the biggest day, with ${percent(peakWeekdayShare)} of commits. ${percent(nightShare)} landed between 10 pm and 5 am.`),
        fine("Hours are on each author's own clock."),
      ], hourlyPanel('Commits by hour of day', hours, 'commit'));
    },
  },
  {
    id: 'people', theme: 'pink', when: (r) => r.people.top.length > 0,
    render: (r) => {
      const { top, count: total, humanCommits, bots, botShare } = r.people;
      return split([
        cmd(`git shortlog -sn --no-merges ${range(r)}`),
        heroText(top[0].name),
        lead(total === 1 ? `wrote all ${plural(top[0].commits, 'commit')}. A solo act.` : `topped the chart with ${percent(top[0].commits / humanCommits)} of commits`),
        more(total > 1 ? `${plural(total, 'person', 'people')} committed in ${yearLabel(r)}.` : null),
        bots.length > 0 && fine(`Bots added another ${percent(botShare)}: ${bots.map((bot) => `${bot.name} (${count(bot.commits)})`).join(', ')}.`),
      ], panel('Top contributors by commits', ranking(top.map((person) => ({
        name: person.name, avatarUrl: person.avatarUrl, value: person.commits, label: count(person.commits),
        tip: `+${count(person.additions)} −${count(person.deletions)} lines`,
      })))));
    },
  },
  {
    id: 'types', theme: 'coral', when: (r) => r.types.classified >= MIN_TYPED_COMMITS && r.types.coverage >= MIN_TYPE_COVERAGE,
    render: (r) => split([
      cmd(`git log --format=%s ${range(r)} | cut -d: -f1`),
      heroText(`${r.types.top[0].type}:`),
      lead(`Top genre, at ${percent(r.types.top[0].share)} of typed commits`),
      fine(`Read from conventional-commit prefixes, which ${percent(r.types.coverage)} of commits used.`),
    ], panel('Commit types', ranking(r.types.top.map(({ type, count: value, share }) => ({
      name: type, value, label: count(value), tip: `${percent(share)} of typed commits`,
    })), { kind: 'plain' }))),
  },
  {
    id: 'pulls', theme: 'violet', when: (r) => r.pulls.merged > 0,
    render: (r) => {
      const { merged, opened, medianHours, sameDayShare, fastest, slowest, timedCount, sampled } = r.pulls;
      return split([
        cmd(`gh pr list --state merged --search "merged:${searchRange(r)}"`),
        hero(merged),
        lead(`pull ${merged === 1 ? 'request' : 'requests'} merged`),
        more(`${plural(opened, 'pull request')} opened over the same stretch.`),
        fine(sampleNote(sampled, 'pull requests')),
      ], panel('From opened to merged', timedCount > 0 ? facts([
        ['Median time to merge', duration(medianHours), `${percent(sameDayShare)} merged within 24 hours`],
        ['Fastest', duration(fastest.hours), `#${fastest.number} ${fastest.title}`],
        timedCount > 1 && ['Slowest', duration(slowest.hours), `#${slowest.number} ${slowest.title}`],
      ]) : h('p', {}, 'Every merged pull request came from a bot.'),
      timedCount > 0 && timedCount < merged && h('p', { class: 'fine', style: 'margin-top:20px;color:var(--muted)' }, `Timing covers ${plural(timedCount, 'pull request')} opened by people.`)));
    },
  },
  {
    id: 'reviewers', theme: 'sun', when: (r) => r.pulls.reviewers.length > 0,
    render: (r) => {
      const [top] = r.pulls.reviewers;
      return split([
        cmd(`gh pr list --state merged --search "merged:${searchRange(r)}" --json reviews`),
        heroText(top.name),
        lead(`kept the gate: ${plural(top.pulls, 'merged pull request')} reviewed`),
        more('LGTM is a love language.'),
        fine('Counts pull requests reviewed, not comments. Self-reviews and bots are left out.'),
        fine(sampleNote(r.pulls.sampled, 'pull requests')),
      ], panel('Top reviewers by pull requests', ranking(r.pulls.reviewers.map((person) => ({
        name: person.name, avatarUrl: person.avatarUrl, value: person.pulls, label: count(person.pulls),
        tip: `${percent(person.pulls / r.pulls.sampleSize)} of ${r.pulls.sampled ? 'sampled' : 'merged'} pull requests`,
      })))));
    },
  },
  {
    id: 'discussions', theme: 'mint', when: (r) => r.discussions.length > 0,
    render: (r) => split([
      cmd(`gh search issues --repo ${r.repo.name} --include-prs --sort comments`),
      hero(r.discussions[0].comments),
      lead(`${r.discussions[0].comments === 1 ? 'comment' : 'comments'} on the thread everyone had on repeat`),
      fine(`Issues and pull requests opened in ${yearLabel(r)}. Bot comments count too.`),
    ], threadList(r.discussions, (thread) => `by ${thread.author}`)),
  },
  {
    id: 'issues', theme: 'coral', when: (r) => r.issues.opened + r.issues.closed > 0,
    render: (r) => {
      const { opened, closed } = r.issues;
      const gap = closed - opened;
      const verdict = gap === 0 ? 'Perfect balance.'
        : gap > 0 ? `The backlog shrank by ${count(gap)}.` : `The backlog grew by ${count(-gap)}.`;
      return split([
        cmd(`gh issue list --state closed --search "closed:${searchRange(r)}"`),
        hero(closed),
        lead(`${closed === 1 ? 'issue' : 'issues'} closed`),
        more(verdict),
        fine('Closed issues include ones opened in earlier years.'),
      ], panel('Issues', ranking([
        { name: 'Opened', value: opened, label: count(opened) },
        { name: 'Closed', value: closed, label: count(closed) },
      ], { kind: 'pair' })));
    },
  },
  {
    id: 'releases', theme: 'sky', when: (r) => r.releases.total > 0,
    render: (r) => {
      const { total, stable, prereleases, latest, list } = r.releases;
      const start = Date.UTC(r.period.year, 0, 1);
      const span = Date.UTC(r.period.year + 1, 0, 1) - start;
      const position = (iso) => `${((Date.parse(iso) - start) / span) * 100}%`;
      return split([
        cmd('gh release list --exclude-drafts'),
        hero(total),
        lead(`${total === 1 ? 'release' : 'releases'} shipped`),
        more(prereleases > 0 ? `${count(stable)} stable, ${count(prereleases)} pre-release.` : null),
      ], panel('Release timeline',
        prereleases > 0 && h('div', { class: 'legend' }, h('span', {}, 'Stable'), h('span', { class: 'pre' }, 'Pre-release')),
        h('div', { class: 'tags' },
          list.map((release) => h('a', {
            class: release.isPrerelease ? 'pre' : '', href: release.url, target: '_blank', rel: 'noopener', tabindex: -1,
            'aria-label': release.tagName, vars: { x: position(release.publishedAt) }, 'data-tip': `${release.tagName}, ${day(release.publishedAt)}`,
          })),
          [0, 3, 6, 9].map((m) => h('span', { vars: { x: `${(m / 12) * 100}%` } }, monthName(m)))),
        facts([['Latest version', latest]])));
    },
  },
  {
    id: 'languages', theme: 'pink', when: (r) => r.languages.length > 0,
    render: (r) => split([
      cmd(`gh api repos/${r.repo.name}/languages`),
      heroText(r.languages[0].name),
      lead(`The native tongue: ${percent(r.languages[0].share)} of the code`),
      fine('A snapshot of the repository today, by bytes.'),
    ], panel('Languages', ranking(r.languages.map(({ name, share }) => ({ name, value: share, label: percent(share) })), { kind: 'plain' }))),
  },
  {
    id: 'community', theme: 'sun', when: (r) => r.repo.stars > 0 || r.newForks.count > 0,
    render: (r) => {
      const age = r.period.year - Number(r.repo.createdAt.slice(0, 4));
      return split([
        cmd(`gh repo view ${r.repo.name} --json stargazerCount,forkCount`),
        hero(r.repo.stars),
        lead(`${r.repo.stars === 1 ? 'star' : 'stars'} today`),
        fine('The live total right now, not the year’s gain: GitHub’s API did not give star dates.'),
      ], panel('The fan club', facts([
        [`New forks in ${yearLabel(r)}`, `${count(r.newForks.count)}${r.newForks.sampled ? '+' : ''}`],
        ['Forks in total', count(r.repo.forks)],
        ['On GitHub since', r.repo.createdAt.slice(0, 4), age > 0 ? `${plural(age, 'year')} old in ${r.period.year}` : 'New this year'],
      ])));
    },
  },
  {
    id: 'personality', theme: 'violet', when: hasCommits,
    render: (r) => personalitySlide(r.personality, 'Your repo’s personality is'),
  },
  {
    id: 'card', theme: 'night', final: true,
    render: (r, actions) => cardSlide(cardModel(r), {
      command: `git tag ${r.period.year}-recap && git push --tags`,
      summary: `${r.repo.name}, ${yearLabel(r)}, on one card.`,
      caution: r.repo.isPrivate ? 'This repository is private. The card includes its name and stats, so check before you post it.' : null,
      exitLabel: 'Pick another repo',
    }, actions),
  },
];

export const repoSlides = (recap) => SLIDES.filter((slide) => !slide.when || slide.when(recap));
