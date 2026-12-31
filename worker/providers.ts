export interface ProviderDatabase {
  prepare(query: string): {
    bind(...values: unknown[]): any;
    first<T = Record<string, unknown>>(): Promise<T | null>;
    run(): Promise<unknown>;
  };
}
export interface ProviderEnv {
  DB: ProviderDatabase;
  WATCHMODE_API_KEY?: string;
  WATCHMODE_REGIONS?: string;
  RATE_LIMIT_SALT?: string;
}
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
type ProviderDebugGuard = "territory_not_enabled" | "watchmode" | "error";
const json = (body: unknown, status = 200, cache = false, debug?: { regionsCount: number; guard: ProviderDebugGuard }) => Response.json(
  debug && body && typeof body === "object" && !Array.isArray(body)
    ? { ...(body as Record<string, unknown>), debug_guard: debug.guard, debug_regions_count: debug.regionsCount }
    : body,
  {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "Cache-Control": cache ? "public, max-age=300, s-maxage=21600" : "no-store",
      ...(debug ? {
        "X-Debug-Regions-Count": String(debug.regionsCount),
        "X-Debug-Guard": debug.guard,
      } : {}),
    },
  },
);
const normalizeTitle = (value: unknown) => String(value || "").normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ")
  .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");

export function getProviderTerritory(request: Request): string | null {
  const country = (request as Request & { cf?: { country?: string } }).cf?.country || "";
  return /^[A-Z]{2}$/.test(country) ? country : null;
}
export function configuredProviderRegions(value: unknown): string[] {
  return Array.from(new Set(String(value || "").split(",").map(item =>
    item.trim().replace(/^["']+|["']+$/g, "").trim().toUpperCase())
    .filter(item => /^[A-Z]{2}$/.test(item))));
}
export function resolveExactAnimeTitle(results: unknown, title: string, year: string): number | null {
  if (!Array.isArray(results) || !title.trim() || !/^\d{4}$/.test(year)) return null;
  const matches = results.filter((item: any) =>
    item && normalizeTitle(item.name) === normalizeTitle(title) &&
    String(item.year || "") === year &&
    Number.isSafeInteger(Number(item.id)) && Number(item.id) > 0 &&
    ["movie", "tv_series", "tv_movie", "tv_special", "tv_miniseries"].includes(String(item.type || "")));
  return matches.length === 1 ? Number(matches[0].id) : null;
}
export function normalizeProviderUrl(value: unknown): string | null {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:" || url.username || url.password || url.port && url.port !== "443") return null;
    if (!url.hostname.includes(".") || url.pathname === "/" || url.pathname.length < 2) return null;
    if (url.hostname === "watchmode.com" || url.hostname.endsWith(".watchmode.com")) return null;
    return url.toString();
  } catch { return null; }
}
export function filterFreeProviderRows(rows: unknown, territory: string) {
  if (!Array.isArray(rows)) return [];
  const unique = new Set<string>();
  return rows.flatMap((row: any) => {
    if (!row || !["free", "sub", "rent", "buy"].includes(String(row.type || "")) || row.region !== territory) return [];
    const url = normalizeProviderUrl(row.web_url);
    const name = String(row.name || "").trim().slice(0, 80);
    const id = Number(row.source_id ?? row.id);
    if (!url || !name || !Number.isSafeInteger(id) || id < 1 || unique.has(url)) return [];
    unique.add(url);
    return [{ id, name, url, type: row.type, region: territory }];
  });
}
async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function enforceProviderLimit(request: Request, env: ProviderEnv): Promise<Response | null> {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const pepper = env.RATE_LIMIT_SALT || "moviefinder-provider-limit-v1";
  const key = await sha256(`${pepper}:${ip}:providers`);
  await env.DB.prepare(`INSERT INTO api_rate_limits (bucket_key, window_started_at, request_count)
    VALUES (?, unixepoch(), 1)
    ON CONFLICT(bucket_key) DO UPDATE SET
      request_count = CASE WHEN window_started_at <= unixepoch() - 60 THEN 1 ELSE request_count + 1 END,
      window_started_at = CASE WHEN window_started_at <= unixepoch() - 60 THEN unixepoch() ELSE window_started_at END`)
    .bind(key).run();
  const row = await env.DB.prepare("SELECT request_count FROM api_rate_limits WHERE bucket_key=?")
    .bind(key).first<{ request_count: number }>();
  if (Number(row?.request_count || 0) <= 30) return null;
  await env.DB.prepare("INSERT INTO security_events (event_type, endpoint, ip_hash) VALUES ('rate_limit_blocked', ?, ?)")
    .bind(new URL(request.url).pathname, key).run();
  return json({ detail: "Too many provider checks. Please wait and try again." }, 429);
}
async function recordProviderTraffic(env: ProviderEnv, path: string, status: number): Promise<void> {
  const blocked = status === 401 || status === 403 || status === 429;
  await env.DB.prepare(`INSERT INTO api_traffic_hourly
    (hour_bucket, endpoint, total_requests, allowed_requests, blocked_requests)
    VALUES (strftime('%Y-%m-%d %H:00:00','now'), ?, 1, ?, ?)
    ON CONFLICT(hour_bucket, endpoint) DO UPDATE SET
      total_requests=total_requests+1,
      allowed_requests=allowed_requests+excluded.allowed_requests,
      blocked_requests=blocked_requests+excluded.blocked_requests`)
    .bind(path, blocked ? 0 : 1, blocked ? 1 : 0).run();
}
async function cachedResponse(request: Request, territory: string, producer: () => Promise<Response>): Promise<Response> {
  const cache = (globalThis as any).caches?.default;
  const cacheUrl = new URL(request.url);
  cacheUrl.searchParams.set("_territory", territory);
  const cacheKey = new Request(cacheUrl.toString(), { method: "GET" });
  if (cache) {
    try { const hit = await cache.match(cacheKey); if (hit) return hit; } catch { /* Cache is optional. */ }
  }
  const response = await producer();
  if (!response.ok) return response;
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "public, max-age=300, s-maxage=21600");
  const result = new Response(response.body, { status: response.status, headers });
  if (cache) { try { await cache.put(cacheKey, result.clone()); } catch { /* Cache is optional. */ } }
  return result;
}
class WatchmodeRequestError extends Error {
  readonly statusCode: number | null;
  readonly endpoint: string;
  readonly region: string;
  readonly errorType: string;
  constructor(message: string, statusCode: number | null, endpoint: string, region: string, errorType: string) {
    super(message);
    this.name = "WatchmodeRequestError";
    this.statusCode = statusCode;
    this.endpoint = endpoint;
    this.region = region;
    this.errorType = errorType;
  }
}
async function watchmodeJson(url: URL, apiKey: string, region: string): Promise<any> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { "X-API-Key": apiKey, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    throw new WatchmodeRequestError("Watchmode network request failed", null, url.pathname, region,
      error instanceof Error ? error.name : "UnknownError");
  }
  if (!response.ok) {
    throw new WatchmodeRequestError("Watchmode returned an unsuccessful response", response.status,
      url.pathname, region, "HttpError");
  }
  try {
    return await response.json();
  } catch (error) {
    throw new WatchmodeRequestError("Watchmode returned invalid JSON", response.status, url.pathname,
      region, error instanceof Error ? error.name : "ParseError");
  }
}
async function findWatchmodeId(mediaType: string, id: string, params: URLSearchParams, apiKey: string, region: string): Promise<string | null> {
  if (mediaType === "movie" || mediaType === "tv") {
    const prefixed = id.match(/^tmdb-(movie|tv)-(\d{1,12})$/);
    const numeric = id.match(/^(\d{1,12})$/);
    if (prefixed && prefixed[1] !== mediaType) return null;
    const tmdbId = prefixed?.[2] || numeric?.[1];
    return tmdbId ? `${mediaType}-${tmdbId}` : null;
  }
  const animeId = id.match(/^(?:anilist-)?([1-9]\d{0,9})$/);
  const title = (params.get("title") || "").trim().slice(0, 120);
  const year = (params.get("year") || "").trim();
  if (!animeId || !title || !/^\d{4}$/.test(year)) return null;
  const searchUrl = new URL("https://api.watchmode.com/v1/search/");
  searchUrl.searchParams.set("search_field", "name");
  searchUrl.searchParams.set("search_value", title);
  searchUrl.searchParams.set("types", "movie,tv_series,tv_movie,tv_special,tv_miniseries");
  const search = await watchmodeJson(searchUrl, apiKey, region);
  const match = resolveExactAnimeTitle(search?.title_results, title, year);
  return match ? String(match) : null;
}
async function discoverProviders(request: Request, env: ProviderEnv, mediaType: string, id: string): Promise<Response> {
  const territory = getProviderTerritory(request);
  if (!territory) return json({ status: "territory_unknown", territory: null, providers: [], message: "Your viewing region could not be identified. Streaming availability cannot be checked right now." }, 200, false, { regionsCount: 0, guard: "error" });
  const enabledRegions = configuredProviderRegions(env.WATCHMODE_REGIONS);
  if (!env.WATCHMODE_API_KEY) return json({ status: "not_configured", territory, providers: [], message: "Free streaming availability is being prepared. Please check again later." }, 200, false, { regionsCount: enabledRegions.length, guard: "error" });
  if (!enabledRegions.includes(territory)) {
    // This is an intentional, non-outage response. Other discovery surfaces remain independent.
    return json({ status: "territory_not_enabled", territory, providers: [], message: "Streaming availability is not enabled for this country yet." }, 200, false, { regionsCount: enabledRegions.length, guard: "territory_not_enabled" });
  }
  return cachedResponse(request, territory, async () => {
    try {
      const titleId = await findWatchmodeId(mediaType, id, new URL(request.url).searchParams, env.WATCHMODE_API_KEY!, territory);
      if (!titleId) return json({ status: "no_match", territory, providers: [], message: "We could not confirm an exact streaming-catalogue match for this title." }, 200, false, { regionsCount: enabledRegions.length, guard: "watchmode" });
      const sourcesUrl = new URL(`https://api.watchmode.com/v1/title/${encodeURIComponent(titleId)}/sources/`);
      sourcesUrl.searchParams.set("regions", territory);
      const rows = await watchmodeJson(sourcesUrl, env.WATCHMODE_API_KEY!, territory);
      const providers = filterFreeProviderRows(rows, territory);
      return json({
        status: providers.length ? "available" : "no_free_provider",
        territory,
        providers,
        message: providers.length ? "" : "No verified free streaming provider was found for this title in your country.",
        attribution: { label: "Streaming availability by Watchmode", url: "https://www.watchmode.com/" },
      }, 200, true, { regionsCount: enabledRegions.length, guard: "watchmode" });
    } catch (error) {
      if (error instanceof WatchmodeRequestError) {
        console.warn("[MovieFinder] Watchmode request failed", {
          statusCode: error.statusCode,
          endpoint: error.endpoint,
          region: error.region,
          errorType: error.errorType,
        });
        return json({ status: "temporarily_unavailable", territory, providers: [], detail: "Streaming availability could not be checked right now. Please try again later.", message: "Streaming availability could not be checked right now. Please try again later." }, 503, false, { regionsCount: enabledRegions.length, guard: "watchmode" });
      }
      console.error("[MovieFinder] Provider resolver failed", {
        endpoint: new URL(request.url).pathname,
        region: territory,
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return json({ status: "error", territory, providers: [], message: "Streaming availability could not be checked right now." }, 500);
    }
  });
}
async function recordProviderClick(request: Request, env: ProviderEnv): Promise<Response> {
  let payload: any;
  try { payload = await request.json(); } catch { return json({ detail: "Invalid JSON body." }, 400); }
  const mediaType = String(payload?.media_type || "");
  const mediaId = String(payload?.media_id || "");
  const providerId = Number(payload?.provider_id);
  if (!["anime", "movie", "tv"].includes(mediaType) ||
      !/^(?:anilist-[1-9]\d{0,9}|tmdb-(?:movie|tv)-\d{1,12}|\d{1,12})$/.test(mediaId) ||
      !Number.isSafeInteger(providerId) || providerId < 1) {
    return json({ detail: "Invalid provider click details." }, 422);
  }
  await env.DB.prepare("INSERT INTO usage_events (event_name, anonymous_session_id) VALUES ('provider_click', NULL)").run();
  return json({ status: "accepted" }, 202);
}
export async function handleProviderRequest(request: Request, env: ProviderEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === "/api/v1/providers/click" && request.method === "POST") {
    const limited = await enforceProviderLimit(request, env);
    if (limited) {
      try { await recordProviderTraffic(env, url.pathname, limited.status); } catch { /* Best effort. */ }
      return limited;
    }
    const response = await recordProviderClick(request, env);
    try { await recordProviderTraffic(env, url.pathname, response.status); } catch { /* Analytics must not break the response. */ }
    return response;
  }
  const match = url.pathname.match(/^\/api\/v1\/providers\/(anime|movie|tv)\/([^/]+)$/);
  if (!match) return null;
  if (request.method !== "GET") return json({ detail: "Method not allowed." }, 405);
  const limited = await enforceProviderLimit(request, env);
  if (limited) {
    try { await recordProviderTraffic(env, url.pathname, limited.status); } catch { /* Best effort. */ }
    return limited;
  }
  let mediaId: string;
  try { mediaId = decodeURIComponent(match[2]); } catch { return json({ detail: "Invalid media identifier." }, 422); }
  const response = await discoverProviders(request, env, match[1], mediaId);
  try { await recordProviderTraffic(env, url.pathname, response.status); } catch { /* Analytics must not break the response. */ }
  return response;
}
