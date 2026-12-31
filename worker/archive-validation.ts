import { inspectDerivativeOrRemaster } from "./file-rights.ts";

const NON_FEATURE_PATTERN = /\b(review(?:s|ed)?|interview(?:s)?|podcast(?:s)?|vr|virtual reality|special features?|bonus features?|making of|behind[ ._-]?the[ ._-]?scenes|featurette|commentary|trailer|teaser|preview|promo(?:tional)?|clip(?:s)?|short film|deleted[ ._-]?scenes?|bloopers?|press junket)\b/i;

export function parseArchiveRuntimeSeconds(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    if (value > 86400) return Math.round(value / 1000);
    return value <= 600 ? Math.round(value * 60) : Math.round(value);
  }
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    return numeric > 86400 ? Math.round(numeric / 1000) : numeric > 600 ? Math.round(numeric) : Math.round(numeric * 60);
  }
  const clock = raw.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
  if (clock) return Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  const minutes = raw.match(/(\d+(?:\.\d+)?)\s*(?:min|minutes?)\b/i);
  if (minutes) return Math.round(Number(minutes[1]) * 60);
  const hours = raw.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i);
  if (hours) return Math.round(Number(hours[1]) * 3600);
  return null;
}

function normalizedTitle(value: unknown): string {
  return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function firstYear(value: unknown): string {
  return String(value ?? "").match(/(?:18|19|20|21)\d{2}/)?.[0] || "";
}

export function inspectArchiveFeatureFilm(input: {
  query: string;
  year: string;
  searchDoc: Record<string, any>;
  metadata: Record<string, any> | null;
}) {
  const metadata = input.metadata;
  if (!metadata || !metadata.metadata) return { accepted: false, reason_code: "archive_metadata_unavailable", runtime_seconds: null };
  const record = metadata.metadata as Record<string, any>;
  const searchTitle = normalizedTitle(input.searchDoc.title);
  const archiveTitle = normalizedTitle(record.title);
  const wantedTitle = normalizedTitle(input.query);
  const searchYear = firstYear(input.searchDoc.year);
  const archiveYear = firstYear(record.year);
  if (!wantedTitle || searchTitle !== wantedTitle || archiveTitle !== wantedTitle) {
    return { accepted: false, reason_code: "archive_title_mismatch", runtime_seconds: null };
  }
  if (!input.year || searchYear !== input.year || archiveYear !== input.year) {
    return { accepted: false, reason_code: "archive_year_mismatch", runtime_seconds: null };
  }
  const mediaTypes = [input.searchDoc.mediatype, record.mediatype]
    .flatMap(value => Array.isArray(value) ? value : [value])
    .map(value => String(value || "").toLowerCase());
  if (mediaTypes.length !== 2 || mediaTypes.some(value => value !== "movies")) {
    return { accepted: false, reason_code: "archive_media_type_mismatch", runtime_seconds: null };
  }
  const collections = [
    input.searchDoc.collection,
    record.collection,
    record.subject,
  ].flatMap(value => Array.isArray(value) ? value : value ? [value] : []).map(String);
  const description = String(record.description || metadata.description || "");
  const contentText = [input.searchDoc.title, record.title, description, collections.join(" ")].join(" ");
  if (NON_FEATURE_PATTERN.test(contentText) ||
      inspectDerivativeOrRemaster({ filename: "", title: contentText }).flagged) {
    return { accepted: false, reason_code: "non_feature_film_content", runtime_seconds: null };
  }
  const runtimeSeconds = parseArchiveRuntimeSeconds(record.runtime ?? input.searchDoc.runtime);
  if (!runtimeSeconds || runtimeSeconds < 3600) {
    return { accepted: false, reason_code: "feature_length_runtime_unverified", runtime_seconds: runtimeSeconds };
  }
  return { accepted: true, reason_code: null, runtime_seconds: runtimeSeconds };
}

export function isArchiveFeatureFilmFile(filename: unknown, expectedTitle: unknown): boolean {
  const value = String(filename || "");
  const fileWords = normalizedTitle(value.replace(/\\.[^.]+$/, "")).split(" ").filter(Boolean);
  const titleWords = normalizedTitle(expectedTitle).split(" ").filter(Boolean);
  return Boolean(value) && titleWords.length > 0 && titleWords.every(word => fileWords.includes(word)) &&
    !NON_FEATURE_PATTERN.test(value) && !inspectDerivativeOrRemaster({ filename: value }).flagged;
}
