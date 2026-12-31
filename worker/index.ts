import { evaluateCreativeCommonsEvidence, inspectDerivativeOrRemaster, isSafeEvidenceUrl } from "./file-rights.ts";
import { inspectArchiveFeatureFilm, isArchiveFeatureFilmFile } from "./archive-validation.ts";
import { evaluateRegistryAutoReview } from "./auto-review.ts";
import { evaluateTerritoryEligibility } from "./rights-eligibility.ts";
interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta?: { changes?: number; rows_read?: number; rows_written?: number; last_row_id?: number };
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
  RATE_LIMIT_SALT?: string;
  PAYSTACK_SECRET_KEY?: string;
  APP_BASE_URL?: string;
  GITHUB_OAUTH_CLIENT_ID?: string;
  GITHUB_OAUTH_CLIENT_SECRET?: string;
  ADMIN_GITHUB_USERNAME?: string;
  OPENSUBTITLES_API_KEY?: string;
}
const ALLOWED_EVENTS = new Set([
  "page_view", "movie_search", "movie_open", "watchlist_add",
  "watchlist_remove", "subtitle_search", "download_source_check", "player_open", "feedback_submit",
]);
const LICENSE_MARKERS = [
  "creativecommons.org/publicdomain/zero/1.0",
  "creativecommons.org/licenses/by/4.0",
  "creativecommons.org/licenses/by-sa/4.0",
];
const VIDEO_FORMATS = new Set(["mpeg4", "h.264", "h264", "ogg video", "matroska", "quicktime", "webm", "ogg", "theora"]);
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};
const json = (data: unknown, status = 200, extraHeaders: Record<string,string> = {}) => Response.json(data, { status, headers: { ...SECURITY_HEADERS, ...extraHeaders } });
const ARTWORK_HOSTS = new Set(["images.metahub.space", "upload.wikimedia.org", "static.tvmaze.com", "image.tmdb.org", "images.unsplash.com", "s4.anilist.co"]);
export function isAllowedArtworkUrl(value: unknown): boolean {
  try {
    const parsed = new URL(String(value || ""));
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && (!parsed.port || parsed.port === "443") && ARTWORK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch { return false; }
}
async function cacheWorkerResponse(request: Request, ttlSeconds: number, producer: () => Promise<Response>): Promise<Response> {
  const cache = (globalThis as any).caches?.default;
  if (cache) { try { const hit = await cache.match(request); if (hit) return hit; } catch { /* Cache is optional. */ } }
  const response = await producer();
  if (!response.ok) return response;
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", `public, max-age=${ttlSeconds}, s-maxage=${ttlSeconds}`);
  headers.set("CDN-Cache-Control", `public, max-age=${ttlSeconds}`);
  const cached = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  if (cache) { try { await cache.put(request, cached.clone()); } catch { /* Cache is optional. */ } }
  return cached;
}
async function proxyArtwork(request: Request): Promise<Response> {
  const source = new URL(request.url).searchParams.get("url") || "";
  if (!isAllowedArtworkUrl(source)) return error("Artwork host is not permitted.", 422);
  return cacheWorkerResponse(request, 86400, async () => {
    try {
      const upstream = await fetch(source, { headers: { Accept: "image/avif,image/webp,image/png,image/jpeg" }, redirect: "follow" });
      const finalUrl = upstream.url || source;
      if (!upstream.ok || !isAllowedArtworkUrl(finalUrl)) return error("Artwork is temporarily unavailable.", 502);
      const contentType = upstream.headers.get("Content-Type") || "";
      if (!/^image\/(avif|webp|png|jpeg|gif)(;|$)/i.test(contentType)) return error("Artwork response was not an image.", 502);
      const length = Number(upstream.headers.get("Content-Length") || 0);
      if (length > 8 * 1024 * 1024) return error("Artwork image is too large.", 413);
      return new Response(upstream.body, { status: 200, headers: { "Content-Type": contentType, "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=86400, s-maxage=86400" } });
    } catch { return error("Artwork is temporarily unavailable.", 502); }
  });
}
const error = (message: string, status: number) => json({ detail: message }, status);
async function recordApiTraffic(env: Env, endpoint: string, status: number): Promise<void> {
  const blocked = status === 401 || status === 403 || status === 429;
  await env.DB.prepare(`INSERT INTO api_traffic_hourly
    (hour_bucket, endpoint, total_requests, allowed_requests, blocked_requests)
    VALUES (strftime('%Y-%m-%d %H:00:00','now'), ?, 1, ?, ?)
    ON CONFLICT(hour_bucket, endpoint) DO UPDATE SET
      total_requests=total_requests+1,
      allowed_requests=allowed_requests+excluded.allowed_requests,
      blocked_requests=blocked_requests+excluded.blocked_requests`)
    .bind(endpoint, blocked ? 0 : 1, blocked ? 1 : 0).run();
}


export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function normalizeLicense(value: unknown): string {
  return Array.isArray(value) ? value.map(String).join(" ") : String(value || "");
}
export function isLicenseCandidateForTest(value: string): boolean {
  const normalized = value.toLowerCase().trim();
  return LICENSE_MARKERS.some(marker => normalized.includes(marker));
}
export function normalizeTitle(value: unknown): string {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function rankCatalogResults(results: any[], query: string, requestedYear = "") {
  const wanted = normalizeTitle(query);
  const seen = new Set<string>();
  const ranked = results.flatMap((item: any, index: number) => {
    const title = String(item?.title || item?.name || "").trim();
    if (!title) return [];
    const normalized = normalizeTitle(title);
    const date = String(item?.release_date || item?.first_air_date || "");
    const year = date.match(/(?:18|19|20|21)\d{2}/)?.[0] || "unknown";
    const key = `${normalized}|${year}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const titleScore = normalized === wanted ? 0
      : normalized.startsWith(wanted) ? 1
      : normalized.includes(wanted) ? 2
      : wanted.split(" ").filter(Boolean).every(word => normalized.includes(word)) ? 3 : 4;
    const yearScore = requestedYear && year === requestedYear ? 0 : 1;
    return [{ item, index, titleScore, yearScore }];
  });
  ranked.sort((a, b) => a.titleScore - b.titleScore || a.yearScore - b.yearScore || a.index - b.index);
  return ranked.map(entry => entry.item);
}

export function mapCinemetaMeta(meta: any, type: "movie" | "tv") {
  const imdbId = String(meta?.imdb_id || meta?.id || "");
  const title = String(meta?.name || meta?.title || "").trim();
  if (!/^tt[0-9]{7,10}$/.test(imdbId) || !title) return null;
  const releaseInfo = String(meta?.releaseInfo || meta?.year || "");
  const year = releaseInfo.match(/(?:18|19|20|21)[0-9]{2}/)?.[0] || "";
  const genres = Array.isArray(meta?.genres) ? meta.genres.filter((value: unknown) => typeof value === "string") : [];
  const cast = Array.isArray(meta?.cast) ? meta.cast.filter((value: unknown) => typeof value === "string").slice(0, 8) : [];
  const directors = Array.isArray(meta?.director) ? meta.director.filter((value: unknown) => typeof value === "string") : [];
  const rating = Number(meta?.imdbRating);
  return {
    id: `cinemeta-${imdbId}`,
    imdb_id: imdbId,
    title,
    overview: String(meta?.description || ""),
    release_date: year ? `${year}-01-01` : null,
    genre: genres.slice(0, 3).join(", "),
    // Cinemeta can return a valid title without an artwork URL. Metahub
    // exposes poster artwork by IMDb ID, so use it as a deterministic fallback.
    poster_url: typeof meta?.poster === "string" && isAllowedArtworkUrl(meta.poster)
      ? meta.poster
      : `https://images.metahub.space/poster/medium/${imdbId}/img`,
    source: "cinemeta",
    source_url: `https://www.imdb.com/title/${imdbId}/`,
    artwork_source: null,
    imdb_rating: Number.isFinite(rating) && rating > 0 ? rating.toFixed(1) : null,
    runtime: typeof meta?.runtime === "string" ? meta.runtime : null,
    director: directors.slice(0, 3).join(", "),
    cast,
    media_type: type,
  };
}

async function searchCinemetaCatalog(query: string, type: "movie" | "tv"): Promise<any[]> {
  const cinemetaType = type === "tv" ? "series" : "movie";
  const endpoint = `https://v3-cinemeta.strem.io/catalog/${cinemetaType}/top/search=${encodeURIComponent(query)}.json`;
  try {
    const response = await fetch(endpoint, {
      headers: { Accept: "application/json", "User-Agent": "MovieFinder/0.1 (metadata discovery)" },
    });
    if (!response.ok) return [];
    const payload = await response.json() as any;
    const metas = Array.isArray(payload?.metas) ? payload.metas : [];
    return metas.map((meta: any) => mapCinemetaMeta(meta, type)).filter(Boolean).slice(0, 25);
  } catch {
    return [];
  }
}

export function isExactTitleMatch(query: unknown, candidate: unknown, queryYear?: unknown, candidateYear?: unknown): boolean {
  const wanted = normalizeTitle(query);
  const found = normalizeTitle(candidate);
  if (wanted.length < 2) return false;
  const candidateYearMatch = String(candidate || "").match(/\b((?:18|19|20|21)\d{2})\b/);
  const requestedYear = String(queryYear || "").match(/(?:18|19|20|21)\d{2}/)?.[0];
  const foundYear = String(candidateYear || candidateYearMatch?.[1] || "").match(/(?:18|19|20|21)\d{2}/)?.[0];
  if (found === wanted) return !requestedYear || !foundYear || foundYear === requestedYear;
  const withoutYear = normalizeTitle(String(candidate || "").replace(/\b(?:18|19|20|21)\d{2}\b/g, " "));
  return Boolean(requestedYear && foundYear === requestedYear && withoutYear === wanted);
}
export function safeVideoFiles(files: unknown[]): Array<{name:string;format:string;size_bytes:number|null}> {
  const found: Array<{name:string;format:string;size_bytes:number|null}> = [];
  for (const raw of files) {
    if (!raw || typeof raw !== "object") continue;
    const file = raw as Record<string, unknown>;
    const name = String(file.name || "");
    const format = String(file.format || "").toLowerCase();
    if (!name || name.startsWith("__") || (file.private === "true" || file.private === true) || !VIDEO_FORMATS.has(format)) continue;
    if (!/\.(mp4|m4v|ogv|ogg|webm|mkv|mov)$/i.test(name)) continue;
    const size = Number.parseInt(String(file.size || ""), 10);
    found.push({ name, format, size_bytes: Number.isFinite(size) && size > 0 ? size : null });
  }
  return found;
}
export function archiveDownloadUrl(identifier: string, filename: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(identifier)) return null;
  if (!filename || filename.length > 500 || filename.startsWith("/") || filename.includes("\\") || /[\u0000-\u001f\u007f]/.test(filename) || !/\.(mp4|m4v|ogv|ogg|webm|mkv|mov)$/i.test(filename)) return null;
  const segments = filename.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === ".." || segment.length > 180)) return null;
  return "https://archive.org/download/" + encodeURIComponent(identifier) + "/" + segments.map(encodeURIComponent).join("/");
}
export function evaluateRights(evidence: Record<string, unknown>): {
  availability_status: string;
  license_review_status: string;
  missing_evidence: string[];
  license_type: string | null;
  license_url: string | null;
  attribution: Record<string, string> | null;
} {
  const emptyAttribution = null;
  if (evidence.rejected === true) {
    return { availability_status: "no_verified_free_source", license_review_status: "rejected", missing_evidence: [], license_type: null, license_url: null, attribution: emptyAttribution };
  }
  const license = evaluateCreativeCommonsEvidence(evidence);
  const licenseText = String(evidence.license_text || "").toLowerCase();
  const claimsCreativeCommons = /creativecommons\.org|\bcc0\b|\bcc by\b|creative commons/.test(licenseText);
  if ((evidence.rights_basis === "cc0" && license.license_type !== "cc0") ||
      (evidence.rights_basis === "cc_by_4_0" && license.license_type !== "cc_by_4_0") ||
      (evidence.rights_basis === "public_domain" && (license.license_type === "cc0" || license.license_type === "cc_by_4_0")) ||
      evidence.rights_basis === "pdm_supporting") {
    return { availability_status: "no_verified_free_source", license_review_status: "candidate_requires_human_review", missing_evidence: ["matching_canonical_license_url_or_independent_rights_basis"], license_type: license.license_type, license_url: license.license_url, attribution: null };
  }
  const pdmOnly = license.status === "supporting_hint" ||
    (!evidence.license_url && /public domain mark|creativecommons\.org\/publicdomain\/mark/i.test(licenseText));
  if (license.status === "unsupported_license" || (claimsCreativeCommons && license.status === "not_a_cc_license")) {
    return { availability_status: "no_verified_free_source", license_review_status: "candidate_requires_human_review", missing_evidence: ["canonical_supported_license_url"], license_type: license.license_type, license_url: license.license_url, attribution: null };
  }
  if (pdmOnly && evidence.rights_basis !== "public_domain") {
    return { availability_status: "no_verified_free_source", license_review_status: "candidate_requires_human_review", missing_evidence: ["independent_public_domain_or_rightsholder_basis"], license_type: "public_domain_mark_supporting", license_url: license.license_url, attribution: null };
  }
  if (license.status === "evidence_required") {
    return { availability_status: "no_verified_free_source", license_review_status: "candidate_requires_human_review", missing_evidence: license.missing_evidence, license_type: license.license_type, license_url: license.license_url, attribution: null };
  }
  const required = ["reviewer", "rights_authority_evidence", "file_inspection_note"];
  if (evidence.identity_confirmed !== true) required.push("identity_confirmed");
  if (!isSafeEvidenceUrl(evidence.identity_evidence_url)) required.push("identity_evidence_url");
  if (license.status === "not_a_cc_license") {
    required.push("license_text");
    required.push("attribution_reviewed");
  }
  const missing = required.filter(key => !String(evidence[key] || "").trim());
  const reviewedAt = String(evidence.reviewed_at || "").trim();
  if (!reviewedAt || Number.isNaN(Date.parse(reviewedAt))) missing.push("valid_reviewed_at");
  for (const key of ["rights_confirmed", "license_applies_to_file"]) {
    if (evidence[key] !== true) missing.push(key);
  }
  if (license.status === "verified_candidate" && license.license_type === "cc_by_4_0" && evidence.attribution_reviewed !== true) missing.push("attribution_reviewed");
  if (missing.length) {
    return { availability_status: "no_verified_free_source", license_review_status: "candidate_requires_human_review", missing_evidence: Array.from(new Set(missing)), license_type: license.license_type || (pdmOnly ? "public_domain_mark_supporting" : "manual_rights_basis"), license_url: license.license_url, attribution: license.attribution };
  }
  return {
    availability_status: "free_verified",
    license_review_status: "approved",
    missing_evidence: [],
    license_type: license.license_type || (pdmOnly ? "public_domain_with_pdm_hint" : "manual_rights_basis"),
    license_url: license.license_url,
    attribution: license.attribution,
  };
}


const API_LIMITS: Record<string, { limit: number; windowSeconds: number }> = {
  catalog: { limit: 30, windowSeconds: 60 },
  downloads: { limit: 10, windowSeconds: 60 },
  analytics: { limit: 60, windowSeconds: 60 },
  feedback: { limit: 5, windowSeconds: 3600 },
  sponsors: { limit: 60, windowSeconds: 60 },
  donations: { limit: 5, windowSeconds: 3600 },
  donationVerify: { limit: 10, windowSeconds: 60 },
  admin: { limit: 10, windowSeconds: 60 },
};

async function enforceApiLimit(request: Request, env: Env, bucket: string): Promise<Response | null> {
  const policy = API_LIMITS[bucket];
  if (!policy) return null;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const pepper = env.RATE_LIMIT_SALT || "moviefinder-rate-limit-v1";
  const ipHash = await sha256(`${pepper}:${ip}`);
  const key = await sha256(`${ipHash}:${bucket}`);
  await env.DB.prepare(`INSERT INTO api_rate_limits (bucket_key, window_started_at, request_count)
    VALUES (?, unixepoch(), 1)
    ON CONFLICT(bucket_key) DO UPDATE SET
      request_count = CASE WHEN window_started_at <= unixepoch() - ? THEN 1 ELSE request_count + 1 END,
      window_started_at = CASE WHEN window_started_at <= unixepoch() - ? THEN unixepoch() ELSE window_started_at END`)
    .bind(key, policy.windowSeconds, policy.windowSeconds).run();
  const row = await env.DB.prepare("SELECT request_count FROM api_rate_limits WHERE bucket_key=?")
    .bind(key).first<{request_count:number}>();
  if (Number(row?.request_count || 0) <= policy.limit) return null;
  await env.DB.prepare("INSERT INTO security_events (event_type, endpoint, ip_hash) VALUES ('rate_limit_blocked', ?, ?)")
    .bind(new URL(request.url).pathname, ipHash).run();
  return new Response(JSON.stringify({ detail: "Too many requests. Please wait and try again." }), {
    status: 429,
    headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, "Retry-After": String(policy.windowSeconds) },
  });
}

async function adminSecurity(env: Env) {
  const [summary, recent, traffic, filtered] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS blocked_requests,
      COUNT(DISTINCT ip_hash) AS unique_clients
      FROM security_events WHERE created_at >= datetime('now', '-24 hours') AND event_type='rate_limit_blocked'`)
      .first<{blocked_requests:number;unique_clients:number}>(),
    env.DB.prepare(`SELECT endpoint, COUNT(*) AS attempts, MAX(created_at) AS last_seen
      FROM security_events WHERE created_at >= datetime('now', '-24 hours')
      AND event_type='rate_limit_blocked' GROUP BY endpoint ORDER BY attempts DESC LIMIT 20`)
      .all<{endpoint:string;attempts:number;last_seen:string}>(),
    env.DB.prepare(`SELECT COALESCE(SUM(total_requests),0) AS total_requests,
      COALESCE(SUM(allowed_requests),0) AS allowed_requests,
      COALESCE(SUM(blocked_requests),0) AS blocked_requests
      FROM api_traffic_hourly WHERE hour_bucket >= datetime('now', '-24 hours')`)
      .first<{total_requests:number;allowed_requests:number;blocked_requests:number}>(),
    env.DB.prepare(`SELECT client_type, SUM(event_count) AS count
      FROM analytics_filtered_events WHERE hour_bucket >= datetime('now', '-24 hours')
      GROUP BY client_type ORDER BY count DESC`)
      .all<{client_type:string;count:number}>(),
  ]);
  return json({
    window: "24h",
    blocked_requests: Number(summary?.blocked_requests || 0),
    unique_clients: Number(summary?.unique_clients || 0),
    by_endpoint: recent.results || [],
    traffic: {
      total_requests: Number(traffic?.total_requests || 0),
      allowed_requests: Number(traffic?.allowed_requests || 0),
      blocked_requests: Number(traffic?.blocked_requests || 0),
    },
    filtered_analytics: filtered.results || [],
  });
}

const DONATION_MIN_KOBO = 50000;
const DONATION_MAX_KOBO = 50000000;
const PAYSTACK_API = "https://api.paystack.co";

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function oauthEnabled(env: Env): boolean {
  return Boolean(env.GITHUB_OAUTH_CLIENT_ID && env.GITHUB_OAUTH_CLIENT_SECRET && env.ADMIN_GITHUB_USERNAME);
}
function cookieValue(request: Request, name: string): string {
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return "";
}
function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}
function cookieHeader(name: string, value: string, maxAge: number, path = "/api/v1/admin"): string {
  return `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=${path}; Max-Age=${maxAge}`;
}
async function currentAdmin(request: Request, env: Env): Promise<string | null> {
  if (!oauthEnabled(env)) return null;
  const token = cookieValue(request, "mf_admin_session");
  if (!token) return null;
  const row = await env.DB.prepare("SELECT github_login FROM admin_sessions WHERE token_hash=? AND expires_at > unixepoch()")
    .bind(await sha256(token)).first<{github_login:string}>();
  return row?.github_login || null;
}
async function adminAllowed(request: Request, env: Env): Promise<boolean> {
  return Boolean(await currentAdmin(request, env));
}
function validAdminOrigin(request: Request, env: Env): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}
async function adminAuthStatus(request: Request, env: Env): Promise<Response> {
  if (!oauthEnabled(env)) return json({ mode: "unconfigured", authenticated: false });
  const username = await currentAdmin(request, env);
  return json({ mode: "github", authenticated: Boolean(username), username: username || null });
}
async function startGitHubLogin(request: Request, env: Env): Promise<Response> {
  if (!oauthEnabled(env)) return error("GitHub administrator login is not configured yet.", 503);
  const state = randomToken();
  await env.DB.prepare("DELETE FROM admin_oauth_states WHERE expires_at <= unixepoch()").run();
  await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at <= unixepoch()").run();
  await env.DB.prepare("INSERT INTO admin_oauth_states (state_hash, expires_at) VALUES (?, unixepoch() + 600)")
    .bind(await sha256(state)).run();
  const callback = `${new URL(request.url).origin}/api/v1/admin/auth/callback`;
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", env.GITHUB_OAUTH_CLIENT_ID!);
  authorize.searchParams.set("redirect_uri", callback);
  authorize.searchParams.set("scope", "read:user");
  authorize.searchParams.set("state", state);
  return new Response(null, { status: 302, headers: {
    Location: authorize.toString(),
    "Set-Cookie": cookieHeader("mf_oauth_state", state, 600, "/api/v1/admin/auth"),
    ...SECURITY_HEADERS,
  }});
}
async function finishGitHubLogin(request: Request, env: Env): Promise<Response> {
  if (!oauthEnabled(env)) return error("GitHub administrator login is not configured.", 503);
  const url = new URL(request.url);
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  const stateCookie = cookieValue(request, "mf_oauth_state");
  const clearState = "mf_oauth_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/admin/auth; Max-Age=0";
  if (!code || !state || !stateCookie || !safeEqual(state, stateCookie)) {
    return new Response("Invalid administrator login state.", { status: 400, headers: { "Set-Cookie": clearState, ...SECURITY_HEADERS } });
  }
  const stateRow = await env.DB.prepare("SELECT state_hash FROM admin_oauth_states WHERE state_hash=? AND expires_at > unixepoch()")
    .bind(await sha256(state)).first<{state_hash:string}>();
  if (!stateRow) return new Response("Login request expired. Please try again.", { status: 400, headers: { "Set-Cookie": clearState, ...SECURITY_HEADERS } });
  await env.DB.prepare("DELETE FROM admin_oauth_states WHERE state_hash=?").bind(stateRow.state_hash).run();

  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.GITHUB_OAUTH_CLIENT_ID, client_secret: env.GITHUB_OAUTH_CLIENT_SECRET, code }),
  });
  if (!tokenResponse.ok) return new Response("GitHub login could not be completed.", { status: 502, headers: { "Set-Cookie": clearState, ...SECURITY_HEADERS } });
  const tokenPayload = await tokenResponse.json() as {access_token?:string;error?:string};
  if (!tokenPayload.access_token) return new Response("GitHub did not issue an access token.", { status: 401, headers: { "Set-Cookie": clearState, ...SECURITY_HEADERS } });
  const profileResponse = await fetch("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${tokenPayload.access_token}`, Accept: "application/vnd.github+json", "User-Agent": "MovieFinder-Admin" },
  });
  if (!profileResponse.ok) return new Response("Could not verify the GitHub account.", { status: 502, headers: { "Set-Cookie": clearState, ...SECURITY_HEADERS } });
  const profile = await profileResponse.json() as {login?:string};
  const login = String(profile.login || "");
  if (!login || login.toLowerCase() !== env.ADMIN_GITHUB_USERNAME!.trim().replace(/^@/, "").toLowerCase()) {
    return new Response("This GitHub account is not authorized to administer MovieFinder.", { status: 403, headers: { "Set-Cookie": clearState, ...SECURITY_HEADERS } });
  }
  const session = randomToken();
  await env.DB.prepare("INSERT INTO admin_sessions (token_hash, github_login, expires_at) VALUES (?, ?, unixepoch() + 28800)")
    .bind(await sha256(session), login).run();
  const destination = `${url.origin}/admin`;
  const headers = new Headers(SECURITY_HEADERS);
  headers.set("Location", destination);
  headers.append("Set-Cookie", clearState);
  headers.append("Set-Cookie", cookieHeader("mf_admin_session", session, 28800));
  return new Response(null, { status: 302, headers });
}
async function endAdminSession(request: Request, env: Env): Promise<Response> {
  if (!validAdminOrigin(request, env)) return error("Invalid request origin.", 403);
  const token = cookieValue(request, "mf_admin_session");
  if (token) await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash=?").bind(await sha256(token)).run();
  return json({ success: true }, 200, { "Set-Cookie": "mf_admin_session=; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/admin; Max-Age=0" });
}
async function paystackVerify(reference: string, env: Env): Promise<any | null> {
  const response = await fetch(`${PAYSTACK_API}/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`, Accept: "application/json" },
  });
  if (!response.ok) return null;
  const payload = await response.json() as any;
  return payload?.status === true ? payload.data : null;
}
export async function markDonationVerified(reference: string, transaction: any, env: Env): Promise<boolean> {
  const row = await env.DB.prepare("SELECT amount_minor, currency, payment_status FROM donations WHERE provider_reference = ?")
    .bind(reference).first<{amount_minor:number;currency:string;payment_status:string}>();
  if (!row || row.payment_status === "failed") return false;
  if (row.payment_status === "success") return true;
  if (transaction?.status !== "success" || Number(transaction.amount) !== Number(row.amount_minor) ||
      String(transaction.currency || "").toUpperCase() !== row.currency ||
      String(transaction.reference || "") !== reference) return false;
  await env.DB.prepare(`UPDATE donations SET payment_status='success', provider_transaction_id=?,
    verified_at=COALESCE(verified_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP
    WHERE provider_reference=? AND payment_status='pending'`)
    .bind(String(transaction.id), reference).run();
  return true;
}
async function initializeDonation(request: Request, env: Env): Promise<Response> {
  if (!env.PAYSTACK_SECRET_KEY) return error("Donations are not enabled yet. Please try again later.", 503);
  let body: any;
  try { body = await request.json(); } catch { return error("Invalid JSON body.", 400); }
  const email = String(body?.email || "").trim().toLowerCase();
  const amountNaira = Number(body?.amount);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return error("Enter a valid email address for your payment receipt.", 422);
  if (!Number.isInteger(amountNaira) || amountNaira * 100 < DONATION_MIN_KOBO || amountNaira * 100 > DONATION_MAX_KOBO) {
    return error("Donation amount must be between ₦500 and ₦500,000.", 422);
  }
  const reference = `mf_${crypto.randomUUID().replace(/-/g, "")}`;
  const amountMinor = amountNaira * 100;
  await env.DB.prepare(`INSERT INTO donations (provider, provider_reference, amount_minor, currency, donor_email, payment_status)
    VALUES ('paystack', ?, ?, 'NGN', ?, 'pending')`).bind(reference, amountMinor, email).run();
  const callbackUrl = `${(env.APP_BASE_URL || new URL(request.url).origin).replace(/\/$/, "")}/?donation=verify`;
  try {
    const response = await fetch(`${PAYSTACK_API}/transaction/initialize`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email, amount: amountMinor, currency: "NGN", reference, callback_url: callbackUrl,
        metadata: { app: "MovieFinder", purpose: "voluntary_developer_support" } }),
    });
    const payload = await response.json() as any;
    if (!response.ok || payload?.status !== true || !payload?.data?.authorization_url) {
      await env.DB.prepare("UPDATE donations SET payment_status='failed', updated_at=CURRENT_TIMESTAMP WHERE provider_reference=? AND payment_status='pending'").bind(reference).run();
      return error("Paystack could not start checkout. Please try again.", 502);
    }
    return json({ authorization_url: payload.data.authorization_url, reference }, 201);
  } catch {
    await env.DB.prepare("UPDATE donations SET payment_status='failed', updated_at=CURRENT_TIMESTAMP WHERE provider_reference=? AND payment_status='pending'").bind(reference).run();
    return error("Payment provider is temporarily unavailable.", 502);
  }
}
async function verifyDonation(request: Request, env: Env): Promise<Response> {
  if (!env.PAYSTACK_SECRET_KEY) return error("Donations are not enabled yet.", 503);
  let body: any;
  try { body = await request.json(); } catch { return error("Invalid JSON body.", 400); }
  const reference = String(body?.reference || "").trim();
  if (!/^mf_[a-f0-9]{32}$/.test(reference)) return error("Invalid payment reference.", 422);
  const row = await env.DB.prepare("SELECT payment_status FROM donations WHERE provider_reference=?").bind(reference).first<{payment_status:string}>();
  if (!row) return error("Donation reference was not found.", 404);
  if (row.payment_status === "success") return json({ status: "success", message: "Donation verified. Thank you for supporting MovieFinder." });
  const transaction = await paystackVerify(reference, env);
  if (!transaction) return error("Payment status could not be confirmed yet. Please retry shortly.", 502);
  if (!await markDonationVerified(reference, transaction, env)) {
    if (transaction.status === "failed" || transaction.status === "abandoned") {
      await env.DB.prepare("UPDATE donations SET payment_status='failed', updated_at=CURRENT_TIMESTAMP WHERE provider_reference=? AND payment_status='pending'").bind(reference).run();
      return json({ status: "failed", message: "The payment was not completed." });
    }
    return error("Payment has not been confirmed as successful.", 409);
  }
  return json({ status: "success", message: "Donation verified. Thank you for supporting MovieFinder." });
}
export async function paystackWebhook(request: Request, env: Env): Promise<Response> {
  if (!env.PAYSTACK_SECRET_KEY) return error("Webhook is not configured.", 503);
  const signature = request.headers.get("x-paystack-signature") || "";
  const raw = await request.text();
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.PAYSTACK_SECRET_KEY), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  const expected = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (!signature || !safeEqual(signature.toLowerCase(), expected)) return error("Invalid webhook signature.", 401);
  let event: any;
  try { event = JSON.parse(raw); } catch { return error("Invalid webhook payload.", 400); }
  if (event?.event === "charge.success" && typeof event?.data?.reference === "string" && /^mf_[a-f0-9]{32}$/.test(event.data.reference)) {
    const reference = event.data.reference;
    const transaction = await paystackVerify(reference, env);
    if (transaction) await markDonationVerified(reference, transaction, env);
  }
  return json({ received: true });
}

function escapeSparql(value: string): string {
  return Array.from(value, ch => ch === String.fromCharCode(92) ? String.fromCharCode(92, 92) : ch === String.fromCharCode(34) ? String.fromCharCode(92, 34) : (ch === String.fromCharCode(10) || ch === String.fromCharCode(13) || ch === String.fromCharCode(9)) ? " " : ch).join("");
}
async function searchTMDBCatalog(query: string, type: "movie" | "tv", env: Env, page = 1) {
  if (!env.TMDB_API_KEY) return null;
  const yearMatch = query.match(/\s+((?:18|19|20)\d{2})$/);
  const cleanQuery = yearMatch ? query.slice(0, yearMatch.index).trim() : query;
  const requestedYear = yearMatch?.[1] || "";
  const endpoint = new URL(`https://api.themoviedb.org/3/search/${type}`);
  endpoint.searchParams.set("query", cleanQuery || query);
  if (requestedYear) endpoint.searchParams.set(type === "tv" ? "first_air_date_year" : "year", requestedYear);
  endpoint.searchParams.set("include_adult", "false");
  endpoint.searchParams.set("language", "en-US");
  endpoint.searchParams.set("page", String(page));
  const response = await fetch(endpoint, {
    headers: { Accept: "application/json", Authorization: `Bearer ${env.TMDB_API_KEY}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return error("TMDB search is temporarily unavailable. Please try again.", 502);
  const payload = await response.json() as Record<string, any>;
  const results = (Array.isArray(payload.results) ? payload.results : []).map((item: Record<string, any>) => {
    const title = String(type === "tv" ? item.name || item.original_name || "" : item.title || item.original_title || "").trim();
    const releaseDate = type === "tv" ? item.first_air_date : item.release_date;
    const posterPath = typeof item.poster_path === "string" && item.poster_path.startsWith("/") && /^[A-Za-z0-9_./-]+$/.test(item.poster_path.slice(1))
      ? item.poster_path : null;
    const rating = Number(item.vote_average);
    return {
      id: `tmdb-${type}-${item.id}`,
      tmdb_id: item.id,
      imdb_id: null,
      title: title || "Untitled",
      overview: String(item.overview || ""),
      release_date: typeof releaseDate === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(releaseDate) ? releaseDate : null,
      genre: type === "movie" ? "Movie" : "TV show",
      poster_url: posterPath ? `https://image.tmdb.org/t/p/w500${posterPath}` : null,
      source: "tmdb",
      source_url: `https://www.themoviedb.org/${type}/${item.id}`,
      artwork_source: null,
      imdb_rating: Number.isFinite(rating) && rating > 0 ? rating.toFixed(1) : null,
      runtime: null,
      director: null,
      cast: [],
      media_type: type,
    };
  }).filter((item: any) => item.title !== "Untitled");
  return json({ provider: "tmdb", media_type: type, page: payload.page || 1, total_results: payload.total_results || 0, total_pages: payload.total_pages || 0, results: rankCatalogResults(results, cleanQuery || query, requestedYear) });
}

async function getCatalogTitle(url: URL, env: Env): Promise<Response> {
  const rawId = (url.searchParams.get("id") || "").trim();
  const type = url.searchParams.get("type") === "tv" ? "tv" : "movie";
  const match = rawId.match(/^(?:tmdb-(?:movie|tv)-)?([1-9][0-9]{0,11})$/);
  if (!match) return error("A valid catalogue title ID is required.", 422);
  if (!env.TMDB_API_KEY) return error("Movie metadata provider is not configured yet.", 503);
  const id = match[1];
  const endpoint = new URL(`https://api.themoviedb.org/3/${type}/${id}`);
  endpoint.searchParams.set("language", "en-US");
  endpoint.searchParams.set("append_to_response", "credits");
  const response = await fetch(endpoint, { headers: { Accept: "application/json", Authorization: `Bearer ${env.TMDB_API_KEY}` }, signal: AbortSignal.timeout(5000) });
  if (response.status === 404) return error("This title could not be found.", 404);
  if (!response.ok) return error("Movie metadata provider returned an error.", 502);
  const item = await response.json() as Record<string, any>;
  const title = String(type === "tv" ? item.name || item.original_name || "" : item.title || item.original_title || "").trim();
  if (!title) return error("This title could not be found.", 404);
  const date = type === "tv" ? item.first_air_date : item.release_date;
  const poster = typeof item.poster_path === "string" && item.poster_path.startsWith("/") ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : null;
  const crew = Array.isArray(item.credits?.crew) ? item.credits.crew : [];
  const cast = Array.isArray(item.credits?.cast) ? item.credits.cast.slice(0, 8).map((person: any) => String(person.name || "")).filter(Boolean) : [];
  const director = type === "movie" ? crew.find((person: any) => person.job === "Director")?.name || null : null;
  const rating = Number(item.vote_average);
  return json({
    id: `tmdb-${type}-${id}`, title, overview: String(item.overview || ""), release_date: date || null,
    genre: (Array.isArray(item.genres) && item.genres[0]?.name) || (type === "movie" ? "Movie" : "TV show"),
    poster_url: poster, source_url: `https://www.themoviedb.org/${type}/${id}`,
    imdb_rating: Number.isFinite(rating) && rating > 0 ? rating.toFixed(1) : null,
    runtime: type === "movie" && item.runtime ? `${item.runtime} min` : type === "tv" && item.episode_run_time?.[0] ? `${item.episode_run_time[0]} min/episode` : null,
    director, cast, artwork_source: null, media_type: type,
  }, 200, { "Cache-Control": "public, max-age=300, s-maxage=300" });
}


async function searchAniListAnime(url: URL): Promise<Response> {
  const query = (url.searchParams.get("query") || "").trim();
  const page = Number(url.searchParams.get("page") || "1");
  if ((query.length > 0 && query.length < 2) || query.length > 100 || !Number.isInteger(page) || page < 1 || page > 100) {
    return error("Query must contain 2 to 100 characters and a valid page.", 422);
  }
  const gql = `query ($search: String, $page: Int) {
    Page(page: $page, perPage: 24) {
      pageInfo { currentPage hasNextPage lastPage total }
      media(search: $search, type: ANIME, sort: [${query ? "SEARCH_MATCH, POPULARITY_DESC" : "TRENDING_DESC, POPULARITY_DESC"}]) {
        id idMal format status episodes averageScore seasonYear genres description
        siteUrl
        title { romaji english native }
        coverImage { large }
        startDate { year }
      }
    }
  }`;
  try {
    const response = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "MovieFinder/0.1 (anime metadata discovery)" },
      body: JSON.stringify({ query: gql, variables: { search: query || null, page } }),
    });
    if (!response.ok) return error("Anime metadata is temporarily unavailable. Please try again.", 502);
    const payload = await response.json() as any;
    const pageData = payload?.data?.Page;
    const media = Array.isArray(pageData?.media) ? pageData.media : [];
    const results = media.map((item: any) => {
      const title = String(item?.title?.english || item?.title?.romaji || item?.title?.native || "").trim();
      if (!title || !Number.isInteger(Number(item?.id))) return null;
      const year = Number(item?.startDate?.year || item?.seasonYear) || null;
      const score = Number(item?.averageScore);
      const description = String(item?.description || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
      const genres = Array.isArray(item?.genres) ? item.genres.filter((v: unknown) => typeof v === "string").slice(0, 3) : [];
      const format = String(item?.format || "ANIME").replace(/_/g, " ").toLowerCase();
      return {
        id: `anilist-${Number(item.id)}`,
        title,
        overview: description.slice(0, 1800),
        release_date: year ? `${year}-01-01` : null,
        genre: [format, ...genres].join(" · "),
        poster_url: typeof item?.coverImage?.large === "string" ? item.coverImage.large : null,
        source_url: typeof item?.siteUrl === "string" ? item.siteUrl : `https://anilist.co/anime/${Number(item.id)}`,
        imdb_rating: Number.isFinite(score) && score > 0 ? (score / 10).toFixed(1) : null,
        runtime: item?.episodes ? `${Number(item.episodes)} episodes` : null,
        director: null,
        cast: [],
        media_type: "anime",
        anime_status: String(item?.status || "").toLowerCase(),
        anilist_id: Number(item.id),
        mal_id: item?.idMal || null,
      };
    }).filter(Boolean);
    return json({
      provider: "anilist",
      media_type: "anime",
      page: Number(pageData?.pageInfo?.currentPage || page),
      total_pages: Number(pageData?.pageInfo?.lastPage || 1),
      total_results: Number(pageData?.pageInfo?.total || results.length),
      results,
    });
  } catch {
    return error("Anime metadata provider is temporarily unavailable. Please try again.", 502);
  }
}

async function searchOpenCatalog(url: URL, env: Env) {
  const query = (url.searchParams.get("query") || "").trim();
  const type = url.searchParams.get("type") === "tv" ? "tv" : "movie";
  const page = Number(url.searchParams.get("page") || "1");
  if (query.length < 2 || query.length > 100 || !Number.isInteger(page) || page < 1 || page > 500) return error("Query must contain 2 to 100 characters and a valid page.", 422);
  if (env.TMDB_API_KEY) return searchTMDBCatalog(query, type, env, page);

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
  const cinemetaPromise = searchCinemetaCatalog(query, type);
  const cinemetaResults = await cinemetaPromise;
  // Keep the common search path fast: use the broad catalogue first and only
  // call slower fallback providers when it has no matching metadata.
  if (cinemetaResults.length) return json({ provider: "cinemeta", media_type: type, total_results: cinemetaResults.length, results: cinemetaResults }, 200);
  const searchResponse = await fetch(searchUrl, { headers });
  if (!searchResponse.ok) {
    const fallback = await cinemetaPromise;
    return fallback.length
      ? json({ provider: "cinemeta", media_type: type, total_results: fallback.length, results: fallback }, 200)
      : error("Movie metadata providers are temporarily unavailable. Please try again.", 502);
  }
  const searchPayload = await searchResponse.json() as any;
  const searchResults = Array.isArray(searchPayload?.search) ? searchPayload.search : [];
  const ids = searchResults
    .map((item: any) => String(item.id || ""))
    .filter((id: string) => /^Q[1-9][0-9]*$/.test(id));

  if (!ids.length) {
    const fallback = await cinemetaPromise;
    return json({ provider: fallback.length ? "cinemeta" : "wikidata", media_type: type, total_results: fallback.length, results: fallback }, 200);
  }

  const entitiesUrl = new URL("https://www.wikidata.org/w/api.php");
  entitiesUrl.searchParams.set("action", "wbgetentities");
  entitiesUrl.searchParams.set("ids", ids.join("|"));
  entitiesUrl.searchParams.set("props", "claims|labels|sitelinks");
  entitiesUrl.searchParams.set("languages", "en");
  entitiesUrl.searchParams.set("format", "json");
  const entitiesResponse = await fetch(entitiesUrl, { headers });
  if (!entitiesResponse.ok) {
    const fallback = await cinemetaPromise;
    return fallback.length
      ? json({ provider: "cinemeta", media_type: type, total_results: fallback.length, results: fallback }, 200)
      : error("Movie metadata providers are temporarily unavailable. Please try again.", 502);
  }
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
          ? `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(filename.replace(/ /g, "_"))}`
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

  // Wikidata often has no film artwork. Use the linked English Wikipedia page
  // as a secondary source for a thumbnail and a fuller summary where available.
  // Keep this bounded so one search cannot fan out into dozens of external calls.
  const enrichedResults = await Promise.all(results.slice(0, 12).map(async (item: any) => {
    const wikiTitle = entitiesPayload?.entities?.[item.id]?.sitelinks?.enwiki?.title;
    if (typeof wikiTitle !== "string" || !wikiTitle.trim() || (item.poster_url && item.overview)) return item;
    try {
      const summaryUrl = new URL(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(wikiTitle)}`);
      const summaryResponse = await fetch(summaryUrl, {
        headers: { Accept: "application/json", "User-Agent": "MovieFinder/0.1 (open metadata search; contact via project repository)" },
      });
      if (!summaryResponse.ok) return item;
      const summary = await summaryResponse.json() as any;
      const thumbnail = typeof summary?.thumbnail?.source === "string" ? summary.thumbnail.source : null;
      const extract = typeof summary?.extract === "string" ? summary.extract : "";
      const articleUrl = typeof summary?.content_urls?.desktop?.page === "string"
        ? summary.content_urls.desktop.page
        : `https://en.wikipedia.org/wiki/${encodeURIComponent(wikiTitle.replace(/ /g, "_"))}`;
      return {
        ...item,
        overview: item.overview || extract,
        poster_url: item.poster_url || thumbnail,
        artwork_source: item.artwork_source || (thumbnail ? articleUrl : null),
        wikipedia_url: articleUrl,
      };
    } catch {
      return item;
    }
  }));
  let finalResults = [...enrichedResults, ...results.slice(12)];

  // TVmaze provides a free, keyless TV catalogue with stronger episode/show
  // metadata and artwork coverage. Treat it as a supplemental metadata source,
  // never as evidence that an episode or show is free to download.
  if (type === "tv") {
    try {
      const tvmazeUrl = new URL("https://api.tvmaze.com/search/shows");
      tvmazeUrl.searchParams.set("q", query);
      const tvmazeResponse = await fetch(tvmazeUrl, {
        headers: { Accept: "application/json", "User-Agent": "MovieFinder/0.1" },
      });
      if (tvmazeResponse.ok) {
        const tvmazePayload = await tvmazeResponse.json() as any;
        const normalizedTitle = (value: unknown) => String(value || "").normalize("NFKD")
          .replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        const existing = new Map(finalResults.map((item: any) => [normalizedTitle(item.title), item]));
        const supplemental: any[] = [];
        for (const entry of Array.isArray(tvmazePayload) ? tvmazePayload.slice(0, 15) : []) {
          const show = entry?.show;
          if (!show || !Number.isInteger(show.id) || !show.name) continue;
          const titleKey = normalizedTitle(show.name);
          const poster = show.image?.original || show.image?.medium || null;
          const overview = typeof show.summary === "string"
            ? show.summary.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
            : "";
          const sourceUrl = typeof show.url === "string" ? show.url : `https://www.tvmaze.com/shows/${show.id}`;
          const match = existing.get(titleKey) as any;
          if (match) {
            match.poster_url = match.poster_url || poster;
            match.overview = match.overview || overview;
            match.artwork_source = match.artwork_source || (poster ? sourceUrl : null);
            match.tvmaze_url = sourceUrl;
            if (!match.genre && Array.isArray(show.genres)) match.genre = show.genres.slice(0, 3).join(", ");
          } else {
            supplemental.push({
              id: `tvmaze-${show.id}`,
              title: show.name,
              overview,
              release_date: show.premiered || null,
              genre: Array.isArray(show.genres) ? show.genres.slice(0, 3).join(", ") : "",
              poster_url: poster,
              source: "tvmaze",
              source_url: sourceUrl,
              artwork_source: poster ? sourceUrl : null,
              tvmaze_url: sourceUrl,
            });
          }
        }
        finalResults = [...finalResults, ...supplemental];
      }
    } catch {
      // Wikidata remains the fallback if TVmaze is unavailable.
    }
  }


  const queryKey = normalizeTitle(query);
  const relevance = (title: string) => {
    const key = normalizeTitle(title);
    if (key === queryKey) return 0;
    if (key.startsWith(queryKey)) return 1;
    if (key.includes(queryKey)) return 2;
    return 3;
  };
  finalResults.sort((a: any, b: any) => relevance(a.title) - relevance(b.title)
    || String(a.title).localeCompare(String(b.title)));

  const providers = Array.from(new Set(finalResults.map((item: any) => String(item.source || "unknown"))));
  return json({ provider: providers.join("+") || "wikidata", media_type: type, total_results: finalResults.length, results: finalResults }, 200);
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
  const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${env.TMDB_API_KEY}` }, signal: AbortSignal.timeout(5000) });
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
function candidateVideoFiles(files: unknown[]): Array<{name:string;format:string;size_bytes:number|null;quality:string;download_url:string|null}> {
  return safeVideoFiles(files).map(file => ({
    ...file,
    quality: file.name.match(/(?:2160p|4k|1080p|720p|480p|360p)/i)?.[0]?.toUpperCase() || "Unspecified",
    download_url: null,
  })).sort((a,b) => {
    const rank = (q:string) => ({ "4K":5, "2160P":5, "1080P":4, "720P":3, "480P":2, "360P":1 }[q] || 0);
    return rank(b.quality)-rank(a.quality) || (b.size_bytes || 0)-(a.size_bytes || 0);
  });
}

export function verifyRegistryFileIdentity(input: { title: string; year: string; candidate_title: string; candidate_year: string; filename: string; size_bytes: number | null; runtime_seconds: number | null }) {
  const filename = input.filename.toLowerCase();
  const derivative = inspectDerivativeOrRemaster({ filename: input.filename, title: input.candidate_title });
  if (derivative.flagged) return { approved: false, reason_code: derivative.reason_code };
  const ext = filename.split(".").pop() || "";
  if (!["mp4", "m4v", "ogv", "ogg", "webm", "mkv", "mov"].includes(ext)) return { approved: false, reason_code: "unsupported_container" };
  if (!input.size_bytes || input.size_bytes < 100 * 1024 * 1024) return { approved: false, reason_code: "size_below_threshold" };
  if (!input.runtime_seconds || input.runtime_seconds < 3600) return { approved: false, reason_code: "identity_unverified" };
  if (!isExactTitleMatch(input.title, input.candidate_title, input.year, input.candidate_year)) return { approved: false, reason_code: "title_year_mismatch" };
  return { approved: true, reason_code: null };
}
async function verifyArchiveFileReachability(identifier: string, filename: string, expectedSize: number | null): Promise<{ ok: boolean; reason_code: string | null; content_type?: string; content_length?: number }> {
  const url = archiveDownloadUrl(identifier, filename);
  if (!url) return { ok: false, reason_code: "unsupported_container" };
  if (!Number.isFinite(expectedSize) || Number(expectedSize) <= 0) return { ok: false, reason_code: "file_size_unverified" };
  try {
    const response = await fetch(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(4000) });
    if (response.status !== 200 && response.status !== 206) return { ok: false, reason_code: "source_unavailable" };
    const contentLength = Number(response.headers.get("Content-Length") || 0);
    if (!contentLength) return { ok: false, reason_code: "file_size_unverified" };
    if (contentLength !== Number(expectedSize)) return { ok: false, reason_code: "file_size_mismatch" };
    const contentType = String(response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (!(contentType.startsWith("video/") || contentType === "application/octet-stream")) return { ok: false, reason_code: "not_video_content_type" };
    return { ok: true, reason_code: null, content_type: contentType, content_length: contentLength };
  } catch { return { ok: false, reason_code: "head_check_timeout" }; }
}
async function searchInternetArchiveCandidates(query: string, year: string, env: Env, mediaType: string | null = null, externalId: string | null = null, territory: string | null = null) {
  const search = new URL("https://archive.org/advancedsearch.php");
  const safeQuery = query.replace(/["\\\\]/g, " ").replace(/[():]/g, " ").trim();
  const titleTerms = safeQuery.split(/\s+/).filter(Boolean).slice(0, 8).join(" AND ");
  const archiveQuery = mediaType === "movie"
    ? `mediatype:movies AND title:"${safeQuery}"${year ? ` AND year:${year}` : ""}`
    : `mediatype:movies AND (title:"${safeQuery}" OR title:(${titleTerms}))`;
  search.searchParams.set("q", archiveQuery);
  for (const field of ["identifier", "title", "year", "mediatype", "runtime", "description", "licenseurl", "rights", "collection"]) search.searchParams.append("fl[]", field);
  search.searchParams.set("rows", "60");
  search.searchParams.set("page", "1");
  search.searchParams.set("output", "json");

  const archiveDeadline = Date.now() + 10000;
  const response = await fetch(search, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("Internet Archive returned an error.");
  const payload = await response.json() as any;
  const docs = Array.isArray(payload?.response?.docs) ? payload.response.docs : [];
  const seen = new Set<string>();
  const ranked = docs.flatMap((doc: any) => {
    const identifier = String(doc.identifier || "").trim();
    if (!identifier || seen.has(identifier.toLowerCase())) return [];
    seen.add(identifier.toLowerCase());
    const title = String(doc.title || identifier);
    const candidateTitle = normalizeTitle(title);
    const candidateYear = String(doc.year || "").match(/(?:18|19|20|21)\d{2}/)?.[0] || "";
    const yearMismatch = Boolean(year && candidateYear && candidateYear !== year);
    const titleWords = normalizeTitle(query).split(" ").filter(Boolean);
    const titleMatch = mediaType === "movie"
      ? isExactTitleMatch(query, title, year, doc.year) && Boolean(year) && candidateYear === year
      : isExactTitleMatch(query, title, year, doc.year) || (titleWords.length > 1 && titleWords.every(word => candidateTitle.includes(word)));
    if (!titleMatch) return [];
    const collections = (Array.isArray(doc.collection) ? doc.collection : doc.collection ? [doc.collection] : [])
      .map((value: unknown) => String(value).toLowerCase());
    const trailerCollection = collections.some((value: string) => /trailer|preview|teaser|promo/.test(value));
    const preferredCollection = collections.some((value: string) => /feature_films|moviesandfilms|publicdomainmovies|prelinger/.test(value));
    const score = (isExactTitleMatch(query, title, year, doc.year) ? 100 : 60)
      + (year && candidateYear === year ? 60 : 0)
      + (preferredCollection ? 12 : 0)
      - (yearMismatch ? 120 : 0)
      - (trailerCollection ? 80 : 0);
    return [{ doc, identifier, title, candidateYear, yearMismatch, collections, score, trailerCollection }];
  }).sort((a: any, b: any) => b.score - a.score).slice(0, 6);

  // Fetch the small candidate set concurrently. Each request has its own timeout,
  // and the shared deadline caps the complete Archive search + metadata phase.
  const metadataTimeoutMs = Math.max(1, Math.min(5000, archiveDeadline - Date.now()));
  const metadataResults = await Promise.all(ranked.map(async (candidate: any) => {
    try {
      const metaResponse = await fetch(`https://archive.org/metadata/${encodeURIComponent(candidate.identifier)}`, {
        signal: AbortSignal.timeout(metadataTimeoutMs),
      });
      if (!metaResponse.ok) {
        return { candidate, metadata: null, metadata_error: `metadata_http_${metaResponse.status}` };
      }
      return { candidate, metadata: await metaResponse.json(), metadata_error: null };
    } catch {
      return { candidate, metadata: null, metadata_error: "metadata_timeout_or_network_error" };
    }
  }));

  const withFiles = metadataResults.map(({ candidate, metadata, metadata_error }) => {
    const contentValidation = mediaType === "movie"
      ? inspectArchiveFeatureFilm({ query, year, searchDoc: candidate.doc, metadata })
      : { accepted: Boolean(metadata && !metadata_error), reason_code: metadata_error ? "archive_metadata_unavailable" : null, runtime_seconds: null };
    const files = contentValidation.accepted ? candidateVideoFiles(metadata?.files || []).filter(file => isArchiveFeatureFilmFile(file.name, candidate.title)) : [];
    const runtimeSeconds = contentValidation.runtime_seconds;
    const licenseValue = candidate.doc.licenseurl || candidate.doc.rights || metadata?.metadata?.licenseurl || metadata?.metadata?.rights;
    const license = normalizeLicense(licenseValue);
    const reason = metadata_error ? metadata_error
      : !contentValidation.accepted ? contentValidation.reason_code
      : !files.length ? "no_supported_video_file"
      : !licenseValue ? "missing_license_metadata"
      : null;
    return { candidate, files, runtimeSeconds, license, reason, metadata_error, metadata, contentValidation };
  });


  // Registry eligibility is title-level only. Each exact file must pass independent checks.
  let registryLookupError: string | null = null;
  if (mediaType === "movie" && externalId) {
    try {
      const registry = territory ? await env.DB.prepare("SELECT canonical_title, release_year, territory, legal_basis, source_url FROM rights_registry WHERE provider='tmdb' AND external_id=? AND territory=? AND rights_status='public_domain' LIMIT 1")
        .bind(externalId, territory).first<{canonical_title:string;release_year:number;territory:string;legal_basis:string;source_url:string}>()
        : null;
      if (registry) {
        for (const item of withFiles) {
          const candidateYear = Number(item.candidate.candidateYear || 0);
          if (normalizeTitle(item.candidate.title) !== normalizeTitle(registry.canonical_title) || candidateYear !== Number(registry.release_year) || !item.metadata || !item.contentValidation.accepted) continue;
          // Check the best four candidate files concurrently instead of serially.
          const reachability = new Map<string, {ok:boolean;reason_code:string|null}>();
          const blockedSource = await env.DB.prepare("SELECT id FROM rights_source_blocks WHERE provider='internet_archive' AND provider_item_id=? AND active=1 LIMIT 1")
            .bind(item.candidate.identifier).first<{id:number}>();
          if (blockedSource) {
            (item as any).verification_result = { status: "manual_review", reason_code: "source_blocked" };
            continue;
          }
          const reachabilityResults = await Promise.all(item.files.slice(0, 4).map(async file =>
            [file.name, await verifyArchiveFileReachability(item.candidate.identifier, file.name, file.size_bytes)] as const
          ));
          for (const [filename, result] of reachabilityResults) reachability.set(filename, result);
          for (const file of item.files) {
            const derivative = inspectDerivativeOrRemaster({ filename: file.name, title: item.candidate.title, description: item.metadata?.description, collection: item.candidate.collections });
            if (derivative.flagged) { if ((item as any).verification_result?.status !== "approved") (item as any).verification_result = { status: "manual_review", reason_code: derivative.reason_code }; continue; }
            const identity = verifyRegistryFileIdentity({ title: registry.canonical_title, year: String(registry.release_year), candidate_title: item.candidate.title, candidate_year: String(candidateYear), filename: file.name, size_bytes: file.size_bytes, runtime_seconds: item.runtimeSeconds });
            if (!identity.approved) { if ((item as any).verification_result?.status !== "approved") (item as any).verification_result = { status: "manual_review", reason_code: identity.reason_code }; continue; }
            const reachable = reachability.get(file.name) || { ok: false, reason_code: "verification_not_attempted" };
            const autoReview = evaluateRegistryAutoReview({
              territory,
              registry: { ...registry, rights_status: "public_domain" },
              candidate_title: item.candidate.title,
              candidate_year: String(candidateYear),
              archive_metadata_title: String(item.metadata?.metadata?.title || ""),
              archive_metadata_year: String(item.metadata?.metadata?.year || ""),
              filename: file.name,
              size_bytes: file.size_bytes,
              runtime_seconds: item.runtimeSeconds,
              reachable: reachable.ok,
              source_blocked: false,
              rights_statement: item.license,
              description: item.metadata?.metadata?.description || item.metadata?.description || "",
              collection: item.candidate.collections,
            });
            const verification = {
              status: autoReview.approved ? "approved" : "manual_review",
              reason_code: autoReview.reason_code,
              checks: { title_match: true, archive_metadata_title_match: autoReview.approved,
                year_match: true, supported_container: true, size_bytes: file.size_bytes,
                minimum_size_bytes: 104857600, runtime_seconds: item.runtimeSeconds,
                head_check: reachable.ok ? "reachable" : "failed",
                content_length: reachable.content_length || null, content_type: reachable.content_type || null },
              registry: { provider: "tmdb", external_id: externalId, territory: registry.territory,
                rights_status: "public_domain", legal_basis: registry.legal_basis, source_url: registry.source_url },
            };
            if (!autoReview.approved) { if ((item as any).verification_result?.status !== "approved") (item as any).verification_result = verification; continue; }
            const evidence = {
              title: registry.canonical_title, year: registry.release_year, reviewer: "MovieFinder automated verifier",
              rights_authority_evidence: registry.legal_basis, license_text: "US public-domain title eligibility; file independently verified.",
              file_inspection_note: "Exact catalogue and Archive metadata title/year, full-length runtime, supported video container, minimum size, non-conflicting rights statement, exact HTTP HEAD content length and video content type passed.",
              rights_confirmed: true, license_applies_to_file: true, attribution_reviewed: true,
              reviewed_at: new Date().toISOString(), approved_file_names: [file.name], approval_mode: "auto", verification_result: verification,
            };
            await env.DB.prepare("INSERT INTO rights_reviews (source, identifier, review_status, availability_status, evidence_json, media_type, provider, external_id) VALUES ('internet_archive', ?, 'approved', 'free_verified', ?, 'movie', 'tmdb', ?) ON CONFLICT(source, identifier) DO UPDATE SET review_status='approved', availability_status='free_verified', evidence_json=excluded.evidence_json, media_type='movie', provider='tmdb', external_id=excluded.external_id WHERE rights_reviews.review_status!='approved' AND (rights_reviews.external_id IS NULL OR rights_reviews.external_id=excluded.external_id)")
              .bind(item.candidate.identifier, JSON.stringify(evidence), externalId).run();
            const review = await env.DB.prepare("SELECT id, review_status, provider, external_id FROM rights_reviews WHERE source='internet_archive' AND identifier=?")
              .bind(item.candidate.identifier).first<{id:number;review_status:string;provider:string|null;external_id:string|null}>();
            if (!review?.id || review.review_status !== "approved" || review.provider !== "tmdb" || review.external_id !== externalId) continue;
            const existing = await env.DB.prepare("SELECT id FROM approved_media_files WHERE review_id=? AND filename=?").bind(review.id, file.name).first<{id:number}>();
            if (!existing?.id) {
              await env.DB.prepare("INSERT INTO approved_media_files (review_id, filename, format, size_bytes, approval_mode, verified_at, verification_result) VALUES (?, ?, ?, ?, 'auto', CURRENT_TIMESTAMP, ?)")
                .bind(review.id, file.name, file.format, file.size_bytes, JSON.stringify(verification)).run();
            }
            (item as any).verification_result = verification;
          }
        }
      }
    } catch { registryLookupError = "rights_registry_unavailable"; }
  }

  let territoryRule: {territory:string;work_category:string;term_years:number;counting_basis:string;legal_basis:string;source_url:string} | null = null;
  let territoryRuleError: string | null = null;
  if (territory && mediaType && ["movie", "tv", "anime"].includes(mediaType)) {
    try {
      territoryRule = await env.DB.prepare("SELECT territory, work_category, term_years, counting_basis, legal_basis, source_url FROM rights_eligibility_rules WHERE territory=? AND work_category='audiovisual' LIMIT 1")
        .bind(territory).first<{territory:string;work_category:string;term_years:number;counting_basis:string;legal_basis:string;source_url:string}>();
    } catch {
      territoryRuleError = "territory_eligibility_rule_unavailable";
    }
  }

  // A missing/unmigrated preview D1 table must not hide catalogue candidates.
  // Fail closed for downloads, but preserve search results and report the lookup problem.
  const identifiers = withFiles.map(item => item.candidate.identifier);
  const approvedFileMap = new Map<string, Map<string, number>>();
  let approvalLookupError: string | null = null;
  if (identifiers.length) {
    try {
      const placeholders = identifiers.map(() => "?").join(",");
      const approvedFiles = await env.DB.prepare(
        `SELECT r.identifier, f.filename, f.id AS file_id FROM rights_reviews r
         JOIN approved_media_files f ON f.review_id=r.id
         WHERE r.source='internet_archive' AND r.identifier IN (${placeholders})
           AND r.review_status='approved' AND r.availability_status='free_verified' AND f.disabled_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM rights_source_blocks b WHERE b.provider='internet_archive' AND b.provider_item_id=r.identifier AND b.active=1)
           AND (? IS NULL OR r.media_type=?)
           AND (? IS NULL OR r.external_id=? OR (r.external_id IS NULL AND r.provider IS NULL))
           AND (? IS NULL OR r.provider=? OR (r.external_id IS NULL AND r.provider IS NULL))`
      ).bind(...identifiers, mediaType, mediaType, externalId, externalId,
        externalId ? (mediaType === 'anime' ? 'anilist' : 'tmdb') : null,
        externalId ? (mediaType === 'anime' ? 'anilist' : 'tmdb') : null).all<{identifier:string;filename:string;file_id:number}>();
      for (const row of approvedFiles.results || []) {
        if (!approvedFileMap.has(row.identifier)) approvedFileMap.set(row.identifier, new Map());
        approvedFileMap.get(row.identifier)!.set(row.filename, Number(row.file_id));
      }
    } catch {
      approvalLookupError = "approved_file_lookup_unavailable";
    }
  }

  const blockedIdentifiers=new Set<string>();let blockLookupFailed=false;
  try {const ids=withFiles.map(item=>String(item.candidate.identifier||'')).filter(Boolean);if(ids.length){const placeholders=ids.map(()=>'?').join(',');const blocked=await env.DB.prepare("SELECT DISTINCT provider_item_id FROM rights_source_blocks WHERE provider='internet_archive' AND active=1 AND provider_item_id IN ("+placeholders+")").bind(...ids).all<{provider_item_id:string}>();for(const row of blocked.results||[])blockedIdentifiers.add(row.provider_item_id);}}
  catch {blockLookupFailed=true;}
  const results = withFiles.map((item) => {
    const { candidate, files, runtimeSeconds, license, reason, metadata_error } = item;
    const fileIds = approvedFileMap.get(candidate.identifier) || new Map<string, number>();
    const reviewedFiles = files.map(file => ({
      ...file,
      download_url: fileIds.has(file.name) ? `/api/v1/download/${fileIds.get(file.name)}` : null,
    }));
    const verified = reviewedFiles.some(file => Boolean(file.download_url));
    return {
      source: "internet_archive",
      identifier: candidate.identifier,
      title: candidate.title,
      year: candidate.doc.year || null,
      collection: candidate.collections,
      runtime_seconds: runtimeSeconds,
      content_verification: { status: mediaType !== "movie" ? "not_applicable" : item.contentValidation.accepted ? "feature_film_candidate" : "rejected", reason_code: item.contentValidation.reason_code, runtime_seconds: runtimeSeconds, media_type: item.metadata?.metadata?.mediatype || candidate.doc.mediatype || null, description: String(item.metadata?.metadata?.description || item.metadata?.description || "").slice(0, 1200) },
      file_count: reviewedFiles.length,
      score: candidate.score,
      rejection_reason: verified ? null : approvalLookupError || (item as any).verification_result?.reason_code || reason || (fileIds.size ? "approved_file_not_in_current_archive_listing" : "rights_review_required"),
      territory_eligibility: territoryRule ? evaluateTerritoryEligibility({
        territory: territoryRule.territory,
        workCategory: territoryRule.work_category,
        currentYear: new Date().getUTCFullYear(),
        rule: territoryRule,
        originalWorkVerified: false,
        candidateReleaseYear: Number(candidate.candidateYear || 0) || null,
      }) : null,
      territory_eligibility_error: territoryRuleError,
      metadata_error: metadata_error || null,
      approved: verified,
      license_metadata: license,
      license_review_status: verified ? "approved" : "candidate_requires_human_review",
      approval_mode: verified ? ((item as any).verification_result?.status === "approved" ? "auto" : "manual") : null,
      verification_result: (item as any).verification_result || null,
      availability_status: verified ? "free_verified" : "no_verified_free_source",
      rights_note: verified
        ? "This specific file has passed MovieFinder's documented rights review."
        : "Search match only. Direct downloads remain disabled until the exact file and applicable rights are approved.",
      files: reviewedFiles,
      source_page: blockLookupFailed || blockedIdentifiers.has(candidate.identifier) ? null : `https://archive.org/details/${encodeURIComponent(candidate.identifier)}`,
      source_blocked: blockedIdentifiers.has(candidate.identifier) || blockLookupFailed,
    };
  });
  return {
    results,
    metadata_failures: withFiles.filter(item => Boolean(item.metadata_error)).length,
    approval_lookup_error: approvalLookupError,
    rights_registry_error: registryLookupError,
  };
}
async function searchLibraryOfCongressCandidates(query: string, year: string) {
  const search = new URL("https://www.loc.gov/search/");
  search.searchParams.set("q", query);
  search.searchParams.set("fo", "json");
  search.searchParams.set("c", "20");
  search.searchParams.set("at", "results");
  const response = await fetch(search, {
    headers: {
      Accept: "application/json",
      "User-Agent": "MovieFinder/1.0 (+https://moviefinder.twistytiger247.workers.dev; film catalogue discovery)",
    },
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error(`Library of Congress HTTP ${response.status}.`);
  const payload = await response.json() as any;
  if (!Array.isArray(payload?.results)) throw new Error("Library of Congress returned an unexpected JSON response.");
  const docs = payload.results;
  return docs.filter((doc:any) => isExactTitleMatch(query, doc.title, year, doc.date))
    .slice(0, 8).map((doc:any) => ({
      source: "library_of_congress",
      identifier: String(doc.id || doc.url || ""),
      title: String(doc.title || "Untitled collection item"),
      year: String(doc.date || "").match(/(?:18|19|20|21)\d{2}/)?.[0] || null,
      license_metadata: Array.isArray(doc.rights) ? doc.rights.join("; ") : String(doc.rights || doc.rights_advisory || "Rights information not supplied in search record"),
      license_review_status: "candidate_requires_human_review",
      availability_status: "no_verified_free_source",
      rights_note: "Library of Congress catalogue match. Check the item's rights advisory and individual file terms before downloading or redistributing.",
      files: [],
      source_page: String(doc.id || doc.url || "https://www.loc.gov/film-and-videos/").replace(/^http:\/\//i, "https://"),
    }));
}
async function searchWikimediaCommonsCandidates(query: string, year: string, env: Env) {
  const search = new URL("https://commons.wikimedia.org/w/api.php");
  search.searchParams.set("action", "query");
  search.searchParams.set("generator", "search");
  search.searchParams.set("gsrsearch", `"${query}" filemime:video`);
  search.searchParams.set("gsrnamespace", "6");
  search.searchParams.set("gsrlimit", "12");
  search.searchParams.set("prop", "imageinfo");
  search.searchParams.set("iiprop", "url|size|mime|extmetadata");
  search.searchParams.set("format", "json");
  search.searchParams.set("formatversion", "2");
  const response = await fetch(search, {
    headers: { Accept: "application/json", "User-Agent": "MovieFinder/0.1 (free media discovery; contact via project repository)" },
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error("Wikimedia Commons returned an error.");
  const payload = await response.json() as any;
  const pages = Array.isArray(payload?.query?.pages) ? payload.query.pages : [];
  const results: any[] = [];
  for (const page of pages) {
    const pageTitle = String(page?.title || "");
    const fileName = pageTitle.replace(/^File:/i, "");
    const baseName = fileName.replace(/\.[^.]+$/, "");
    const candidateYear = baseName.match(/(?:18|19|20|21)\d{2}/)?.[0] || "";
    const titleMatches = isExactTitleMatch(query, baseName, year)
      || (!year && Boolean(candidateYear) && isExactTitleMatch(query, baseName, candidateYear, candidateYear));
    if (!pageTitle || !titleMatches) continue;
    const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
    if (!info || !String(info.mime || "").toLowerCase().startsWith("video/")) continue;
    const format = fileName.split(".").pop()?.toLowerCase() || "";
    const files = candidateVideoFiles([{
      name: fileName,
      format: format === "ogv" ? "ogg video" : format,
      size: info.size,
    }]);
    if (!files.length) continue;
    const metadata = info.extmetadata || {};
    const metadataValue = (key: string) => String(metadata?.[key]?.value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    const licenseName = metadataValue("LicenseShortName");
    const licenseUrl = metadataValue("LicenseUrl");
    const usageTerms = metadataValue("UsageTerms");
    const license = [licenseName, licenseUrl, usageTerms].filter(Boolean).join(" | ") || "License metadata not supplied";
    const identifier = String(page.pageid || pageTitle);
    const review = await env.DB.prepare("SELECT evidence_json FROM rights_reviews WHERE source=? AND identifier=? AND review_status='approved' AND availability_status='free_verified'")
      .bind("wikimedia_commons", identifier).first<{evidence_json:string}>();
    let approvedNames: string[] = [];
    if (review?.evidence_json) {
      try {
        const evidence = JSON.parse(review.evidence_json);
        if (evaluateRights(evidence).availability_status === "free_verified" && Array.isArray(evidence.approved_file_names)) {
          approvedNames = evidence.approved_file_names.filter((name:unknown): name is string => typeof name === "string");
        }
      } catch { /* Invalid review evidence never grants download access. */ }
    }
    const approved = approvedNames.includes(fileName);
    const blocked = await env.DB.prepare("SELECT id FROM rights_source_blocks WHERE provider='wikimedia_commons' AND provider_item_id=? AND active=1 LIMIT 1").bind(pageTitle).first<{id:number}>();
    const fileUrl = safeHttpsUrl(info.url);
    results.push({
      source: "wikimedia_commons",
      identifier,
      title: baseName,
      year: baseName.match(/(?:18|19|20|21)\d{2}/)?.[0] || null,
      license_metadata: license,
      license_review_status: approved && fileUrl ? "approved" : "candidate_requires_human_review",
      availability_status: approved && fileUrl ? "free_verified" : "no_verified_free_source",
      rights_note: approved && fileUrl
        ? "This exact Wikimedia Commons file has passed MovieFinder's documented rights review."
        : "Wikimedia Commons provides a video-file candidate and licence metadata. Verify the original work's rights, licence applicability and attribution for this exact file before enabling downloads.",
      files: files.map(file => ({ ...file, download_url: approved && fileUrl ? fileUrl : null })),
      source_page: blocked ? null : `https://commons.wikimedia.org/wiki/${encodeURIComponent(pageTitle.replace(/ /g, "_"))}`, source_blocked: Boolean(blocked),
    });
  }
  return results;
}

async function searchOpenSubtitles(url: URL, env: Env): Promise<Response> {
  const query = (url.searchParams.get("query") || "").trim();
  const year = (url.searchParams.get("year") || "").trim();
  const language = (url.searchParams.get("language") || "en").trim().toLowerCase();
  if (query.length < 2 || query.length > 120 || (year && !/^(18|19|20|21)\d{2}$/.test(year)) || !/^[a-z]{2,3}(?:-[a-z]{2})?$/.test(language)) return error("Enter a valid title, optional release year and language code.", 422);
  if (!env.OPENSUBTITLES_API_KEY) return json({ provider: "opensubtitles", status: "not_configured", results: [], message: "Subtitle search is not configured yet. MovieFinder needs an OpenSubtitles API key before it can search." }, 503);
  const params = new URLSearchParams();
  params.set("languages", language);
  if (year) params.set("year", year);
  params.set("query", query.toLowerCase());
  const searchUrl = new URL("https://api.opensubtitles.com/api/v1/subtitles");
  for (const [key, value] of [...params.entries()].sort(([a], [b]) => a.localeCompare(b))) searchUrl.searchParams.set(key, value);
  try {
    const response = await fetch(searchUrl.toString(), { headers: { Accept: "application/json", "Api-Key": env.OPENSUBTITLES_API_KEY, "User-Agent": "MovieFinder v0.1" } });
    if (!response.ok) {
      if (response.status === 429) return error("Subtitle provider rate limit reached. Please try again shortly.", 429);
      if (response.status === 401 || response.status === 403) return error("Subtitle provider credentials are not accepted. MovieFinder needs a valid API key.", 503);
      return error("Subtitle provider is temporarily unavailable.", 502);
    }
    const payload = await response.json() as any;
    const results = (Array.isArray(payload?.data) ? payload.data : []).slice(0, 20).map((item: any) => {
      const a = item?.attributes || {};
      const file = Array.isArray(a.files) ? a.files[0] : null;
      const subtitleId = String(a.subtitle_id || item?.id || "");
      return {
        id: subtitleId,
        file_id: file?.file_id ? String(file.file_id) : null,
        language: String(a.language || language),
        language_name: String(a.language_name || a.language || language),
        release: String(a.release || a.feature_details?.movie_name || query),
        year: a.feature_details?.year ? String(a.feature_details.year) : null,
        moviehash_match: a.moviehash_match === true,
        hearing_impaired: a.hearing_impaired === true,
        download_count: Number(a.download_count || 0),
        rating: Number(a.ratings || 0),
        format: String(file?.file_name || "").split(".").pop()?.toLowerCase() || "subtitle",
        source_page: subtitleId ? "https://www.opensubtitles.com/en/subtitles/" + encodeURIComponent(subtitleId) : "https://www.opensubtitles.com/",
      };
    }).filter((item: any) => item.id && item.file_id);
    return json({ provider: "opensubtitles", status: "available", total: Number(payload?.total_count || results.length), results });
  } catch { return error("Subtitle provider could not be reached. Please try again.", 502); }
}

async function createSubtitleDownload(request: Request, env: Env): Promise<Response> {
  if (!env.OPENSUBTITLES_API_KEY) return error("Subtitle downloads are not configured yet.", 503);
  let body: any;
  try { body = await request.json(); } catch { return error("Invalid JSON body.", 400); }
  const fileId = String(body?.file_id || "").trim();
  if (!/^\d{1,15}$/.test(fileId)) return error("A valid subtitle file is required.", 422);
  try {
    const response = await fetch("https://api.opensubtitles.com/api/v1/download", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "Api-Key": env.OPENSUBTITLES_API_KEY, "User-Agent": "MovieFinder v0.1" },
      body: JSON.stringify({ file_id: Number(fileId), sub_format: "srt" }),
    });
    if (!response.ok) return error(response.status === 429 ? "Subtitle download limit reached. Try again later." : "The subtitle provider could not prepare this file.", response.status === 429 ? 429 : 502);
    const payload = await response.json() as any;
    let link: URL;
    try { link = new URL(String(payload?.link || "")); } catch { return error("Subtitle provider returned an invalid download link.", 502); }
    if (link.protocol !== "https:" || !["dl.opensubtitles.com", "www.opensubtitles.com", "opensubtitles.com"].includes(link.hostname.toLowerCase())) return error("Subtitle provider returned an untrusted download host.", 502);
    return json({ link: link.toString(), file_name: String(payload?.file_name || "subtitle.srt"), remaining: payload?.remaining ?? null });
  } catch { return error("Subtitle download service is temporarily unavailable.", 502); }
}

async function searchDownloadCandidates(url: URL, env: Env, requesterTerritory: string | null = null) {
  const query = (url.searchParams.get("query") || "").trim();
  const year = (url.searchParams.get("year") || "").trim();
  const requestedType = (url.searchParams.get("type") || "").trim();
  const mediaType = ["movie", "tv", "anime"].includes(requestedType) ? requestedType : null;
  const externalId = (url.searchParams.get("external_id") || "").trim() || null;
  if (requestedType && !mediaType) return error("Invalid media type.", 422);
  if (mediaType === "anime" && (!externalId || !/^[1-9][0-9]{0,9}$/.test(externalId))) return error("Anime source checks require the AniList ID.", 422);
  if (query.length < 2 || query.length > 120 || (year && !/^(18|19|20|21)\d{2}$/.test(year))) return error("Enter a valid title and optional four-digit release year.", 422);
  if (externalId && (mediaType === "movie" || mediaType === "tv")) {
    const blockedTitle = await env.DB.prepare("SELECT id FROM rights_source_blocks WHERE provider='tmdb' AND provider_item_id=? AND active=1 LIMIT 1").bind(externalId).first<{id:number}>();
    if (blockedTitle) return json({ provider_status: { internet_archive: "connected", library_of_congress: "connected", wikimedia_commons: "connected" }, provider_search_status: { internet_archive: "not_run_rights_block", library_of_congress: "not_run_rights_block", wikimedia_commons: "not_run_rights_block" }, provider_errors: {}, results: [], note: "This title's MovieFinder source links are temporarily disabled while a rights report is reviewed." });
  }
  const [archive, loc, commons] = await Promise.allSettled([
    searchInternetArchiveCandidates(query, year, env, mediaType, externalId, requesterTerritory),
    searchLibraryOfCongressCandidates(query, year),
    searchWikimediaCommonsCandidates(query, year, env),
  ]);
  const archiveResults = archive.status === "fulfilled" ? archive.value.results : [];
  const results = [
    ...archiveResults,
    ...(loc.status === "fulfilled" ? loc.value : []),
    ...(commons.status === "fulfilled" ? commons.value : []),
  ];
  if(loc.status==='fulfilled'){
    try{const blocked=await env.DB.prepare("SELECT provider_item_id FROM rights_source_blocks WHERE provider='library_of_congress' AND active=1").all<{provider_item_id:string}>();const blockedSet=new Set((blocked.results||[]).map(row=>row.provider_item_id));for(const item of results){if(item.source==='library_of_congress'&&item.source_page){const parsed=new URL(item.source_page);const key=parsed.hostname.toLowerCase()+parsed.pathname.replace(/\/$/,'');if(blockedSet.has(key)){item.source_page=null;item.source_blocked=true;}}}}
    catch{for(const item of results){if(item.source==='library_of_congress'){item.source_page=null;item.source_blocked=true;}}}
  }
  const metadataFailures = archive.status === "fulfilled" ? archive.value.metadata_failures : 0;
  const approvalLookupError = archive.status === "fulfilled" ? archive.value.approval_lookup_error : null;
  const archivePartial = metadataFailures > 0 || Boolean(approvalLookupError);
  const providers = [
    ...(archive.status === "fulfilled" ? ["internet_archive"] : []),
    ...(loc.status === "fulfilled" ? ["library_of_congress"] : []),
    ...(commons.status === "fulfilled" ? ["wikimedia_commons"] : []),
  ];
  if (!providers.length) return error("All free-source discovery providers are temporarily unavailable. Please try again.", 502);
  const providerError = (result: PromiseSettledResult<unknown>) => result.status === "rejected"
    ? String(result.reason instanceof Error ? result.reason.message : "Provider request failed.").slice(0, 160)
    : null;
  const archiveError = archive.status === "rejected"
    ? providerError(archive)
    : [
        metadataFailures ? `Archive metadata timed out or failed for ${metadataFailures} candidate(s).` : null,
        approvalLookupError ? "The approved-file database could not be checked. Downloads remain disabled until it is available." : null,
      ].filter(Boolean).join(" ") || null;
  return json({ providers, provider_status: {
    internet_archive: archive.status === "rejected" ? "unavailable" : archivePartial ? "partial" : "connected",
    library_of_congress: loc.status === "fulfilled" ? "connected" : "unavailable",
    wikimedia_commons: commons.status === "fulfilled" ? "connected" : "unavailable",
  }, provider_errors: {
    internet_archive: archiveError,
    library_of_congress: providerError(loc),
    wikimedia_commons: providerError(commons),
  }, provider_search_status: { internet_archive: archive.status === "fulfilled" ? (archiveResults.length ? "results_found" : "no_results") : "not_completed", library_of_congress: loc.status === "fulfilled" ? (loc.value.length ? "results_found" : "no_results") : "not_completed", wikimedia_commons: commons.status === "fulfilled" ? (commons.value.length ? "results_found" : "no_results") : "not_completed" }, results, note: "Provider connectivity is not title availability. Search matches are candidates, and direct downloads appear only after full-content and rights verification of the exact file." });
}
function automatedAnalyticsClient(userAgent: string): string | null {
  const value = userAgent.toLowerCase();
  if (/facebookexternalhit|facebot|whatsapp|telegrambot|discordbot|slackbot|twitterbot|linkedinbot|skypeuripreview|pinterest/.test(value)) return "link_preview";
  if (/\b(bot|crawler|spider|preview|fetcher)\b|googlebot|bingbot|yandexbot|duckduckbot|baiduspider|google-inspectiontool|headlesschrome/.test(value)) return "automated_client";
  return null;
}
async function analytics(request: Request, env: Env) {
  let payload: any;
  try { payload = await request.json(); } catch { return error("Invalid JSON body.", 400); }
  const eventName = String(payload?.event_name || "");
  const session = payload?.anonymous_session_id == null ? null : String(payload.anonymous_session_id);
  if (!ALLOWED_EVENTS.has(eventName)) return error("Unsupported event name.", 422);
  if (session !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(session)) return error("Invalid anonymous session ID.", 422);
  const automated = automatedAnalyticsClient(request.headers.get("User-Agent") || "");
  if (automated) {
    await env.DB.prepare(`INSERT INTO analytics_filtered_events (hour_bucket, client_type, event_count)
      VALUES (strftime('%Y-%m-%d %H:00:00','now'), ?, 1)
      ON CONFLICT(hour_bucket, client_type) DO UPDATE SET event_count=event_count+1, last_seen=CURRENT_TIMESTAMP`)
      .bind(automated).run();
    return json({ status: "ignored", reason: "automated_client" }, 202);
  }
  await env.DB.prepare("INSERT INTO usage_events (event_name, anonymous_session_id) VALUES (?, ?)").bind(eventName, session).run();
  return json({ status: "accepted" }, 202);
}
export function getRequestTerritory(request: Request): string | null {
  const country = (request as Request & { cf?: { country?: string } }).cf?.country || "";
  return /^[A-Z]{2}$/.test(country) ? country : null;
}
async function submitRightsReport(request: Request, env: Env): Promise<Response> {
  let payload:any; try { payload=await request.json(); } catch { return error('Invalid JSON body.',400); }
  const reportType=String(payload?.report_type||'').trim(), workTitle=String(payload?.work_title||'').trim();
  const reporterName=String(payload?.reporter_name||'').trim(), reporterContact=String(payload?.reporter_contact||'').trim();
  const authorityEvidence=String(payload?.authority_evidence||'').trim(), signedStatement=String(payload?.signed_statement||'').trim();
  const movieFinderUrl=String(payload?.moviefinder_url||'').trim(), sourceUrl=String(payload?.source_url||'').trim();
  const originalReportId=payload?.original_report_id==null?null:Number(payload.original_report_id);
  if(!['copyright','counter_notice'].includes(reportType))return error('Choose a valid rights report type.',422);
  if(!workTitle||workTitle.length>180||!reporterName||reporterName.length>120||!reporterContact||reporterContact.length>254)return error('Complete the work title and reporter contact details.',422);
  if(authorityEvidence.length<10||authorityEvidence.length>3000||signedStatement.length<20||signedStatement.length>3000||!signedStatement.toLowerCase().includes(reporterName.toLowerCase()))return error('Ownership evidence and a signed statement containing your typed name are required.',422);
  if(movieFinderUrl.length>1000||sourceUrl.length>1000||!movieFinderUrl)return error('A MovieFinder page or download URL is required. The original source URL is optional.',422);
  const validUrl=(value:string)=>{try{const u=new URL(value);return u.protocol==='https:'||u.protocol==='http:';}catch{return false;}};
  if((movieFinderUrl&&!validUrl(movieFinderUrl))||(sourceUrl&&!validUrl(sourceUrl)))return error('Enter valid URLs.',422);
  if(reportType==='counter_notice'&&(!Number.isInteger(originalReportId)||!originalReportId))return error('A counter-notice must reference the original report.',422);
  let originalTarget:any=null;
  if(reportType==='counter_notice'){originalTarget=await env.DB.prepare("SELECT id,file_id,provider,provider_item_id FROM rights_reports WHERE id=? AND report_type='copyright'").bind(originalReportId).first<any>();if(!originalTarget)return error('The original copyright report could not be found.',404);}
  let fileId:number|null=null,provider:string|null=null,providerItemId:string|null=null,targetType='title_listing';
  if(movieFinderUrl){
    const parsed=new URL(movieFinderUrl),prefix='/api/v1/download/';
    if(parsed.pathname.startsWith(prefix)){const raw=parsed.pathname.slice(prefix.length);if(/^[1-9][0-9]{0,14}$/.test(raw)){fileId=Number(raw);targetType='moviefinder_file';}}
    else {const titleMatch=parsed.pathname.match(/^\/movie\/(?:tmdb-(?:movie|tv)-)?([1-9][0-9]{0,11})(?:-|$)/);if(titleMatch){provider='tmdb';providerItemId=titleMatch[1];targetType='title_listing';}}
  }
  if(sourceUrl){const parsed=new URL(sourceUrl),host=parsed.hostname.toLowerCase();
    if(host==='archive.org'||host==='www.archive.org'){const parts=parsed.pathname.split('/').filter(Boolean),identifier=parts[1]||'';if((parts[0]==='details'||parts[0]==='download')&&/^[A-Za-z0-9._-]{1,200}$/.test(identifier)){provider='internet_archive';providerItemId=identifier;if(!fileId)targetType='external_source';}}
    else if(host==='commons.wikimedia.org'){const parts=parsed.pathname.split('/').filter(Boolean),fileTitle=decodeURIComponent(parts.slice(1).join('/'));if(parts[0]==='wiki'&&/^File:[^?#]{1,200}$/i.test(fileTitle)){provider='wikimedia_commons';providerItemId=fileTitle;if(!fileId)targetType='external_source';}}
    else if(host==='loc.gov'||host==='www.loc.gov'){provider='library_of_congress';providerItemId='www.loc.gov'+parsed.pathname.replace(/\/$/,'');if(!fileId)targetType='external_source';}
  }
  if(!fileId&&!providerItemId)return error('Use a MovieFinder title page, approved download URL, or supported original source URL.',422);
  if(reportType==='counter_notice'&&(Number(originalTarget.file_id||0)!==Number(fileId||0)||(originalTarget.provider||null)!==provider||(originalTarget.provider_item_id||null)!==providerItemId))return error('The counter-notice target must match the original report exactly.',422);
  const inserted=await env.DB.prepare('INSERT INTO rights_reports (report_type,original_report_id,moviefinder_url,source_url,work_title,reporter_name,reporter_contact,authority_evidence,signed_statement,target_type,provider,provider_item_id,file_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(reportType,originalReportId,movieFinderUrl||null,sourceUrl||null,workTitle,reporterName,reporterContact,authorityEvidence,signedStatement,targetType,provider,providerItemId,fileId).run();
  const id=Number(inserted.meta?.last_row_id||0);if(!id)return error('The report could not be saved. Please try again.',500);
  await env.DB.prepare("INSERT INTO rights_report_events (report_id,event_type,previous_status,new_status,reviewer,notes) VALUES (?,'submitted',NULL,'pending',?,?)").bind(id,reporterName,'Public '+reportType.replace('_',' ')+' submitted.').run();
  return json({status:'received',id,reference:'RR-'+String(id).padStart(6,'0'),message:'Your rights report has been received.'},201);
}
async function adminRightsReports(request:Request,env:Env):Promise<Response>{
  if(request.method==='GET'){
    const rows=await env.DB.prepare('SELECT * FROM rights_reports ORDER BY created_at DESC LIMIT 100').all<any>();
    const ids=(rows.results||[]).map((row:any)=>Number(row.id)).filter((id:number)=>Number.isInteger(id)&&id>0);let events:any[]=[];
    if(ids.length){const placeholders=ids.map(()=>'?').join(',');const result=await env.DB.prepare('SELECT report_id,event_type,previous_status,new_status,reviewer,notes,created_at FROM rights_report_events WHERE report_id IN ('+placeholders+') ORDER BY created_at DESC LIMIT 500').bind(...ids).all<any>();events=result.results||[];}
    const byReport=new Map<number,any[]>();for(const event of events){const key=Number(event.report_id);if(!byReport.has(key))byReport.set(key,[]);byReport.get(key)!.push(event);}
    return json((rows.results||[]).map((row:any)=>({...row,reference:'RR-'+String(row.id).padStart(6,'0'),events:byReport.get(Number(row.id))||[]})));
  }
  if(request.method!=='POST')return error('Method not allowed.',405);
  let payload:any;try{payload=await request.json();}catch{return error('Invalid JSON body.',400);}
  const id=Number(payload?.id),action=String(payload?.action||''),reviewer=String(payload?.reviewer||'').trim(),notes=String(payload?.notes||'').trim();
  if(!Number.isInteger(id)||id<1||!['review','disable','restore','reject'].includes(action)||!reviewer||reviewer.length>120||!notes||notes.length>2000)return error('A valid report, action, reviewer and decision notes are required.',422);
  const report=await env.DB.prepare('SELECT * FROM rights_reports WHERE id=?').bind(id).first<any>();if(!report)return error('Rights report not found.',404);
  const previous=String(report.status);let next=previous;
  if(action==='disable'&&['rejected','restored'].includes(previous))return error('This report is closed and cannot be disabled again.',409);
  if(action==='reject'&&previous==='disabled')return error('Restore the link before rejecting a disabled report.',409);
  if(action==='review'){if(previous==='pending')next='under_review';}
  if(action==='disable'){
    if(report.report_type==='counter_notice')return error('A counter-notice cannot disable a link. Review it as a request to restore the original report.',409);
    if(report.file_id)await env.DB.prepare('UPDATE approved_media_files SET disabled_at=CURRENT_TIMESTAMP WHERE id=?').bind(report.file_id).run();
    if(report.provider&&report.provider_item_id)await env.DB.prepare('INSERT INTO rights_source_blocks (report_id,provider,provider_item_id,active) VALUES (?,?,?,1) ON CONFLICT(report_id,provider,provider_item_id) DO UPDATE SET active=1').bind(id,report.provider,report.provider_item_id).run();
    if(!report.file_id&&!report.provider_item_id)return error('This report has no actionable file or provider target. Supply an exact MovieFinder download URL or supported provider URL.',409);
    next='disabled';
  }
  if(action==='restore'){
    if(report.report_type==='counter_notice'){
      const original=await env.DB.prepare("SELECT * FROM rights_reports WHERE id=? AND report_type='copyright'").bind(report.original_report_id).first<any>();
      if(!original||original.status!=='disabled')return error('The linked original report is not currently disabled.',409);
      await env.DB.prepare('UPDATE rights_source_blocks SET active=0 WHERE report_id=?').bind(original.id).run();
      if(original.file_id){const other=await env.DB.prepare("SELECT id FROM rights_reports WHERE id<>? AND file_id=? AND status='disabled' LIMIT 1").bind(original.id,original.file_id).first<{id:number}>();if(!other)await env.DB.prepare('UPDATE approved_media_files SET disabled_at=NULL WHERE id=?').bind(original.file_id).run();}
      await env.DB.prepare("UPDATE rights_reports SET status='restored',reviewer_notes=?,action_taken='counter_notice_restore',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(notes,original.id).run();
      await env.DB.prepare("INSERT INTO rights_report_events (report_id,event_type,previous_status,new_status,reviewer,notes) VALUES (?,'counter_notice_restore','disabled','restored',?,?)").bind(original.id,reviewer,'Restored after counter-notice #'+id+': '+notes).run();
      next='restored';
    } else {
      if(previous!=='disabled')return error('Only a disabled report can be restored.',409);
      await env.DB.prepare('UPDATE rights_source_blocks SET active=0 WHERE report_id=?').bind(id).run();
      if(report.file_id){const other=await env.DB.prepare("SELECT id FROM rights_reports WHERE id<>? AND file_id=? AND status='disabled' LIMIT 1").bind(id,report.file_id).first<{id:number}>();if(!other)await env.DB.prepare('UPDATE approved_media_files SET disabled_at=NULL WHERE id=?').bind(report.file_id).run();}
      next='restored';
    }
  }
  if(action==='reject')next='rejected';
  await env.DB.prepare('UPDATE rights_reports SET status=?,reviewer_notes=?,action_taken=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(next,notes,action,id).run();
  await env.DB.prepare('INSERT INTO rights_report_events (report_id,event_type,previous_status,new_status,reviewer,notes) VALUES (?,?,?,?,?,?)').bind(id,action,previous,next,reviewer,notes).run();
  return json({success:true,status:next});
}
async function submitFeedback(request: Request, env: Env): Promise<Response> {
  let payload: any;
  try { payload = await request.json(); } catch { return error("Invalid JSON body.", 400); }
  const category = String(payload?.category || "").trim();
  const message = String(payload?.message || "").trim();
  const emailInput = String(payload?.email || "").trim();
  const email = emailInput || null;
  if (!["bug", "idea", "general"].includes(category)) return error("Choose a valid feedback type.", 422);
  if (message.length < 10 || message.length > 3000) return error("Feedback must be between 10 and 3,000 characters.", 422);
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return error("Enter a valid email address or leave it blank.", 422);
  await env.DB.prepare("INSERT INTO beta_feedback (category, message, contact_email) VALUES (?, ?, ?)")
    .bind(category, message, email).run();
  return json({ status: "received", message: "Thanks. Your feedback has been sent to the MovieFinder team." }, 201);
}
async function adminFeedback(env: Env): Promise<Response> {
  const rows = await env.DB.prepare("SELECT id, category, message, contact_email, status, created_at FROM beta_feedback ORDER BY created_at DESC LIMIT 100").all();
  return json(rows.results || []);
}



async function captureDailyReport(env: Env, reportDate: string): Promise<void> {
  const startUtc = `${reportDate} 00:00:00`;
  const endUtc = new Date(Date.parse(`${reportDate}T00:00:00.000Z`) + 86400000).toISOString().slice(0,10) + " 00:00:00";
  const [usage, eventRows, traffic, security, filtered] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS total_events, COUNT(DISTINCT anonymous_session_id) AS unique_sessions FROM usage_events WHERE created_at >= ? AND created_at < ?")
      .bind(startUtc,endUtc).first<{total_events:number;unique_sessions:number}>(),
    env.DB.prepare("SELECT event_name, COUNT(*) AS count FROM usage_events WHERE created_at >= ? AND created_at < ? GROUP BY event_name ORDER BY count DESC")
      .bind(startUtc,endUtc).all<{event_name:string;count:number}>(),
    env.DB.prepare("SELECT COALESCE(SUM(total_requests),0) AS total, COALESCE(SUM(allowed_requests),0) AS not_blocked, COALESCE(SUM(blocked_requests),0) AS rejected FROM api_traffic_hourly WHERE hour_bucket >= ? AND hour_bucket < ?")
      .bind(startUtc,endUtc).first<{total:number;not_blocked:number;rejected:number}>(),
    env.DB.prepare("SELECT COUNT(*) AS blocks, COUNT(DISTINCT ip_hash) AS unique_clients FROM security_events WHERE created_at >= ? AND created_at < ? AND event_type='rate_limit_blocked'")
      .bind(startUtc,endUtc).first<{blocks:number;unique_clients:number}>(),
    env.DB.prepare("SELECT COALESCE(SUM(event_count),0) AS count FROM analytics_filtered_events WHERE hour_bucket >= ? AND hour_bucket < ?")
      .bind(startUtc,endUtc).first<{count:number}>(),
  ]);
  await env.DB.prepare(`INSERT INTO daily_reports
    (report_date,total_events,unique_sessions,api_total,api_not_blocked,api_rejected,rate_limit_blocks,unique_blocked_clients,filtered_automated_events,event_breakdown_json)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(report_date) DO NOTHING`)
    .bind(reportDate,Number(usage?.total_events||0),Number(usage?.unique_sessions||0),
      Number(traffic?.total||0),Number(traffic?.not_blocked||0),Number(traffic?.rejected||0),
      Number(security?.blocks||0),Number(security?.unique_clients||0),Number(filtered?.count||0),
      JSON.stringify(eventRows.results||[])).run();
}
async function adminReports(env: Env): Promise<Response> {
  const reports = await env.DB.prepare("SELECT report_date,total_events,unique_sessions,api_total,api_not_blocked,api_rejected,rate_limit_blocks,unique_blocked_clients,filtered_automated_events,event_breakdown_json,created_at FROM daily_reports ORDER BY report_date DESC LIMIT 365").all();
  return json({daily_reports:reports.results||[]});
}

async function adminAnalytics(env: Env) {
  const [total, sessions, events, days, donations] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS count FROM usage_events").first<{count:number}>(),
    env.DB.prepare("SELECT COUNT(DISTINCT anonymous_session_id) AS count FROM usage_events WHERE anonymous_session_id IS NOT NULL").first<{count:number}>(),
    env.DB.prepare("SELECT event_name, COUNT(*) AS count FROM usage_events GROUP BY event_name ORDER BY count DESC").all<{event_name:string;count:number}>(),
    env.DB.prepare("SELECT date(created_at) AS day, COUNT(*) AS events FROM usage_events WHERE created_at >= datetime('now', '-30 days') GROUP BY date(created_at) ORDER BY day ASC").all<{day:string;events:number}>(),
    env.DB.prepare("SELECT COUNT(*) AS successful_count, COALESCE(SUM(amount_minor), 0) AS total_minor, (SELECT COUNT(*) FROM donations WHERE payment_status='pending') AS pending_count FROM donations WHERE payment_status='success'").first<{successful_count:number;total_minor:number;pending_count:number}>(),
  ]);
  return json({
    total_events: Number(total?.count || 0),
    unique_anonymous_sessions: Number(sessions?.count || 0),
    events_by_name: events.results || [],
    daily_events: days.results || [],
    donations: { successful_count: Number(donations?.successful_count || 0), total_ngn: Number(donations?.total_minor || 0) / 100, pending_count: Number(donations?.pending_count || 0) },
  });
}
async function rightsReviews(request: Request, env: Env) {
  if (request.method === "GET") {
    const rows = await env.DB.prepare("SELECT r.id, r.source, r.identifier, r.media_type, r.provider, r.external_id, r.episode_label, r.review_status, r.availability_status, r.evidence_json, r.created_at, (SELECT COALESCE(SUM(f.download_count),0) FROM approved_media_files f WHERE f.review_id=r.id) AS download_count, (SELECT GROUP_CONCAT(DISTINCT f.license_type) FROM approved_media_files f WHERE f.review_id=r.id) AS license_types, (SELECT GROUP_CONCAT(DISTINCT f.license_url) FROM approved_media_files f WHERE f.review_id=r.id) AS license_urls FROM rights_reviews r ORDER BY r.created_at DESC LIMIT 200").all();
    return json(rows.results || []);
  }
  let payload: any;
  try { payload = await request.json(); } catch { return error("Invalid JSON body.", 400); }
  const source = String(payload?.source || "").trim();
  const identifier = String(payload?.identifier || "").trim();
  const mediaType = ["movie", "tv", "anime"].includes(payload?.media_type) ? payload.media_type : "movie";
  const provider = payload?.provider == null || payload.provider === "" ? null : String(payload.provider).trim().toLowerCase();
  const externalId = payload?.external_id == null || payload.external_id === "" ? null : String(payload.external_id).trim();
  const episodeLabel = payload?.episode_label == null || payload.episode_label === "" ? null : String(payload.episode_label).trim().slice(0, 80);
  const evidence = payload?.evidence;
  if (source !== "internet_archive" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(identifier) ||
      !evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
    return error("Enter a valid Internet Archive identifier and rights-review payload.", 422);
  }
  if (!["public_domain", "cc0", "cc_by_4_0", "pdm_supporting"].includes(evidence.rights_basis)) {
    return error("Select a supported rights basis: documented public domain, CC0, CC BY 4.0, or Public Domain Mark as a supporting hint.", 422);
  }
  if (mediaType === "anime" && (provider !== "anilist" || !externalId || !/^[1-9][0-9]{0,9}$/.test(externalId))) {
    return error("Anime approvals require an AniList provider and valid AniList ID.", 422);
  }
  if ((mediaType === "movie" || mediaType === "tv") && (provider !== "tmdb" || !externalId || !/^[1-9][0-9]{0,11}$/.test(externalId))) {
    return error("Movie and TV approvals require a valid TMDB provider and ID.", 422);
  }
  const title = String(evidence.title || evidence.work_title || "").trim();
  if (!title || title.length > 180) return error("A title is required for every rights review.", 422);
  const filenames = Array.isArray(evidence.approved_file_names)
    ? Array.from(new Set(evidence.approved_file_names.filter((name: unknown): name is string => typeof name === "string").map((name: string) => name.trim()).filter(Boolean)))
    : [];
  if (filenames.some(name => !archiveDownloadUrl(identifier, name))) return error("One or more approved filenames contain an invalid Archive path.", 422);
  const result = evaluateRights(evidence);
  if (result.availability_status === "free_verified" && !filenames.length) {
    result.availability_status = "no_verified_free_source";
    result.license_review_status = "candidate_requires_human_review";
    result.missing_evidence.push("approved_file_names");
  }
  const archiveFiles = new Map<string, {format:string;size_bytes:number|null;checksum:string|null;derivative_review_json:string;file_verified_at:string}>();
  if (result.availability_status === 'free_verified') {
    try {
      const metadataResponse = await fetch('https://archive.org/metadata/' + encodeURIComponent(identifier), { signal: AbortSignal.timeout(7000) });
      if (!metadataResponse.ok) return error('Internet Archive could not confirm the approved files. Please retry the review.', 502);
      const metadataPayload = await metadataResponse.json() as any;
      const archiveMetadata = metadataPayload?.metadata || {};
      const safeFiles = safeVideoFiles(metadataPayload?.files || []);
      const ccLicense = evaluateCreativeCommonsEvidence(evidence);
      if (ccLicense.status === "verified_candidate" && !String(archiveMetadata.licenseurl || archiveMetadata.rights || "").includes(ccLicense.license_url || "")) {
        return json({ detail: "The Internet Archive record does not carry the same canonical CC license URL. Keep this review pending until the file-level license can be verified.", reason_code: "license_metadata_mismatch" }, 422);
      }
      for (const filename of filenames) {
        const found = safeFiles.find(file => file.name === filename);
        if (!found) return error('An approved filename was not found as a supported public video file in this Archive item.', 422);
        const raw = (Array.isArray(metadataPayload?.files) ? metadataPayload.files : []).find((file:any) => file && file.name === filename) || {};
        const derivative = inspectDerivativeOrRemaster({ filename, title: archiveMetadata.title, description: archiveMetadata.description, collection: archiveMetadata.collection || archiveMetadata.subject });
        if (derivative.flagged) return json({ detail: "This file is flagged as a trailer, clip, derivative or remaster (" + derivative.reason_code + "). It cannot be approved through this flow.", reason_code: derivative.reason_code }, 422);
        const minimumSize = mediaType === "movie" ? 100 * 1024 * 1024 : 5 * 1024 * 1024;
        if (!found.size_bytes || found.size_bytes < minimumSize) return json({ detail: "The selected file is below MovieFinder's minimum size threshold for this media type.", reason_code: "size_below_threshold" }, 422);
        const downloadUrl = archiveDownloadUrl(identifier, filename);
        if (!downloadUrl) return error("The selected Archive file path is invalid.", 422);
        const head = await fetch(downloadUrl, { method: "HEAD", signal: AbortSignal.timeout(4000) });
        if (head.status !== 200 && head.status !== 206) return json({ detail: "The selected Archive file did not pass the availability check. No approval was saved.", reason_code: "source_unavailable" }, 422);
        archiveFiles.set(filename, {
          format:found.format, size_bytes:found.size_bytes,
          checksum:typeof raw.md5 === 'string' ? raw.md5 : typeof raw.sha1 === 'string' ? raw.sha1 : null,
          derivative_review_json:JSON.stringify({ flagged:false, reason_code:null }),
          file_verified_at:new Date().toISOString(),
        });
      }
    } catch { return error('Internet Archive file metadata or availability could not be checked. No download approval was saved.', 502); }
  }
  await env.DB.prepare("INSERT INTO rights_reviews (source, identifier, review_status, availability_status, evidence_json, media_type, provider, external_id, episode_label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source, identifier) DO UPDATE SET review_status=excluded.review_status, availability_status=excluded.availability_status, evidence_json=excluded.evidence_json, media_type=excluded.media_type, provider=excluded.provider, external_id=excluded.external_id, episode_label=excluded.episode_label, created_at=CURRENT_TIMESTAMP")
    .bind(source, identifier, result.license_review_status, result.availability_status, JSON.stringify(evidence), mediaType, provider, externalId, episodeLabel).run();
  const review = await env.DB.prepare("SELECT id FROM rights_reviews WHERE source=? AND identifier=?").bind(source, identifier).first<{id:number}>();
  if (!review?.id) return error("The rights review could not be saved.", 500);
  const statements = [env.DB.prepare("DELETE FROM approved_media_files WHERE review_id=?").bind(review.id)];
  if (result.availability_status === "free_verified") {
    for (const filename of filenames) {
      const metadata = Array.isArray(evidence.approved_files) ? evidence.approved_files.find((file: any) => file && file.filename === filename) : null;
      const archiveFile = archiveFiles.get(filename);
      statements.push(env.DB.prepare("INSERT INTO approved_media_files (review_id, filename, format, size_bytes, checksum, episode_label, license_type, license_url, licensor_name, rights_authority_url, attribution_json, derivative_review_json, file_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(review.id, filename, archiveFile?.format || null, archiveFile?.size_bytes || null, archiveFile?.checksum || null,
          typeof metadata?.episode_label === "string" ? metadata.episode_label.slice(0, 80) : episodeLabel,
          result.license_type || null, result.license_url || null, String(evidence.licensor_name || "") || null,
          String(evidence.licensor_authority_url || evidence.rights_authority_evidence || "") || null,
          result.attribution ? JSON.stringify(result.attribution) : null,
          archiveFile?.derivative_review_json || JSON.stringify({ flagged:false }), archiveFile?.file_verified_at || null));
    }
  }
  await env.DB.batch(statements);
  return json({ source, identifier, review_id: review.id, media_type: mediaType, provider, external_id: externalId,
    approved_file_count: result.availability_status === "free_verified" ? filenames.length : 0, ...result });
}
function safeHttpsUrl(value: unknown): string | null {
  try {
    const parsed = new URL(String(value || ""));
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch { return null; }
}
async function sponsorPlacements(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") {
    const rows = await env.DB.prepare(`SELECT id, placement_key, sponsor_name, label, creative_url, destination_url,
      is_enabled, starts_at, ends_at, created_at, updated_at FROM sponsor_placements ORDER BY updated_at DESC LIMIT 100`).all();
    return json({ placements: rows.results || [] });
  }
  if (request.method === "DELETE") {
    let body: any;
    try { body = await request.json(); } catch { return error("Invalid JSON body.", 400); }
    const id = Number(body?.id);
    if (!Number.isInteger(id) || id < 1) return error("A valid placement ID is required.", 422);
    await env.DB.prepare("DELETE FROM sponsor_placements WHERE id=?").bind(id).run();
    return json({ success: true });
  }
  if (request.method !== "POST") return error("Method not allowed.", 405);
  let body: any;
  try { body = await request.json(); } catch { return error("Invalid JSON body.", 400); }
  const id = body?.id == null ? null : Number(body.id);
  const key = String(body?.placement_key || "").trim().toLowerCase();
  const name = String(body?.sponsor_name || "").trim();
  const label = String(body?.label || "Sponsored").trim();
  const creative = safeHttpsUrl(body?.creative_url);
  const destination = safeHttpsUrl(body?.destination_url);
  const startsInput = body?.starts_at ? String(body.starts_at).trim() : null;
  const endsInput = body?.ends_at ? String(body.ends_at).trim() : null;
  const starts = startsInput && !Number.isNaN(Date.parse(startsInput)) ? new Date(startsInput).toISOString().slice(0, 19).replace("T", " ") : null;
  const ends = endsInput && !Number.isNaN(Date.parse(endsInput)) ? new Date(endsInput).toISOString().slice(0, 19).replace("T", " ") : null;
  if (id !== null && (!Number.isInteger(id) || id < 1)) return error("Invalid placement ID.", 422);
  if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(key)) return error("Placement key must be 2–40 lowercase letters, numbers, hyphens or underscores.", 422);
  if (name.length < 2 || name.length > 80 || label.length < 2 || label.length > 30) return error("Enter a valid sponsor name and label.", 422);
  if (!creative || !destination) return error("Creative and destination URLs must both use HTTPS.", 422);
  if ((startsInput && !starts) || (endsInput && !ends) ||
      (startsInput && endsInput && Date.parse(startsInput) >= Date.parse(endsInput))) {
    return error("Enter valid dates. The end must be after the start.", 422);
  }
  const enabled = body?.is_enabled === true ? 1 : 0;
  try {
    if (id !== null) {
      await env.DB.prepare(`UPDATE sponsor_placements SET placement_key=?, sponsor_name=?, label=?, creative_url=?,
        destination_url=?, is_enabled=?, starts_at=?, ends_at=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
        .bind(key,name,label,creative,destination,enabled,starts,ends,id).run();
    } else {
      await env.DB.prepare(`INSERT INTO sponsor_placements (placement_key,sponsor_name,label,creative_url,destination_url,is_enabled,starts_at,ends_at)
        VALUES (?,?,?,?,?,?,?,?)`).bind(key,name,label,creative,destination,enabled,starts,ends).run();
    }
    return json({ success: true });
  } catch {
    return error("Could not save placement. Check that its placement key is unique.", 409);
  }
}
async function activeSponsors(env: Env): Promise<Response> {
  const rows = await env.DB.prepare(`SELECT placement_key, sponsor_name, label, creative_url, destination_url
    FROM sponsor_placements WHERE is_enabled=1
    AND (starts_at IS NULL OR starts_at <= CURRENT_TIMESTAMP)
    AND (ends_at IS NULL OR ends_at > CURRENT_TIMESTAMP)
    ORDER BY placement_key LIMIT 20`).all();
  return json({ placements: rows.results || [] }, 200);
}

type DiscoverTitle = { id:string; title:string; overview?:string; release_date?:string|null; genre?:string; poster_url?:string|null; source_url?:string|null; imdb_rating?:string|null; media_type?:'movie'|'tv'|'anime' };
async function fetchDiscoverTMDB(path:string, env:Env, type:'movie'|'tv'):Promise<DiscoverTitle[]> {
  if (!env.TMDB_API_KEY) return [];
  const endpoint = new URL('https://api.themoviedb.org/3/' + path);
  endpoint.searchParams.set('language','en-US');
  if (path === 'discover/movie' || path === 'discover/tv') {
    const today = new Date().toISOString().slice(0,10);
    const past = new Date(Date.now()-120*86400000).toISOString().slice(0,10);
    endpoint.searchParams.set(type==='movie'?'primary_release_date.gte':'first_air_date.gte',past); endpoint.searchParams.set(type==='movie'?'primary_release_date.lte':'first_air_date.lte',today);
    endpoint.searchParams.set('sort_by','popularity.desc'); endpoint.searchParams.set('include_adult','false');
  }
  const response = await fetch(endpoint,{headers:{Accept:'application/json',Authorization:'Bearer '+env.TMDB_API_KEY},signal:AbortSignal.timeout(5000)});
  if (!response.ok) throw new Error('TMDB discovery request failed');
  const payload = await response.json() as any;
  return (Array.isArray(payload.results)?payload.results:[]).map((item:any)=>{
    const date = type==='tv'?item.first_air_date:item.release_date;
    const poster = typeof item.poster_path==='string'&&item.poster_path.startsWith('/')?'https://image.tmdb.org/t/p/w500'+item.poster_path:null;
    const rating = Number(item.vote_average);
    return {id:'tmdb-'+type+'-'+item.id,title:String(type==='tv'?item.name||item.original_name||'':item.title||item.original_title||'').trim(),overview:String(item.overview||''),release_date:typeof date==='string'?date:null,genre:type==='tv'?'TV show':'Movie',poster_url:poster,source_url:'https://www.themoviedb.org/'+type+'/'+item.id,imdb_rating:Number.isFinite(rating)&&rating>0?rating.toFixed(1):null,media_type:type};
  }).filter((item:DiscoverTitle)=>item.title&&item.poster_url);
}
async function fetchDiscoverPopular(env:Env):Promise<DiscoverTitle[]> {
  if(!env.TMDB_API_KEY)return [];
  const endpoint=new URL('https://api.themoviedb.org/3/trending/all/week'); endpoint.searchParams.set('language','en-US');
  const response=await fetch(endpoint,{headers:{Accept:'application/json',Authorization:'Bearer '+env.TMDB_API_KEY},signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw new Error('TMDB popular feed unavailable');
  const payload=await response.json() as any;
  return (Array.isArray(payload.results)?payload.results:[]).map((item:any)=>{
    const type=item.media_type==='tv'?'tv':'movie'; const date=type==='tv'?item.first_air_date:item.release_date;
    const poster=typeof item.poster_path==='string'&&item.poster_path.startsWith('/')?'https://image.tmdb.org/t/p/w500'+item.poster_path:null;
    const rating=Number(item.vote_average);
    return {id:'tmdb-'+type+'-'+item.id,title:String(type==='tv'?item.name||item.original_name||'':item.title||item.original_title||'').trim(),overview:String(item.overview||''),release_date:typeof date==='string'?date:null,genre:type==='tv'?'TV show':'Movie',poster_url:poster,source_url:'https://www.themoviedb.org/'+type+'/'+item.id,imdb_rating:Number.isFinite(rating)&&rating>0?rating.toFixed(1):null,media_type:type};
  }).filter((item:DiscoverTitle)=>item.title&&item.poster_url);
}

async function discoverHome(env:Env):Promise<Response> {
  const animeUrl = new URL('https://moviefinder.invalid/api/v1/anime/featured');
  const [movies,tv,releases,tvReleases,popular,anime,approved] = await Promise.allSettled([
    fetchDiscoverTMDB('trending/movie/week',env,'movie'),
    fetchDiscoverTMDB('tv/popular',env,'tv'),
    fetchDiscoverTMDB('discover/movie',env,'movie'),
    fetchDiscoverTMDB('discover/tv',env,'tv'),
    fetchDiscoverPopular(env),
    searchAniListAnime(animeUrl).then(async response=>{if(!response.ok)throw new Error('AniList unavailable');const data=await response.json() as any;return Array.isArray(data.results)?data.results:[];}),
    env.DB.prepare("SELECT r.id AS review_id, r.source, r.identifier, r.media_type, r.provider, r.external_id, r.episode_label, r.evidence_json, r.created_at, f.id AS file_id, f.filename, f.format, f.size_bytes, f.episode_label AS file_episode_label FROM rights_reviews r JOIN approved_media_files f ON f.review_id=r.id WHERE r.source='internet_archive' AND r.review_status='approved' AND r.availability_status='free_verified' AND f.disabled_at IS NULL AND NOT EXISTS (SELECT 1 FROM rights_source_blocks b WHERE b.provider='internet_archive' AND b.provider_item_id=r.identifier AND b.active=1) ORDER BY r.created_at DESC LIMIT 120").all<any>(),
  ]);
  const verifiedMovies: Array<DiscoverTitle & {added_at:string}> = [];
  const verifiedAnime: Array<DiscoverTitle & {added_at:string;files:any[];anilist_id:number}> = [];
  const grouped = new Map<number, any>();
  if(approved.status==='fulfilled') for(const row of approved.value.results||[]){
    try {
      const evidence=JSON.parse(row.evidence_json);
      if(evaluateRights(evidence).availability_status!=='free_verified')continue;
      if(!archiveDownloadUrl(row.identifier,row.filename))continue;
      const title=String(evidence.title||evidence.work_title||'').trim();
      if(!title)continue;
      const reviewId=Number(row.review_id);
      if(!grouped.has(reviewId)) grouped.set(reviewId,{row,evidence,files:[]});
      grouped.get(reviewId).files.push({id:Number(row.file_id),name:row.filename,format:row.format,size_bytes:row.size_bytes==null?null:Number(row.size_bytes),episode_label:row.file_episode_label||row.episode_label||null,download_url:'/api/v1/download/'+row.file_id});
    } catch { /* Invalid review evidence never grants homepage availability. */ }
  }
  for(const {row,evidence,files} of grouped.values()){
    const title=String(evidence.title||evidence.work_title||'').trim();
    const source=row.source==='internet_archive'?'https://archive.org/details/':row.source==='wikimedia_commons'?'https://commons.wikimedia.org/wiki/':'https://www.loc.gov/item/';
    const common={id:'verified-'+row.source+'-'+row.identifier,title,overview:String(evidence.overview||'This title has an approved file-specific rights review in MovieFinder.'),release_date:evidence.release_date||(evidence.year?String(evidence.year).slice(0,4)+'-01-01':null),genre:evidence.genre||'Verified free source',poster_url:typeof evidence.poster_url==='string'?evidence.poster_url:null,source_url:source+encodeURIComponent(row.identifier),media_type:row.media_type||'movie',added_at:row.created_at};
    if(row.media_type==='anime'&&row.provider==='anilist'&&/^[1-9][0-9]{0,9}$/.test(String(row.external_id||''))){
      verifiedAnime.push({...common,id:'anilist-'+row.external_id,media_type:'anime',added_at:row.created_at,files,anilist_id:Number(row.external_id)});
    } else if(row.media_type!=='anime') verifiedMovies.push(common as DiscoverTitle & {added_at:string});
  }
  const items=(result:PromiseSettledResult<any>):any[]=>result.status==='fulfilled'?(Array.isArray(result.value)?result.value:result.value.results||[]):[];
  const trending=items(movies);
  const recent=[...items(releases),...items(tvReleases)].sort((a,b)=>String(b.release_date||'').localeCompare(String(a.release_date||''))).slice(0,12);
  const recentlyAdded=verifiedMovies.filter(item=>Number.isFinite(Date.parse(item.added_at))&&Date.parse(item.added_at)>=Date.now()-30*86400000).slice(0,12);
  return json({shelves:{trending_movies:trending.slice(0,16),popular_tv:items(tv).slice(0,16),trending_anime:items(anime).slice(0,16),recently_released:recent,free_to_watch:verifiedMovies.slice(0,12),recently_added:recentlyAdded,popular:items(popular).slice(0,12),verified_anime:verifiedAnime.slice(0,30)},availability:{movies:movies.status==='fulfilled',tv:tv.status==='fulfilled',anime:anime.status==='fulfilled',recent:releases.status==='fulfilled'&&tvReleases.status==='fulfilled',verified_free:approved.status==='fulfilled'&&verifiedMovies.length>0,verified_anime:approved.status==='fulfilled'&&verifiedAnime.length>0,recently_added:approved.status==='fulfilled'}},200,{'Cache-Control':'public, max-age=900, s-maxage=1800'});
}
async function verifiedAnimeFiles(url: URL, env: Env): Promise<Response> {
  const externalId = (url.searchParams.get('external_id') || '').trim();
  if (externalId && !/^[1-9][0-9]{0,9}$/.test(externalId)) return error('Enter a valid AniList ID.', 422);
  const rows = await env.DB.prepare("SELECT r.id AS review_id, r.identifier, r.external_id, r.episode_label, r.evidence_json, r.created_at, f.id AS file_id, f.filename, f.format, f.size_bytes, f.episode_label AS file_episode_label FROM rights_reviews r JOIN approved_media_files f ON f.review_id=r.id WHERE r.source='internet_archive' AND r.media_type='anime' AND r.provider='anilist' AND r.review_status='approved' AND r.availability_status='free_verified' AND f.disabled_at IS NULL AND NOT EXISTS (SELECT 1 FROM rights_source_blocks b WHERE b.provider='internet_archive' AND b.provider_item_id=r.identifier AND b.active=1) AND (?='' OR r.external_id=?) ORDER BY r.created_at DESC, f.id ASC LIMIT 200")
    .bind(externalId, externalId).all<any>();
  const grouped = new Map<string, any>();
  for (const row of rows.results || []) {
    let evidence: any = {};
    try { evidence = JSON.parse(row.evidence_json); } catch { continue; }
    if (evaluateRights(evidence).availability_status !== 'free_verified') continue;
    if (!archiveDownloadUrl(row.identifier, row.filename)) continue;
    const key = String(row.review_id);
    if (!grouped.has(key)) grouped.set(key, {
      id: 'anilist-' + row.external_id, anilist_id: Number(row.external_id),
      title: String(evidence.title || evidence.work_title || 'Untitled anime'),
      overview: String(evidence.overview || ''),
      release_date: evidence.release_date || (evidence.year ? String(evidence.year).slice(0,4) + '-01-01' : null),
      genre: evidence.genre || 'Anime', poster_url: evidence.poster_url || null,
      source_url: 'https://anilist.co/anime/' + row.external_id, media_type: 'anime', files: [],
    });
    grouped.get(key).files.push({
      id: Number(row.file_id), filename: row.filename, name: row.filename, format: row.format,
      size_bytes: row.size_bytes == null ? null : Number(row.size_bytes),
      episode_label: row.file_episode_label || row.episode_label || null,
      download_url: '/api/v1/download/' + row.file_id,
    });
  }
  return json({ results: Array.from(grouped.values()) });
}
async function downloadApprovedFile(fileId: number, env: Env): Promise<Response> {
  const row = await env.DB.prepare("SELECT f.id, f.filename, r.identifier FROM approved_media_files f JOIN rights_reviews r ON r.id=f.review_id WHERE f.id=? AND f.disabled_at IS NULL AND r.source='internet_archive' AND r.review_status='approved' AND r.availability_status='free_verified' AND NOT EXISTS (SELECT 1 FROM rights_source_blocks b WHERE b.provider='internet_archive' AND b.provider_item_id=r.identifier AND b.active=1)")
    .bind(fileId).first<{id:number;filename:string;identifier:string}>();
  if (!row) return error('This file has not been approved for direct download.', 404);
  const destination = archiveDownloadUrl(row.identifier, row.filename);
  if (!destination) return error('The approved file path is invalid. Contact the MovieFinder team.', 409);
  const updated = await env.DB.prepare("UPDATE approved_media_files SET download_count=download_count+1 WHERE id=? AND EXISTS (SELECT 1 FROM rights_reviews r WHERE r.id=approved_media_files.review_id AND r.source='internet_archive' AND r.review_status='approved' AND r.availability_status='free_verified' AND approved_media_files.disabled_at IS NULL AND NOT EXISTS (SELECT 1 FROM rights_source_blocks b WHERE b.provider='internet_archive' AND b.provider_item_id=r.identifier AND b.active=1))")
    .bind(fileId).run();
  if (Number(updated.meta?.changes || 0) !== 1) return error('This file is no longer approved for direct download.', 404);
  return new Response(null, { status: 302, headers: { Location: destination, ...SECURITY_HEADERS, 'Cache-Control': 'no-store' } });
}
async function handleWorkerRequest(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return json({ status: "ok", service: "moviefinder-api" });
    const downloadMatch = url.pathname.match(/^\/api\/v1\/download\/([1-9][0-9]{0,14})$/);
    const rateBucket = downloadMatch ? "downloads" : url.pathname === "/api/v1/discover" || url.pathname === "/api/v1/catalog/search" || url.pathname === "/api/v1/catalog/title" || url.pathname === "/api/v1/anime/search" || url.pathname === "/api/v1/anime/featured" || url.pathname === "/api/v1/anime/verified" || url.pathname === "/api/v1/movies/search" ? "catalog"
      : url.pathname === "/api/v1/download-candidates" ? "downloads"
      : url.pathname === "/api/v1/subtitles/search" ? "downloads"
      : url.pathname === "/api/v1/subtitles/download" ? "downloads"
      : url.pathname === "/api/v1/analytics/events" ? "analytics"
      : url.pathname === "/api/v1/feedback" || url.pathname === "/api/v1/rights-reports" ? "feedback"
      : url.pathname === "/api/v1/sponsors/active" ? "sponsors"
      : url.pathname === "/api/v1/donations/initialize" ? "donations"
      : url.pathname === "/api/v1/donations/verify" ? "donationVerify"
      : url.pathname.startsWith("/api/v1/admin/") ? "admin" : null;
    if (rateBucket) {
      const limited = await enforceApiLimit(request, env, rateBucket);
      if (limited) return limited;
    }
    if (url.pathname === "/api/v1/artwork" && request.method === "GET") return proxyArtwork(request);
    if (downloadMatch && request.method === "GET") return downloadApprovedFile(Number(downloadMatch[1]), env);
    if (url.pathname === "/api/v1/discover" && request.method === "GET") { const cacheRequest = new Request(`${url.origin}${url.pathname}`, { method: "GET" }); return cacheWorkerResponse(cacheRequest, 1800, () => discoverHome(env)).catch(() => error("Discovery shelves are temporarily unavailable. Please try again.", 502)); }
    if (url.pathname === "/api/v1/catalog/search" && request.method === "GET") return cacheWorkerResponse(request, 300, () => searchOpenCatalog(url, env)).catch(() => error("Search provider is temporarily unavailable. Please try again.", 502));
    if (url.pathname === "/api/v1/anime/verified" && request.method === "GET") return verifiedAnimeFiles(url, env);
    if ((url.pathname === "/api/v1/anime/search" || url.pathname === "/api/v1/anime/featured") && request.method === "GET") return cacheWorkerResponse(request, 300, () => searchAniListAnime(url)).catch(() => error("Anime search is temporarily unavailable. Please try again.", 502));
    if (url.pathname === "/api/v1/catalog/title" && request.method === "GET") return cacheWorkerResponse(request, 300, () => getCatalogTitle(url, env)).catch(() => error("Title details are temporarily unavailable. Please try again.", 502));
    if (url.pathname === "/api/v1/movies/search" && request.method === "GET") return searchMovies(url, env);
    if (url.pathname === "/api/v1/download-candidates" && request.method === "GET") { return searchDownloadCandidates(url, env, getRequestTerritory(request)); }
    if (url.pathname === "/api/v1/subtitles/search" && request.method === "GET") return searchOpenSubtitles(url, env);
    if (url.pathname === "/api/v1/subtitles/download" && request.method === "POST") return createSubtitleDownload(request, env);
    if (url.pathname === "/api/v1/analytics/events" && request.method === "POST") return analytics(request, env);
    if (url.pathname === "/api/v1/feedback" && request.method === "POST") return submitFeedback(request, env);
    if (url.pathname === "/api/v1/rights-reports" && request.method === "POST") return submitRightsReport(request, env);
    if (url.pathname === "/api/v1/donations/initialize" && request.method === "POST") return initializeDonation(request, env);
    if (url.pathname === "/api/v1/donations/verify" && request.method === "POST") return verifyDonation(request, env);
    if (url.pathname === "/api/v1/payments/paystack/webhook" && request.method === "POST") return paystackWebhook(request, env);
    if (url.pathname === "/api/v1/sponsors/active" && request.method === "GET") return activeSponsors(env);
    if (url.pathname === "/api/v1/admin/auth/status" && request.method === "GET") return adminAuthStatus(request, env);
    if (url.pathname === "/api/v1/admin/auth/login" && request.method === "GET") return startGitHubLogin(request, env);
    if (url.pathname === "/api/v1/admin/auth/callback" && request.method === "GET") return finishGitHubLogin(request, env);
    if (url.pathname === "/api/v1/admin/auth/logout" && request.method === "POST") return endAdminSession(request, env);
    const adminRoute = url.pathname === "/api/v1/admin/sponsors" || url.pathname === "/api/v1/admin/security" ||
      url.pathname === "/api/v1/admin/analytics" || url.pathname === "/api/v1/admin/reports" || url.pathname === "/api/v1/admin/rights-reviews" ||
      url.pathname === "/api/v1/admin/feedback" || url.pathname === "/api/v1/admin/rights-reports";
    if (adminRoute) {
      if (oauthEnabled(env) && ["POST","DELETE","PUT","PATCH"].includes(request.method) && !validAdminOrigin(request, env)) return error("Invalid request origin.", 403);
      if (!oauthEnabled(env)) return error("GitHub administrator access is not configured.", 503);
      if (!await adminAllowed(request, env)) return error("Administrator authentication required.", 401);
      if (url.pathname === "/api/v1/admin/sponsors" && ["GET","POST","DELETE"].includes(request.method)) return sponsorPlacements(request, env);
      if (url.pathname === "/api/v1/admin/security" && request.method === "GET") return adminSecurity(env);
      if (url.pathname === "/api/v1/admin/analytics" && request.method === "GET") return adminAnalytics(env);
      if (url.pathname === "/api/v1/admin/reports" && request.method === "GET") return adminReports(env);
      if (url.pathname === "/api/v1/admin/feedback" && request.method === "GET") return adminFeedback(env);
      if (url.pathname === "/api/v1/admin/rights-reports" && ["GET","POST"].includes(request.method)) return adminRightsReports(request, env);
      if (url.pathname === "/api/v1/admin/rights-reviews" && ["GET","POST"].includes(request.method)) return rightsReviews(request, env);
      return error("Method not allowed.", 405);
    }
    if (url.pathname.startsWith("/api/")) return error("Not found.", 404);
    return error("Not found.", 404);
}

export default {
  async scheduled(controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    if (controller.cron !== "15 0 * * *") return;
    const scheduledDate = new Date(controller.scheduledTime);
    const previousUtcDay = new Date(Date.UTC(
      scheduledDate.getUTCFullYear(), scheduledDate.getUTCMonth(), scheduledDate.getUTCDate() - 1,
    )).toISOString().slice(0,10);
    await captureDailyReport(env, previousUtcDay);
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await handleWorkerRequest(request, env);
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/")) {
      try { await recordApiTraffic(env, path, response.status); }
      catch { /* Traffic telemetry must never break the API response. */ }
    }
    return response;
  },
};

