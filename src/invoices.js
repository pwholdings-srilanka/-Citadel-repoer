// Open invoices from Zoho Books, joined with resident phone numbers, minus what was already sent.
//
// One sync = 3 Zoho calls (unpaid + partially paid invoices, customer contacts), cached in memory.
// Pages use the cache; "Sync from Zoho" (or a cache older than 10 minutes) fetches again.

const zoho = require('./zoho');
const history = require('./history');

const CACHE_MS = 10 * 60 * 1000;
const COUNTRY_CODE = String(process.env.DEFAULT_COUNTRY_CODE || '94').replace(/\D/g, '');

let cache = null; // { syncedAt, invoices: [...], currency }
let syncing = null;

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

async function sync() {
  if (syncing) return syncing;
  syncing = (async () => {
    const [unpaid, partial, contacts] = await Promise.all([
      fetchAll('/invoices', { status: 'unpaid' }, 'invoices'),
      fetchAll('/invoices', { status: 'partially_paid' }, 'invoices'),
      fetchAll('/contacts', { contact_type: 'customer' }, 'contacts'),
    ]);

    const byContact = new Map(contacts.map((c) => [c.contact_id, c]));
    const seen = new Set();
    const today = new Date().toISOString().slice(0, 10);

    const invoices = [...unpaid, ...partial]
      .filter((inv) => !seen.has(inv.invoice_id) && seen.add(inv.invoice_id))
      .filter((inv) => Number(inv.balance) > 0)
      .map((inv) => {
        const contact = byContact.get(inv.customer_id);
        const { phone, problem } = phoneInfo(contact);
        return {
          id: inv.invoice_id,
          number: inv.invoice_number,
          customerId: inv.customer_id,
          name: inv.customer_name,
          firstName: (contact?.first_name || inv.customer_name || '').trim().split(/\s+/)[0],
          phone,
          phoneProblem: problem, // null | 'missing' | 'landline' | 'invalid'
          amount: Number(inv.balance),
          total: Number(inv.total),
          currency: inv.currency_code,
          date: inv.date,
          dueDate: inv.due_date,
          overdue: Boolean(inv.due_date) && inv.due_date < today,
          partiallyPaid: inv.status === 'partially_paid' || Number(inv.balance) < Number(inv.total),
          // kept for the message template (phase 6)
          raw: {
            invoice_id: inv.invoice_id,
            invoice_number: inv.invoice_number,
            customer_name: inv.customer_name,
            date: inv.date,
            due_date: inv.due_date,
            balance: inv.balance,
            total: inv.total,
            currency_code: inv.currency_code,
          },
          contactFirstName: contact?.first_name || '',
        };
      })
      .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || '') || a.number.localeCompare(b.number));

    cache = { syncedAt: new Date().toISOString(), invoices, currency: invoices[0]?.currency || null };
    return cache;
  })();

  try {
    return await syncing;
  } finally {
    syncing = null;
  }
}

// Unsent = open in Zoho and never successfully sent from the portal (test sends don't count)
async function getUnsent({ refresh = false } = {}) {
  if (refresh || !cache || Date.now() - new Date(cache.syncedAt) > CACHE_MS) await sync();
  const sent = history.sentInvoiceIds();
  const invoices = cache.invoices.filter((i) => !sent.has(i.id));
  return { syncedAt: cache.syncedAt, currency: cache.currency, invoices };
}

// Cached numbers only (never calls Zoho) — for the navbar badge
function cachedUnsentCount() {
  if (!cache) return null;
  const sent = history.sentInvoiceIds();
  return cache.invoices.filter((i) => !sent.has(i.id)).length;
}

// Look up invoices by id from the cache (for sending)
function getCached(ids) {
  const set = new Set(ids);
  return (cache?.invoices || []).filter((i) => set.has(i.id));
}

// Strip internal fields before sending to the browser
const publicInvoice = ({ raw, contactFirstName, customerId, ...rest }) => rest;

module.exports = { sync, getUnsent, cachedUnsentCount, getCached, publicInvoice, normalizePhone, phoneInfo };
