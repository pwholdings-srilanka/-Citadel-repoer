const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('node:module');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'citadel-sender-test-'));
process.env.PORTAL_DATA_DIR = tmpDir;
process.env.ZOHO_REGION = 'com';
process.env.ZOHO_CLIENT_ID = 'test-client';
process.env.ZOHO_CLIENT_SECRET = 'test-secret';
process.env.ZOHO_REDIRECT_URI = 'https://example.com/zoho/callback';
process.env.ZOHO_ORG_ID = '891974444';
process.env.SEND_MODE = 'live';

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'axios') {
    const fn = async () => ({ data: {} });
    fn.post = async () => ({ data: {} });
    return fn;
  }
  if (request === 'qrcode') return { toString: async () => '<svg/>' };
  if (request === 'pino') return () => ({});
  if (request === 'better-sqlite3') {
    return class MockDB {
      pragma() {}
      exec() {}
      prepare() {
        return { get: () => null, run: () => ({ changes: 0, lastInsertRowid: 0 }), all: () => [] };
      }
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

const zoho = require('../src/zoho');
const invoices = require('../src/invoices');
const whatsapp = require('../src/whatsapp');
const sender = require('../src/sender');
const template = require('../src/template');
const history = require('../src/history');

test.after(() => {
  Module._load = origLoad;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('sender.preview renders custom template text with invoice values', async () => {
  const originalRequest = zoho.request;
  zoho.request = async (method, reqPath) => {
    if (reqPath === '/invoices') {
      return {
        invoices: [{
          invoice_id: '9001',
          invoice_number: '1012',
          customer_id: 'c1',
          customer_name: '02/06 - MT',
          balance: 76500,
          total: 76500,
          currency_code: 'LKR',
          date: '2025-04-04',
          due_date: '2025-05-04',
          status: 'unpaid',
        }],
        page_context: { has_more_page: false },
      };
    }
    if (reqPath === '/contacts') {
      return {
        contacts: [{ contact_id: 'c1', first_name: '02/06', mobile: '+94777719333' }],
        page_context: { has_more_page: false },
      };
    }
    throw new Error(`Unexpected: ${method} ${reqPath}`);
  };

  try {
    await invoices.sync();
    const res = sender.preview('9001', 'Hi {first_name}, invoice {invoice_no} is {amount}.');
    assert.equal(res.text, 'Hi 02/06, invoice 1012 is LKR 76,500.00.');
    assert.equal(res.template, 'Hi {first_name}, invoice {invoice_no} is {amount}.');
    assert.equal(res.fileName, '1012.pdf');
    assert.equal(res.name, '02/06 - MT');
  } finally {
    zoho.request = originalRequest;
  }
});

test('invoices.sync loads unpaid and paid invoices (excluding void) and renders paid amount', async () => {
  const originalRequest = zoho.request;
  zoho.request = async (method, reqPath) => {
    if (reqPath === '/invoices') {
      return {
        invoices: [
          {
            invoice_id: '9101',
            invoice_number: 'WB-101',
            customer_id: 'c1',
            customer_name: 'Resident A',
            balance: 1500,
            total: 1500,
            currency_code: 'LKR',
            date: '2026-01-01',
            due_date: '2026-01-15',
            status: 'unpaid',
          },
          {
            invoice_id: '9102',
            invoice_number: 'MF1432',
            customer_id: 'c2',
            customer_name: 'Resident B',
            balance: 0,
            total: 105570,
            currency_code: 'LKR',
            date: '2026-07-20',
            due_date: '2026-08-19',
            status: 'paid',
          },
          {
            invoice_id: '9103',
            invoice_number: 'VOID-1',
            customer_id: 'c1',
            customer_name: 'Resident A',
            balance: 0,
            total: 500,
            currency_code: 'LKR',
            date: '2026-01-01',
            due_date: '2026-01-15',
            status: 'void',
          },
        ],
        page_context: { has_more_page: false },
      };
    }
    if (reqPath === '/contacts') {
      return {
        contacts: [
          { contact_id: 'c1', first_name: 'Alice', mobile: '0771234567' },
          { contact_id: 'c2', first_name: 'Bob', mobile: '' },
        ],
        page_context: { has_more_page: false },
      };
    }
    throw new Error(`Unexpected: ${method} ${reqPath}`);
  };

  try {
    const data = await invoices.sync();
    assert.deepEqual(data.invoices.map((i) => i.id), ['9101', '9102']);
    const paid = data.invoices.find((i) => i.id === '9102');
    assert.equal(paid.paid, true);
    assert.equal(paid.amount, 105570);
    assert.equal(paid.phone, null);
    const vals = template.valuesFor(paid.raw, { first_name: paid.contactFirstName });
    assert.equal(vals.amount, 'LKR 105,570.00');
  } finally {
    zoho.request = originalRequest;
  }
});

test('invoices.getById fetches an uncached invoice and contact for sender.preview', async () => {
  const originalRequest = zoho.request;
  zoho.request = async (method, reqPath) => {
    if (method === 'GET' && reqPath === '/invoices/9901') {
      return {
        invoice: {
          invoice_id: '9901',
          invoice_number: 'MF9901',
          customer_id: 'c99',
          customer_name: '05/01 - MT',
          balance: 0,
          total: 42000,
          currency_code: 'LKR',
          date: '2026-02-01',
          due_date: '2026-02-28',
          status: 'paid',
        },
      };
    }
    if (method === 'GET' && reqPath === '/contacts/c99') {
      return {
        contact: { contact_id: 'c99', first_name: 'Nimal', mobile: '0712223334' },
      };
    }
    throw new Error(`Unexpected: ${method} ${reqPath}`);
  };

  try {
    const inv = await invoices.getById('9901');
    assert.equal(inv.id, '9901');
    assert.equal(inv.phone, '+94712223334');
    assert.equal(inv.paid, true);
    const p = sender.preview('9901', 'Amount: {amount}');
    assert.equal(p.text, 'Amount: LKR 42,000.00');
  } finally {
    zoho.request = originalRequest;
  }
});

test('sender.start rejects invalid custom text before queuing a job', async () => {
  const origSock = whatsapp.getSocket;
  const origStatus = zoho.status;
  whatsapp.getSocket = () => ({});
  zoho.status = () => ({ state: 'connected' });

  try {
    await assert.rejects(
      () => sender.start({ invoiceIds: ['9901'], text: 'Hello {bad_var}' }),
      (err) => err instanceof sender.SendError && err.status === 400 && /Unknown field: \{bad_var\}/.test(err.message)
    );
    await assert.rejects(
      () => sender.start({ invoiceIds: ['9901'], text: '   ' }),
      (err) => err instanceof sender.SendError && err.status === 400
    );
  } finally {
    whatsapp.getSocket = origSock;
    zoho.status = origStatus;
  }
});

test('sender.start accepts phoneOverrides for missing-phone invoice and rejects invalid overrides', async () => {
  const origSock = whatsapp.getSocket;
  const origStatus = zoho.status;
  const origAddSend = history.addSend;
  const origGetJob = history.getJob;
  const added = [];
  whatsapp.getSocket = () => ({});
  zoho.status = () => ({ state: 'connected' });
  history.addSend = (row) => added.push(row);
  history.getJob = (id) => ({ id, sends: [] });

  try {
    await assert.rejects(
      () => sender.start({ invoiceIds: ['9102'], phoneOverrides: { 9102: 'abc' } }),
      (err) => err instanceof sender.SendError && err.status === 400 && /Invalid WhatsApp number/.test(err.message)
    );
    const started = await sender.start({ invoiceIds: ['9102'], phoneOverrides: { 9102: '0779876543' } });
    assert.ok(started.jobId);
    assert.equal(started.skipped.noPhone, 0);
    assert.equal(added.length, 1);
    assert.equal(added[0].phone, '+94779876543');
    sender.stop(started.jobId);
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    whatsapp.getSocket = origSock;
    zoho.status = origStatus;
    history.addSend = origAddSend;
    history.getJob = origGetJob;
  }
});

test('whatsapp.checkOnWhatsApp reports disconnected, exists, and non-existent numbers', async () => {
  const origSock = whatsapp.getSocket;
  try {
    whatsapp.getSocket = () => null;
    assert.deepEqual(await whatsapp.checkOnWhatsApp('+94771234567'), {
      connected: false,
      exists: null,
      jid: null,
      reason: 'WhatsApp is not connected',
    });

    whatsapp.getSocket = () => ({
      onWhatsApp: async (phone) => (phone === '+94771234567' ? [{ exists: true, jid: '94771234567@s.whatsapp.net' }] : [{ exists: false }]),
    });
    assert.deepEqual(await whatsapp.checkOnWhatsApp('+94771234567'), {
      connected: true,
      exists: true,
      jid: '94771234567@s.whatsapp.net',
      reason: null,
    });
    assert.deepEqual(await whatsapp.checkOnWhatsApp('+94770000000'), {
      connected: true,
      exists: false,
      jid: null,
      reason: 'Not registered on WhatsApp',
    });
  } finally {
    whatsapp.getSocket = origSock;
  }
});
