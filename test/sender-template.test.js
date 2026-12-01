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

test.after(() => {
  Module._load = origLoad;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('sender.preview renders custom template text with invoice values', async () => {
  const originalRequest = zoho.request;
  zoho.request = async (method, reqPath, opts = {}) => {
    if (reqPath === '/invoices' && opts.params?.status === 'unpaid') {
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
    if (reqPath === '/invoices') return { invoices: [], page_context: { has_more_page: false } };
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
    assert.equal(res.values.invoice_no, '1012');
    assert.equal(res.values.first_name, '02/06');
    assert.ok(res.variables.invoice_no);
    assert.equal(typeof res.templateText, 'string');
  } finally {
    zoho.request = originalRequest;
  }
});

test('sender.start rejects invalid custom templateText before queuing a job', async () => {
  const origSock = whatsapp.getSocket;
  const origStatus = zoho.status;
  whatsapp.getSocket = () => ({});
  zoho.status = () => ({ state: 'connected' });

  try {
    await assert.rejects(
      () => sender.start({ invoiceIds: ['9001'], templateText: 'Hello {bad_var}' }),
      (err) => err instanceof sender.SendError && err.status === 400 && /Unknown field: \{bad_var\}/.test(err.message)
    );
    await assert.rejects(
      () => sender.start({ invoiceIds: ['9001'], templateText: '   ' }),
      (err) => err instanceof sender.SendError && err.status === 400
    );
  } finally {
    whatsapp.getSocket = origSock;
    zoho.status = origStatus;
  }
});
