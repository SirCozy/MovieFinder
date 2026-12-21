import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRegistryAutoReview } from "./auto-review.ts";

const base = {
  territory: "US",
  registry: {
    territory: "US", rights_status: "public_domain",
    canonical_title: "Night of the Living Dead", release_year: 1968,
    legal_basis: "Documented US public-domain status.",
    source_url: "https://publicdomainreview.org/essay/night-of-the-living-dead/",
  },
  candidate_title: "Night of the Living Dead",
  candidate_year: "1968",
  archive_metadata_title: "Night of the Living Dead",
  archive_metadata_year: "1968",
  filename: "night-of-the-living-dead.mp4",
  size_bytes: 500 * 1024 * 1024,
  runtime_seconds: 96 * 60,
  reachable: true,
  source_blocked: false,
};

test("auto review approves only a fully verified registry-backed original file", () => {
  assert.deepEqual(evaluateRegistryAutoReview(base), {
    status: "auto_approved", approved: true, reason_code: null,
  });
});

for (const [name, change, reason] of [
  ["wrong territory", { territory: "NG" }, "no_matching_public_domain_registry"],
  ["unverified archive title", { archive_metadata_title: "" }, "archive_metadata_title_mismatch"],
  ["archive title mismatch", { archive_metadata_title: "Night of the Living Dead 1990" }, "archive_metadata_title_mismatch"],
  ["year mismatch", { archive_metadata_year: "1990" }, "archive_metadata_year_mismatch"],
  ["conflicting rights notice", { rights_statement: "All rights reserved" }, "conflicting_rights_statement"],
  ["derivative upload", { filename: "restored-remaster.mp4" }, "derivative_or_remaster"],
  ["small file", { size_bytes: 1024 }, "size_below_threshold"],
  ["short runtime", { runtime_seconds: 1200 }, "identity_unverified"],
  ["blocked source", { source_blocked: true }, "source_blocked"],
  ["unreachable file", { reachable: false }, "source_file_not_verified"],
]) {
  test(`auto review holds ${name}`, () => {
    const result = evaluateRegistryAutoReview({ ...base, ...change });
    assert.equal(result.approved, false);
    assert.equal(result.reason_code, reason);
  });
}
