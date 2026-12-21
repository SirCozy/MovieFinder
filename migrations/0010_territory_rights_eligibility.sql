-- Territory rules calculate title-level eligibility only.
-- They never approve, insert, or expose a downloadable media file.
CREATE TABLE IF NOT EXISTS rights_eligibility_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  territory TEXT NOT NULL,
  work_category TEXT NOT NULL,
  term_years INTEGER NOT NULL CHECK (term_years > 0),
  counting_basis TEXT NOT NULL CHECK (counting_basis IN ('authorized_publication_or_creation_if_unpublished')),
  legal_basis TEXT NOT NULL,
  source_url TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(territory, work_category)
);

INSERT OR IGNORE INTO rights_eligibility_rules
  (territory, work_category, term_years, counting_basis, legal_basis, source_url)
VALUES
  ('NG', 'audiovisual', 50, 'authorized_publication_or_creation_if_unpublished',
   'Copyright Act, 2022, section 19(1)(c): 50 years after the end of the year in which the audiovisual work was first made available to the public with the author''s consent, or 50 years after creation if it was not made available to the public within that time. The Act applies to works made before commencement under the transitional provisions. This rule calculates eligibility only; publication consent, original-work identity and file-level rights still require independent evidence.',
   'https://www.copyright.gov.ng/CopyrightAct/CopyrightAct2023FinalPublication1.pdf');
