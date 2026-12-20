"""Conservative source deduplication and rights-verification rules.

Discovery metadata is never sufficient on its own to authorize a download.
This module deliberately has no network or persistence side effects.
"""
from datetime import datetime
import re
import unicodedata


def normalize_title(value: str) -> str:
    value = unicodedata.normalize("NFKD", value).casefold()
    value = "".join(char for char in value if not unicodedata.combining(char))
    value = re.sub(r"[^a-z0-9]+", " ", value)
    return " ".join(value.split())


def deduplicate_candidates(candidates: list[dict]) -> list[dict]:
    """Remove repeated records for the same source item, never merge rights evidence."""
    seen: set[tuple[str, str]] = set()
    unique = []
    for candidate in candidates:
        source = str(candidate.get("source") or "unknown").casefold()
        identifier = str(candidate.get("identifier") or "").strip()
        if not identifier:
            continue
        key = (source, identifier.casefold())
        if key in seen:
            continue
        seen.add(key)
        unique.append(candidate)
    return unique


def evaluate_rights_review(evidence: dict) -> dict:
    """Return a safe availability state from explicit, item-specific review evidence."""
    required_text = (
        "reviewer",
        "rights_authority_evidence",
        "license_text",
        "file_inspection_note",
    )
    missing = [field for field in required_text if not str(evidence.get(field, "")).strip()]

    reviewed_at = str(evidence.get("reviewed_at", "")).strip()
    try:
        datetime.fromisoformat(reviewed_at.replace("Z", "+00:00"))
    except ValueError:
        missing.append("valid_reviewed_at")

    for field in ("rights_confirmed", "license_applies_to_file", "attribution_reviewed"):
        if evidence.get(field) is not True:
            missing.append(field)

    if missing:
        return {
            "availability_status": "no_verified_free_source",
            "license_review_status": "candidate_requires_human_review",
            "missing_evidence": missing,
        }

    if evidence.get("rejected") is True:
        return {
            "availability_status": "no_verified_free_source",
            "license_review_status": "rejected",
            "missing_evidence": [],
        }

    return {
        "availability_status": "free_verified",
        "license_review_status": "approved",
        "missing_evidence": [],
    }
