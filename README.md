# MovieFinder

**Public Beta · Ad-free movie discovery**

MovieFinder is an ad-free movie discovery app that checks free-source catalogues such as the Internet Archive, Library of Congress, and Wikimedia Commons. Search films and TV shows, explore catalogue matches, and save a watchlist. A catalogue listing is not proof that a file is free to download: MovieFinder only enables direct downloads after an exact file has passed a rights review. Direct-download availability is still being rolled out, and subtitle search is paused for this beta.

**Beta link:** https://moviefinder.twistytiger247.workers.dev

Please expect occasional provider outages, incomplete catalogue matches, and features still under development. Feedback from early testers will guide the next updates.

## Current status

- [x] Responsive dark cinema UI
- [x] Multi-provider movie and TV search through Cinemeta, Wikidata, and TVmaze
- [x] Search loading, empty, and error states
- [x] Movie and TV detail view with metadata-source link
- [x] Watchlist interactions
- [x] Conservative no-verified-free-source messaging
- [ ] Verified download quality and subtitle listings
- [x] Provider-fallback metadata search (Cinemeta primary, Wikidata fallback, TVmaze TV supplement)
- [ ] Live authorized-source adapters and download manager
- [ ] Live subtitle provider integration (paused for initial launch)
- [ ] User-file subtitle generation
- [ ] Local media playback integration
- [x] Anonymous usage-event collection foundation
- [x] Voluntary developer-support UI with Paystack-hosted checkout flow
- [x] Donation and sponsor-placement schema applied to production D1
- [x] Server-side Paystack initialization, transaction verification, and signed webhook handling (requires secret configuration)
- [x] Sponsor campaign controls and private API security monitor
- [ ] Public sponsor ad delivery
- [x] Private analytics dashboard at `/admin` with GitHub OAuth administrator sessions (OAuth setup required)
- [x] Persistent production database foundation (Cloudflare D1; Worker deployment still pending)\n- [ ] Authenticated admin accounts (current admin access uses a shared secret)

**Important:** The production Worker and static frontend are deployed to Cloudflare. Recent repository changes are not considered live until their GitHub Actions deployment succeeds. MovieFinder is an ad-free discovery beta, not a one-click movie downloader. Candidate listings can be explored, but direct downloads only appear after an exact file has passed a documented rights review. Subtitle search and media playback are not available in this beta. Metadata results never imply that a title is free to download.

## Tech stack

- React + TypeScript + Vite
- Lucide icons
- CSS, responsive mobile-first layout

## Run locally

```bash
npm install
npm run dev
```

Create a production build:

```bash
npm run build
```

## Cloudflare deployment (free-tier target)

The production hosting target is Cloudflare Workers with Static Assets and D1. This avoids a sleeping application server: static frontend files are served at the edge, while API requests execute on Workers. The FastAPI backend remains in the repository as a local/reference implementation; the Cloudflare Worker in `worker/index.ts` is the deployment API.

### Cloudflare resources

- Worker: `moviefinder`
- D1 database: `moviefinder-db`
- D1 migrations: `migrations/0001_initial.sql` through `migrations/0004_admin_oauth_sessions.sql` (applied to the connected production D1 database)
- Worker configuration: `cloudflare.config.ts`

The deployed Worker implements health checks, multi-provider movie and TV metadata search (Cinemeta with Wikidata fallback and TVmaze supplementation), conservative Internet Archive and Library of Congress candidate discovery, Wikimedia Commons video candidates, anonymous usage events, and protected admin analytics/rights-review endpoints. Subtitle API routes exist but are not enabled for public use until provider credentials and quota arrangements are ready. Cinemeta is an upstream metadata catalogue, not a MovieFinder-owned database; provider availability and usage terms can change. Metadata and artwork do not establish download rights. It does not expose direct movie download URLs.

### Automatic GitHub-to-Cloudflare deployment

The repository includes `.github/workflows/deploy-cloudflare.yml`. After the one-time secret setup below, every push to `main` runs the production build and deploys the Worker plus static assets to Cloudflare. A manual run is also available from the GitHub Actions tab.

In GitHub, open **Settings → Secrets and variables → Actions → New repository secret** and add:

- Name: `CLOUDFLARE_API_TOKEN`
- Value: a Cloudflare API token with permission to edit Workers scripts and deploy Workers assets for this account.

Create the token in Cloudflare under **My Profile → API Tokens → Create Token**. Use the **Edit Cloudflare Workers** template if it grants the required Workers Scripts edit permission; ensure the token is scoped to the account hosting MovieFinder. Do not paste the token into chat or commit it to the repository.

The account ID is already configured in the deployment workflow. Once the GitHub secret exists, the next push to `main` will trigger deployment automatically. The separate `ci.yml` workflow continues to run backend tests and the frontend production build.

### Worker secrets

After the Worker is created, add these as Worker secrets in its Settings, not as committed files:

- `TMDB_API_KEY`: optional TMDB API Read Access Token. Not required for the current Wikidata-powered frontend.
- `GITHUB_OAUTH_CLIENT_ID`: GitHub OAuth App client ID (plain Worker variable).\n- `GITHUB_OAUTH_CLIENT_SECRET`: GitHub OAuth App client secret (Worker secret).\n- `ADMIN_GITHUB_USERNAME`: exact GitHub username permitted to administer MovieFinder (plain Worker variable). Admin routes fail closed if any OAuth setting is missing; there is no shared-token fallback.
- `RATE_LIMIT_SALT`: a separate long random secret used to create one-way client fingerprints for rate limiting. If omitted, the Worker uses a non-sensitive fixed fallback; configure this separately for better privacy and stable rate-limit keys.
- `PAYSTACK_SECRET_KEY`: Paystack secret key used only by the Worker to initialize and verify donations. Never expose it in frontend variables or GitHub source.
- `APP_BASE_URL`: optional public app origin used for the Paystack callback (for example, the deployed MovieFinder origin). If omitted, the Worker origin is used.

Do not put either secret in `VITE_*` variables or commit them to GitHub. The frontend can use the same-origin API, so `VITE_API_BASE_URL` can remain empty.

### Voluntary support payments

The support form sends the amount and receipt email to the Worker. The Worker creates a pending D1 record, initializes a Paystack NGN transaction, and redirects the donor to Paystack-hosted checkout. The callback is not trusted: MovieFinder verifies the reference against Paystack's transaction verification API and checks status, amount, currency, and reference before marking a donation successful. The Paystack webhook endpoint is:

`POST /api/v1/payments/paystack/webhook`

Configure that exact URL in the Paystack dashboard. The webhook validates Paystack's HMAC-SHA512 signature and independently verifies successful transactions. API abuse protection applies per client fingerprint: catalogue search 30/minute, download-source checks 10/minute, analytics 60/minute, sponsor listings 60/minute, donation initialization 5/hour, payment verification 10/minute, and admin endpoints 10/minute. Requests over the limit return HTTP 429 with `Retry-After`. Only salted one-way client fingerprints are stored in the rate-limit and security-event tables. Supported donation amount range is ₦500–₦500,000. No card details are stored by MovieFinder.

To enable live checkout, configure `PAYSTACK_SECRET_KEY` as a Worker secret. Until then, the API intentionally returns a disabled response and no payment can be taken. Test with Paystack test keys before switching to live keys.

### Free-tier limits

Cloudflare's current free allowances include 100,000 Worker requests per day, 10 ms CPU time per invocation, and D1 allowances of 5 million rows read/day, 100,000 rows written/day, and 5 GB total storage. Static asset requests are free and unlimited. Exceeding D1 daily row limits causes queries to fail until the daily reset, so indexes and bounded queries matter. These are free-tier limits, not an uptime or capacity guarantee; monitor usage before launch.

## Usage analytics (early foundation)

The frontend sends an allow-listed set of anonymous events to the same-origin Cloudflare Worker API. The private dashboard is available at `/admin`. The dashboard uses GitHub OAuth only. The Worker verifies the GitHub identity against the single configured administrator username, issues an eight-hour HttpOnly/Secure/SameSite session cookie, stores only a SHA-256 hash of the session token in D1, and fails closed if OAuth configuration is missing. OAuth state is one-time and expires after ten minutes. Mutating admin requests require a same-origin `Origin` header. The dashboard shows aggregate events, anonymous session counts, daily activity, feature usage, sponsor controls, and blocked API-request summaries. Analytics become live after the Worker is deployed and its secrets are configured. The FastAPI/SQLite implementation in `backend/` remains available as a local/reference backend.

## Planned integrations

- TMDB as a potential additional metadata provider (requires API access and compliance with TMDB terms/attribution requirements).
- Internet Archive and other repositories only where the individual item has an explicit, verified download permission/license.
- OpenSubtitles or another authorized subtitle provider, subject to its API terms and credentials.
- Subtitle generation for user-provided or otherwise authorized media files.

## Product rules

1. Never infer that a title is downloadable just because a URL or file is publicly reachable.
2. Never bypass paywalls, DRM, premium restrictions, or copyright controls.
3. Distinguish `free_verified`, `paid_only`, and `no_verified_free_source`; the last state does not imply that a title is premium.
4. Show source, license/permission evidence, file size, format, and available quality before offering a download.
5. Keep basic discovery, watchlist, and subtitle functionality free where provider terms permit.
