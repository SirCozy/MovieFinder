import test from "node:test";
import assert from "node:assert/strict";
import { evaluateTerritoryEligibility } from "./rights-eligibility.ts";
import { classifyCreativeCommonsUrl, evaluateCreativeCommonsEvidence, inspectDerivativeOrRemaster } from "./file-rights.ts";
import worker, {
  safeEqual,
  safeVideoFiles,
  archiveDownloadUrl,
  normalizeTitle,
  isExactTitleMatch,
  mapCinemetaMeta,
  isAllowedArtworkUrl,
  isLicenseCandidateForTest,
  evaluateRights,
  verifyRegistryFileIdentity,
  rankCatalogResults,
  markDonationVerified,
} from "./index.ts";

class FakeD1 {
  constructor({ donation = null } = {}) {
    this.donation = donation;
    this.rateCounts = new Map();
    this.securityEvents = [];
    this.writes = [];
    this.feedback = [];
    this.usageEvents = [];
    this.filteredEvents = [];
    this.traffic = [];
    this.dailyReports = [];
    this.reportQueryBindings = [];
  }
  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async run() {
        if (sql.includes("INSERT INTO daily_reports") && !db.dailyReports.some(row => row.values[0] === values[0])) { db.dailyReports.push({ sql, values }); }
        if (sql.includes("INSERT INTO api_rate_limits")) {
          const key = values[0];
          db.rateCounts.set(key, (db.rateCounts.get(key) || 0) + 1);
        } else if (sql.includes("INSERT INTO security_events")) {
          db.securityEvents.push(values);
        } else if (sql.includes("INSERT INTO beta_feedback")) {
          db.feedback.push(values);
        } else if (sql.includes("INSERT INTO usage_events")) {
          db.usageEvents.push(values);
        } else if (sql.includes("INSERT INTO analytics_filtered_events")) {
          db.filteredEvents.push(values);
        } else if (sql.includes("INSERT INTO api_traffic_hourly")) {
          db.traffic.push(values);
        } else if (sql.includes("UPDATE donations")) {
          db.writes.push({ sql, values });
          if (db.donation && values.includes(db.donation.reference)) {
            if (sql.includes("payment_status='success'")) db.donation.payment_status = "success";
            if (sql.includes("payment_status='failed'")) db.donation.payment_status = "failed";
          }
        }
        return { success: true, meta: { changes: 1 } };
      },
      async first() {
        if (sql.includes("COUNT(*) AS total_events")) { db.reportQueryBindings.push({ sql, values }); return { total_events: 7, unique_sessions: 3 }; }
        if (sql.includes("AS not_blocked")) { db.reportQueryBindings.push({ sql, values }); return { total: 11, not_blocked: 10, rejected: 1 }; }
        if (sql.includes("AS blocks")) { db.reportQueryBindings.push({ sql, values }); return { blocks: 2, unique_clients: 1 }; }
        if (sql.includes("AS count FROM analytics_filtered_events")) { db.reportQueryBindings.push({ sql, values }); return { count: 4 }; }
        if (sql.includes("SELECT request_count FROM api_rate_limits")) {
          return { request_count: db.rateCounts.get(values[0]) || 0 };
        }
        if (sql.includes("FROM donations")) return db.donation;
        if (sql.includes("COUNT(*) AS blocked_requests")) return { blocked_requests: 0, unique_clients: 0 };
        return null;
      },
      async all() { if (sql.includes("GROUP BY event_name")) { db.reportQueryBindings.push({ sql, values }); return { results: [{ event_name: "page_view", count: 7 }] }; } return { results: [] }; },
    };
  }
}

function env(overrides = {}) {
  return { DB: new FakeD1(), ...overrides };
}


test("public feedback accepts valid reports and stores them privately", async () => {
  const db = new FakeD1();
  const response = await worker.fetch(
    new Request("https://example.test/api/v1/feedback", {
      method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.20" },
      body: JSON.stringify({ category: "bug", message: "The search results are not loading.", email: "tester@example.com" }),
    }),
    { DB: db, RATE_LIMIT_SALT: "test-only-salt" },
  );
  assert.equal(response.status, 201);
  assert.equal(db.feedback.length, 1);
  assert.deepEqual(db.feedback[0], ["bug", "The search results are not loading.", "tester@example.com"]);
  assert.equal(db.traffic.length, 1);
  assert.deepEqual(db.traffic[0], ["/api/v1/feedback", 1, 0]);
});

test("public feedback rejects invalid categories, short messages and malformed emails", async () => {
  for (const payload of [
    { category: "admin", message: "This is a sufficiently long message." },
    { category: "bug", message: "short" },
    { category: "idea", message: "This is a sufficiently long message.", email: "not-an-email" },
  ]) {
    const response = await worker.fetch(
      new Request("https://example.test/api/v1/feedback", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      }), env(),
    );
    assert.equal(response.status, 422);
  }
});

test("catalog search ranks title-prefix matches first and removes duplicate title/year entries", () => {
  const results = rankCatalogResults([
    { id: 1, title: "Fright Night of the Living Dead", release_date: "1986-01-01" },
    { id: 2, title: "Night of the Living Dead", release_date: "1968-10-01" },
    { id: 3, title: "Night of the Living Dead", release_date: "1990-10-19" },
    { id: 4, title: "Night of the Living Dead", release_date: "1968-10-01" },
    { id: 5, title: "Night of the Living Deb", release_date: "2015-01-01" },
  ], "Night of the living de");
  assert.deepEqual(results.map(item => item.id), [2, 3, 5, 1]);
});

test("Cinemeta metadata mapping keeps IMDb identity, artwork and title-specific details", () => {
  const result = mapCinemetaMeta({
    id: "tt0133093",
    name: "The Matrix",
    releaseInfo: "1999",
    poster: "https://images.example.test/matrix.jpg",
    description: "A computer hacker learns the truth.",
    genres: ["Action", "Sci-Fi"],
    imdbRating: "8.7",
    runtime: "136 min",
    director: ["Lana Wachowski", "Lilly Wachowski"],
    cast: ["Keanu Reeves", "Laurence Fishburne"],
  }, "movie");
  assert.equal(result.title, "The Matrix");
  assert.equal(result.imdb_id, "tt0133093");
  assert.equal(result.release_date, "1999-01-01");
  assert.equal(result.imdb_rating, "8.7");
  assert.equal(result.runtime, "136 min");
  assert.equal(result.cast[0], "Keanu Reeves");
  const posterFallback = mapCinemetaMeta({ id: "tt0133093", name: "The Matrix" }, "movie");
  assert.equal(posterFallback.poster_url, "https://images.metahub.space/poster/medium/tt0133093/img");
  assert.equal(mapCinemetaMeta({ id: "not-an-imdb-id", name: "Bad result" }, "movie"), null);
});

test("artwork proxy accepts only known HTTPS image hosts", () => {
  assert.equal(isAllowedArtworkUrl("https://images.metahub.space/poster/medium/tt0133093/img"), true);
  assert.equal(isAllowedArtworkUrl("https://upload.wikimedia.org/wikipedia/en/a/a9/Example.jpg"), true);
  assert.equal(isAllowedArtworkUrl("https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.jpg"), true);
  assert.equal(isAllowedArtworkUrl("http://images.metahub.space/poster.jpg"), false);
  assert.equal(isAllowedArtworkUrl("https://evil.example/poster.jpg"), false);
  assert.equal(isAllowedArtworkUrl("https://images.metahub.space.evil.example/poster.jpg"), false);
  assert.equal(isAllowedArtworkUrl("https://user:pass@images.metahub.space/poster.jpg"), false);
});

test("catalog uses TMDB for both movie and TV search when the secret is configured", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    requests.push({ url, authorization: new Headers(init.headers).get("Authorization"), signal: init.signal });
    const tv = url.pathname.endsWith("/search/tv");
    return new Response(JSON.stringify({
      page: 1,
      total_results: 1,
      total_pages: 1,
      results: [tv
        ? { id: 1396, name: "Breaking Bad", first_air_date: "2008-01-20", poster_path: "/ggFHVNu6YYI5L9pCfOacjizRGt.jpg", vote_average: 8.9, overview: "A chemistry teacher turns to crime." }
        : { id: 603, title: "The Matrix", release_date: "1999-03-31", poster_path: "/f89.jpg", vote_average: 8.7, overview: "A computer hacker learns the truth." }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    for (const [type, expectedTitle, path] of [
      ["movie", "The Matrix", "/3/search/movie"],
      ["tv", "Breaking Bad", "/3/search/tv"],
    ]) {
      const response = await worker.fetch(
        new Request(`https://example.test/api/v1/catalog/search?query=sample&type=${type}`),
        env({ TMDB_API_KEY: "test-bearer-token" }),
      );
      const payload = await response.json();
      assert.equal(response.status, 200);
      assert.equal(payload.provider, "tmdb");
      assert.equal(payload.media_type, type);
      assert.equal(payload.results[0].title, expectedTitle);
      assert.equal(payload.results[0].source, "tmdb");
      assert.ok(payload.results[0].poster_url.startsWith("https://image.tmdb.org/t/p/w500/"));
      const request = requests.find(item => item.url.pathname === path && item.authorization === "Bearer test-bearer-token");
      assert.ok(request);
      assert.ok(request.signal instanceof AbortSignal, "TMDB requests must have an explicit timeout signal");
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("TMDB catalog splits a trailing release year from the movie query", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl;
  globalThis.fetch = async input => {
    requestedUrl = new URL(String(input));
    return new Response(JSON.stringify({ page: 1, total_results: 0, total_pages: 1, results: [] }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const response = await worker.fetch(
      new Request("https://example.test/api/v1/catalog/search?query=Night%20of%20the%20Living%20Dead%201968&type=movie"),
      env({ TMDB_API_KEY: "test-bearer-token" }),
    );
    assert.equal(response.status, 200);
    assert.equal(requestedUrl.searchParams.get("query"), "Night of the Living Dead");
    assert.equal(requestedUrl.searchParams.get("year"), "1968");
  } finally { globalThis.fetch = originalFetch; }
});

test("catalog returns Cinemeta results without calling slower fallback providers", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ metas: [{ id: "tt0133093", name: "The Matrix", releaseInfo: "1999", poster: "https://images.metahub.space/poster/medium/tt0133093/img", description: "A computer hacker learns the truth.", imdbRating: "8.7" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/api/v1/catalog/search?query=The%20Matrix&type=movie"), env());
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.provider, "cinemeta");
    assert.equal(payload.results[0].title, "The Matrix");
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("constant-time token comparison accepts only exact matches", () => {
  assert.equal(safeEqual("secret-token", "secret-token"), true);
  assert.equal(safeEqual("secret-token", "secret-tokeN"), false);
  assert.equal(safeEqual("secret-token", "short"), false);
});

test("admin access fails closed when GitHub OAuth is not configured", async () => {
  const runtime = env({ ADMIN_API_TOKEN: "old-token" });
  const status = await worker.fetch(new Request("https://example.test/api/v1/admin/auth/status"), runtime);
  assert.deepEqual(await status.json(), { mode: "unconfigured", authenticated: false });
  const response = await worker.fetch(
    new Request("https://example.test/api/v1/admin/security", {
      headers: { "X-Admin-Token": "old-token" },
    }),
    runtime,
  );
  assert.equal(response.status, 503);
});

test("GitHub OAuth mode disables the legacy admin token", async () => {
  const runtime = env({
    GITHUB_OAUTH_CLIENT_ID: "github-client-id",
    GITHUB_OAUTH_CLIENT_SECRET: "github-client-secret",
    ADMIN_GITHUB_USERNAME: "sircozy",
  });
  const response = await worker.fetch(
    new Request("https://example.test/api/v1/admin/security", {
      headers: { "X-Admin-Token": "old-token" },
    }),
    runtime,
  );
  assert.equal(response.status, 401);
  const status = await worker.fetch(new Request("https://example.test/api/v1/admin/auth/status"), runtime);
  assert.deepEqual(await status.json(), { mode: "github", authenticated: false, username: null });
});

test("Internet Archive candidates must have an exact normalized title match", () => {
  assert.equal(normalizeTitle("Avengers: Doomsday"), "avengers doomsday");
  assert.equal(isExactTitleMatch("Avengers: Doomsday", "Avengers: Doomsday"), true);
  assert.equal(isExactTitleMatch("Avengers: Doomsday", "Renfield Will Return in Avengers Doomsday"), false);
  assert.equal(isExactTitleMatch("Doomsday", "Doomsday (2008)"), false);
});

test("title matching supports release-year disambiguation without fuzzy false positives", () => {
  assert.equal(isExactTitleMatch("Doomsday", "Doomsday (2008)", "2008"), true);
  assert.equal(isExactTitleMatch("Doomsday", "Doomsday (2008)", "2018"), false);
  assert.equal(isExactTitleMatch("Doomsday", "Doomsday Returns (2008)", "2008"), false);
});

test("exact title matches still respect a supplied release year", () => {
  assert.equal(isExactTitleMatch("Night of the Living Dead", "Night of the Living Dead", "1968", "2017"), false);
  assert.equal(isExactTitleMatch("Night of the Living Dead", "Night of the Living Dead", "1968", "1968"), true);
  assert.equal(isExactTitleMatch("Night of the Living Dead", "Night of the Living Dead", "1968", ""), true);
});

test("Public Domain Mark metadata alone is not treated as a license marker", () => {
  assert.equal(isLicenseCandidateForTest("https://creativecommons.org/publicdomain/mark/1.0/"), false);
  assert.equal(isLicenseCandidateForTest("https://creativecommons.org/publicdomain/zero/1.0/"), true);
});

test("private Internet Archive files are never exposed, including boolean private flags", () => {
  const files = safeVideoFiles([
    { name: "public.mp4", format: "MPEG4", size: "1000" },
    { name: "private-string.mp4", format: "MPEG4", private: "true" },
    { name: "private-boolean.mp4", format: "MPEG4", private: true },
    { name: "__ia_thumb.jpg", format: "JPEG" },
  ]);
  assert.deepEqual(files.map(file => file.name), ["public.mp4"]);
});

test("rights review cannot approve without all required evidence", () => {
  const result = evaluateRights({ reviewer: "reviewer" });
  assert.equal(result.availability_status, "no_verified_free_source");
  assert.equal(result.license_review_status, "candidate_requires_human_review");
  assert.ok(result.missing_evidence.length > 0);
});

test("admin API fails closed without GitHub OAuth and returns defensive headers", async () => {
  const response = await worker.fetch(
    new Request("https://example.test/api/v1/admin/security", { headers: { "X-Admin-Token": "wrong" } }),
    env({ ADMIN_API_TOKEN: "right" }),
  );
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("X-Frame-Options"), "DENY");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("rate limiter blocks excess catalogue requests and records a security event", async () => {
  const db = new FakeD1();
  const runtime = { DB: db, RATE_LIMIT_SALT: "test-only-salt" };
  let last;
  for (let i = 0; i < 31; i++) {
    last = await worker.fetch(
      new Request("https://example.test/api/v1/catalog/search?query=matrix", {
        headers: { "CF-Connecting-IP": "192.0.2.10" },
      }),
      runtime,
    );
  }
  assert.equal(last.status, 429);
  assert.equal(last.headers.get("Retry-After"), "60");
  assert.equal(db.securityEvents.length, 1);
});

test("analytics rejects unapproved event names before writing", async () => {
  const db = new FakeD1();
  const response = await worker.fetch(
    new Request("https://example.test/api/v1/analytics/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_name: "admin_escalation", anonymous_session_id: "550e8400-e29b-41d4-a716-446655440000" }),
    }),
    { DB: db },
  );
  assert.equal(response.status, 422);
  assert.equal(db.writes.length, 0);
});

test("analytics rejects non-UUID session identifiers", async () => {
  const db = new FakeD1();
  const response = await worker.fetch(new Request("https://example.test/api/v1/analytics/events", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event_name: "page_view", anonymous_session_id: "session-1" }),
  }), { DB: db });
  assert.equal(response.status, 422);
});

test("analytics filters known link-preview bots without counting them as sessions", async () => {
  const db = new FakeD1();
  const response = await worker.fetch(new Request("https://example.test/api/v1/analytics/events", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "WhatsApp/2.24 LinkPreview" },
    body: JSON.stringify({ event_name: "page_view", anonymous_session_id: "550e8400-e29b-41d4-a716-446655440000" }),
  }), { DB: db });
  assert.equal(response.status, 202);
  assert.equal((await response.json()).status, "ignored");
  assert.equal(db.usageEvents.length, 0);
  assert.equal(db.filteredEvents.length, 1);
});

test("payment verification rejects mismatched amount and does not mark donation successful", async () => {
  const reference = "mf_0123456789abcdef0123456789abcdef";
  const db = new FakeD1({ donation: { reference, amount_minor: 50000, currency: "NGN", payment_status: "pending" } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    status: true,
    data: { status: "success", amount: 100, currency: "NGN", reference, id: 77 },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    const response = await worker.fetch(
      new Request("https://example.test/api/v1/donations/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reference, status: "success", amount: 500 }),
      }),
      { DB: db, PAYSTACK_SECRET_KEY: "test-secret" },
    );
    assert.equal(response.status, 409);
    assert.notEqual(db.donation.payment_status, "success");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("payment state cannot be upgraded from a failed donation", async () => {
  const reference = "mf_abcdef0123456789abcdef0123456789";
  const db = new FakeD1({ donation: { reference, amount_minor: 50000, currency: "NGN", payment_status: "failed" } });
  const result = await markDonationVerified(reference, {
    status: "success", amount: 50000, currency: "NGN", reference, id: 88,
  }, { DB: db });
  assert.equal(result, false);
  assert.equal(db.writes.length, 0);
});

test("payment verification is idempotent after a confirmed success", async () => {
  const reference = "mf_abcdef0123456789abcdef0123456789";
  const db = new FakeD1({ donation: { reference, amount_minor: 50000, currency: "NGN", payment_status: "success" } });
  const result = await markDonationVerified(reference, {
    status: "success", amount: 50000, currency: "NGN", reference, id: 88,
  }, { DB: db });
  assert.equal(result, true);
  assert.equal(db.writes.length, 0);
});


test("video file filtering accepts Wikimedia Commons WebM and Ogg video files", () => {
  const files = safeVideoFiles([
    { name: "public-domain-feature.webm", format: "webm", size: "1200000" },
    { name: "public-domain-short.ogv", format: "ogg video", size: "400000" },
    { name: "not-a-video.jpg", format: "JPEG", size: "1000" },
    { name: "unsupported.mp4", format: "unknown", size: "1000" },
  ]);
  assert.deepEqual(files.map(file => file.name), [
    "public-domain-feature.webm",
    "public-domain-short.ogv",
  ]);
});


test("Library of Congress film API returns candidates and sends identifiable JSON request headers", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "archive.org") return new Response(JSON.stringify({ response: { docs: [] } }), { status: 200 });
    if (url.hostname === "commons.wikimedia.org") return new Response(JSON.stringify({ query: { pages: [] } }), { status: 200 });
    if (url.hostname === "www.loc.gov") {
      assert.equal(url.pathname, "/search/");
      assert.equal(url.searchParams.get("fo"), "json");
      assert.equal(url.searchParams.get("at"), "results");
      const headers = new Headers(init.headers);
      assert.ok((headers.get("User-Agent") || "").startsWith("MovieFinder/1.0"));
      assert.equal(headers.get("Accept"), "application/json");
      return new Response(JSON.stringify({ results: [{
        id: "https://www.loc.gov/item/2017600001/",
        title: "The Test Film",
        date: "1940",
        rights: "Rights advisory: no known restrictions.",
      }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected provider URL: " + url.href);
  };
  try {
    const response = await worker.fetch(
      new Request("https://example.test/api/v1/download-candidates?query=The%20Test%20Film&year=1940"),
      env(),
    );
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.provider_status.library_of_congress, "connected");
    assert.equal(payload.provider_errors.library_of_congress, null);
    const candidate = payload.results.find(item => item.source === "library_of_congress");
    assert.ok(candidate);
    assert.equal(candidate.year, "1940");
    assert.equal(candidate.files.length, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("Wikimedia Commons returns exact-year video candidates without granting unreviewed downloads", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "archive.org") return new Response(JSON.stringify({ response: { docs: [] } }), { status: 200 });
    if (url.hostname === "www.loc.gov") return new Response(JSON.stringify({ results: [] }), { status: 200 });
    if (url.hostname === "commons.wikimedia.org") return new Response(JSON.stringify({
      query: { pages: [{
        pageid: 12345,
        title: "File:Big Buck Bunny (2008).webm",
        imageinfo: [{
          url: "https://upload.wikimedia.org/wikipedia/commons/example.webm",
          size: 1200000,
          mime: "video/webm",
          extmetadata: {
            LicenseShortName: { value: "CC BY 3.0" },
            LicenseUrl: { value: "https://creativecommons.org/licenses/by/3.0/" },
            UsageTerms: { value: "Creative Commons Attribution 3.0" },
          },
        }],
      }] },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
    throw new Error("Unexpected provider URL: " + url.href);
  };
  try {
    const response = await worker.fetch(
      new Request("https://example.test/api/v1/download-candidates?query=Big%20Buck%20Bunny&year=2008"),
      env(),
    );
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.ok(payload.providers.includes("wikimedia_commons"));
    const candidate = payload.results.find(item => item.source === "wikimedia_commons");
    assert.ok(candidate);
    assert.equal(candidate.title, "Big Buck Bunny (2008)");
    assert.equal(candidate.year, "2008");
    assert.equal(candidate.files.length, 1);
    assert.equal(candidate.files[0].format, "webm");
    assert.equal(candidate.files[0].size_bytes, 1200000);
    assert.equal(candidate.files[0].download_url, null);
    assert.equal(candidate.license_review_status, "candidate_requires_human_review");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("subtitle search fails clearly without an API key and maps OpenSubtitles results safely", async () => {
  const missing = await worker.fetch(
    new Request("https://example.test/api/v1/subtitles/search?query=The%20Matrix&year=1999&language=en"),
    env(),
  );
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).status, "not_configured");

  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  let apiKey = "";
  globalThis.fetch = async (input, init) => {
    requestedUrl = String(input);
    apiKey = new Headers(init?.headers).get("Api-Key") || "";
    return new Response(JSON.stringify({
      total_count: 1,
      data: [{
        id: "sub-1",
        attributes: {
          subtitle_id: "sub-1",
          language: "en",
          release: "The.Matrix.1999.1080p",
          moviehash_match: true,
          download_count: 120,
          files: [{ file_id: 123456, file_name: "matrix.srt" }],
        },
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await worker.fetch(
      new Request("https://example.test/api/v1/subtitles/search?query=The%20Matrix&year=1999&language=en"),
      env({ OPENSUBTITLES_API_KEY: "test-api-key" }),
    );
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(apiKey, "test-api-key");
    assert.match(requestedUrl, /languages=en/);
    assert.equal(payload.results[0].moviehash_match, true);
    assert.equal(payload.results[0].file_id, "123456");
    assert.equal(payload.results[0].source_page, "https://www.opensubtitles.com/en/subtitles/sub-1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("subtitle download accepts only trusted OpenSubtitles download URLs", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    link: "https://dl.opensubtitles.com/download/example",
    file_name: "movie.en.srt",
    remaining: 4,
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    const response = await worker.fetch(
      new Request("https://example.test/api/v1/subtitles/download", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file_id: "123456" }),
      }),
      env({ OPENSUBTITLES_API_KEY: "test-api-key" }),
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).file_name, "movie.en.srt");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("daily report cron snapshots the previous UTC day using closed UTC boundaries", async () => {
  const db = new FakeD1();
  const runtime = { DB: db };
  await worker.scheduled({ cron: "15 0 * * *", scheduledTime: Date.parse("2026-12-21T00:15:00.000Z") }, runtime, {});
  assert.equal(db.dailyReports.length, 1);
  assert.equal(db.dailyReports[0].values[0], "2026-12-20");
  assert.equal(db.dailyReports[0].values[1], 7);
  assert.ok(db.reportQueryBindings.length >= 5);
  for (const query of db.reportQueryBindings) {
    assert.deepEqual(query.values, ["2026-12-20 00:00:00", "2026-12-21 00:00:00"]);
    assert.match(query.sql, />= \? AND .*< \?/);
  }
  assert.match(db.dailyReports[0].sql, /ON CONFLICT\(report_date\) DO NOTHING/);
});

test("daily report cron ignores unrelated schedules", async () => {
  const db = new FakeD1();
  await worker.scheduled({ cron: "0 * * * *", scheduledTime: Date.parse("2026-12-21T00:00:00.000Z") }, { DB: db }, {});
  assert.equal(db.dailyReports.length, 0);
});

test("Archive direct-download URLs encode exact filenames and reject unsafe paths", () => {
  assert.equal(archiveDownloadUrl("public-domain-film", "Season 1/Episode #1.mp4"),
    "https://archive.org/download/public-domain-film/Season%201/Episode%20%231.mp4");
  assert.equal(archiveDownloadUrl("../other-item", "film.mp4"), null);
  assert.equal(archiveDownloadUrl("public-domain-film", "../private.mp4"), null);
  assert.equal(archiveDownloadUrl("public-domain-film", "folder\\\\private.mp4"), null);
});

test("direct download endpoint redirects only approved D1 files and increments its counter", async () => {
  let downloadCount = 0;
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() {
          if (sql.includes("SELECT request_count FROM api_rate_limits")) return { request_count: 1 };
          if (sql.includes("SELECT f.id, f.filename, r.identifier")) return { id: 7, filename: "feature-film.mp4", identifier: "public-domain-film" };
          return null;
        },
        async run() {
          if (sql.includes("UPDATE approved_media_files")) downloadCount++;
          return { success: true, meta: { changes: 1 } };
        },
      };
    },
  };
  const response = await worker.fetch(new Request("https://example.test/api/v1/download/7"), { DB: db });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("Location"), "https://archive.org/download/public-domain-film/feature-film.mp4");
  assert.equal(downloadCount, 1);
});

test("direct download endpoint does not redirect an unapproved or missing file", async () => {
  let downloadCount = 0;
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() {
          if (sql.includes("SELECT request_count FROM api_rate_limits")) return { request_count: 1 };
          return null;
        },
        async run() {
          if (sql.includes("UPDATE approved_media_files")) downloadCount++;
          return { success: true, meta: { changes: 1 } };
        },
      };
    },
  };
  const response = await worker.fetch(new Request("https://example.test/api/v1/download/999"), { DB: db });
  assert.equal(response.status, 404);
  assert.equal(downloadCount, 0);
});


test("Archive candidates survive a missing approved-file table and expose partial failures", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "archive.org" && url.pathname === "/advancedsearch.php") {
      return new Response(JSON.stringify({ response: { docs: [{
        identifier: "night-of-the-living-dead-1968-english",
        title: "Night of the Living Dead",
        year: "1968",
        mediatype: "movies",
        runtime: "96 min",
        collection: ["publicdomainmovies"],
        rights: "Public Domain",
      }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.hostname === "archive.org" && url.pathname.startsWith("/metadata/")) {
      return new Response(JSON.stringify({ metadata: { title: "Night of the Living Dead", year: "1968", mediatype: "movies", rights: "Public Domain", runtime: "96 min" }, files: [
        { name: "night-of-the-living-dead.mp4", format: "MPEG4", size: "1000000" },
      ] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.hostname === "www.loc.gov" || url.hostname === "commons.wikimedia.org") throw new Error("provider unavailable");
    throw new Error("Unexpected provider URL: " + url.href);
  };
  const base = new FakeD1();
  const db = {
    prepare(sql) {
      if (sql.includes("approved_media_files")) {
        return { bind() { return this; }, async all() { throw new Error("no such table: approved_media_files"); } };
      }
      return base.prepare(sql);
    },
  };
  try {
    const response = await worker.fetch(
      new Request("https://example.test/api/v1/download-candidates?query=Night%20of%20the%20Living%20Dead&year=1968&type=movie"),
      { DB: db },
    );
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.provider_status.internet_archive, "partial");
    assert.match(payload.provider_errors.internet_archive, /approved-file database/i);
    const candidate = payload.results.find(item => item.identifier === "night-of-the-living-dead-1968-english");
    assert.ok(candidate, "Archive candidate should remain visible when the D1 approval table is unavailable");
    assert.equal(candidate.files.length, 1);
    assert.equal(candidate.files[0].download_url, null, "D1 lookup failure must never grant a download");
    assert.equal(candidate.rejection_reason, "approved_file_lookup_unavailable");
    assert.equal(payload.provider_status.library_of_congress, "unavailable");
    assert.equal(payload.provider_status.wikimedia_commons, "unavailable");
  } finally { globalThis.fetch = originalFetch; }
});

test("Archive metadata failures are visible as partial results instead of a false empty search", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "archive.org" && url.pathname === "/advancedsearch.php") {
      return new Response(JSON.stringify({ response: { docs: [{
        identifier: "night-of-the-living-dead-1968-english",
        title: "Night of the Living Dead",
        year: "1968",
      }] } }), { status: 200 });
    }
    if (url.hostname === "archive.org" && url.pathname.startsWith("/metadata/")) {
      assert.ok(init.signal instanceof AbortSignal, "each Archive metadata request must have its own timeout signal");
      throw new Error("upstream timeout");
    }
    if (url.hostname === "www.loc.gov" || url.hostname === "commons.wikimedia.org") throw new Error("provider unavailable");
    throw new Error("Unexpected provider URL: " + url.href);
  };
  try {
    const response = await worker.fetch(
      new Request("https://example.test/api/v1/download-candidates?query=Night%20of%20the%20Living%20Dead&year=1968&type=movie"),
      env(),
    );
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.provider_status.internet_archive, "partial");
    assert.match(payload.provider_errors.internet_archive, /metadata timed out or failed/i);
    const candidate = payload.results.find(item => item.identifier === "night-of-the-living-dead-1968-english");
    assert.ok(candidate);
    assert.equal(candidate.metadata_error, "metadata_timeout_or_network_error");
    assert.equal(candidate.files.length, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("public-domain registry file verifier accepts Archive short filenames when record identity matches", () => {
  const valid = verifyRegistryFileIdentity({
    title: "Night of the Living Dead", year: "1968",
    candidate_title: "Night of the Living Dead", candidate_year: "1968",
    filename: "notld.ogv",
    size_bytes: 419 * 1024 * 1024, runtime_seconds: 96 * 60,
  });
  assert.deepEqual(valid, { approved: true, reason_code: null });
});

test("public-domain registry file verifier rejects trailers, remakes and unrelated Archive records", () => {
  const base = { title: "Night of the Living Dead", year: "1968", candidate_title: "Night of the Living Dead", candidate_year: "1968", size_bytes: 850 * 1024 * 1024, runtime_seconds: 96 * 60 };
  assert.equal(verifyRegistryFileIdentity({ ...base, filename: "Night of the Living Dead 1968 Trailer.mp4" }).reason_code, "trailer_or_clip");
  assert.equal(verifyRegistryFileIdentity({ ...base, candidate_title: "Night of the Living Dead", candidate_year: "1990", filename: "notld-remake.mp4" }).reason_code, "title_year_mismatch");
  assert.equal(verifyRegistryFileIdentity({ ...base, candidate_title: "Unrelated Movie", filename: "notld.mp4" }).reason_code, "title_year_mismatch");
});

test("public-domain registry file verifier rejects undersized, unsupported and unverified files", () => {
  const base = { title: "Night of the Living Dead", year: "1968", candidate_title: "Night of the Living Dead", candidate_year: "1968", filename: "notld.mp4", runtime_seconds: 96 * 60 };
  assert.equal(verifyRegistryFileIdentity({ ...base, size_bytes: 2 * 1024 * 1024 }).reason_code, "size_below_threshold");
  assert.equal(verifyRegistryFileIdentity({ ...base, filename: "notld.exe", size_bytes: 850 * 1024 * 1024 }).reason_code, "unsupported_container");
  assert.equal(verifyRegistryFileIdentity({ ...base, size_bytes: 850 * 1024 * 1024, runtime_seconds: 30 }).reason_code, "identity_unverified");
});


test("Nigeria audiovisual rule uses 50 years after the end of the authorized-publication year", () => {
  const rule = { territory: "NG", work_category: "audiovisual", term_years: 50, counting_basis: "authorized_publication_or_creation_if_unpublished", legal_basis: "Copyright Act 2022 s19(1)(c)", source_url: "https://www.copyright.gov.ng/CopyrightAct/CopyrightAct2023FinalPublication1.pdf" };
  const common = { territory: "NG", workCategory: "audiovisual", currentYear: 2026, rule, originalWorkVerified: true, publicationAuthorized: true };
  assert.equal(evaluateTerritoryEligibility({ ...common, firstAuthorizedPublicationYear: 1975 }).status, "eligible_candidate");
  assert.equal(evaluateTerritoryEligibility({ ...common, firstAuthorizedPublicationYear: 1976 }).status, "protected_term");
  assert.equal(evaluateTerritoryEligibility({ ...common, firstAuthorizedPublicationYear: 1975 }).latest_eligible_year, 1975);
});

test("Nigeria rule requires evidence of authorized publication or unpublished creation", () => {
  const rule = { territory: "NG", work_category: "audiovisual", term_years: 50, counting_basis: "authorized_publication_or_creation_if_unpublished", legal_basis: "Copyright Act 2022 s19(1)(c)", source_url: "https://www.copyright.gov.ng/CopyrightAct/CopyrightAct2023FinalPublication1.pdf" };
  const base = { territory: "NG", workCategory: "audiovisual", currentYear: 2026, rule, originalWorkVerified: true };
  assert.equal(evaluateTerritoryEligibility({ ...base, candidateReleaseYear: 1968 }).status, "evidence_required");
  assert.equal(evaluateTerritoryEligibility({ ...base, notMadePublicWithinTerm: true, creationYear: 1975 }).status, "eligible_candidate");
  assert.equal(evaluateTerritoryEligibility({ ...base, firstAuthorizedPublicationYear: 1975, publicationAuthorized: false }).status, "evidence_required");
  assert.equal(evaluateTerritoryEligibility({ ...base, firstAuthorizedPublicationYear: 1975, publicationAuthorized: true, originalWorkVerified: false }).reason_code, "original_work_not_verified");
});

test("territory eligibility is unsupported outside a configured territory and never grants a file", () => {
  const rule = { territory: "NG", work_category: "audiovisual", term_years: 50, counting_basis: "authorized_publication_or_creation_if_unpublished", legal_basis: "Copyright Act 2022 s19(1)(c)", source_url: "https://www.copyright.gov.ng/CopyrightAct/CopyrightAct2023FinalPublication1.pdf" };
  const result = evaluateTerritoryEligibility({ territory: "US", workCategory: "audiovisual", currentYear: 2026, rule, originalWorkVerified: true, neverPublished: true, creationYear: 1900 });
  assert.equal(result.status, "unsupported_rule");
  assert.equal("download_url" in result, false);
  assert.equal("approved" in result, false);
});


test("Nigeria territory eligibility is surfaced as a screening hint and never approves an Archive file", async () => {
  const originalFetch = globalThis.fetch;
  const writes = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "archive.org" && url.pathname === "/advancedsearch.php") {
      return new Response(JSON.stringify({ response: { docs: [{
        identifier: "old-film-ng-eligibility-test",
        title: "Old Film",
        year: "1968",
        mediatype: "movies",
        runtime: "90 min",
        collection: ["feature_films"],
      }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.hostname === "archive.org" && url.pathname.startsWith("/metadata/")) {
      return new Response(JSON.stringify({ metadata: { title: "Old Film", year: "1968", mediatype: "movies", runtime: "90 min" }, files: [
        { name: "old-film.mp4", format: "MPEG4", size: "850000000" },
      ] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected provider URL: " + url.href);
  };
  const db = {
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async first() {
          if (sql.includes("SELECT request_count FROM api_rate_limits")) return { request_count: 1 };
          if (sql.includes("FROM rights_registry")) return null;
          if (sql.includes("FROM rights_eligibility_rules")) return {
            territory: "NG", work_category: "audiovisual", term_years: 50,
            counting_basis: "authorized_publication_or_creation_if_unpublished",
            legal_basis: "Copyright Act 2022 s19(1)(c)",
            source_url: "https://www.copyright.gov.ng/CopyrightAct/CopyrightAct2023FinalPublication1.pdf",
          };
          return null;
        },
        async all() { return { results: [] }; },
        async run() { writes.push({ sql, values }); return { success: true, meta: { changes: 1 } }; },
      };
    },
  };
  try {
    const territoryRequest = new Request(
      "https://example.test/api/v1/download-candidates?query=Old%20Film&year=1968&type=movie&external_id=103",
      { headers: { "CF-Connecting-IP": "192.0.2.77" } },
    );
    Object.defineProperty(territoryRequest, "cf", { value: { country: "NG" } });
    const response = await worker.fetch(territoryRequest, { DB: db });
    const payload = await response.json();
    assert.equal(response.status, 200);
    const candidate = payload.results.find(item => item.identifier === "old-film-ng-eligibility-test");
    assert.ok(candidate);
    assert.equal(candidate.territory_eligibility.status, "evidence_required");
    assert.equal(candidate.territory_eligibility.candidate_year_screen, "at_or_before_cutoff");
    assert.equal(candidate.approved, false);
    assert.equal(candidate.files[0].download_url, null);
    assert.equal(writes.some(item => /INSERT INTO rights_reviews|INSERT INTO approved_media_files/i.test(item.sql)), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("missing or invalid Archive years never produce a positive cutoff hint", () => {
  const rule = { territory: "NG", work_category: "audiovisual", term_years: 50, counting_basis: "authorized_publication_or_creation_if_unpublished", legal_basis: "Copyright Act 2022 s19(1)(c)", source_url: "https://www.copyright.gov.ng/CopyrightAct/CopyrightAct2023FinalPublication1.pdf" };
  const base = { territory: "NG", workCategory: "audiovisual", currentYear: 2026, rule, originalWorkVerified: false };
  assert.equal(evaluateTerritoryEligibility({ ...base, candidateReleaseYear: null }).candidate_year_screen, "not_available");
  assert.equal(evaluateTerritoryEligibility({ ...base, candidateReleaseYear: "" }).candidate_year_screen, "not_available");
  assert.equal(evaluateTerritoryEligibility({ ...base, candidateReleaseYear: 0 }).candidate_year_screen, "not_available");
  assert.equal(evaluateTerritoryEligibility({ ...base, candidateReleaseYear: 2030 }).candidate_year_screen, "not_available");
});


test("only canonical CC0 1.0 and CC BY 4.0 URLs are accepted as supported licenses", () => {
  assert.equal(classifyCreativeCommonsUrl("https://creativecommons.org/publicdomain/zero/1.0/").kind, "cc0");
  assert.equal(classifyCreativeCommonsUrl("https://creativecommons.org/licenses/by/4.0/").kind, "cc_by_4_0");
  assert.equal(classifyCreativeCommonsUrl("https://creativecommons.org/licenses/by-nc/4.0/").kind, "unsupported");
  assert.equal(classifyCreativeCommonsUrl("https://creativecommons.org/publicdomain/mark/1.0/").kind, "public_domain_mark");
});

test("CC0 requires licensor authority and file-specific permission evidence", () => {
  const base = {
    license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
    licensor_name: "Example Rights Holder",
    licensor_authority_url: "https://studio.example/rights",
    licensor_authority_verified: true,
    rights_confirmed: true,
    license_applies_to_file: true,
  };
  assert.equal(evaluateCreativeCommonsEvidence(base).status, "verified_candidate");
  assert.equal(evaluateCreativeCommonsEvidence({ ...base, licensor_authority_verified: false }).status, "evidence_required");
});

test("CC BY 4.0 requires complete attribution metadata", () => {
  const base = {
    license_url: "https://creativecommons.org/licenses/by/4.0/",
    licensor_name: "Example Rights Holder",
    licensor_authority_url: "https://studio.example/rights",
    licensor_authority_verified: true,
    rights_confirmed: true,
    license_applies_to_file: true,
    creator: "Jane Creator",
    attribution_title: "Example Film",
    attribution_source_url: "https://archive.org/details/example-film",
    attribution_changes: "No changes made",
    attribution_reviewed: true,
  };
  const approved = evaluateCreativeCommonsEvidence(base);
  assert.equal(approved.status, "verified_candidate");
  assert.deepEqual(approved.attribution, {
    title: "Example Film", creator: "Jane Creator",
    source_url: "https://archive.org/details/example-film",
    license_url: "https://creativecommons.org/licenses/by/4.0/",
    changes: "No changes made",
  });
  assert.equal(evaluateCreativeCommonsEvidence({ ...base, creator: "" }).status, "evidence_required");
});

test("Public Domain Mark is only a supporting hint, never a license", () => {
  const result = evaluateCreativeCommonsEvidence({
    license_url: "https://creativecommons.org/publicdomain/mark/1.0/",
    rights_confirmed: true,
    license_applies_to_file: true,
  });
  assert.equal(result.status, "supporting_hint");
  assert.equal(result.license_type, "public_domain_mark");
  assert.ok(result.missing_evidence.includes("independent_public_domain_or_rightsholder_basis"));
});

test("derivative and remaster screening flags altered copies but leaves clean originals alone", () => {
  assert.equal(inspectDerivativeOrRemaster({ filename: "film-4k-remastered.mp4" }).reason_code, "derivative_or_remaster");
  assert.equal(inspectDerivativeOrRemaster({ filename: "film-dubbed.mp4" }).reason_code, "derivative_or_remaster");
  assert.equal(inspectDerivativeOrRemaster({ filename: "film-trailer.mp4" }).reason_code, "trailer_or_clip");
  assert.equal(inspectDerivativeOrRemaster({ filename: "film-original.mp4", title: "Example Film" }).flagged, false);
});

test("rights approval requires identity evidence and authentic CC license attribution", () => {
  const common = {
    title: "Example Film",
    reviewer: "reviewer",
    rights_authority_evidence: "Rights-holder confirmation on the official studio page.",
    file_inspection_note: "Inspected the complete original file.",
    identity_confirmed: true,
    identity_evidence_url: "https://catalog.example/works/example-film",
    reviewed_at: "2026-12-21T12:00:00.000Z",
    rights_confirmed: true,
    license_applies_to_file: true,
    attribution_reviewed: true,
  };
  const ccBy = {
    ...common,
    rights_basis: "cc_by_4_0",
    license_url: "https://creativecommons.org/licenses/by/4.0/",
    licensor_name: "Example Rights Holder",
    licensor_authority_url: "https://studio.example/rights",
    licensor_authority_verified: true,
    creator: "Jane Creator",
    attribution_title: "Example Film",
    attribution_source_url: "https://archive.org/details/example-film",
    attribution_changes: "No changes made",
  };
  assert.equal(evaluateRights(ccBy).availability_status, "free_verified");
  assert.equal(evaluateRights({ ...ccBy, creator: "" }).availability_status, "no_verified_free_source");
  assert.equal(evaluateRights({ ...common, rights_basis: "pdm_supporting", license_url: "https://creativecommons.org/publicdomain/mark/1.0/" }).availability_status, "no_verified_free_source");
  assert.equal(evaluateRights({ ...common, identity_confirmed: false }).availability_status, "no_verified_free_source");
});

test("public-domain registry auto-verifier rejects remasters and dubbed copies", () => {
  const base = { title: "Night of the Living Dead", year: "1968", candidate_title: "Night of the Living Dead", candidate_year: "1968", size_bytes: 850 * 1024 * 1024, runtime_seconds: 96 * 60 };
  assert.equal(verifyRegistryFileIdentity({ ...base, filename: "notld-remastered.mp4" }).reason_code, "derivative_or_remaster");
  assert.equal(verifyRegistryFileIdentity({ ...base, filename: "notld-dubbed.mp4" }).reason_code, "derivative_or_remaster");
});


test("rights-review endpoint approves a CC BY file only after exact Archive license, identity, file and HEAD checks", async () => {
  const originalFetch = globalThis.fetch;
  const statements = [];
  const db = {
    prepare(sql) {
      let values = [];
      const statement = {
        sql,
        get values() { return values; },
        bind(...args) { values = args; return this; },
        async run() { statements.push({ sql, values }); return { success: true, meta: { changes: 1 } }; },
        async first() {
          if (sql.includes("SELECT github_login FROM admin_sessions")) return { github_login: "sircozy" };
          if (sql.includes("SELECT request_count FROM api_rate_limits")) return { request_count: 1 };
          if (sql.includes("SELECT id FROM rights_reviews")) return { id: 77 };
          return null;
        },
        async all() { return { results: [] }; },
      };
      return statement;
    },
    async batch(batch) {
      for (const statement of batch) statements.push({ sql: statement.sql, values: statement.values });
      return batch.map(() => ({ success: true, meta: { changes: 1 } }));
    },
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "archive.org" && url.pathname === "/metadata/example-film") {
      return new Response(JSON.stringify({
        metadata: { title: "Example Film", licenseurl: "https://creativecommons.org/licenses/by/4.0/", description: "Original film" },
        files: [{ name: "example.mp4", format: "MPEG4", size: "150000000" }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.hostname === "archive.org" && url.pathname === "/download/example-film/example.mp4" && init.method === "HEAD") {
      return new Response(null, { status: 200 });
    }
    throw new Error("Unexpected fetch: " + url.href);
  };
  const evidence = {
    title: "Example Film",
    rights_basis: "cc_by_4_0",
    license_url: "https://creativecommons.org/licenses/by/4.0/",
    licensor_name: "Example Rights Holder",
    licensor_authority_url: "https://studio.example/rights",
    licensor_authority_verified: true,
    creator: "Jane Creator",
    attribution_title: "Example Film",
    attribution_source_url: "https://archive.org/details/example-film",
    attribution_changes: "No changes made",
    reviewer: "reviewer",
    rights_authority_evidence: "Official rights-holder page confirms licensing authority.",
    file_inspection_note: "Inspected the original complete video file.",
    identity_confirmed: true,
    identity_evidence_url: "https://catalog.example/works/example-film",
    reviewed_at: "2026-12-21T12:00:00.000Z",
    rights_confirmed: true,
    license_applies_to_file: true,
    attribution_reviewed: true,
    approved_file_names: ["example.mp4"],
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/api/v1/admin/rights-reviews", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": "https://example.test",
        "Cookie": "mf_admin_session=test-admin-session",
      },
      body: JSON.stringify({ source: "internet_archive", media_type: "movie", provider: "tmdb", external_id: "999", identifier: "example-film", evidence }),
    }), {
      DB: db,
      GITHUB_OAUTH_CLIENT_ID: "client",
      GITHUB_OAUTH_CLIENT_SECRET: "secret",
      ADMIN_GITHUB_USERNAME: "sircozy",
    });
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.availability_status, "free_verified");
    const fileInsert = statements.find(item => item.sql.includes("INSERT INTO approved_media_files"));
    assert.ok(fileInsert);
    assert.match(fileInsert.sql, /license_type, license_url, licensor_name, rights_authority_url, attribution_json, derivative_review_json, file_verified_at/);
    assert.ok(fileInsert.values.includes("cc_by_4_0"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rights-review endpoint refuses a derivative or remastered file even with valid CC BY evidence", async () => {
  const originalFetch = globalThis.fetch;
  const db = {
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async run() { return { success: true, meta: { changes: 1 } }; },
        async first() {
          if (sql.includes("SELECT github_login FROM admin_sessions")) return { github_login: "sircozy" };
          if (sql.includes("SELECT request_count FROM api_rate_limits")) return { request_count: 1 };
          return null;
        },
        async all() { return { results: [] }; },
      };
    },
    async batch(batch) { return batch.map(() => ({ success: true, meta: { changes: 1 } })); },
  };
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "archive.org" && url.pathname === "/metadata/example-film") {
      return new Response(JSON.stringify({
        metadata: { title: "Example Film Remastered", licenseurl: "https://creativecommons.org/licenses/by/4.0/", description: "Restored remaster" },
        files: [{ name: "example-remastered.mp4", format: "MPEG4", size: "150000000" }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected fetch: " + url.href);
  };
  const evidence = {
    title: "Example Film", rights_basis: "cc_by_4_0",
    license_url: "https://creativecommons.org/licenses/by/4.0/",
    licensor_name: "Example Rights Holder", licensor_authority_url: "https://studio.example/rights",
    licensor_authority_verified: true, creator: "Jane Creator", attribution_title: "Example Film",
    attribution_source_url: "https://archive.org/details/example-film", attribution_changes: "No changes made",
    reviewer: "reviewer", rights_authority_evidence: "Official rights-holder page.",
    file_inspection_note: "Inspected file.", identity_confirmed: true,
    identity_evidence_url: "https://catalog.example/works/example-film",
    reviewed_at: "2026-12-21T12:00:00.000Z", rights_confirmed: true,
    license_applies_to_file: true, attribution_reviewed: true,
    approved_file_names: ["example-remastered.mp4"],
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/api/v1/admin/rights-reviews", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Origin": "https://example.test", "Cookie": "mf_admin_session=test-admin-session" },
      body: JSON.stringify({ source: "internet_archive", media_type: "movie", provider: "tmdb", external_id: "999", identifier: "example-film", evidence }),
    }), { DB: db, GITHUB_OAUTH_CLIENT_ID: "client", GITHUB_OAUTH_CLIENT_SECRET: "secret", ADMIN_GITHUB_USERNAME: "sircozy" });
    const payload = await response.json();
    assert.equal(response.status, 422);
    assert.match(payload.detail, /derivative or remaster/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rights-basis selection cannot mislabel a CC license as public domain", () => {
  const evidence = {
    title: "Example Film", rights_basis: "public_domain",
    license_url: "https://creativecommons.org/licenses/by/4.0/",
    licensor_name: "Example Rights Holder", licensor_authority_url: "https://studio.example/rights",
    licensor_authority_verified: true, creator: "Jane Creator",
    attribution_title: "Example Film", attribution_source_url: "https://archive.org/details/example-film",
    attribution_changes: "No changes made", reviewer: "reviewer",
    rights_authority_evidence: "Official rights-holder page.", file_inspection_note: "Inspected original file.",
    identity_confirmed: true, identity_evidence_url: "https://catalog.example/works/example-film",
    reviewed_at: "2026-12-21T12:00:00.000Z", rights_confirmed: true,
    license_applies_to_file: true, attribution_reviewed: true,
  };
  assert.equal(evaluateRights(evidence).availability_status, "no_verified_free_source");
});


test("public rights reports require an actionable source target and are stored with a reference", async () => {
  const base = new FakeD1();
  const db = {
    prepare(sql) {
      const statement = base.prepare(sql);
      if (sql.includes("INSERT INTO rights_reports")) return {
        bind(...values) { statement.bind(...values); return this; },
        async run() { const result = await statement.run(); return { ...result, meta: { ...(result.meta || {}), last_row_id: 42 } }; },
      };
      return statement;
    },
  };
  const payload = {
    report_type: "copyright", moviefinder_url: "https://moviefinder.example/movie/tmdb-movie-103-sample-film", source_url: "https://archive.org/details/sample-film",
    work_title: "Sample Film", reporter_name: "Rights Holder", reporter_contact: "rights@example.com",
    authority_evidence: "Official rights-holder documentation: https://example.com/rights",
    signed_statement: "I have a good-faith belief that this use is not authorised. I confirm these details are accurate. Rights Holder.",
  };
  const response = await worker.fetch(new Request("https://example.test/api/v1/rights-reports", {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.21" }, body: JSON.stringify(payload),
  }), { DB: db, RATE_LIMIT_SALT: "test-only-salt" });
  const body = await response.json();
  assert.equal(response.status, 201);
  assert.equal(body.reference, "RR-000042");
  assert.equal(base.traffic.length, 1);
});

test("rights reports reject URLs that cannot identify a supported target", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/v1/rights-reports", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      report_type: "copyright", moviefinder_url: "", source_url: "https://example.com/file.mp4", work_title: "Sample Film",
      reporter_name: "Rights Holder", reporter_contact: "rights@example.com", authority_evidence: "Ownership evidence is attached.",
      signed_statement: "I have a good-faith belief this use is unauthorised and confirm these details are accurate.",
    }),
  }), env());
  assert.equal(response.status, 422);
});

test("direct download lookup excludes files disabled by a rights report", async () => {
  let lookup = "";
  const db = {
    prepare(sql) { if(sql.includes('SELECT f.id, f.filename, r.identifier')) lookup = sql; return { bind() { return this; }, async first() { return null; }, async run() { return { success: true, meta: { changes: 0 } }; } }; },
  };
  const response = await worker.fetch(new Request("https://example.test/api/v1/download/77"), { DB: db });
  assert.equal(response.status, 404);
  assert.match(lookup, /disabled_at IS NULL/);
  assert.match(lookup, /rights_source_blocks/);
});