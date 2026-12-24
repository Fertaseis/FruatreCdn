const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const browseBtn = document.getElementById("browse-btn");
const progressBar = document.getElementById("progress-bar");
const progressText = document.getElementById("progress-text");
const dropzoneIdle = document.getElementById("dropzone-idle");
const dropzoneProgress = document.getElementById("dropzone-progress");
const uploadError = document.getElementById("upload-error");
const fileList = document.getElementById("file-list");
const emptyState = document.getElementById("empty-state");
const refreshBtn = document.getElementById("refresh-btn");
const healthPill = document.getElementById("health-pill");
const storagePill = document.getElementById("storage-pill");
const toast = document.getElementById("toast");
const rowTpl = document.getElementById("file-row-tpl");

let toastTimer = null;

function showToast(msg) {
  toast.textContent = msg;
  toast.classList.remove("hidden");
  requestAnimationFrame(() => toast.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => toast.classList.add("hidden"), 220);
  }, 2200);
}

function formatBytes(n) {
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
  } catch {
    return iso;
  }
}

function extLabel(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || "");
  return m ? m[1].slice(0, 4) : "file";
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

function uploadFile(file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append("file", file);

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
        reject(new Error(`Upload gagal (${xhr.status})`));
      }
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
    try {
      last = await uploadFile(f);
    } catch (err) {
      failed++;
      setError(err.message);
    }
  }
  setBusy(false);
  if (last) showToast(failed ? `Sebagian gagal, ${list.length - failed} berhasil` : "File terunggah ✓");
  await loadFiles();
}

dropzone.addEventListener("click", () => fileInput.click());
browseBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  fileInput.click();
});
dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener("change", () => {
  handleFiles(fileInput.files);
  fileInput.value = "";
});

["dragenter", "dragover"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });
});
["dragleave", "drop"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
  });
});
dropzone.addEventListener("drop", (e) => handleFiles(e.dataTransfer.files));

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
    const res = await fetch(`/api/files/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!res.ok) throw new Error("Gagal menghapus");
    showToast("File dihapus ✓");
    await loadFiles();
  } catch (err) {
    setError(err.message);
  }
}

function renderFiles(files) {
  fileList.innerHTML = "";
  emptyState.classList.toggle("hidden", files.length > 0);
  fileList.classList.toggle("hidden", files.length === 0);

  const total = files.reduce((sum, f) => sum + (f.size || 0), 0);
  storagePill.textContent = `${files.length} file · ${formatBytes(total)}`;

  for (const f of files) {
    const node = rowTpl.content.cloneNode(true);
    const row = node.querySelector(".file-row");

    row.querySelector("[data-icon]").textContent = extLabel(f.filename);
    row.querySelector("[data-name]").textContent = f.filename;
    row.querySelector("[data-name]").title = f.filename;
    row.querySelector("[data-size]").textContent = formatBytes(f.size || 0);
    row.querySelector("[data-time]").textContent = formatTime(f.createdAt);
    row.querySelector("[data-type]").textContent = f.mimetype || "unknown";

    const open = row.querySelector("[data-open]");
    open.href = f.url;

    row.querySelector("[data-copy]").addEventListener("click", () => copyText(f.url));
    row.querySelector("[data-delete]").addEventListener("click", () => deleteFile(f.id, f.filename));

    fileList.appendChild(node);
  }
}

async function loadFiles() {
  try {
    const res = await fetch("/api/files");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    renderFiles(data.files || []);
  } catch (err) {
    storagePill.textContent = "gagal memuat";
    setError(`Gagal memuat daftar file: ${err.message}`);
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
      document.getElementById("max-size").textContent = String(Math.round(data.maxFileSize / (1024 * 1024)));
    }
  } catch {
    healthPill.textContent = "offline";
    healthPill.classList.add("bad");
  }
}

refreshBtn.addEventListener("click", loadFiles);

checkHealth();
loadFiles();
setInterval(checkHealth, 30000);
