const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('node:module');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'citadel-test-'));
process.env.PORTAL_DATA_DIR = tmpDir;
process.env.ZOHO_REGION = 'com';
process.env.ZOHO_CLIENT_ID = 'test-client';
process.env.ZOHO_CLIENT_SECRET = 'test-secret';
process.env.ZOHO_REDIRECT_URI = 'https://example.com/zoho/callback';
process.env.ZOHO_ORG_ID = '891974444';

// Allow running unit tests locally even when node_modules is not installed
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'axios') {
    const fn = async () => ({ data: {} });
    fn.post = async () => ({ data: {} });
    return fn;
  }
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

test.after(() => {
  Module._load = origLoad;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('selects water-bill template for WB invoices and test_1.1 for maintenance invoices', () => {
  assert.equal(invoices.isWaterInvoice('WB0781'), true);
  assert.equal(invoices.isWaterInvoice(' wb0839 '), true);
  assert.equal(invoices.isWaterInvoice('INV-1001'), false);
  assert.equal(invoices.isWaterInvoice('MN0045'), false);

  assert.equal(invoices.templateForInvoice('WB0781'), 'debit note water1.1');
  assert.equal(invoices.templateForInvoice('wb0839'), 'debit note water1.1');
  assert.equal(invoices.templateForInvoice('INV-1001'), 'test_1.1');
  assert.equal(invoices.templateForInvoice('MN0045'), 'test_1.1');
});

test('zoho authUrl requests ZohoBooks.invoices.UPDATE scope for template assignment', () => {
  const url = new URL(zoho.authUrl('state123'));
  const scopes = (url.searchParams.get('scope') || '').split(',');
  assert.ok(scopes.includes('ZohoBooks.invoices.READ'));
  assert.ok(scopes.includes('ZohoBooks.invoices.UPDATE'));
  assert.ok(scopes.includes('ZohoBooks.customerpayments.READ'));
  assert.ok(scopes.includes('ZohoBooks.contacts.READ'));
  assert.ok(scopes.includes('ZohoBooks.settings.READ'));
});

test('fetchPdf updates water invoice template to debit note water1.1 when mismatched', async () => {
  invoices.clearTemplateCache();
  const calls = [];
  const originalRequest = zoho.request;

  zoho.request = async (method, reqPath, opts = {}) => {
    calls.push({ method, reqPath, opts });
    if (method === 'GET' && reqPath === '/invoices/templates') {
      return {
        templates: [
          { template_id: '1001', template_name: 'test_1.2', is_default: true },
          { template_id: '1002', template_name: 'debit note water1.1' },
          { template_id: '1003', template_name: 'test dulaksha template' },
        ],
      };
    }
    if (method === 'PUT' && reqPath === '/invoices/555/templates/1002') {
      return { code: 0, message: 'success' };
    }
    if (method === 'GET' && reqPath === '/invoices/555' && opts.params?.accept === 'pdf') {
      return Uint8Array.from([37, 80, 68, 70]); // %PDF
    }
    throw new Error(`Unexpected call: ${method} ${reqPath}`);
  };

  try {
    const pdf = await invoices.fetchPdf({
      invoice_id: '555',
      invoice_number: 'WB0781',
      template_id: '1001',
    });

    assert.ok(Buffer.isBuffer(pdf));
    assert.equal(pdf.toString('utf8'), '%PDF');
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.reqPath}`),
      [
        'GET /invoices/templates',
        'PUT /invoices/555/templates/1002',
        'GET /invoices/555',
      ]
    );
    assert.deepEqual(calls[2].opts.params, { accept: 'pdf', template_id: '1002' });
  } finally {
    zoho.request = originalRequest;
  }
});

test('fetchPdf uses test_1.1 for maintenance invoice by ID and skips PUT when already assigned', async () => {
  invoices.clearTemplateCache();
  const calls = [];
  const originalRequest = zoho.request;

  zoho.request = async (method, reqPath, opts = {}) => {
    calls.push({ method, reqPath, opts });
    if (method === 'GET' && reqPath === '/invoices/777' && !opts.params?.accept) {
      return {
        invoice: {
          invoice_id: '777',
          invoice_number: 'INV-0042',
          template_id: '1004',
        },
      };
    }
    if (method === 'GET' && reqPath === '/invoices/templates') {
      return {
        templates: [
          { template_id: '1001', template_name: 'test_1.2', is_default: true },
          { template_id: '1003', template_name: 'test dulaksha template' },
          { template_id: '1004', template_name: 'test_1.1' },
        ],
      };
    }
    if (method === 'GET' && reqPath === '/invoices/777' && opts.params?.accept === 'pdf') {
      return Uint8Array.from([37, 80, 68, 70]);
    }
    throw new Error(`Unexpected call: ${method} ${reqPath}`);
  };

  try {
    const pdf = await invoices.fetchPdf('777');
    assert.equal(pdf.toString('utf8'), '%PDF');
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.reqPath}`),
      [
        'GET /invoices/777',
        'GET /invoices/templates',
        'GET /invoices/777',
      ]
    );
    assert.deepEqual(calls[2].opts.params, { accept: 'pdf', template_id: '1004' });
  } finally {
    zoho.request = originalRequest;
  }
});

test('fetchPdf switches maintenance invoice away from default test_1.2 to test_1.1', async () => {
  invoices.clearTemplateCache();
  const calls = [];
  const originalRequest = zoho.request;

  zoho.request = async (method, reqPath, opts = {}) => {
    calls.push({ method, reqPath, opts });
    if (method === 'GET' && reqPath === '/invoices/templates') {
      return {
        templates: [
          { template_id: '1001', template_name: 'test_1.2', is_default: true },
          { template_id: '1003', template_name: 'test dulaksha template' },
          { template_id: '1004', template_name: 'test_1.1' },
        ],
      };
    }
    if (method === 'PUT' && reqPath === '/invoices/888/templates/1004') {
      return { code: 0, message: 'success' };
    }
    if (method === 'GET' && reqPath === '/invoices/888' && opts.params?.accept === 'pdf') {
      return Uint8Array.from([37, 80, 68, 70]);
    }
    throw new Error(`Unexpected call: ${method} ${reqPath}`);
  };

  try {
    const res = await invoices.fetchPdf(
      { invoice_id: '888', invoice_number: 'MN0100', template_id: '1001' },
      { withMeta: true }
    );
    assert.equal(res.pdf.toString('utf8'), '%PDF');
    assert.equal(res.templateName, 'test_1.1');
    assert.equal(res.templateId, '1004');
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.reqPath}`),
      [
        'GET /invoices/templates',
        'PUT /invoices/888/templates/1004',
        'GET /invoices/888',
      ]
    );
    assert.deepEqual(calls[2].opts.params, { accept: 'pdf', template_id: '1004' });
  } finally {
    zoho.request = originalRequest;
  }
});

test('resolveTemplateId matches test 1.1 with space or underscore', async () => {
  invoices.clearTemplateCache();
  const originalRequest = zoho.request;
  zoho.request = async (method, reqPath) => {
    if (method === 'GET' && reqPath === '/invoices/templates') {
      return {
        templates: [
          { template_id: '1001', template_name: 'test_1.2', is_default: true },
          { template_id: '1004', template_name: 'test_1.1' },
        ],
      };
    }
    throw new Error(`Unexpected call: ${method} ${reqPath}`);
  };
  try {
    assert.equal(await invoices.resolveTemplateId('test 1.1'), '1004');
    assert.equal(await invoices.resolveTemplateId('test_1.1'), '1004');
  } finally {
    zoho.request = originalRequest;
  }
});

test('fetchPdf gives actionable reconnect error when Zoho lacks update permission', async () => {
  invoices.clearTemplateCache();
  const originalRequest = zoho.request;

  zoho.request = async (method, reqPath) => {
    if (method === 'GET' && reqPath === '/invoices/templates') {
      return {
        templates: [{ template_id: '1002', template_name: 'debit note water1.1' }],
      };
    }
    if (method === 'PUT') {
      throw new zoho.ZohoError('You are not authorized to perform this operation', { status: 401 });
    }
    throw new Error(`Unexpected call: ${method} ${reqPath}`);
  };

  try {
    await assert.rejects(
      () => invoices.fetchPdf({ invoice_id: '555', invoice_number: 'WB0781', template_id: '1001' }),
      /Disconnect and Reconnect Zoho Books in Settings/
    );
  } finally {
    zoho.request = originalRequest;
  }
});

test('fetchPdf throws clear error when configured template does not exist in Zoho', async () => {
  invoices.clearTemplateCache();
  const originalRequest = zoho.request;

  zoho.request = async (method, reqPath) => {
    if (method === 'GET' && reqPath === '/invoices/templates') {
      return {
        templates: [{ template_id: '1001', template_name: 'test_1.2' }],
      };
    }
    throw new Error(`Unexpected call: ${method} ${reqPath}`);
  };

  try {
    await assert.rejects(
      () => invoices.fetchPdf({ invoice_id: '555', invoice_number: 'WB0781', template_id: '1001' }),
      /PDF template "debit note water1.1" was not found/
    );
  } finally {
    zoho.request = originalRequest;
  }
});

test('fetchPdf falls back to PUT /invoices/{id} when PUT /templates/{templateId} returns 404', async () => {
  invoices.clearTemplateCache();
  const calls = [];
  const originalRequest = zoho.request;

  zoho.request = async (method, reqPath, opts = {}) => {
    calls.push({ method, reqPath, opts });
    if (method === 'GET' && reqPath === '/invoices/templates') {
      return {
        templates: [
          { template_id: '1001', template_name: 'test_1.2', is_default: true },
          { template_id: '1002', template_name: 'debit note water1.1' },
          { template_id: '1003', template_name: 'test dulaksha template' },
        ],
      };
    }
    if (method === 'PUT' && reqPath === '/invoices/555/templates/1002') {
      throw new zoho.ZohoError('Invalid URL', { status: 404 });
    }
    if (method === 'PUT' && reqPath === '/invoices/555') {
      return { code: 0, message: 'success' };
    }
    if (method === 'GET' && reqPath === '/invoices/555' && opts.params?.accept === 'pdf') {
      return Uint8Array.from([37, 80, 68, 70]);
    }
    throw new Error(`Unexpected call: ${method} ${reqPath}`);
  };

  try {
    const res = await invoices.fetchPdf({ invoice_id: '555', invoice_number: 'WB0520', template_id: '1001' }, { withMeta: true });
    assert.equal(res.pdf.toString('utf8'), '%PDF');
    assert.equal(res.templateName, 'debit note water1.1');
    assert.equal(res.templateId, '1002');
    assert.deepEqual(calls[2].opts.data, { template_id: '1002' });
  } finally {
    zoho.request = originalRequest;
  }
});
