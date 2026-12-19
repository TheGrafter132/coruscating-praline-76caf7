-- Perfect Clean permanent central database (Netlify Database / Postgres)
-- Safe to run repeatedly. Existing records are not deleted by this migration.
CREATE TABLE IF NOT EXISTS shifts (
  team INTEGER NOT NULL,
  member TEXT NOT NULL,
  date TEXT NOT NULL,
  clock_in TEXT DEFAULT '',
  clock_out TEXT DEFAULT '',
  hours DOUBLE PRECISION DEFAULT 0,
  absent INTEGER DEFAULT 0,
  in_loc TEXT DEFAULT '',
  out_loc TEXT DEFAULT '',
  updated_at TEXT DEFAULT '',
  PRIMARY KEY (team, member, date)
);

CREATE TABLE IF NOT EXISTS shift_submissions (
  id SERIAL PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  team INTEGER NOT NULL,
  member TEXT NOT NULL,
  date TEXT NOT NULL,
  clock_in TEXT DEFAULT '',
  clock_out TEXT DEFAULT '',
  hours DOUBLE PRECISION DEFAULT 0,
  absent INTEGER DEFAULT 0,
  in_loc TEXT DEFAULT '',
  out_loc TEXT DEFAULT '',
  status TEXT DEFAULT '',
  source TEXT DEFAULT '',
  payload_json TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS amendments (
  id SERIAL PRIMARY KEY,
  team INTEGER NOT NULL,
  member TEXT NOT NULL,
  date TEXT NOT NULL,
  original_in TEXT DEFAULT '',
  original_out TEXT DEFAULT '',
  original_hours DOUBLE PRECISION DEFAULT 0,
  original_absent INTEGER DEFAULT 0,
  amended_in TEXT DEFAULT '',
  amended_out TEXT DEFAULT '',
  amended_hours DOUBLE PRECISION DEFAULT 0,
  amended_absent INTEGER DEFAULT 0,
  manager TEXT NOT NULL,
  reason TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  idempotency_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  team INTEGER NOT NULL,
  member TEXT NOT NULL,
  date TEXT NOT NULL,
  original_in TEXT DEFAULT '',
  original_out TEXT DEFAULT '',
  original_hours DOUBLE PRECISION DEFAULT 0,
  original_absent INTEGER DEFAULT 0,
  new_in TEXT DEFAULT '',
  new_out TEXT DEFAULT '',
  new_hours DOUBLE PRECISION DEFAULT 0,
  new_absent INTEGER DEFAULT 0,
  manager TEXT DEFAULT '',
  reason TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  idempotency_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT DEFAULT '',
  version INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS app_records (
  id TEXT PRIMARY KEY,
  record_type TEXT NOT NULL,
  team INTEGER DEFAULT 0,
  title TEXT DEFAULT '',
  data_json TEXT NOT NULL,
  version INTEGER DEFAULT 1,
  deleted_at TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS app_record_history (
  id SERIAL PRIMARY KEY,
  record_id TEXT NOT NULL,
  record_type TEXT NOT NULL,
  action TEXT NOT NULL,
  data_json TEXT DEFAULT '',
  version INTEGER DEFAULT 1,
  created_at TEXT NOT NULL,
  created_by TEXT DEFAULT '',
  idempotency_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  team INTEGER NOT NULL,
  member TEXT NOT NULL,
  month TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  hours DOUBLE PRECISION DEFAULT 0,
  rate DOUBLE PRECISION DEFAULT 0,
  amount DOUBLE PRECISION DEFAULT 0,
  invoice_number TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  status TEXT DEFAULT 'submitted',
  submitted_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shifts_date_team ON shifts(date, team);
CREATE INDEX IF NOT EXISTS idx_submissions_team_date ON shift_submissions(team, date, member);
CREATE INDEX IF NOT EXISTS idx_amendments_team_date ON amendments(team, date, member);
CREATE INDEX IF NOT EXISTS idx_audit_team_date ON audit_log(team, date, member);
CREATE INDEX IF NOT EXISTS idx_records_type_team ON app_records(record_type, team);
CREATE INDEX IF NOT EXISTS idx_invoices_team_month ON invoices(team, month, member);
