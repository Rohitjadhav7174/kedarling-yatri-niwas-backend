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
 */
require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');

const PREVIEW = process.argv.includes('--preview');
const STATE_FILE = path.join(__dirname, 'sent-bookings.json');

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

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return { since: new Date(s.since), sent: s.sent || {} };
  } catch (e) {
    // First run: start from now so old bookings are not messaged.
    return { since: new Date(), sent: {} };
  }
}

function saveState(state) {
  // keep the file small: remember the last 500 bookings
  const ids = Object.keys(state.sent).slice(-500);
  const sent = Object.fromEntries(ids.map((id) => [id, state.sent[id]]));
  fs.writeFileSync(STATE_FILE, JSON.stringify({ since: state.since.toISOString(), sent }, null, 2));
}

// ---------------------------------------------------------------- database

async function connectDb() {
  if (!config.mongoUri) {
    console.error('\nMONGODB_URI is missing. Copy .env.example to .env and fill it in.\n');
    process.exit(1);
  }
  const client = new MongoClient(config.mongoUri, { serverSelectionTimeoutMS: 15000 });
  await client.connect();
  const db = client.db(); // database named in the link
  const bookings = db.collection('bookings');
  await bookings.estimatedDocumentCount();
  return { client, bookings };
}

// ---------------------------------------------------------------- whatsapp

function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    `${process.env.LOCALAPPDATA || ''}\\Google\\Chrome\\Application\\chrome.exe`,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

// WhatsApp Web refuses old browsers, so report the real (modern) Chrome version.
function chromeUserAgent(chrome) {
  if (process.env.USER_AGENT) return process.env.USER_AGENT;
  let major = '131';
  try {
    if (process.platform !== 'win32') {
      const out = require('child_process').execFileSync(chrome, ['--version'], { timeout: 10000 }).toString();
      const m = out.match(/(\d+)\.\d+\.\d+/);
      if (m) major = m[1];
    }
  } catch (e) {
    /* keep default */
  }
  const os =
    process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10_15_7'
      : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function startWhatsapp() {
  const { Client, LocalAuth } = require('whatsapp-web.js');
  const qrcode = require('qrcode-terminal');
  const chrome = findChrome();
  if (!chrome) {
    console.error('\nGoogle Chrome was not found. Install Chrome or set CHROME_PATH in .env\n');
    process.exit(1);
  }

  const client = new Client({
    authStrategy: new LocalAuth({ dataPath: path.join(__dirname, '.whatsapp-session') }),
    userAgent: chromeUserAgent(chrome),
    authTimeoutMs: 120000,
    webVersionCache: { type: 'none' },
    puppeteer: { executablePath: chrome, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] },
  });

  client.on('qr', (qr) => {
    console.log('\nScan this QR code with WhatsApp on the phone you want to send from:');
    console.log('WhatsApp > Settings > Linked devices > Link a device\n');
    qrcode.generate(qr, { small: true });
  });
  client.on('authenticated', () => log('WhatsApp linked.'));
  client.on('auth_failure', (m) => {
    log('WhatsApp login failed:', m, '– delete the .whatsapp-session folder and start again.');
    process.exit(1);
  });
  client.on('disconnected', (reason) => {
    log('WhatsApp disconnected:', reason, '– restarting…');
    process.exit(1); // the start script restarts us
  });

  return new Promise((resolve) => {
    client.on('ready', () => resolve(client));
    client.initialize();
  });
}

async function send(client, number, text) {
  const id = await client.getNumberId(number);
  if (!id) {
    log(`  ✗ ${number} is not on WhatsApp`);
    return false;
  }
  await client.sendMessage(id._serialized, text);
  log(`  ✓ sent to ${number}`);
  return true;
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
        results.hotel.push([n, await send(client, n, hotelAlert(b))]);
      } catch (e) {
        log(`  ✗ alert to ${n} failed: ${e.message}`);
        results.hotel.push([n, false]);
      }
      await randomPause();
    }
    if (config.sendToGuest) {
      const guest = toWhatsappNumber(b.customerPhone);
      if (guest) {
        try {
          results.guest = await send(client, guest, guestMessage(b));
        } catch (e) {
          log(`  ✗ guest message failed: ${e.message}`);
          results.guest = false;
        }
        await randomPause();
      }
    }
    state.sent[id] = results;
    saveState(state);
  }
  state.since = checkStarted;
  saveState(state);
}

async function main() {
  log('Kedarling WhatsApp notifier starting…');
  const { bookings } = await connectDb();
  log('Connected to the bookings database.');

  if (PREVIEW) {
    const latest = await bookings.find({}).sort({ createdAt: -1 }).limit(1).toArray();
    if (!latest.length) return log('No bookings found.');
    console.log('\n----- Hotel alert -----\n' + hotelAlert(latest[0]));
    console.log('\n----- Guest message -----\n' + guestMessage(latest[0]) + '\n');
    console.log(`Alert numbers: ${config.alertNumbers.join(', ') || '(none)'} | Send to guest: ${config.sendToGuest}`);
    process.exit(0);
  }

  if (!config.alertNumbers.length && !config.sendToGuest) {
    console.error('Nothing to send: set ALERT_NUMBERS and/or SEND_TO_GUEST=true in .env');
    process.exit(1);
  }

  const state = loadState();
  saveState(state);
  const client = await startWhatsapp();
  log(`WhatsApp ready. Checking for new bookings every ${config.everySeconds} seconds.`);
  log(`Alerts go to: ${config.alertNumbers.join(', ') || '(none)'} | Guest confirmations: ${config.sendToGuest ? 'on' : 'off'}`);

  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await processNewBookings(client, bookings, state);
    } catch (e) {
      log('Check failed (will retry):', e.message);
    } finally {
      busy = false;
    }
  };
  await tick();
  setInterval(tick, config.everySeconds * 1000);
}

if (require.main === module) {
  main().catch((e) => {
    console.error('Error:', e.message);
    process.exit(1);
  });
}

module.exports = { hotelAlert, guestMessage, toWhatsappNumber, details, processNewBookings, startWhatsapp };
