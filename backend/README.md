# MovieFinder API

FastAPI backend foundation. It currently provides a health endpoint and a TMDB movie-metadata search adapter.

## Run locally

```bash
cd backend
python -m venv .venv
# Windows: .venv\\Scripts\\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env  # Windows CMD; use cp on macOS/Linux
# Add your TMDB API read access token to .env
uvicorn app.main:app --reload
```

- Health: `GET /health`
- Search: `GET /api/v1/movies/search?query=Inception`
- API docs: `/docs`

## Important boundaries

TMDB is used for catalogue metadata only. It does not tell us whether a movie can legally be downloaded for free. Download availability must come from a separate source adapter that verifies item-level permission/license evidence before enabling a download.

Do not commit `.env` or API credentials. Configure `TMDB_API_KEY` as a server-side secret when deploying.
