# FruatreCdn

CDN file statis sederhana — upload, bagikan lewat URL. Dibuat sebagai layanan sementara (maks. 7 hari).

## Fitur

- Upload via drag & drop atau picker file
- URL publik permanen per file: `/f/:id/:filename`
- Daftar & hapus file
- Header cache `immutable` untuk file yang di-serve
- Health check: `GET /healthz`
- Tanpa database — metadata di `data/meta.json`

## Jalankan

```bash
npm install
node server.js
```

Buka `http://localhost:3000`.

## API

| Method | Path | Deskripsi |
| --- | --- | --- |
| `POST` | `/api/upload` | Upload file (form field `file`) |
| `GET` | `/api/files` | Daftar file |
| `DELETE` | `/api/files/:id` | Hapus file |
| `GET` | `/f/:id/:filename` | Ambil/serve file |
| `GET` | `/healthz` | Health check |

Jika `AUTH_TOKEN` di-set, endpoint API minta header `x-api-token: <token>` (atau `?token=`).

## Konfigurasi

Salin `.env.example` ke `.env` lalu isi sesuai kebutuhan:

- `PORT` — port server (default `3000`)
- `AUTH_TOKEN` — token opsional untuk proteksi API
- `MAX_FILE_SIZE` — batas ukuran file (default 900MB)
- `PUBLIC_BASE_URL` — base URL publik untuk link file

## Deploy

Cukup jalankan `node server.js` di mana pun ada Node.js ≥ 18. Storage lokal di `data/uploads/`.

> Peringatan: ini layanan sementara. File bisa kapan saja dibersihkan, jangan simpan data penting.
