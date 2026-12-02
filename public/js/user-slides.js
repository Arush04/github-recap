import { CARD_COLORS } from './card.js';
import { heatmap, ranking } from './charts.js';
import { h } from './dom.js';
import { compact, count, day, duration, hour, percent, plural } from './format.js';
import {
  avatarImage, cardSlide, churnPanel, churnStats, cmd, facts, fine, hero, heroText, hourlyPanel, lead, monthlyPanel, more, panel, periodLine,
  personalitySlide, range, searchRange, solo, split, threadList, versusLastYear, yearLabel,
} from './slide-kit.js';

const MIN_TYPED_PULLS = 10;
const MIN_TYPE_COVERAGE = 0.2;
const hasMerged = (r) => r.pulls.merged > 0;

const prSearch = (r) => `gh search prs --owner ${r.org.login} --author ${r.user.login}`;
const clockNote = (r) => (r.timezone ? `In ${r.timezone}, read from the commits.` : 'In UTC, because no commits were found to read a timezone from.');
const capNote = (sampled) => (sampled ? 'A very busy year: this is based on a capped sample.' : null);

function orgButtons(r, onOpenOrg) {
  return r.otherOrgs.map((org) => h('button', { type: 'button', onclick: () => onOpenOrg(org) }, `See ${org}`));
}

function people(title, list, tip) {
  return panel(title, ranking(list.map((person) => ({
    name: person.name, avatarUrl: person.avatarUrl, value: person.pulls, label: count(person.pulls), tip: tip(person),
  }))));
}

function repoTip(repo) {
  return `${plural(repo.merged, 'PR')} merged, ${plural(repo.commits, 'commit')}, ${plural(repo.reviewed, 'PR')} reviewed`;
}

function cardModel(r) {
  return {
    year: r.period.year, kicker: `${r.org.login}/`, title: r.user.login, fileName: `${r.user.login}-${r.org.login}-${r.period.year}-recap.png`,
    stats: [
      ['PRs merged', compact(r.pulls.merged), CARD_COLORS.mint],
      ['PRs reviewed', compact(r.reviews.pulls), CARD_COLORS.pink],
      ['repos', compact(r.repos.count), CARD_COLORS.sun],
      r.pulls.medianHours === null ? ['issues opened', compact(r.issues.opened), CARD_COLORS.sky] : ['median merge', duration(r.pulls.medianHours), CARD_COLORS.sky],
      ['commits', compact(r.commits.total), CARD_COLORS.coral],
      ['day streak', compact(r.rhythm.streak?.length ?? 0), CARD_COLORS.mint],
      ...churnStats(r.churn),
    ],
    // Repository names stay off the card: it is made to be shared, and some are private.
    credit: `Busiest hour: ${hour(r.rhythm.peakHour)}. Busiest day: ${r.rhythm.peakWeekday}.`,
    personality: r.personality,
  };
}

const SLIDES = [
  {
    id: 'intro', theme: 'violet',
    render: (r, { onOpenOrg }) => solo(
      cmd(prSearch(r)),
      h('div', { class: 'intro-id' }, avatarImage(r.user.avatarUrl), `${r.user.login} at ${r.org.name || r.org.login}`),
      heroText(`${r.period.year} has been merged.`),
      more(periodLine(r.period)),
      fine('Covers every repository in the organization that your GitHub login can see. Arrow keys move, space pauses.'),
      r.otherOrgs.length > 0 && h('div', { class: 'actions' }, orgButtons(r, onOpenOrg))),
  },
  {
    id: 'merged', theme: 'mint', when: hasMerged,
    render: (r) => {
      const versus = versusLastYear(r.pulls.merged, r.pulls.previousMerged, r.period);
      return split([
        cmd(`${prSearch(r)} --merged-at ${searchRange(r)}`),
        hero(r.pulls.merged),
        lead(`pull ${r.pulls.merged === 1 ? 'request' : 'requests'} merged across ${r.org.login}`),
        more(versus ? `That is ${versus}.` : null),
        fine(`${plural(r.pulls.opened, 'pull request')} opened over the same stretch. A change merged to several branches counts once per pull request.`),
        fine(capNote(r.pulls.sampled)),
      ], monthlyPanel('Pull requests merged per month', r.pulls.monthlyMerged, 'pull request'));
    },
  },
  {
    id: 'repos', theme: 'pink', when: (r) => r.repos.count > 0,
    render: (r) => {
      const [top] = r.repos.top;
      return split([
        cmd(`${prSearch(r)} --json repository | jq 'group_by(.repository.name)'`),
        heroText(top.name),
        lead(top.merged > 0 ? `Top repo on repeat, with ${percent(top.merged / r.pulls.merged)} of merged pull requests` : 'Top repo on repeat'),
        more(r.repos.count > 1 ? `One of ${plural(r.repos.count, 'repository', 'repositories')} touched by a pull request, commit or review.` : null),
        fine(r.repos.privateCount > 0 ? `${r.repos.privateCount === r.repos.count ? 'All' : count(r.repos.privateCount)} of these ${r.repos.privateCount === 1 ? 'is' : 'are'} private, so mind who sees this slide.` : null),
      ], panel(hasMerged(r) ? 'Top repositories by merged pull requests' : 'Top repositories by commits and reviews', ranking(r.repos.top.map((repo) => {
        const value = hasMerged(r) ? repo.merged : repo.commits + repo.reviewed;
        return { name: repo.name, value, label: count(value), tip: repoTip(repo) };
      }), { kind: 'plain' })));
    },
  },
  {
    id: 'churn', theme: 'night', when: hasMerged,
    render: (r) => {
      const { biggest, medianSize } = r.pulls;
      const net = r.churn.additions - r.churn.deletions;
      return split([
        cmd(`${prSearch(r)} --merged --json number | xargs gh pr diff`),
        hero(Math.abs(net), { prefix: net < 0 ? '−' : '+' }),
        lead(net < 0 ? 'net lines. The org got lighter.' : 'net lines, after all the adding and deleting'),
        more(`The typical pull request changed ${plural(Math.round(medianSize), 'line')}.`),
        fine('Counts every file in merged pull requests, including lockfiles and generated code.'),
      ], churnPanel(r.churn, { label: `Biggest pull request, ${biggest.repo} #${biggest.number}: ${plural(biggest.size, 'line')}`, title: biggest.title }));
    },
  },
  {
    id: 'streak', theme: 'sun', when: (r) => r.rhythm.streak !== null,
    render: (r) => {
      const { streak, busiestDay, activeDays, quietest } = r.rhythm;
      const busiest = `The busiest single day was ${day(busiestDay.date)}, with ${plural(busiestDay.count, 'contribution')}.`;
      return split([
        cmd(`git log --all --author=${r.user.login} --format=%as | uniq -c`),
        hero(streak.length),
        lead(`${streak.length === 1 ? 'day' : 'days'} in a row: the longest streak`),
        more(streak.length > 1 ? `${day(streak.start)} to ${day(streak.end)}. ${busiest}` : busiest),
        fine(`Active on ${plural(activeDays, 'day')}.${quietest ? ` Longest quiet spell: ${plural(quietest.length, 'day')}.` : ''} ${clockNote(r)}`),
      ], panel('Commits, pull requests, reviews and issues per day', heatmap(r.days, `Daily activity. Busiest ${day(busiestDay.date)} with ${busiestDay.count}. Active on ${activeDays} of ${r.days.length} days.`, 'contribution')));
    },
  },
  {
    id: 'clock', theme: 'sky', when: (r) => r.activity.total > 0,
    render: (r) => {
      const { hours, peakHour, peakWeekday, peakWeekdayShare, nightShare } = r.rhythm;
      return split([
        cmd(`git log --all --author=${r.user.login} --format=%ad --date=format:%H`),
        heroText(hour(peakHour)),
        lead('is peak shipping hour'),
        more(`${peakWeekday} is the biggest day, with ${percent(peakWeekdayShare)} of activity. ${percent(nightShare)} fell between 10 pm and 5 am.`),
        fine(clockNote(r)),
      ], hourlyPanel('Activity by hour of day', hours, 'contribution'));
    },
  },
  {
    id: 'types', theme: 'coral', when: (r) => r.types.classified >= MIN_TYPED_PULLS && r.types.coverage >= MIN_TYPE_COVERAGE,
    render: (r) => split([
      cmd(`${prSearch(r)} --json title | jq -r '.[].title' | cut -d: -f1`),
      heroText(`${r.types.top[0].type}:`),
      lead(`Top genre, at ${percent(r.types.top[0].share)} of typed pull requests`),
      fine(`Read from conventional-commit prefixes in titles, which ${percent(r.types.coverage)} of merged pull requests used.`),
    ], panel('Pull request types', ranking(r.types.top.map(({ type, count: value, share }) => ({
      name: type, value, label: count(value), tip: `${percent(share)} of typed pull requests`,
    })), { kind: 'plain' }))),
  },
  {
    id: 'speed', theme: 'violet', when: hasMerged,
    render: (r) => {
      const { medianHours, sameDayShare, fastest, slowest, merged } = r.pulls;
      return split([
        cmd(`${prSearch(r)} --merged --json createdAt,closedAt`),
        heroText(duration(medianHours)),
        lead('is the median trip from opened to merged'),
        more(`${percent(sameDayShare)} merged within 24 hours.`),
      ], panel('From opened to merged', facts([
        ['Fastest', duration(fastest.hours), `${fastest.repo} #${fastest.number} ${fastest.title}`],
        merged > 1 && ['Slowest', duration(slowest.hours), `${slowest.repo} #${slowest.number} ${slowest.title}`],
      ])));
    },
  },
  {
    id: 'reviews', theme: 'sun', when: (r) => r.reviews.pulls > 0,
    render: (r) => {
      const { pulls, approved, changesRequested, authors, sampled } = r.reviews;
      return split([
        cmd(`gh search prs --owner ${r.org.login} --reviewed-by ${r.user.login}`),
        hero(pulls),
        lead(`${pulls === 1 ? 'pull request' : 'pull requests'} reviewed for other people`),
        more(`Approved ${count(approved)}, asked for changes on ${count(changesRequested)}.`),
        fine(capNote(sampled)),
      ], authors.top.length > 0
        ? people('Reviewed most often', authors.top, (person) => `${percent(person.pulls / pulls)} of reviewed pull requests`)
        : panel('Reviewed most often', h('p', {}, 'Only bot pull requests this time.')));
    },
  },
  {
    id: 'reviewers', theme: 'mint', when: (r) => r.reviewers.top.length > 0 && hasMerged(r),
    render: (r) => split([
      cmd(`${prSearch(r)} --merged --json number | xargs gh pr view --json reviews`),
      heroText(r.reviewers.top[0].name),
      lead(`The number one reviewer, on ${plural(r.reviewers.top[0].pulls, 'pull request')}`),
      more(`${plural(r.reviewers.count, 'person', 'people')} reviewed this work. LGTM is a love language.`),
    ], people('Top reviewers by pull requests', r.reviewers.top, (person) => `${percent(person.pulls / r.pulls.merged)} of merged pull requests`)),
  },
  {
    id: 'discussions', theme: 'coral', when: (r) => r.discussions.length > 0,
    render: (r) => split([
      cmd(`${prSearch(r)} --sort comments`),
      hero(r.discussions[0].comments),
      lead(`${r.discussions[0].comments === 1 ? 'comment' : 'comments'} on the most talked-about thread`),
      fine(`Pull requests and issues ${r.user.login} opened in ${yearLabel(r)}. Bot comments count too.`),
    ], threadList(r.discussions, (thread) => `in ${thread.repo}`)),
  },
  {
    id: 'commits', theme: 'pink', when: (r) => r.commits.total > 0,
    render: (r) => split([
      cmd(`git log --no-merges --author=${r.user.login} ${range(r)}`),
      hero(r.commits.total),
      lead(`${r.commits.total === 1 ? 'commit' : 'commits'} on default branches`),
      fine('Leaves out merge commits, forks, and work that only reached other branches.'),
      fine(capNote(r.commits.sampled)),
    ], panel('Everything else', facts([
      ['Pull requests opened', count(r.pulls.opened)],
      ['Issues opened', count(r.issues.opened)],
      ['Repositories touched', count(r.repos.count)],
    ]))),
  },
  {
    id: 'languages', theme: 'sky', when: (r) => r.languages.length > 0,
    render: (r) => split([
      cmd(`${prSearch(r)} --merged --json repository`),
      heroText(r.languages[0].name),
      lead(`The main language behind ${percent(r.languages[0].share)} of merged pull requests`),
      fine('Uses each repository’s main language, not the files changed.'),
    ], panel('Merged pull requests by repository language', ranking(r.languages.map(({ name, share, count: value }) => ({
      name, value, label: count(value), tip: percent(share),
    })), { kind: 'plain' }))),
  },
  {
    id: 'personality', theme: 'violet',
    render: (r) => personalitySlide(r.personality, `${r.user.login} is`),
  },
  {
    id: 'card', theme: 'night', final: true,
    render: (r, actions) => cardSlide(cardModel(r), {
      command: `git tag ${r.period.year}-recap && git push --tags`,
      summary: `${r.user.login} at ${r.org.name || r.org.login}, ${yearLabel(r)}, on one card.`,
      caution: 'The card names the organization but no repositories.',
      exitLabel: 'Another username',
    }, actions),
  },
];

export const userSlides = (recap) => SLIDES.filter((slide) => !slide.when || slide.when(recap));
