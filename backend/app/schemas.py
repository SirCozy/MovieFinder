from pydantic import BaseModel, Field


class MovieSummary(BaseModel):
    id: int
    title: str
    overview: str = ""
    release_date: str | None = None
    poster_path: str | None = None
    backdrop_path: str | None = None
    vote_average: float | None = None
    source: str = "tmdb"


class MovieSearchResponse(BaseModel):
    page: int
    total_results: int
    total_pages: int
    results: list[MovieSummary] = Field(default_factory=list)


class AvailabilityStatus(BaseModel):
    # These values must only be assigned by a future rights-verification adapter.
    status: str = "no_verified_free_source"
    explanation: str = "No authorized free download source has been verified. This does not mean the title is paid-only."
