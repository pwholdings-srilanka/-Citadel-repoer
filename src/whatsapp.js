// WhatsApp integration via Baileys: QR linking, session persistence (auth_info/), auto-reconnect.
//
// Connection rules:
// - Once linked, the session is saved in auth_info/ and restored on every server start.
// - Any drop (network, WhatsApp restart, timeouts) reconnects automatically with back-off:
//   2s, 5s, 10s, 30s, then every 60s, forever. It never gives up by itself.
// - Only two things end the link: the Disconnect button in Settings (manual), or the office
//   phone removing this device under "Linked devices" (WhatsApp then rejects the session).
//
// Baileys is an ES module, so it is loaded with import() from this CommonJS file.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const QRCode = require('qrcode');
const pino = require('pino');
const { getJSON, setJSON, remove } = require('./db');

const AUTH_DIR = path.resolve(process.env.WHATSAPP_AUTH_DIR || path.join(__dirname, '..', 'auth_info'));
const KV_KEY = 'whatsapp';
const DEVICE = ['Windows', 'Chrome', '10.0']; // shown on the phone under Linked devices
const RETRY_DELAYS = [2000, 5000, 10000, 30000, 60000];
const FIRST_QR_MS = 60000;
const NEXT_QR_MS = 20000;

const logger = pino({ level: process.env.WHATSAPP_LOG_LEVEL || 'warn' });
const events = new EventEmitter(); // emits 'change' with the public status
events.setMaxListeners(50);

let baileys = null; // loaded module
let sock = null;
let retryTimer = null;
let retryCount = 0;
let manualLogout = false;
let qrCount = 0;

// phase: idle | starting | qr | qr_expired | connecting | connected | logged_out
let state = {
  phase: 'idle',
  qrSvg: null,
  qrExpiresAt: null,
  lastError: null,
};

// ---- helpers ----
const saved = () => getJSON(KV_KEY); // { name, number, linkedAt, connectedSince }
const credsFile = () => path.join(AUTH_DIR, 'creds.json');

function isLinked() {
  try {
    const creds = JSON.parse(fs.readFileSync(credsFile(), 'utf8'));
    return Boolean(creds.me?.id);
  } catch {
    return false;
  }
}

function setState(patch) {
  state = { ...state, ...patch };
  events.emit('change', status());
}

function formatNumber(jid) {
  const digits = String(jid || '').split(':')[0].split('@')[0];
  return digits ? `+${digits}` : '';
}

async function loadBaileys() {
  if (!baileys) baileys = await import('@whiskeysockets/baileys');
  return baileys;
}

function clearAuth() {
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  remove(KV_KEY);
}

function closeSocket() {
  if (!sock) return;
  const s = sock;
  sock = null;
  try {
    s.ev.removeAllListeners();
    s.end(undefined);
  } catch {
    // already closed
  }
}

async function resolveWaVersion(B) {
  try {
    const wa = await B.fetchLatestWaWebVersion();
    if (Array.isArray(wa?.version) && wa.version.length === 3) return wa.version;
  } catch {
    // fall back below if web.whatsapp.com is unreachable
  }
  try {
    const { version } = await B.fetchLatestBaileysVersion();
    return version;
  } catch {
    return undefined;
  }
}

// ---- connection ----
async function connect() {
  clearTimeout(retryTimer);
  closeSocket();

  const B = await loadBaileys();
  const makeWASocket = B.default;
  const { useMultiFileAuthState, makeCacheableSignalKeyStore, DisconnectReason } = B;

  const linked = isLinked();
  qrCount = 0;
  setState({ phase: linked ? 'connecting' : 'starting', qrSvg: null, qrExpiresAt: null });

  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  // Fetch the live WhatsApp Web version first (Baileys' GitHub version list can lag and trigger 405)
  const version = await resolveWaVersion(B);

  const socket = makeWASocket({
    auth: { creds: auth.creds, keys: makeCacheableSignalKeyStore(auth.keys, logger) },
    ...(version ? { version } : {}),
    browser: DEVICE,
    logger,
    markOnlineOnConnect: false, // keep phone notifications working
    syncFullHistory: false,
  });
  sock = socket;

  socket.ev.on('creds.update', saveCreds);

  // Delivery receipts for messages we sent: 3 = delivered (two grey ticks), 4/5 = read (blue ticks)
  socket.ev.on('messages.update', (updates) => {
    for (const { key, update } of updates) {
      if (!key?.fromMe || typeof update?.status !== 'number') continue;
      if (update.status === 3) events.emit('receipt', key.id, 'delivered');
      else if (update.status >= 4) events.emit('receipt', key.id, 'read');
    }
  });

  socket.ev.on('connection.update', async (update) => {
    if (sock !== socket) return; // stale socket
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      const ttl = qrCount === 0 ? FIRST_QR_MS : NEXT_QR_MS;
      qrCount += 1;
      try {
        const qrSvg = await QRCode.toString(qr, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#2b1a10', light: '#ffffff' } });
        setState({ phase: 'qr', qrSvg, qrExpiresAt: Date.now() + ttl, lastError: null });
      } catch (err) {
        console.error('[whatsapp] Could not draw QR code:', err.message);
      }
    }

    if (connection === 'open') {
      retryCount = 0;
      const me = socket.user || {};
      const prev = saved() || {};
      const now = new Date().toISOString();
      setJSON(KV_KEY, {
        name: me.name || me.verifiedName || prev.name || '',
        number: formatNumber(me.id) || prev.number || '',
        linkedAt: prev.linkedAt || now,
        connectedSince: now,
      });
      setState({ phase: 'connected', qrSvg: null, qrExpiresAt: null, lastError: null });
      console.log(`[whatsapp] Connected as ${formatNumber(me.id)}`);
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const reason = lastDisconnect?.error?.message || 'unknown';
      sock = null;

      if (manualLogout) return; // logout() handles the rest

      if (code === DisconnectReason.loggedOut) {
        // The phone removed this device. The saved session is now useless.
        console.warn('[whatsapp] Logged out from the phone (device removed under Linked devices).');
        clearAuth();
        setState({
          phase: 'logged_out',
          qrSvg: null,
          qrExpiresAt: null,
          lastError: 'This portal was removed from the office phone’s Linked devices. Scan a new QR code to link again.',
        });
        return;
      }

      // WhatsApp asks for a restart right after the QR is scanned: reconnect immediately
      if (code === DisconnectReason.restartRequired) {
        safeConnect();
        return;
      }

      if (!isLinked()) {
        // Not linked yet and WhatsApp stopped issuing QR codes
        console.warn(`[whatsapp] QR session closed: ${reason}${code ? ` (code ${code})` : ''}`);
        setState({ phase: 'qr_expired', qrSvg: null, qrExpiresAt: null, lastError: `WhatsApp closed the connection: ${reason}${code ? ` (code ${code})` : ''}` });
        return;
      }

      // Linked: always come back
      if (code === DisconnectReason.connectionReplaced) {
        console.warn('[whatsapp] Session opened somewhere else (another portal server using the same auth_info?).');
      }
      scheduleReconnect(`${reason}${code ? ` (code ${code})` : ''}`);
    }
  });
}

// connect() that never throws: failures become a scheduled retry (if linked) or a visible error
function safeConnect() {
  connect().catch((err) => {
    console.error('[whatsapp] Connect failed:', err.message);
    if (isLinked()) scheduleReconnect(err.message);
    else setState({ phase: 'qr_expired', qrSvg: null, qrExpiresAt: null, lastError: `Could not start WhatsApp: ${err.message}` });
  });
}

function scheduleReconnect(reason) {
  clearTimeout(retryTimer);
  const delay = RETRY_DELAYS[Math.min(retryCount, RETRY_DELAYS.length - 1)];
  retryCount += 1;
  console.warn(`[whatsapp] Connection dropped: ${reason}. Reconnecting in ${delay / 1000}s.`);
  setState({ phase: 'connecting', lastError: `Connection dropped: ${reason}. Reconnecting automatically…` });
  retryTimer = setTimeout(safeConnect, delay);
}

// ---- public API ----

// Called once at server start: restore a saved session
async function init() {
  fs.mkdirSync(path.dirname(AUTH_DIR), { recursive: true });
  if (isLinked()) {
    console.log('[whatsapp] Restoring saved session…');
    safeConnect();
  }
}

// "Link WhatsApp" / "Get a new code": start a QR session
async function startLinking() {
  if (['starting', 'qr', 'connecting', 'connected'].includes(state.phase)) return status();
  // A half-finished pairing or stale creds can leave creds.json behind; start clean
  clearAuth();
  manualLogout = false;
  await connect();
  return status();
}

// Disconnect button: unlink at WhatsApp and delete the saved session
async function logout() {
  manualLogout = true;
  clearTimeout(retryTimer);
  try {
    if (sock && state.phase === 'connected') await sock.logout();
  } catch (err) {
    console.warn('[whatsapp] Logout request failed (removing session anyway):', err.message);
  }
  closeSocket();
  clearAuth();
  manualLogout = false;
  retryCount = 0;
  setState({ phase: 'idle', qrSvg: null, qrExpiresAt: null, lastError: null });
  console.log('[whatsapp] Disconnected by user');
}

// Public status (no secrets). `status` is the simple value the navbar uses.
function status() {
  const s = saved();
  const simple =
    state.phase === 'connected' ? 'connected' : ['starting', 'connecting'].includes(state.phase) ? 'connecting' : 'disconnected';
  return {
    status: simple,
    phase: state.phase,
    linked: isLinked(),
    qrSvg: state.phase === 'qr' ? state.qrSvg : null,
    qrExpiresAt: state.phase === 'qr' ? state.qrExpiresAt : null,
    name: s?.name || null,
    number: s?.number || null,
    linkedAt: s?.linkedAt || null,
    connectedSince: state.phase === 'connected' ? s?.connectedSince || null : null,
    device: `${DEVICE[1]} (${DEVICE[0]})`,
    lastError: state.lastError,
  };
}

// The live socket (null when not connected)
function getSocket() {
  return state.phase === 'connected' ? sock : null;
}

// Resolves with the socket once connected, or null after `ms` (used when a drop happens mid-batch)
function waitForConnection(ms = 60000) {
  const now = getSocket();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const onChange = (s) => {
      if (s.status === 'connected') finish(getSocket());
    };
    const timer = setTimeout(() => finish(null), ms);
    function finish(value) {
      clearTimeout(timer);
      events.off('change', onChange);
      resolve(value);
    }
    events.on('change', onChange);
  });
}

/** Checks whether a normalized phone number (e.g. "+94771234567") is registered on WhatsApp. */
async function checkOnWhatsApp(phone) {
  const s = module.exports.getSocket();
  if (!s) return { connected: false, exists: null, jid: null, reason: 'WhatsApp is not connected' };
  let timer;
  try {
    const res = await Promise.race([
      s.onWhatsApp(phone),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out')), 10000);
      }),
    ]);
    const hit = Array.isArray(res) ? res[0] : null;
    return {
      connected: true,
      exists: Boolean(hit?.exists),
      jid: hit?.jid || null,
      reason: hit?.exists ? null : 'Not registered on WhatsApp',
    };
  } catch {
    return { connected: true, exists: null, jid: null, reason: 'Could not verify with WhatsApp' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { init, startLinking, logout, status, events, getSocket, waitForConnection, checkOnWhatsApp };
