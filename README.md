# github-recap

A Spotify-Wrapped-style year in review on GitHub. Type a username to see that person's year across every
repository in their organization, or switch to a single repository.

## Run it yourself

```sh
npm start        # then open http://localhost:4321
npm test
```

Needs Node 20+ and no dependencies. It signs in with `GITHUB_TOKEN` or `GH_TOKEN`, or falls back to
`gh auth token`. Private repositories work if that login can read them. Set `PORT` to change the port.

Deep links (the last number is the slide):

- Person: `http://localhost:4321/#/@login/org/2026/3`
- Repository: `http://localhost:4321/#/owner/name/2026/3`

## Host it for others

Hosted mode makes every visitor sign in with GitHub and uses only their access. It never uses the `gh` login or
`GITHUB_TOKEN` of the machine it runs on.

1. Register an app on GitHub with the callback URL `<BASE_URL>/auth/callback`.

   | | GitHub App (recommended) | OAuth App |
   |---|---|---|
   | Access to private repositories | Read-only, chosen by you | Full read and write (the `repo` scope has no read-only form) |
   | Permissions | Repository: Contents, Issues, Metadata and Pull requests, all read. Organization: Members, read | Set by `OAUTH_SCOPE` |
   | Organization approval | An owner installs it and picks repositories | An owner may have to approve it |
   | Setting | `OAUTH_SCOPE=` (empty) | Leave `OAUTH_SCOPE` unset |

   A GitHub App sees private repositories only where it is installed.

2. Copy `.env.example` to `.env` and fill it in.
3. Start it with `docker compose up -d --build`. It listens on `127.0.0.1:4321`.
4. Put HTTPS in front of it, with `BASE_URL` set to that address. Inside a tailnet, `tailscale serve 4321` is enough.
   A proxy must pass the original `Host` header through.

| Setting | Meaning |
|---|---|
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `BASE_URL` | All three turn on hosted mode. With only some of them, the server refuses to start |
| `OAUTH_SCOPE` | Scopes for an OAuth App. Default `repo read:org` |
| `HOST`, `PORT` | Default `127.0.0.1` and `4321`. Without hosted mode, any other `HOST` is refused |

Sessions live in memory for up to eight hours, so run one instance. A restart signs everyone out.
Anyone with a GitHub account can sign in, but sees only what that account can already see. `/healthz` is for probes.

## Controls

Arrow keys, tap or swipe to move. Space pauses, hold to freeze, Esc returns to the picker.

## How a person's year is counted

- **Organization**: the one with the most pull requests, reviews and issues that year. Others are offered on the first slide.
- **Coverage**: every repository in it that your GitHub login can see. Work you cannot see is left out.
- **Pull requests** come from search, so private repositories and every target branch count.
- **Reviews** count once per pull request, dated by when the review was submitted.
- **Commits** are non-merge commits on default branches, without forks.
- **Streaks and hours** use the most common UTC offset in the person's commits.
- **The share card** names the organization but no repositories.

GitHub's contribution graph is not used. Without the `read:user` scope it silently drops private work.

## How a repository's year is counted

- **Commits** are non-merge commits on the default branch, dated by commit time in UTC.
- **Hours and weekdays** use the UTC offset each author's commit recorded.
- **A running year** is compared with the same stretch of the year before.
- **Contributors** committing under an unlinked email are folded into the account with the same name or email.
- **Bots** are ranked separately from people.
- **Stars** are a live total, because GitHub's API returned no star dates when this was built.
- **Languages** are a snapshot of today.
- **Large repositories** are capped per month (1,500 commits and 300 merged pull requests). The slides say when a cap was hit.

## Privacy

The server rejects foreign `Host` headers and never sends a token to the browser. A local copy listens on 127.0.0.1 only.
Tokens and results stay in memory. Results are cached for 10 minutes, separately for each signed-in person, and signing
out revokes the token. The only outside services contacted are GitHub's API (by the server)
and GitHub's avatar host (by the browser).

## Layout

- `src/app.js` routes requests; `config.js`, `sessions.js` and `oauth.js` run hosted mode.
- `src/` fetches from GitHub (`collect.js`, `collect-user.js`) and computes the recap (`stats.js`, `user-stats.js`).
- `public/js/repo-slides.js` and `user-slides.js` define the slides from parts in `slide-kit.js`.
- `story.js` plays them; `card.js` draws the share card.
- Fonts in `public/fonts` are under the SIL Open Font License.
