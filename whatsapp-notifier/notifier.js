/*
 * Kedarling Yatri Nivas – automatic WhatsApp messages for new bookings.
 *
 * How it works
 *   1. Links to a WhatsApp number once (scan the QR code, like WhatsApp Web).
 *   2. Every CHECK_EVERY_SECONDS it looks in the bookings database for new bookings.
 *   3. For each new booking it sends an alert to ALERT_NUMBERS and (optionally)
 *      a confirmation to the guest.
 *
 * Run:  npm start          (normal)
 *       npm run preview    (shows the messages for the latest booking, sends nothing)
 *
 * A setup page opens at http://localhost:3005 to paste the database link, scan the QR code
 * and send a test message.
 */
require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');

const PREVIEW = process.argv.includes('--preview');
const STATE_FILE = path.join(__dirname, 'sent-bookings.json');
// Online mode (Render or any server): the WhatsApp login, settings and the list of sent bookings
// are kept in MongoDB instead of files, and the setup page needs a password.
const CLOUD = /^(1|true|yes)$/i.test(String(process.env.CLOUD || '').trim()) || !!process.env.RENDER;

const config = {
  mongoUri: (process.env.MONGODB_URI || '').trim(),
  alertNumbers: (process.env.ALERT_NUMBERS || '').split(',').map(toWhatsappNumber).filter(Boolean),
  sendToGuest: !/^(false|no|0)$/i.test((process.env.SEND_TO_GUEST || 'true').trim()),
  everySeconds: Math.max(15, parseInt(process.env.CHECK_EVERY_SECONDS, 10) || 30),
  hotelPhone: process.env.HOTEL_PHONE || '+91 99609 73828',
  hotelAddress: process.env.HOTEL_ADDRESS || 'Mahalaxmi Temple, Tarabai Road, Opp. Babujamal Darga, Kolhapur',
  hotelMap: process.env.HOTEL_MAP || '',
};

// ---------------------------------------------------------------- helpers

function log(...args) {
  const time = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  console.log(`[${time}]`, ...args);
}

// "+91 98765 43210" / "9876543210" -> "919876543210"
function toWhatsappNumber(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) digits = `91${digits}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randomPause = () => sleep(4000 + Math.random() * 4000); // 4–8 s between messages

const fmtDate = (d) =>
  new Date(d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const fmtTime = (d) => new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const rupees = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

function details(b) {
  const nights = Math.max(1, Math.round((new Date(b.checkOutDate) - new Date(b.checkInDate)) / 86400000));
  const guests = [
    b.adults ? `${b.adults} adult${b.adults > 1 ? 's' : ''}` : null,
    b.children ? `${b.children} child${b.children > 1 ? 'ren' : ''}` : null,
  ].filter(Boolean).join(', ');
  const roomName = b.roomType === 'General' ? 'General Room' : `${b.roomCategory} – ${b.roomType}`;
  const rooms = (b.selectedRooms || []).map((r) => r.roomNumber).join(', ');
  return {
    ref: `KYN-${String(b._id).slice(-6).toUpperCase()}`,
    nights,
    guests,
    roomLine: `${(b.selectedRooms || []).length} × ${roomName}${rooms ? ` (Room ${rooms})` : ''}`,
    payment: b.paymentMethod === 'online' ? 'UPI – payment being verified' : 'Pay at hotel',
  };
}

function hotelAlert(b) {
  const d = details(b);
  return [
    '🔔 *New booking – Kedarling Yatri Nivas*',
    '',
    `*Booking ID:* ${d.ref}`,
    `*Name:* ${b.customerName}`,
    `*Mobile:* ${b.customerPhone}`,
    b.customerEmail ? `*Email:* ${b.customerEmail}` : null,
    `*Check-in:* ${fmtDate(b.checkInDate)}`,
    `*Check-out:* ${fmtDate(b.checkOutDate)} (${d.nights} night${d.nights > 1 ? 's' : ''})`,
    d.guests ? `*Guests:* ${d.guests}` : null,
    `*Rooms:* ${d.roomLine}`,
    `*Total:* ${rupees(b.totalAmount)}`,
    `*Payment:* ${b.paymentMethod === 'online' ? 'UPI (check the payment screenshot in the email)' : 'Pay at hotel'}`,
    b.arrivalTime ? `*Arrival:* ${fmtTime(b.arrivalTime)}` : null,
    b.specialRequests ? `*Requests:* ${b.specialRequests}` : null,
  ].filter((l) => l !== null).join('\n');
}

function guestMessage(b) {
  const d = details(b);
  const firstName = String(b.customerName || '').trim().split(/\s+/)[0] || 'Guest';
  return [
    `Namaste ${firstName} 🙏`,
    '',
    'Thank you for booking with *Kedarling Yatri Nivas*, Kolhapur.',
    '',
    `*Booking ID:* ${d.ref}`,
    `*Check-in:* ${fmtDate(b.checkInDate)}`,
    `*Check-out:* ${fmtDate(b.checkOutDate)} (${d.nights} night${d.nights > 1 ? 's' : ''})`,
    d.guests ? `*Guests:* ${d.guests}` : null,
    `*Rooms:* ${d.roomLine}`,
    `*Total:* ${rupees(b.totalAmount)}`,
    `*Payment:* ${d.payment}`,
    '',
    b.paymentMethod === 'online'
      ? 'We will verify your UPI payment and confirm shortly.'
      : `Please pay ${rupees(b.totalAmount)} at the front desk at check-in.`,
    'Please carry a valid photo ID.',
    '',
    `📍 ${config.hotelAddress}${config.hotelMap ? `\n${config.hotelMap}` : ''}`,
    `📞 ${config.hotelPhone}`,
  ].filter((l) => l !== null).join('\n');
}

// ---------------------------------------------------------------- state

// Online mode: a small database of its own ("whatsapp_notifier") that this program may write to.
let store = null; // { login, kv }

async function openStore() {
  const uri = (process.env.STORE_MONGODB_URI || process.env.MONGODB_URI || '').trim();
  if (!uri) throw new Error('MONGODB_URI is not set on the server.');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 });
  await client.connect();
  const d = client.db(process.env.STORE_DB || 'whatsapp_notifier');
  store = { login: d.collection('login'), kv: d.collection('settings') };
  try {
    await store.kv.updateOne({ _id: 'started' }, { $set: { at: new Date() } }, { upsert: true });
  } catch (e) {
    throw new Error(
      'The database user cannot save data. In MongoDB Atlas → Database Access, edit the user and add the role ' +
        `"readWrite" on the database "${d.databaseName}".`
    );
  }
  log(`Saving login and settings in the database "${d.databaseName}".`);
}

async function loadState() {
  try {
    const s = CLOUD
      ? await store.kv.findOne({ _id: 'state' })
      : JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (!s) throw new Error('none');
    return { since: new Date(s.since), sent: s.sent || {} };
  } catch (e) {
    // First run: start from now so old bookings are not messaged.
    return { since: new Date(), sent: {} };
  }
}

async function saveState(state) {
  // keep it small: remember the last 500 bookings
  const ids = Object.keys(state.sent).slice(-500);
  const sent = Object.fromEntries(ids.map((id) => [id, state.sent[id]]));
  if (CLOUD) {
    await store.kv.replaceOne({ _id: 'state' }, { since: state.since.toISOString(), sent }, { upsert: true });
  } else {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ since: state.since.toISOString(), sent }, null, 2));
  }
}

// WhatsApp login kept in MongoDB (online mode), same format as Baileys' own file storage.
async function useMongoAuthState(col, { initAuthCreds, BufferJSON, proto }) {
  const write = (id, data) => ({
    replaceOne: { filter: { _id: id }, replacement: { v: JSON.stringify(data, BufferJSON.replacer) }, upsert: true },
  });
  const read = async (id) => {
    const doc = await col.findOne({ _id: id });
    return doc ? JSON.parse(doc.v, BufferJSON.reviver) : null;
  };
  const creds = (await read('creds')) || initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          const docs = await col.find({ _id: { $in: ids.map((id) => `${type}-${id}`) } }).toArray();
          for (const doc of docs) {
            let value = JSON.parse(doc.v, BufferJSON.reviver);
            if (type === 'app-state-sync-key' && value) value = proto.Message.AppStateSyncKeyData.fromObject(value);
            out[doc._id.slice(type.length + 1)] = value;
          }
          return out;
        },
        set: async (data) => {
          const ops = [];
          for (const category of Object.keys(data)) {
            for (const id of Object.keys(data[category])) {
              const value = data[category][id];
              const key = `${category}-${id}`;
              ops.push(value ? write(key, value) : { deleteOne: { filter: { _id: key } } });
            }
          }
          if (ops.length) await col.bulkWrite(ops, { ordered: false });
        },
      },
    },
    saveCreds: () => col.bulkWrite([write('creds', creds)]),
  };
}

async function clearLogin() {
  if (CLOUD) await store.login.deleteMany({});
  else fs.rmSync(AUTH_DIR, { recursive: true, force: true });
}

// ---------------------------------------------------------------- settings (.env)

const ENV_FILE = path.join(__dirname, '.env');

function saveEnv(values) {
  let text = '';
  try {
    text = fs.readFileSync(ENV_FILE, 'utf8');
  } catch (e) {
    text = '';
  }
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}=${String(value).replace(/\r?\n/g, '').trim()}`;
    const re = new RegExp(`^${key}=.*$`, 'm');
    text = re.test(text) ? text.replace(re, line) : `${text.replace(/\s*$/, '')}\n${line}\n`;
    process.env[key] = String(value).trim();
  }
  fs.writeFileSync(ENV_FILE, text.replace(/^\n+/, ''));
}

// Admin numbers and the customer on/off switch: .env file on a computer, database when online.
async function saveSettings(values) {
  if (!CLOUD) return saveEnv(values);
  for (const [key, value] of Object.entries(values)) process.env[key] = String(value).trim();
  await store.kv.updateOne({ _id: 'settings' }, { $set: values }, { upsert: true });
  return undefined;
}

async function loadSettings() {
  if (CLOUD) {
    const s = await store.kv.findOne({ _id: 'settings' });
    for (const key of ['ALERT_NUMBERS', 'SEND_TO_GUEST']) {
      if (s && typeof s[key] === 'string') process.env[key] = s[key];
    }
  }
  reloadConfig();
}

function reloadConfig() {
  config.mongoUri = (process.env.MONGODB_URI || '').trim();
  config.alertNumbers = (process.env.ALERT_NUMBERS || '').split(',').map(toWhatsappNumber).filter(Boolean);
  config.sendToGuest = !/^(false|no|0)$/i.test((process.env.SEND_TO_GUEST || 'true').trim());
}

// ---------------------------------------------------------------- live status (shown on the setup page)

const status = {
  whatsapp: 'starting', // starting | qr | ready | error
  whatsappNote: '',
  qr: null, // data URL of the QR image
  linkedNumber: '',
  db: 'missing', // missing | connecting | ok | error
  dbNote: '',
  lastCheck: null,
  sentCount: 0,
  recent: [], // last messages sent
};

function remember(entry) {
  status.recent.unshift({ at: new Date().toISOString(), ...entry });
  status.recent = status.recent.slice(0, 15);
}

// ---------------------------------------------------------------- database

let db = { client: null, bookings: null };

// The link may not name the database, so look for the one that holds the website's bookings.
async function findBookingsCollection(client) {
  const named = client.db(); // database named in the link (or "test")
  const candidates = [named.databaseName];
  try {
    const { databases } = await client.db('admin').admin().listDatabases({ nameOnly: true });
    databases
      .map((d) => d.name)
      .filter((n) => !['admin', 'local', 'config'].includes(n) && !candidates.includes(n))
      .forEach((n) => candidates.push(n));
  } catch (e) {
    /* user may not be allowed to list databases – just use the named one */
  }
  for (const name of candidates) {
    const col = client.db(name).collection('bookings');
    const sample = await col.findOne({ customerName: { $exists: true } }, { projection: { _id: 1 } }).catch(() => null);
    if (sample) {
      col.dbName = name;
      return col;
    }
  }
  const fallback = named.collection('bookings');
  fallback.dbName = named.databaseName;
  return fallback;
}

async function connectDb() {
  reloadConfig();
  if (db.client) {
    try {
      await db.client.close();
    } catch (e) {
      /* ignore */
    }
    db = { client: null, bookings: null };
  }
  if (!config.mongoUri) {
    status.db = 'missing';
    status.dbNote = '';
    return false;
  }
  if (/<[^>]*>/.test(config.mongoUri)) {
    status.db = 'error';
    status.dbNote = 'The link still has <db_password> in it. Replace it (including the < >) with the password of the database user.';
    return false;
  }
  status.db = 'connecting';
  status.dbNote = '';
  try {
    const client = new MongoClient(config.mongoUri, { serverSelectionTimeoutMS: 15000 });
    await client.connect();
    const bookings = await findBookingsCollection(client);
    db = { client, bookings };
    status.db = 'ok';
    status.dbNote = `Database: ${bookings.dbName}`;
    log(`Connected to the bookings database (${bookings.dbName}).`);
    return true;
  } catch (e) {
    status.db = 'error';
    status.dbNote = /auth/i.test(e.message)
      ? 'The username or password in the link is wrong. Use the real password of the database user from MongoDB Atlas (Database Access).'
      : /ENOTFOUND|Invalid scheme|URI|parse/i.test(e.message)
      ? 'This database link does not look right. Please copy the whole MONGODB_URI value again from Vercel.'
      : /timed out|Server selection/i.test(e.message)
      ? 'Could not reach the database. Check the internet connection, or allow access from anywhere (0.0.0.0/0) in MongoDB Atlas → Network Access.'
      : `Could not connect: ${e.message}`;
    log('Database connection failed:', e.message);
    return false;
  }
}

// ---------------------------------------------------------------- whatsapp (Baileys – no browser needed)

const AUTH_DIR = path.join(__dirname, '.whatsapp-login');
// Message status from WhatsApp: 0 error, 1 waiting (clock), 2 sent ✓, 3 delivered ✓✓, 4 read, 5 played
const STATUS_TEXT = { 0: 'error', 1: 'waiting (clock)', 2: 'sent ✓', 3: 'delivered ✓✓', 4: 'read ✓✓', 5: 'played' };

const wa = {
  sock: null,
  ready: false,
  waiters: new Map(), // message id -> resolve(status)
};

async function startWhatsapp() {
  const baileys = await import('@whiskeysockets/baileys');
  const makeWASocket = baileys.default;
  const { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } = baileys;
  const QRCode = require('qrcode');
  const logger = require('pino')({ level: 'silent' });

  const { state, saveCreds } = CLOUD
    ? await useMongoAuthState(store.login, baileys)
    : await useMultiFileAuthState(AUTH_DIR);
  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch (e) {
    version = undefined; // use the built-in version
  }

  const sock = makeWASocket({
    auth: state,
    version,
    logger,
    browser: Browsers.macOS('Kedarling Bookings'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  wa.sock = sock;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      status.whatsapp = 'qr';
      status.qr = await QRCode.toDataURL(qr, { width: 360, margin: 1 });
      log('Waiting for QR code scan (see the setup page).');
    }
    if (connection === 'open') {
      wa.ready = true;
      status.whatsapp = 'ready';
      status.whatsappNote = '';
      status.qr = null;
      status.linkedNumber = String((sock.user && sock.user.id) || '').split(':')[0].split('@')[0];
      log(`WhatsApp ready (${status.linkedNumber}).`);
    }
    if (connection === 'close') {
      wa.ready = false;
      const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
        ? lastDisconnect.error.output.statusCode
        : undefined;
      if (code === DisconnectReason.loggedOut) {
        log('WhatsApp was logged out from the phone – showing a new QR code…');
        status.whatsapp = 'starting';
        status.whatsappNote = 'The phone was unlinked. Preparing a new QR code…';
        await clearLogin().catch((e) => log('Could not clear the old login:', e.message));
      } else {
        status.whatsapp = 'starting';
        status.whatsappNote = code === DisconnectReason.restartRequired ? 'Linked! Connecting…' : 'Reconnecting…';
        log(`WhatsApp connection closed (${code || 'unknown'}) – reconnecting…`);
      }
      setTimeout(() => startWhatsapp().catch((e) => log('WhatsApp restart failed:', e.message)), 3000);
    }
  });

  // Tick updates for messages we sent
  sock.ev.on('messages.update', (updates) => {
    for (const { key, update } of updates) {
      const waiter = key && key.fromMe && wa.waiters.get(key.id);
      if (waiter && typeof update.status === 'number' && (update.status >= 2 || update.status === 0)) {
        wa.waiters.delete(key.id);
        waiter(update.status);
      }
    }
  });

  return wa;
}

function waitForStatus(id, initial, ms) {
  if (initial >= 2) return Promise.resolve(initial);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      wa.waiters.delete(id);
      resolve(initial);
    }, ms);
    wa.waiters.set(id, (st) => {
      clearTimeout(timer);
      resolve(st);
    });
  });
}

async function send(_client, number, text) {
  if (!wa.ready || !wa.sock) throw new Error('WhatsApp is not connected');
  const [found] = (await wa.sock.onWhatsApp(number)) || [];
  if (!found || !found.exists) {
    log(`  ✗ ${number} is not on WhatsApp`);
    remember({ to: number, ok: false, what: 'not on WhatsApp' });
    return false;
  }
  const sent = await wa.sock.sendMessage(found.jid, { text });
  const st = await waitForStatus(sent.key.id, sent.status || 1, 30000);
  if (st >= 2) {
    log(`  ✓ ${STATUS_TEXT[st] || 'sent'} to ${number}`);
    status.sentCount += 1;
    return true;
  }
  log(`  ✗ message to ${number} not confirmed by WhatsApp: ${STATUS_TEXT[st] || st}`);
  remember({ to: number, ok: false, what: `not confirmed by WhatsApp: ${STATUS_TEXT[st] || st}` });
  return false;
}

// ---------------------------------------------------------------- main loop

async function processNewBookings(client, bookings, state) {
  const from = new Date(state.since.getTime() - 5 * 60 * 1000); // 5 min overlap, duplicates are skipped
  const checkStarted = new Date();
  const fresh = await bookings.find({ createdAt: { $gt: from } }).sort({ createdAt: 1 }).limit(50).toArray();

  for (const b of fresh) {
    const id = String(b._id);
    if (state.sent[id]) continue;
    const d = details(b);
    log(`New booking ${d.ref} – ${b.customerName}`);

    const results = { at: new Date().toISOString(), hotel: [], guest: null };
    for (const n of config.alertNumbers) {
      try {
        const ok = await send(client, n, hotelAlert(b));
        results.hotel.push([n, ok]);
        if (ok) remember({ to: n, ok: true, what: `Hotel alert ${d.ref}` });
      } catch (e) {
        log(`  ✗ alert to ${n} failed: ${e.message}`);
        remember({ to: n, ok: false, what: `Hotel alert ${d.ref}: ${e.message}` });
        results.hotel.push([n, false]);
      }
      await randomPause();
    }
    if (config.sendToGuest) {
      const guest = toWhatsappNumber(b.customerPhone);
      if (guest) {
        try {
          results.guest = await send(client, guest, guestMessage(b));
          if (results.guest) remember({ to: guest, ok: true, what: `Guest confirmation ${d.ref}` });
        } catch (e) {
          log(`  ✗ guest message failed: ${e.message}`);
          results.guest = false;
        }
        await randomPause();
      }
    }
    state.sent[id] = results;
    await saveState(state);
  }
  state.since = checkStarted;
  await saveState(state);
}

// ---------------------------------------------------------------- setup page

const PORT = parseInt(process.env.PORT || process.env.SETUP_PORT, 10) || 3005;
const SETUP_PASSWORD = String(process.env.SETUP_PASSWORD || '').trim();

// Online, the setup page is on the internet, so it asks for SETUP_PASSWORD (any username).
function passwordOk(req) {
  if (!SETUP_PASSWORD) return !CLOUD;
  const m = /^Basic\s+(.+)$/i.exec(req.headers.authorization || '');
  if (!m) return false;
  const given = Buffer.from(m[1], 'base64').toString('utf8').split(':').slice(1).join(':');
  const a = Buffer.from(given);
  const b = Buffer.from(SETUP_PASSWORD);
  return a.length === b.length && require('crypto').timingSafeEqual(a, b);
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kedarling WhatsApp messages</title>
<style>
  *{box-sizing:border-box} body{margin:0;font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#FBF6EE;color:#221A17}
  header{background:#6B0F1A;color:#fff;padding:18px 24px;font-size:20px;font-weight:600}
  header small{display:block;font-weight:400;font-size:14px;color:#E0BE73;margin-top:2px}
  main{max-width:760px;margin:24px auto;padding:0 16px}
  .card{background:#fff;border:1px solid #E8DDCC;border-radius:10px;padding:20px 22px;margin-bottom:16px}
  .step{display:flex;gap:14px;align-items:flex-start}
  .num{flex:0 0 34px;height:34px;border-radius:50%;background:#C9973A;color:#fff;display:grid;place-items:center;font-weight:700}
  .num.done{background:#1FA855} h2{margin:4px 0 8px;font-size:18px} p{margin:6px 0;line-height:1.5;color:#4b403b}
  input[type=text]{width:100%;padding:12px;border:1px solid #d9ccb8;border-radius:8px;font-size:15px;margin:6px 0}
  button{background:#6B0F1A;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-size:15px;cursor:pointer}
  button.green{background:#1FA855} button.link{background:none;color:#6B0F1A;text-decoration:underline;padding:6px 0}
  button:disabled{opacity:.5;cursor:default}
  .ok{color:#178A45;font-weight:600} .bad{color:#B42318;font-weight:600} .muted{color:#7a6d66;font-size:14px}
  .qr{display:block;margin:12px 0;width:300px;max-width:100%;border:8px solid #fff;box-shadow:0 0 0 1px #E8DDCC}
  ol{margin:6px 0 0;padding-left:20px;line-height:1.7} table{width:100%;border-collapse:collapse;font-size:14px}
  td{padding:6px 4px;border-top:1px solid #f0e8dc} label{display:flex;gap:8px;align-items:center;margin:8px 0}
</style></head><body>
<header>Kedarling WhatsApp messages<small>Sends a WhatsApp message automatically for every new booking</small></header>
<main>
  <div class="card step"><div class="num" id="n1">1</div><div style="flex:1">
    <h2>Link WhatsApp</h2><div id="waState"></div>
  </div></div>

  <div class="card step"><div class="num" id="n2">2</div><div style="flex:1">
    <h2>Who gets the messages</h2>
    <p><b>1. Admin</b> – gets every new booking, always. (For more than one admin, separate with commas.)</p>
    <input type="text" id="alerts" placeholder="Admin mobile number, e.g. 9579072425">
    <p style="margin-top:14px"><b>2. Customer</b> – gets a booking confirmation on the mobile number they entered while booking.</p>
    <label><input type="checkbox" id="guest"> Send confirmation to the customer</label>
    <button onclick="saveNumbers()">Save</button> <span id="numSaved" class="ok"></span>
  </div></div>

  <div class="card step"><div class="num" id="n3">3</div><div style="flex:1">
    <h2>Test</h2>
    <p>Sends a sample booking message to the admin number.</p>
    <button class="green" id="testBtn" onclick="test()">Send test message</button> <span id="testMsg"></span>
  </div></div>

  <div class="card step"><div class="num" id="n4">4</div><div style="flex:1">
    <h2>Connect to your bookings</h2><p class="muted">Needed so real bookings are sent automatically.</p><div id="dbState"></div>
    <div id="dbForm">
      <p class="muted">Vercel → backend project → Settings → Environment Variables → copy <b>MONGODB_URI</b></p>
      <input type="text" id="mongo" placeholder="mongodb+srv://..." autocomplete="off">
      <button onclick="saveDb()">Save</button>
    </div>
  </div></div>

  <div class="card"><h2>Status</h2><div id="summary"></div><table id="recent"></table></div>
</main>
<script>
let loaded=false;
async function api(url,body){const r=await fetch(url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return r.json();}
function esc(t){return String(t).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));}
async function refresh(){
  const s=await api('/status');
  if(!loaded){document.getElementById('alerts').value=s.alertNumbers.map(n=>n.replace(/^91/,'')).join(', ');document.getElementById('guest').checked=s.sendToGuest;loaded=true;}
  const dbOk=s.db==='ok';
  document.getElementById('n4').className='num'+(dbOk?' done':'');
  document.getElementById('dbForm').style.display=(dbOk||s.cloud)?'none':'block';
  document.getElementById('dbState').innerHTML=dbOk?'<p class="ok">✓ Connected to your bookings</p><p class="muted">'+esc(s.dbNote)+'</p>'+(s.cloud?'':'<button class="link" onclick="document.getElementById(\\'dbForm\\').style.display=\\'block\\'">Change</button>')
    : s.db==='connecting'?'<p>Connecting…</p>' : s.db==='error'?'<p class="bad">'+esc(s.dbNote)+'</p>':'';
  const wa=document.getElementById('waState');const waOk=s.whatsapp==='ready';
  document.getElementById('n1').className='num'+(waOk?' done':'');
  if(waOk) wa.innerHTML='<p class="ok">✓ Linked to +'+esc(s.linkedNumber)+'</p><button class="link" onclick="relink()">Link a different phone</button>';
  else if(s.whatsapp==='qr') wa.innerHTML='<ol><li>On the phone that will <b>send</b> messages, open WhatsApp</li><li>Tap <b>Settings → Linked devices → Link a device</b></li><li>Point the phone at this code</li></ol><img class="qr" src="'+s.qr+'">';
  else if(s.whatsapp==='error') wa.innerHTML='<p class="bad">'+esc(s.whatsappNote)+'</p><button class="link" onclick="relink()">Link a different phone</button>';
  else wa.innerHTML='<p>'+(esc(s.whatsappNote)||'Starting WhatsApp… (about 20 seconds)')+'</p>';
  document.getElementById('n2').className='num'+(s.alertNumbers.length||s.sendToGuest?' done':'');
  document.getElementById('testBtn').disabled=!waOk;
  const all=dbOk&&waOk;
  document.getElementById('n3').className='num'+(s.sentCount?' done':'');
  document.getElementById('summary').innerHTML=all?'<p class="ok">✓ Running. New bookings are checked every '+s.everySeconds+' seconds.</p><p class="muted">'+(s.cloud?'Running online, day and night. No computer needs to stay on.':'Keep this computer on and the black window open.')+'</p>':(waOk&&!dbOk?'<p class="bad">WhatsApp is linked. Finish step 4 so real bookings are sent automatically.</p>':'<p class="bad">Not running yet: finish the steps above.</p>');
  document.getElementById('recent').innerHTML=s.recent.map(r=>'<tr><td>'+new Date(r.at).toLocaleString()+'</td><td>+'+esc(r.to)+'</td><td>'+esc(r.what)+'</td><td>'+(r.ok?'<span class="ok">sent</span>':'<span class="bad">failed</span>')+'</td></tr>').join('');
}
async function saveDb(){const v=document.getElementById('mongo').value.trim();if(!v)return;document.getElementById('dbState').innerHTML='<p>Connecting…</p>';await api('/settings',{mongoUri:v});document.getElementById('mongo').value='';refresh();}
async function saveNumbers(){await api('/settings',{alertNumbers:document.getElementById('alerts').value,sendToGuest:document.getElementById('guest').checked});document.getElementById('numSaved').textContent='Saved ✓';setTimeout(()=>document.getElementById('numSaved').textContent='',2500);refresh();}
async function test(){const m=document.getElementById('testMsg');m.textContent='Sending…';m.className='';const r=await api('/test',{});m.textContent=r.message;m.className=r.ok?'ok':'bad';refresh();}
async function relink(){if(!confirm('Unlink this phone and show a new QR code?'))return;await api('/relink',{});document.getElementById('waState').innerHTML='<p>Restarting… the QR code will appear in about 30 seconds.</p>';}
refresh();setInterval(refresh,2500);
</script></body></html>`;

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 20000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(data || '{}'));
      } catch (e) {
        resolve({});
      }
    });
  });
}

function sampleBooking() {
  const inDate = new Date(Date.now() + 7 * 86400000);
  return {
    _id: 'TEST00000000000000000000',
    customerName: 'Test Guest',
    customerPhone: '+91 00000 00000',
    checkInDate: inDate,
    checkOutDate: new Date(inDate.getTime() + 2 * 86400000),
    adults: 2,
    children: 0,
    roomCategory: 'Suite',
    roomType: 'AC',
    selectedRooms: [{ roomNumber: '101' }],
    totalAmount: 4000,
    paymentMethod: 'cash',
  };
}

function startSetupPage(getClient) {
  const http = require('http');
  const server = http.createServer(async (req, res) => {
    const json = (obj) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    try {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end(`ok whatsapp=${status.whatsapp} db=${status.db}`);
      }
      if (!passwordOk(req)) {
        if (CLOUD && !SETUP_PASSWORD) {
          res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Set SETUP_PASSWORD on the server to open this page.');
        }
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Kedarling WhatsApp", charset="UTF-8"' });
        return res.end('Password needed');
      }
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(PAGE);
      }
      if (req.method === 'GET' && req.url === '/status') {
        return json({ ...status, cloud: CLOUD, alertNumbers: config.alertNumbers, sendToGuest: config.sendToGuest, everySeconds: config.everySeconds });
      }
      if (req.method === 'POST' && req.url === '/settings') {
        const body = await readBody(req);
        const values = {};
        // Online, the database link comes only from the server's settings, never from this page.
        if (!CLOUD && typeof body.mongoUri === 'string' && body.mongoUri.trim()) values.MONGODB_URI = body.mongoUri.trim();
        if (typeof body.alertNumbers === 'string') {
          values.ALERT_NUMBERS = body.alertNumbers.split(',').map(toWhatsappNumber).filter(Boolean).join(',');
        }
        if (typeof body.sendToGuest === 'boolean') values.SEND_TO_GUEST = String(body.sendToGuest);
        await saveSettings(values);
        reloadConfig();
        if (values.MONGODB_URI) await connectDb();
        return json({ ok: true });
      }
      if (req.method === 'POST' && req.url === '/test') {
        const client = wa;
        if (!wa.ready) return json({ ok: false, message: 'Link WhatsApp first (step 1).' });
        if (!config.alertNumbers.length) return json({ ok: false, message: 'Add the admin number first (step 2).' });
        const text = `🧪 *TEST MESSAGE* – this is how booking alerts will look\n\n${hotelAlert(sampleBooking())}`;
        let sent = 0;
        for (const n of config.alertNumbers) {
          if (n === status.linkedNumber) {
            remember({ to: n, ok: false, what: 'Test: cannot send to the linked phone itself' });
            continue;
          }
          try {
            if (await send(client, n, text)) {
              sent += 1;
              remember({ to: n, ok: true, what: 'Test message' });
            }
          } catch (e) {
            remember({ to: n, ok: false, what: `Test: ${e.message}` });
          }
        }
        return json(
          sent
            ? { ok: true, message: `Sent ✓ Check WhatsApp on ${config.alertNumbers.map((n) => '+' + n).join(', ')}` }
            : { ok: false, message: 'Not sent. See the status list below (the alert number must be different from the linked phone).' }
        );
      }
      if (req.method === 'POST' && req.url === '/relink') {
        json({ ok: true });
        try {
          if (wa.sock) await wa.sock.logout();
        } catch (e) {
          /* ignore */
        }
        await clearLogin().catch(() => {});
        setTimeout(() => process.exit(1), 500); // start script (or the server) restarts with a new QR
        return undefined;
      }
      res.writeHead(404);
      return res.end('Not found');
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: e.message }));
    }
  });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      log(`The setup page port ${PORT} is busy – is the notifier already running? Close the other window first.`);
      process.exit(0);
    }
    throw e;
  });
  server.listen(PORT, CLOUD ? '0.0.0.0' : '127.0.0.1', () => {
    const url = CLOUD ? process.env.RENDER_EXTERNAL_URL || `port ${PORT}` : `http://localhost:${PORT}`;
    log(`Setup page: ${url}`);
    if (!CLOUD && !process.argv.includes('--no-open')) {
      const { exec } = require('child_process');
      const cmd = process.platform === 'win32' ? `start "" ${url}` : process.platform === 'darwin' ? `open ${url}` : `xdg-open ${url}`;
      exec(cmd, () => {});
    }
  });
}

// ---------------------------------------------------------------- start

async function main() {
  log('Kedarling WhatsApp notifier starting…');
  reloadConfig();

  if (PREVIEW) {
    if (!(await connectDb())) return log(status.dbNote || 'Add the database link first.');
    const latest = await db.bookings.find({}).sort({ createdAt: -1 }).limit(1).toArray();
    if (!latest.length) return log('No bookings found.');
    console.log('\n----- Hotel alert -----\n' + hotelAlert(latest[0]));
    console.log('\n----- Guest message -----\n' + guestMessage(latest[0]) + '\n');
    process.exit(0);
  }

  startSetupPage(() => wa);
  if (CLOUD) {
    try {
      await openStore();
      await loadSettings();
    } catch (e) {
      status.whatsapp = 'error';
      status.whatsappNote = e.message;
      log('Cannot start:', e.message);
      return; // keep the setup page up so the reason can be seen
    }
    // A free Render server sleeps after 15 minutes without visits; a visit to itself keeps it awake.
    if (process.env.RENDER_EXTERNAL_URL && !/^(0|false|no)$/i.test(String(process.env.KEEP_AWAKE || ''))) {
      setInterval(() => fetch(`${process.env.RENDER_EXTERNAL_URL}/health`).catch(() => {}), 10 * 60 * 1000);
    }
  }
  startWhatsapp().catch((e) => {
    status.whatsapp = 'error';
    status.whatsappNote = `WhatsApp could not start: ${e.message}`;
    log(status.whatsappNote);
  });
  connectDb();
  const client = wa;

  const state = await loadState();
  await saveState(state);

  let busy = false;
  setInterval(async () => {
    if (busy || !wa.ready || status.db !== 'ok' || !db.bookings) return;
    busy = true;
    try {
      await processNewBookings(client, db.bookings, state);
      status.lastCheck = new Date().toISOString();
    } catch (e) {
      log('Check failed (will retry):', e.message);
    } finally {
      busy = false;
    }
  }, config.everySeconds * 1000);
}

if (require.main === module) {
  main().catch((e) => {
    console.error('Error:', e.message);
    process.exit(1);
  });
}

module.exports = { hotelAlert, guestMessage, toWhatsappNumber, details, processNewBookings };
