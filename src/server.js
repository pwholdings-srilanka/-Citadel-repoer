require('dotenv').config();

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const zoho = require('./zoho');
const whatsapp = require('./whatsapp');
const SQLiteStore = require('./session-store');
const template = require('./template');
const history = require('./history');
const invoices = require('./invoices');
const payments = require('./payments');
const sender = require('./sender');

const PORT = process.env.PORT || 3000;
const PORTAL_PASSCODE = process.env.PORTAL_PASSCODE || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// ---- Config validation ----
if (!/^\d{6}$/.test(PORTAL_PASSCODE)) {
  console.error('ERROR: PORTAL_PASSCODE in .env must be exactly 6 digits.');
  process.exit(1);
}
if (!SESSION_SECRET) {
  console.error('ERROR: SESSION_SECRET in .env is missing.');
  process.exit(1);
}
// Zoho settings are not fatal: the portal still runs, and Settings shows what's missing.
for (const problem of zoho.configProblems()) console.warn(`WARNING: ${problem} (Zoho Books can't connect until this is fixed)`);

const app = express();

app.use(express.urlencoded({ extended: false }));
app.use(express.json());

app.use(
  session({
    store: new SQLiteStore(), // logins survive server restarts
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 8 * 60 * 60 * 1000, // 8 hours
    },
  })
);

// ---- Brute-force protection (in-memory) ----
const MAX_ATTEMPTS = 5;
const BLOCK_MS = 15 * 60 * 1000;
const failedAttempts = new Map(); // ip -> { count, blockedUntil }

// Minutes left on the block, or 0 if not blocked
function blockedMinutes(ip) {
  const entry = failedAttempts.get(ip);
  if (!entry || !entry.blockedUntil) return 0;
  const ms = entry.blockedUntil - Date.now();
  if (ms > 0) return Math.ceil(ms / 60000);
  failedAttempts.delete(ip); // block expired
  return 0;
}

// Records a wrong attempt and returns how many attempts are left
function recordFailure(ip) {
  const entry = failedAttempts.get(ip) || { count: 0, blockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= MAX_ATTEMPTS) entry.blockedUntil = Date.now() + BLOCK_MS;
  failedAttempts.set(ip, entry);
  return Math.max(0, MAX_ATTEMPTS - entry.count);
}

function passcodeMatches(input) {
  if (typeof input !== 'string' || !/^\d{6}$/.test(input)) return false;
  return crypto.timingSafeEqual(Buffer.from(input), Buffer.from(PORTAL_PASSCODE));
}

// ---- Public: static assets (CSS, JS, images). No data or secrets live here. ----
const staticOpts = { setHeaders: (res) => res.set('Cache-Control', 'no-cache') };
app.use('/css', express.static(path.join(PUBLIC_DIR, 'css'), staticOpts));
app.use('/js', express.static(path.join(PUBLIC_DIR, 'js'), staticOpts));
app.use('/img', express.static(path.join(PUBLIC_DIR, 'img')));

// ---- Public routes ----
app.get('/health', (req, res) => {
  res.json({ ok: true });
});

app.get('/login', (req, res) => {
  if (req.session.loggedIn) return res.redirect('/');
  res.sendFile(path.join(PUBLIC_DIR, 'login.html'));
});

app.post('/login', (req, res) => {
  const ip = req.ip;

  const minutes = blockedMinutes(ip);
  if (minutes) return res.status(429).json({ error: 'locked', minutes });

  if (!passcodeMatches(req.body?.passcode)) {
    const attemptsLeft = recordFailure(ip);
    if (attemptsLeft === 0) {
      return res.status(429).json({ error: 'locked', minutes: BLOCK_MS / 60000 });
    }
    return res.status(401).json({ error: 'invalid', attemptsLeft });
  }

  failedAttempts.delete(ip);
  // New session ID on login (prevents session fixation)
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'session' });
    req.session.loggedIn = true;
    res.json({ ok: true });
  });
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.redirect('/login');
  });
});

// ---- Everything below requires login ----
function requireLogin(req, res, next) {
  if (req.session.loggedIn) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'unauthorized' });
  res.redirect('/login');
}

app.use(requireLogin);

// ---- Zoho Books connection ----
// Step 1: "Connect Zoho Books" button -> Zoho sign-in page
app.get('/auth/zoho', (req, res) => {
  const problems = zoho.configProblems();
  if (problems.length) return res.redirect(`/settings?zoho=error&msg=${encodeURIComponent(problems.join('; '))}`);
  req.session.zohoState = zoho.newState();
  res.redirect(zoho.authUrl(req.session.zohoState));
});

// Step 2: Zoho sends the user back here (must match ZOHO_REDIRECT_URI)
app.get('/zoho/callback', async (req, res) => {
  const back = (params) => res.redirect(`/settings?${new URLSearchParams(params)}`);
  const { code, state, error } = req.query;
  const expected = req.session.zohoState;
  delete req.session.zohoState;

  if (error) {
    return back({ zoho: 'error', msg: error === 'access_denied' ? 'Access was not approved in Zoho.' : `Zoho returned an error: ${error}` });
  }
  if (!code || !state || !expected || state !== expected) {
    return back({ zoho: 'error', msg: 'The sign-in link expired or was already used. Please press Connect again.' });
  }

  try {
    await zoho.connect(String(code), String(req.query['accounts-server'] || ''));
    back({ zoho: 'connected' });
  } catch (err) {
    console.error('[zoho] Connect failed:', zoho.describe(err));
    back({ zoho: 'error', msg: zoho.describe(err) });
  }
});

app.get('/api/zoho/status', (req, res) => {
  res.json(zoho.status());
});

app.post('/api/zoho/check', async (req, res) => {
  try {
    await zoho.check();
    res.json({ ok: true, status: zoho.status() });
  } catch (err) {
    res.status(502).json({ ok: false, error: zoho.describe(err), status: zoho.status() });
  }
});

app.post('/api/zoho/disconnect', async (req, res) => {
  await zoho.disconnect();
  res.json({ ok: true, status: zoho.status() });
});

app.get('/api/zoho/templates', async (req, res) => {
  try {
    res.json(await invoices.templateDiagnostics());
  } catch (err) {
    zohoFailure(res, err);
  }
});

// ---- WhatsApp ----
app.get('/api/whatsapp/status', (req, res) => {
  res.json(whatsapp.status());
});

// Live updates (QR codes, connect/disconnect) for the Settings page, via Server-Sent Events
app.get('/api/whatsapp/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();

  const send = (s) => res.write(`data: ${JSON.stringify(s)}\n\n`);
  send(whatsapp.status());
  whatsapp.events.on('change', send);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000); // keeps proxies from closing it

  req.on('close', () => {
    clearInterval(ping);
    whatsapp.events.off('change', send);
  });
});

// Start linking (shows a QR code) — does nothing if already linked
app.post('/api/whatsapp/link', async (req, res) => {
  try {
    res.json(await whatsapp.startLinking());
  } catch (err) {
    console.error('[whatsapp] Could not start linking:', err);
    res.status(500).json({ error: `Could not start WhatsApp: ${err.message}` });
  }
});

app.post('/api/whatsapp/disconnect', async (req, res) => {
  await whatsapp.logout();
  res.json(whatsapp.status());
});

// Validate and check whether phone numbers are registered on WhatsApp
app.post('/api/whatsapp/check', async (req, res) => {
  const list = req.body?.phones;
  if (!Array.isArray(list) || list.length > 100) {
    return res.status(400).json({ error: 'Provide an array of up to 100 phone numbers.' });
  }
  const connected = Boolean(whatsapp.getSocket());
  const results = [];
  for (const raw of list) {
    const input = String(raw ?? '');
    const phone = invoices.normalizePhone(input);
    if (!phone) {
      results.push({ input, phone: null, valid: false, onWhatsApp: false, reason: 'Invalid phone number' });
      continue;
    }
    const r = await whatsapp.checkOnWhatsApp(phone);
    results.push({ input, phone, valid: true, onWhatsApp: r.exists, reason: r.reason });
  }
  res.json({ connected, results });
});

// ---- Message template ----
app.get('/api/template', (req, res) => {
  res.json({
    ...template.get(),
    variables: template.VARIABLES,
    defaultText: template.DEFAULT_TEXT,
    maxLength: template.MAX_LENGTH,
  });
});

app.put('/api/template', (req, res) => {
  try {
    res.json(template.save(req.body?.text));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/template/payment', (req, res) => {
  res.json({
    ...template.getPayment(),
    variables: template.PAYMENT_VARIABLES,
    defaultText: template.DEFAULT_PAYMENT_TEXT,
    maxLength: template.MAX_LENGTH,
  });
});

app.put('/api/template/payment', (req, res) => {
  try {
    res.json(template.savePayment(req.body?.text));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Real values for the preview: the most recent unpaid invoice in Zoho Books
app.get('/api/template/example', async (req, res) => {
  try {
    const list = await zoho.request('GET', '/invoices', {
      params: { status: 'unpaid', per_page: 1, sort_column: 'date', sort_order: 'D' },
    });
    const invoice = list.invoices?.[0];
    if (!invoice) return res.json({ example: null, reason: 'There are no unpaid invoices in Zoho Books to preview with.' });
    let contact = null;
    try {
      contact = (await zoho.request('GET', `/contacts/${invoice.customer_id}`)).contact;
    } catch {
      // first name falls back to the first word of the customer name
    }
    res.json({ example: { invoiceNumber: invoice.invoice_number, values: template.valuesFor(invoice, contact) } });
  } catch (err) {
    res.json({ example: null, reason: `Couldn’t load an invoice from Zoho Books: ${zoho.describe(err)}` });
  }
});

// ---- Invoices ----
// Zoho problems come back as 502 with a reason the page can show (not_connected / expired / permission / other)
function zohoFailure(res, err) {
  const code = ['not_connected', 'expired', 'permission'].includes(err.code) ? err.code : 'zoho_error';
  res.status(502).json({ error: zoho.describe(err), code, zoho: zoho.status().state });
}

app.get('/api/invoices/unsent', async (req, res) => {
  try {
    const data = await invoices.getUnsent({ refresh: req.query.refresh === '1' });
    res.json({ ...data, invoices: data.invoices.map(invoices.publicInvoice) });
  } catch (err) {
    zohoFailure(res, err);
  }
});

// Navbar badge: cached count only, never calls Zoho
app.get('/api/invoices/unsent-count', (req, res) => {
  res.json({ count: invoices.cachedUnsentCount() });
});

// Look up a single invoice by ID or number (supports paid/draft/already-sent invoices for deep links)
app.get('/api/invoices/:id', async (req, res) => {
  try {
    const inv = await invoices.getById(req.params.id);
    if (!inv) return res.status(404).json({ error: 'Invoice not found in Zoho Books' });
    res.json({ ...invoices.publicInvoice(inv), alreadySent: history.sentInvoiceIds().has(inv.id) });
  } catch (err) {
    zohoFailure(res, err);
  }
});

// Invoice PDF straight from Zoho (using the water-bill or maintenance template), shown in the browser
app.get('/api/invoices/:id/pdf', async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Bad invoice id' });
  try {
    const { pdf, invoiceNumber, templateName, templateId } = await invoices.fetchPdf(req.params.id, { withMeta: true });
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="invoice-${req.params.id}.pdf"`,
      'Cache-Control': 'no-store',
      'X-Invoice-Number': invoiceNumber || '',
      'X-Invoice-Template': templateName,
      'X-Invoice-Template-Id': templateId,
    });
    res.send(pdf);
  } catch (err) {
    console.error(`[pdf] Invoice ${req.params.id} failed:`, zoho.describe(err));
    // Avoid HTTP 502 here so Cloudflare passes the error message through instead of a generic 502 page
    const status = err.status === 401 || err.status === 403 ? 403 : 500;
    res.status(status).type('text').send(`Couldn’t load the PDF from Zoho Books: ${zoho.describe(err)}`);
  }
});

// ---- Payments Received ----
app.get('/api/payments/unsent', async (req, res) => {
  try {
    const data = await payments.getUnsent({ refresh: req.query.refresh === '1' });
    res.json({ ...data, payments: data.payments.map(payments.publicPayment) });
  } catch (err) {
    zohoFailure(res, err);
  }
});

app.get('/api/payments/:id', async (req, res) => {
  try {
    const p = await payments.getById(req.params.id);
    if (!p) return res.status(404).json({ error: 'Payment not found in Zoho Books' });
    res.json({ ...payments.publicPayment(p), alreadySent: history.sentPaymentIds().has(p.id) });
  } catch (err) {
    zohoFailure(res, err);
  }
});

app.get('/api/payments/:id/pdf', async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Bad payment id' });
  try {
    const { pdf, paymentNumber } = await payments.fetchPdf(req.params.id, { withMeta: true });
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="receipt-${req.params.id}.pdf"`,
      'Cache-Control': 'no-store',
      'X-Payment-Number': paymentNumber || '',
    });
    res.send(pdf);
  } catch (err) {
    console.error(`[pdf] Payment ${req.params.id} failed:`, zoho.describe(err));
    const status = err.status === 401 || err.status === 403 ? 403 : 500;
    res.status(status).type('text').send(`Couldn’t load the receipt PDF from Zoho Books: ${zoho.describe(err)}`);
  }
});

// ---- Dashboard ----
app.get('/api/dashboard', async (req, res) => {
  const result = {
    zoho: zoho.status(),
    whatsapp: (({ status, name, number, connectedSince, linkedAt }) => ({ status, name, number, connectedSince, linkedAt }))(whatsapp.status()),
    stats: history.dashboardStats(),
    jobs: history.recentJobs(5),
    failures: history.recentFailures(3),
    unsent: null,
    unsentError: null,
  };
  if (['connected'].includes(result.zoho.state)) {
    try {
      const data = await invoices.getUnsent({ refresh: req.query.refresh === '1' });
      const list = data.invoices;
      result.unsent = {
        syncedAt: data.syncedAt,
        currency: data.currency,
        count: list.length,
        total: list.reduce((s, i) => s + i.amount, 0),
        overdue: list.filter((i) => i.overdue).length,
        missingPhone: list.filter((i) => !i.phone).length,
        ready: list.filter((i) => i.phone).length,
      };
    } catch (err) {
      result.unsentError = zoho.describe(err);
      result.zoho = zoho.status();
    }
  }
  res.json(result);
});

// ---- Sending ----
app.get('/api/send/config', (req, res) => {
  const c = sender.config();
  res.json({ mode: c.mode, testMode: c.testMode, testPhone: c.testPhone, delayMin: c.delayMin, delayMax: c.delayMax, activeJob: sender.activeJob() });
});

app.post('/api/send/preview', async (req, res) => {
  try {
    const docType = req.body?.docType === 'payment' ? 'payment' : 'invoice';
    const source = docType === 'payment' ? payments : invoices;
    let p = sender.preview(req.body?.invoiceId, req.body?.text, req.body?.phone, docType);
    if (!p && req.body?.invoiceId) {
      try {
        await source.getById(String(req.body.invoiceId));
      } catch (err) {
        return zohoFailure(res, err);
      }
      p = sender.preview(req.body?.invoiceId, req.body?.text, req.body?.phone, docType);
    }
    if (!p) {
      return res.status(404).json({
        error: `${docType === 'payment' ? 'Payment' : 'Invoice'} not found. Sync from Zoho and try again.`,
      });
    }
    res.json({
      ...p,
      variables: docType === 'payment' ? template.PAYMENT_VARIABLES : template.VARIABLES,
      maxLength: template.MAX_LENGTH,
    });
  } catch (err) {
    if (err instanceof sender.SendError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});

app.post('/api/send', async (req, res) => {
  try {
    const phoneOverrides = req.body?.phoneOverrides && typeof req.body.phoneOverrides === 'object' ? req.body.phoneOverrides : null;
    const docType = req.body?.docType === 'payment' ? 'payment' : 'invoice';
    const result = await sender.start({
      invoiceIds: req.body?.invoiceIds,
      resend: Boolean(req.body?.resend),
      text: req.body?.text,
      phoneOverrides,
      docType,
    });
    res.json({ ...result, job: sender.snapshot(result.jobId) });
  } catch (err) {
    if (err instanceof sender.SendError) return res.status(err.status).json({ error: err.message });
    console.error('[send] Could not start:', err);
    res.status(502).json({ error: err instanceof zoho.ZohoError ? `Zoho: ${err.message}` : err.message });
  }
});

app.get('/api/send/:id', (req, res) => {
  const s = sender.snapshot(req.params.id);
  if (!s) return res.status(404).json({ error: 'Batch not found' });
  res.json(s);
});

// Live progress of one batch (Server-Sent Events)
app.get('/api/send/:id/events', (req, res) => {
  const first = sender.snapshot(req.params.id);
  if (!first) return res.status(404).json({ error: 'Batch not found' });
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (s) => res.write(`data: ${JSON.stringify(s)}\n\n`);
  send(first);
  const off = sender.subscribe(req.params.id, send);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    off();
  });
});

app.post('/api/send/:id/stop', (req, res) => {
  res.json({ stopping: sender.stop(req.params.id) });
});

// ---- Send history ----
const RANGES = {
  today: () => new Date(new Date().setHours(0, 0, 0, 0)),
  '7d': () => new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
  month: () => new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  all: () => null,
};

app.get('/api/sent', (req, res) => {
  const range = RANGES[req.query.range] ? req.query.range : '7d';
  const since = RANGES[range]();
  const docType = ['invoice', 'payment'].includes(req.query.type) ? req.query.type : 'all';
  res.json({
    range,
    ...history.listSends({
      search: String(req.query.search || '').slice(0, 100),
      status: ['all', 'delivered', 'failed'].includes(req.query.status) ? req.query.status : 'all',
      since: since ? since.toISOString() : null,
      docType,
    }),
  });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

// ---- Pages ----
const PAGES = {
  '/': 'index.html',
  '/unsent': 'unsent.html',
  '/sent': 'sent.html',
  '/settings': 'settings.html',
};

for (const [route, file] of Object.entries(PAGES)) {
  app.get(route, (req, res) => res.sendFile(path.join(PUBLIC_DIR, file)));
}

// Safety net: log unexpected async errors instead of letting them stop the whole portal
process.on('unhandledRejection', (err) => console.error('[server] Unhandled error:', err));

zoho.startHealthCheck();
whatsapp.init().catch((err) => console.error('[whatsapp] Startup failed:', err));

app.listen(PORT, () => {
  console.log(`Citadel WhatsApp Invoice Portal running at http://localhost:${PORT}`);
});
