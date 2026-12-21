-- Territory-aware title eligibility is separate from file-level approval.
CREATE TABLE IF NOT EXISTS rights_registry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  canonical_title TEXT NOT NULL,
  release_year INTEGER NOT NULL,
  rights_status TEXT NOT NULL CHECK (rights_status IN ('public_domain','creative_commons','open_license','restricted')),
  territory TEXT NOT NULL,
  legal_basis TEXT NOT NULL,
  source_url TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(provider, external_id, territory)
);

ALTER TABLE approved_media_files ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE approved_media_files ADD COLUMN verified_at TEXT;
ALTER TABLE approved_media_files ADD COLUMN verification_result TEXT;

CREATE INDEX IF NOT EXISTS idx_rights_registry_lookup
  ON rights_registry(provider, external_id, territory, rights_status);

-- Starter entry: US-only eligibility for the 1968 original.
-- This does not approve any Archive item or file by itself.
INSERT OR IGNORE INTO rights_registry
  (provider, external_id, canonical_title, release_year, rights_status, territory, legal_basis, source_url)
VALUES
  ('tmdb', '103', 'Night of the Living Dead', 1968, 'public_domain', 'US',
   'The 1968 film is widely documented as entering the US public domain after its original release omitted a copyright notice. This is a title-level eligibility record only; individual files still require identity, format, size and availability verification.',
   'https://publicdomainreview.org/essay/night-of-the-living-dead/');
