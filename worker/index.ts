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
  PAYSTACK_SECRET_KEY?: string;
  APP_BASE_URL?: string;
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
    if (!name || name.startsWith("__") || (file.private === "true" || file.private === true) || !VIDEO_FORMATS.has(format)) continue;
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


const API_LIMITS: Record<string, { limit: number; windowSeconds: number }> = {
  catalog: { limit: 30, windowSeconds: 60 },
  downloads: { limit: 10, windowSeconds: 60 },
  analytics: { limit: 60, windowSeconds: 60 },
  sponsors: { limit: 60, windowSeconds: 60 },
  donations: { limit: 5, windowSeconds: 3600 },
  donationVerify: { limit: 10, windowSeconds: 60 },
  admin: { limit: 10, windowSeconds: 60 },
};

async function enforceApiLimit(request: Request, env: Env, bucket: string): Promise<Response | null> {
  const policy = API_LIMITS[bucket];
  if (!policy) return null;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = await sha256(`${ip}:${bucket}`);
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
    .bind(new URL(request.url).pathname, key).run();
  return new Response(JSON.stringify({ detail: "Too many requests. Please wait and try again." }), {
    status: 429,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Retry-After": String(policy.windowSeconds) },
  });
}

async function adminSecurity(env: Env) {
  const [summary, recent] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS blocked_requests,
      COUNT(DISTINCT ip_hash) AS unique_clients
      FROM security_events WHERE created_at >= datetime('now', '-24 hours') AND event_type='rate_limit_blocked'`)
      .first<{blocked_requests:number;unique_clients:number}>(),
    env.DB.prepare(`SELECT endpoint, COUNT(*) AS attempts, MAX(created_at) AS last_seen
      FROM security_events WHERE created_at >= datetime('now', '-24 hours')
      AND event_type='rate_limit_blocked' GROUP BY endpoint ORDER BY attempts DESC LIMIT 20`)
      .all<{endpoint:string;attempts:number;last_seen:string}>(),
  ]);
  return json({
    window: "24h",
    blocked_requests: Number(summary?.blocked_requests || 0),
    unique_clients: Number(summary?.unique_clients || 0),
    by_endpoint: recent.results || [],
  });
}

const DONATION_MIN_KOBO = 50000;
const DONATION_MAX_KOBO = 50000000;
const PAYSTACK_API = "https://api.paystack.co";

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function rateLimitDonation(request: Request, env: Env): Promise<boolean> {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = await sha256(ip);
  await env.DB.prepare(`INSERT INTO donation_rate_limits (ip_hash, window_started_at, request_count)
    VALUES (?, datetime('now'), 1)
    ON CONFLICT(ip_hash) DO UPDATE SET
      request_count = CASE WHEN window_started_at <= datetime('now', '-1 hour') THEN 1 ELSE request_count + 1 END,
      window_started_at = CASE WHEN window_started_at <= datetime('now', '-1 hour') THEN datetime('now') ELSE window_started_at END`)
    .bind(key).run();
  const row = await env.DB.prepare("SELECT request_count FROM donation_rate_limits WHERE ip_hash = ?").bind(key).first<{request_count:number}>();
  return Number(row?.request_count || 0) <= 5;
}
async function paystackVerify(reference: string, env: Env): Promise<any | null> {
  const response = await fetch(`${PAYSTACK_API}/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`, Accept: "application/json" },
  });
  if (!response.ok) return null;
  const payload = await response.json() as any;
  return payload?.status === true ? payload.data : null;
}
async function markDonationVerified(reference: string, transaction: any, env: Env): Promise<boolean> {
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
  if (!await rateLimitDonation(request, env)) return error("Too many donation attempts. Please try again later.", 429);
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
async function paystackWebhook(request: Request, env: Env): Promise<Response> {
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return json({ status: "ok", service: "moviefinder-api" });
    const rateBucket = url.pathname === "/api/v1/catalog/search" || url.pathname === "/api/v1/movies/search" ? "catalog"
      : url.pathname === "/api/v1/download-candidates" ? "downloads"
      : url.pathname === "/api/v1/analytics/events" ? "analytics"
      : url.pathname === "/api/v1/sponsors/active" ? "sponsors"
      : url.pathname === "/api/v1/donations/initialize" ? "donations"
      : url.pathname === "/api/v1/donations/verify" ? "donationVerify"
      : url.pathname.startsWith("/api/v1/admin/") ? "admin" : null;
    if (rateBucket) {
      const limited = await enforceApiLimit(request, env, rateBucket);
      if (limited) return limited;
    }
    if (url.pathname === "/api/v1/catalog/search" && request.method === "GET") return searchOpenCatalog(url).catch(() => error("Search provider is temporarily unavailable. Please try again.", 502));
    if (url.pathname === "/api/v1/movies/search" && request.method === "GET") return searchMovies(url, env);
    if (url.pathname === "/api/v1/download-candidates" && request.method === "GET") return searchDownloadCandidates(url);
    if (url.pathname === "/api/v1/analytics/events" && request.method === "POST") return analytics(request, env);
    if (url.pathname === "/api/v1/donations/initialize" && request.method === "POST") return initializeDonation(request, env);
    if (url.pathname === "/api/v1/donations/verify" && request.method === "POST") return verifyDonation(request, env);
    if (url.pathname === "/api/v1/payments/paystack/webhook" && request.method === "POST") return paystackWebhook(request, env);
    if (url.pathname === "/api/v1/sponsors/active" && request.method === "GET") return activeSponsors(env);
    if (url.pathname === "/api/v1/admin/sponsors" && ["GET","POST","DELETE"].includes(request.method)) {
      if (!env.ADMIN_API_TOKEN) return error("Admin access is not configured.", 503);
      if (!authorized(request, env)) return error("Invalid admin token.", 401);
      return sponsorPlacements(request, env);
    }
    if (url.pathname === "/api/v1/admin/security" && request.method === "GET") {
      if (!env.ADMIN_API_TOKEN) return error("Admin access is not configured.", 503);
      if (!authorized(request, env)) return error("Invalid admin token.", 401);
      return adminSecurity(env);
    }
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
