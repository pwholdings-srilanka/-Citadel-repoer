// Customer payments (Payments Received) from Zoho Books, joined with resident phone numbers.

const zoho = require('./zoho');
const history = require('./history');
const invoices = require('./invoices');

const CACHE_MS = 10 * 60 * 1000;

let cache = null; // { syncedAt, payments: [...], currency }
let syncing = null;
let contactsById = new Map();
const extraById = new Map();

function permissionError(err, action) {
  if (err instanceof zoho.ZohoError && (err.status === 401 || err.status === 403)) {
    return new zoho.ZohoError(
      `Permission needed to ${action} in Zoho Books. Disconnect and Reconnect Zoho Books in Settings.`,
      { code: 'permission', status: err.status }
    );
  }
  return err;
}

async function fetchAll(reqPath, params, listKey) {
  const items = [];
  for (let page = 1; page <= 20; page++) {
    const data = await zoho.request('GET', reqPath, { params: { ...params, per_page: 200, page } });
    items.push(...(data[listKey] || []));
    if (!data.page_context?.has_more_page) break;
  }
  return items;
}

function formatMode(p) {
  if (p.payment_mode_formatted) return p.payment_mode_formatted;
  const raw = String(p.payment_mode || '').trim();
  if (!raw) return '';
  const map = {
    cash: 'Cash',
    check: 'Cheque',
    cheque: 'Cheque',
    banktransfer: 'Bank Transfer',
    bankremittance: 'Bank Remittance',
    creditcard: 'Credit Card',
    autotransaction: 'Auto Transaction',
    others: 'Others',
  };
  return map[raw.toLowerCase()] || raw;
}

function buildPayment(p, contact) {
  const { phone, problem } = invoices.phoneInfo(contact);
  const invList = Array.isArray(p.invoices) ? p.invoices.map((i) => i.invoice_number).filter(Boolean).join(', ') : '';
  const invoiceNumbers = p.invoice_numbers || invList || '';
  const number = String(p.payment_number || p.payment_id || '');
  return {
    id: String(p.payment_id),
    number,
    docType: 'payment',
    customerId: p.customer_id,
    name: p.customer_name || contact?.contact_name || '',
    firstName: (contact?.first_name || p.customer_name || '').trim().split(/\s+/)[0],
    phone,
    phoneProblem: problem,
    amount: Number(p.amount || 0),
    unusedAmount: Number(p.unused_amount || 0),
    currency: p.currency_code || 'LKR',
    date: p.date || '',
    dueDate: p.date || '',
    mode: formatMode(p),
    reference: p.reference_number || '',
    invoiceNumbers,
    raw: {
      payment_id: p.payment_id,
      payment_number: number,
      customer_name: p.customer_name,
      date: p.date,
      amount: p.amount,
      currency_code: p.currency_code || 'LKR',
      payment_mode: p.payment_mode,
      payment_mode_formatted: formatMode(p),
      reference_number: p.reference_number || '',
      invoice_numbers: invoiceNumbers,
      invoices: p.invoices,
    },
    contactFirstName: contact?.first_name || '',
  };
}

async function sync() {
  if (syncing) return syncing;
  syncing = (async () => {
    let allPayments;
    let contacts;
    try {
      [allPayments, contacts] = await Promise.all([
        fetchAll('/customerpayments', {}, 'customerpayments'),
        fetchAll('/contacts', { contact_type: 'customer' }, 'contacts'),
      ]);
    } catch (err) {
      throw permissionError(err, 'read Payments Received');
    }

    contactsById = new Map(contacts.map((c) => [String(c.contact_id), c]));
    extraById.clear();
    const seen = new Set();

    const payments = allPayments
      .filter((p) => {
        const id = String(p.payment_id || '');
        return id && !seen.has(id) && seen.add(id);
      })
      .map((p) => buildPayment(p, contactsById.get(String(p.customer_id))))
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.number.localeCompare(a.number));

    cache = { syncedAt: new Date().toISOString(), payments, currency: payments[0]?.currency || null };
    return cache;
  })();

  try {
    return await syncing;
  } finally {
    syncing = null;
  }
}

async function getUnsent({ refresh = false } = {}) {
  if (refresh || !cache || Date.now() - new Date(cache.syncedAt) > CACHE_MS) await sync();
  const sent = history.sentPaymentIds();
  const payments = cache.payments.filter((p) => !sent.has(p.id));
  return { syncedAt: cache.syncedAt, currency: cache.currency, payments };
}

async function getById(idOrNumber) {
  const key = String(idOrNumber || '').trim();
  if (!key) return null;
  const match = (list) => list?.find((p) => p.id === key || p.number === key);
  const cached = match(cache?.payments) || match([...extraById.values()]);
  if (cached) return cached;

  if (/^\d+$/.test(key)) {
    let payment;
    try {
      payment = (await zoho.request('GET', `/customerpayments/${key}`)).payment;
    } catch (err) {
      throw permissionError(err, 'read payment details');
    }
    if (!payment?.payment_id) return null;
    let contact = contactsById.get(String(payment.customer_id));
    if (!contact && payment.customer_id) {
      try {
        contact = (await zoho.request('GET', `/contacts/${payment.customer_id}`)).contact;
        if (contact) contactsById.set(String(payment.customer_id), contact);
      } catch {
        // contact lookup is best-effort for phone number
      }
    }
    const built = buildPayment(payment, contact);
    extraById.set(built.id, built);
    if (cache && !cache.payments.some((p) => p.id === built.id)) {
      cache.payments.unshift(built);
    }
    return built;
  }

  await sync();
  return match(cache?.payments) || null;
}

function getCached(ids) {
  const set = new Set((ids || []).map(String));
  const map = new Map();
  for (const p of cache?.payments || []) if (set.has(p.id)) map.set(p.id, p);
  for (const p of extraById.values()) if (set.has(p.id) && !map.has(p.id)) map.set(p.id, p);
  return [...map.values()];
}

async function fetchPdf(paymentOrId, { withMeta = false } = {}) {
  const paymentObj = typeof paymentOrId === 'object' && paymentOrId !== null ? paymentOrId : null;
  const paymentId = paymentObj ? String(paymentObj.payment_id || paymentObj.id || '') : String(paymentOrId || '');
  if (!/^\d+$/.test(paymentId)) throw new zoho.ZohoError('Invalid payment id');

  try {
    const pdf = Buffer.from(
      await zoho.request('GET', `/customerpayments/${paymentId}`, {
        params: { accept: 'pdf' },
        responseType: 'arraybuffer',
      })
    );
    return withMeta ? { pdf, paymentNumber: paymentObj?.payment_number || paymentId } : pdf;
  } catch (err) {
    throw permissionError(err, 'download payment receipt PDFs');
  }
}

const publicPayment = ({ raw, contactFirstName, customerId, ...rest }) => rest;

module.exports = {
  sync,
  getUnsent,
  getById,
  getCached,
  fetchPdf,
  publicPayment,
};
