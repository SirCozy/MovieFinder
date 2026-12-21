-- Hourly API request totals and filtered automated analytics events.
-- No raw IP addresses or full user-agent strings are stored.
CREATE TABLE IF NOT EXISTS api_traffic_hourly (
  hour_bucket TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  total_requests INTEGER NOT NULL DEFAULT 0 CHECK (total_requests >= 0),
  allowed_requests INTEGER NOT NULL DEFAULT 0 CHECK (allowed_requests >= 0),
  blocked_requests INTEGER NOT NULL DEFAULT 0 CHECK (blocked_requests >= 0),
  PRIMARY KEY (hour_bucket, endpoint)
);
CREATE INDEX IF NOT EXISTS idx_api_traffic_hourly_bucket ON api_traffic_hourly(hour_bucket);

CREATE TABLE IF NOT EXISTS analytics_filtered_events (
  hour_bucket TEXT NOT NULL,
  client_type TEXT NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 0 CHECK (event_count >= 0),
  last_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (hour_bucket, client_type)
);
CREATE INDEX IF NOT EXISTS idx_analytics_filtered_bucket ON analytics_filtered_events(hour_bucket);
