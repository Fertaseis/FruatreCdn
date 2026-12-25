# FruatreCdn

CDN file statis sementara — upload, bagikan lewat URL. Nama: **FruatreCdn**.

## Aturan

- **Ukuran file**: maks. **500 MB** per file
- **Expired**:
  - file **< 500MB** → maks **7 hari**
  - file **≥ 500MB** → maks **2 menit**
- **Daftar file & kelola**: butuh **API key** (default `anjay`)

## Fitur

- Upload drag & drop, multi-file, custom nama file
- Upload via URL remote (SSRF guard)
- **Panel admin tersembunyi** di `/admin` (tidak di-link dari halaman utama) — daftar file, cari/filter/sort, thumbnail, hapus
- Statistik: jumlah file, terpakai, total upload, total unduhan, bandwidth
- Rate limit upload per IP
- Quota opsional: `MAX_FILES`, `MAX_STORAGE_BYTES`
- Cache-Control mengikuti sisa umur, ETag, Range, CORS, gzip
- Health check & dokumentasi API
- Dark / light theme

## Jalankan

```bash
npm install
node server.js
```

Buka `http://localhost:3000` untuk upload. Kelola file langsung ke `http://localhost:3000/admin` (API key default: `anjay`).

## API

| Method | Path | Auth | Deskripsi |
| --- | --- | --- | --- |
| `POST` | `/api/upload` | – | Upload (`file`, `ttlSeconds?`, `name?`) |
| `POST` | `/api/fetch` | – | Upload dari URL (`url`, `ttlSeconds?`, `name?`) |
| `GET` | `/f/:id/:filename` | – | Serve file |
| `GET` | `/api/files` | ✔ | Daftar file |
| `GET` | `/api/files/:id` | ✔ | Info file |
| `DELETE` | `/api/files/:id` | ✔ | Hapus file |
| `GET` | `/api/stats` | ✔ | Statistik |
| `GET` | `/healthz` | – | Health check |
| `GET` | `/api/docs` | – | Dokumentasi JSON |

Auth: header `x-api-token: <API key>`.

## Konfigurasi (`.env`)

- `PORT`, `HOST`
- `AUTH_TOKEN` — API key admin (default: `anjay`)
- `MAX_FILE_SIZE` — default `524288000` (500MB)
- `FILE_TTL_SECONDS` / `MAX_TTL_SECONDS` — default `604800` (7 hari)
- `MAX_FILES`, `MAX_STORAGE_BYTES` — kuota (0 = tanpa batas)
- `UPLOAD_RATE_MAX` / `UPLOAD_RATE_WINDOW_MS` — rate limit upload
- `PUBLIC_BASE_URL` — base URL publik

> Layanan sementara. File expired otomatis dibersihkan tiap 5 menit.
