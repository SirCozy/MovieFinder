# MovieFinder API

FastAPI backend foundation.

## Current endpoints

- `GET /health` — service health.
- `GET /api/v1/movies/search?query=Inception` — movie metadata from TMDB.
- `GET /api/v1/download-candidates?query=Night%20of%20the%20Living%20Dead` — possible Internet Archive downloads with explicit allow-listed license metadata.\n- `POST /api/v1/analytics/events` — records an allow-listed anonymous usage event.\n- `GET /api/v1/admin/analytics` — protected usage summary (`X-Admin-Token`).\n- `GET /api/v1/admin/rights-reviews` — protected persisted rights-review records.\n- `POST /api/v1/admin/rights-reviews` — protected rights-review submission.

## Run locally

```bash
cd backend
python -m venv .venv
# Windows CMD: .venv\\Scripts\\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env
# Add your TMDB API read access token and a long random ADMIN_API_TOKEN to .env
uvicorn app.main:app --reload
```

## Tests

From the `backend` directory, run:

```bash
python -m unittest discover -s tests
```

## Storage and usage analytics\n\nThe API uses Python's built-in SQLite support; no paid database or extra database package is required. By default it creates `./data/moviefinder.db` relative to the backend working directory. Set `MOVIEFINDER_DB_PATH` to a persistent writable path in deployment. The database stores rights-review records and aggregateable usage events.\n\nThe analytics endpoint accepts only a small allow-list of event names and an optional random anonymous session ID. It does not accept movie titles, email addresses, IP addresses, device fingerprints, or arbitrary event properties. The current implementation does not create user accounts or track identifiable people. Add a clear privacy notice before enabling analytics in a public release.\n\nAdmin endpoints require `ADMIN_API_TOKEN` via the `X-Admin-Token` header. Keep this secret out of frontend code and never commit the real token. This is a basic shared-secret admin gate; production should move to proper authenticated admin identities and rate limiting.\n\nSQLite is suitable for development and modest single-instance deployments. Some free hosting platforms erase local files on restart/redeploy, so production analytics will only persist if the selected host provides a persistent disk. Otherwise configure a free managed database tier later.\n\n## Candidate verification engine

`app/verification.py` provides conservative, testable rules for deduplicating repeated records from the same source and evaluating item-specific rights-review evidence. Records from different sources are never collapsed into one rights record. A candidate remains `no_verified_free_source` unless a reviewer records rights-authority evidence, the applicable license text, inspection of the exact file, a valid review timestamp, confirmation that the rights and license apply to that file, and a review of attribution obligations. Rejected reviews remain unavailable.

The API now has protected endpoints for recording and listing review decisions. The current shared-token gate is an initial safeguard, not a full role-based admin system. The API does not expose direct file download URLs.

## Rights and safety boundary

TMDB is used for catalogue metadata only. It does not establish download rights.

The Internet Archive adapter is deliberately conservative. It only returns items whose metadata contains an allow-listed public-domain/Creative Commons license marker and whose metadata lists a supported video file. It still labels every result `candidate_requires_human_review` and `no_verified_free_source`. Repository metadata is user-supplied and may be incomplete or incorrect. We must inspect item-level rights, license scope, attribution requirements, uploader authority, and the actual file before marking anything `free_verified`.

Never bypass DRM, paywalls, premium restrictions, or copyright controls. A reachable file URL is not proof of permission.
