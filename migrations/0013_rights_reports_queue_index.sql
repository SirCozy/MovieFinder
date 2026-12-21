CREATE INDEX IF NOT EXISTS idx_rights_reports_type_status_created
  ON rights_reports(report_type, status, created_at DESC);
