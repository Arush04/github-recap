import { UserFacingError } from './github.js';
import { monthWindows, previousPeriod } from './period.js';

// Per-month ceilings keep huge repositories responsive. When one is hit the
// recap carries a "sampled" flag and the UI says so.
const MAX_COMMIT_PAGES_PER_MONTH = 15;
const MAX_PR_PAGES_PER_MONTH = 6;
const MAX_RELEASE_PAGES = 5;
const MAX_FORK_PAGES = 20;
const DISCUSSION_LIMIT = 6;

const OVERVIEW_QUERY = `
query($owner:String!,$name:String!,$since:GitTimestamp!,$until:GitTimestamp!,$prevSince:GitTimestamp!,$prevUntil:GitTimestamp!){
  repository(owner:$owner,name:$name){
    nameWithOwner description url createdAt isPrivate stargazerCount forkCount
    owner{ avatarUrl(size:160) }
    languages(first:20,orderBy:{field:SIZE,direction:DESC}){ totalSize edges{ size node{ name } } }
    defaultBranchRef{ name target{ ... on Commit{
      current:history(since:$since,until:$until){ totalCount }
      previous:history(since:$prevSince,until:$prevUntil){ totalCount }
    } } }
  }
}`;

const COMMITS_QUERY = `
query($owner:String!,$name:String!,$since:GitTimestamp!,$until:GitTimestamp!,$after:String){
  repository(owner:$owner,name:$name){ defaultBranchRef{ target{ ... on Commit{
    history(first:100,since:$since,until:$until,after:$after){
      pageInfo{ hasNextPage endCursor }
      nodes{
        oid committedDate messageHeadline additions deletions
        parents{ totalCount }
        author{ name email date user{ login avatarUrl(size:160) } }
      }
    }
  } } } }
}`;

const PULLS_QUERY = `
query($search:String!,$after:String){
  search(type:ISSUE,first:50,after:$after,query:$search){
    issueCount
    pageInfo{ hasNextPage endCursor }
    nodes{ ... on PullRequest{
      number title url createdAt mergedAt
      author{ login __typename }
      reviews(first:30){ nodes{ author{ login __typename avatarUrl(size:160) } } }
    } }
  }
}`;

const COUNTS_QUERY = `
query($opened:String!,$closed:String!,$prsOpened:String!,$topIssues:String!,$topPrs:String!){
  opened:search(type:ISSUE,first:0,query:$opened){ issueCount }
  closed:search(type:ISSUE,first:0,query:$closed){ issueCount }
  prsOpened:search(type:ISSUE,first:0,query:$prsOpened){ issueCount }
  topIssues:search(type:ISSUE,first:${DISCUSSION_LIMIT},query:$topIssues){ nodes{ ... on Issue{
    number title url author{ login } comments{ totalCount }
  } } }
  topPrs:search(type:ISSUE,first:${DISCUSSION_LIMIT},query:$topPrs){ nodes{ ... on PullRequest{
    number title url author{ login } totalCommentsCount
  } } }
}`;

const RELEASES_QUERY = `
query($owner:String!,$name:String!,$after:String){
  repository(owner:$owner,name:$name){
    releases(first:100,after:$after,orderBy:{field:CREATED_AT,direction:DESC}){
      pageInfo{ hasNextPage endCursor }
      nodes{ tagName url createdAt publishedAt isPrerelease isDraft }
    }
  }
}`;

const FORKS_QUERY = `
query($owner:String!,$name:String!,$after:String){
  repository(owner:$owner,name:$name){
    forks(first:100,after:$after,orderBy:{field:CREATED_AT,direction:DESC}){
      pageInfo{ hasNextPage endCursor }
      nodes{ createdAt }
    }
  }
}`;

const VIEWER_REPOS_QUERY = `
query{ viewer{ repositories(first:60,affiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],
  ownerAffiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],orderBy:{field:PUSHED_AT,direction:DESC}){
  nodes{ nameWithOwner isPrivate pushedAt primaryLanguage{ name } }
} } }`;

/** Follow cursors until the pages run out, the limit is hit, or `shouldStop` says so. */
export async function paginate(fetchPage, { maxPages, shouldStop = () => false }) {
  const nodes = [];
  let after = null;
  for (let page = 0; page < maxPages; page += 1) {
    const connection = await fetchPage(after);
    if (!connection) return { nodes, truncated: false };
    // A nullable node is one the token may not see (or an empty fragment match).
    nodes.push(...connection.nodes.filter((node) => node && Object.keys(node).length > 0));
    if (!connection.pageInfo.hasNextPage || shouldStop(connection.nodes)) return { nodes, truncated: false };
    after = connection.pageInfo.endCursor;
  }
  return { nodes, truncated: true };
}

async function collectCommits(client, repo, period, onMonth) {
  const months = await Promise.all(monthWindows(period).map(async (window) => {
    const result = await paginate(async (after) => {
      const data = await client.query(COMMITS_QUERY, { ...repo, ...window, after });
      return data.repository.defaultBranchRef?.target?.history;
    }, { maxPages: MAX_COMMIT_PAGES_PER_MONTH });
    onMonth();
    return result;
  }));
  return { nodes: months.flatMap((m) => m.nodes), truncated: months.some((m) => m.truncated) };
}

async function collectMergedPulls(client, repo, period, onMonth) {
  const months = await Promise.all(monthWindows(period).map(async ({ since, until }) => {
    let issueCount = 0;
    const search = `repo:${repo.owner}/${repo.name} is:pr is:merged merged:${since}..${until}`;
    const result = await paginate(async (after) => {
      const data = await client.query(PULLS_QUERY, { search, after });
      issueCount = data.search.issueCount;
      return data.search;
    }, { maxPages: MAX_PR_PAGES_PER_MONTH });
    onMonth();
    return { ...result, issueCount };
  }));
  return {
    nodes: months.flatMap((m) => m.nodes),
    total: months.reduce((sum, m) => sum + m.issueCount, 0),
    truncated: months.some((m) => m.truncated),
  };
}

async function collectCounts(client, repo, { since, until }) {
  const scope = `repo:${repo.owner}/${repo.name}`;
  const created = `created:${since}..${until}`;
  return client.query(COUNTS_QUERY, {
    opened: `${scope} is:issue ${created}`,
    closed: `${scope} is:issue closed:${since}..${until}`,
    prsOpened: `${scope} is:pr ${created}`,
    topIssues: `${scope} is:issue ${created} sort:comments-desc`,
    topPrs: `${scope} is:pr ${created} sort:comments-desc`,
  });
}

/** Newest-first lists: stop as soon as a page reaches back past the period. */
function collectSince(client, repo, period, { query, field, maxPages }) {
  const since = new Date(period.since);
  return paginate(async (after) => {
    const data = await client.query(query, { ...repo, after });
    return data.repository[field];
  }, { maxPages, shouldStop: (nodes) => nodes.some((node) => new Date(node.createdAt) < since) });
}

export async function collectRepoYear(client, repo, period, onProgress = () => {}) {
  const track = (label, step) => onProgress({ label, step });
  const previous = previousPeriod(period);
  const { repository } = await client.query(OVERVIEW_QUERY, {
    ...repo,
    since: period.since,
    until: period.until,
    prevSince: previous.since,
    prevUntil: previous.until,
  });
  if (!repository) throw new UserFacingError('Repository not found, or your GitHub login cannot see it.', 404);
  // Renamed repositories resolve through GraphQL but not through search.
  const [owner, name] = repository.nameWithOwner.split('/');
  const canonical = { owner, name };
  track('repository', 'overview');

  const steps = monthWindows(period).length;
  let commitMonths = 0;
  let pullMonths = 0;
  const done = (label) => (value) => { track(label, label); return value; };

  const [commits, pulls, counts, releases, forks] = await Promise.all([
    collectCommits(client, canonical, period, () => track(`commits ${++commitMonths}/${steps}`, 'commits')),
    collectMergedPulls(client, canonical, period, () => track(`pull requests ${++pullMonths}/${steps}`, 'pulls')),
    collectCounts(client, canonical, period).then(done('discussions')),
    collectSince(client, canonical, period, { query: RELEASES_QUERY, field: 'releases', maxPages: MAX_RELEASE_PAGES })
      .then(done('releases')),
    collectSince(client, canonical, period, { query: FORKS_QUERY, field: 'forks', maxPages: MAX_FORK_PAGES })
      .then(done('forks')),
  ]);

  return { repository, commits, pulls, counts, releases, forks };
}

export async function listViewerRepos(client) {
  const data = await client.query(VIEWER_REPOS_QUERY, {}, { allowPartial: true });
  return data.viewer.repositories.nodes.filter(Boolean).map((node) => ({
    name: node.nameWithOwner,
    isPrivate: node.isPrivate,
    pushedAt: node.pushedAt,
    language: node.primaryLanguage?.name ?? null,
  }));
}
