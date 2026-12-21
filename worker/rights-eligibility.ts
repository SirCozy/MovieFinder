export type TerritoryEligibilityRule = {
  territory: string;
  work_category: string;
  term_years: number;
  counting_basis: string;
  legal_basis: string;
  source_url: string;
};

export type TerritoryEligibilityInput = {
  territory: string;
  workCategory: string;
  currentYear: number;
  rule: TerritoryEligibilityRule | null;
  originalWorkVerified: boolean;
  firstAuthorizedPublicationYear?: number | null;
  publicationAuthorized?: boolean | null;
  notMadePublicWithinTerm?: boolean;
  creationYear?: number | null;
  candidateReleaseYear?: number | null;
};

export function evaluateTerritoryEligibility(input: TerritoryEligibilityInput) {
  const rule = input.rule;
  if (!rule || rule.territory !== input.territory || rule.work_category !== input.workCategory) {
    return { status: "unsupported_rule" as const, eligible: false, basis_year: null, latest_eligible_year: null, candidate_year_screen: "not_available" as const, reason_code: "territory_rule_unavailable" };
  }

  const termYears = Number(rule.term_years);
  const latestEligibleYear = input.currentYear - termYears - 1;
  const hasCandidateYear = input.candidateReleaseYear !== null && input.candidateReleaseYear !== undefined && String(input.candidateReleaseYear).trim() !== "";
  const candidateYear = hasCandidateYear ? Number(input.candidateReleaseYear) : Number.NaN;
  const candidateYearScreen = Number.isInteger(candidateYear) && candidateYear >= 1 && candidateYear <= input.currentYear
    ? candidateYear <= latestEligibleYear ? "at_or_before_cutoff" as const : "after_cutoff" as const
    : "not_available" as const;

  if (!input.originalWorkVerified) {
    return { status: "evidence_required" as const, eligible: false, basis_year: null, latest_eligible_year: latestEligibleYear, candidate_year_screen: candidateYearScreen, reason_code: "original_work_not_verified" };
  }

  let basisYear: number | null = null;
  let basis: "authorized_publication" | "creation_if_unpublished" | null = null;
  if (Number.isInteger(input.firstAuthorizedPublicationYear) && input.publicationAuthorized === true) {
    basisYear = Number(input.firstAuthorizedPublicationYear);
    basis = "authorized_publication";
  } else if (input.notMadePublicWithinTerm === true && Number.isInteger(input.creationYear)) {
    basisYear = Number(input.creationYear);
    basis = "creation_if_unpublished";
  } else {
    return { status: "evidence_required" as const, eligible: false, basis_year: null, latest_eligible_year: latestEligibleYear, candidate_year_screen: candidateYearScreen, reason_code: "authorized_publication_or_unpublished_creation_evidence_required" };
  }

  if (basisYear < 1 || basisYear > input.currentYear) {
    return { status: "evidence_required" as const, eligible: false, basis_year: basisYear, latest_eligible_year: latestEligibleYear, candidate_year_screen: candidateYearScreen, reason_code: "invalid_rights_term_year" };
  }

  const eligible = input.currentYear > basisYear + termYears;
  return {
    status: eligible ? "eligible_candidate" as const : "protected_term" as const,
    eligible,
    basis_year: basisYear,
    basis,
    latest_eligible_year: latestEligibleYear,
    candidate_year_screen: candidateYearScreen,
    reason_code: eligible ? null : "copyright_term_not_expired",
  };
}
