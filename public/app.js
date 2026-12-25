const $ = (id) => document.getElementById(id);

const dropzone = $("dropzone");
const fileInput = $("file-input");
const browseBtn = $("browse-btn");
const progressBar = $("progress-bar");
const progressText = $("progress-text");
const dropzoneIdle = $("dropzone-idle");
const dropzoneProgress = $("dropzone-progress");
const uploadError = $("upload-error");
const fileList = $("file-list");
const emptyState = $("empty-state");
const refreshBtn = $("refresh-btn");
const healthPill = $("health-pill");
const toast = $("toast");
const rowTpl = $("file-row-tpl");
const ttlSelect = $("ttl-select");
const customName = $("custom-name");
const themeToggle = $("theme-toggle");
const authGate = $("auth-gate");
const authForm = $("auth-form");
const tokenInput = $("token-input");
const authClear = $("auth-clear");
const dashboard = $("dashboard");
const searchInput = $("search-input");
const filterType = $("filter-type");
const sortBy = $("sort-by");
const urlForm = $("url-form");
const urlInput = $("url-input");
const urlBtn = $("url-btn");

const TOKEN_KEY = "fruatre-api-token";
let allFiles = [];

function getToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; }
}
function setToken(t) {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch {}
}
function authHeaders(extra) {
  const h = Object.assign({}, extra || {});
  const t = getToken();
  if (t) h["x-api-token"] = t;
  return h;
}

let toastTimer = null;
function showToast(msg) {
  toast.textContent = msg;
  toast.classList.remove("hidden");
  requestAnimationFrame(() => toast.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => toast.classList.add("hidden"), 220);
  }, 2400);
}

function formatBytes(n) {
  if (!n && n !== 0) return "—";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
  return `${n.toFixed(n >= 10 ? 0 : 1)} ${units[i]}`;
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleString("id-ID", {
      day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
    });
  } catch { return iso; }
}

function formatExpiry(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "kedaluwarsa";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  let rel;
  if (d >= 1) rel = `sisa ${d} hr${h ? ` ${h} j` : ""}`;
  else if (h >= 1) rel = `sisa ${h} j ${m} m`;
  else if (m >= 1) rel = `sisa ${m} m ${sec} d`;
  else rel = `sisa ${sec} d`;
  const abs = new Date(iso).toLocaleString("id-ID", {
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  return `${rel} · ${abs}`;
}

function extLabel(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || "");
  return m ? m[1].slice(0, 4) : "file";
}

function kindOf(mime) {
  const m = (mime || "").toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("text/") || m.includes("json") || m.includes("javascript") || m.includes("xml")) return "text";
  return "other";
}

function setError(msg) {
  uploadError.textContent = msg || "";
  uploadError.classList.toggle("hidden", !msg);
}

function setBusy(busy) {
  dropzone.classList.toggle("busy", busy);
  dropzoneIdle.classList.toggle("hidden", busy);
  dropzoneProgress.classList.toggle("hidden", !busy);
  if (!busy) progressBar.style.width = "0%";
}

/* ---------- theme ---------- */
function currentTheme() {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}
themeToggle.addEventListener("click", () => {
  const next = currentTheme() === "light" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", next);
  try { localStorage.setItem("fruatre-theme", next); } catch {}
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", next === "light" ? "#f3f3ef" : "#0b0c0e");
});

/* ---------- upload ---------- */
function uploadFile(file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append("file", file);
    form.append("ttlSeconds", ttlSelect ? ttlSelect.value : "604800");
    if (customName && customName.value.trim()) form.append("name", customName.value.trim());

    xhr.open("POST", "/api/upload");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        progressBar.style.width = `${pct}%`;
        progressText.textContent = `Mengunggah ${file.name} — ${pct}%`;
      }
    };
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error(data.error || `Upload gagal (${xhr.status})`));
      } catch { reject(new Error(`Upload gagal (${xhr.status})`)); }
    };
    xhr.onerror = () => reject(new Error("Koneksi terputus"));
    xhr.send(form);
  });
}

async function handleFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  setError("");
  setBusy(true);
  let last = null;
  let failed = 0;
  for (const f of list) {
    try { last = await uploadFile(f); }
    catch (err) { failed++; setError(err.message); }
  }
  setBusy(false);
  if (last) showToast(failed ? `Sebagian gagal, ${list.length - failed} berhasil` : "File terunggah ✓");
  await refreshAll();
}

dropzone.addEventListener("click", () => fileInput.click());
browseBtn.addEventListener("click", (e) => { e.stopPropagation(); fileInput.click(); });
dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
fileInput.addEventListener("change", () => { handleFiles(fileInput.files); fileInput.value = ""; });
["dragenter", "dragover"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add("dragover"); })
);
["dragleave", "drop"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove("dragover"); })
);
dropzone.addEventListener("drop", (e) => handleFiles(e.dataTransfer.files));

/* ---------- upload via URL ---------- */
urlForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = urlInput.value.trim();
  if (!url) return;
  urlBtn.disabled = true;
  urlBtn.textContent = "Mengambil…";
  setError("");
  try {
    const res = await fetch("/api/fetch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url,
        ttlSeconds: Number(ttlSelect.value),
        name: customName && customName.value.trim() ? customName.value.trim() : undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Gagal (${res.status})`);
    showToast("File dari URL tersimpan ✓");
    urlInput.value = "";
    await refreshAll();
  } catch (err) {
    setError(err.message);
  } finally {
    urlBtn.disabled = false;
    urlBtn.textContent = "Ambil";
  }
});

/* ---------- file ops ---------- */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast("URL disalin ✓");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast("URL disalin ✓");
  }
}

async function deleteFile(id, name) {
  if (!confirm(`Hapus "${name}"?`)) return;
  try {
    const res = await fetch(`/api/files/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new Error(d.error || "Gagal menghapus");
    }
    showToast("File dihapus ✓");
    await refreshAll();
  } catch (err) {
    setError(err.message);
  }
}

function visibleFiles() {
  const q = (searchInput.value || "").toLowerCase().trim();
  const kind = filterType.value;
  const sort = sortBy.value;
  let list = allFiles.filter((f) => {
    if (q && !(f.filename || "").toLowerCase().includes(q)) return false;
    if (kind && kindOf(f.mimetype) !== kind) return false;
    return true;
  });
  if (sort === "new") list.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  else if (sort === "old") list.sort((a, b) => (a.createdAt > b.createdAt ? 1 : -1));
  else if (sort === "name") list.sort((a, b) => (a.filename || "").localeCompare(b.filename || ""));
  else if (sort === "size") list.sort((a, b) => (b.size || 0) - (a.size || 0));
  return list;
}

function renderFiles() {
  const files = visibleFiles();
  fileList.innerHTML = "";
  emptyState.classList.toggle("hidden", files.length > 0);
  fileList.classList.toggle("hidden", files.length === 0);
  if (!files.length && allFiles.length) {
    emptyState.querySelector("p").textContent = "Tidak ada file yang cocok dengan filter.";
  } else if (!allFiles.length) {
    emptyState.querySelector("p").textContent = "Belum ada file. Upload sesuatu dulu.";
  }

  for (const f of files) {
    const node = rowTpl.content.cloneNode(true);
    const row = node.querySelector(".file-row");

    const thumb = row.querySelector("[data-thumb]");
    const icon = row.querySelector("[data-icon]");
    if (f.mimetype && f.mimetype.startsWith("image/")) {
      thumb.hidden = false;
      icon.classList.add("hidden");
      thumb.querySelector("img").src = f.url;
      thumb.querySelector("img").loading = "lazy";
    } else {
      icon.textContent = extLabel(f.filename);
    }

    row.querySelector("[data-name]").textContent = f.filename;
    row.querySelector("[data-name]").title = f.filename;
    row.querySelector("[data-size]").textContent = formatBytes(f.size || 0);
    row.querySelector("[data-time]").textContent = formatTime(f.createdAt);
    row.querySelector("[data-type]").textContent = f.mimetype || "unknown";
    row.querySelector("[data-exp]").textContent = formatExpiry(f.expiresAt);
    row.querySelector("[data-dl]").textContent = `${f.downloads || 0} unduhan`;

    const open = row.querySelector("[data-open]");
    open.href = f.url;
    row.querySelector("[data-copy]").addEventListener("click", () => copyText(f.url));
    row.querySelector("[data-delete]").addEventListener("click", () => deleteFile(f.id, f.filename));

    fileList.appendChild(node);
  }
}

/* ---------- data loading ---------- */
async function loadFiles() {
  const res = await fetch("/api/files", { headers: authHeaders() });
  if (res.status === 401) {
    authGate.classList.remove("hidden");
    dashboard.classList.add("hidden");
    return false;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  allFiles = data.files || [];
  authGate.classList.add("hidden");
  dashboard.classList.remove("hidden");
  renderFiles();
  return true;
}

async function loadStats() {
  const res = await fetch("/api/stats", { headers: authHeaders() });
  if (!res.ok) return;
  const s = await res.json();
  $("stat-files").textContent = String(s.files ?? "—");
  $("stat-storage").textContent = formatBytes(s.storageBytes);
  $("stat-uploads").textContent = String(s.totalUploads ?? "—");
  $("stat-downloads").textContent = String(s.totalDownloads ?? "—");
}

async function refreshAll() {
  try {
    const ok = await loadFiles();
    if (ok) await loadStats();
  } catch (err) {
    setError(`Gagal memuat: ${err.message}`);
  }
}

async function checkHealth() {
  try {
    const res = await fetch("/healthz");
    const data = await res.json();
    healthPill.textContent = data.ok ? "operational" : "degraded";
    healthPill.classList.toggle("ok", !!data.ok);
    healthPill.classList.toggle("bad", !data.ok);
    if (data.maxFileSize) {
      const mb = Math.round(data.maxFileSize / (1024 * 1024));
      $("max-size").textContent = String(mb);
      const spec = $("spec-max");
      if (spec) spec.textContent = `${mb} MB`;
    }
    if (data.defaultTtlSeconds && ttlSelect) {
      const opt = ttlSelect.querySelector(`option[value="${data.defaultTtlSeconds}"]`);
      if (opt) ttlSelect.value = data.defaultTtlSeconds;
    }
  } catch {
    healthPill.textContent = "offline";
    healthPill.classList.add("bad");
  }
}

/* ---------- auth gate ---------- */
authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const t = tokenInput.value.trim();
  if (!t) return;
  setToken(t);
  tokenInput.value = "";
  showToast("API key disimpan ✓");
  await refreshAll();
});

authClear.addEventListener("click", async () => {
  setToken("");
  showToast("API key dihapus");
  await refreshAll();
});

refreshBtn.addEventListener("click", refreshAll);
[searchInput, filterType, sortBy].forEach((el) => el.addEventListener("input", renderFiles));

checkHealth();
refreshAll();
setInterval(checkHealth, 30000);
setInterval(renderFiles, 30000);
