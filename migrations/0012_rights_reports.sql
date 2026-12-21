CREATE TABLE IF NOT EXISTS rights_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_type TEXT NOT NULL CHECK (report_type IN ('copyright','counter_notice')),
  original_report_id INTEGER REFERENCES rights_reports(id),
  moviefinder_url TEXT, source_url TEXT,
  work_title TEXT NOT NULL, reporter_name TEXT NOT NULL, reporter_contact TEXT NOT NULL,
  authority_evidence TEXT NOT NULL, signed_statement TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('moviefinder_file','external_source','title_listing')),
  provider TEXT, provider_item_id TEXT, file_id INTEGER REFERENCES approved_media_files(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','under_review','disabled','restored','rejected')),
  reviewer_notes TEXT, action_taken TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_rights_reports_status_created ON rights_reports(status,created_at);
CREATE INDEX IF NOT EXISTS idx_rights_reports_file ON rights_reports(file_id);
CREATE INDEX IF NOT EXISTS idx_rights_reports_provider_item ON rights_reports(provider,provider_item_id);
CREATE TABLE IF NOT EXISTS rights_report_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, report_id INTEGER NOT NULL REFERENCES rights_reports(id),
  event_type TEXT NOT NULL, previous_status TEXT, new_status TEXT, reviewer TEXT, notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_rights_report_events_report ON rights_report_events(report_id,created_at);
CREATE TABLE IF NOT EXISTS rights_source_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, report_id INTEGER NOT NULL REFERENCES rights_reports(id),
  provider TEXT NOT NULL, provider_item_id TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(report_id,provider,provider_item_id)
);
CREATE INDEX IF NOT EXISTS idx_rights_source_blocks_active ON rights_source_blocks(provider,provider_item_id,active);
ALTER TABLE approved_media_files ADD COLUMN disabled_at TEXT;