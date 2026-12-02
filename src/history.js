// Send history: one row per invoice sent (or attempted) on WhatsApp, grouped into send jobs.
// Used by the Sent page, the dashboard and the sending flow (later phases).

const { db } = require('./db');

db.exec(`
  CREATE TABLE IF NOT EXISTS send_jobs (
    id          TEXT PRIMARY KEY,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    finished_at TEXT,
    total       INTEGER NOT NULL DEFAULT 0,
    stopped     INTEGER NOT NULL DEFAULT 0,
    test_mode   INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS sends (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id         TEXT REFERENCES send_jobs(id),
    invoice_id     TEXT NOT NULL,          -- Zoho invoice_id
    invoice_number TEXT NOT NULL,
    customer_id    TEXT,
    customer_name  TEXT,
    phone          TEXT,                   -- number the message went to (E.164, e.g. +94771234567)
    amount         REAL,                   -- balance due when sent
    currency       TEXT,
    due_date       TEXT,                   -- YYYY-MM-DD
    message        TEXT,                   -- the text that was sent
    status         TEXT NOT NULL DEFAULT 'queued', -- queued | sending | sent | delivered | read | failed
    error          TEXT,                   -- reason when failed
    wa_message_id  TEXT,                   -- WhatsApp message id, for delivery receipts
    test_mode      INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    sent_at        TEXT,
    delivered_at   TEXT,
    updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE INDEX IF NOT EXISTS sends_invoice ON sends (invoice_id);
  CREATE INDEX IF NOT EXISTS sends_status  ON sends (status);
  CREATE INDEX IF NOT EXISTS sends_created ON sends (created_at);
  CREATE INDEX IF NOT EXISTS sends_wamsg   ON sends (wa_message_id);
`);

try {
  db.exec("ALTER TABLE sends ADD COLUMN doc_type TEXT NOT NULL DEFAULT 'invoice'");
} catch {
  // column already exists
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const STATUSES = ['queued', 'sending', 'sent', 'delivered', 'read', 'failed'];

const q = {
  createJob: db.prepare('INSERT INTO send_jobs (id, total, test_mode) VALUES (?, ?, ?)'),
  finishJob: db.prepare(`UPDATE send_jobs SET finished_at = ${NOW}, stopped = ? WHERE id = ?`),
  getJob: db.prepare('SELECT * FROM send_jobs WHERE id = ?'),
  jobSends: db.prepare('SELECT * FROM sends WHERE job_id = ? ORDER BY id'),
  addSend: db.prepare(`
    INSERT INTO sends (job_id, doc_type, invoice_id, invoice_number, customer_id, customer_name, phone, amount, currency, due_date, message, test_mode)
    VALUES (@job_id, @doc_type, @invoice_id, @invoice_number, @customer_id, @customer_name, @phone, @amount, @currency, @due_date, @message, @test_mode)`),
  getSend: db.prepare('SELECT * FROM sends WHERE id = ?'),
  setStatus: db.prepare(`
    UPDATE sends SET status = @status, error = @error, wa_message_id = COALESCE(@wa_message_id, wa_message_id),
      sent_at = CASE WHEN @status = 'sent' THEN ${NOW} ELSE sent_at END,
      delivered_at = CASE WHEN @status IN ('delivered', 'read') AND delivered_at IS NULL THEN ${NOW} ELSE delivered_at END,
      updated_at = ${NOW}
    WHERE id = @id`),
  // Receipts only move forward: sent -> delivered -> read
  receipt: db.prepare(`
    UPDATE sends SET status = @status,
      delivered_at = COALESCE(delivered_at, ${NOW}), updated_at = ${NOW}
    WHERE wa_message_id = @wa_message_id
      AND (status = 'sent' OR (status = 'delivered' AND @status = 'read'))`),
  // Invoices and payments that were successfully sent at least once (excludes test-mode sends)
  sentInvoiceIds: db.prepare(`SELECT DISTINCT invoice_id FROM sends WHERE status IN ('sent', 'delivered', 'read') AND test_mode = 0 AND COALESCE(doc_type, 'invoice') = 'invoice'`),
  sentPaymentIds: db.prepare(`SELECT DISTINCT invoice_id FROM sends WHERE status IN ('sent', 'delivered', 'read') AND test_mode = 0 AND COALESCE(doc_type, 'invoice') = 'payment'`),
};

const createJob = (id, total, testMode = false) => q.createJob.run(id, total, testMode ? 1 : 0);
const finishJob = (id, stopped = false) => q.finishJob.run(stopped ? 1 : 0, id);
const getJob = (id) => {
  const job = q.getJob.get(id);
  return job ? { ...job, sends: q.jobSends.all(id) } : null;
};

function addSend(row) {
  const info = q.addSend.run({
    job_id: null, doc_type: 'invoice', customer_id: null, customer_name: null, phone: null, amount: null,
    currency: null, due_date: null, message: null, ...row, test_mode: row.test_mode ? 1 : 0,
  });
  return q.getSend.get(info.lastInsertRowid);
}

function setStatus(id, status, { error = null, waMessageId = null } = {}) {
  if (!STATUSES.includes(status)) throw new Error(`Unknown send status: ${status}`);
  q.setStatus.run({ id, status, error, wa_message_id: waMessageId });
  return q.getSend.get(id);
}

// WhatsApp delivery receipt for a message we sent
function applyReceipt(waMessageId, status) {
  if (!['delivered', 'read'].includes(status)) return 0;
  return q.receipt.run({ wa_message_id: waMessageId, status }).changes;
}

const sentInvoiceIds = () => new Set(q.sentInvoiceIds.all().map((r) => r.invoice_id));
const sentPaymentIds = () => new Set(q.sentPaymentIds.all().map((r) => r.invoice_id));

// Sent page list: newest first, with optional search / status / date / docType filters
function listSends({ search = '', status = 'all', since = null, docType = 'all', limit = 200, offset = 0 } = {}) {
  const where = [];
  const countWhere = [];
  const typeWhere = [];
  const rowParams = { limit, offset };
  const countParams = {};
  const typeParams = {};
  if (search) {
    where.push('(invoice_number LIKE @s OR customer_name LIKE @s OR phone LIKE @s)');
    rowParams.s = `%${search}%`;
  }
  if (status === 'failed') where.push("status = 'failed'");
  else if (status === 'delivered') where.push("status IN ('sent', 'delivered', 'read')");
  if (docType === 'invoice' || docType === 'payment') {
    where.push("COALESCE(doc_type, 'invoice') = @docType");
    countWhere.push("COALESCE(doc_type, 'invoice') = @docType");
    rowParams.docType = docType;
    countParams.docType = docType;
  }
  if (since) {
    where.push('created_at >= @since');
    countWhere.push('created_at >= @since');
    typeWhere.push('created_at >= @since');
    rowParams.since = since;
    countParams.since = since;
    typeParams.since = since;
  }
  const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const sqlCountWhere = countWhere.length ? `WHERE ${countWhere.join(' AND ')}` : '';
  const sqlTypeWhere = typeWhere.length ? `WHERE ${typeWhere.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM sends ${sqlWhere} ORDER BY created_at DESC, id DESC LIMIT @limit OFFSET @offset`)
    .all(rowParams);
  const countStmt = db.prepare(`SELECT
      COUNT(*) AS all_count,
      SUM(status IN ('sent','delivered','read')) AS delivered_count,
      SUM(status = 'failed') AS failed_count
    FROM sends ${sqlCountWhere}`);
  const counts = Object.keys(countParams).length ? countStmt.get(countParams) : countStmt.get();
  const typeStmt = db.prepare(`SELECT
      SUM(COALESCE(doc_type, 'invoice') = 'invoice') AS invoice_count,
      SUM(COALESCE(doc_type, 'invoice') = 'payment') AS payment_count
    FROM sends ${sqlTypeWhere}`);
  const typeRow = Object.keys(typeParams).length ? typeStmt.get(typeParams) : typeStmt.get();
  return {
    rows,
    counts: { all: counts?.all_count || 0, delivered: counts?.delivered_count || 0, failed: counts?.failed_count || 0 },
    typeCounts: { invoice: typeRow?.invoice_count || 0, payment: typeRow?.payment_count || 0 },
  };
}

// Rows of a job that were never attempted (Stop pressed): remove them so the invoices stay "unsent"
function removeQueued(jobId) {
  return db.prepare("DELETE FROM sends WHERE job_id = ? AND status = 'queued'").run(jobId).changes;
}

// After a crash/restart, anything still queued or sending was interrupted
function failInterrupted() {
  const n = db
    .prepare(`UPDATE sends SET status = 'failed', error = 'The portal restarted before this was sent', updated_at = ${NOW}
              WHERE status IN ('queued', 'sending')`)
    .run().changes;
  db.prepare(`UPDATE send_jobs SET finished_at = ${NOW}, stopped = 1 WHERE finished_at IS NULL`).run();
  return n;
}

// ---- Dashboard ----
const localDay = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const q2 = {
  since: db.prepare('SELECT status, created_at, test_mode FROM sends WHERE created_at >= ?'),
  jobs: db.prepare(`
    SELECT j.id, j.created_at, j.finished_at, j.total, j.stopped, j.test_mode,
      SUM(s.status IN ('sent','delivered','read')) AS ok,
      SUM(s.status IN ('delivered','read')) AS delivered,
      SUM(s.status = 'failed') AS failed
    FROM send_jobs j LEFT JOIN sends s ON s.job_id = j.id
    GROUP BY j.id ORDER BY j.created_at DESC LIMIT ?`),
  failures: db.prepare(`SELECT invoice_number, customer_name, error, updated_at FROM sends
    WHERE status = 'failed' ORDER BY updated_at DESC LIMIT ?`),
};

function dashboardStats() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - 6); // today + previous 6 days
  const rows = q2.since.all(start.toISOString()).filter((r) => !r.test_mode);

  const todayKey = localDay(new Date());
  const today = { delivered: 0, sent: 0, failed: 0 };
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    days.push({ day: localDay(d), count: 0 });
  }
  const dayIndex = new Map(days.map((d, i) => [d.day, i]));

  for (const r of rows) {
    const key = localDay(r.created_at);
    const ok = ['sent', 'delivered', 'read'].includes(r.status);
    if (ok && dayIndex.has(key)) days[dayIndex.get(key)].count++;
    if (key === todayKey) {
      if (r.status === 'delivered' || r.status === 'read') today.delivered++;
      else if (r.status === 'sent') today.sent++;
      else if (r.status === 'failed') today.failed++;
    }
  }
  return { today, days };
}

// Latest send jobs + latest failures, for the activity feed
const recentJobs = (limit = 6) => q2.jobs.all(limit);
const recentFailures = (limit = 3) => q2.failures.all(limit);

module.exports = {
  createJob, finishJob, getJob, addSend, setStatus, applyReceipt, sentInvoiceIds, sentPaymentIds, listSends,
  removeQueued, failInterrupted, dashboardStats, recentJobs, recentFailures, STATUSES,
};
