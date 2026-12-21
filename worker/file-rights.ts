const CC0_CANONICAL = "https://creativecommons.org/publicdomain/zero/1.0/";
const CCBY_CANONICAL = "https://creativecommons.org/licenses/by/4.0/";
const PDM_CANONICAL = "https://creativecommons.org/publicdomain/mark/1.0/";

function normalizedHttpsUrl(value: unknown): string | null {
  try {
    const url = new URL(String(value || "").trim());
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "creativecommons.org" ||
        url.username || url.password || url.search || url.hash || (url.port && url.port !== "443")) return null;
    return "https://creativecommons.org" + url.pathname.replace(/\/+$/, "") + "/";
  } catch { return null; }
}

export function classifyCreativeCommonsUrl(value: unknown) {
  const url = normalizedHttpsUrl(value);
  if (url === CC0_CANONICAL) return { kind: "cc0" as const, canonical_url: CC0_CANONICAL };
  if (url === CCBY_CANONICAL) return { kind: "cc_by_4_0" as const, canonical_url: CCBY_CANONICAL };
  if (url === PDM_CANONICAL) return { kind: "public_domain_mark" as const, canonical_url: PDM_CANONICAL };
  return { kind: url ? "unsupported" as const : "missing" as const, canonical_url: url };
}

export function isSafeEvidenceUrl(value: unknown): boolean {
  try {
    const url = new URL(String(value || "").trim());
    return url.protocol === "https:" && !url.username && !url.password && Boolean(url.hostname) && (!url.port || url.port === "443");
  } catch { return false; }
}

export function evaluateCreativeCommonsEvidence(evidence: Record<string, unknown>) {
  const license = classifyCreativeCommonsUrl(evidence.license_url);
  if (license.kind === "public_domain_mark") {
    return { status: "supporting_hint" as const, license_type: "public_domain_mark", license_url: license.canonical_url, missing_evidence: ["independent_public_domain_or_rightsholder_basis"], attribution: null };
  }
  if (license.kind === "missing") {
    return { status: "not_a_cc_license" as const, license_type: null, license_url: null, missing_evidence: [] as string[], attribution: null };
  }
  if (license.kind === "unsupported") {
    return { status: "unsupported_license" as const, license_type: "unsupported", license_url: license.canonical_url, missing_evidence: ["supported_cc0_or_cc_by_4_0_license_url"], attribution: null };
  }

  const missing: string[] = [];
  if (!String(evidence.licensor_name || "").trim()) missing.push("licensor_name");
  if (!isSafeEvidenceUrl(evidence.licensor_authority_url)) missing.push("licensor_authority_url");
  if (evidence.licensor_authority_verified !== true) missing.push("licensor_authority_verified");
  if (evidence.rights_confirmed !== true) missing.push("rights_confirmed");
  if (evidence.license_applies_to_file !== true) missing.push("license_applies_to_file");

  let attribution: Record<string, string> | null = null;
  if (license.kind === "cc_by_4_0") {
    const title = String(evidence.attribution_title || evidence.title || "").trim();
    const creator = String(evidence.creator || "").trim();
    const sourceUrl = String(evidence.attribution_source_url || "").trim();
    const changes = String(evidence.attribution_changes || "").trim();
    if (!title) missing.push("attribution_title");
    if (!creator) missing.push("creator");
    if (!isSafeEvidenceUrl(sourceUrl)) missing.push("attribution_source_url");
    if (!changes) missing.push("attribution_changes");
    if (evidence.attribution_reviewed !== true) missing.push("attribution_reviewed");
    if (title && creator && isSafeEvidenceUrl(sourceUrl) && changes) {
      attribution = { title, creator, source_url: sourceUrl, license_url: CCBY_CANONICAL, changes };
    }
  }

  return {
    status: missing.length ? "evidence_required" as const : "verified_candidate" as const,
    license_type: license.kind,
    license_url: license.canonical_url,
    missing_evidence: missing,
    attribution,
  };
}

const TRAILER_PATTERN = /\b(trailer|teaser|preview|promo|clip|sample|behind[ ._-]?the[ ._-]?scenes|featurette|commentary)\b/i;
const DERIVATIVE_PATTERN = /\b(remaster(?:ed)?|restor(?:ed|ation)|colori[sz](?:ed|ation)|dub(?:bed|bing)?|fan[ ._-]?(?:edit|made)|reconstruction|upscaled|alternate[ ._-]?cut|extended[ ._-]?cut|director'?s[ ._-]?cut|recut|re[- ]?edit)\b/i;

export function inspectDerivativeOrRemaster(input: {
  filename?: unknown;
  title?: unknown;
  description?: unknown;
  collection?: unknown;
}) {
  const text = [input.filename, input.title, input.description, input.collection]
    .map(value => Array.isArray(value) ? value.join(" ") : String(value || ""))
    .join(" ");
  if (TRAILER_PATTERN.test(text)) return { flagged: true, reason_code: "trailer_or_clip" as const };
  if (DERIVATIVE_PATTERN.test(text)) return { flagged: true, reason_code: "derivative_or_remaster" as const };
  return { flagged: false, reason_code: null };
}

export function isPublicVideoFile(name: unknown, format: unknown): boolean {
  const filename = String(name || "");
  const normalizedFormat = String(format || "").toLowerCase();
  return !filename.startsWith("__") &&
    !/\.(mp4|m4v|ogv|ogg|webm|mkv|mov)$/i.test(filename) === false &&
    ["mpeg4", "h.264", "h264", "ogg video", "matroska", "quicktime", "webm", "ogg", "theora"].includes(normalizedFormat);
}

export const CREATIVE_COMMONS_URLS = { CC0_CANONICAL, CCBY_CANONICAL, PDM_CANONICAL };
