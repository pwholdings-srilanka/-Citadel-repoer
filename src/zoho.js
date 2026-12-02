// Zoho Books integration: OAuth connect, token storage + automatic refresh, API requests.
//
// Connection rules:
// - Once connected, the connection stays until someone presses Disconnect in Settings.
// - Access tokens (1 hour) are refreshed automatically with the stored refresh token.
// - Network problems never disconnect; we just retry next time.
// - Only if Zoho itself rejects the refresh token (revoked in Zoho) does the state become
//   "expired", and Settings shows a Reconnect button. Tokens are never deleted automatically.

const crypto = require('crypto');
const axios = require('axios');
const { getJSON, setJSON, remove } = require('./db');

const KEY = 'zoho';

// Zoho data centres: accounts server (sign-in) and API server per region
const REGIONS = {
  com: { accounts: 'https://accounts.zoho.com', api: 'https://www.zohoapis.com' },
  eu: { accounts: 'https://accounts.zoho.eu', api: 'https://www.zohoapis.eu' },
  in: { accounts: 'https://accounts.zoho.in', api: 'https://www.zohoapis.in' },
  'com.au': { accounts: 'https://accounts.zoho.com.au', api: 'https://www.zohoapis.com.au' },
  jp: { accounts: 'https://accounts.zoho.jp', api: 'https://www.zohoapis.jp' },
  ca: { accounts: 'https://accounts.zohocloud.ca', api: 'https://www.zohoapis.ca' },
  sa: { accounts: 'https://accounts.zoho.sa', api: 'https://www.zohoapis.sa' },
  'com.cn': { accounts: 'https://accounts.zoho.com.cn', api: 'https://www.zohoapis.com.cn' },
};

// Invoices & Payments Received (incl. PDFs & template assignment), contacts (phone numbers), organization & template settings
const SCOPES = [
  'ZohoBooks.invoices.READ',
  'ZohoBooks.invoices.UPDATE',
  'ZohoBooks.customerpayments.READ',
  'ZohoBooks.contacts.READ',
  'ZohoBooks.settings.READ',
];

// Zoho errors that mean the refresh token itself is no longer valid
const TOKEN_DEAD = new Set(['invalid_code', 'invalid_token', 'invalid_client', 'access_denied']);

class ZohoError extends Error {
  constructor(message, { code = 'zoho_error', status } = {}) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// ---- Config ----
function config() {
  const region = (process.env.ZOHO_REGION || 'com').trim();
  return {
    region,
    servers: REGIONS[region],
    clientId: (process.env.ZOHO_CLIENT_ID || '').trim(),
    clientSecret: (process.env.ZOHO_CLIENT_SECRET || '').trim(),
    redirectUri: (process.env.ZOHO_REDIRECT_URI || '').trim(),
    orgId: (process.env.ZOHO_ORG_ID || '').trim(),
  };
}

// Returns a list of problems with the .env settings (empty = OK)
function configProblems() {
  const c = config();
  const problems = [];
  if (!c.servers) problems.push(`ZOHO_REGION "${c.region}" is not one of: ${Object.keys(REGIONS).join(', ')}`);
  if (!c.clientId) problems.push('ZOHO_CLIENT_ID is empty');
  if (!c.clientSecret) problems.push('ZOHO_CLIENT_SECRET is empty');
  if (!c.redirectUri) problems.push('ZOHO_REDIRECT_URI is empty');
  if (!c.orgId) problems.push('ZOHO_ORG_ID is empty');
  return problems;
}

// Only accept Zoho's own accounts servers (we send the client secret there)
function isZohoAccountsServer(url) {
  return /^https:\/\/accounts\.(zoho|zohocloud)\.[a-z.]{2,10}$/.test(url || '');
}

// ---- Stored state ----
const load = () => getJSON(KEY);
const save = (state) => setJSON(KEY, state);
function update(patch) {
  const state = load();
  if (!state) return null;
  const next = { ...state, ...patch };
  save(next);
  return next;
}

// Turn a Zoho/axios failure into a readable message
function describe(err) {
  if (err instanceof ZohoError) return err.message;
  if (err.response) {
    const d = err.response.data || {};
    return d.message || d.error || `Zoho responded with HTTP ${err.response.status}`;
  }
  if (err.code === 'ECONNABORTED') return 'Zoho took too long to respond';
  return `Could not reach Zoho (${err.code || err.message})`;
}

// ---- OAuth ----
function newState() {
  return crypto.randomBytes(24).toString('hex');
}

function authUrl(state) {
  const c = config();
  const params = new URLSearchParams({
    scope: SCOPES.join(','),
    client_id: c.clientId,
    response_type: 'code',
    redirect_uri: c.redirectUri,
    access_type: 'offline', // we need a refresh token
    prompt: 'consent', // always return a refresh token, even on reconnect
    state,
  });
  return `${c.servers.accounts}/oauth/v2/auth?${params}`;
}

async function tokenRequest(accountsServer, params) {
  const c = config();
  const res = await axios.post(`${accountsServer}/oauth/v2/token`, null, {
    params: { client_id: c.clientId, client_secret: c.clientSecret, ...params },
    timeout: 20000,
  });
  return res.data;
}

async function revoke(accountsServer, refreshToken) {
  try {
    await axios.post(`${accountsServer}/oauth/v2/token/revoke`, null, { params: { token: refreshToken }, timeout: 15000 });
  } catch (err) {
    console.warn('[zoho] Could not revoke token:', describe(err));
  }
}

// Called from /zoho/callback with the code Zoho sent back
async function connect(code, accountsServerFromZoho) {
  const c = config();
  const accountsServer = isZohoAccountsServer(accountsServerFromZoho) ? accountsServerFromZoho : c.servers.accounts;

  const data = await tokenRequest(accountsServer, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: c.redirectUri,
  });
  if (data.error) throw new ZohoError(`Zoho rejected the sign-in (${data.error})`, { code: data.error });
  if (!data.refresh_token) throw new ZohoError('Zoho did not return a refresh token. Please try connecting again.');

  const candidate = {
    refreshToken: data.refresh_token,
    accessToken: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    apiDomain: data.api_domain || c.servers.api,
    accountsServer,
  };

  // Make sure this Zoho account can see the organization in ZOHO_ORG_ID
  let org;
  try {
    org = await findOrganization(candidate);
  } catch (err) {
    await revoke(accountsServer, candidate.refreshToken);
    throw err;
  }

  // Replacing an old connection: revoke its token so Zoho doesn't keep piling them up
  const old = load();
  if (old?.refreshToken && old.refreshToken !== candidate.refreshToken) {
    await revoke(old.accountsServer, old.refreshToken);
  }

  const now = new Date().toISOString();
  save({
    ...candidate,
    state: 'connected',
    orgId: org.organization_id,
    orgName: org.name,
    currency: org.currency_code,
    connectedAt: now,
    lastCheckedAt: now,
    lastError: null,
  });
  console.log(`[zoho] Connected to "${org.name}" (${org.organization_id})`);
}

// Disconnect button: revoke at Zoho and forget the tokens
async function disconnect() {
  const state = load();
  if (state?.refreshToken) await revoke(state.accountsServer, state.refreshToken);
  remove(KEY);
  console.log('[zoho] Disconnected by user');
}

// ---- Access tokens ----
let refreshing = null; // one refresh at a time

async function refreshAccessToken() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const state = load();
    if (!state) throw new ZohoError('Zoho Books is not connected', { code: 'not_connected' });

    let data;
    try {
      data = await tokenRequest(state.accountsServer, {
        grant_type: 'refresh_token',
        refresh_token: state.refreshToken,
      });
    } catch (err) {
      const zohoError = err.response?.data?.error;
      if (!TOKEN_DEAD.has(zohoError)) throw new ZohoError(describe(err), { code: 'network' });
      data = { error: zohoError };
    }

    if (data.error) {
      if (TOKEN_DEAD.has(data.error)) {
        update({ state: 'expired', lastError: `Zoho no longer accepts the saved sign-in (${data.error}). Reconnect to continue.` });
        throw new ZohoError('Zoho sign-in has expired. Reconnect Zoho Books in Settings.', { code: 'expired' });
      }
      throw new ZohoError(`Zoho token refresh failed (${data.error})`);
    }

    const next = update({
      accessToken: data.access_token,
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
      apiDomain: data.api_domain || state.apiDomain,
      state: 'connected',
      lastError: null,
    });
    return next.accessToken;
  })();

  try {
    return await refreshing;
  } finally {
    refreshing = null;
  }
}

async function getAccessToken() {
  const state = load();
  if (!state) throw new ZohoError('Zoho Books is not connected', { code: 'not_connected' });
  if (state.state === 'expired') throw new ZohoError('Zoho sign-in has expired. Reconnect Zoho Books in Settings.', { code: 'expired' });
  // Refresh 2 minutes before expiry
  if (state.accessToken && state.expiresAt - Date.now() > 2 * 60 * 1000) return state.accessToken;
  return refreshAccessToken();
}

// ---- API ----
// HTTP request to Zoho Books v3. Retries once with a fresh token on 401.
async function request(method, path, { params = {}, data, responseType = 'json', tokens } = {}) {
  const run = async (token, apiDomain) =>
    axios({
      method,
      url: `${apiDomain}/books/v3${path}`,
      params: { organization_id: config().orgId, ...params },
      ...(data !== undefined ? { data } : {}),
      headers: { Authorization: `Zoho-oauthtoken ${token}` },
      responseType,
      timeout: 30000,
    });

  // `tokens` lets connect() test a candidate before it is saved
  if (tokens) return (await run(tokens.accessToken, tokens.apiDomain)).data;

  try {
    return (await run(await getAccessToken(), load().apiDomain)).data;
  } catch (err) {
    if (err.response?.status === 401) {
      const token = await refreshAccessToken();
      return (await run(token, load().apiDomain)).data;
    }
    if (err instanceof ZohoError) throw err;
    throw new ZohoError(describe(err), { status: err.response?.status });
  }
}

// Find ZOHO_ORG_ID among the organizations this account can access
async function findOrganization(tokens) {
  const orgId = config().orgId;
  let data;
  try {
    data = await request('GET', '/organizations', { tokens });
  } catch (err) {
    throw new ZohoError(`Could not read organizations from Zoho Books: ${describe(err)}`);
  }
  const orgs = data.organizations || [];
  const org = orgs.find((o) => String(o.organization_id) === orgId);
  if (!org) {
    const available = orgs.map((o) => `${o.name} (${o.organization_id})`).join(', ') || 'none';
    throw new ZohoError(
      `This Zoho account can't access organization ${orgId} (ZOHO_ORG_ID). Organizations it can access: ${available}.`,
      { code: 'org_not_found' }
    );
  }
  return org;
}

// "Check connection" button + periodic health check
async function check() {
  const state = load();
  if (!state) throw new ZohoError('Zoho Books is not connected', { code: 'not_connected' });
  try {
    const org = await findOrganization(); // normal request path: auto-refresh + retry on 401
    update({ orgName: org.name, currency: org.currency_code, lastCheckedAt: new Date().toISOString(), lastError: null, state: 'connected' });
  } catch (err) {
    // Keep the connection; just remember what went wrong
    if (err.code !== 'expired') update({ lastError: describe(err) });
    throw err;
  }
}

// Public status for the Settings page (never includes tokens)
function status() {
  const problems = configProblems();
  const c = config();
  const base = { dataCentre: c.servers ? `zoho.${c.region}` : c.region, orgId: c.orgId };
  if (problems.length) return { ...base, state: 'not_configured', problems };

  const s = load();
  if (!s) return { ...base, state: 'disconnected' };
  return {
    ...base,
    state: s.state,
    orgId: s.orgId,
    orgName: s.orgName,
    currency: s.currency,
    connectedAt: s.connectedAt,
    lastCheckedAt: s.lastCheckedAt,
    lastError: s.lastError,
  };
}

// Health check every 30 minutes keeps the status fresh and the token warm
function startHealthCheck() {
  setInterval(() => {
    if (load()?.state === 'connected') {
      check().catch((err) => console.warn('[zoho] Health check:', describe(err)));
    }
  }, 30 * 60 * 1000).unref();
}

module.exports = {
  ZohoError,
  configProblems,
  newState,
  authUrl,
  connect,
  disconnect,
  check,
  status,
  request,
  describe,
  startHealthCheck,
};
