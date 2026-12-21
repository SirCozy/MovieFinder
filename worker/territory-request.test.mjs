import test from "node:test";
import assert from "node:assert/strict";
import { getRequestTerritory } from "./index.ts";

test("territory is taken from Cloudflare request.cf.country", () => {
  const request = new Request("https://moviefinder.example/api/v1/download-candidates");
  Object.defineProperty(request, "cf", { value: { country: "GB" } });
  assert.equal(getRequestTerritory(request), "GB");
});

test("unknown and invalid Cloudflare countries do not assume a territory", () => {
  const unknown = new Request("https://moviefinder.example/api/v1/download-candidates");
  assert.equal(getRequestTerritory(unknown), null);
  const invalid = new Request("https://moviefinder.example/api/v1/download-candidates");
  Object.defineProperty(invalid, "cf", { value: { country: "XX1" } });
  assert.equal(getRequestTerritory(invalid), null);
});
