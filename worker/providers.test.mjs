import test from "node:test";
import assert from "node:assert/strict";
import { configuredProviderRegions, filterFreeProviderRows, getProviderTerritory, handleProviderRequest, resolveExactAnimeTitle } from "./providers.ts";

function fakeDb() {
  const writes = [];
  return {
    writes,
    prepare(sql) {
      return {
        bind() { return this; },
        async first() { return { request_count: 1 }; },
        async run() { writes.push(sql); return { success: true }; },
      };
    },
  };
}
function requestWithCountry(url, country, init) {
  const request = new Request(url, init);
  Object.defineProperty(request, "cf", { value: { country } });
  return request;
}

test("provider territory comes only from Cloudflare country metadata", () => {
  assert.equal(getProviderTerritory(requestWithCountry("https://example.test", "NG")), "NG");
  assert.equal(getProviderTerritory(new Request("https://example.test", { headers: { "CF-IPCountry": "US" } })), null);
  assert.equal(getProviderTerritory(requestWithCountry("https://example.test", "XXx")), null);
});

test("anime resolver requires one exact title and year match", () => {
  assert.equal(resolveExactAnimeTitle([{ id: 9, name: "Frieren: Beyond Journey's End", year: 2023, type: "tv_series" }], "Frieren: Beyond Journey's End", "2023"), 9);
  assert.equal(resolveExactAnimeTitle([{ id: 9, name: "Frieren", year: 2023, type: "tv_series" }], "Frieren", "2023"), 9);
  assert.equal(resolveExactAnimeTitle([{ id: 9, name: "Frieren", year: 2023, type: "tv_series" }, { id: 10, name: "Frieren", year: 2023, type: "tv_series" }], "Frieren", "2023"), null);
  assert.equal(resolveExactAnimeTitle([{ id: 9, name: "Frieren", year: 2022, type: "tv_series" }], "Frieren", "2023"), null);
  assert.equal(resolveExactAnimeTitle([{ id: 9, name: "Frieren", year: 2023, type: "person" }], "Frieren", "2023"), null);
});

test("free, subscription, rental and purchase options survive only for the requested territory with title-specific HTTPS links", () => {
  const providers = filterFreeProviderRows([
    { source_id: 1, name: "Plex", type: "free", region: "NG", web_url: "https://watch.plex.tv/movie/example" },
    { source_id: 2, name: "Tubi", type: "free", region: "US", web_url: "https://tubitv.com/movies/123/example" },
    { source_id: 3, name: "Netflix", type: "sub", region: "NG", web_url: "https://www.netflix.com/title/123" },
    { source_id: 4, name: "YouTube", type: "free", region: "NG", web_url: "https://youtube.com/" },
    { source_id: 5, name: "Unsafe", type: "free", region: "NG", web_url: "http://example.com/watch/123" },
    { source_id: 6, name: "Rental", type: "rent", region: "NG", web_url: "https://example.com/movie/123/rent" },
    { source_id: 7, name: "Purchase", type: "buy", region: "NG", web_url: "https://example.com/movie/123/buy" },
    { source_id: 8, name: "Discovery redirect", type: "free", region: "NG", web_url: "https://www.watchmode.com/title/123" },
  ], "NG");
  assert.deepEqual(providers.map(provider => provider.name), ["Plex", "Netflix", "Rental", "Purchase"]);
  assert.deepEqual(providers.map(provider => provider.type), ["free", "sub", "rent", "buy"]);
});

test("provider resolver uses Cloudflare territory, title-specific matches, and records click events separately", async () => {
  const originalFetch = globalThis.fetch;
  const db = fakeDb();
  const requests = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requests.push(url.href);
    if (url.pathname === "/v1/search/") return new Response(JSON.stringify({
      title_results: [{ id: 987, name: "Frieren", year: 2023, type: "tv_series" }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/v1/title/987/sources/") return new Response(JSON.stringify([
      { source_id: 11, name: "Plex", type: "free", region: "NG", web_url: "https://watch.plex.tv/show/frieren" },
      { source_id: 12, name: "Tubi", type: "free", region: "US", web_url: "https://tubitv.com/series/1/frieren" },
    ]), { status: 200, headers: { "Content-Type": "application/json" } });
    throw new Error("Unexpected Watchmode request: " + url.href);
  };
  try {
    const response = await handleProviderRequest(requestWithCountry(
      "https://moviefinder.test/api/v1/providers/anime/anilist-123?title=Frieren&year=2023", "NG",
    ), { DB: db, WATCHMODE_API_KEY: "test-key", WATCHMODE_REGIONS: "US,NG" });
    assert.ok(response);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.territory, "NG");
    assert.deepEqual(payload.providers.map(provider => provider.name), ["Plex"]);
    assert.ok(requests.some(value => value.includes("regions=NG")));
    const click = await handleProviderRequest(new Request("https://moviefinder.test/api/v1/providers/click", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ media_type: "anime", media_id: "anilist-123", provider_id: 11 }),
    }), { DB: db });
    assert.ok(click);
    assert.equal(click.status, 202);
    assert.ok(db.writes.some(sql => sql.includes("provider_click")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider resolver does not call Watchmode outside configured territories", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Watchmode must not be called"); };
  try {
    const response = await handleProviderRequest(requestWithCountry(
      "https://moviefinder.test/api/v1/providers/anime/anilist-123?title=Frieren&year=2023", "NG",
    ), { DB: fakeDb(), WATCHMODE_API_KEY: "test-key", WATCHMODE_REGIONS: "US,CA,GB" });
    assert.ok(response);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.status, "territory_not_enabled");
    assert.equal(payload.debug_guard, "territory_not_enabled");
    assert.equal(payload.debug_regions_count, 3);
    assert.deepEqual(payload.providers, []);
    assert.match(payload.message, /not enabled for this country/i);
    assert.doesNotMatch(payload.message, /temporarily unavailable|outage|try again later/i);
    assert.equal(response.headers.get("X-Debug-Regions-Count"), "3");
    assert.equal(response.headers.get("X-Debug-Guard"), "territory_not_enabled");
  } finally { globalThis.fetch = originalFetch; }
});


test("configured Watchmode regions trim whitespace and surrounding quotes", () => {
  assert.deepEqual(configuredProviderRegions('  "us, GB, ca"  '), ["US", "GB", "CA"]);
  assert.deepEqual(configuredProviderRegions("'us', \"GB\", CA"), ["US", "GB", "CA"]);
});

test("supported detected territory is queried without changing the viewer territory", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.pathname === "/v1/search/") return new Response(JSON.stringify({
      title_results: [{ id: 987, name: "Frieren", year: 2023, type: "tv_series" }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/v1/title/987/sources/") return new Response(JSON.stringify([
      { source_id: 11, name: "Tubi", type: "free", region: "US", web_url: "https://tubitv.com/series/1/frieren" },
    ]), { status: 200, headers: { "Content-Type": "application/json" } });
    throw new Error("Unexpected Watchmode endpoint");
  };
  try {
    const response = await handleProviderRequest(requestWithCountry(
      "https://moviefinder.test/api/v1/providers/anime/anilist-123?title=Frieren&year=2023", "US",
    ), { DB: fakeDb(), WATCHMODE_API_KEY: "test-key", WATCHMODE_REGIONS: ' "US, GB, CA" ' });
    assert.ok(response);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.status, "available");
    assert.equal(payload.territory, "US");
    assert.deepEqual(payload.providers.map(provider => provider.name), ["Tubi"]);
    assert.ok(requests.some(url => url.searchParams.get("regions") === "US"));
  } finally { globalThis.fetch = originalFetch; }
});

test("upstream Watchmode failures return temporarily_unavailable and log safe diagnostics", async () => {
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const warnings = [];
  globalThis.fetch = async () => new Response("upstream unavailable", { status: 503 });
  console.warn = (...args) => warnings.push(args);
  try {
    const response = await handleProviderRequest(requestWithCountry(
      "https://moviefinder.test/api/v1/providers/anime/anilist-123?title=Frieren&year=2023", "US",
    ), { DB: fakeDb(), WATCHMODE_API_KEY: "secret-test-key", WATCHMODE_REGIONS: "US,GB,CA" });
    assert.ok(response);
    assert.equal(response.status, 503);
    const payload = await response.json();
    assert.equal(payload.status, "temporarily_unavailable");
    assert.equal(payload.territory, "US");
    assert.equal(payload.debug_guard, "watchmode");
    assert.equal(payload.debug_regions_count, 3);
    assert.equal(response.headers.get("X-Debug-Regions-Count"), "3");
    assert.equal(response.headers.get("X-Debug-Guard"), "watchmode");
    assert.deepEqual(payload.providers, []);
    assert.equal(warnings.length, 1);
    assert.deepEqual(warnings[0][1], {
      statusCode: 503,
      endpoint: "/v1/search/",
      region: "US",
      errorType: "HttpError",
    });
    assert.equal(JSON.stringify(warnings).includes("secret-test-key"), false);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});
