const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('node:module');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'citadel-payments-test-'));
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
      prepare(sql) {
        const expected = [...new Set([...sql.matchAll(/@(\w+)/g)].map((m) => m[1]))];
        const positionalCount = (sql.match(/\?/g) || []).length;
        const checkParams = (args) => {
          if (positionalCount > 0) {
            if (args.length !== positionalCount) {
              throw new RangeError(`Expected ${positionalCount} positional params, got ${args.length} for SQL: ${sql}`);
            }
            return;
          }
          const arg = args[0];
          if (expected.length === 0) {
            if (arg !== undefined && (typeof arg !== 'object' || Object.keys(arg).length > 0)) {
              throw new RangeError(`Too many parameter values were provided for SQL: ${sql}`);
            }
            return;
          }
          const keys = arg && typeof arg === 'object' ? Object.keys(arg) : [];
          for (const k of keys) {
            if (!expected.includes(k)) {
              throw new RangeError(`Too many parameter values were provided (@${k}) for SQL: ${sql}`);
            }
          }
        };
        return {
          get: (...args) => {
            checkParams(args);
            return null;
          },
          run: () => ({ changes: 0, lastInsertRowid: 0 }),
          all: (...args) => {
            checkParams(args);
            return [];
          },
        };
      }
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

const zoho = require('../src/zoho');
const payments = require('../src/payments');
const whatsapp = require('../src/whatsapp');
const sender = require('../src/sender');
const template = require('../src/template');
const history = require('../src/history');

test.after(() => {
  Module._load = origLoad;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('template.valuesForPayment and validatePayment work for payment receipt placeholders', () => {
  assert.equal(template.validatePayment('Hi {first_name}, paid {amount} via {payment_mode} ({invoice_no})'), null);
  assert.match(template.validatePayment('Hi {unknown_var}'), /Unknown field: \{unknown_var\}/);

  const vals = template.valuesForPayment(
    {
      payment_id: '7001',
      payment_number: '50616',
      customer_name: '05/06 - MT',
      date: '2026-12-01',
      amount: 91800,
      currency_code: 'LKR',
      payment_mode: 'banktransfer',
      reference_number: 'Oct to Dec-2026',
      invoice_numbers: 'MF1462',
    },
    { first_name: '05/06' }
  );
  assert.equal(vals.first_name, '05/06');
  assert.equal(vals.payment_no, '50616');
  assert.equal(vals.amount, 'LKR 91,800.00');
  assert.equal(vals.payment_mode, 'banktransfer');
  assert.equal(vals.reference_no, 'Oct to Dec-2026');
  assert.equal(vals.invoice_no, 'MF1462');
});

test('payments.sync loads payments sorted newest first and joins resident phones', async () => {
  const origReq = zoho.request;
  zoho.request = async (method, reqPath) => {
    if (reqPath === '/customerpayments') {
      return {
        customerpayments: [
          {
            payment_id: '8001',
            payment_number: '8551',
            customer_id: 'c1',
            customer_name: '10/03',
            date: '2026-11-30',
            amount: 7900,
            currency_code: 'LKR',
            payment_mode: 'cash',
            reference_number: 'Oct',
            invoice_numbers: 'WB1193',
          },
          {
            payment_id: '8002',
            payment_number: '8554',
            customer_id: 'c2',
            customer_name: '11/03',
            date: '2026-12-02',
            amount: 3249,
            currency_code: 'LKR',
            payment_mode: 'check',
            reference_number: 'HNB 437274',
            invoice_numbers: 'WB-1256,WB1198',
          },
        ],
        page_context: { has_more_page: false },
      };
    }
    if (reqPath === '/contacts') {
      return {
        contacts: [
          { contact_id: 'c1', first_name: '10/03', mobile: '0771112222' },
          { contact_id: 'c2', first_name: '11/03', mobile: '' },
        ],
        page_context: { has_more_page: false },
      };
    }
    throw new Error(`Unexpected: ${method} ${reqPath}`);
  };

  try {
    const data = await payments.sync();
    assert.deepEqual(data.payments.map((p) => p.id), ['8002', '8001']);
    assert.equal(data.payments[0].mode, 'Cheque');
    assert.equal(data.payments[0].phone, null);
    assert.equal(data.payments[1].phone, '+94771112222');
  } finally {
    zoho.request = origReq;
  }
});

test('payments.sync surfaces permission error when Zoho returns 403', async () => {
  const origReq = zoho.request;
  zoho.request = async () => {
    throw new zoho.ZohoError('You are not authorized to perform this operation', { status: 403 });
  };

  try {
    await assert.rejects(
      () => payments.sync(),
      (err) => err instanceof zoho.ZohoError && err.code === 'permission' && /Reconnect Zoho Books/.test(err.message)
    );
  } finally {
    zoho.request = origReq;
  }
});

test('payments.getById and fetchPdf work for uncached payment and wrap 403', async () => {
  const origReq = zoho.request;
  zoho.request = async (method, reqPath, opts = {}) => {
    if (method === 'GET' && reqPath === '/customerpayments/8888' && opts.params?.accept === 'pdf') {
      return Uint8Array.from([37, 80, 68, 70]);
    }
    if (method === 'GET' && reqPath === '/customerpayments/8888') {
      return {
        payment: {
          payment_id: '8888',
          payment_number: '8888',
          customer_id: 'c88',
          customer_name: '01/01',
          date: '2026-12-02',
          amount: 5000,
          currency_code: 'LKR',
          payment_mode: 'banktransfer',
          invoice_numbers: 'WB-100',
        },
      };
    }
    if (method === 'GET' && reqPath === '/contacts/c88') {
      return { contact: { contact_id: 'c88', first_name: 'Saman', mobile: '0775556667' } };
    }
    throw new Error(`Unexpected: ${method} ${reqPath}`);
  };

  try {
    const p = await payments.getById('8888');
    assert.equal(p.id, '8888');
    assert.equal(p.phone, '+94775556667');
    assert.equal(p.mode, 'Bank Transfer');

    const { pdf, paymentNumber } = await payments.fetchPdf('8888', { withMeta: true });
    assert.equal(pdf.toString('utf8'), '%PDF');
    assert.equal(paymentNumber, '8888');

    zoho.request = async () => {
      throw new zoho.ZohoError('Forbidden', { status: 403 });
    };
    await assert.rejects(
      () => payments.fetchPdf('8888'),
      (err) => err instanceof zoho.ZohoError && err.code === 'permission'
    );
  } finally {
    zoho.request = origReq;
  }
});

test('sender.preview and sender.start support docType payment with phoneOverrides', async () => {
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
    const prev = sender.preview('8002', 'Receipt #{payment_no} for {amount}', null, 'payment');
    assert.equal(prev.fileName, 'Receipt-8554.pdf');
    assert.equal(prev.text, 'Receipt #8554 for LKR 3,249.00');

    const started = await sender.start({
      invoiceIds: ['8002'],
      docType: 'payment',
      phoneOverrides: { 8002: '0774445556' },
    });
    assert.ok(started.jobId);
    assert.equal(added.length, 1);
    assert.equal(added[0].doc_type, 'payment');
    assert.equal(added[0].invoice_id, '8002');
    assert.equal(added[0].phone, '+94774445556');
    sender.stop(started.jobId);
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    whatsapp.getSocket = origSock;
    zoho.status = origStatus;
    history.addSend = origAddSend;
    history.getJob = origGetJob;
  }
});

test('history.listSends supports docType filter, search, since, and returns typeCounts safely', () => {
  const payRes = history.listSends({ docType: 'payment', search: '8554', since: '2026-01-01T00:00:00Z' });
  assert.ok(Array.isArray(payRes.rows));
  assert.deepEqual(payRes.counts, { all: 0, delivered: 0, failed: 0 });
  assert.deepEqual(payRes.typeCounts, { invoice: 0, payment: 0 });

  const invRes = history.listSends({ docType: 'invoice' });
  assert.ok(Array.isArray(invRes.rows));
  assert.deepEqual(invRes.typeCounts, { invoice: 0, payment: 0 });

  const allRes = history.listSends({});
  assert.ok(Array.isArray(allRes.rows));
  assert.deepEqual(allRes.typeCounts, { invoice: 0, payment: 0 });
});
