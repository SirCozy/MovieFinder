import { isSafeEvidenceUrl, inspectDerivativeOrRemaster } from "./file-rights.ts";

export type RegistryAutoReviewInput = {
  territory: string;
  registry: {
    territory: string;
    rights_status: string;
    canonical_title: string;
    release_year: number;
    legal_basis: string;
    source_url: string;
  };
  candidate_title: string;
  candidate_year: string;
  archive_metadata_title: string;
  archive_metadata_year?: string | null;
  filename: string;
  size_bytes: number | null;
  runtime_seconds: number | null;
  reachable: boolean;
  source_blocked: boolean;
  rights_statement?: string | null;
  description?: string | null;
  collection?: string | string[] | null;
};

const normalize = (value: unknown) => String(value || "").normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const RESTRICTIVE_RIGHTS = /\b(all rights reserved|copyrighted|permission required|no redistribution|not for redistribution|commercial use prohibited|non.?commercial only|do not distribute|rights restricted)\b/i;

export function evaluateRegistryAutoReview(input: RegistryAutoReviewInput) {
  const hold = (reason_code: string) => ({ status: "manual_review" as const, approved: false, reason_code });
  if (!input.registry || input.registry.rights_status !== "public_domain" ||
      input.registry.territory !== input.territory) return hold("no_matching_public_domain_registry");
  if (!input.registry.legal_basis?.trim() || !isSafeEvidenceUrl(input.registry.source_url)) return hold("registry_evidence_incomplete");
  if (!input.candidate_title?.trim() ||
      normalize(input.candidate_title) !== normalize(input.registry.canonical_title) ||
      Number(input.candidate_year) !== Number(input.registry.release_year)) return hold("catalog_identity_mismatch");
  if (!input.archive_metadata_title?.trim() ||
      normalize(input.archive_metadata_title) !== normalize(input.registry.canonical_title)) return hold("archive_metadata_title_mismatch");
  const metadataYear = String(input.archive_metadata_year || "").match(/(?:18|19|20|21)\d{2}/)?.[0];
  if (input.archive_metadata_year && metadataYear !== String(input.registry.release_year)) return hold("archive_metadata_year_mismatch");
  if (RESTRICTIVE_RIGHTS.test(String(input.rights_statement || ""))) return hold("conflicting_rights_statement");
  const derivative = inspectDerivativeOrRemaster({
    filename: input.filename, title: input.candidate_title,
    description: input.description, collection: input.collection,
  });
  if (derivative.flagged) return hold(derivative.reason_code || "derivative_or_remaster");
  if (!/\.(mp4|m4v|ogv|ogg|webm|mkv|mov)$/i.test(input.filename)) return hold("unsupported_container");
  if (!Number.isFinite(input.size_bytes) || Number(input.size_bytes) < 100 * 1024 * 1024) return hold("size_below_threshold");
  if (!Number.isFinite(input.runtime_seconds) || Number(input.runtime_seconds) < 3600) return hold("identity_unverified");
  if (input.source_blocked) return hold("source_blocked");
  if (!input.reachable) return hold("source_file_not_verified");
  return { status: "auto_approved" as const, approved: true, reason_code: null };
}
