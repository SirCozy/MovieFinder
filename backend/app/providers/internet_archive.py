import re
from urllib.parse import quote

import httpx


SEARCH_URL = "https://archive.org/advancedsearch.php"
METADATA_URL = "https://archive.org/metadata/{identifier}"

# Conservative allow-list. A matching metadata field is a candidate signal,
# not proof that the uploader had the rights to publish the work.
ALLOWED_LICENSE_MARKERS = (
    "creativecommons.org/publicdomain/zero/1.0",
    "creativecommons.org/publicdomain/mark/1.0",
    "creativecommons.org/licenses/by/4.0",
    "creativecommons.org/licenses/by-sa/4.0",
)


def _license_candidate(value: str) -> bool:
    normalized = value.lower().strip()
    return any(marker in normalized for marker in ALLOWED_LICENSE_MARKERS)


def _safe_video_files(files: list[dict]) -> list[dict]:
    found = []
    for item in files:
        name = item.get("name", "")
        fmt = (item.get("format") or "").lower()
        if not name or name.startswith("__") or item.get("private") == "true":
            continue
        if fmt not in {"mpeg4", "h.264", "h264", "ogg video", "matroska", "quicktime"}:
            continue
        if not re.search(r"\.(mp4|m4v|ogv|mkv|mov)$", name, re.IGNORECASE):
            continue
        try:
            size = int(item.get("size", 0))
        except (TypeError, ValueError):
            size = 0
        found.append({
            "name": name,
            "format": fmt,
            "size_bytes": size or None,
            "download_url": f"https://archive.org/download/{{quote('', safe='')}}"  # replaced below
        })
        found[-1]["download_url"] = "https://archive.org/download/" + quote(item.get("identifier", ""), safe="") + "/" + quote(name, safe="/")
    return found


class InternetArchiveProvider:
    """Finds possible openly licensed media; it does not make final rights decisions."""

    async def search_candidates(self, query: str, rows: int = 12) -> list[dict]:
        params = {
            "q": f'mediatype:movies AND title:("{query}")',
            "fl[]": ["identifier", "title", "year", "licenseurl", "rights", "description"],
            "rows": rows,
            "page": 1,
            "output": "json",
        }
        async with httpx.AsyncClient(timeout=20.0) as client:
            response = await client.get(SEARCH_URL, params=params)
            response.raise_for_status()
            docs = response.json().get("response", {}).get("docs", [])

            candidates = []
            for doc in docs:
                identifier = doc.get("identifier")
                if not identifier:
                    continue
                license_value = doc.get("licenseurl") or doc.get("rights") or ""
                if isinstance(license_value, list):
                    license_value = " ".join(str(v) for v in license_value)
                license_value = str(license_value)

                # Require explicit, allow-listed license metadata before even
                # presenting a downloadable candidate.
                if not _license_candidate(license_value):
                    continue

                meta_response = await client.get(METADATA_URL.format(identifier=quote(identifier, safe="")))
                if meta_response.status_code == 404:
                    continue
                meta_response.raise_for_status()
                metadata = meta_response.json().get("metadata", {})
                files = metadata.get("files", [])
                for file in files:
                    file["identifier"] = identifier
                videos = _safe_video_files(files)
                if not videos:
                    continue

                candidates.append({
                    "identifier": identifier,
                    "title": doc.get("title") or identifier,
                    "year": doc.get("year"),
                    "license_metadata": license_value,
                    "license_review_status": "candidate_requires_human_review",
                    "availability_status": "no_verified_free_source",
                    "rights_note": "The repository metadata matches an allow-listed license marker. Rights ownership and license applicability still require review before this can be marked free_verified.",
                    "files": videos,
                    "source_page": f"https://archive.org/details/{quote(identifier, safe='')}",
                })
            return candidates
