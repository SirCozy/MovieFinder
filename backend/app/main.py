import hmac

from fastapi import FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
import httpx

from app.config import settings
from app.analytics import validate_usage_event
from app.database import initialize_database, list_rights_reviews, record_usage_event, save_rights_review, usage_summary
from app.providers.internet_archive import InternetArchiveProvider
from app.providers.tmdb import ProviderNotConfiguredError, TMDBProvider
from app.schemas import DownloadCandidateResponse, MovieSearchResponse, RightsReviewRequest, UsageEventRequest
from app.verification import deduplicate_candidates

app = FastAPI(title="MovieFinder API", version="0.2.0")
initialize_database()

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

metadata_provider = TMDBProvider()
archive_provider = InternetArchiveProvider()


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "service": "moviefinder-api"}


@app.get("/api/v1/movies/search", response_model=MovieSearchResponse)
async def search_movies(
    query: str = Query(min_length=1, max_length=120),
    page: int = Query(default=1, ge=1, le=500),
) -> MovieSearchResponse:
    try:
        return await metadata_provider.search_movies(query.strip(), page)
    except ProviderNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail="Movie metadata provider is not configured yet.") from exc
    except httpx.HTTPStatusError as exc:
        raise HTTPException(status_code=502, detail="Movie metadata provider returned an error.") from exc
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail="Could not reach movie metadata provider.") from exc


@app.get("/api/v1/download-candidates", response_model=DownloadCandidateResponse)
async def search_download_candidates(
    query: str = Query(min_length=2, max_length=120),
) -> DownloadCandidateResponse:
    try:
        candidates = await archive_provider.search_candidates(query.strip())
        return DownloadCandidateResponse(results=deduplicate_candidates(candidates))
    except httpx.HTTPStatusError as exc:
        raise HTTPException(status_code=502, detail="Internet Archive returned an error.") from exc
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail="Could not reach Internet Archive.") from exc


@app.post("/api/v1/analytics/events", status_code=202)
async def track_usage_event(payload: UsageEventRequest) -> dict[str, str]:
    try:
        event_name, session_id = validate_usage_event(
            payload.event_name, payload.anonymous_session_id
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    record_usage_event(event_name, session_id)
    return {"status": "accepted"}


def require_admin_token(token: str | None) -> None:
    if not settings.admin_api_token:
        raise HTTPException(status_code=503, detail="Admin access is not configured.")
    if not token or not hmac.compare_digest(token, settings.admin_api_token):
        raise HTTPException(status_code=401, detail="Invalid admin token.")


@app.get("/api/v1/admin/analytics")
async def get_usage_analytics(x_admin_token: str | None = Header(default=None)) -> dict:
    require_admin_token(x_admin_token)
    return usage_summary()


@app.get("/api/v1/admin/rights-reviews")
async def get_rights_review_records(x_admin_token: str | None = Header(default=None)) -> list[dict]:
    require_admin_token(x_admin_token)
    return list_rights_reviews()


@app.post("/api/v1/admin/rights-reviews")
async def submit_rights_review(
    payload: RightsReviewRequest,
    x_admin_token: str | None = Header(default=None),
) -> dict:
    require_admin_token(x_admin_token)
    from app.verification import evaluate_rights_review

    result = evaluate_rights_review(payload.evidence)
    save_rights_review(payload.source, payload.identifier, result, payload.evidence)
    return {
        "source": payload.source,
        "identifier": payload.identifier,
        **result,
    }
