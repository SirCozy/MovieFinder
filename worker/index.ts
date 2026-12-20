interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta?: { changes?: number; rows_read?: number; rows_written?: number };
}
interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}
interface D1Database {
  prepare(query: string): D1Statement;
  batch<T = unknown>(statements: D1Statement[]): Promise<D1Result<T>[]>;
}
interface Env {
  DB: D1Database;
  TMDB_API_KEY?: string;
  ADMIN_API_TOKEN?: string;
}
const ALLOWED_EVENTS = new Set([
  "page_view", "movie_search", "movie_open", "watchlist_add",
  "watchlist_remove", "subtitle_search", "download_source_check", "player_open",
]);
const LICENSE_MARKERS = [
  "creativecommons.org/publicdomain/zero/1.0",
  "creativecommons.org/publicdomain/mark/1.0",
  "creativecommons.org/licenses/by/4.0",
  "creativecommons.org/licenses/by-sa/4.0",
];
const VIDEO_FORMATS = new Set(["mpeg4", "h.264", "h264", "ogg video", "matroska", "quicktime"]);
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const error = (message: string, status: number) => json({ detail: message }, status);

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function authorized(request: Request, env: Env): boolean {
  const expected = env.ADMIN_API_TOKEN || "";
  const supplied = request.headers.get("X-Admin-Token") || "";
  return Boolean(expected && supplied && safeEqual(expected, supplied));
}
function normalizeLicense(value: unknown): string {
  return Array.isArray(value) ? value.map(String).join(" ") : String(value || "");
}
function isLicenseCandidate(value: string): boolean {
  const normalized = value.toLowerCase().trim();
  return LICENSE_MARKERS.some(marker => normalized.includes(marker));
}
function safeVideoFiles(files: unknown[]): Array<{name:string;format:string;size_bytes:number|null}> {
  const found: Array<{name:string;format:string;size_bytes:number|null}> = [];
  for (const raw of files) {
    if (!raw || typeof raw !== "object") continue;
    const file = raw as Record<string, unknown>;
    const name = String(file.name || "");
    const format = String(file.format || "").toLowerCase();
    if (!name || name.startsWith("__") || file.private === "true" || !VIDEO_FORMATS.has(format)) continue;
    if (!/\.(mp4|m4v|ogv|mkv|mov)$/i.test(name)) continue;
    const size = Number.parseInt(String(file.size || ""), 10);
    found.push({ name, format, size_bytes: Number.isFinite(size) && size > 0 ? size : null });
  }
  return found;
}
function evaluateRights(evidence: Record<string, unknown>) {
  if (evidence.rejected === true) {
    return { availability_status: "no_verified_free_source", license_review_status: "rejected", missing_evidence: [] as string[] };
  }
  const required = ["reviewer", "rights_authority_evidence", "license_text", "file_inspection_note"];
  const missing = required.filter(key => !String(evidence[key] || "").trim());
  const reviewedAt = String(evidence.reviewed_at || "").trim();
  if (!reviewedAt || Number.isNaN(Date.parse(reviewedAt))) missing.push("valid_reviewed_at");
  for (const key of ["rights_confirmed", "license_applies_to_file", "attribution_reviewed"]) {
    if (evidence[key] !== true) missing.push(key);
  }
  if (missing.length) {
    return { availability_status: "no_verified_free_source", license_review_status: "candidate_requires_human_review", missing_evidence: missing };
  }
  return { availability_status: "free_verified", license_review_status: "approved", missing_evidence: [] as string[] };
}

function escapeSparql(value: string): string {
  return Array.from(value, ch => ch === String.fromCharCode(92) ? String.fromCharCode(92, 92) : ch === String.fromCharCode(34) ? String.fromCharCode(92, 34) : (ch === String.fromCharCode(10) || ch === String.fromCharCode(13) || ch === String.fromCharCode(9)) ? " " : ch).join("");
}
async function searchOpenCatalog(url: URL) {
  const query = (url.searchParams.get("query") || "").trim();
  const type = url.searchParams.get("type") === "tv" ? "tv" : "movie";
  if (query.length < 2 || query.length > 100) return error("Query must contain 2 to 100 characters.", 422);

  // Use Wikidata's public MediaWiki API directly. The old SPARQL MWAPI
  // service is not supported by the current Wikidata Query Service.
  const searchUrl = new URL("https://www.wikidata.org/w/api.php");
  searchUrl.searchParams.set("action", "wbsearchentities");
  searchUrl.searchParams.set("search", query);
  searchUrl.searchParams.set("language", "en");
  searchUrl.searchParams.set("uselang", "en");
  searchUrl.searchParams.set("type", "item");
  searchUrl.searchParams.set("limit", "30");
  searchUrl.searchParams.set("format", "json");

  const headers = {
    Accept: "application/json",
    "User-Agent": "MovieFinder/0.1 (open metadata search; contact via project repository)",
  };
  const searchResponse = await fetch(searchUrl, { headers });
  if (!searchResponse.ok) return error("Open metadata provider is temporarily unavailable.", 502);
  const searchPayload = await searchResponse.json() as any;
  const searchResults = Array.isArray(searchPayload?.search) ? searchPayload.search : [];
  const ids = searchResults
    .map((item: any) => String(item.id || ""))
    .filter((id: string) => /^Q[1-9][0-9]*$/.test(id));

  if (!ids.length) {
    return json({ provider: "wikidata", media_type: type, total_results: 0, results: [] });
  }

  const entitiesUrl = new URL("https://www.wikidata.org/w/api.php");
  entitiesUrl.searchParams.set("action", "wbgetentities");
  entitiesUrl.searchParams.set("ids", ids.join("|"));
  entitiesUrl.searchParams.set("props", "claims|labels");
  entitiesUrl.searchParams.set("languages", "en");
  entitiesUrl.searchParams.set("format", "json");
  const entitiesResponse = await fetch(entitiesUrl, { headers });
  if (!entitiesResponse.ok) return error("Open metadata provider is temporarily unavailable.", 502);
  const entitiesPayload = await entitiesResponse.json() as any;
  const genreIds = Array.from(new Set(ids.flatMap((id: string) => {
    const claims = entitiesPayload?.entities?.[id]?.claims || {};
    return (Array.isArray(claims.P136) ? claims.P136 : [])
      .map((claim: any) => claim?.mainsnak?.datavalue?.value?.id)
      .filter((value: unknown): value is string => typeof value === "string" && /^Q[1-9][0-9]*$/.test(value));
  })));
  let genreEntities: Record<string, any> = {};
  if (genreIds.length) {
    const genreUrl = new URL("https://www.wikidata.org/w/api.php");
    genreUrl.searchParams.set("action", "wbgetentities");
    genreUrl.searchParams.set("ids", genreIds.slice(0, 100).join("|"));
    genreUrl.searchParams.set("props", "labels");
    genreUrl.searchParams.set("languages", "en");
    genreUrl.searchParams.set("format", "json");
    const genreResponse = await fetch(genreUrl, { headers });
    if (genreResponse.ok) {
      const genrePayload = await genreResponse.json() as any;
      genreEntities = genrePayload?.entities || {};
    }
  }
  const acceptedTypes = type === "movie"
    ? new Set(["Q11424", "Q24869", "Q24862", "Q202866"])
    : new Set(["Q5398426", "Q15416", "Q21191270"]);

  const results = searchResults.flatMap((item: any) => {
    const id = String(item.id || "");
    const entity = entitiesPayload?.entities?.[id];
    if (!entity || entity.missing !== undefined) return [];
    const claims = entity.claims || {};
    const instanceClaims = Array.isArray(claims.P31) ? claims.P31 : [];
    const instanceTypes = instanceClaims
      .map((claim: any) => claim?.mainsnak?.datavalue?.value?.id)
      .filter((value: unknown): value is string => typeof value === "string");
    if (!instanceTypes.some((value: string) => acceptedTypes.has(value))) return [];

    const releaseClaim = Array.isArray(claims.P577) ? claims.P577[0] : null;
    const releaseValue = releaseClaim?.mainsnak?.datavalue?.value?.time;
    const imdbClaim = Array.isArray(claims.P345) ? claims.P345[0] : null;
    const imdbValue = imdbClaim?.mainsnak?.datavalue?.value;
    const genreClaims = Array.isArray(claims.P136) ? claims.P136 : [];
    const genres = genreClaims
      .map((claim: any) => claim?.mainsnak?.datavalue?.value?.id)
      .map((genreId: string) => genreEntities[genreId]?.labels?.en?.value)
      .filter((label: unknown): label is string => typeof label === "string");
    return [{
      id,
      title: item.label || id,
      overview: item.description || "",
      release_date: typeof releaseValue === "string" ? releaseValue.replace(/^\+/, "").slice(0, 10) : null,
      genre: genres.slice(0, 3).join(", "),
      poster_url: null,
      imdb_id: typeof imdbValue === "string" ? imdbValue : null,
      poster_url: (() => {
        const imageClaim = Array.isArray(claims.P18) ? claims.P18[0] : null;
        const filename = imageClaim?.mainsnak?.datavalue?.value;
        if (typeof filename !== "string" || !filename.trim()) return null;
        const imageUrl = new URL(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(filename)}`);
        imageUrl.searchParams.set("width", "500");
        return imageUrl.toString();
      })(),
      source: "wikidata",
      source_url: `https://www.wikidata.org/wiki/${id}`,
      artwork_source: (() => {
        const imageClaim = Array.isArray(claims.P18) ? claims.P18[0] : null;
        const filename = imageClaim?.mainsnak?.datavalue?.value;
        return typeof filename === "string" && filename.trim()
          ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(filename)}`
          : null;
      })(),
    }];
  }).sort((a: any, b: any) => {
    const needle = query.toLocaleLowerCase();
    const aTitle = a.title.toLocaleLowerCase();
    const bTitle = b.title.toLocaleLowerCase();
    const score = (title: string) => title === needle ? 0 : title.startsWith(needle) ? 1 : 2;
    return score(aTitle) - score(bTitle) || aTitle.localeCompare(bTitle);
  });

  return json({ provider: "wikidata", media_type: type, total_results: results.length, results }, 200);
}
async function searchMovies(url: URL, env: Env) {
  const query = (url.searchParams.get("query") || "").trim();
  const page = Number(url.searchParams.get("page") || "1");
  if (!query || query.length > 120 || !Number.isInteger(page) || page < 1 || page > 500) return error("Invalid query or page.", 422);
  if (!env.TMDB_API_KEY) return error("Movie metadata provider is not configured yet.", 503);
  const endpoint = new URL("https://api.themoviedb.org/3/search/movie");
  endpoint.searchParams.set("query", query);
  endpoint.searchParams.set("page", String(page));
  endpoint.searchParams.set("include_adult", "false");
  const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${env.TMDB_API_KEY}` } });
  if (!response.ok) return error("Movie metadata provider returned an error.", 502);
  const payload = await response.json() as Record<string, any>;
  return json({
    page: payload.page || page,
    total_results: payload.total_results || 0,
    total_pages: payload.total_pages || 0,
    results: (payload.results || []).map((item: Record<string, any>) => ({
      id: item.id,
      title: item.title || item.original_title || "Untitled",
      overview: item.overview || "",
      release_date: item.release_date || null,
      poster_path: item.poster_path || null,
      backdrop_path: item.backdrop_path || null,
      vote_average: item.vote_average ?? null,
      source: "tmdb",
    })),
  });
}
async function searchDownloadCandidates(url: URL) {
  const query = (url.searchParams.get("query") || "").trim();
  if (query.length < 2 || query.length > 120) return error("Query must contain 2 to 120 characters.", 422);
  const search = new URL("https://archive.org/advancedsearch.php");
  search.searchParams.set("q", `mediatype:movies AND title:("${query.replace(/["\\]/g, " ")}")`);
  for (const field of ["identifier", "title", "year", "licenseurl", "rights"]) search.searchParams.append("fl[]", field);
  search.searchParams.set("rows", "12");
  search.searchParams.set("page", "1");
  search.searchParams.set("output", "json");
  const response = await fetch(search);
  if (!response.ok) return error("Internet Archive returned an error.", 502);
  const payload = await response.json() as any;
  const docs = payload?.response?.docs || [];
  const results: any[] = [];
  const seen = new Set<string>();
  for (const doc of docs) {
    const identifier = String(doc.identifier || "").trim();
    if (!identifier || seen.has(identifier.toLowerCase())) continue;
    seen.add(identifier.toLowerCase());
    const license = normalizeLicense(doc.licenseurl || doc.rights);
    if (!isLicenseCandidate(license)) continue;
    const metaResponse = await fetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`);
    if (!metaResponse.ok) continue;
    const metadata = await metaResponse.json() as any;
    const files = safeVideoFiles(metadata?.files || []);
    if (!files.length) continue;
    results.push({
      source: "internet_archive",
      identifier,
      title: doc.title || identifier,
      year: doc.year || null,
      license_metadata: license,
      license_review_status: "candidate_requires_human_review",
      availability_status: "no_verified_free_source",
      rights_note: "Repository metadata matches an allow-listed license marker. Rights ownership and license applicability still require review before this can be marked free_verified.",
      files,
      source_page: `https://archive.org/details/${encodeURIComponent(identifier)}`,
    });
  }
  return json({ source: "internet_archive", results });
}
async function analytics(request: Request, env: Env) {
  let payload: any;
  try { payload = await request.json(); } catch { return error("Invalid JSON body.", 400); }
  const eventName = String(payload?.event_name || "");
  const session = payload?.anonymous_session_id == null ? null : String(payload.anonymous_session_id);
  if (!ALLOWED_EVENTS.has(eventName)) return error("Unsupported event name.", 422);
  if (session !== null && (session.length > 64 || !/^[A-Za-z0-9-]+$/.test(session))) return error("Invalid anonymous session ID.", 422);
  await env.DB.prepare("INSERT INTO usage_events (event_name, anonymous_session_id) VALUES (?, ?)").bind(eventName, session).run();
  return json({ status: "accepted" }, 202);
}
async function adminAnalytics(env: Env) {
  const [total, sessions, events, days] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS count FROM usage_events").first<{count:number}>(),
    env.DB.prepare("SELECT COUNT(DISTINCT anonymous_session_id) AS count FROM usage_events WHERE anonymous_session_id IS NOT NULL").first<{count:number}>(),
    env.DB.prepare("SELECT event_name, COUNT(*) AS count FROM usage_events GROUP BY event_name ORDER BY count DESC").all<{event_name:string;count:number}>(),
    env.DB.prepare("SELECT date(created_at) AS day, COUNT(*) AS events FROM usage_events WHERE created_at >= datetime('now', '-30 days') GROUP BY date(created_at) ORDER BY day ASC").all<{day:string;events:number}>(),
  ]);
  return json({
    total_events: Number(total?.count || 0),
    unique_anonymous_sessions: Number(sessions?.count || 0),
    events_by_name: events.results || [],
    daily_events: days.results || [],
  });
}
async function rightsReviews(request: Request, env: Env) {
  if (request.method === "GET") {
    const rows = await env.DB.prepare("SELECT source, identifier, review_status, availability_status, evidence_json, created_at FROM rights_reviews ORDER BY created_at DESC LIMIT 200").all();
    return json(rows.results || []);
  }
  let payload: any;
  try { payload = await request.json(); } catch { return error("Invalid JSON body.", 400); }
  const source = String(payload?.source || "").trim();
  const identifier = String(payload?.identifier || "").trim();
  const evidence = payload?.evidence;
  if (!source || source.length > 80 || !identifier || identifier.length > 200 || !evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
    return error("Invalid rights-review payload.", 422);
  }
  const result = evaluateRights(evidence);
  await env.DB.prepare(`INSERT INTO rights_reviews (source, identifier, review_status, availability_status, evidence_json)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(source, identifier) DO UPDATE SET
      review_status=excluded.review_status,
      availability_status=excluded.availability_status,
      evidence_json=excluded.evidence_json,
      created_at=CURRENT_TIMESTAMP`)
    .bind(source, identifier, result.license_review_status, result.availability_status, JSON.stringify(evidence)).run();
  return json({ source, identifier, ...result });
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return json({ status: "ok", service: "moviefinder-api" });
    if (url.pathname === "/api/v1/catalog/search" && request.method === "GET") return searchOpenCatalog(url).catch(() => error("Search provider is temporarily unavailable. Please try again.", 502));
    if (url.pathname === "/api/v1/movies/search" && request.method === "GET") return searchMovies(url, env);
    if (url.pathname === "/api/v1/download-candidates" && request.method === "GET") return searchDownloadCandidates(url);
    if (url.pathname === "/api/v1/analytics/events" && request.method === "POST") return analytics(request, env);
    if (url.pathname === "/api/v1/admin/analytics" && request.method === "GET") {
      if (!env.ADMIN_API_TOKEN) return error("Admin access is not configured.", 503);
      if (!authorized(request, env)) return error("Invalid admin token.", 401);
      return adminAnalytics(env);
    }
    if (url.pathname === "/api/v1/admin/rights-reviews" && (request.method === "GET" || request.method === "POST")) {
      if (!env.ADMIN_API_TOKEN) return error("Admin access is not configured.", 503);
      if (!authorized(request, env)) return error("Invalid admin token.", 401);
      return rightsReviews(request, env);
    }
    if (url.pathname.startsWith("/api/")) return error("Not found.", 404);
    return error("Not found.", 404);
  },
};
