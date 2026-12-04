import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import pino from 'pino';
import { spawn } from 'child_process';
import os from 'os';
import { promisify } from 'util';
import { downloadMediaMessage } from '@whiskeysockets/baileys';
import ffmpegPath from 'ffmpeg-static';
import { EdgeTTS } from 'node-edge-tts';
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
const normalizeMessageContent = baileys.normalizeMessageContent;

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
const CONVERSATIONS_FILE = path.join(DATA_DIR, 'conversations.json');
// Per-contact context is persisted on the same disk as settings. Keep a bounded
// history so the assistant can understand follow-ups without unbounded storage.
const conversations = new Map();
function loadConversations() {
  try {
    const saved = JSON.parse(fs.readFileSync(CONVERSATIONS_FILE, 'utf8'));
    for (const [sender, history] of Object.entries(saved || {})) {
      if (Array.isArray(history)) conversations.set(sender, history.filter(x =>
        x && ['user', 'assistant'].includes(x.role) && typeof x.content === 'string'
      ).slice(-16));
    }
    console.log(`Loaded conversation context for ${conversations.size} contacts.`);
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Could not load conversations:', error.message);
  }
}
function saveConversations() {
  const data = Object.fromEntries([...conversations.entries()].slice(-1000));
  const tempFile = `${CONVERSATIONS_FILE}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tempFile, CONVERSATIONS_FILE);
}
loadConversations();
function loadSavedSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    if (typeof saved.prompt === 'string' && saved.prompt.trim()) systemPrompt = saved.prompt;
    if (typeof saved.aiEnabled === 'boolean') aiEnabled = saved.aiEnabled;
    if (typeof saved.voiceEnabled === 'boolean') voiceEnabled = saved.voiceEnabled;
    if (saved.voiceGender === 'female' || saved.voiceGender === 'male') voiceGender = saved.voiceGender;
    console.log('Saved AI settings loaded.');
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Could not load saved settings:', error.message);
  }
}
function saveSettings() {
  const tempFile = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify({ prompt: systemPrompt, aiEnabled, voiceEnabled, voiceGender }, null, 2), { mode: 0o600 });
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
let voiceEnabled = String(process.env.VOICE_ENABLED || 'false').toLowerCase() === 'true';
let voiceGender = process.env.VOICE_GENDER === 'female' ? 'female' : 'male';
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
    voiceEnabled,
    voiceGender,
    voiceProvider: 'Microsoft Edge TTS (açar tələb etmir)',
    visionConfigured: Boolean(process.env.GROQ_API_KEY),
    imageGenerationConfigured: true,
    imageProvider: 'AI Horde — pulsuz anonim növbə sistemi',
    speechToText: Boolean(process.env.GROQ_API_KEY),
    model: GROQ_MODEL,
    qrAvailable: Boolean(qrDataUrl),
    lastError
  };
}

async function askGroq(userText, sender) {
  if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY Render Environment bölməsində əlavə edilməyib.');
  const history = conversations.get(sender) || [];
  const languageAndUnderstandingRules = `\n\nLANGUAGE, TYPO AND CONTEXT RULES (IMPORTANT):
- Detect the language of the LATEST user message, even if it contains spelling mistakes, slang, missing letters, mixed alphabets, or speech-to-text errors.
- Reply in that same language. Do not switch to English or another language just because the spelling is imperfect. If the message mixes languages, normally reply in the dominant language of the latest message.
- Interpret likely intended words from context, just as a careful human reader would. Silently tolerate ordinary typos such as missing/extra letters, phonetic spelling, informal abbreviations, and punctuation mistakes. Do not criticize or correct the user's spelling unless they ask.
- If a typo has multiple plausible meanings and the answer depends on which meaning is intended, ask one short clarification question in the user's language instead of guessing confidently.
- Remember the conversation history included below. Resolve short follow-ups such as “what about that?”, “why?”, “do it”, and references to earlier topics using the history.
- Treat the newest user message as the main request. Do not repeat old answers unnecessarily. Do not invent personal facts or claim to remember information that is not in the supplied conversation history.
- Be natural, helpful, respectful and concise. Never pretend to be a human.
- If asked for explicit sexual or adult content, do not generate it; reply briefly and respectfully that you cannot help with explicit content.`;
  const messagesForModel = [
    { role: 'system', content: `${systemPrompt}${languageAndUnderstandingRules}\nYou are replying to a WhatsApp message. Sender identifier: ${sender}.` },
    ...history,
    { role: 'user', content: userText.slice(0, 6000) }
  ];
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      temperature: 0.45,
      max_tokens: 700,
      messages: messagesForModel
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || `Groq API xətası: ${response.status}`);
  const answer = data?.choices?.[0]?.message?.content?.trim();
  if (!answer) throw new Error('Groq boş cavab qaytardı.');
  // Store only successful exchanges; keep the last 8 turns (16 messages) per contact.
  history.push({ role: 'user', content: userText.slice(0, 6000) });
  history.push({ role: 'assistant', content: answer.slice(0, 4000) });
  conversations.set(sender, history.slice(-16));
  try { saveConversations(); } catch (error) { console.warn('Conversation history could not be saved:', error.message); }
  return answer.slice(0, 4000);
}

async function transcribeAudio(msg) {
  if (!process.env.GROQ_API_KEY) throw new Error('Səsin mətnə çevrilməsi üçün GROQ_API_KEY lazımdır.');
  const media = await downloadMediaMessage(msg, 'buffer', {}, {
    logger,
    reuploadRequest: sock.updateMediaMessage
  });
  if (!media || !media.length) throw new Error('Səs faylı endirilə bilmədi.');
  if (media.length > 24 * 1024 * 1024) throw new Error('Səs faylı 24 MB limitini keçir.');
  const mime = msg.message?.audioMessage?.mimetype || 'audio/ogg';
  const ext = mime.includes('mp4') || mime.includes('m4a') ? 'm4a' :
    mime.includes('mpeg') || mime.includes('mp3') ? 'mp3' :
    mime.includes('wav') ? 'wav' : 'ogg';
  const form = new FormData();
  form.append('file', new Blob([media], { type: mime }), `whatsapp-audio.${ext}`);
  form.append('model', 'whisper-large-v3-turbo');
  form.append('response_format', 'json');
  const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    body: form
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || `Səs tanıma xətası: ${response.status}`);
  const transcript = String(data.text || '').trim();
  if (!transcript) throw new Error('Səsdən mətn tanınmadı.');
  return transcript;
}

async function makeWhatsAppVoice(text) {
  const clean = String(text || '').replace(/https?:\/\/\S+/g, 'link').slice(0, 900);
  if (!clean) throw new Error('Səs yaratmaq üçün mətn boşdur.');

  // Microsoft Edge online TTS: API key və Azure hesabı tələb etmir.
  // Dilə görə uyğun səs seçilir; naməlum dillərdə Azərbaycan səsi ehtiyat seçimdir.
  const hasArabic = /[\u0600-\u06FF]/.test(clean);
  const hasCyrillic = /[\u0400-\u04FF]/.test(clean);
  const asciiRatio = (clean.match(/[\x00-\x7F]/g) || []).length / Math.max(clean.length, 1);
  let lang = 'az-AZ';
  if (hasArabic) lang = 'ar-SA';
  else if (hasCyrillic) lang = 'ru-RU';
  else if (asciiRatio > 0.92) lang = 'en-US';

  const voices = {
    'az-AZ': voiceGender === 'female' ? 'az-AZ-BanuNeural' : 'az-AZ-BabekNeural',
    'en-US': voiceGender === 'female' ? 'en-US-AriaNeural' : 'en-US-GuyNeural',
    'ru-RU': voiceGender === 'female' ? 'ru-RU-SvetlanaNeural' : 'ru-RU-DmitryNeural',
    'ar-SA': voiceGender === 'female' ? 'ar-SA-ZariyahNeural' : 'ar-SA-HamedNeural'
  };
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-tts-'));
  const mp3Path = path.join(tempDir, 'reply.mp3');
  try {
    const tts = new EdgeTTS({
      voice: voices[lang],
      lang,
      outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
      timeout: 30000
    });
    await tts.ttsPromise(clean, mp3Path);
    const mp3 = await fs.promises.readFile(mp3Path);
    if (!mp3.length) throw new Error('TTS xidməti boş audio qaytardı.');

    const opus = await new Promise((resolve, reject) => {
      const proc = spawn(ffmpegPath, [
        '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
        '-vn', '-c:a', 'libopus', '-b:a', '32k', '-ac', '1', '-ar', '48000', '-f', 'ogg', 'pipe:1'
      ]);
      const chunks = []; let err = '';
      proc.stdout.on('data', chunk => chunks.push(chunk));
      proc.stderr.on('data', chunk => { err += chunk.toString(); });
      proc.on('error', reject);
      proc.on('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`Audio çevirmə xətası: ${err.slice(0,250)}`)));
      proc.stdin.end(mp3);
    });
    if (!opus.length) throw new Error('Audio OGG formatına çevrilmədi.');
    return { audio: opus, reason: '' };
  } catch (error) {
    throw new Error(`Səs yaratmaq alınmadı: ${error.message}`);
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  }
}

async function analyzeImageBuffers(buffers, mimeTypes, question='Bu media faylını təsvir et və istifadəçinin sualına cavab ver.') {
  if (!process.env.GROQ_API_KEY) throw new Error('Media analizi üçün GROQ_API_KEY lazımdır.');
  const content = [{ type: 'text', text: `${question}\nAzərbaycan dilində cavab ver. Yalnız görünən faktları de; qeyri-müəyyən detalları uydurma.` }];
  for (let i=0; i<Math.min(buffers.length,3); i++) {
    const mime = mimeTypes[i] || 'image/jpeg';
    content.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${buffers[i].toString('base64')}` } });
  }
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'qwen/qwen3.8-27b', messages: [{ role:'user', content }], temperature:0.2, max_tokens:650 })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || `Şəkil analizi xətası: ${response.status}`);
  const answer = data?.choices?.[0]?.message?.content?.trim();
  if (!answer) throw new Error('Vision modeli boş cavab qaytardı.');
  return answer;
}

async function analyzeIncomingMedia(msg, kind, question) {
  const media = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
  if (!media?.length) throw new Error('Media faylı endirilə bilmədi.');
  if (media.length > 18 * 1024 * 1024) throw new Error('Media faylı 18 MB limitini keçir.');
  if (kind === 'image') {
    const mime = msg.message?.imageMessage?.mimetype || 'image/jpeg';
    return analyzeImageBuffers([media], [mime], question || 'Şəkildə nə var? Yazıları da oxu, mümkün olduqda izah et.');
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-video-'));
  const videoPath = path.join(tempDir, 'input-video');
  try {
    fs.writeFileSync(videoPath, media);
    await new Promise((resolve, reject) => {
      const proc = spawn(ffmpegPath, ['-hide_banner','-loglevel','error','-i',videoPath,'-vf','fps=1/8,scale=768:-1','-frames:v','3',path.join(tempDir,'frame-%02d.jpg')]);
      let err=''; proc.stderr.on('data',d=>err+=d.toString()); proc.on('error',reject);
      proc.on('close',code=>code===0?resolve():reject(new Error(`Video kadrları çıxarıla bilmədi: ${err.slice(0,220)}`)));
    });
    const names = fs.readdirSync(tempDir).filter(n=>/^frame-\d+\.jpg$/.test(n)).sort().slice(0,3);
    if (!names.length) throw new Error('Videodan analiz üçün kadr alınmadı.');
    const frames = names.map(n=>fs.readFileSync(path.join(tempDir,n)));
    return analyzeImageBuffers(frames, frames.map(()=> 'image/jpeg'), question || 'Bu videonun əsas səhnələrini ardıcıllıqla təsvir et. Yalnız seçilmiş kadrlara əsaslan.');
  } finally { fs.rmSync(tempDir, { recursive:true, force:true }); }
}


function imageMime(buffer) {
  if (buffer?.length >= 8 && buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (buffer?.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer?.length >= 12 && buffer.toString('ascii',0,4) === 'RIFF' && buffer.toString('ascii',8,12) === 'WEBP') return 'image/webp';
  return 'image/jpeg';
}
function wantsImageGeneration(text) {
  // Normalize Azerbaijani text and avoid JS \b boundaries around non-ASCII letters.
  const value = String(text || '').normalize('NFKC').toLocaleLowerCase('az').trim();
  const logoMention = /loqo|logo|logotip|logotype|brand\s*mark|emblem|nişan|nishan/u.test(value);
  const createIntent = /hazırla|hazirla|yarat|düzəlt|duzelt|çək|cek|düzəld|duzeld|hazır et|hazir et|generate|create|make|design|draw|создай|сделай|нарисуй/u.test(value);
  const imageIntent = /şəkil|sekil|image|illustrasiya|illustration|poster|banner|dizayn/u.test(value);
  return (logoMention && (createIntent || value.length < 45)) ||
    (imageIntent && createIntent) ||
    /создай\s+логотип|сделай\s+логотип|make\s+(?:a\s+)?logo|create\s+(?:a\s+)?logo/u.test(value);
}
function wantsImageEdit(text) {
  return /(?:redakt|dəyiş|deyis|yenilə|yenile|düzəlt|duzelt|loqo|logo|rəng|reng|fon|background|remove|replace|edit|change|retouch|crop|add\s+text|yazı\s+əlavə|yazi\s+elave|убери|измени|редакт)/iu.test(String(text || ''));
}
const HORDE_API = 'https://aihorde.net/api/v2';
const HORDE_HEADERS = {
  'Content-Type': 'application/json',
  apikey: '0000000000', // AI Horde anonymous access; no user API key required.
  'Client-Agent': 'WhatsAppAI:10.3:Render'
};
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function hordeJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...HORDE_HEADERS, ...(options.headers || {}) },
    signal: AbortSignal.timeout(30000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data?.message || data?.error || data?.errors?.[0]?.message;
    throw new Error(detail || `Pulsuz şəkil xidməti xətası: ${response.status}`);
  }
  return data;
}

async function runHordeImageJob(prompt, sourceBuffer = null) {
  const body = {
    prompt: String(prompt || '').slice(0, 1800),
    params: {
      // Keep anonymous jobs inside AI Horde's no-upfront-kudos work budget.
      width: 512,
      height: 512,
      steps: 20,
      cfg_scale: 6.5,
      sampler_name: 'k_euler_a',
      n: 1,
      ...(sourceBuffer ? { denoising_strength: 0.55 } : {})
    },
    nsfw: false,
    censor_nsfw: true,
    shared: true,
    r2: true,
    replacement_filter: true,
    ...(sourceBuffer ? {
      source_image: sourceBuffer.toString('base64'),
      source_processing: 'img2img'
    } : {})
  };
  let submitted;
  try {
    submitted = await hordeJson(`${HORDE_API}/generate/async`, {
      method: 'POST', body: JSON.stringify(body)
    });
  } catch (submitError) {
    // If the public anonymous allowance tightens during heavy demand,
    // retry once with a smaller first-order-equivalent workload.
    if (!/kudos|upfront|work budget|sampler work/i.test(submitError.message || '')) throw submitError;
    const fallbackBody = {
      ...body,
      params: { ...body.params, width: 448, height: 448, steps: 15, cfg_scale: 6.5 }
    };
    console.warn('[IMAGE] Anonymous allowance fallback: retrying at 448x448 / 15 steps');
    submitted = await hordeJson(`${HORDE_API}/generate/async`, {
      method: 'POST', body: JSON.stringify(fallbackBody)
    });
  }
  if (!submitted.id) throw new Error(submitted.message || 'Şəkil növbəsinə sorğu göndərilmədi.');

  const deadline = Date.now() + 6 * 60 * 1000;
  while (Date.now() < deadline) {
    await wait(5000);
    const check = await hordeJson(`${HORDE_API}/generate/check/${encodeURIComponent(submitted.id)}`, { method: 'GET' });
    if (check.faulted) throw new Error('Şəkil yaradılması uğursuz oldu. Başqa təsvirlə yenidən yoxla.');
    if (!check.done) continue;

    const result = await hordeJson(`${HORDE_API}/generate/status/${encodeURIComponent(submitted.id)}`, { method: 'GET' });
    const generation = result.generations?.find(item => item?.img);
    if (!generation?.img) throw new Error('Şəkil xidməti hazır nəticə qaytarmadı.');
    const imageValue = generation.img;
    if (/^https?:\/\//i.test(imageValue)) {
      const imageResponse = await fetch(imageValue, { signal: AbortSignal.timeout(60000) });
      if (!imageResponse.ok) throw new Error('Hazır şəkli endirmək alınmadı.');
      return Buffer.from(await imageResponse.arrayBuffer());
    }
    return Buffer.from(String(imageValue).replace(/^data:image\/[^;]+;base64,/, ''), 'base64');
  }
  throw new Error('Pulsuz şəkil növbəsi çox uzandı. Bir neçə dəqiqə sonra yenidən cəhd et.');
}

async function generateLogoOrImage(userPrompt) {
  const prompt = `High quality professional graphic design, polished composition, crisp edges, refined lighting, excellent visual balance, detailed and clean. ${String(userPrompt || '').slice(0, 1200)}. If this is a logo, create a centered, memorable brand mark on a simple uncluttered background. Include exact wording only if the user supplied it. No mockup, no watermark. Safe, non-explicit content only.`;
  return runHordeImageJob(prompt);
}

async function editIncomingImage(msg, editPrompt) {
  const source = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
  if (!source?.length) throw new Error('Redaktə ediləcək şəkil endirilə bilmədi.');
  if (source.length > 12 * 1024 * 1024) throw new Error('Şəkil 12 MB limitini keçir.');
  const prompt = `Carefully edit this existing image according to the user's instruction: ${String(editPrompt || 'Improve the image professionally').slice(0, 1000)}. Preserve the main subject and all details not requested to change. Produce a polished, clean result. Safe, non-explicit content only.`;
  return runHordeImageJob(prompt, source);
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

  const rawContent = msg.message || {};
  const content = (typeof normalizeMessageContent === 'function' && normalizeMessageContent(rawContent)) || rawContent;
  let text = content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption;
  const isAudio = Boolean(content.audioMessage || content.pttMessage);
  const isImage = Boolean(content.imageMessage);
  const isVideo = Boolean(content.videoMessage);
  const sender = remoteJid.split('@')[0];

  if (isImage && text && wantsImageEdit(text)) {
    if (!aiEnabled) return;
    try {
      addMessage({ direction: 'in', sender, text: `🖼️ Şəkil redaktəsi: ${text}`, status: 'received' });
      await sock.sendPresenceUpdate('composing', remoteJid);
      const edited = await editIncomingImage(msg, text);
      await sock.sendMessage(remoteJid, { image: edited, mimetype: imageMime(edited), caption: 'Şəkil redaktə edildi.' });
      await sock.sendPresenceUpdate('paused', remoteJid);
      addMessage({ direction: 'out', sender, text: 'Redaktə edilmiş şəkil göndərildi.', status: 'sent' });
    } catch (editError) {
      lastError = editError.message;
      addMessage({ direction: 'system', sender, text: `Şəkil redaktə olunmadı: ${lastError}`, status: 'error' });
      try { await sock.sendMessage(remoteJid, { text: `Şəkil redaktə edilə bilmədi: ${lastError}` }); } catch {}
      try { await sock.sendPresenceUpdate('paused', remoteJid); } catch {}
    }
    return;
  } else if (isImage || isVideo) {
    try {
      const question = String(text || '').trim();
      const summary = await analyzeIncomingMedia(msg, isImage ? 'image' : 'video', question);
      text = `${isImage ? 'İstifadəçi şəkil göndərdi' : 'İstifadəçi video göndərdi'}. Media analizi: ${summary}${question ? `\nİstifadəçinin qeydi/sualı: ${question}` : ''}`;
      addMessage({ direction: 'in', sender, text: `${isImage ? '🖼️ Şəkil' : '🎞️ Video'}: ${summary}`, status: 'received' });
    } catch (mediaError) {
      lastError = mediaError.message;
      addMessage({ direction: 'system', sender, text: `Media analiz olunmadı: ${lastError}`, status: 'error' });
      return;
    }
  } else if (isAudio) {
    try {
      text = await transcribeAudio(msg);
      addMessage({ direction: 'in', sender, text: `🎤 Səsli mesaj: ${text}`, status: 'received' });
    } catch (transcriptionError) {
      lastError = transcriptionError.message;
      addMessage({ direction: 'system', sender, text: `Səs tanınmadı: ${lastError}`, status: 'error' });
      return;
    }
  } else {
    if (!text || !text.trim()) return;
    text = text.trim();
    addMessage({ direction: 'in', sender, text, status: 'received' });
  }
  if (!aiEnabled) return;

  if (!isImage && !isVideo && !isAudio && wantsImageGeneration(text)) {
    console.log(`[IMAGE] Logo/image request detected from ${sender}: ${String(text).slice(0, 180)}`);
    try {
      await sock.sendPresenceUpdate('composing', remoteJid);
      const generatedImage = await generateLogoOrImage(text);
      await sock.sendMessage(remoteJid, { image: generatedImage, mimetype: imageMime(generatedImage), caption: 'Hazırladığım dizayn budur. İstəsən, dəyişikliklərini yaz.' });
      await sock.sendPresenceUpdate('paused', remoteJid);
      addMessage({ direction: 'out', sender, text: 'Yeni loqo/şəkil yaradıldı və göndərildi.', status: 'sent' });
    } catch (imageError) {
      lastError = imageError.message;
      addMessage({ direction: 'system', sender, text: `Şəkil yaradılmadı: ${lastError}`, status: 'error' });
      try { await sock.sendMessage(remoteJid, { text: `Şəkil yaratmaq alınmadı: ${lastError}` }); } catch {}
      try { await sock.sendPresenceUpdate('paused', remoteJid); } catch {}
    }
    return;
  }

  try {
    await sock.sendPresenceUpdate('composing', remoteJid);
    const answer = await askGroq(text.trim(), sender);
    await sock.sendMessage(remoteJid, { text: answer });
    let voiceNoteSent = false;
    let voiceNoteReason = '';
    if (voiceEnabled) {
      try {
        const generated = await makeWhatsAppVoice(answer);
        if (generated.audio) {
          await sock.sendMessage(remoteJid, {
            audio: generated.audio,
            mimetype: 'audio/ogg; codecs=opus',
            ptt: true
          });
          voiceNoteSent = true;
        } else {
          voiceNoteReason = generated.reason;
        }
      } catch (voiceError) {
        voiceNoteReason = `Səsli cavab alınmadı: ${voiceError.message}`;
        console.warn(voiceNoteReason);
      }
    }
    await sock.sendPresenceUpdate('paused', remoteJid);
    addMessage({ direction: 'out', sender, text: answer + (voiceNoteSent ? ' [səsli cavab göndərildi]' : (voiceNoteReason ? ` [${voiceNoteReason}]` : '')), status: 'sent' });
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
app.post('/api/voice', authorized, (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled boolean olmalıdır.' });
  if (req.body?.gender !== undefined && !['male', 'female'].includes(req.body.gender)) {
    return res.status(400).json({ error: 'gender male və ya female olmalıdır.' });
  }
  voiceEnabled = req.body.enabled;
  if (req.body?.gender) voiceGender = req.body.gender;
  try { saveSettings(); } catch (error) { return res.status(500).json({ error: `Səs ayarlarını saxlamaq olmadı: ${error.message}` }); }
  res.json({ ok: true, voiceEnabled, voiceGender });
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
