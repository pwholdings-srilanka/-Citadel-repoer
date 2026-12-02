// WhatsApp message template: stored in SQLite, filled in per invoice with {placeholders}.

const { getJSON, setJSON } = require('./db');

const KEY = 'message_template';
const PAYMENT_KEY = 'payment_message_template';
const MAX_LENGTH = 1000;

const DEFAULT_TEXT = `Dear {first_name},

Please find attached invoice {invoice_no} for {amount}, due {due_date}.

Thank you,
Citadel Residences Management`;

const DEFAULT_PAYMENT_TEXT = `Dear {first_name},

Thank you for your payment of {amount} received on {payment_date} (Receipt #{payment_no}).

Thank you,
Citadel Residences Management`;

// Placeholders residents can see in the message. {unit} is not available: Zoho has no unit field yet.
const VARIABLES = {
  first_name: 'Resident’s first name',
  resident_name: 'Resident’s full name (as in Zoho)',
  invoice_no: 'Invoice number',
  invoice_date: 'Invoice date',
  amount: 'Amount due, with currency',
  due_date: 'Due date',
};

const PAYMENT_VARIABLES = {
  first_name: 'Resident’s first name',
  resident_name: 'Resident’s full name (as in Zoho)',
  payment_no: 'Payment receipt number',
  payment_date: 'Payment date',
  amount: 'Amount received, with currency',
  payment_mode: 'Payment mode (Cash, Bank Transfer, etc.)',
  reference_no: 'Reference number',
  invoice_no: 'Applied invoice number(s)',
};

function get() {
  const saved = getJSON(KEY);
  return {
    text: saved?.text ?? DEFAULT_TEXT,
    updatedAt: saved?.updatedAt ?? null,
    isDefault: !saved,
  };
}

function getPayment() {
  const saved = getJSON(PAYMENT_KEY);
  return {
    text: saved?.text ?? DEFAULT_PAYMENT_TEXT,
    updatedAt: saved?.updatedAt ?? null,
    isDefault: !saved,
  };
}

// Returns an error message, or null if the text is OK
function validateWith(text, vars) {
  if (typeof text !== 'string' || !text.trim()) return 'The message can’t be empty.';
  if (text.length > MAX_LENGTH) return `The message is too long (${text.length} of ${MAX_LENGTH} characters).`;
  const unknown = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((v) => !(v in vars));
  if (unknown.length) return `Unknown field${unknown.length > 1 ? 's' : ''}: ${[...new Set(unknown)].map((v) => `{${v}}`).join(', ')}.`;
  return null;
}

const validate = (text) => validateWith(text, VARIABLES);
const validatePayment = (text) => validateWith(text, PAYMENT_VARIABLES);

function save(text) {
  const error = validate(text);
  if (error) throw new Error(error);
  setJSON(KEY, { text: text.replace(/\r\n/g, '\n'), updatedAt: new Date().toISOString() });
  return get();
}

function savePayment(text) {
  const error = validatePayment(text);
  if (error) throw new Error(error);
  setJSON(PAYMENT_KEY, { text: text.replace(/\r\n/g, '\n'), updatedAt: new Date().toISOString() });
  return getPayment();
}

// ---- Filling in values ----
const fmtDate = (ymd) => {
  if (!ymd) return '';
  const d = new Date(`${ymd}T00:00:00`);
  return Number.isNaN(d.getTime()) ? ymd : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
const fmtMoney = (amount, currency) =>
  `${currency || ''} ${Number(amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim();

// Values for one invoice. `contact` (optional) gives a better first name.
function valuesFor(invoice, contact) {
  const fullName = invoice.customer_name || contact?.contact_name || '';
  return {
    first_name: (contact?.first_name || fullName.split(/\s+/)[0] || '').trim(),
    resident_name: fullName,
    invoice_no: invoice.invoice_number || '',
    invoice_date: fmtDate(invoice.date),
    amount: fmtMoney(Number(invoice.balance) > 0 ? invoice.balance : (invoice.total ?? invoice.balance), invoice.currency_code),
    due_date: fmtDate(invoice.due_date),
  };
}

function valuesForPayment(payment, contact) {
  const fullName = payment.customer_name || contact?.contact_name || '';
  const invList = Array.isArray(payment.invoices) ? payment.invoices.map((i) => i.invoice_number).filter(Boolean).join(', ') : '';
  return {
    first_name: (contact?.first_name || fullName.split(/\s+/)[0] || '').trim(),
    resident_name: fullName,
    payment_no: payment.payment_number || String(payment.payment_id || ''),
    payment_date: fmtDate(payment.date),
    amount: fmtMoney(payment.amount, payment.currency_code),
    payment_mode: payment.payment_mode_formatted || payment.payment_mode || '',
    reference_no: payment.reference_number || '',
    invoice_no: payment.invoice_numbers || invList || '',
  };
}

function render(text, values) {
  return text.replace(/\{(\w+)\}/g, (match, key) => (key in values ? values[key] : match));
}

module.exports = {
  get,
  save,
  validate,
  getPayment,
  savePayment,
  validatePayment,
  render,
  valuesFor,
  valuesForPayment,
  VARIABLES,
  PAYMENT_VARIABLES,
  DEFAULT_TEXT,
  DEFAULT_PAYMENT_TEXT,
  MAX_LENGTH,
};
