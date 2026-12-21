-- Immutable daily snapshots for long-term Control Room reporting.
CREATE TABLE IF NOT EXISTS daily_reports (
  report_date TEXT PRIMARY KEY,
  total_events INTEGER NOT NULL DEFAULT 0,
  unique_sessions INTEGER NOT NULL DEFAULT 0,
  api_total INTEGER NOT NULL DEFAULT 0,
  api_not_blocked INTEGER NOT NULL DEFAULT 0,
  api_rejected INTEGER NOT NULL DEFAULT 0,
  rate_limit_blocks INTEGER NOT NULL DEFAULT 0,
  unique_blocked_clients INTEGER NOT NULL DEFAULT 0,
  filtered_automated_events INTEGER NOT NULL DEFAULT 0,
  event_breakdown_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_daily_reports_date ON daily_reports(report_date DESC);
