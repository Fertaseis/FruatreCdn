const express = require("express");
const multer = require("multer");
const compression = require("compression");
const crypto = require("crypto");
const dns = require("dns");
const fs = require("fs");
const fsp = require("fs/promises");
const net = require("net");
const os = require("os");
const path = require("path");

const app = express();

function resolveBlobToken() {
  const direct = (process.env.BLOB_READ_WRITE_TOKEN || "").trim().replace(/^["']|["']$/g, "");
  if (direct) return direct;
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.toUpperCase().endsWith("_READ_WRITE_TOKEN")) continue;
    const val = String(v || "").trim().replace(/^["']|["']$/g, "");
    if (val.startsWith("vercel_blob_rw_")) return val;
  }
  return "";
}

const IS_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.NOW_REGION);
const BLOB_TOKEN = resolveBlobToken();
const HAS_BLOB = Boolean(BLOB_TOKEN);

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const DATA_DIR =
  process.env.DATA_DIR || (IS_VERCEL ? path.join(os.tmpdir(), "fruatre-cdn") : path.join(__dirname, "data"));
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
// - file < 500MB  -> maks 7 hari (604800 detik)
// - file >= 500MB -> maks 2 menit (120 detik)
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

const BLOB_PREFIX = "fruatre-cdn";
const BLOB_META_PREFIX = `${BLOB_PREFIX}/meta/`;
const BLOB_UPLOAD_PREFIX = `${BLOB_PREFIX}/uploads/`;
const BLOB_STATS_PATH = `${BLOB_PREFIX}/stats.json`;

let blobClient = null;
let blobClientHelpers = null;
function getBlob() {
  if (!blobClient) blobClient = require("@vercel/blob");
  return blobClient;
}
function getBlobClientHelpers() {
  if (!blobClientHelpers) blobClientHelpers = require("@vercel/blob/client");
  return blobClientHelpers;
}

function ensureDataDirs() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

function maxTtlForSize(sizeBytes) {
  return sizeBytes >= BIG_FILE_BYTES ? Math.min(HARD_CAP_SECONDS, MAX_TTL_SECONDS) : MAX_TTL_SECONDS;
}

// AUTH_TOKEN wajib untuk list/delete/stats. Default: "anjay".
let AUTH_TOKEN = (process.env.AUTH_TOKEN || "").trim() || "anjay";
ensureDataDirs();
try {
  fs.writeFileSync(TOKEN_FILE, AUTH_TOKEN, { mode: 0o600 });
} catch {}
console.log(`[auth] API key: ${AUTH_TOKEN}`);
console.log(`[storage] mode=${HAS_BLOB ? "vercel-blob" : IS_VERCEL ? "tmp" : "disk"} dir=${DATA_DIR}`);

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function saveJson(file, data) {
  ensureDataDirs();
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

async function listAllBlobs(prefix) {
  const { list } = getBlob();
  const blobs = [];
  let cursor;
  do {
    const res = await list({ token: BLOB_TOKEN, prefix, cursor, limit: 1000 });
    blobs.push(...res.blobs);
    cursor = res.hasMore ? res.cursor : undefined;
  } while (cursor);
  return blobs;
}

async function fetchJsonNoCache(url, fallback) {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return fallback;
    return await res.json();
  } catch {
    return fallback;
  }
}

async function readMeta() {
  if (!HAS_BLOB) return loadJson(META_FILE, {});
  const blobs = await listAllBlobs(BLOB_META_PREFIX);
  const entries = await Promise.all(
    blobs.map(async (b) => {
      const rec = await fetchJsonNoCache(b.url, null);
      return rec && rec.id ? [rec.id, rec] : null;
    })
  );
  const meta = {};
  for (const item of entries) {
    if (item) meta[item[0]] = item[1];
  }
  return meta;
}

async function getMetaRecord(id) {
  if (!HAS_BLOB) return loadJson(META_FILE, {})[id] || null;
  const { list } = getBlob();
  const pathname = `${BLOB_META_PREFIX}${id}.json`;
  const res = await list({ token: BLOB_TOKEN, prefix: pathname, limit: 1 });
  const match = res.blobs.find((b) => b.pathname === pathname);
  if (!match) return null;
  return await fetchJsonNoCache(match.url, null);
}

async function writeMetaRecord(record) {
  if (!HAS_BLOB) {
    const meta = loadJson(META_FILE, {});
    meta[record.id] = record;
    saveJson(META_FILE, meta);
    return record;
  }
  const { put } = getBlob();
  const uploaded = await put(`${BLOB_META_PREFIX}${record.id}.json`, JSON.stringify(record), {
    token: BLOB_TOKEN,
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
  });
  record.metaUrl = uploaded.url;
  return record;
}

async function deleteStoredRecord(record) {
  if (!record) return;
  if (!HAS_BLOB) {
    try {
      await fsp.unlink(path.join(UPLOAD_DIR, record.stored));
    } catch {}
    const meta = loadJson(META_FILE, {});
    delete meta[record.id];
    saveJson(META_FILE, meta);
    return;
  }
  const { del } = getBlob();
  const urls = [record.blobUrl, record.metaUrl].filter(Boolean);
  if (urls.length) {
    try {
      await del(urls, { token: BLOB_TOKEN });
    } catch {}
  }
}

async function readStats() {
  const defaults = { totalUploads: 0, totalDownloads: 0, bandwidthBytes: 0 };
  if (!HAS_BLOB) return Object.assign(defaults, loadJson(STATS_FILE, {}));
  const { list } = getBlob();
  const res = await list({ token: BLOB_TOKEN, prefix: BLOB_STATS_PATH, limit: 1 });
  const match = res.blobs.find((b) => b.pathname === BLOB_STATS_PATH);
  if (!match) return defaults;
  return Object.assign(defaults, await fetchJsonNoCache(match.url, {}));
}

async function updateStats(mutator) {
  const stats = await readStats();
  mutator(stats);
  if (!HAS_BLOB) {
    saveJson(STATS_FILE, stats);
    return stats;
  }
  const { put } = getBlob();
  await put(BLOB_STATS_PATH, JSON.stringify(stats), {
    token: BLOB_TOKEN,
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
  });
  return stats;
}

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

let lastSweepAt = 0;
async function sweepExpired() {
  lastSweepAt = Date.now();
  const meta = await readMeta();
  for (const [id, rec] of Object.entries(meta)) {
    if (rec.expiresAt && Date.parse(rec.expiresAt) <= Date.now()) {
      await deleteStoredRecord(rec);
      console.log(`expired: ${id} (${rec.filename})`);
    }
  }
}

async function maybeSweep() {
  if (Date.now() - lastSweepAt < 60 * 1000) return;
  try {
    await sweepExpired();
  } catch {}
}

if (!IS_VERCEL) {
  setInterval(() => {
    const now = Date.now();
    for (const [ip, b] of rateBuckets) {
      if (now - b.start >= UPLOAD_RATE_WINDOW_MS) rateBuckets.delete(ip);
    }
  }, 60 * 1000).unref();

  setInterval(() => {
    sweepExpired().catch(() => {});
  }, 5 * 60 * 1000).unref();
  sweepExpired().catch(() => {});
}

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
  ensureDataDirs();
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
    try {
      remoteName = decodeURIComponent(star?.[1] || plain?.[1] || "");
    } catch {
      remoteName = "";
    }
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
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ok: true,
    service: "fruatre-cdn",
    uptime: Math.round(process.uptime()),
    storage: HAS_BLOB ? "vercel-blob" : IS_VERCEL ? "tmp" : "disk",
    directBlobUpload: HAS_BLOB,
    vercel: IS_VERCEL,
    vercelEnv: process.env.VERCEL_ENV || null,
    blobEnvKeys: Object.keys(process.env).filter((k) => k.toUpperCase().includes("BLOB")),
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
  destination: (_req, _file, cb) => {
    try {
      ensureDataDirs();
      cb(null, UPLOAD_DIR);
    } catch (err) {
      cb(err);
    }
  },
  filename: (_req, file, cb) => {
    const id = crypto.randomBytes(8).toString("hex");
    cb(null, id + extFrom(sanitizeFilename(file.originalname)));
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE },
});

async function finalizeUpload(opts, res, { stored, filename, mimetype, size, localPath }) {
  const { origin, ttlSeconds, name: customName } = opts;
  const diskPath = localPath || path.join(UPLOAD_DIR, stored);

  if (MAX_FILES > 0 || MAX_STORAGE_BYTES > 0) {
    const meta = await readMeta();
    const live = Object.values(meta).filter((f) => !isExpired(f));
    if (MAX_FILES > 0 && live.length >= MAX_FILES) {
      try {
        await fsp.unlink(diskPath);
      } catch {}
      return res.status(400).json({ error: `Jumlah file maksimal ${MAX_FILES}` });
    }
    if (MAX_STORAGE_BYTES > 0 && usageBytes(live) + size > MAX_STORAGE_BYTES) {
      try {
        await fsp.unlink(diskPath);
      } catch {}
      return res.status(400).json({ error: "Quota penyimpanan penuh" });
    }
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

  if (HAS_BLOB) {
    const { put } = getBlob();
    const buf = await fsp.readFile(diskPath);
    try {
      await fsp.unlink(diskPath);
    } catch {}
    const uploaded = await put(`${BLOB_UPLOAD_PREFIX}${stored}`, buf, {
      token: BLOB_TOKEN,
      access: "public",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: record.mimetype,
      cacheControlMaxAge: Math.max(60, Math.min(ttlSec, 31536000)),
    });
    record.blobUrl = uploaded.url;
  }

  await writeMetaRecord(record);
  await updateStats((stats) => {
    stats.totalUploads += 1;
  });

  res.status(201).json(record);
}

app.post("/api/blob/token", rateLimit(UPLOAD_RATE_MAX, UPLOAD_RATE_WINDOW_MS), async (req, res) => {
  if (!HAS_BLOB) {
    return res.status(400).json({ error: "Vercel Blob belum aktif (set BLOB_READ_WRITE_TOKEN)" });
  }
  try {
    const { filename, size, contentType, ttlSeconds, name } = req.body || {};
    const fileSize = Number(size);
    if (!filename || !Number.isFinite(fileSize) || fileSize < 0) {
      return res.status(400).json({ error: "Metadata file tidak valid" });
    }
    if (fileSize > MAX_FILE_SIZE) {
      return res.status(400).json({
        error: `File melebihi batas ${(MAX_FILE_SIZE / (1024 * 1024)).toFixed(0)} MB`,
      });
    }

    if (MAX_FILES > 0 || MAX_STORAGE_BYTES > 0) {
      const meta = await readMeta();
      const live = Object.values(meta).filter((f) => !isExpired(f));
      if (MAX_FILES > 0 && live.length >= MAX_FILES) {
        return res.status(400).json({ error: `Jumlah file maksimal ${MAX_FILES}` });
      }
      if (MAX_STORAGE_BYTES > 0 && usageBytes(live) + fileSize > MAX_STORAGE_BYTES) {
        return res.status(400).json({ error: "Quota penyimpanan penuh" });
      }
    }

    const id = crypto.randomBytes(8).toString("hex");
    const origName = sanitizeFilename(filename);
    const customBase = name ? sanitizeFilename(name) : origName;
    const finalFilename = extFrom(customBase) ? customBase : customBase + extFrom(origName);
    const stored = id + extFrom(finalFilename);
    const pathname = `${BLOB_UPLOAD_PREFIX}${stored}`;
    const ttlSec = clampTtl(ttlSeconds, fileSize);
    const mimetype = String(contentType || "application/octet-stream").split(";")[0].trim() || "application/octet-stream";

    const { generateClientTokenFromReadWriteToken } = getBlobClientHelpers();
    const clientToken = await generateClientTokenFromReadWriteToken({
      token: BLOB_TOKEN,
      pathname,
      maximumSizeInBytes: MAX_FILE_SIZE,
      addRandomSuffix: false,
      allowOverwrite: true,
      cacheControlMaxAge: Math.max(60, Math.min(ttlSec, 31536000)),
      validUntil: Date.now() + 30 * 60 * 1000,
    });

    res.json({
      clientToken,
      id,
      stored,
      pathname,
      filename: finalFilename,
      mimetype,
      size: fileSize,
      ttlSeconds: ttlSec,
    });
  } catch (e) {
    res.status(500).json({ error: e.message || "Gagal membuat token upload" });
  }
});

app.post("/api/blob/complete", async (req, res) => {
  if (!HAS_BLOB) {
    return res.status(400).json({ error: "Vercel Blob belum aktif (set BLOB_READ_WRITE_TOKEN)" });
  }
  try {
    const { id, stored, filename, ttlSeconds, blobUrl } = req.body || {};
    if (!/^[a-f0-9]{16}$/.test(String(id || "")) || !String(stored || "").startsWith(String(id)) || !blobUrl) {
      return res.status(400).json({ error: "Payload penyelesaian upload tidak valid" });
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(String(blobUrl));
    } catch {
      return res.status(400).json({ error: "URL blob tidak valid" });
    }
    if (parsedUrl.protocol !== "https:") {
      return res.status(400).json({ error: "URL blob tidak valid" });
    }

    const { head } = getBlob();
    const info = await head(parsedUrl.toString(), { token: BLOB_TOKEN });
    if (info.pathname !== `${BLOB_UPLOAD_PREFIX}${stored}`) {
      return res.status(400).json({ error: "Pathname blob tidak sesuai" });
    }
    if (info.size > MAX_FILE_SIZE) {
      return res.status(400).json({
        error: `File melebihi batas ${(MAX_FILE_SIZE / (1024 * 1024)).toFixed(0)} MB`,
      });
    }

    const ttlSec = clampTtl(ttlSeconds, info.size);
    const record = makeRecord(null, {
      stored,
      filename: sanitizeFilename(filename || stored),
      mimetype: info.contentType || "application/octet-stream",
      size: info.size,
      ttlSeconds: ttlSec,
    });
    record.id = id;
    record.blobUrl = info.url;
    record.url = `${reqOrigin(req)}/f/${record.id}/${encodeURIComponent(record.filename)}`;

    await writeMetaRecord(record);
    await updateStats((stats) => {
      stats.totalUploads += 1;
    });

    res.status(201).json(record);
  } catch (e) {
    res.status(500).json({ error: e.message || "Gagal menyelesaikan upload" });
  }
});

app.post("/api/upload", rateLimit(UPLOAD_RATE_MAX, UPLOAD_RATE_WINDOW_MS), (req, res) => {
  upload.single("file")(req, res, async (err) => {
    if (err) {
      const msg =
        err.code === "LIMIT_FILE_SIZE"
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
          localPath: req.file.path,
        }
      );
    } catch (e) {
      try {
        await fsp.unlink(req.file.path);
      } catch {}
      res.status(500).json({ error: e.message || "Gagal menyimpan file" });
    }
  });
});

app.post("/api/fetch", rateLimit(UPLOAD_RATE_MAX, UPLOAD_RATE_WINDOW_MS), async (req, res) => {
  let got = null;
  try {
    const { url, ttlSeconds, name } = req.body || {};
    if (!url) return res.status(400).json({ error: "Field url wajib diisi" });
    await assertSafeUrl(String(url));
    got = await downloadToTemp(String(url));
    const base = name
      ? sanitizeFilename(name)
      : sanitizeFilename(got.remoteName || path.basename(new URL(url).pathname) || `file${extFrom(got.remoteName)}`);
    const finalStored = `${got.id}${extFrom(base) || ".bin"}`;
    const finalPath = path.join(UPLOAD_DIR, finalStored);
    await fsp.rename(got.tmp, finalPath);
    got.tmp = finalPath;
    await finalizeUpload(
      { origin: reqOrigin(req), ttlSeconds: pickTtl({ ttlSeconds, ttlHours: req.body?.ttlHours }, got.size), name: base },
      res,
      {
        stored: finalStored,
        filename: base,
        mimetype: got.mimetype,
        size: got.size,
        localPath: finalPath,
      }
    );
  } catch (e) {
    if (got?.tmp) {
      try {
        await fsp.unlink(got.tmp);
      } catch {}
    }
    res.status(400).json({ error: e.message || "Gagal mengambil URL" });
  }
});

// --- file management (auth wajib) ---
app.get("/api/files", requireAuth, async (_req, res) => {
  if (IS_VERCEL) await maybeSweep();
  const meta = await readMeta();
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

app.get("/api/files/:id", requireAuth, async (req, res) => {
  const record = await getMetaRecord(req.params.id);
  if (!record || isExpired(record)) return res.status(404).json({ error: "File tidak ditemukan" });
  res.json(record);
});

app.delete("/api/files/:id", requireAuth, async (req, res) => {
  const record = await getMetaRecord(req.params.id);
  if (!record) return res.status(404).json({ error: "File tidak ditemukan" });
  await deleteStoredRecord(record);
  res.json({ ok: true });
});

app.get("/api/stats", requireAuth, async (_req, res) => {
  const meta = await readMeta();
  const live = Object.values(meta).filter((f) => !isExpired(f));
  const stats = await readStats();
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
  const record = await getMetaRecord(req.params.id);
  if (!record) return res.status(404).send("Not found");
  if (isExpired(record)) {
    await deleteStoredRecord(record);
    return res.status(410).send("File sudah kedaluwarsa");
  }

  const remainingSec = Math.max(0, Math.floor((Date.parse(record.expiresAt) - Date.now()) / 1000));

  // hitung bandwidth + unduhan hanya untuk request awal (bukan lanjutan range)
  const rangeHdr = req.headers.range || "";
  if (!rangeHdr || /^bytes=0-/.test(rangeHdr)) {
    await updateStats((stats) => {
      stats.totalDownloads += 1;
      stats.bandwidthBytes += record.size;
    });
    record.downloads = (record.downloads || 0) + 1;
    await writeMetaRecord(record);
  }

  if (HAS_BLOB && record.blobUrl) {
    res.setHeader("Cache-Control", `public, max-age=${Math.min(remainingSec, 31536000)}`);
    res.setHeader("Access-Control-Allow-Origin", "*");
    return res.redirect(302, record.blobUrl);
  }

  const filePath = path.join(UPLOAD_DIR, record.stored);
  try {
    await fsp.access(filePath, fs.constants.R_OK);
  } catch {
    return res.status(404).send("Not found");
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

app.get(["/favicon.ico", "/favicon.png"], (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "favicon.svg"));
});

app.use(express.static(path.join(__dirname, "public"), { index: "index.html", maxAge: 0, etag: true, lastModified: true }));

app.use((err, _req, res, _next) => {
  res.status(500).json({ error: err.message || "Internal server error" });
});

if (!IS_VERCEL && require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`FruatreCdn jalan di http://localhost:${PORT}`);
  });
}

module.exports = app;
