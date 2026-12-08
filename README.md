# design / daily

`design / daily` is a personal newspaper alternative for an experienced designer. One weekly edition develops through weekday evidence collection, with up to four important questions and a Friday morning email. Importance and independent evidence take priority over volume and category coverage.

## Publication architecture

- GitHub Pages serves the static React site.
- GitHub Actions runs the crawl Monday through Friday at 01:17 in `Europe/Berlin`.
- The Gmail API reads the newsletter inbox with the read-only scope.
- The OpenAI Responses API clusters and synthesizes the crawl into structured JSON.
- Generated editions live in `public/data`. Previous editions are copied into `public/data/archive`.
- Anonymous article suggestions pass through a small Cloudflare Worker, become GitHub issues, and are included automatically in the next crawl.

No Gmail or OpenAI credential is shipped to the browser. Raw newsletter bodies are not written to `public/data`, and published newsletter links have query parameters and known tracking routes removed.

## One-time launch setup

### 1. Create the Google OAuth client

In Google Cloud Console:

1. Create or select a project.
2. Enable the Gmail API.
3. Configure the OAuth consent screen. Use Production status for a durable refresh token. A Testing app using Gmail scopes can issue refresh tokens that expire after seven days.
4. Create an OAuth client of type Desktop app and download its JSON file.
5. From this repository, run:

```bash
node scripts/google-oauth.mjs /absolute/path/to/google-desktop-client.json
```

Authorize the dedicated newsletter Gmail account in the browser. The helper writes `.auth/google-oauth.json`, which is ignored by Git.

### 2. Add GitHub repository secrets

In `Settings > Secrets and variables > Actions`, create these repository secrets using the values from `.auth/google-oauth.json`:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REFRESH_TOKEN`
- `OPENAI_API_KEY`

Optional repository variables:

- `OPENAI_MODEL`, default `gpt-5.4-mini`
- `GMAIL_QUERY`, default `newer_than:2d -in:spam -in:trash`

### 3. Configure anonymous article intake

The static site never receives a GitHub token. `submission-worker/` contains the small server-side intake that validates URLs, applies rate limits, checks for duplicates, and creates the GitHub issue.

1. Create a Cloudflare Turnstile widget for the Pages domain.
2. Use the SQLite-backed `SubmissionRateLimit` Durable Object for atomic submission quotas.
3. Copy `submission-worker/wrangler.toml.example` to `submission-worker/wrangler.toml`. Existing deployments must add its `SUBMISSION_RATE_LIMIT` binding and migration together with the new Worker code. Without the binding, intake returns 503 instead of accepting unmetered submissions. The former `SUBMISSION_KV` binding is no longer used; do not delete its namespace as part of the rollout.
4. Add Worker secrets named `GITHUB_TOKEN` and `TURNSTILE_SECRET`. Use a fine-grained GitHub token with Issues read and write access only for this repository.
5. Deploy the Worker. The production Worker URL and public Turnstile site key are included as safe frontend defaults; the optional GitHub Actions variables `ARTICLE_SUBMISSION_ENDPOINT` and `TURNSTILE_SITE_KEY` can override them.

The Worker allows up to five verified attempts per browser per UTC hour and 50 per network per UTC day, using transactional counters that remain correct under simultaneous requests. It requires server-side Turnstile verification for the requesting hostname; there is no production verification bypass. Local UI reviews use the existing browser-only mock. It rejects URLs already queued or found in a completed crawl. After a successful edition is written, the crawler closes the processed issues so later duplicate checks can distinguish queued links from crawl history. Active quota counters expire within two hours or two days; Cloudflare's recovery history can retain copies for up to 30 days.

### 4. Enable GitHub Pages

In `Settings > Pages`, set the source to `GitHub Actions`. Then run the `Publish design daily` workflow once from the Actions tab. The public URL will be:

`https://r4ph426.github.io/design-daily/`

## Local verification

```bash
pnpm test
pnpm run crawl:dry
pnpm run build:pages
```

The existing Sites-compatible build is preserved:

```bash
pnpm run build
pnpm run test:sites
```

In local development, article submission uses a browser-only mock so the accepted and duplicate states can be reviewed without creating GitHub issues.

## Source configuration

Curated feeds are listed in `data/sources.json`. Each entry can include a homepage URL, a direct feed URL, one of the three categories, and UI or UX tags. Open GitHub issues whose titles begin with `Shared article:` are also crawled on the next scheduled run.

## Security verification

See [the 6 October 2026 security review](security-review-2026-10-06.md) for findings, fixes, rollout requirements, evidence, and remaining limits. `npm test` includes malicious URL, DNS/redirect, request-body, OAuth, and concurrent quota regressions. Both npm and pnpm lockfiles are maintained; audit both when updating dependencies. The scheduled publication workflow runs security regressions before accessing crawler credentials.

Public crawls use DNS validation and socket pinning on each redirect, HTTP/HTTPS web ports only, bounded response bodies, and a total timeout. Public builds include a Content-Security-Policy allowing the configured HTTPS intake and Cloudflare Turnstile. The one-time Gmail setup helper uses state validation and S256 PKCE. No credentials are embedded in the site.


## What I came across: Rapha’s public weekly journal

Retired on 8 December 2026. The app no longer mounts this feature or runs its Vite companion service, its navigation entry is removed, and old inspiration URLs return to the current edition. The recurring Savee refresh is paused. Source files and collection data are preserved; the notes below describe the archived implementation.

The live `#/inspiration` route reads a shared public snapshot from `public/data/inspiration.json`. Visitors see the same approved discoveries, including image and video references, grouped by publication week. They can search, open details, browse and follow source links. They cannot edit, capture into or connect accounts to the published journal. The initial Week 41 publication contains the six new Savee references explicitly approved on 7 October 2026. Original Savee save dates are unavailable; the week is confirmed by the owner.

Loopback origins retain the private capture/import/export and account workspace; `?audience=public` previews the public journal locally. Private SQLite data, IndexedDB records, notes, projects, raw account batches and tokens are never copied into the public snapshot. The existing scheduled Savee connector still imports privately and does not publish automatically.

To publish a reviewed selection, run Node 24 `scripts/inspiration/publish.mjs` with `--database` (private SQLite path), `--approved` (a private JSON array of explicitly approved local IDs), `--week` (Monday YYYY-MM-DD), and `--output public/data/inspiration.json`. The exporter opens SQLite read-only, strips private fields, uses stable public Savee IDs and retains earlier published weeks. Review and push only the approved public snapshot and code. Never publish the approval file or raw account export.

The mobile shared header keeps Today and Archive visible; Toolbox, What I came across and Privacy are in the ellipsis menu. All desktop routes use identical tab widths.


## Automatic Monday Toolbox publication

The Monday workflow runs at 04:37 Europe/Berlin. It discovers candidates, fetches original sources with the existing bounded public transport, and uses the configured OpenAI model for a source review. At most three new entries enter per run, always as `Watching` and explicitly not team-tested. Existing IDs, source URLs, verdicts and confidence stay intact; only verified description, recommendation, access and setup changes are eligible. Unavailable sources retain their existing entries. The model selects evidence passage IDs from fetched sources; the code inserts the original passage verbatim. Unknown IDs, missing evidence or invalid structured output block publication. Empty reviews do not change the displayed review date.

After tests and a Pages build pass, the workflow commits the reviewed collection to main and deploys Pages directly. The ordinary push workflow cannot be relied on because pushes using `GITHUB_TOKEN` do not trigger it. Both publication workflows share a concurrency group. `data/toolbox-update-log.json` retains the latest before/after log for delivery retries; it is editor data and is not imported by the frontend or copied to public assets. A workflow artifact retains each run's log for 30 days. Private inspiration data is excluded.

Email requires three repository secrets under Settings → Secrets and variables → Actions:

- `BREVO_API_KEY`: a Brevo API sending key. The key used by Miki may also be configured here securely; repository secrets are not shared automatically.
- `TOOLBOX_EMAIL_FROM`: a plain verified address. The workflow defaults to `hello@ra-re.agency`; a repository secret or variable can override it.
- `TOOLBOX_EMAIL_TO`: comma-separated recipients.

The existing Gmail token is read-only and is not used for sending. Never put these secrets in `VITE_` variables, Git, or public assets. The email uses a white Design Daily HTML template with presentation tables, inline brand tokens and optional brand fonts with generic fallbacks. A text version remains available for inspection. The email includes additions, changed fields with before/after values, source passages, skipped source checks, the live page, commit and workflow links, and correction instructions. No-change runs send a short confirmation; failed runs report failure if delivery is configured. A missing or rejected sending configuration makes the workflow visibly fail rather than claiming email delivery. Provider acceptance is not proof of inbox delivery. Re-running a successful publication can replay its persisted log. A durable `data/toolbox-email-state.json` checkpoint is pushed before the Brevo request and after acknowledgement. It contains dates and statuses only, never addresses, credentials or email content, and is not copied to the website. At most one accepted update per Berlin calendar day is sent, even if the content changes on a rerun. Network failures, server errors and invalid acknowledgements block automatic retries pending manual reconciliation against Brevo transactional logs. Explicit rejections can be retried after correcting configuration. The workflow concurrency group serializes scheduled/manual runs; local notification commands must not run concurrently. If a send was accepted but state persistence failed, the previously pushed `sending` marker prevents another send. After verifying logs, an operator may change the affected date to `accepted`, or to `rejected` only when non-acceptance is confirmed.

Run the workflow manually from Actions → Refresh and publish Toolbox → Run workflow after configuring email to test the complete publication and delivery path. Local checks: `node --test tests/toolbox*.test.mjs`, `node scripts/toolbox-crawl.mjs --dry-run`. Automatic source reviews are fallible; corrections should be made in `data/toolbox.json`, or the linked publication commit can be reverted.

Preview email states without sending: `node scripts/toolbox-email-preview.mjs`. Open `.private/toolbox-email-preview/index.html` locally; this directory remains private and is not deployed.


## Weekly editorial operation (26 October 2026)

The publication workflow now calls `scripts/weekly-crawl.mjs`, rather than generating four fresh questions daily. Collection runs on weekdays at 01:17 Europe/Berlin, plus Friday at 07:17 before the 08:00 summary. A push bootstraps the current week only when a weekly edition does not yet exist. GitHub scheduling may be delayed; these are scheduled times, not inbox delivery guarantees.

`public/data/latest.json` remains compatible with the existing reader and now carries weekly dates, stable thread identities, evidence limits and dated history. Weekly snapshots live in `public/data/weeks/`. The editor-only `data/weekly-inputs/` inventory stores verified public destinations and metadata, never inbox bodies, Gmail IDs, recipient addresses or unresolved newsletter tracking URLs. Each run refetches inspectable public article text with the existing bounded DNS-pinned transport. Feed/homepage summaries alone cannot establish a new question. Source outages retain earlier evidence; they do not silently erase citations. A ten-day discovery lookback allows weekend and delayed signals to be considered, with actual publication dates retained. Older material must be identified as context.

Questions are selected by importance, up to four, without a category quota. A single important original source may start a developing question, with explicit limits; multiple articles from one publisher must not be treated as corroborating consensus. Answer changes require a new cited source or an explicit correction. Existing question slugs and thread IDs persist, omitted questions remain available as archived records, and no-change runs do not append fictional development events. Model-generated interpretations remain fallible; validated passage IDs establish provenance, not semantic correctness.

`Send the Friday weekly summary` runs at 08:00 Europe/Berlin on Fridays, beginning 30 October 2026. It reuses the existing `BREVO_API_KEY`, `TOOLBOX_EMAIL_FROM` and `TOOLBOX_EMAIL_TO` secrets in the github-pages environment. It freezes the exact weekly snapshot, reports its collection cutoff and source limitations, and sends current answers, their recorded evolution, work implications, unanswered points and every cited article. Fewer than four questions are explained rather than padded. Preview without sending: `node scripts/weekly-email.mjs`.

The independent `data/weekly-email-state.json` delivery ledger uses the week-start date as its key. A checkpoint is pushed before the provider request and after acknowledgement. Accepted weeks are never resent automatically; sending/uncertain states require reconciliation against Brevo transactional logs. Provider acceptance does not prove inbox delivery. The mail workflow cannot send outside Friday or without a durable Git checkpoint. It retains the exact preview as a workflow artifact for 14 days. Toolbox publication and its Monday email remain a separate workflow.

Checks: `node --test tests/weekly.test.mjs`, crawler/security regressions, and the production build. The larger UX review is recorded in the review artifacts; the existing visual composition is preserved for a separate redesign decision.

Targeted research uses at most three web-search calls to investigate evidence gaps and independent counterarguments. Only actual tool citation annotations become candidate URLs. Each article is fetched separately through the bounded public transport before synthesis; generated URLs and search snippets cannot become reporting. Research failure is disclosed and never replaces evidence with fabricated context. Publication dates missing from original metadata remain unknown. The weekday reading target is 5–9 minutes, with deeper source notes optional.


### Newsletter collection and weekly health

The active weekly crawler verifies the configured newsletter mailbox (`GMAIL_EXPECTED_ACCOUNT`, default `newsforrapha`), paginates Gmail results and reads complete HTML/plain MIME bodies, including attachment-backed text. It discovers individual article links rather than selecting the first URL in a message. Redirects use the existing DNS-pinned bounded public transport; only cleaned public destinations and independently fetched passages become evidence. Inbox bodies, Gmail IDs and personalized redirect URLs are never saved in the public inventory or sent to the editorial model. Newsletter receipt is stored separately from article publication time.

Candidates are considered across newsletters and publishers so a large feed or old question cannot monopolize collection. Follow-up research includes a search independent of prior questions. Every selected question needs current evidence; old unchanged questions remain available in the archive. Missing Gmail access stops a silently incomplete refresh instead of publishing as if the inbox were empty.

`data/weekly-health.json` records aggregate collection health after successful runs. The `weekly-crawl-health` Actions artifact also retains diagnostics for failed reviews. Counts distinguish newsletter messages, discovered links, verified newsletter destinations, known recently published sources, new undated discoveries, independent current publishers and current topics. The Actions summary flags insufficient material without inventing filler. The GitHub early-warning workflow below provides the weekday notification independently of Codex.


### GitHub early warning

`Check weekly crawl health` runs on GitHub every weekday at 10:00 Europe/Berlin and after a production crawl completes. It checks missed or failed crawls, inbox collection, at least three current source publishers, stale weekly editions and at least two current topics by Wednesday. Validation-only runs and code-only push deployments are excluded from production crawl selection. A short in-progress crawl is allowed to finish before being called a failure.

New incidents use the same Brevo sender and recipient secrets as the Friday summary. Healthy checks send nothing; identical continuing incidents are suppressed until recovery or a material reason change. A separate `codex/weekly-health-state` orphan branch contains only incident hashes, dates and delivery statuses. The sending checkpoint is pushed before the email API is called; ambiguous outcomes block duplicate sends until reconciled against provider logs. This branch does not trigger main publication or race with crawl commits.

The workflow’s manual `check_only` option defaults to true: it inspects actual GitHub diagnostics and verifies the configured sender without sending or changing delivery state. Branch and main code pushes also run in check-only mode. Assessment artifacts contain aggregate health information and an email preview, never inbox bodies, recipients or credentials. The owner’s computer and Codex do not need to be running.
