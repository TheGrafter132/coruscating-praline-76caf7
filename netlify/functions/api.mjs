// Perfect Clean - Netlify Function + Netlify Database permanent API
// Static HTML is served from ./public. Central records are written server-side
// to Netlify Database (Postgres). No database credentials are exposed to the
// browser. Manager secret: MANAGER_PIN and/or ADMIN_TOKEN environment variable.

import { getDatabase } from "@netlify/database";

const TEAMS = {
  1: ["Nicu", "Mirabella"],
  2: ["Mihaela", "Nicolae"],
  3: ["John", "Biblica"],
  4: ["Mihaita", "Somna"],
  5: ["Tiberiu", "Constansa"],
  6: ["Tester 1", "Tester 2"], // Test Crew - for trying the clock in/out in the field
};
const DELETIONS_KEY = "data-deletions";
const IN_LOCATIONS = new Set(["", "First Job Arrival", "Tipping Site"]);
const OUT_LOCATIONS = new Set(["", "Last Job", "Tipping Site", "First Job Arrival"]);
const RECORD_TYPES = new Set(["staff", "team", "vehicle", "job", "allocation", "note", "form", "invoice"]);
const TABLES = ["shifts", "shift_submissions", "amendments", "audit_log", "app_settings", "app_records", "app_record_history", "invoices"];

let ensurePromise = null;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function envValue(name) {
  try {
    if (globalThis.Netlify?.env?.get) return globalThis.Netlify.env.get(name) || "";
  } catch {}
  return process.env[name] || "";
}

async function ensureTables(db) {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      const statements = [
        `CREATE TABLE IF NOT EXISTS shifts (
          team INTEGER NOT NULL, member TEXT NOT NULL, date TEXT NOT NULL,
          clock_in TEXT DEFAULT '', clock_out TEXT DEFAULT '', hours DOUBLE PRECISION DEFAULT 0,
          absent INTEGER DEFAULT 0, in_loc TEXT DEFAULT '', out_loc TEXT DEFAULT '',
          updated_at TEXT DEFAULT '', PRIMARY KEY (team, member, date))`,
        `CREATE TABLE IF NOT EXISTS shift_submissions (
          id SERIAL PRIMARY KEY,
          idempotency_key TEXT UNIQUE NOT NULL,
          team INTEGER NOT NULL, member TEXT NOT NULL, date TEXT NOT NULL,
          clock_in TEXT DEFAULT '', clock_out TEXT DEFAULT '', hours DOUBLE PRECISION DEFAULT 0,
          absent INTEGER DEFAULT 0, in_loc TEXT DEFAULT '', out_loc TEXT DEFAULT '',
          status TEXT DEFAULT '', source TEXT DEFAULT '', payload_json TEXT DEFAULT '',
          created_at TEXT NOT NULL)`,
        `CREATE TABLE IF NOT EXISTS amendments (
          id SERIAL PRIMARY KEY,
          team INTEGER NOT NULL, member TEXT NOT NULL, date TEXT NOT NULL,
          original_in TEXT DEFAULT '', original_out TEXT DEFAULT '', original_hours DOUBLE PRECISION DEFAULT 0, original_absent INTEGER DEFAULT 0,
          amended_in TEXT DEFAULT '', amended_out TEXT DEFAULT '', amended_hours DOUBLE PRECISION DEFAULT 0, amended_absent INTEGER DEFAULT 0,
          manager TEXT NOT NULL, reason TEXT DEFAULT '', created_at TEXT NOT NULL,
          idempotency_key TEXT UNIQUE)`,
        `CREATE TABLE IF NOT EXISTS audit_log (
          id SERIAL PRIMARY KEY,
          event_type TEXT NOT NULL, team INTEGER NOT NULL, member TEXT NOT NULL, date TEXT NOT NULL,
          original_in TEXT DEFAULT '', original_out TEXT DEFAULT '', original_hours DOUBLE PRECISION DEFAULT 0, original_absent INTEGER DEFAULT 0,
          new_in TEXT DEFAULT '', new_out TEXT DEFAULT '', new_hours DOUBLE PRECISION DEFAULT 0, new_absent INTEGER DEFAULT 0,
          manager TEXT DEFAULT '', reason TEXT DEFAULT '', created_at TEXT NOT NULL,
          idempotency_key TEXT UNIQUE)`,
        `CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY, value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL, updated_by TEXT DEFAULT '', version INTEGER DEFAULT 1)`,
        `CREATE TABLE IF NOT EXISTS app_records (
          id TEXT PRIMARY KEY, record_type TEXT NOT NULL, team INTEGER DEFAULT 0,
          title TEXT DEFAULT '', data_json TEXT NOT NULL, version INTEGER DEFAULT 1,
          deleted_at TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          updated_by TEXT DEFAULT '')`,
        `CREATE TABLE IF NOT EXISTS app_record_history (
          id SERIAL PRIMARY KEY,
          record_id TEXT NOT NULL, record_type TEXT NOT NULL, action TEXT NOT NULL,
          data_json TEXT DEFAULT '', version INTEGER DEFAULT 1,
          created_at TEXT NOT NULL, created_by TEXT DEFAULT '', idempotency_key TEXT UNIQUE)`,
        `CREATE TABLE IF NOT EXISTS invoices (
          id SERIAL PRIMARY KEY,
          idempotency_key TEXT UNIQUE NOT NULL,
          team INTEGER NOT NULL, member TEXT NOT NULL, month TEXT NOT NULL,
          period_start TEXT NOT NULL, period_end TEXT NOT NULL,
          hours DOUBLE PRECISION DEFAULT 0, rate DOUBLE PRECISION DEFAULT 0, amount DOUBLE PRECISION DEFAULT 0,
          invoice_number TEXT DEFAULT '', notes TEXT DEFAULT '',
          status TEXT DEFAULT 'submitted', submitted_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
        `CREATE INDEX IF NOT EXISTS idx_shifts_date_team ON shifts(date, team)`,
        `CREATE INDEX IF NOT EXISTS idx_submissions_team_date ON shift_submissions(team, date, member)`,
        `CREATE INDEX IF NOT EXISTS idx_amendments_team_date ON amendments(team, date, member)`,
        `CREATE INDEX IF NOT EXISTS idx_audit_team_date ON audit_log(team, date, member)`,
        `CREATE INDEX IF NOT EXISTS idx_records_type_team ON app_records(record_type, team)`,
        `CREATE INDEX IF NOT EXISTS idx_invoices_team_month ON invoices(team, month, member)`,
      ];
      for (const sql of statements) await db.sql.unsafe(sql);
      return true;
    })().catch((error) => {
      ensurePromise = null;
      throw error;
    });
  }
  return ensurePromise;
}

function managerConfigured() {
  return !!(envValue("MANAGER_PIN") || envValue("ADMIN_TOKEN"));
}
function managerOk(request) {
  if (!managerConfigured()) return false;
  const pin = request.headers.get("x-manager-pin") || "";
  const token = request.headers.get("x-admin-token") || "";
  const managerPin = envValue("MANAGER_PIN");
  const adminToken = envValue("ADMIN_TOKEN");
  return (!!managerPin && pin === managerPin) ||
    (!!adminToken && (token === adminToken || pin === adminToken));
}
function managerGate(request) {
  if (!managerConfigured()) {
    return json({ error: "Manager secret not configured. Set MANAGER_PIN in Netlify Site configuration > Environment variables, then redeploy." }, 503);
  }
  if (!managerOk(request)) return json({ error: "Manager PIN required or incorrect" }, 401);
  return null;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function validTime(value) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(value || ""); }
function calcHours(a, b) {
  if (!validTime(a) || !validTime(b)) return 0;
  const ap = a.split(":"), bp = b.split(":");
  const mins = (+bp[0] * 60 + +bp[1]) - (+ap[0] * 60 + +ap[1]);
  return mins > 0 ? Math.round((mins / 60) * 100) / 100 : 0;
}
async function hashKey(prefix, value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return `${prefix}:${hex}`;
  } catch {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    return `${prefix}:fnv${(h >>> 0).toString(16)}-${text.length}`;
  }
}
function cleanKey(value, fallback) {
  const key = String(value || "").trim().slice(0, 220);
  return key || fallback;
}
function parseJson(value, fallback) { try { return JSON.parse(value || ""); } catch { return fallback; } }

function mapShift(r) {
  const absent = !!Number(r.absent || 0);
  const clockIn = r.clock_in || "", clockOut = r.clock_out || "";
  return {
    team: Number(r.team), teamName: "Team " + r.team, member: r.member, date: r.date,
    in: clockIn, out: clockOut, hours: Number(r.hours || 0), absent,
    inloc: r.in_loc || "", outloc: r.out_loc || "", updated_at: r.updated_at || "",
    status: absent ? "absent" : clockIn && clockOut ? "complete" : clockIn ? "clocked_in" : clockOut ? "clocked_out_only" : "empty",
  };
}
function mapAmendment(r) {
  return {
    id: Number(r.id), team: Number(r.team), teamName: "Team " + r.team, member: r.member, date: r.date,
    originalIn: r.original_in || "", originalOut: r.original_out || "", originalHours: Number(r.original_hours || 0), originalAbsent: !!Number(r.original_absent || 0),
    amendedIn: r.amended_in || "", amendedOut: r.amended_out || "", amendedHours: Number(r.amended_hours || 0), amendedAbsent: !!Number(r.amended_absent || 0),
    in: r.amended_in || "", out: r.amended_out || "", hours: Number(r.amended_hours || 0), absent: !!Number(r.amended_absent || 0),
    manager: r.manager || "", reason: r.reason || "", created_at: r.created_at || "",
    idempotencyKey: r.idempotency_key || "",
  };
}
function mapAudit(r) {
  return {
    id: Number(r.id), eventType: r.event_type, team: Number(r.team), teamName: "Team " + r.team, member: r.member, date: r.date,
    originalIn: r.original_in || "", originalOut: r.original_out || "", originalHours: Number(r.original_hours || 0), originalAbsent: !!Number(r.original_absent || 0),
    newIn: r.new_in || "", newOut: r.new_out || "", newHours: Number(r.new_hours || 0), newAbsent: !!Number(r.new_absent || 0),
    manager: r.manager || "", reason: r.reason || "", created_at: r.created_at || "",
  };
}
function mapSetting(r) {
  return { key: r.key, value: parseJson(r.value_json, {}), updated_at: r.updated_at, updated_by: r.updated_by || "", version: Number(r.version || 1) };
}
function mapRecord(r) {
  return {
    id: r.id, type: r.record_type, team: Number(r.team || 0), title: r.title || "",
    data: parseJson(r.data_json, {}), version: Number(r.version || 1),
    deleted_at: r.deleted_at || "", created_at: r.created_at, updated_at: r.updated_at, updated_by: r.updated_by || "",
  };
}
function mapInvoice(r) {
  return {
    id: Number(r.id), team: Number(r.team), teamName: "Team " + r.team, member: r.member, month: r.month,
    periodStart: r.period_start, periodEnd: r.period_end,
    hours: Number(r.hours || 0), rate: Number(r.rate || 0), amount: Number(r.amount || 0),
    invoiceNumber: r.invoice_number || "", notes: r.notes || "", status: r.status || "submitted",
    submitted_at: r.submitted_at || "", updated_at: r.updated_at || "",
    idempotencyKey: r.idempotency_key || "",
  };
}

async function getOriginal(db, team, member, date) {
  const rows = await db.sql`SELECT * FROM shifts WHERE team = ${team} AND member = ${member} AND date = ${date} LIMIT 1`;
  return rows[0] || null;
}
async function getLatestAmendment(db, team, member, date) {
  const rows = await db.sql`SELECT * FROM amendments WHERE team = ${team} AND member = ${member} AND date = ${date} ORDER BY id DESC LIMIT 1`;
  return rows[0] || null;
}
async function insertAudit(db, ev) {
  await db.sql`
    INSERT INTO audit_log
      (event_type, team, member, date, original_in, original_out, original_hours, original_absent,
       new_in, new_out, new_hours, new_absent, manager, reason, created_at, idempotency_key)
    VALUES (${ev.eventType}, ${ev.team}, ${ev.member}, ${ev.date},
      ${ev.originalIn || ""}, ${ev.originalOut || ""}, ${Number(ev.originalHours || 0)}, ${ev.originalAbsent ? 1 : 0},
      ${ev.newIn || ""}, ${ev.newOut || ""}, ${Number(ev.newHours || 0)}, ${ev.newAbsent ? 1 : 0},
      ${ev.manager || ""}, ${ev.reason || ""}, ${ev.created_at}, ${ev.idempotencyKey || null})
    ON CONFLICT (idempotency_key) DO NOTHING`;
}
async function tableCounts(db) {
  const counts = {};
  for (const table of TABLES) {
    const rows = await db.sql.unsafe(`SELECT COUNT(*)::int AS n FROM ${table}`);
    counts[table] = Number(rows[0]?.n || 0);
  }
  return counts;
}

async function handleHealth(db) {
  await ensureTables(db);
  return json({
    ok: true,
    database: "Netlify Database",
    binding: "Netlify Database",
    managerConfigured: managerConfigured(),
    counts: await tableCounts(db),
    serverTime: new Date().toISOString(),
  });
}

async function handleGetShifts(request, db) {
  const gate = managerGate(request); if (gate) return gate;
  await ensureTables(db);
  const shifts = await db.sql`SELECT * FROM shifts ORDER BY date DESC, team ASC, member ASC`;
  const amendments = await db.sql`SELECT * FROM amendments ORDER BY id ASC`;
  const audit = await db.sql`SELECT * FROM audit_log ORDER BY id DESC LIMIT 2000`;
  const settings = await db.sql`SELECT * FROM app_settings ORDER BY key ASC`;
  const records = await db.sql`SELECT * FROM app_records WHERE deleted_at = '' ORDER BY record_type ASC, updated_at DESC`;
  return json({
    ok: true, database: "Netlify Database", counts: await tableCounts(db),
    shifts: shifts.map(mapShift),
    amendments: amendments.map(mapAmendment),
    audit: audit.map(mapAudit).reverse(),
    settings: settings.map(mapSetting),
    records: records.map(mapRecord),
    serverTime: new Date().toISOString(),
  });
}

async function handlePostShifts(request, db) {
  await ensureTables(db);
  let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const team = Number(body.team), date = String(body.date || "");
  const shifts = Array.isArray(body.shifts) ? body.shifts : [];
  const source = String(body.source || "team-form").slice(0, 60);
  if (!TEAMS[team]) return json({ error: "Unknown team" }, 400);
  if (!validDate(date)) return json({ error: "Date must be a real YYYY-MM-DD date" }, 400);
  if (!shifts.length || shifts.length > 10) return json({ error: "No shifts supplied" }, 400);

  const prepared = [];
  for (const s of shifts) {
    const member = String(s.member || "");
    if (!TEAMS[team].includes(member)) return json({ error: "Unknown member for team: " + member }, 400);
    const absent = s.absent ? 1 : 0;
    const isVoid = !!(s.void || s.deleted);
    const clockIn = absent || isVoid ? "" : String(s.in || s.clock_in || "");
    const clockOut = absent || isVoid ? "" : String(s.out || s.clock_out || "");
    if (clockIn && !validTime(clockIn)) return json({ error: "Clock in must be HH:MM" }, 400);
    if (clockOut && !validTime(clockOut)) return json({ error: "Clock out must be HH:MM" }, 400);
    if (!absent && !isVoid && !clockIn && !clockOut) return json({ error: "Clock in, clock out, absent, or void is required" }, 400);
    const inLoc = absent || isVoid ? "" : String(s.inloc || s.in_loc || "").slice(0, 80);
    const outLoc = absent || isVoid ? "" : String(s.outloc || s.out_loc || "").slice(0, 80);
    if (!IN_LOCATIONS.has(inLoc)) return json({ error: "Unknown clock in location" }, 400);
    if (!OUT_LOCATIONS.has(outLoc)) return json({ error: "Unknown clock out location" }, 400);
    const hours = absent || isVoid ? 0 : calcHours(clockIn, clockOut);
    const status = isVoid ? "void" : absent ? "absent" : clockIn && clockOut ? "complete" : clockIn ? "clocked_in" : "clocked_out_only";
    const canonical = { team, member, date, clockIn, clockOut, hours, absent, inLoc, outLoc, status };
    const idempotencyKey = cleanKey(s.idempotencyKey || s.clientMutationId, await hashKey("shift", canonical));
    prepared.push({ member, absent, isVoid, clockIn, clockOut, inLoc, outLoc, hours, status, canonical, idempotencyKey });
  }

  const now = new Date().toISOString();
  let saved = 0, duplicates = 0, voided = 0, stale = 0;
  const results = [];
  const deletions = await getDeletions(db);
  const queuedAt = String(body.queuedAt || "");
  for (const row of prepared) {
    if (queuedAt && deletions.some((d) => d.at > queuedAt && deletionCovers(d, team, row.member, date))) {
      stale++; results.push({ member: row.member, status: row.status, duplicate: true, staleBeforeReset: true }); continue;
    }
    const existingRows = await db.sql`SELECT * FROM shift_submissions WHERE idempotency_key = ${row.idempotencyKey} LIMIT 1`;
    if (existingRows[0]) { duplicates++; results.push({ member: row.member, status: row.status, duplicate: true }); continue; }
    const prev = await getOriginal(db, team, row.member, date);
    const sameAsCurrent = prev && !row.isVoid &&
      (prev.clock_in || "") === row.clockIn && (prev.clock_out || "") === row.clockOut &&
      Number(prev.hours || 0) === row.hours && Number(prev.absent || 0) === row.absent &&
      (prev.in_loc || "") === row.inLoc && (prev.out_loc || "") === row.outLoc;
    if (sameAsCurrent) { duplicates++; results.push({ member: row.member, status: row.status, duplicate: true }); continue; }
    if (row.isVoid && !prev) { duplicates++; results.push({ member: row.member, status: row.status, duplicate: true }); continue; }

    const inserted = await db.sql`
      INSERT INTO shift_submissions
        (idempotency_key, team, member, date, clock_in, clock_out, hours, absent, in_loc, out_loc, status, source, payload_json, created_at)
      VALUES (${row.idempotencyKey}, ${team}, ${row.member}, ${date}, ${row.clockIn}, ${row.clockOut}, ${row.hours}, ${row.absent},
        ${row.inLoc}, ${row.outLoc}, ${row.status}, ${source}, ${JSON.stringify(row.canonical)}, ${now})
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id`;
    if (!inserted[0]) { duplicates++; results.push({ member: row.member, status: row.status, duplicate: true }); continue; }

    if (row.isVoid) {
      await db.sql`DELETE FROM shifts WHERE team = ${team} AND member = ${row.member} AND date = ${date}`;
      voided++;
    } else {
      await db.sql`
        INSERT INTO shifts (team, member, date, clock_in, clock_out, hours, absent, in_loc, out_loc, updated_at)
        VALUES (${team}, ${row.member}, ${date}, ${row.clockIn}, ${row.clockOut}, ${row.hours}, ${row.absent}, ${row.inLoc}, ${row.outLoc}, ${now})
        ON CONFLICT (team, member, date) DO UPDATE SET
          clock_in = EXCLUDED.clock_in, clock_out = EXCLUDED.clock_out, hours = EXCLUDED.hours,
          absent = EXCLUDED.absent, in_loc = EXCLUDED.in_loc, out_loc = EXCLUDED.out_loc,
          updated_at = EXCLUDED.updated_at`;
    }
    await insertAudit(db, {
      eventType: row.isVoid ? "team_void" : prev ? "team_resubmission" : "team_submission",
      team, member: row.member, date,
      originalIn: prev ? prev.clock_in : "", originalOut: prev ? prev.clock_out : "",
      originalHours: prev ? prev.hours : 0, originalAbsent: prev ? prev.absent : 0,
      newIn: row.clockIn, newOut: row.clockOut, newHours: row.hours, newAbsent: row.absent,
      manager: "Team " + team + " autosave", reason: row.status, created_at: now,
      idempotencyKey: "audit:" + row.idempotencyKey,
    });
    saved++; results.push({ member: row.member, status: row.status, duplicate: false });
  }
  return json({ ok: true, database: "Netlify Database", saved, duplicates, voided, stale, team, date, results, serverTime: now });
}

async function handleGetAmendments(request, db) {
  await ensureTables(db);
  const url = new URL(request.url);
  const team = Number(url.searchParams.get("team") || 0);
  let shifts, amendments, settings;
  if (TEAMS[team]) {
    shifts = await db.sql`SELECT * FROM shifts WHERE team = ${team} ORDER BY date DESC, member ASC`;
    amendments = await db.sql`SELECT * FROM amendments WHERE team = ${team} ORDER BY id ASC`;
    settings = await db.sql`SELECT * FROM app_settings WHERE key IN (${`team-${team}-pay-cycle`}, ${`team-${team}-invoice-rates`}, ${DELETIONS_KEY})`;
  } else {
    const gate = managerGate(request); if (gate) return gate;
    shifts = await db.sql`SELECT * FROM shifts ORDER BY date DESC, team ASC, member ASC`;
    amendments = await db.sql`SELECT * FROM amendments ORDER BY id ASC`;
    settings = await db.sql`SELECT * FROM app_settings ORDER BY key ASC`;
  }
  return json({
    ok: true, database: "Netlify Database",
    shifts: shifts.map(mapShift),
    amendments: amendments.map(mapAmendment),
    settings: settings.map(mapSetting),
    serverTime: new Date().toISOString(),
  });
}

async function handlePostAmendment(request, db) {
  const gate = managerGate(request); if (gate) return gate;
  await ensureTables(db);
  let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const team = Number(body.team), member = String(body.member || ""), date = String(body.date || "");
  const manager = String(body.manager || "").trim().slice(0, 80);
  const reason = String(body.reason || "").trim().slice(0, 300);
  if (!TEAMS[team] || !TEAMS[team].includes(member)) return json({ error: "Unknown team/member" }, 400);
  if (!validDate(date)) return json({ error: "Date must be a real YYYY-MM-DD date" }, 400);
  if (!manager) return json({ error: "Manager name required" }, 400);
  const absent = body.absent ? 1 : 0;
  const amendedIn = absent ? "" : String(body.amendedIn || body.in || "");
  const amendedOut = absent ? "" : String(body.amendedOut || body.out || "");
  if (!absent && (!validTime(amendedIn) || !validTime(amendedOut))) return json({ error: "Amended clock in/out must be HH:MM" }, 400);
  let amendedHours = absent ? 0 : (body.amendedHours !== undefined && body.amendedHours !== "" ? Number(body.amendedHours) : calcHours(amendedIn, amendedOut));
  if (!Number.isFinite(amendedHours) || amendedHours < 0 || amendedHours > 24) return json({ error: "Amended hours out of range" }, 400);
  amendedHours = Math.round(amendedHours * 100) / 100;

  const original = await getOriginal(db, team, member, date);
  const prevAmend = await getLatestAmendment(db, team, member, date);
  const canonical = { team, member, date, amendedIn, amendedOut, amendedHours, absent, manager, reason, previousAmendmentId: prevAmend?.id || 0 };
  const idempotencyKey = cleanKey(body.idempotencyKey || body.clientMutationId, await hashKey("amendment", canonical));
  const existingRows = await db.sql`SELECT * FROM amendments WHERE idempotency_key = ${idempotencyKey} LIMIT 1`;
  if (existingRows[0]) return json({ ok: true, duplicate: true, amendment: mapAmendment(existingRows[0]), serverTime: new Date().toISOString() });

  const now = new Date().toISOString();
  const oIn = original ? original.clock_in : "", oOut = original ? original.clock_out : "";
  const oHrs = original ? Number(original.hours || 0) : 0, oAbs = original ? Number(original.absent || 0) : 0;
  const inserted = await db.sql`
    INSERT INTO amendments
      (team, member, date, original_in, original_out, original_hours, original_absent,
       amended_in, amended_out, amended_hours, amended_absent, manager, reason, created_at, idempotency_key)
    VALUES (${team}, ${member}, ${date}, ${oIn}, ${oOut}, ${oHrs}, ${oAbs},
      ${amendedIn}, ${amendedOut}, ${amendedHours}, ${absent}, ${manager}, ${reason}, ${now}, ${idempotencyKey})
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING *`;
  if (!inserted[0]) {
    const rows = await db.sql`SELECT * FROM amendments WHERE idempotency_key = ${idempotencyKey} LIMIT 1`;
    return json({ ok: true, duplicate: true, amendment: rows[0] ? mapAmendment(rows[0]) : null, serverTime: now });
  }
  await insertAudit(db, {
    eventType: "management_amendment", team, member, date,
    originalIn: prevAmend ? prevAmend.amended_in : oIn, originalOut: prevAmend ? prevAmend.amended_out : oOut,
    originalHours: prevAmend ? prevAmend.amended_hours : oHrs, originalAbsent: prevAmend ? prevAmend.amended_absent : oAbs,
    newIn: amendedIn, newOut: amendedOut, newHours: amendedHours, newAbsent: absent,
    manager, reason, created_at: now, idempotencyKey: "audit:" + idempotencyKey,
  });
  return json({ ok: true, duplicate: false, amendment: mapAmendment(inserted[0]), serverTime: now });
}

async function handleSettings(request, db) {
  await ensureTables(db);
  const url = new URL(request.url);
  if (request.method === "GET") {
    const key = String(url.searchParams.get("key") || "");
    const team = Number(url.searchParams.get("team") || 0);
    let rows;
    if (key) {
      if (!/^team-[1-6]-(pay-cycle|invoice-rates)$/.test(key)) { const gate = managerGate(request); if (gate) return gate; }
      rows = await db.sql`SELECT * FROM app_settings WHERE key = ${key}`;
    } else if (TEAMS[team]) {
      rows = await db.sql`SELECT * FROM app_settings WHERE key = ${`team-${team}-pay-cycle`}`;
    } else {
      const gate = managerGate(request); if (gate) return gate;
      rows = await db.sql`SELECT * FROM app_settings ORDER BY key ASC`;
    }
    return json({ ok: true, settings: rows.map(mapSetting), serverTime: new Date().toISOString() });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const key = String(body.key || "").trim();
  if (!/^[a-z0-9][a-z0-9-]{2,80}$/.test(key)) return json({ error: "Invalid setting key" }, 400);
  const isTeamPayCycle = /^team-[1-6]-(pay-cycle|invoice-rates)$/.test(key);
  if (!isTeamPayCycle) { const gate = managerGate(request); if (gate) return gate; }
  if (!body.value || typeof body.value !== "object" || Array.isArray(body.value)) return json({ error: "Setting value must be an object" }, 400);
  const valueJson = JSON.stringify(body.value);
  if (valueJson.length > 10000) return json({ error: "Setting value too large" }, 400);
  if (/^team-[1-6]-pay-cycle$/.test(key)) {
    const { start, end, paid } = body.value;
    if (!validDate(start) || !validDate(end) || (paid && !validDate(paid))) return json({ error: "Pay cycle dates are invalid" }, 400);
  }
  if (/^team-[1-6]-invoice-rates$/.test(key)) {
    for (const rate of Object.values(body.value)) {
      if (!Number.isFinite(Number(rate)) || Number(rate) < 0 || Number(rate) > 1000) return json({ error: "Invoice rate out of range" }, 400);
    }
  }
  const now = new Date().toISOString();
  const updatedBy = String(body.updatedBy || (isTeamPayCycle ? "Team form" : "Manager")).slice(0, 80);
  const rows = await db.sql`
    INSERT INTO app_settings (key, value_json, updated_at, updated_by, version)
    VALUES (${key}, ${valueJson}, ${now}, ${updatedBy}, 1)
    ON CONFLICT (key) DO UPDATE SET
      value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at,
      updated_by = EXCLUDED.updated_by, version = app_settings.version + 1
    RETURNING *`;
  return json({ ok: true, setting: mapSetting(rows[0]), serverTime: now });
}

async function handleRecords(request, db) {
  const gate = managerGate(request); if (gate) return gate;
  await ensureTables(db);
  const url = new URL(request.url);
  if (request.method === "GET") {
    const type = String(url.searchParams.get("type") || "");
    const rows = type
      ? await db.sql`SELECT * FROM app_records WHERE record_type = ${type} AND deleted_at = '' ORDER BY updated_at DESC`
      : await db.sql`SELECT * FROM app_records WHERE deleted_at = '' ORDER BY record_type ASC, updated_at DESC`;
    return json({ ok: true, records: rows.map(mapRecord), serverTime: new Date().toISOString() });
  }
  let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const now = new Date().toISOString();
  const updatedBy = String(body.updatedBy || body.manager || "Manager").slice(0, 80);
  if (request.method === "DELETE") {
    const id = String(body.id || url.searchParams.get("id") || "");
    const existingRows = await db.sql`SELECT * FROM app_records WHERE id = ${id} LIMIT 1`;
    const existing = existingRows[0];
    if (!existing) return json({ error: "Record not found" }, 404);
    if (existing.deleted_at) return json({ ok: true, duplicate: true, record: mapRecord(existing) });
    const version = Number(existing.version || 1) + 1;
    const rows = await db.sql`
      UPDATE app_records SET deleted_at = ${now}, updated_at = ${now}, updated_by = ${updatedBy}, version = ${version}
      WHERE id = ${id} RETURNING *`;
    await db.sql`
      INSERT INTO app_record_history (record_id, record_type, action, data_json, version, created_at, created_by, idempotency_key)
      VALUES (${id}, ${existing.record_type}, ${"soft_delete"}, ${existing.data_json}, ${version}, ${now}, ${updatedBy},
        ${cleanKey(body.idempotencyKey, await hashKey("record-delete", { id, version }))})
      ON CONFLICT (idempotency_key) DO NOTHING`;
    return json({ ok: true, record: mapRecord(rows[0]), serverTime: now });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const type = String(body.type || body.record_type || "");
  if (!RECORD_TYPES.has(type)) return json({ error: "Unknown record type" }, 400);
  if (!body.data || typeof body.data !== "object" || Array.isArray(body.data)) return json({ error: "Record data must be an object" }, 400);
  const dataJson = JSON.stringify(body.data);
  if (dataJson.length > 30000) return json({ error: "Record data too large" }, 400);
  const id = String(body.id || `${type}-${crypto.randomUUID()}`).slice(0, 120);
  const team = Number(body.team || 0);
  const title = String(body.title || body.data.name || body.data.registration || body.data.title || "").slice(0, 160);
  const existingRows = await db.sql`SELECT * FROM app_records WHERE id = ${id} LIMIT 1`;
  const existing = existingRows[0] || null;
  if (existing && body.version !== undefined && Number(body.version) !== Number(existing.version || 1)) {
    return json({ error: "Record changed on another device. Refresh before saving.", record: mapRecord(existing) }, 409);
  }
  const version = existing ? Number(existing.version || 1) + 1 : 1;
  const idempotencyKey = cleanKey(body.idempotencyKey, await hashKey("record", { id, type, team, title, data: body.data, version }));
  const historyRows = await db.sql`SELECT * FROM app_record_history WHERE idempotency_key = ${idempotencyKey} LIMIT 1`;
  if (historyRows[0] && existing) return json({ ok: true, duplicate: true, record: mapRecord(existing), serverTime: now });

  let rows;
  if (existing) {
    rows = await db.sql`
      UPDATE app_records SET record_type = ${type}, team = ${team}, title = ${title}, data_json = ${dataJson},
        version = ${version}, deleted_at = '', updated_at = ${now}, updated_by = ${updatedBy}
      WHERE id = ${id} RETURNING *`;
  } else {
    rows = await db.sql`
      INSERT INTO app_records (id, record_type, team, title, data_json, version, deleted_at, created_at, updated_at, updated_by)
      VALUES (${id}, ${type}, ${team}, ${title}, ${dataJson}, ${version}, '', ${now}, ${now}, ${updatedBy})
      RETURNING *`;
  }
  await db.sql`
    INSERT INTO app_record_history (record_id, record_type, action, data_json, version, created_at, created_by, idempotency_key)
    VALUES (${id}, ${type}, ${existing ? "update" : "create"}, ${dataJson}, ${version}, ${now}, ${updatedBy}, ${idempotencyKey})
    ON CONFLICT (idempotency_key) DO NOTHING`;
  return json({ ok: true, duplicate: false, record: mapRecord(rows[0]), serverTime: now });
}

async function effectiveHoursForPeriod(db, team, member, start, end) {
  const shifts = await db.sql`
    SELECT * FROM shifts WHERE team = ${team} AND member = ${member} AND date >= ${start} AND date <= ${end}`;
  const amendments = await db.sql`
    SELECT * FROM amendments WHERE team = ${team} AND member = ${member} AND date >= ${start} AND date <= ${end} ORDER BY id ASC`;
  const byDate = {};
  for (const s of shifts) byDate[s.date] = { hours: Number(s.hours || 0), absent: !!Number(s.absent || 0) };
  for (const a of amendments) byDate[a.date] = { hours: Number(a.amended_hours || 0), absent: !!Number(a.amended_absent || 0) };
  const total = Object.values(byDate).reduce((sum, row) => sum + (row.absent ? 0 : Number(row.hours || 0)), 0);
  return Math.round(total * 100) / 100;
}

async function handleInvoices(request, db) {
  await ensureTables(db);
  const url = new URL(request.url);
  if (request.method === "GET") {
    const team = Number(url.searchParams.get("team") || 0);
    const month = String(url.searchParams.get("month") || "");
    let rows;
    if (TEAMS[team]) {
      rows = month
        ? await db.sql`SELECT * FROM invoices WHERE team = ${team} AND month = ${month} ORDER BY id DESC`
        : await db.sql`SELECT * FROM invoices WHERE team = ${team} ORDER BY id DESC LIMIT 200`;
    } else {
      const gate = managerGate(request); if (gate) return gate;
      rows = month
        ? await db.sql`SELECT * FROM invoices WHERE month = ${month} ORDER BY team ASC, member ASC, id DESC`
        : await db.sql`SELECT * FROM invoices ORDER BY id DESC LIMIT 500`;
    }
    return json({ ok: true, database: "Netlify Database", invoices: rows.map(mapInvoice), serverTime: new Date().toISOString() });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const team = Number(body.team), member = String(body.member || "");
  const month = String(body.month || ""), periodStart = String(body.periodStart || body.period_start || "");
  const periodEnd = String(body.periodEnd || body.period_end || "");
  if (!TEAMS[team] || !TEAMS[team].includes(member)) return json({ error: "Unknown team/member" }, 400);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: "Invoice month must be YYYY-MM" }, 400);
  if (!validDate(periodStart) || !validDate(periodEnd) || periodStart > periodEnd) return json({ error: "Invoice period dates are invalid" }, 400);
  const rate = Number(body.rate || 0);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1000) return json({ error: "Invoice rate out of range" }, 400);
  const hours = await effectiveHoursForPeriod(db, team, member, periodStart, periodEnd);
  const amount = Math.round(hours * rate * 100) / 100;
  const invoiceNumber = String(body.invoiceNumber || `PC-T${team}-${month}-${member}`).replace(/[^A-Za-z0-9-]/g, "-").slice(0, 80);
  const notes = String(body.notes || "").trim().slice(0, 1000);
  const canonical = { team, member, month, periodStart, periodEnd, hours, rate, amount, invoiceNumber, notes };
  const idempotencyKey = cleanKey(body.idempotencyKey || body.clientMutationId, await hashKey("invoice", canonical));
  const existingRows = await db.sql`SELECT * FROM invoices WHERE idempotency_key = ${idempotencyKey} LIMIT 1`;
  if (existingRows[0]) return json({ ok: true, duplicate: true, invoice: mapInvoice(existingRows[0]), serverTime: new Date().toISOString() });
  const now = new Date().toISOString();
  const inserted = await db.sql`
    INSERT INTO invoices
      (idempotency_key, team, member, month, period_start, period_end, hours, rate, amount,
       invoice_number, notes, status, submitted_at, updated_at)
    VALUES (${idempotencyKey}, ${team}, ${member}, ${month}, ${periodStart}, ${periodEnd}, ${hours}, ${rate}, ${amount},
      ${invoiceNumber}, ${notes}, ${"submitted"}, ${now}, ${now})
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING *`;
  if (!inserted[0]) {
    const rows = await db.sql`SELECT * FROM invoices WHERE idempotency_key = ${idempotencyKey} LIMIT 1`;
    return json({ ok: true, duplicate: true, invoice: rows[0] ? mapInvoice(rows[0]) : null, serverTime: now });
  }
  await insertAudit(db, {
    eventType: "invoice_submitted", team, member, date: periodEnd,
    newHours: hours, manager: "Team " + team + " invoice",
    reason: `${invoiceNumber} ${month} ${periodStart} to ${periodEnd} rate ${rate} amount ${amount}`,
    created_at: now, idempotencyKey: "audit:" + idempotencyKey,
  });
  return json({ ok: true, duplicate: false, invoice: mapInvoice(inserted[0]), serverTime: now });
}

async function handleInvoiceStatus(request, db) {
  const gate = managerGate(request); if (gate) return gate;
  await ensureTables(db);
  let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const id = Number(body.id), status = String(body.status || "");
  if (!id || !["submitted", "approved", "paid", "rejected"].includes(status)) return json({ error: "Invalid invoice status" }, 400);
  const existingRows = await db.sql`SELECT * FROM invoices WHERE id = ${id} LIMIT 1`;
  const existing = existingRows[0];
  if (!existing) return json({ error: "Invoice not found" }, 404);
  const now = new Date().toISOString();
  const rows = await db.sql`UPDATE invoices SET status = ${status}, updated_at = ${now} WHERE id = ${id} RETURNING *`;
  await insertAudit(db, {
    eventType: "invoice_status", team: Number(existing.team), member: existing.member, date: existing.period_end,
    newHours: existing.hours, manager: String(body.manager || "Manager").slice(0, 80),
    reason: `${existing.invoice_number} status ${existing.status} -> ${status}`,
    created_at: now, idempotencyKey: await hashKey("invoice-status", { id, status, now }),
  });
  return json({ ok: true, invoice: mapInvoice(rows[0]), serverTime: now });
}

async function handleBackup(request, db) {
  const gate = managerGate(request); if (gate) return gate;
  await ensureTables(db);
  const tables = {};
  for (const table of TABLES) {
    tables[table] = await db.sql.unsafe(`SELECT * FROM ${table}`);
  }
  return json({ ok: true, app: "Perfect Clean", schemaVersion: 2, exported_at: new Date().toISOString(), counts: await tableCounts(db), tables });
}

async function handleRestore(request, db) {
  const gate = managerGate(request); if (gate) return gate;
  await ensureTables(db);
  let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const tables = body.tables || {};
  const restored = {};

  const insertIgnore = async (table, columns, rows) => {
    let count = 0;
    for (const row of Array.isArray(rows) ? rows : []) {
      const values = columns.map((c) => row[c] ?? null);
      const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");
      const inserted = await db.sql.unsafe(
        `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders}) ON CONFLICT DO NOTHING RETURNING 1 AS inserted`,
        values
      );
      if (inserted.length) count++;
    }
    restored[table] = count;
  };

  await insertIgnore("shifts", ["team", "member", "date", "clock_in", "clock_out", "hours", "absent", "in_loc", "out_loc", "updated_at"], tables.shifts);
  await insertIgnore("shift_submissions", ["id", "idempotency_key", "team", "member", "date", "clock_in", "clock_out", "hours", "absent", "in_loc", "out_loc", "status", "source", "payload_json", "created_at"], tables.shift_submissions);
  await insertIgnore("amendments", ["id", "team", "member", "date", "original_in", "original_out", "original_hours", "original_absent", "amended_in", "amended_out", "amended_hours", "amended_absent", "manager", "reason", "created_at", "idempotency_key"], tables.amendments);
  await insertIgnore("audit_log", ["id", "event_type", "team", "member", "date", "original_in", "original_out", "original_hours", "original_absent", "new_in", "new_out", "new_hours", "new_absent", "manager", "reason", "created_at", "idempotency_key"], tables.audit_log);
  await insertIgnore("invoices", ["id", "idempotency_key", "team", "member", "month", "period_start", "period_end", "hours", "rate", "amount", "invoice_number", "notes", "status", "submitted_at", "updated_at"], tables.invoices);
  await insertIgnore("app_record_history", ["id", "record_id", "record_type", "action", "data_json", "version", "created_at", "created_by", "idempotency_key"], tables.app_record_history);

  let settingsRestored = 0;
  for (const row of Array.isArray(tables.app_settings) ? tables.app_settings : []) {
    const existingRows = await db.sql`SELECT * FROM app_settings WHERE key = ${row.key} LIMIT 1`;
    const existing = existingRows[0];
    if (!existing || String(row.updated_at || "") > String(existing.updated_at || "")) {
      await db.sql`
        INSERT INTO app_settings (key, value_json, updated_at, updated_by, version)
        VALUES (${row.key}, ${row.value_json}, ${row.updated_at}, ${row.updated_by || ""}, ${Number(row.version || 1)})
        ON CONFLICT (key) DO UPDATE SET
          value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at,
          updated_by = EXCLUDED.updated_by, version = EXCLUDED.version`;
      settingsRestored++;
    }
  }
  restored.app_settings = settingsRestored;

  let recordsRestored = 0;
  for (const row of Array.isArray(tables.app_records) ? tables.app_records : []) {
    const existingRows = await db.sql`SELECT * FROM app_records WHERE id = ${row.id} LIMIT 1`;
    const existing = existingRows[0];
    if (!existing || String(row.updated_at || "") > String(existing.updated_at || "")) {
      await db.sql`
        INSERT INTO app_records (id, record_type, team, title, data_json, version, deleted_at, created_at, updated_at, updated_by)
        VALUES (${row.id}, ${row.record_type}, ${row.team || 0}, ${row.title || ""}, ${row.data_json}, ${Number(row.version || 1)},
          ${row.deleted_at || ""}, ${row.created_at}, ${row.updated_at}, ${row.updated_by || ""})
        ON CONFLICT (id) DO UPDATE SET
          record_type = EXCLUDED.record_type, team = EXCLUDED.team, title = EXCLUDED.title,
          data_json = EXCLUDED.data_json, version = EXCLUDED.version, deleted_at = EXCLUDED.deleted_at,
          updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`;
      recordsRestored++;
    }
  }
  restored.app_records = recordsRestored;

  for (const table of ["shift_submissions", "amendments", "audit_log", "app_record_history", "invoices"]) {
    await db.sql.unsafe(
      `SELECT setval(pg_get_serial_sequence('${table}', 'id'), COALESCE((SELECT MAX(id) FROM ${table}), 1), true)`
    );
  }

  const now = new Date().toISOString();
  await insertAudit(db, {
    eventType: "database_restore", team: 0, member: "System", date: now.slice(0, 10),
    manager: String(body.manager || "Manager").slice(0, 80), reason: "Backup restore: " + JSON.stringify(restored),
    created_at: now, idempotencyKey: await hashKey("restore", { exported_at: body.exported_at || "", counts: body.counts || {} }),
  });
  return json({ ok: true, restored, counts: await tableCounts(db), serverTime: now });
}

async function getDeletions(db) {
  const rows = await db.sql`SELECT value_json FROM app_settings WHERE key = ${DELETIONS_KEY} LIMIT 1`;
  const value = rows[0] ? parseJson(rows[0].value_json, {}) : {};
  return Array.isArray(value.events) ? value.events : [];
}
function deletionCovers(d, team, member, date) {
  if (d.scope === "all") return true;
  if (Number(d.team) !== Number(team)) return false;
  if (d.scope === "team") return true;
  return d.member === member && d.date === date;
}

// Manager-only: delete one entry, one team's hours, or every team's hours (Master Reset).
// Removes current hours, management amendments and (for team/all) invoices. A Master Reset
// (scope "all") also erases the submission history and audit trail for a fresh start; for
// entry/team deletes those are kept as a record, with their duplicate keys released so the
// same times can be entered again. A deletion marker tells
// team phones to drop their local copy so old hours are not sent back.
async function handleAdminClear(request, db) {
  const gate = managerGate(request); if (gate) return gate;
  await ensureTables(db);
  let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const scope = String(body.scope || "");
  const manager = String(body.manager || "").trim().slice(0, 80);
  const reason = String(body.reason || "").trim().slice(0, 300);
  if (!manager) return json({ error: "Manager name required" }, 400);
  const team = Number(body.team || 0), member = String(body.member || ""), date = String(body.date || "");
  if (scope === "all") {
    if (String(body.confirm || "") !== "RESET") return json({ error: "Type RESET to confirm a Master Reset" }, 400);
  } else if (scope === "team") {
    if (!TEAMS[team]) return json({ error: "Unknown team" }, 400);
  } else if (scope === "entry") {
    if (!TEAMS[team] || !TEAMS[team].includes(member)) return json({ error: "Unknown team/member" }, 400);
    if (!validDate(date)) return json({ error: "Date must be a real YYYY-MM-DD date" }, 400);
  } else {
    return json({ error: "Scope must be entry, team or all" }, 400);
  }

  const now = new Date().toISOString();
  const tag = ":cleared:" + now;
  const removed = { shifts: 0, amendments: 0, invoices: 0 };
  let r;
  if (scope === "all") {
    r = await db.sql`DELETE FROM shifts RETURNING 1`; removed.shifts = r.length;
    r = await db.sql`DELETE FROM amendments RETURNING 1`; removed.amendments = r.length;
    r = await db.sql`DELETE FROM invoices RETURNING 1`; removed.invoices = r.length;
    // Fresh start: Master Reset also erases the submission history and the audit trail.
    // The deletion marker below still stops phones from sending old hours back.
    r = await db.sql`DELETE FROM shift_submissions RETURNING 1`; removed.submissions = r.length;
    r = await db.sql`DELETE FROM audit_log RETURNING 1`; removed.audit = r.length;
  } else if (scope === "team") {
    r = await db.sql`DELETE FROM shifts WHERE team = ${team} RETURNING 1`; removed.shifts = r.length;
    r = await db.sql`DELETE FROM amendments WHERE team = ${team} RETURNING 1`; removed.amendments = r.length;
    r = await db.sql`DELETE FROM invoices WHERE team = ${team} RETURNING 1`; removed.invoices = r.length;
    await db.sql`UPDATE shift_submissions SET idempotency_key = idempotency_key || ${tag} WHERE team = ${team} AND idempotency_key NOT LIKE ${"%:cleared:%"}`;
    await db.sql`UPDATE audit_log SET idempotency_key = idempotency_key || ${tag} WHERE team = ${team} AND idempotency_key IS NOT NULL AND idempotency_key NOT LIKE ${"%:cleared:%"}`;
  } else {
    r = await db.sql`DELETE FROM shifts WHERE team = ${team} AND member = ${member} AND date = ${date} RETURNING 1`; removed.shifts = r.length;
    r = await db.sql`DELETE FROM amendments WHERE team = ${team} AND member = ${member} AND date = ${date} RETURNING 1`; removed.amendments = r.length;
    await db.sql`UPDATE shift_submissions SET idempotency_key = idempotency_key || ${tag} WHERE team = ${team} AND member = ${member} AND date = ${date} AND idempotency_key NOT LIKE ${"%:cleared:%"}`;
    await db.sql`UPDATE audit_log SET idempotency_key = idempotency_key || ${tag} WHERE team = ${team} AND member = ${member} AND date = ${date} AND idempotency_key IS NOT NULL AND idempotency_key NOT LIKE ${"%:cleared:%"}`;
  }

  const event = { id: "del-" + now, at: now, scope, team: scope === "all" ? 0 : team, member: scope === "entry" ? member : "", date: scope === "entry" ? date : "", manager };
  const events = (await getDeletions(db)).concat([event]).slice(-100);
  await db.sql`
    INSERT INTO app_settings (key, value_json, updated_at, updated_by, version)
    VALUES (${DELETIONS_KEY}, ${JSON.stringify({ events })}, ${now}, ${manager}, 1)
    ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at,
      updated_by = EXCLUDED.updated_by, version = app_settings.version + 1`;
  await insertAudit(db, {
    eventType: scope === "all" ? "master_reset" : scope === "team" ? "team_hours_deleted" : "manager_delete",
    team: scope === "all" ? 0 : team, member: scope === "entry" ? member : scope === "team" ? "All members" : "All teams",
    date: scope === "entry" ? date : now.slice(0, 10), manager,
    reason: (reason ? reason + " - " : "") + `removed ${removed.shifts} entries, ${removed.amendments} amendments, ${removed.invoices} invoices` +
      (scope === "all" ? `, ${removed.submissions} submission history records, ${removed.audit} audit records` : ""),
    created_at: now, idempotencyKey: "audit:" + event.id,
  });
  return json({ ok: true, scope, removed, event, counts: await tableCounts(db), serverTime: now });
}

function handleDelete() {
  return json({ error: "Original submitted hours and amendments are preserved. Use a Management Amendment to correct hours; deletions are audited soft-deletes for app records only." }, 403);
}

export default async (request) => {
  const url = new URL(request.url);
  try {
    const db = getDatabase();
    if (url.pathname === "/api/health" && request.method === "GET") return handleHealth(db);
    if (url.pathname === "/api/shifts") {
      if (request.method === "GET") return handleGetShifts(request, db);
      if (request.method === "POST") return handlePostShifts(request, db);
      if (request.method === "DELETE") return handleDelete();
      return json({ error: "Method not allowed" }, 405);
    }
    if (url.pathname === "/api/amendments") {
      if (request.method === "GET") return handleGetAmendments(request, db);
      if (request.method === "POST") return handlePostAmendment(request, db);
      if (request.method === "DELETE") return handleDelete();
      return json({ error: "Method not allowed" }, 405);
    }
    if (url.pathname === "/api/settings") return handleSettings(request, db);
    if (url.pathname === "/api/records") return handleRecords(request, db);
    if (url.pathname === "/api/invoices" && (request.method === "GET" || request.method === "POST")) return handleInvoices(request, db);
    if (url.pathname === "/api/invoices/status" && request.method === "POST") return handleInvoiceStatus(request, db);
    if (url.pathname === "/api/admin/clear" && request.method === "POST") return handleAdminClear(request, db);
    if (url.pathname === "/api/backup" && request.method === "GET") return handleBackup(request, db);
    if (url.pathname === "/api/restore" && request.method === "POST") return handleRestore(request, db);
    return json({ error: "Unknown API route" }, 404);
  } catch (error) {
    return json({ error: "Database API error", detail: String(error?.message || error).slice(0, 300) }, 500);
  }
};

export const config = {
  path: "/api/*",
};
