const express = require("express");
const multer = require("multer");
const compression = require("compression");
const crypto = require("crypto");
const dns = require("dns");
const fs = require("fs");
const fsp = require("fs/promises");
const net = require("net");
const path = require("path");

const app = express();

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const META_FILE = path.join(DATA_DIR, "meta.json");
const STATS_FILE = path.join(DATA_DIR, "stats.json");
const TOKEN_FILE = path.join(DATA_DIR, ".token");
const MAX_FILE_SIZE = Number(process.env.MAX_FILE_SIZE || 500 * 1024 * 1024);
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
const MAX_FILES = Number(process.env.MAX_FILES || 0); // 0 = unlimited
const MAX_STORAGE_BYTES = Number(process.env.MAX_STORAGE_BYTES || 0); // 0 = unlimited
const UPLOAD_RATE_MAX = Number(process.env.UPLOAD_RATE_MAX || 30);
const UPLOAD_RATE_WINDOW_MS = Number(process.env.UPLOAD_RATE_WINDOW_MS || 10 * 60 * 1000);

// TTL file:
// - file < 500MB  → maks 7 hari (604800 detik)
// - file >= 500MB → maks 2 menit (120 detik)
const HARD_CAP_SECONDS = 120;
const BIG_FILE_BYTES = 500 * 1024 * 1024;
const MAX_TTL_SECONDS = Math.min(
  Math.max(Number(process.env.MAX_TTL_SECONDS || 7 * 24 * 3600) || 7 * 24 * 3600, 1),
  7 * 24 * 3600
);
const DEFAULT_TTL_SECONDS = Math.min(
  Math.max(Number(process.env.FILE_TTL_SECONDS || MAX_TTL_SECONDS) || MAX_TTL_SECONDS, 1),
  MAX_TTL_SECONDS
);

function maxTtlForSize(sizeBytes) {
  return sizeBytes >= BIG_FILE_BYTES ? Math.min(HARD_CAP_SECONDS, MAX_TTL_SECONDS) : MAX_TTL_SECONDS;
}

// AUTH_TOKEN wajib untuk list/delete/stats. Default: "anjay".
let AUTH_TOKEN = (process.env.AUTH_TOKEN || "").trim() || "anjay";
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
try { fs.writeFileSync(TOKEN_FILE, AUTH_TOKEN, { mode: 0o600 }); } catch {}
console.log(`[auth] API key: ${AUTH_TOKEN}`);

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function saveJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

const loadMeta = () => loadJson(META_FILE, {});
const saveMeta = (meta) => saveJson(META_FILE, meta);
const loadStats = () =>
  Object.assign({ totalUploads: 0, totalDownloads: 0, bandwidthBytes: 0 }, loadJson(STATS_FILE, {}));
const saveStats = (stats) => saveJson(STATS_FILE, stats);

function requireAuth(req, res, next) {
  const token = req.get("x-api-token") || req.query.token || "";
  if (!token || token !== AUTH_TOKEN) {
    return res.status(401).json({ error: "API key salah atau belum diisi" });
  }
  next();
}

// --- rate limit sederhana per IP ---
const rateBuckets = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    let bucket = rateBuckets.get(ip);
    if (!bucket || now - bucket.start >= windowMs) {
      bucket = { start: now, count: 0 };
      rateBuckets.set(ip, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      return res.status(429).json({ error: "Terlalu banyak upload, coba lagi nanti" });
    }
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, b] of rateBuckets) {
    if (now - b.start >= UPLOAD_RATE_WINDOW_MS) rateBuckets.delete(ip);
  }
}, 60 * 1000);

function sanitizeFilename(name) {
  const base = path.basename(String(name || "file")).replace(/[^\w.\-]+/g, "_");
  return base.slice(0, 120) || "file";
}

function extFrom(name) {
  const ext = path.extname(name || "").slice(1).toLowerCase();
  return ext ? `.${ext}` : "";
}

function clampTtl(seconds, sizeBytes) {
  let n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) n = DEFAULT_TTL_SECONDS;
  const cap = maxTtlForSize(sizeBytes || 0);
  return Math.min(Math.max(Math.round(n), 1), cap);
}

// kompat: terima ttlSeconds (utama) atau ttlHours (lama)
function pickTtl(body, sizeBytes) {
  if (body?.ttlSeconds != null && body.ttlSeconds !== "") return clampTtl(body.ttlSeconds, sizeBytes);
  if (body?.ttlHours != null && body.ttlHours !== "") return clampTtl(Number(body.ttlHours) * 3600, sizeBytes);
  return clampTtl(DEFAULT_TTL_SECONDS, sizeBytes);
}

function isExpired(record) {
  return !!(record.expiresAt && Date.parse(record.expiresAt) <= Date.now());
}

function reqOrigin(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  const proto = req.get("x-forwarded-proto") || req.protocol;
  return `${proto}://${req.get("host")}`;
}

function makeRecord(_req, { stored, filename, mimetype, size, ttlSeconds }) {
  const id = path.basename(stored, extFrom(stored));
  const now = Date.now();
  return {
    id,
    filename: sanitizeFilename(filename),
    stored,
    mimetype: mimetype || "application/octet-stream",
    size,
    url: "",
    createdAt: new Date(now).toISOString(),
    ttlSeconds,
    expiresAt: new Date(now + ttlSeconds * 1000).toISOString(),
    downloads: 0,
  };
}

function usageBytes(meta) {
  return Object.values(meta).reduce((sum, f) => sum + (f.size || 0), 0);
}

async function sweepExpired() {
  const meta = loadMeta();
  let changed = false;
  for (const [id, rec] of Object.entries(meta)) {
    if (rec.expiresAt && Date.parse(rec.expiresAt) <= Date.now()) {
      try { await fsp.unlink(path.join(UPLOAD_DIR, rec.stored)); } catch {}
      delete meta[id];
      changed = true;
      console.log(`expired: ${id} (${rec.filename})`);
    }
  }
  if (changed) saveMeta(meta);
}
setInterval(sweepExpired, 5 * 60 * 1000);
sweepExpired();

// --- SSRF guard untuk upload-via-URL ---
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const p = ip.split(".").map(Number);
    if (p[0] === 10) return true;
    if (p[0] === 127) return true;
    if (p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] >= 224) return true;
    return false;
  }
  const v = ip.toLowerCase();
  if (v === "::1" || v === "::") return true;
  if (v.startsWith("fc") || v.startsWith("fd")) return true;
  if (v.startsWith("fe80")) return true;
  return false;
}

async function assertSafeUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("URL tidak valid");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Hanya http/https yang diizinkan");
  }
  const hostname = parsed.hostname;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new Error("URL tujuan tidak diizinkan");
  }
  let addrs;
  try {
    addrs = await dns.promises.lookup(hostname, { all: true });
  } catch {
    throw new Error("Gagal resolve hostname");
  }
  if (!addrs.length) throw new Error("Hostname tidak ditemukan");
  for (const a of addrs) {
    if (isPrivateIp(a.address)) throw new Error("URL tujuan tidak diizinkan");
  }
  return parsed;
}

async function downloadToTemp(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { "user-agent": "FruatreCdn/1.0" },
    });
    if (!res.ok) throw new Error(`Download gagal (HTTP ${res.status})`);
    const len = Number(res.headers.get("content-length") || 0);
    if (len && len > MAX_FILE_SIZE) throw new Error("File remote melebihi batas ukuran");
    const id = crypto.randomBytes(8).toString("hex");
    const tmp = path.join(UPLOAD_DIR, `${id}.part`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_FILE_SIZE) throw new Error("File remote melebihi batas ukuran");
    await fsp.writeFile(tmp, buf);
    const ctype = (res.headers.get("content-type") || "application/octet-stream").split(";")[0].trim();
    const cd = res.headers.get("content-disposition") || "";
    const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    const plain = /filename="?([^";]+)"?/i.exec(cd);
    let remoteName = "";
    try { remoteName = decodeURIComponent(star?.[1] || plain?.[1] || ""); } catch { remoteName = ""; }
    return { tmp, id, size: buf.length, mimetype: ctype, remoteName, finalUrl: url };
  } finally {
    clearTimeout(timer);
  }
}

// --- middleware ---
app.disable("x-powered-by");
app.use(compression());
app.use(express.json({ limit: "64kb" }));
app.set("trust proxy", true);

// --- API publik ringan ---
app.get("/healthz", (_req, res) => {
  res.json({
    ok: true,
    service: "fruatre-cdn",
    uptime: Math.round(process.uptime()),
    maxFileSize: MAX_FILE_SIZE,
    defaultTtlSeconds: DEFAULT_TTL_SECONDS,
    maxTtlSeconds: MAX_TTL_SECONDS,
    bigFileTtlSeconds: HARD_CAP_SECONDS,
    bigFileBytes: BIG_FILE_BYTES,
  });
});

app.get("/api/docs", (_req, res) => {
  res.json({
    name: "FruatreCdn",
    version: "1.0.0",
    auth: "Header x-api-token: <API key> — wajib untuk list/stats/delete",
    endpoints: [
      { method: "POST", path: "/api/upload", body: "multipart: file, ttlSeconds? (1–120), name?", auth: false, desc: "Upload file" },
      { method: "POST", path: "/api/fetch", body: "json: url, ttlSeconds?, name?", auth: false, desc: "Upload dari URL remote" },
      { method: "GET", path: "/f/:id/:filename?", auth: false, desc: "Serve/unduh file" },
      { method: "GET", path: "/api/files", auth: true, desc: "Daftar file" },
      { method: "GET", path: "/api/files/:id", auth: true, desc: "Info satu file" },
      { method: "DELETE", path: "/api/files/:id", auth: true, desc: "Hapus file" },
      { method: "GET", path: "/api/stats", auth: true, desc: "Statistik penyimpanan" },
      { method: "GET", path: "/healthz", auth: false, desc: "Health check" },
      { method: "GET", path: "/api/docs", auth: false, desc: "Dokumentasi API ini" },
    ],
    limits: {
      maxFileSize: MAX_FILE_SIZE,
      maxTtlSeconds: MAX_TTL_SECONDS,
      defaultTtlSeconds: DEFAULT_TTL_SECONDS,
      note: "File >= 500MB hanya bertahan maksimal 2 menit; di bawah 500MB maksimal 7 hari",
      maxFiles: MAX_FILES || null,
      maxStorageBytes: MAX_STORAGE_BYTES || null,
      uploadRate: `${UPLOAD_RATE_MAX} / ${Math.round(UPLOAD_RATE_WINDOW_MS / 60000)} menit / IP`,
    },
  });
});

// --- upload ---
const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (_req, file, cb) => {
    const id = crypto.randomBytes(8).toString("hex");
    cb(null, id + extFrom(sanitizeFilename(file.originalname)));
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE },
});

async function finalizeUpload(opts, res, { stored, filename, mimetype, size }) {
  const { origin, ttlSeconds, name: customName } = opts;
  const meta = loadMeta();
  const live = Object.values(meta).filter((f) => !isExpired(f));
  if (MAX_FILES > 0 && live.length >= MAX_FILES) {
    try { await fsp.unlink(path.join(UPLOAD_DIR, stored)); } catch {}
    return res.status(400).json({ error: `Jumlah file maksimal ${MAX_FILES}` });
  }
  if (MAX_STORAGE_BYTES > 0 && usageBytes(live) + size > MAX_STORAGE_BYTES) {
    try { await fsp.unlink(path.join(UPLOAD_DIR, stored)); } catch {}
    return res.status(400).json({ error: "Quota penyimpanan penuh" });
  }

  const ttlSec = clampTtl(ttlSeconds, size);
  const finalName = customName ? sanitizeFilename(customName) : sanitizeFilename(filename);
  const record = makeRecord(null, {
    stored,
    filename: extFrom(finalName) ? finalName : finalName + extFrom(filename),
    mimetype,
    size,
    ttlSeconds: ttlSec,
  });
  record.url = `${origin}/f/${record.id}/${encodeURIComponent(record.filename)}`;
  meta[record.id] = record;
  saveMeta(meta);

  const stats = loadStats();
  stats.totalUploads += 1;
  saveStats(stats);

  res.status(201).json(record);
}

app.post("/api/upload", rateLimit(UPLOAD_RATE_MAX, UPLOAD_RATE_WINDOW_MS), (req, res) => {
  upload.single("file")(req, res, async (err) => {
    if (err) {
      const msg = err.code === "LIMIT_FILE_SIZE"
        ? `File melebihi batas ${(MAX_FILE_SIZE / (1024 * 1024)).toFixed(0)} MB`
        : err.message || "Gagal mengunggah file";
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: "Tidak ada file" });
    try {
      await finalizeUpload(
        { origin: reqOrigin(req), ttlSeconds: pickTtl(req.body, req.file?.size), name: req.body?.name },
        res,
        {
          stored: req.file.filename,
          filename: req.file.originalname,
          mimetype: req.file.mimetype,
          size: req.file.size,
        }
      );
    } catch (e) {
      res.status(500).json({ error: e.message || "Gagal menyimpan file" });
    }
  });
});

app.post("/api/fetch", rateLimit(UPLOAD_RATE_MAX, UPLOAD_RATE_WINDOW_MS), async (req, res) => {
  try {
    const { url, ttlSeconds, name } = req.body || {};
    if (!url) return res.status(400).json({ error: "Field url wajib diisi" });
    await assertSafeUrl(String(url));
    const got = await downloadToTemp(String(url));
    const base = name
      ? sanitizeFilename(name)
      : sanitizeFilename(got.remoteName || path.basename(new URL(url).pathname) || `file${extFrom(got.remoteName)}`);
    const finalStored = `${got.id}${extFrom(base) || ".bin"}`;
    await fsp.rename(got.tmp, path.join(UPLOAD_DIR, finalStored));
    await finalizeUpload(
      { origin: reqOrigin(req), ttlSeconds: pickTtl({ ttlSeconds, ttlHours: req.body?.ttlHours }, got.size), name: base },
      res,
      {
        stored: finalStored,
        filename: base,
        mimetype: got.mimetype,
        size: got.size,
      }
    );
  } catch (e) {
    res.status(400).json({ error: e.message || "Gagal mengambil URL" });
  }
});

// --- file management (auth wajib) ---
app.get("/api/files", requireAuth, (_req, res) => {
  const meta = loadMeta();
  const list = Object.values(meta)
    .filter((f) => !isExpired(f))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  res.json({
    files: list,
    count: list.length,
    defaultTtlSeconds: DEFAULT_TTL_SECONDS,
    maxTtlSeconds: MAX_TTL_SECONDS,
  });
});

app.get("/api/files/:id", requireAuth, (req, res) => {
  const record = loadMeta()[req.params.id];
  if (!record || isExpired(record)) return res.status(404).json({ error: "File tidak ditemukan" });
  res.json(record);
});

app.delete("/api/files/:id", requireAuth, async (req, res) => {
  const meta = loadMeta();
  const record = meta[req.params.id];
  if (!record) return res.status(404).json({ error: "File tidak ditemukan" });
  try { await fsp.unlink(path.join(UPLOAD_DIR, record.stored)); } catch {}
  delete meta[record.id];
  saveMeta(meta);
  res.json({ ok: true });
});

app.get("/api/stats", requireAuth, (_req, res) => {
  const meta = loadMeta();
  const live = Object.values(meta).filter((f) => !isExpired(f));
  const stats = loadStats();
  res.json({
    files: live.length,
    storageBytes: usageBytes(live),
    totalUploads: stats.totalUploads,
    totalDownloads: stats.totalDownloads,
    bandwidthBytes: stats.bandwidthBytes,
    maxFileSize: MAX_FILE_SIZE,
    maxFiles: MAX_FILES || null,
    maxStorageBytes: MAX_STORAGE_BYTES || null,
    defaultTtlSeconds: DEFAULT_TTL_SECONDS,
    maxTtlSeconds: MAX_TTL_SECONDS,
  });
});

// --- serve file (publik) ---
async function serveFile(req, res) {
  const meta = loadMeta();
  const record = meta[req.params.id];
  if (!record) return res.status(404).send("Not found");
  if (isExpired(record)) {
    try { await fsp.unlink(path.join(UPLOAD_DIR, record.stored)); } catch {}
    delete meta[record.id];
    saveMeta(meta);
    return res.status(410).send("File sudah kedaluwarsa");
  }

  const filePath = path.join(UPLOAD_DIR, record.stored);
  try {
    await fsp.access(filePath, fs.constants.R_OK);
  } catch {
    return res.status(404).send("Not found");
  }

  const remainingSec = Math.max(0, Math.floor((Date.parse(record.expiresAt) - Date.now()) / 1000));

  // hitung bandwidth + unduhan hanya untuk request awal (bukan lanjutan range)
  const rangeHdr = req.headers.range || "";
  if (!rangeHdr || /^bytes=0-/.test(rangeHdr)) {
    const stats = loadStats();
    stats.totalDownloads += 1;
    stats.bandwidthBytes += record.size;
    saveStats(stats);
    meta[record.id].downloads = (meta[record.id].downloads || 0) + 1;
    saveMeta(meta);
  }

  res.setHeader("Content-Type", record.mimetype || "application/octet-stream");
  res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(record.filename)}"`);
  res.setHeader("Cache-Control", `public, max-age=${Math.min(remainingSec, 31536000)}`);
  res.setHeader("Expires", new Date(Date.now() + remainingSec * 1000).toUTCString());
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Accept-Ranges", "bytes");
  res.sendFile(filePath);
}

app.get("/f/:id/:filename", serveFile);
app.get("/f/:id", serveFile);

// panel admin — tidak di-link dari mana pun; akses langsung /admin
app.get("/admin", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.sendFile(path.join(__dirname, "public", "admin.html"));
});

app.use(express.static(path.join(__dirname, "public"), { index: "index.html", maxAge: 0, etag: true, lastModified: true }));

app.use((err, _req, res, _next) => {
  res.status(500).json({ error: err.message || "Internal server error" });
});

app.listen(PORT, HOST, () => {
  console.log(`FruatreCdn jalan di http://localhost:${PORT}`);
});
