// Sends invoices on WhatsApp: one batch ("job") at a time, one message at a time, with pauses.
//
// For every invoice:
//   1. Re-read the invoice from Zoho (skip it if it was paid since the last sync)
//   2. Fill in the message template
//   3. Download the invoice PDF from Zoho
//   4. Check the number is on WhatsApp, then send the PDF with the message as its caption
// Delivery receipts later move the row from "sent" to "delivered" / "read".
//
// TEST MODE (SEND_MODE=test in .env, the default): every message goes to TEST_PHONE instead of
// the resident, with a "TEST" header saying who it was meant for. Test sends never mark an
// invoice as sent. Set SEND_MODE=live only when you are ready to message residents.

const crypto = require('crypto');
const { EventEmitter } = require('events');
const zoho = require('./zoho');
const whatsapp = require('./whatsapp');
const history = require('./history');
const invoices = require('./invoices');
const payments = require('./payments');
const template = require('./template');
const { db } = require('./db');

const MAX_PER_JOB = 100;
const saveSentText = db.prepare('UPDATE sends SET message = ?, amount = ? WHERE id = ?');

function config() {
  const mode = (process.env.SEND_MODE || 'test').trim().toLowerCase() === 'live' ? 'live' : 'test';
  const testPhone = invoices.normalizePhone(process.env.TEST_PHONE || '');
  const min = Math.max(2, Number(process.env.SEND_DELAY_MIN) || 5);
  const max = Math.max(min, Number(process.env.SEND_DELAY_MAX) || 9);
  return { mode, testMode: mode === 'test', testPhone, delayMin: min, delayMax: max };
}

class SendError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const jobs = new Map(); // jobId -> { emitter, stop, running }
let activeJobId = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Public snapshot for the progress window ----
function snapshot(jobId) {
  const job = history.getJob(jobId);
  if (!job) return null;
  const rt = jobs.get(jobId);
  const items = job.sends.map((s) => ({
    id: s.id,
    docType: s.doc_type || 'invoice',
    invoiceId: s.invoice_id,
    number: s.invoice_number,
    name: s.customer_name,
    phone: s.phone,
    amount: s.amount,
    currency: s.currency,
    status: s.status,
    error: s.error,
  }));
  const ok = items.filter((i) => ['sent', 'delivered', 'read'].includes(i.status)).length;
  const failed = items.filter((i) => i.status === 'failed').length;
  return {
    id: job.id,
    docType: items[0]?.docType || 'invoice',
    createdAt: job.created_at,
    finished: Boolean(job.finished_at),
    stopped: Boolean(job.stopped),
    running: Boolean(rt?.running),
    stopping: Boolean(rt?.stop && rt?.running),
    testMode: Boolean(job.test_mode),
    total: items.length,
    done: ok + failed,
    ok,
    failed,
    items,
  };
}

function emit(jobId) {
  jobs.get(jobId)?.emitter.emit('change', snapshot(jobId));
}

// ---- Starting a job ----
// Message text for one send: `custom` (edited in the confirm window, this send only) or the saved template
function messageText(custom, docType = 'invoice') {
  const isPayment = docType === 'payment';
  if (custom == null || custom === '') return (isPayment ? template.getPayment() : template.get()).text;
  const error = isPayment ? template.validatePayment(custom) : template.validate(custom);
  if (error) throw new SendError(error);
  return String(custom).replace(/\r\n/g, '\n');
}

async function start({ invoiceIds, resend = false, text = null, phoneOverrides = null, docType = 'invoice' }) {
  const type = docType === 'payment' ? 'payment' : 'invoice';
  const cfg = { ...config(), docType: type, text: messageText(text, type) };
  if (activeJobId) throw new SendError('Another batch is still sending. Wait for it to finish first.', 409);
  if (cfg.testMode && !cfg.testPhone) {
    throw new SendError('Test mode is on, but TEST_PHONE in .env is empty or not a valid number. Add your own number there, then restart the portal.');
  }
  if (!whatsapp.getSocket()) throw new SendError('WhatsApp is not connected. Link it in Settings first.', 409);
  if (zoho.status().state !== 'connected') throw new SendError('Zoho Books is not connected.', 409);

  const label = type === 'payment' ? 'payments' : 'invoices';
  const ids = [...new Set((invoiceIds || []).map(String).filter((id) => /^\d+$/.test(id)))];
  if (!ids.length) throw new SendError(`No ${label} selected.`);
  if (ids.length > MAX_PER_JOB) throw new SendError(`Send at most ${MAX_PER_JOB} ${label} at a time.`);

  const overrides = new Map();
  if (phoneOverrides && typeof phoneOverrides === 'object') {
    for (const [id, raw] of Object.entries(phoneOverrides)) {
      if (raw == null || String(raw).trim() === '') continue;
      const phone = invoices.normalizePhone(raw);
      if (!phone) throw new SendError(`Invalid WhatsApp number: "${String(raw).trim()}"`);
      overrides.set(String(id), phone);
    }
  }

  const source = type === 'payment' ? payments : invoices;
  // Details come from the last sync; sync once or fetch individual records if missing
  let found = source.getCached(ids);
  if (found.length < ids.length) {
    await source.sync();
    found = source.getCached(ids);
    const have = new Set(found.map((i) => i.id));
    for (const id of ids) {
      if (have.has(id)) continue;
      const one = await source.getById(id);
      if (one) found.push(one);
    }
  }
  const alreadySent = resend || cfg.testMode ? new Set() : (type === 'payment' ? history.sentPaymentIds() : history.sentInvoiceIds());
  const list = found
    .filter((i) => !alreadySent.has(i.id))
    .map((i) => (overrides.has(i.id) ? { ...i, phone: overrides.get(i.id) } : i));
  const noPhone = list.filter((i) => !i.phone);
  const sendable = list.filter((i) => i.phone);
  if (!sendable.length) {
    throw new SendError(
      noPhone.length
        ? `None of the selected ${label} have a phone number.`
        : `These ${label} are already sent, void, or no longer in Zoho. Sync and try again.`
    );
  }

  const jobId = crypto.randomUUID();
  history.createJob(jobId, sendable.length, cfg.testMode);
  for (const item of sendable) {
    history.addSend({
      job_id: jobId,
      doc_type: type,
      invoice_id: item.id,
      invoice_number: item.number,
      customer_id: item.customerId,
      customer_name: item.name,
      phone: cfg.testMode ? cfg.testPhone : item.phone,
      amount: item.amount,
      currency: item.currency,
      due_date: item.dueDate,
      test_mode: cfg.testMode,
    });
  }

  jobs.set(jobId, { emitter: new EventEmitter().setMaxListeners(20), stop: false, running: true });
  activeJobId = jobId;
  run(jobId, sendable, cfg).catch((err) => console.error('[send] Job crashed:', err));
  return { jobId, skipped: { noPhone: noPhone.length, notFound: ids.length - found.length, alreadySent: found.length - list.length } };
}

// ---- The worker ----
async function run(jobId, list, cfg) {
  const rt = jobs.get(jobId);
  const rows = history.getJob(jobId).sends;
  const byInvoice = new Map(list.map((i) => [i.id, i]));
  console.log(`[send] Job ${jobId.slice(0, 8)}: ${rows.length} invoice(s), ${cfg.testMode ? `TEST MODE -> ${cfg.testPhone}` : 'LIVE'}`);

  try {
    for (let n = 0; n < rows.length; n++) {
      const row = rows[n];
      if (rt.stop) break;

      // WhatsApp must be connected; give a dropped connection up to 60 s to come back
      const sock = await whatsapp.waitForConnection(60000);
      if (!sock) {
        for (const r of rows.slice(n)) {
          history.setStatus(r.id, 'failed', { error: 'WhatsApp disconnected while sending' });
        }
        emit(jobId);
        break;
      }

      history.setStatus(row.id, 'sending');
      emit(jobId);

      try {
        const cached = byInvoice.get(row.invoice_id);
        let fresh;
        let text;
        let pdf;
        let fileName;
        let sentAmount;

        if (cfg.docType === 'payment') {
          fresh = (await zoho.request('GET', `/customerpayments/${row.invoice_id}`)).payment;
          if (!fresh) throw new Error('Not sent: this payment was not found in Zoho');
          text = template.render(cfg.text, template.valuesForPayment(fresh, { first_name: cached?.contactFirstName }));
          if (cfg.testMode) {
            text = `🧪 TEST — meant for ${fresh.customer_name} (${cached?.phone || 'no number'})\n\n${text}`;
          }
          pdf = await payments.fetchPdf(fresh);
          fileName = `Receipt-${fresh.payment_number || fresh.payment_id}.pdf`;
          sentAmount = Number(fresh.amount || 0);
        } else {
          // 1. Fresh invoice from Zoho
          fresh = (await zoho.request('GET', `/invoices/${row.invoice_id}`)).invoice;
          if (!fresh || String(fresh.status || '').toLowerCase() === 'void') {
            throw new Error(`Not sent: the invoice is ${fresh?.status || 'not found'} in Zoho`);
          }

          // 2. Message
          text = template.render(cfg.text, template.valuesFor(fresh, { first_name: cached?.contactFirstName }));
          if (cfg.testMode) {
            text = `🧪 TEST — meant for ${fresh.customer_name} (${cached?.phone || 'no number'})\n\n${text}`;
          }

          // 3. PDF (uses water-bill or maintenance template based on invoice number)
          pdf = await invoices.fetchPdf(fresh);
          fileName = `${fresh.invoice_number}.pdf`;
          sentAmount = Number(fresh.balance) > 0 ? Number(fresh.balance) : Number(fresh.total || 0);
        }

        // 4. Recipient on WhatsApp?
        const [hit] = (await sock.onWhatsApp(row.phone)) || [];
        if (!hit?.exists) throw new Error('This number is not on WhatsApp');

        const msg = await sock.sendMessage(hit.jid, {
          document: pdf,
          mimetype: 'application/pdf',
          fileName,
          caption: text,
        });
        history.setStatus(row.id, 'sent', { waMessageId: msg?.key?.id || null });
        saveSentText.run(text, sentAmount, row.id); // keep the exact text that was sent
      } catch (err) {
        const reason = err instanceof zoho.ZohoError ? `Zoho: ${err.message}` : err.message || 'Unknown error';
        history.setStatus(row.id, 'failed', { error: reason.slice(0, 300) });
        console.warn(`[send] ${row.invoice_number} failed: ${reason}`);
      }
      emit(jobId);

      // Pause between messages (random, so it doesn't look automated), checking for Stop
      if (n < rows.length - 1) {
        const wait = (cfg.delayMin + Math.random() * (cfg.delayMax - cfg.delayMin)) * 1000;
        const until = Date.now() + wait;
        while (Date.now() < until && !rt.stop) await sleep(250);
      }
    }
  } finally {
    const removed = history.removeQueued(jobId); // never attempted (Stop)
    history.finishJob(jobId, rt.stop);
    rt.running = false;
    activeJobId = null;
    emit(jobId);
    const s = snapshot(jobId);
    console.log(`[send] Job ${jobId.slice(0, 8)} finished: ${s.ok} sent, ${s.failed} failed${removed ? `, ${removed} not attempted (stopped)` : ''}`);
    // Keep the runtime around briefly so late subscribers get the final state
    setTimeout(() => jobs.delete(jobId), 10 * 60 * 1000).unref();
  }
}

function stop(jobId) {
  const rt = jobs.get(jobId);
  if (!rt?.running) return false;
  rt.stop = true;
  emit(jobId);
  return true;
}

// Subscribe to a job's progress; returns an unsubscribe function
function subscribe(jobId, fn) {
  const rt = jobs.get(jobId);
  if (!rt) return () => {};
  rt.emitter.on('change', fn);
  return () => rt.emitter.off('change', fn);
}

const activeJob = () => activeJobId;

// Message preview for the confirm window (from the last sync, no Zoho call)
// `custom` previews edited text without saving it; `template` is the raw text to start editing from.
function preview(id, custom = null, phoneOverride = null, docType = 'invoice') {
  const isPayment = docType === 'payment';
  const [item] = (isPayment ? payments : invoices).getCached([String(id)]);
  if (!item) return null;
  const cfg = config();
  const raw = messageText(custom, isPayment ? 'payment' : 'invoice');
  const values = isPayment
    ? template.valuesForPayment(item.raw, { first_name: item.contactFirstName })
    : template.valuesFor(item.raw, { first_name: item.contactFirstName });
  let text = template.render(raw, values);
  const displayPhone = (phoneOverride ? invoices.normalizePhone(phoneOverride) : null) || item.phone;
  if (cfg.testMode) text = `🧪 TEST — meant for ${item.name} (${displayPhone || 'no number'})\n\n${text}`;
  return {
    text,
    template: raw,
    fileName: isPayment ? `Receipt-${item.number}.pdf` : `${item.number}.pdf`,
    name: item.name,
  };
}

// Delivery receipts from WhatsApp
whatsapp.events.on('receipt', (waMessageId, status) => {
  if (history.applyReceipt(waMessageId, status)) {
    for (const [jobId] of jobs) emit(jobId);
  }
});

// Anything left half-done by a crash or restart is marked failed
const interrupted = history.failInterrupted();
if (interrupted) console.warn(`[send] ${interrupted} message(s) were interrupted by a restart and marked failed.`);

module.exports = { start, stop, snapshot, subscribe, activeJob, preview, config, SendError };
