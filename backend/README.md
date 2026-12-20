# MovieFinder API

FastAPI backend foundation.

## Current endpoints

- `GET /health` — service health.
- `GET /api/v1/movies/search?query=Inception` — movie metadata from TMDB.
- `GET /api/v1/download-candidates?query=Night%20of%20the%20Living%20Dead` — possible Internet Archive downloads with explicit allow-listed license metadata.

## Run locally

```bash
cd backend
python -m venv .venv
# Windows CMD: .venv\\Scripts\\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env
# Add your TMDB API read access token to .env
uvicorn app.main:app --reload
```

## Tests

From the `backend` directory, run:

```bash
python -m unittest discover -s tests
```

## Rights and safety boundary

TMDB is used for catalogue metadata only. It does not establish download rights.

The Internet Archive adapter is deliberately conservative. It only returns items whose metadata contains an allow-listed public-domain/Creative Commons license marker and whose metadata lists a supported video file. It still labels every result `candidate_requires_human_review` and `no_verified_free_source`. Repository metadata is user-supplied and may be incomplete or incorrect. We must inspect item-level rights, license scope, attribution requirements, uploader authority, and the actual file before marking anything `free_verified`.

Never bypass DRM, paywalls, premium restrictions, or copyright controls. A reachable file URL is not proof of permission.
