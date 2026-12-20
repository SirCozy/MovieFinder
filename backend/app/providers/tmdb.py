import httpx

from app.config import settings
from app.schemas import MovieSearchResponse, MovieSummary


class ProviderNotConfiguredError(RuntimeError):
    pass


class TMDBProvider:
    """Movie metadata provider only. TMDB does not establish download rights."""

    async def search_movies(self, query: str, page: int = 1) -> MovieSearchResponse:
        if not settings.tmdb_api_key:
            raise ProviderNotConfiguredError("TMDB_API_KEY is not configured")

        url = f"{settings.tmdb_base_url.rstrip('/')}/search/movie"
        headers = {"Authorization": f"Bearer {settings.tmdb_api_key}"}
        params = {"query": query, "page": page, "include_adult": "false"}

        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.get(url, headers=headers, params=params)
            response.raise_for_status()
            payload = response.json()

        results = [
            MovieSummary(
                id=item["id"],
                title=item.get("title") or item.get("original_title") or "Untitled",
                overview=item.get("overview") or "",
                release_date=item.get("release_date") or None,
                poster_path=item.get("poster_path"),
                backdrop_path=item.get("backdrop_path"),
                vote_average=item.get("vote_average"),
            )
            for item in payload.get("results", [])
        ]
        return MovieSearchResponse(
            page=payload.get("page", page),
            total_results=payload.get("total_results", 0),
            total_pages=payload.get("total_pages", 0),
            results=results,
        )
