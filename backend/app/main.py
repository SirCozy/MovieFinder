from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
import httpx

from app.config import settings
from app.providers.internet_archive import InternetArchiveProvider
from app.providers.tmdb import ProviderNotConfiguredError, TMDBProvider
from app.schemas import DownloadCandidateResponse, MovieSearchResponse
from app.verification import deduplicate_candidates

app = FastAPI(title="MovieFinder API", version="0.2.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["GET"],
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
