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


class DownloadCandidateFile(BaseModel):
    name: str
    format: str
    size_bytes: int | None = None
    download_url: str


class DownloadCandidate(BaseModel):
    identifier: str
    title: str
    year: str | int | None = None
    license_metadata: str
    license_review_status: str
    availability_status: str
    rights_note: str
    files: list[DownloadCandidateFile]
    source_page: str


class DownloadCandidateResponse(BaseModel):
    source: str = "internet_archive"
    results: list[DownloadCandidate] = Field(default_factory=list)
