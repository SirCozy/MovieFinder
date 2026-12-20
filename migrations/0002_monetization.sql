-- Monetization foundation: auditable donations and controlled sponsor placements.
CREATE TABLE IF NOT EXISTS donations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  provider_reference TEXT NOT NULL UNIQUE,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'NGN',
  donor_email TEXT NOT NULL,
  payment_status TEXT NOT NULL CHECK (payment_status IN ('pending', 'success', 'failed')),
  provider_transaction_id TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_donations_status_created ON donations(payment_status, created_at);

CREATE TABLE IF NOT EXISTS sponsor_placements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  placement_key TEXT NOT NULL UNIQUE,
  sponsor_name TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'Sponsored',
  creative_url TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  is_enabled INTEGER NOT NULL DEFAULT 0 CHECK (is_enabled IN (0, 1)),
  starts_at TEXT,
  ends_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sponsor_placements_enabled ON sponsor_placements(is_enabled);

CREATE TABLE IF NOT EXISTS donation_rate_limits (
  ip_hash TEXT PRIMARY KEY,
  window_started_at TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0)
);
