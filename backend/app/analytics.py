"""Allow-listed, low-data usage analytics."""
import re

ALLOWED_EVENTS = {
    "page_view",
    "movie_search",
    "movie_open",
    "watchlist_add",
    "watchlist_remove",
    "subtitle_search",
    "download_source_check",
    "player_open",
}
SESSION_PATTERN = re.compile(r"^[a-f0-9-]{16,64}$", re.IGNORECASE)


def validate_usage_event(event_name: str, session_id: str | None) -> tuple[str, str | None]:
    if event_name not in ALLOWED_EVENTS:
        raise ValueError("Unsupported analytics event.")
    if session_id is not None and not SESSION_PATTERN.fullmatch(session_id):
        raise ValueError("Invalid anonymous session identifier.")
    return event_name, session_id
