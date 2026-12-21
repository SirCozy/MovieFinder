-- Shared, file-level approvals for movies, TV and anime.
ALTER TABLE rights_reviews ADD COLUMN media_type TEXT NOT NULL DEFAULT 'movie';
ALTER TABLE rights_reviews ADD COLUMN provider TEXT;
ALTER TABLE rights_reviews ADD COLUMN external_id TEXT;
ALTER TABLE rights_reviews ADD COLUMN episode_label TEXT;

CREATE INDEX IF NOT EXISTS idx_rights_reviews_media_external
  ON rights_reviews(media_type, provider, external_id, review_status, availability_status);

CREATE TABLE IF NOT EXISTS approved_media_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  review_id INTEGER NOT NULL REFERENCES rights_reviews(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  format TEXT,
  size_bytes INTEGER CHECK (size_bytes IS NULL OR size_bytes > 0),
  checksum TEXT,
  episode_label TEXT,
  download_count INTEGER NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(review_id, filename)
);
CREATE INDEX IF NOT EXISTS idx_approved_media_files_review
  ON approved_media_files(review_id);

-- Preserve previously approved files while moving delivery to the redirect endpoint.
INSERT OR IGNORE INTO approved_media_files (review_id, filename, episode_label)
SELECT r.id, trim(j.value), r.episode_label
FROM rights_reviews r,
  json_each(CASE WHEN json_valid(r.evidence_json) THEN r.evidence_json ELSE '{}' END, '$.approved_file_names') j
WHERE r.review_status='approved'
  AND r.availability_status='free_verified'
  AND json_type(r.evidence_json, '$.approved_file_names')='array'
  AND trim(j.value) <> '';
