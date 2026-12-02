import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import pino from 'pino';
import QRCode from 'qrcode';
import * as baileys from '@whiskeysockets/baileys';

// Baileys export shape differs between package builds. Resolve the socket
// factory from either ESM default or named export to avoid
// "makeWASocket is not a function" at runtime.
const makeWASocket =
  (typeof baileys.default === 'function' && baileys.default) ||
  (typeof baileys.makeWASocket === 'function' && baileys.makeWASocket) ||
  (typeof baileys.default?.default === 'function' && baileys.default.default);
const DisconnectReason = baileys.DisconnectReason;
const fetchLatestBaileysVersion = baileys.fetchLatestBaileysVersion;
const useMultiFileAuthState = baileys.useMultiFileAuthState;

if (typeof makeWASocket !== 'function') {
  throw new Error('Baileys socket factory tapılmadı. Paket versiyasını və ESM export-larını yoxlayın.');
}
if (typeof useMultiFileAuthState !== 'function') {
  throw new Error('Baileys useMultiFileAuthState funksiyası tapılmadı.');
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = Number(process.env.PORT || 3000);
// Use the persistent disk when available; fall back to /tmp on instances
// where the configured disk path is not mounted or writable.
let AUTH_DIR = process.env.AUTH_DIR || '/var/data/whatsapp-auth';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

// Persist dashboard settings across page refreshes. A mounted Render disk keeps
// them across deploys/restarts; /tmp is a temporary fallback without a disk.
let DATA_DIR = process.env.DATA_DIR || '/var/data';
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.accessSync(DATA_DIR, fs.constants.R_OK | fs.constants.W_OK);
} catch (storageError) {
  DATA_DIR = '/tmp/whatsapp-ai-data';
  fs.mkdirSync(DATA_DIR, { recursive: true });
  console.warn(`Persistent settings storage unavailable; using ${DATA_DIR}: ${storageError.message}`);
}
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
function loadSavedSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    if (typeof saved.prompt === 'string' && saved.prompt.trim()) systemPrompt = saved.prompt;
    if (typeof saved.aiEnabled === 'boolean') aiEnabled = saved.aiEnabled;
    console.log('Saved AI settings loaded.');
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Could not load saved settings:', error.message);
  }
}
function saveSettings() {
  const tempFile = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify({ prompt: systemPrompt, aiEnabled }, null, 2), { mode: 0o600 });
  fs.renameSync(tempFile, SETTINGS_FILE);
}

app.use(express.json({ limit: '1mb' }));

// Support both GitHub layouts: frontend files in /public or directly beside server.js.
// Only serve the three public frontend files; never expose server.js or environment files.
const WEB_DIR = fs.existsSync(path.join(__dirname, 'public', 'index.html'))
  ? path.join(__dirname, 'public')
  : __dirname;
app.get('/', (_req, res) => res.sendFile(path.join(WEB_DIR, 'index.html')));
app.get('/app.js', (_req, res) => res.sendFile(path.join(WEB_DIR, 'app.js')));
app.get('/style.css', (_req, res) => res.sendFile(path.join(WEB_DIR, 'style.css')));

let sock = null;
let qrDataUrl = null;
let connection = 'disconnected';
let lastError = '';
let aiEnabled = String(process.env.AI_ENABLED || 'true').toLowerCase() === 'true';
let systemPrompt = process.env.SYSTEM_PROMPT ||
  'You are a helpful, polite WhatsApp assistant. Reply in the same language as the user. Keep answers clear and concise.';
loadSavedSettings();
const messages = [];
const seenMessageIds = new Set();
const logger = pino({ level: 'silent' });

function authorized(req, res, next) {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Serverdə ADMIN_PASSWORD təyin edilməyib.' });
  const supplied = req.get('x-admin-password') || '';
  if (supplied !== ADMIN_PASSWORD) return res.status(401).json({ error: 'Şifrə yanlışdır.' });
  next();
}
function addMessage(item) {
  messages.unshift({ ...item, time: new Date().toISOString() });
  if (messages.length > 100) messages.length = 100;
}
function getStatus() {
  return {
    connection,
    aiEnabled,
    hasGroqKey: Boolean(process.env.GROQ_API_KEY),
    model: GROQ_MODEL,
    qrAvailable: Boolean(qrDataUrl),
    lastError
  };
}

async function askGroq(userText, sender) {
  if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY Render Environment bölməsində əlavə edilməyib.');
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      temperature: 0.7,
      max_tokens: 700,
      messages: [
        { role: 'system', content: `${systemPrompt}\nYou are replying to a WhatsApp message. Do not claim to be a human. Sender identifier: ${sender}.` },
        { role: 'user', content: userText.slice(0, 6000) }
      ]
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || `Groq API xətası: ${response.status}`);
  const answer = data?.choices?.[0]?.message?.content?.trim();
  if (!answer) throw new Error('Groq boş cavab qaytardı.');
  return answer.slice(0, 4000);
}

async function handleIncoming(msg) {
  const key = msg.key || {};
  const remoteJid = key.remoteJid;
  const id = key.id;
  if (!remoteJid || !id || key.fromMe || remoteJid === 'status@broadcast' ||
      remoteJid.endsWith('@g.us') || remoteJid.endsWith('@broadcast')) return;
  if (seenMessageIds.has(id)) return;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 1000) seenMessageIds.clear();

  const content = msg.message || {};
  const text = content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption;
  if (!text || !text.trim()) return;

  const sender = remoteJid.split('@')[0];
  addMessage({ direction: 'in', sender, text: text.trim(), status: 'received' });
  if (!aiEnabled) return;

  try {
    await sock.sendPresenceUpdate('composing', remoteJid);
    const answer = await askGroq(text.trim(), sender);
    await sock.sendMessage(remoteJid, { text: answer });
    await sock.sendPresenceUpdate('paused', remoteJid);
    addMessage({ direction: 'out', sender, text: answer, status: 'sent' });
  } catch (error) {
    lastError = error.message || 'AI cavab xətası';
    console.error('Message reply error:', lastError);
    addMessage({ direction: 'system', sender, text: `Cavab göndərilmədi: ${lastError}`, status: 'error' });
    try { await sock.sendPresenceUpdate('paused', remoteJid); } catch {}
  }
}

async function startWhatsApp() {
  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    fs.accessSync(AUTH_DIR, fs.constants.R_OK | fs.constants.W_OK);
  } catch (storageError) {
    const fallbackDir = '/tmp/whatsapp-auth';
    console.warn(`Cannot use AUTH_DIR=${AUTH_DIR}: ${storageError.message}`);
    console.warn(`Using ${fallbackDir} for this instance. Session data may be lost after restart.`);
    AUTH_DIR = fallbackDir;
    fs.mkdirSync(AUTH_DIR, { recursive: true });
  }
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); } catch { version = undefined; }
  sock = makeWASocket({
    logger,
    auth: state,
    version,
    printQRInTerminal: false,
    browser: ['WhatsApp AI', 'Chrome', '1.0.0'],
    markOnlineOnConnect: false,
    syncFullHistory: false
  });

  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (update) => {
    const { connection: stateName, lastDisconnect, qr } = update;
    if (qr) {
      qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 2, color: { dark: '#07130c', light: '#ffffff' } });
      connection = 'qr';
      console.log('WhatsApp QR is ready. Open the dashboard to scan it.');
    }
    if (stateName === 'open') {
      connection = 'connected';
      qrDataUrl = null;
      lastError = '';
      console.log('WhatsApp connected.');
    }
    if (stateName === 'close') {
      connection = 'disconnected';
      qrDataUrl = null;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      lastError = loggedOut ? 'WhatsApp sessiyası çıxış edib. Auth qovluğunu təmizləyib yenidən QR qoşun.' : 'Bağlantı kəsildi; yenidən qoşulmağa çalışılır.';
      if (!loggedOut) {
        setTimeout(() => startWhatsApp().catch(err => { lastError = err.message; }), 5000);
      }
    }
  });
  sock.ev.on('messages.upsert', async ({ messages: incoming, type }) => {
    if (type !== 'notify') return;
    for (const msg of incoming) await handleIncoming(msg);
  });
}

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'WhatsApp AI' }));
app.post('/api/login', (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({ ok: false, error: 'ADMIN_PASSWORD təyin edilməyib.' });
  if ((req.body?.password || '') !== ADMIN_PASSWORD) return res.status(401).json({ ok: false, error: 'Şifrə yanlışdır.' });
  res.json({ ok: true });
});
app.get('/api/status', authorized, (_req, res) => res.json(getStatus()));
app.get('/api/qr', authorized, (_req, res) => {
  if (!qrDataUrl) return res.json({ qr: null, connection });
  res.json({ qr: qrDataUrl, connection });
});
app.get('/api/messages', authorized, (_req, res) => res.json({ messages }));
app.post('/api/ai', authorized, (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled boolean olmalıdır.' });
  aiEnabled = req.body.enabled;
  try { saveSettings(); } catch (error) { return res.status(500).json({ error: `Ayarları saxlamaq olmadı: ${error.message}` }); }
  res.json({ ok: true, aiEnabled });
});
app.post('/api/prompt', authorized, (req, res) => {
  const prompt = String(req.body?.prompt || '').trim();
  if (!prompt || prompt.length > 3000) return res.status(400).json({ error: 'Prompt 1–3000 simvol olmalıdır.' });
  systemPrompt = prompt;
  try { saveSettings(); } catch (error) { return res.status(500).json({ error: `Təlimatı saxlamaq olmadı: ${error.message}` }); }
  res.json({ ok: true, saved: true });
});
app.post('/api/logout', authorized, async (_req, res) => {
  try {
    if (sock) await sock.logout();
    connection = 'disconnected';
    qrDataUrl = null;
    res.json({ ok: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
});
app.get('/api/config', authorized, (_req, res) => res.json({ prompt: systemPrompt }));
app.get('*', (_req, res) => res.sendFile(path.join(WEB_DIR, 'index.html')));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`WhatsApp AI server listening on ${PORT}`);
  startWhatsApp().catch(error => {
    lastError = error.message || 'WhatsApp başlatma xətası';
    console.error('WhatsApp startup error:', error);
  });
});
