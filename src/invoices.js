// Open invoices from Zoho Books, joined with resident phone numbers, minus what was already sent.
//
// One sync = 3 Zoho calls (unpaid + partially paid invoices, customer contacts), cached in memory.
// Pages use the cache; "Sync from Zoho" (or a cache older than 10 minutes) fetches again.

const zoho = require('./zoho');
const history = require('./history');

const CACHE_MS = 10 * 60 * 1000;
const COUNTRY_CODE = String(process.env.DEFAULT_COUNTRY_CODE || '94').replace(/\D/g, '');
const WATER_TEMPLATE = (process.env.ZOHO_WATER_TEMPLATE || 'debit note water1.1').trim();
const MAINTENANCE_TEMPLATE = (process.env.ZOHO_MAINTENANCE_TEMPLATE || 'test_1.1').trim();

let cache = null; // { syncedAt, invoices: [...], currency }
let syncing = null;
let contactsById = new Map();
const extraById = new Map();
let templateCache = null; // { fetchedAt, templates: [...] }
let templatesLoading = null;

// ---- Phone numbers ----
// Turns "077-123-4567", "+94-0771234567", "+94 77 123 4567", "94771234567" into "+94771234567".
function normalizePhone(raw) {
  if (!raw) return null;
  const text = String(raw).trim();
  let digits = text.replace(/\D/g, '');
  if (!digits) return null;

  if (text.startsWith('+') || text.startsWith('00')) {
    if (text.startsWith('00')) digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = COUNTRY_CODE + digits.slice(1); // local format: 0771234567
  } else if (!digits.startsWith(COUNTRY_CODE) && digits.length <= 9) {
    digits = COUNTRY_CODE + digits; // 771234567
  }
  // "+94-0771234567": a trunk 0 after the country code
  if (digits.startsWith(COUNTRY_CODE + '0')) digits = COUNTRY_CODE + digits.slice(COUNTRY_CODE.length + 1);

  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

// Sri Lanka: mobiles are +94 7X XXX XXXX. Anything else on +94 is likely a landline.
function phoneInfo(contact) {
  const candidates = [contact?.mobile, contact?.phone].filter(Boolean);
  if (!candidates.length) return { phone: null, problem: 'missing' };
  for (const raw of candidates) {
    const phone = normalizePhone(raw);
    if (!phone) continue;
    if (COUNTRY_CODE === '94' && phone.startsWith('+94') && !/^\+947\d{8}$/.test(phone)) {
      // keep looking in case the other field is a mobile
      continue;
    }
    return { phone, problem: null };
  }
  // Only invalid or landline numbers
  const fallback = candidates.map(normalizePhone).find(Boolean);
  return fallback ? { phone: fallback, problem: 'landline' } : { phone: null, problem: 'invalid' };
}

// ---- Zoho fetching ----
async function fetchAll(path, params, listKey) {
  const items = [];
  for (let page = 1; page <= 20; page++) {
    const data = await zoho.request('GET', path, { params: { ...params, per_page: 200, page } });
    items.push(...(data[listKey] || []));
    if (!data.page_context?.has_more_page) break;
  }
  return items;
}

function buildInvoice(inv, contact, today = new Date().toISOString().slice(0, 10)) {
  const { phone, problem } = phoneInfo(contact);
  const status = String(inv.status || '').toLowerCase();
  const balance = Number(inv.balance || 0);
  const total = Number(inv.total || 0);
  const paid = status === 'paid' || (balance <= 0 && total > 0);
  const amount = balance > 0 ? balance : total;
  return {
    id: String(inv.invoice_id),
    number: inv.invoice_number,
    customerId: inv.customer_id,
    name: inv.customer_name,
    firstName: (contact?.first_name || inv.customer_name || '').trim().split(/\s+/)[0],
    phone,
    phoneProblem: problem, // null | 'missing' | 'landline' | 'invalid'
    status,
    paid,
    amount,
    balance,
    total,
    currency: inv.currency_code,
    date: inv.date,
    dueDate: inv.due_date,
    overdue: !paid && Boolean(inv.due_date) && inv.due_date < today,
    partiallyPaid: !paid && (status === 'partially_paid' || (balance > 0 && balance < total)),
    // kept for the message template (phase 6)
    raw: {
      invoice_id: inv.invoice_id,
      invoice_number: inv.invoice_number,
      customer_name: inv.customer_name,
      date: inv.date,
      due_date: inv.due_date,
      balance: inv.balance,
      total: inv.total,
      status,
      currency_code: inv.currency_code,
    },
    contactFirstName: contact?.first_name || '',
  };
}

async function sync() {
  if (syncing) return syncing;
  syncing = (async () => {
    const [allInvoices, contacts] = await Promise.all([
      fetchAll('/invoices', {}, 'invoices'),
      fetchAll('/contacts', { contact_type: 'customer' }, 'contacts'),
    ]);

    contactsById = new Map(contacts.map((c) => [String(c.contact_id), c]));
    extraById.clear();
    const seen = new Set();
    const today = new Date().toISOString().slice(0, 10);

    const invoices = allInvoices
      .filter((inv) => {
        const id = String(inv.invoice_id || '');
        return id && !seen.has(id) && seen.add(id);
      })
      .filter((inv) => String(inv.status || '').toLowerCase() !== 'void')
      .map((inv) => buildInvoice(inv, contactsById.get(String(inv.customer_id)), today))
      .sort((a, b) => {
        if (a.paid !== b.paid) return a.paid ? 1 : -1;
        if (!a.paid) return (a.dueDate || '').localeCompare(b.dueDate || '') || a.number.localeCompare(b.number);
        return (b.date || '').localeCompare(a.date || '') || b.number.localeCompare(a.number);
      });

    cache = { syncedAt: new Date().toISOString(), invoices, currency: invoices[0]?.currency || null };
    return cache;
  })();

  try {
    return await syncing;
  } finally {
    syncing = null;
  }
}

// Unsent = not void in Zoho and never successfully sent from the portal (test sends don't count)
async function getUnsent({ refresh = false } = {}) {
  if (refresh || !cache || Date.now() - new Date(cache.syncedAt) > CACHE_MS) await sync();
  const sent = history.sentInvoiceIds();
  const invoices = cache.invoices.filter((i) => !sent.has(i.id));
  return { syncedAt: cache.syncedAt, currency: cache.currency, invoices };
}

// Fetch one invoice by Zoho invoice_id or invoice_number (checks cache first, then Zoho)
async function getById(idOrNumber) {
  const key = String(idOrNumber || '').trim();
  if (!key) return null;
  const match = (list) => list?.find((i) => i.id === key || i.number === key);
  const cached = match(cache?.invoices) || match([...extraById.values()]);
  if (cached) return cached;

  if (/^\d+$/.test(key)) {
    const inv = (await zoho.request('GET', `/invoices/${key}`)).invoice;
    if (!inv || String(inv.status || '').toLowerCase() === 'void') return null;
    let contact = contactsById.get(String(inv.customer_id));
    if (!contact && inv.customer_id) {
      try {
        contact = (await zoho.request('GET', `/contacts/${inv.customer_id}`)).contact;
        if (contact) contactsById.set(String(inv.customer_id), contact);
      } catch {
        // contact lookup is best-effort for phone number
      }
    }
    const built = buildInvoice(inv, contact);
    extraById.set(built.id, built);
    if (cache && !cache.invoices.some((i) => i.id === built.id)) {
      cache.invoices.push(built);
    }
    return built;
  }

  await sync();
  return match(cache?.invoices) || null;
}

// Cached numbers only (never calls Zoho) — for the navbar badge
function cachedUnsentCount() {
  if (!cache) return null;
  const sent = history.sentInvoiceIds();
  return cache.invoices.filter((i) => !sent.has(i.id)).length;
}

// Look up invoices by id from the cache (for sending)
function getCached(ids) {
  const set = new Set((ids || []).map(String));
  const map = new Map();
  for (const i of cache?.invoices || []) if (set.has(i.id)) map.set(i.id, i);
  for (const i of extraById.values()) if (set.has(i.id) && !map.has(i.id)) map.set(i.id, i);
  return [...map.values()];
}

// Strip internal fields before sending to the browser
const publicInvoice = ({ raw, contactFirstName, customerId, ...rest }) => rest;

// ---- PDF Templates (water bills vs maintenance) ----
const isWaterInvoice = (invoiceNumber) => /^WB/i.test(String(invoiceNumber || '').trim());

/** Returns the Zoho PDF template name or ID to use for a given invoice number. */
function templateForInvoice(invoiceNumber) {
  return isWaterInvoice(invoiceNumber) ? WATER_TEMPLATE : MAINTENANCE_TEMPLATE;
}

async function listTemplates(refresh = false) {
  if (!refresh && templateCache && Date.now() - templateCache.fetchedAt < CACHE_MS) {
    return templateCache.templates;
  }
  if (templatesLoading) return templatesLoading;
  templatesLoading = (async () => {
    const data = await zoho.request('GET', '/invoices/templates');
    const templates = data.templates || data.invoice_templates || [];
    templateCache = { fetchedAt: Date.now(), templates };
    return templates;
  })();
  try {
    return await templatesLoading;
  } finally {
    templatesLoading = null;
  }
}

function matchTemplate(templates, target) {
  const needle = String(target || '').trim().toLowerCase();
  if (!needle) return null;
  const exact = templates.find(
    (t) => String(t.template_id || '').trim().toLowerCase() === needle
      || String(t.template_name || '').trim().toLowerCase() === needle
  );
  if (exact) return exact;
  // Fall back to space/underscore-insensitive name matching (e.g. "test 1.1" -> "test_1.1")
  const normalizeName = (s) => String(s || '').trim().toLowerCase().replace(/[\s_]+/g, ' ');
  const normNeedle = normalizeName(target);
  return templates.find((t) => normalizeName(t.template_name) === normNeedle) || null;
}

/** Resolves a Zoho invoice PDF template name or ID to its numeric template_id. */
async function resolveTemplateId(target) {
  let templates = await listTemplates(false);
  let hit = matchTemplate(templates, target);
  if (!hit) {
    templates = await listTemplates(true);
    hit = matchTemplate(templates, target);
  }
  if (!hit) {
    const names = templates.map((t) => t.template_name).filter(Boolean).join(', ') || 'none';
    throw new zoho.ZohoError(`PDF template "${target}" was not found in Zoho Books (available: ${names}).`);
  }
  return String(hit.template_id);
}

async function setInvoiceTemplate(invoice, templateId, wantedName) {
  try {
    await zoho.request('PUT', `/invoices/${invoice.invoice_id}/templates/${templateId}`);
  } catch (err) {
    if (err instanceof zoho.ZohoError && (err.status === 401 || err.status === 403)) {
      throw new zoho.ZohoError(
        `Permission needed to set PDF template "${wantedName}" (${err.message}). Disconnect and Reconnect Zoho Books in Settings.`,
        { code: err.code, status: err.status }
      );
    }
    if (err instanceof zoho.ZohoError && (err.status === 404 || err.status === 405)) {
      await zoho.request('PUT', `/invoices/${invoice.invoice_id}`, {
        data: { template_id: templateId },
      });
      return;
    }
    throw err;
  }
}

/**
 * Ensures the invoice uses the matching Zoho PDF template (water bill vs maintenance)
 * and downloads its rendered PDF buffer.
 */
async function fetchPdf(invoiceOrId, { withMeta = false } = {}) {
  const invoice = typeof invoiceOrId === 'object' && invoiceOrId !== null
    ? invoiceOrId
    : (await zoho.request('GET', `/invoices/${invoiceOrId}`)).invoice;
  if (!invoice?.invoice_id) throw new zoho.ZohoError('Invoice not found in Zoho Books');

  const wanted = templateForInvoice(invoice.invoice_number);
  const templateId = await resolveTemplateId(wanted);

  if (String(invoice.template_id || '') !== templateId) {
    await setInvoiceTemplate(invoice, templateId, wanted);
  }

  const pdf = Buffer.from(
    await zoho.request('GET', `/invoices/${invoice.invoice_id}`, {
      params: { accept: 'pdf', template_id: templateId },
      responseType: 'arraybuffer',
    })
  );
  return withMeta ? { pdf, invoiceNumber: invoice.invoice_number, templateName: wanted, templateId } : pdf;
}

async function templateDiagnostics() {
  const templates = await listTemplates(true);
  const waterMatch = matchTemplate(templates, WATER_TEMPLATE);
  const maintenanceMatch = matchTemplate(templates, MAINTENANCE_TEMPLATE);
  return {
    water: { configured: WATER_TEMPLATE, matched: waterMatch ? { id: waterMatch.template_id, name: waterMatch.template_name } : null },
    maintenance: { configured: MAINTENANCE_TEMPLATE, matched: maintenanceMatch ? { id: maintenanceMatch.template_id, name: maintenanceMatch.template_name } : null },
    available: templates.map((t) => ({ id: t.template_id, name: t.template_name, default: Boolean(t.is_default) })),
  };
}

function clearTemplateCache() {
  templateCache = null;
}

module.exports = {
  sync,
  getUnsent,
  getById,
  cachedUnsentCount,
  getCached,
  publicInvoice,
  normalizePhone,
  phoneInfo,
  isWaterInvoice,
  templateForInvoice,
  resolveTemplateId,
  fetchPdf,
  templateDiagnostics,
  clearTemplateCache,
};
