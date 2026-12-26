const $ = (id) => document.getElementById(id);

const dropzone = $("dropzone");
const fileInput = $("file-input");
const browseBtn = $("browse-btn");
const progressBar = $("progress-bar");
const progressText = $("progress-text");
const dropzoneIdle = $("dropzone-idle");
const dropzoneProgress = $("dropzone-progress");
const uploadError = $("upload-error");
const healthPill = $("health-pill");
const toast = $("toast");
const ttlSelect = $("ttl-select");
const customName = $("custom-name");
const themeToggle = $("theme-toggle");
const urlForm = $("url-form");
const urlInput = $("url-input");
const urlBtn = $("url-btn");
const uploadResults = $("upload-results");
const resultsList = $("results-list");
const resultsClear = $("results-clear");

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
  return rel;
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

/* theme */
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

/* hasil upload */
let uploadedResults = [];

function renderUploadResults() {
  if (!uploadedResults.length) {
    uploadResults.classList.add("hidden");
    resultsList.innerHTML = "";
    return;
  }
  uploadResults.classList.remove("hidden");
  resultsList.innerHTML = "";
  for (const f of uploadedResults) {
    const li = document.createElement("li");
    li.className = "result-item";

    const info = document.createElement("div");
    info.className = "result-info";
    const name = document.createElement("p");
    name.className = "result-name";
    name.textContent = f.filename;
    name.title = f.filename;
    const url = document.createElement("p");
    url.className = "result-url";
    url.textContent = f.url;
    const meta = document.createElement("p");
    meta.className = "result-meta";
    meta.textContent = `${formatBytes(f.size || 0)} · ${formatExpiry(f.expiresAt)} · ${f.mimetype || ""}`;
    info.append(name, url, meta);

    const actions = document.createElement("div");
    actions.className = "result-actions";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn small acid";
    copyBtn.textContent = "Salin URL";
    copyBtn.addEventListener("click", () => copyText(f.url));
    const openLink = document.createElement("a");
    openLink.className = "btn small ghost";
    openLink.href = f.url;
    openLink.target = "_blank";
    openLink.rel = "noopener";
    openLink.textContent = "Buka";
    actions.append(copyBtn, openLink);

    li.append(info, actions);
    resultsList.appendChild(li);
  }
}

resultsClear.addEventListener("click", () => {
  uploadedResults = [];
  renderUploadResults();
});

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

let directBlobUpload = false;
let blobPutFn = null;

async function getBlobPut() {
  if (!blobPutFn) {
    const mod = await import("/vendor/blob-client.js");
    blobPutFn = mod.put;
  }
  return blobPutFn;
}

/* upload */
async function uploadViaBlob(file) {
  progressBar.style.width = "0%";
  progressText.textContent = `Menyiapkan upload ${file.name}…`;

  const ttlSeconds = ttlSelect ? Number(ttlSelect.value) : 604800;
  const custom = customName && customName.value.trim() ? customName.value.trim() : undefined;

  const tokRes = await fetch("/api/blob/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      filename: file.name,
      size: file.size,
      contentType: file.type || "application/octet-stream",
      ttlSeconds,
      name: custom,
    }),
  });
  const tok = await tokRes.json().catch(() => ({}));
  if (!tokRes.ok) throw new Error(tok.error || `Gagal menyiapkan upload (${tokRes.status})`);

  const put = await getBlobPut();
  const blob = await put(tok.pathname, file, {
    access: "public",
    token: tok.clientToken,
    contentType: tok.mimetype,
    multipart: file.size > 4 * 1024 * 1024,
    onUploadProgress(ev) {
      const pct = Math.round(ev.percentage || 0);
      progressBar.style.width = `${pct}%`;
      progressText.textContent = `Mengunggah ${file.name} — ${pct}%`;
    },
  });

  progressText.textContent = `Menyimpan metadata ${file.name}…`;
  const doneRes = await fetch("/api/blob/complete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: tok.id,
      stored: tok.stored,
      filename: tok.filename,
      ttlSeconds: tok.ttlSeconds,
      blobUrl: blob.url,
    }),
  });
  const record = await doneRes.json().catch(() => ({}));
  if (!doneRes.ok) throw new Error(record.error || `Gagal menyelesaikan upload (${doneRes.status})`);
  return record;
}

function uploadViaServer(file) {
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
      } catch {
        if (xhr.status === 413) {
          reject(new Error("Server Vercel butuh BLOB_READ_WRITE_TOKEN agar upload langsung hingga 500 MB tidak terkena batas 4.5 MB."));
        } else {
          reject(new Error(`Upload gagal (${xhr.status})`));
        }
      }
    };
    xhr.onerror = () => reject(new Error("Koneksi terputus"));
    xhr.send(form);
  });
}

async function uploadFile(file) {
  await healthReady;
  if (directBlobUpload) return uploadViaBlob(file);
  return uploadViaServer(file);
}

async function handleFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  setError("");
  uploadedResults = [];
  renderUploadResults();
  setBusy(true);
  let failed = 0;
  for (const f of list) {
    try {
      const rec = await uploadFile(f);
      uploadedResults.push(rec);
      renderUploadResults();
    } catch (err) {
      failed++;
      setError(err.message);
    }
  }
  setBusy(false);
  if (uploadedResults.length) {
    showToast(failed ? `Sebagian gagal, ${uploadedResults.length} berhasil` : "File terunggah ✓");
    uploadResults.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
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

/* upload via URL */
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
    uploadedResults.unshift(data);
    renderUploadResults();
    uploadResults.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (err) {
    setError(err.message);
  } finally {
    urlBtn.disabled = false;
    urlBtn.textContent = "Ambil";
  }
});

async function checkHealth() {
  try {
    const res = await fetch("/healthz");
    const data = await res.json();
    directBlobUpload = Boolean(data.directBlobUpload);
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

const healthReady = checkHealth();
setInterval(checkHealth, 30000);
