---
title: Timeline SCELE Auth
emoji: 📚
colorFrom: blue
colorTo: green
sdk: docker
app_port: 7860
---

# SCELE Auth Service

Backend production untuk login SCELE dengan username/password, menyimpan
`storageState` SCELE terenkripsi di Firestore, mengembalikan Firebase custom
token, dan membangun timeline per pengguna. Service ini berjalan sebagai
Docker Hugging Face Space.

## Environment

Copy `.env.example` menjadi `.env` untuk local run. Jangan commit `.env`.

`APP_ENV` wajib salah satu `development`, `test`, `staging`, atau
`production`. Docker menetapkan `APP_ENV=production`; production/staging
startup fail-fast bila project, service account, key 32 byte, atau exact
`ALLOWED_ORIGINS` tidak valid. Test/emulator guards menolak project production
dan emulator suite mewajibkan `FIRESTORE_EMULATOR_HOST`. Numeric limits,
timeouts, rate limits, build metadata, URL/origin, dan proxy hops divalidasi
tanpa mencetak nilainya.

`SESSION_ENCRYPTION_KEY` harus 32 byte base64. Generate:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Di Hugging Face Spaces, tambahkan Secrets:

- `FIREBASE_PROJECT_ID`
- `FIREBASE_SERVICE_ACCOUNT_JSON`
- `SESSION_ENCRYPTION_KEY`

Tambahkan Variable:

- `ALLOWED_ORIGINS`
- `SCRAPE_COOLDOWN_SECONDS` (optional, default `60`)
- `SCRAPE_LOCK_TTL_SECONDS` (optional, default `900`)
- `SCRAPE_RUN_RETENTION_COUNT` (optional, default `50`)
- `ACTIVITY_HISTORY_RETENTION_COUNT` (optional, default `50`)
- `MAX_GRADEBOOKS_PER_USER` (optional, default `50`, hard cap `200`)
- `MAX_CATEGORIES_PER_GRADEBOOK` (optional, default `50`, hard cap `200`)
- `MAX_COMPONENTS_PER_GRADEBOOK` (optional, default `500`, hard cap `2000`)
- `MAX_SCENARIOS_PER_GRADEBOOK` (optional, default `20`, hard cap `100`)
- `MAX_IMPORT_FILE_BYTES` (optional, default `5242880`, hard cap `20971520`)
- `MAX_IMPORT_ROWS` (optional, default `2000`, hard cap `5000`)
- `MAX_IMPORT_COLUMNS` (optional, default `50`, hard cap `100`)
- `MAX_IMPORT_SHEETS` (optional, default `20`, hard cap `50`)
- `MAX_IMPORT_CELL_LENGTH` (optional, default `2000`, hard cap `10000`)
- `MAX_IMPORT_DRAFTS_PER_GRADEBOOK` (optional, default `20`, hard cap `50`)
- `IMPORT_DRAFT_RETENTION_COUNT` (optional, default `20`, hard cap `50`)
- `IMPORT_DRAFT_TTL_HOURS` (optional, default `24`, hard cap `168`)
- `MAX_IMPORT_COMMIT_ENTITIES` (optional, default `300`, hard cap `400`)
- `MAX_IMPORT_TOTAL_CELLS` (optional, default `100000`, hard cap `250000`)
- `MAX_IMPORT_XLSX_UNCOMPRESSED_BYTES` (optional, default `52428800`,
  hard cap `104857600`)
- `MAX_IMPORT_ZIP_ENTRIES` (optional, default `5000`, hard cap `10000`)

`FIREBASE_SERVICE_ACCOUNT_JSON` bisa diisi raw JSON service account atau base64 dari file JSON.

## Endpoints

- `POST /auth/login` body `{ "username": "...", "password": "..." }`
- `POST /auth/logout` dengan header `Authorization: Bearer <firebase-id-token>`
- `POST /scrape` dengan header `Authorization: Bearer <firebase-id-token>`
- `GET /activities/:activityId/history` dengan Firebase ID token
- authenticated gradebook CRUD di bawah `/gradebooks`
- `GET /health` untuk liveness tanpa dependency (`/healthz` adalah alias)
- `GET /ready` untuk initialization readiness tanpa query/write/network

Response private/auth memakai `Cache-Control: no-store`, header keamanan, dan
`X-Request-ID`. Error terstruktur berisi code, pesan aman, serta request ID
tanpa stack. Exact-origin CORS menerima no-origin API clients; timeout dibedakan
untuk API biasa/import/scrape; login, upload, dan plan generation memakai
in-process limiter. Scrape tetap memakai lock/cooldown Firestore. SIGTERM dan
SIGINT ditangani dengan shutdown bounded. Lihat `../docs/OBSERVABILITY.md`.

## Validation

```bash
npm test
npm run check:config
npm run check:catalog
cd ..
npm run test:emulator
node scripts/preflight.mjs
```

Emulator hanya memakai `demo-scele-timeline`. Staging smoke dijaga opt-in dan
didokumentasikan di `../docs/STAGING.md`; ordinary tests tidak mengakses
production atau SCELE.

### `POST /scrape`

Sebelum membuka halaman course, service memfilter link dashboard secara
fail-closed berdasarkan tahun akademik Asia/Jakarta. Januari-Juni hanya
menerima `(tahun-1)/tahun`; Juli-Desember hanya menerima
`tahun/(tahun+1)`. Label penuh (`2026/2027`), pemisah tanda hubung, dan bentuk
singkat (`2026/27`) didukung. Course lama, masa depan, atau tanpa label tahun
yang valid tidak dinavigasi. Jika tidak ada course tahun aktif, scrape gagal
aman dan timeline terakhir tetap dipertahankan.

A successful full scrape writes the backward-compatible timeline:

```json
{
  "status": "success",
  "runId": "firestore-run-id",
  "timelineWritten": true,
  "taskCount": 12,
  "activityDiff": {
    "new": 1,
    "unchanged": 10,
    "changed": 1,
    "missing": 0,
    "reappeared": 0
  },
  "isBootstrapRun": false
}
```

If only some courses succeed, the old timeline is preserved:

```json
{
  "status": "partial",
  "runId": "firestore-run-id",
  "timelineWritten": false,
  "successfulCourseCount": 4,
  "failedCourseCount": 1
}
```

A failed, empty, or no-course scrape returns HTTP `502` and does not replace
the timeline:

```json
{
  "status": "failed",
  "runId": "firestore-run-id",
  "timelineWritten": false,
  "error": "NO_COURSES_FOUND"
}
```

Concurrent scrapes for the same UID return HTTP `409` with
`SCRAPE_ALREADY_RUNNING`. Requests inside the cooldown return HTTP `429` with
`SCRAPE_COOLDOWN`, `retryAfterSeconds`, and the `Retry-After` header.

An in-memory guard rejects duplicate work in the same Node process. Firestore
transactions over `scrapeLocks/{uid}` and `scrapeControls/{uid}` are the source
of truth for lock and cooldown behavior across process instances. Expired locks
can be acquired by another process, and release is owner-safe.

### Activity history

`GET /activities/:activityId/history` requires a Firebase ID token, scopes the
lookup to the authenticated UID, defaults to 10 events, and caps the requested
limit at 50. The response omits UID, URL, raw task data, and internal fields.

Activity snapshots live at `users/{uid}/activities/{activityId}`. Meaningful
events are appended below `history/{historyId}`. History document IDs are
deterministic for a run/event pair so a retry of the same run is idempotent.

### Manual grade tracker

Semua endpoint berikut membutuhkan Firebase ID token. UID selalu berasal dari
token terverifikasi, bukan body atau route.

```text
GET    /gradebooks
POST   /gradebooks
GET    /gradebooks/:gradebookId
PATCH  /gradebooks/:gradebookId
DELETE /gradebooks/:gradebookId

POST   /gradebooks/:gradebookId/categories
PATCH  /gradebooks/:gradebookId/categories/:categoryId
DELETE /gradebooks/:gradebookId/categories/:categoryId

POST   /gradebooks/:gradebookId/components
PATCH  /gradebooks/:gradebookId/components/:componentId
DELETE /gradebooks/:gradebookId/components/:componentId

GET    /gradebooks/:gradebookId/result

POST   /gradebooks/:gradebookId/scenarios
PATCH  /gradebooks/:gradebookId/scenarios/:scenarioId
DELETE /gradebooks/:gradebookId/scenarios/:scenarioId
POST   /gradebooks/:gradebookId/scenarios/:scenarioId/calculate
```

Gradebook, category, component, dan scenario disimpan per user. `DELETE`
melakukan soft archive. Result dihitung ulang dari input melalui pure
calculation functions; calculated totals tidak disimpan sebagai source of
truth.

Nilai `0` dibedakan dari pending, bobot unknown tidak didistribusikan
otomatis, dan target `impossible`/`indeterminate` merupakan response domain
HTTP 200. `linkedActivityId` opsional dan diverifikasi terhadap activity milik
UID yang sama. Link ini tidak mengambil nilai dari SCELE.

### Structured grade import

CSV dan XLSX diproses sebagai draft sementara. Upload memakai multipart field
`file`; response row dari detail dipaginasi dengan default 50 dan maksimum
100. Tidak ada category/component authoritative yang dibuat sampai commit
eksplisit berhasil.

```text
POST   /gradebooks/:gradebookId/imports
GET    /gradebooks/:gradebookId/imports
GET    /gradebooks/:gradebookId/imports/:draftId
PATCH  /gradebooks/:gradebookId/imports/:draftId/mapping
PATCH  /gradebooks/:gradebookId/imports/:draftId/rows/:rowId
POST   /gradebooks/:gradebookId/imports/:draftId/revalidate
POST   /gradebooks/:gradebookId/imports/:draftId/commit
POST   /gradebooks/:gradebookId/imports/:draftId/cancel
DELETE /gradebooks/:gradebookId/imports/:draftId
```

Commit membutuhkan `confirmation: true`, `expectedDraftVersion`, dan
`commitToken`. Category/component ID diturunkan secara deterministik dari
draft dan candidate, sehingga retry commit identik tidak membuat duplikat.
Parser hanya membaca memory buffer yang dibatasi; binary upload tidak
dipertahankan. Lihat `../docs/GRADE_IMPORT.md` untuk model, batas, warning, dan
alur recovery.

### Study plan and learning resources

Authenticated, per-user study APIs live under `/subjects` and `/study`.
Subjects can be synced from existing activity snapshots or created manually.
Catalog matching, topic DAG validation, priority calculation, capacity-aware
scheduling, progress, and resource recommendation are deterministic local code.
Gradebooks and activities are read-only inputs.

Generation is staged: `POST /study/plans/generate` creates a bounded draft and
candidate sessions, then `POST /study/plan-drafts/:draftId/apply` requires its
version and apply token before authoritative plan sessions exist. Regeneration
preserves completed, in-progress, and, by default, manual sessions.

```text
GET/POST /subjects
POST /subjects/sync-from-courses
GET/PATCH/DELETE /subjects/:subjectId
POST /subjects/:subjectId/match-catalog
POST /subjects/:subjectId/apply-catalog
GET/POST /subjects/:subjectId/topics
PATCH/DELETE /subjects/:subjectId/topics/:topicId
GET/PATCH /study/preferences
GET /study/plans
POST /study/plans/generate
GET/PATCH/DELETE /study/plans/:planId
GET /study/plan-drafts/:draftId
POST /study/plan-drafts/:draftId/apply
POST /study/plan-drafts/:draftId/cancel
PATCH /study/plans/:planId/sessions/:sessionId
GET /study/resources
GET /study/resources/recommendations
```

Resource data is a startup-validated local catalog. Fallback responses are only
URL-encoded directed-search links; the service performs no external fetch or
scraping. See `docs/STUDY_PLAN.md` and `docs/LEARNING_RESOURCES.md` in the parent
repository.

## Safety policy

- Course hanya dinavigasi bila label tahun akademiknya cocok dengan tahun
  aktif di zona waktu `Asia/Jakarta` (batas pergantian 1 Juli).
- Course navigation and activity links accept exact
  `https://scele.cs.ui.ac.id` URLs only.
- Course pages remain sequential; the service does not fan out requests.
- Partial results never replace the last successful timeline.
- Partial and failed results never mutate authoritative activity snapshots.
- Activity snapshots/history are persisted before the timeline projection.
- Scrape-run records contain sanitized metadata only, never credentials,
  cookies, storage state, raw HTML, or tokens.
- Snapshot/history writes are chunked to at most 400 Firestore operations.
- Scrape runs and per-activity history use bounded, best-effort retention.
- Grade queries dan category cascade archive bounded; cascade menggunakan
  batch maksimum 400 operasi.
- Grade payload divalidasi server-side dan error response tidak mengekspos
  stack trace.
- Grade import menolak format selain CSV/XLSX, macro workbook, workbook
  encrypted, ZIP traversal/ZIP64 yang tidak didukung, dan workbook di atas
  batas struktur.
- Formula spreadsheet tidak dieksekusi. Cached formula result hanya dibaca
  bila tersedia dan tetap diberi warning; tidak ada external reference fetch.
- Upload menggunakan memory storage dengan batas ketat. Binary dan isi row
  tidak ditulis ke log atau Firestore.
- `csv-parse` menangani CSV, `exceljs` membaca XLSX, dan `multer` membatasi
  multipart upload. Seluruh parser hanya berada pada backend Node.

## Tests

Tests are deterministic and do not access SCELE or Firestore production:

```powershell
npm test
```
