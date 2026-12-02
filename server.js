import "dotenv/config";
import express from "express";
import session from "express-session";
import SQLiteStoreFactory from "connect-sqlite3";
import Database from "better-sqlite3";
import helmet from "helmet";
import multer from "multer";
import rateLimit from "express-rate-limit";
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_DIR || path.join(__dirname, "data");
const uploadDir = path.join(dataDir, "uploads");
fs.mkdirSync(uploadDir, { recursive: true });
const db = new Database(path.join(dataDir, "varodix.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS posts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, section TEXT NOT NULL,
 title TEXT NOT NULL, body TEXT DEFAULT '', file_name TEXT,
 original_name TEXT, mime_type TEXT, created_at TEXT NOT NULL,
 author TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS comments (
 id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL,
 author TEXT NOT NULL, kind TEXT NOT NULL, body TEXT DEFAULT '',
 file_name TEXT, original_name TEXT, mime_type TEXT,
 created_at TEXT NOT NULL,
 FOREIGN KEY(post_id) REFERENCES posts(id) ON DELETE CASCADE
);
`);
const app = express();
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

const sessionSecret = process.env.SESSION_SECRET;
const required = ["ADMIN_USERNAME","ADMIN_PASSWORD","USER_USERNAME","USER_PASSWORD"];
if (!sessionSecret || sessionSecret.length < 32 || required.some(k => !process.env[k])) {
  console.error("Missing configuration. Set SESSION_SECRET (32+ chars) and all four login environment variables.");
  process.exit(1);
}
const SQLiteStore = SQLiteStoreFactory(session);
app.use(session({
  store: new SQLiteStore({ db: "sessions.sqlite", dir: dataDir }),
  secret: sessionSecret, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, secure: process.env.COOKIE_SECURE === "true", sameSite: "strict", maxAge: 8 * 60 * 60 * 1000 }
}));
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false });
const maxBytes = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 100)) * 1024 * 1024;
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname).slice(0, 10))
});
const upload = multer({
  storage, limits: { fileSize: maxBytes, files: 1 },
  fileFilter: (_req, file, cb) => {
    const allowed = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|ogg|webm|wav)|application\/pdf)$/;
    cb(null, allowed.test(file.mimetype));
  }
});
const now = () => new Date().toISOString();
const isAdmin = req => req.session.role === "admin";
const requireAuth = (req,res,next) => req.session.role ? next() : res.status(401).json({error:"Giriş tələb olunur."});
const requireAdmin = (req,res,next) => isAdmin(req) ? next() : res.status(403).json({error:"Bu əməliyyat yalnız admin üçündür."});
const safeFile = name => typeof name === "string" && path.basename(name) === name;
const publicPost = p => ({...p, fileUrl:p.file_name ? `/media/${encodeURIComponent(p.file_name)}` : null});
const publicComment = c => ({...c, fileUrl:c.file_name ? `/media/${encodeURIComponent(c.file_name)}` : null});

app.get("/api/health", (_req,res) => res.json({ok:true, service:"VaroDix"}));
app.post("/api/login", loginLimiter, (req,res) => {
  const { username, password } = req.body || {};
  if (typeof username !== "string" || typeof password !== "string") return res.status(400).json({error:"İstifadəçi adı və şifrə daxil edin."});
  let role = null;
  if (username === process.env.ADMIN_USERNAME && password === process.env.ADMIN_PASSWORD) role = "admin";
  else if (username === process.env.USER_USERNAME && password === process.env.USER_PASSWORD) role = "user";
  if (!role) return res.status(401).json({error:"İstifadəçi adı və ya şifrə yanlışdır."});
  req.session.regenerate(err => {
    if (err) return res.status(500).json({error:"Sessiya yaradıla bilmədi."});
    req.session.role = role;
    req.session.username = username;
    res.json({ok:true, role, username});
  });
});
app.post("/api/logout", requireAuth, (req,res) => req.session.destroy(() => res.json({ok:true})));
app.get("/api/me", (req,res) => res.json({authenticated:!!req.session.role, role:req.session.role || null, username:req.session.username || null}));

app.get("/api/posts", requireAuth, (req,res) => {
  const posts = db.prepare("SELECT * FROM posts ORDER BY id DESC").all().map(p => {
    const comments = db.prepare("SELECT * FROM comments WHERE post_id=? ORDER BY id ASC").all(p.id).map(publicComment);
    return {...publicPost(p), comments};
  });
  res.json(posts);
});
app.post("/api/posts", requireAuth, requireAdmin, upload.single("file"), (req,res) => {
  const section = ["info","photos","videos"].includes(req.body.section) ? req.body.section : null;
  const title = String(req.body.title || "").trim().slice(0,160);
  const body = String(req.body.body || "").trim().slice(0,10000);
  if (!section || !title) return res.status(400).json({error:"Bölmə və başlıq tələb olunur."});
  if (req.file && section === "photos" && !req.file.mimetype.startsWith("image/")) return res.status(400).json({error:"Foto bölməsinə yalnız şəkil yükləyin."});
  if (req.file && section === "videos" && !req.file.mimetype.startsWith("video/")) return res.status(400).json({error:"Video bölməsinə yalnız video yükləyin."});
  const r = db.prepare("INSERT INTO posts(section,title,body,file_name,original_name,mime_type,created_at,author) VALUES(?,?,?,?,?,?,?,?)")
    .run(section,title,body,req.file?.filename || null,req.file?.originalname || null,req.file?.mimetype || null,now(),req.session.username);
  res.json({ok:true,id:r.lastInsertRowid});
});
app.delete("/api/posts/:id", requireAuth, requireAdmin, (req,res) => {
  const p = db.prepare("SELECT file_name FROM posts WHERE id=?").get(Number(req.params.id));
  if (!p) return res.status(404).json({error:"Paylaşım tapılmadı."});
  const comments = db.prepare("SELECT file_name FROM comments WHERE post_id=?").all(Number(req.params.id));
  for (const f of [p.file_name, ...comments.map(x=>x.file_name)]) if (f) fs.rmSync(path.join(uploadDir,f),{force:true});
  db.prepare("DELETE FROM posts WHERE id=?").run(Number(req.params.id));
  res.json({ok:true});
});
app.post("/api/posts/:id/comments", requireAuth, upload.single("file"), (req,res) => {
  const id = Number(req.params.id);
  if (!db.prepare("SELECT id FROM posts WHERE id=?").get(id)) return res.status(404).json({error:"Paylaşım tapılmadı."});
  const kind = ["text","voice","photo"].includes(req.body.kind) ? req.body.kind : "text";
  const body = String(req.body.body || "").trim().slice(0,4000);
  if (kind === "text" && !body) return res.status(400).json({error:"Şərh boş ola bilməz."});
  if (kind === "voice" && (!req.file || !req.file.mimetype.startsWith("audio/"))) return res.status(400).json({error:"Səs faylı tələb olunur."});
  if (kind === "photo" && (!req.file || !req.file.mimetype.startsWith("image/"))) return res.status(400).json({error:"Şəkil faylı tələb olunur."});
  const r = db.prepare("INSERT INTO comments(post_id,author,kind,body,file_name,original_name,mime_type,created_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(id,req.session.username,kind,body,req.file?.filename || null,req.file?.originalname || null,req.file?.mimetype || null,now());
  res.json({ok:true,id:r.lastInsertRowid});
});
// Files are never exposed as a static directory. Every request requires a valid session.
app.get("/media/:name", requireAuth, (req,res) => {
  const name = req.params.name;
  if (!safeFile(name)) return res.sendStatus(400);
  const exists = db.prepare("SELECT mime_type,original_name FROM posts WHERE file_name=? UNION ALL SELECT mime_type,original_name FROM comments WHERE file_name=? LIMIT 1").get(name,name);
  if (!exists) return res.sendStatus(404);
  const filePath = path.join(uploadDir,name);
  if (!fs.existsSync(filePath)) return res.sendStatus(404);
  res.setHeader("Cache-Control","private, no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Content-Disposition", `inline; filename="${String(exists.original_name || "media").replace(/["\\\r\n]/g,"_")}"`);
  res.type(exists.mime_type || "application/octet-stream");
  res.sendFile(filePath);
});
app.use(express.static(path.join(__dirname,"public"), { index:"index.html", etag:false, maxAge:0 }));
app.use((err,req,res,next) => {
  console.error(err);
  if (err instanceof multer.MulterError) return res.status(400).json({error:"Fayl yüklənmədi: ölçü limiti və ya format."});
  res.status(500).json({error:"Server xətası."});
});
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`VaroDix running on ${port}`));
