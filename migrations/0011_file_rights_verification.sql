-- Store the license and file-level verification evidence that justified each approval.
ALTER TABLE approved_media_files ADD COLUMN license_type TEXT;
ALTER TABLE approved_media_files ADD COLUMN license_url TEXT;
ALTER TABLE approved_media_files ADD COLUMN licensor_name TEXT;
ALTER TABLE approved_media_files ADD COLUMN rights_authority_url TEXT;
ALTER TABLE approved_media_files ADD COLUMN attribution_json TEXT;
ALTER TABLE approved_media_files ADD COLUMN derivative_review_json TEXT;
ALTER TABLE approved_media_files ADD COLUMN file_verified_at TEXT;

CREATE INDEX IF NOT EXISTS idx_approved_media_files_license
  ON approved_media_files(license_type, file_verified_at);
