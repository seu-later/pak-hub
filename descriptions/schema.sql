CREATE TABLE IF NOT EXISTS pak_analysis (
  sha256 TEXT PRIMARY KEY,
  base_key TEXT NOT NULL,
  retry_at INTEGER,
  description TEXT,
  evidence TEXT,
  status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pak_analysis_budget (
  day TEXT PRIMARY KEY,
  calls INTEGER NOT NULL
);
