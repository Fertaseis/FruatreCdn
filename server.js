const express = require("express");
const multer = require("multer");
const crypto = require("crypto");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");

const app = express();

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const META_FILE = path.join(DATA_DIR, "meta.json");
const AUTH_TOKEN = process.env.AUTH_TOKEN || "";
const MAX_FILE_SIZE = Number(process.env.MAX_FILE_SIZE || 900 * 1024 * 1024);
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function loadMeta() {
  try {
    return JSON.parse(fs.readFileSync(META_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveMeta(meta) {
  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2));
}

function requireAuth(req, res, next) {
  if (!AUTH_TOKEN) return next();
  const token = req.get("x-api-token") || req.query.token || "";
  if (token !== AUTH_TOKEN) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

function sanitizeFilename(name) {
  const base = path.basename(String(name || "file")).replace(/[^\w.\-]+/g, "_");
  return base.slice(0, 120) || "file";
}

function extFrom(name) {
  const ext = path.extname(name || "").slice(1).toLowerCase();
  return ext ? `.${ext}` : "";
}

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

app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));

app.get("/healthz", (_req, res) => {
  res.json({
    ok: true,
    service: "fruatre-cdn",
    uptime: Math.round(process.uptime()),
    maxFileSize: MAX_FILE_SIZE,
  });
});

app.post("/api/upload", requireAuth, (req, res) => {
  upload.single("file")(req, res, (err) => {
    if (err) {
      const msg = err.code === "LIMIT_FILE_SIZE"
        ? `File melebihi batas ${(MAX_FILE_SIZE / (1024 * 1024)).toFixed(0)} MB`
        : err.message || "Gagal mengunggah file";
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: "Tidak ada file" });

    const meta = loadMeta();
    const id = path.basename(req.file.filename, extFrom(req.file.filename));
    const record = {
      id,
      filename: sanitizeFilename(req.file.originalname),
      stored: req.file.filename,
      mimetype: req.file.mimetype,
      size: req.file.size,
      url: "",
      createdAt: new Date().toISOString(),
    };
    record.url = `${PUBLIC_BASE_URL || reqOrigin(req)}/f/${record.id}/${encodeURIComponent(record.filename)}`;
    meta[id] = record;
    saveMeta(meta);

    res.status(201).json(record);
  });
});

function reqOrigin(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  const proto = req.get("x-forwarded-proto") || req.protocol;
  return `${proto}://${req.get("host")}`;
}

app.get("/api/files", requireAuth, (_req, res) => {
  const meta = loadMeta();
  const list = Object.values(meta).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ files: list, count: list.length });
});

app.delete("/api/files/:id", requireAuth, async (req, res) => {
  const meta = loadMeta();
  const record = meta[req.params.id];
  if (!record) return res.status(404).json({ error: "File tidak ditemukan" });

  try {
    await fsp.unlink(path.join(UPLOAD_DIR, record.stored));
  } catch {}
  delete meta[record.id];
  saveMeta(meta);
  res.json({ ok: true });
});

async function serveFile(req, res) {
  const meta = loadMeta();
  const record = meta[req.params.id];
  if (!record) return res.status(404).send("Not found");

  const filePath = path.join(UPLOAD_DIR, record.stored);
  try {
    await fsp.access(filePath, fs.constants.R_OK);
  } catch {
    return res.status(404).send("Not found");
  }

  res.setHeader("Content-Type", record.mimetype || "application/octet-stream");
  res.setHeader("Content-Length", record.size);
  res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(record.filename)}"`);
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.sendFile(filePath);
}

app.get("/f/:id/:filename", serveFile);
app.get("/f/:id", serveFile);

app.use(express.static(path.join(__dirname, "public"), { index: "index.html", maxAge: "1h" }));

app.use((err, _req, res, _next) => {
  res.status(500).json({ error: err.message || "Internal server error" });
});

app.listen(PORT, HOST, () => {
  console.log(`FruatreCdn jalan di http://localhost:${PORT}`);
});
