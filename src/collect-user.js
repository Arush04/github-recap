import { paginate } from './collect.js';
import { UserFacingError } from './github.js';
import { monthWindows, previousPeriod } from './period.js';

// Contribution graphs (contributionsCollection) silently omit private work unless
// the token has read:user, so everything here is built on search and git history.
const MAX_SEARCH_PAGES = 8;
const MAX_ORG_REPO_PAGES = 15;
const MAX_COMMIT_PAGES_PER_REPO = 20;
const MAX_ORG_CANDIDATES = 12;
const MAX_DISCOVERY_ROUNDS = 4;
const HISTORY_BATCH = 15;

const USER_QUERY = `
query($login:String!){
  user(login:$login){ id login name avatarUrl(size:160) organizations(first:50){ nodes{ login } } }
}`;

const ACTIVE_OWNERS_QUERY = `
query($authored:String!,$reviewed:String!){
  authored:search(type:ISSUE,first:100,query:$authored){ nodes{ ...owner } }
  reviewed:search(type:ISSUE,first:100,query:$reviewed){ nodes{ ...owner } }
}
fragment owner on PullRequest{ repository{ owner{ __typename login } } }`;

const ORG_TOTALS_QUERY = `
query($authored:String!,$reviewed:String!,$issues:String!){
  authored:search(type:ISSUE,first:1,query:$authored){ issueCount }
  reviewed:search(type:ISSUE,first:1,query:$reviewed){ issueCount }
  issues:search(type:ISSUE,first:1,query:$issues){ issueCount }
}`;

const AUTHORED_QUERY = `
query($search:String!,$after:String){
  search(type:ISSUE,first:50,after:$after,query:$search){
    issueCount
    pageInfo{ hasNextPage endCursor }
    nodes{ ... on PullRequest{
      id number title url createdAt mergedAt additions deletions totalCommentsCount
      repository{ nameWithOwner name isPrivate primaryLanguage{ name } }
      reviews(first:30){ nodes{ author{ login __typename avatarUrl(size:160) } } }
    } }
  }
}`;

const REVIEWED_QUERY = `
query($search:String!,$login:String!,$after:String){
  search(type:ISSUE,first:50,after:$after,query:$search){
    issueCount
    pageInfo{ hasNextPage endCursor }
    nodes{ ... on PullRequest{
      id author{ login __typename avatarUrl(size:160) }
      repository{ nameWithOwner name isPrivate }
      reviews(first:50,author:$login){ nodes{ submittedAt state } }
    } }
  }
}`;

const ISSUES_QUERY = `
query($search:String!,$after:String){
  search(type:ISSUE,first:100,after:$after,query:$search){
    issueCount
    pageInfo{ hasNextPage endCursor }
    nodes{ ... on Issue{
      id number title url createdAt comments{ totalCount } repository{ nameWithOwner name isPrivate }
    } }
  }
}`;

const COUNT_QUERY = 'query($search:String!){ search(type:ISSUE,first:1,query:$search){ issueCount } }';

const ORG_QUERY = `
query($org:String!,$after:String){
  organization(login:$org){
    login name avatarUrl(size:160)
    repositories(first:100,after:$after,orderBy:{field:PUSHED_AT,direction:DESC}){
      pageInfo{ hasNextPage endCursor }
      nodes{ id pushedAt isFork defaultBranchRef{ name } }
    }
  }
}`;

const COMMIT_COUNTS_QUERY = `
query($ids:[ID!]!,$author:ID!,$since:GitTimestamp!,$until:GitTimestamp!){
  nodes(ids:$ids){ ... on Repository{ id defaultBranchRef{ target{ ... on Commit{
    history(first:1,author:{id:$author},since:$since,until:$until){ totalCount }
  } } } } }
}`;

const REPO_COMMITS_QUERY = `
query($id:ID!,$author:ID!,$since:GitTimestamp!,$until:GitTimestamp!,$after:String){
  node(id:$id){ ... on Repository{
    nameWithOwner name isPrivate
    defaultBranchRef{ target{ ... on Commit{
      history(first:100,author:{id:$author},since:$since,until:$until,after:$after){
        pageInfo{ hasNextPage endCursor }
        nodes{ oid committedDate parents{ totalCount } author{ date } }
      }
    } } }
  } }
}`;

async function findUser(client, login) {
  const { user } = await client.query(USER_QUERY, { login }, { allowPartial: true });
  if (!user) throw new UserFacingError('No GitHub user has that name.', 404);
  return user;
}

/**
 * One busy organization can fill a whole page of results, so each round excludes
 * the owners already found and looks again until nothing new turns up.
 */
async function findActiveOrgs(client, login, created, known) {
  const found = new Set(known);
  for (let round = 0; round < MAX_DISCOVERY_ROUNDS; round += 1) {
    const exclude = [`-user:${login}`, ...[...found].map((org) => `-org:${org}`)].join(' ');
    const active = await client.query(ACTIVE_OWNERS_QUERY, {
      authored: `author:${login} is:pr ${created} ${exclude}`,
      reviewed: `reviewed-by:${login} -author:${login} is:pr ${created} ${exclude}`,
    }, { allowPartial: true });
    const fresh = [...active.authored.nodes, ...active.reviewed.nodes]
      .map((node) => node?.repository?.owner)
      .filter((owner) => owner?.__typename === 'Organization' && !found.has(owner.login));
    if (fresh.length === 0) break;
    for (const owner of fresh) found.add(owner.login);
  }
  return [...found];
}

/** Organizations the person was active in, busiest first, as far as this token can see. */
async function rankOrgs(client, user, { since, until }) {
  const { login } = user;
  const created = `created:${since}..${until}`;
  const memberships = user.organizations.nodes.filter(Boolean).map((org) => org.login);
  const candidates = (await findActiveOrgs(client, login, created, memberships)).slice(0, MAX_ORG_CANDIDATES);

  const totals = await Promise.all(candidates.map(async (org) => {
    const counts = await client.query(ORG_TOTALS_QUERY, {
      authored: `org:${org} author:${login} is:pr ${created}`,
      reviewed: `org:${org} reviewed-by:${login} -author:${login} is:pr ${created}`,
      issues: `org:${org} author:${login} is:issue ${created}`,
    });
    return { login: org, activity: counts.authored.issueCount + counts.reviewed.issueCount + counts.issues.issueCount };
  }));
  return totals.filter((org) => org.activity > 0).sort((a, b) => b.activity - a.activity);
}

/** Runs one search per query and merges the pages, dropping pull requests seen twice. */
async function searchAll(client, query, searches, variables = {}, onSearch = () => {}) {
  const results = await Promise.all(searches.map(async (search) => {
    let issueCount = 0;
    const result = await paginate(async (after) => {
      const data = await client.query(query, { ...variables, search, after }, { allowPartial: true });
      issueCount = data.search.issueCount;
      return data.search;
    }, { maxPages: MAX_SEARCH_PAGES });
    onSearch();
    return { ...result, issueCount };
  }));
  const byId = new Map(results.flatMap((r) => r.nodes).map((node) => [node.id, node]));
  return {
    nodes: [...byId.values()],
    total: results.reduce((sum, r) => sum + r.issueCount, 0),
    truncated: results.some((r) => r.truncated),
  };
}

async function activeOrgRepos(client, org, since) {
  let profile = null;
  const { nodes, truncated } = await paginate(async (after) => {
    const { organization } = await client.query(ORG_QUERY, { org, after }, { allowPartial: true });
    if (!organization) return null;
    profile ??= { login: organization.login, name: organization.name, avatarUrl: organization.avatarUrl };
    return organization.repositories;
  }, { maxPages: MAX_ORG_REPO_PAGES, shouldStop: (page) => page.some((repo) => repo?.pushedAt < since) });
  // A fork's history is mostly its upstream's, which belongs to another organization.
  const repos = nodes.filter((repo) => !repo.isFork && repo.defaultBranchRef && repo.pushedAt >= since);
  return { profile, repos, truncated };
}

async function reposWithCommits(client, repos, author, { since, until }) {
  const batches = [];
  for (let i = 0; i < repos.length; i += HISTORY_BATCH) batches.push(repos.slice(i, i + HISTORY_BATCH));
  const pages = await Promise.all(batches.map((batch) => client.query(
    COMMIT_COUNTS_QUERY, { ids: batch.map((repo) => repo.id), author, since, until }, { allowPartial: true },
  )));
  return pages.flatMap((page) => page.nodes)
    .filter((repo) => repo?.defaultBranchRef?.target?.history?.totalCount > 0)
    .map((repo) => repo.id);
}

async function collectCommits(client, org, author, period, track) {
  const { profile, repos, truncated } = await activeOrgRepos(client, org, period.since);
  track(`org repositories (${repos.length} active)`, 'repos');
  const ids = await reposWithCommits(client, repos, author, period);
  const histories = await Promise.all(ids.map(async (id) => {
    let repository = null;
    const result = await paginate(async (after) => {
      const { node } = await client.query(REPO_COMMITS_QUERY, {
        id, author, since: period.since, until: period.until, after,
      });
      repository = { nameWithOwner: node.nameWithOwner, name: node.name, isPrivate: node.isPrivate };
      return node.defaultBranchRef?.target?.history;
    }, { maxPages: MAX_COMMIT_PAGES_PER_REPO });
    return { truncated: result.truncated, nodes: result.nodes.map((commit) => ({ ...commit, repository })) };
  }));
  track('commits', 'commits');
  // The same commit can sit in two repositories of one org, for example after a split.
  const byOid = new Map(histories.flatMap((h) => h.nodes).map((commit) => [commit.oid, commit]));
  return { profile, nodes: [...byOid.values()], truncated: truncated || histories.some((h) => h.truncated) };
}

export async function collectUserYear(client, { login, org }, period, onProgress = () => {}) {
  const track = (label, step) => onProgress({ label, step });
  const user = await findUser(client, login);
  track(`user ${user.login}`, 'overview');

  const orgs = await rankOrgs(client, user, period);
  const chosen = org ? orgs.find((o) => o.login.toLowerCase() === org.toLowerCase()) : orgs[0];
  if (!chosen) {
    const where = org ? ` in ${org}` : ' in any organization';
    throw new UserFacingError(`No activity by ${user.login}${where} in ${period.year} that your GitHub login can see.`, 404);
  }
  track(`organization ${chosen.login}`, 'org');

  const { since, until } = period;
  const previous = previousPeriod(period);
  const windows = monthWindows(period);
  const scope = `org:${chosen.login}`;
  const authored = `${scope} author:${user.login} is:pr`;
  const reviewed = `${scope} reviewed-by:${user.login} -author:${user.login} is:pr`;
  const counter = (label, step, total) => {
    let finished = 0;
    return () => { finished += 1; track(`${label} ${finished}/${total}`, step); };
  };
  // Work opened before the year can still be merged or reviewed inside it.
  const authoredSearches = [...windows.map((w) => `${authored} created:${w.since}..${w.until}`), `${authored} created:<${since} merged:${since}..${until}`];
  const reviewedSearches = [...windows.map((w) => `${reviewed} created:${w.since}..${w.until}`), `${reviewed} created:<${since} updated:>=${since}`];

  const [pulls, reviews, issues, commits, previousMerged] = await Promise.all([
    searchAll(client, AUTHORED_QUERY, authoredSearches, {}, counter('pull requests', 'pulls', authoredSearches.length)),
    searchAll(client, REVIEWED_QUERY, reviewedSearches, { login: user.login }, counter('reviews', 'reviews', reviewedSearches.length)),
    searchAll(client, ISSUES_QUERY, [`${scope} author:${user.login} is:issue created:${since}..${until}`]),
    collectCommits(client, chosen.login, user.id, period, track),
    client.query(COUNT_QUERY, { search: `${authored} is:merged merged:${previous.since}..${previous.until}` }),
  ]);

  return {
    user, orgs, pulls, reviews, issues, commits,
    org: commits.profile ?? { login: chosen.login, name: null, avatarUrl: null },
    previousMerged: previousMerged.search.issueCount,
  };
}

export async function whoAmI(client) {
  const { viewer } = await client.query('query{ viewer{ login } }');
  return viewer.login;
}
