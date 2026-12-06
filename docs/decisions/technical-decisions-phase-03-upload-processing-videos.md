---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-06
scope_description: "Large-file video upload (up to 10GB, resumable), object storage, background processing queue and worker, unique public video URL, streaming and download."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — API (upload orchestration, presigning, `videos` module, job producer) and the Video Worker (second entrypoint of the same codebase, see TD-04).
- `next-frontend/` — Frontend deferred: this planning round stops at the API endpoints. No BFF routes, upload client or UI are planned here; the endpoint contract (OpenAPI) is what a later frontend round consumes. No open decision in this document.

**Scope boundary:** the limit of this research is the API endpoints and what must exist behind them for those endpoints to work (object storage, queue, worker, `Video` persistence).

**Inherited — NOT reopened (reuse, do not recreate):**

- Config: `@nestjs/config` + `registerAs` namespaced files + Joi (`src/config/*.config.ts`, `env.validation.ts`, `.env.example`). Phase 03 adds `storage.config.ts` (already anticipated by phase-01 TD-03) and its keys in the Joi schema.
- Modules/entities: one module per domain with `TypeOrmModule.forFeature` in the owning module; `Video` lives in a new `VideosModule`, not in `channels`/`users`. Entity/migration conventions follow `auth/entities/*` and `database/migrations/*`.
- Auth/errors: global `JwtAuthGuard` + `@Public()` + `@CurrentUser()`; ownership checks in services; `DomainException` catalog + existing filters + `ApiErrorEnvelope`. New errors extend the catalog; no new error format.
- Contract: `@nestjs/swagger` documents every new endpoint; `openapi.json` export is the hand-off to the future frontend (sync and generated types are not part of this round).
- The existing strict BFF rule (browser never calls NestJS; large media goes through object-storage presigned URLs) constrains the endpoint design even though the frontend is deferred.
- Docker: services live in `nestjs-project/compose.yaml` (`db`, `mailpit`); hosts are Compose service names.
- Architecture (C4): separate Video Worker (FFmpeg), Object Storage "S3 or MinIO", frontend streams from storage, API publishes jobs to the queue.
- Excluded up front: `fluent-ffmpeg` is flagged deprecated on npm ("Package no longer supported").

---

## TD-01: Resumable Upload Protocol and Handshake (API endpoints and storage)

**Scope:** Backend

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** Uploads up to 10GB must not load the API and must resume after connection loss (project-plan §4). The strict BFF rule (inherited) forbids browser→NestJS calls, so any protocol where the client sends bytes to Nest would need a Next.js hop later. The handshake (endpoints and payload shapes) is the contract documented in OpenAPI for the future frontend. The draft `Video` is pre-registered at the initiate step, before any byte is sent.

**Options:**

### Option A: S3 multipart with API-presigned part URLs (client → object storage)
- Control plane (API endpoints): (1) create-draft endpoint that pre-registers the `Video` and fixes the object key; (2) a single "sign request" endpoint that presigns one S3 operation (`CreateMultipartUpload`, `UploadPart`, `ListParts`, `CompleteMultipartUpload`, `AbortMultipartUpload`) — the same shape Uppy 6's `signRequest` expects; (3) a client-called "upload finished" endpoint that verifies the object exists and enqueues processing. The client talks to the object storage directly with the presigned URLs.
- **Pros:** Bytes never touch Node. Retry per part; resume via `ListParts`. Matches C4 (frontend → storage). Same flow works on S3 in production. Three endpoints instead of five custom S3 wrappers.
- **Cons:** Needs CORS on the storage endpoint (expose `ETag`). The server never sees the S3 complete call itself, so the "finished" endpoint must verify the object (e.g. `HeadObject`) instead of trusting the client. MinIO does not support the `AbortIncompleteMultipartUpload` lifecycle action, but the open-source server expires stale multipart uploads on its own (`MINIO_API_STALE_UPLOADS_EXPIRY`, default 24h, cleaned every 6h by `MINIO_API_STALE_UPLOADS_CLEANUP_INTERVAL`). An app-scheduled sweep is therefore only needed for the draft rows (`pending_upload` never finished) and for production on real S3; note that a upload paused for more than the expiry window cannot be resumed.

### Option B: tus (`@tus/server` + `@tus/s3-store`)
- tus server mounted in Nest (Express); S3Store writes to the bucket; `onUploadFinish` triggers processing.
- **Pros:** Standard resumable protocol with ready-made clients; few endpoints of our own.
- **Cons:** Bytes flow through Node. Client must reach Nest directly (breaks the strict BFF rule) or a future BFF must proxy 10GB. Locker/metadata cache must be shared across instances. Extra protocol surface outside the OpenAPI contract.

### Option C: Streamed multipart through API/BFF
- Client posts one multipart body to the API, which streams it to storage.
- **Pros:** One endpoint; simplest client.
- **Cons:** 10GB through Node (two hops once a BFF exists); no native resume; contradicts "sem impacto na performance".

**Recommendation:** **Option A** — the only option consistent with the inherited strict-BFF rule and the C4 diagram that keeps bytes off Node. Contract note (not a separate TD): keep `processing_status` (pending_upload → uploaded → processing → ready | failed) separate from `publication_status` (default `draft`) on `videos`, so Phase 04's publish/visibility flow does not reshape the table. Completion is client-driven (the "upload finished" endpoint verifies and enqueues the job); no bucket webhook.

**Decision:** A (S3 multipart with API-presigned part URLs)

---

## TD-02: Object Storage Client, Endpoint Topology and Key Layout

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** A presigned URL embeds the host in its signature. API and worker reach MinIO at the Compose name (`minio:9000`), while the client needs a reachable host (e.g. `localhost:9000`). Env keys, CORS origin and key layout are shared across API, worker, compose and `.env.example`.

**Options:**

### Option A: `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, two endpoints
- Internal client (`STORAGE_ENDPOINT`, `forcePathStyle`) for operations; signing uses `STORAGE_PUBLIC_ENDPOINT` (signing is local, no network). Keys: `videos/{videoId}/source`, `videos/{videoId}/thumbnail.jpg`.
- **Pros:** Portable across S3 and MinIO. Documented presign for `UploadPart`/`GetObject`. Custom endpoint + `forcePathStyle` supported.
- **Cons:** Large dependency set; two client configurations. **Contract gotcha (`@aws-sdk/client-s3` 3.x):** with the default `requestChecksumCalculation: 'WHEN_SUPPORTED'` the presigner bakes a CRC32 of the empty body into the URL, so the real part upload is rejected with `400 BadDigest` by S3-compatible servers that validate it. The presigning client must set `requestChecksumCalculation: 'WHEN_REQUIRED'` (and `responseChecksumValidation: 'WHEN_REQUIRED'`).

### Option B: `minio` npm client
- MinIO-specific SDK (`presignedPutObject`/`presignedGetObject`).
- **Pros:** Smaller API for simple cases.
- **Cons:** Couples code to MinIO. Multipart part URLs are possible only through the generic `presignedUrl(method, bucket, object, expires, reqParams)` with hand-built `uploadId`/`partNumber` query params; there is no dedicated presign for `ListParts`/`Complete`/`Abort`, which TD-01 needs.

**Recommendation:** **Option A** — keeps S3/MinIO interchangeable and covers every presigned operation TD-01 needs. CORS on the open-source MinIO server is global: `BucketCORS` is documented as unsupported (per-bucket rules exist only in AIStor), the allowed origin comes from `MINIO_API_CORS_ALLOW_ORIGIN`, and `ETag` is exposed to browsers, so **no bucket-level CORS rule is needed**. Compose must set `MINIO_API_CORS_ALLOW_ORIGIN` to the frontend origin. Which server image runs in Compose is a separate decision — see TD-09.

**Decision:** A (`@aws-sdk/client-s3` + presigner, two endpoints)
**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

---

## TD-03: Background Job Queue

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The C4 diagram leaves the queue "TBD". Processing is long-running and a job must not be lost between "upload completed" and "job enqueued".

**Options:**

### Option A: `pg-boss` (PostgreSQL)
- Jobs stored in PostgreSQL; supports `retryLimit`, `retryBackoff`, `expireInSeconds`, `singletonKey`, and enqueueing inside an existing DB transaction via the `db` option.
- **Pros:** No new infrastructure (same reasoning as phase-02: PostgreSQL already in the stack). Enqueue can be atomic with the video status update. Requires Node ≥ 22.12 — satisfied (image uses Node 25.6).
- **Cons:** No official Nest wrapper (small provider needed). pg-boss ships adapters for Knex, Kysely, Drizzle, Prisma, PGlite and Bun SQL — **none for TypeORM** (and no `fromPg`), so a thin custom `Db` (`executeSql(text, values) → { rows }` over the TypeORM `QueryRunner`) is needed for transactional enqueue. Checked against pg-boss 12.41 source: the `IDatabase` contract is only `executeSql(text, values?) → { rows }`, and `send`/`insert`/`fetch` call it with single parameterised statements, so multi-statement handling is not required for enqueue. The worker still starts its own pg-boss connection (`start()` owns schema/migrations), so only the producer side uses the adapter. Polling load on the DB.

### Option B: BullMQ + Redis (`@nestjs/bullmq`)
- Redis-backed queues with Nest decorators.
- **Pros:** Official Nest integration; mature tooling and retry/stall handling.
- **Cons:** New Redis service to run. Enqueue not atomic with the DB write (outbox or accept a gap). Long jobs require `lockDuration` tuning.

**Recommendation:** **Option A** — avoids a new infrastructure component and gives atomic enqueue. Option B is a close second. (BullMQ now documents a PostgreSQL backend; its compatibility with `@nestjs/bullmq` was not verified and is not evaluated.)

**Decision:** A (`pg-boss`)
**Libraries:** `pg-boss`

---

## TD-04: Video Worker Topology

**Scope:** Repo-wide

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The worker needs FFmpeg, the `Video` entity, config and DB access. Compose services for the backend stack live in `nestjs-project/compose.yaml`; an empty `nestjs-project/minio/` directory already exists.

**Options:**

### Option A: Second entrypoint in `nestjs-project` + separate Compose service
- `src/worker.ts` bootstraps `NestFactory.createApplicationContext`; a `video-worker` service builds from a Dockerfile target that installs FFmpeg.
- **Pros:** Reuses entities, config namespaces, migrations and test setup. Separate container as in C4.
- **Cons:** One `package.json` for two runtimes; a second image target.

### Option B: Separate subproject `video-worker/`
- Own `package.json`, own entity/config copies.
- **Pros:** Hard isolation.
- **Cons:** Duplicates schema and config (drift risk) — contrary to reuse.

### Option C: Consumer inside the API process
- **Pros:** No new container.
- **Cons:** FFmpeg in the API image; CPU-heavy work competes with requests; diverges from C4.

**Recommendation:** **Option A** — maximum reuse with the isolation C4 requires.

**Decision:** A (second entrypoint in `nestjs-project` + separate Compose service)

---

## TD-05: FFmpeg/ffprobe Execution and Source Access

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Sources can be 10GB. A wrapper library is not an option (`fluent-ffmpeg` deprecated), so the choice is how the worker invokes the binaries and reads the source.

**Options:**

### Option A: `child_process.spawn` with a presigned GET URL as input
- `ffprobe -show_format -show_streams -of json <url>`; `ffmpeg -ss <t> -i <url> -frames:v 1`. FFmpeg's HTTP protocol uses range requests.
- **Pros:** No 10GB local copy; fast input seeking for the thumbnail.
- **Cons:** MP4 files with `moov` at the end cause extra range reads.

### Option B: Download to temp disk, then spawn
- **Pros:** Most predictable for odd containers.
- **Cons:** 10GB scratch space and download time per job.

**Recommendation:** **Option A**, with B as per-job fallback if probing the URL fails. Thumbnail policy recorded here: one JPEG frame at ~10% of the duration.

**Decision:** A (`child_process.spawn` on a presigned GET URL)

---

## TD-06: Public Video Identifier — URL contract (shape)

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** The identifier appears in API paths (and later in frontend routes); it must be short, hard to guess and collision-free ("URL curta e única", project-plan §4).

**Options:**

### Option A: `public_id`, 11-char base62 via `node:crypto`, unique index + retry on conflict
- **Pros:** No dependency; short; same constraint-backed uniqueness approach as `Channel.nickname`.
- **Cons:** Small custom generator to test; retry path on unique violation (23505).

### Option B: `nanoid`
- **Pros:** Established library.
- **Cons:** Current major (v6) is ESM-only; friction with this CommonJS/ts-jest backend.

### Option C: Existing UUID primary key
- **Pros:** No extra column.
- **Cons:** 36-char URLs; exposes the primary key.

### Option D: Sequential id + hashids
- **Pros:** Short.
- **Cons:** Secret salt to manage; new dependency; enumerable if the salt leaks.

**Recommendation:** **Option A** — shortest path, no dependency, existing uniqueness pattern.

**Decision:** A (`public_id` base62, 11 chars, `node:crypto`)

---

## TD-07: Streaming and Download Delivery

**Scope:** Backend

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback needs HTTP Range; download needs `Content-Disposition: attachment`. Drafts must not be public; Phases 04/05 add unlisted/public rules on top of the access check defined here.

**Options:**

### Option A: API-issued short-lived presigned GET URL
- The endpoint authorizes (owner for drafts) and returns a URL; the client plays/downloads directly from storage (`response-content-disposition` for download).
- **Pros:** Bytes bypass Node; access control at issuance; matches C4.
- **Cons:** Player must handle URL expiry; signed against the public endpoint (TD-02).

### Option B: Streaming proxy in the API (Range support)
- **Pros:** Full control per request.
- **Cons:** Node serves large media, plus the BFF hop.

### Option C: Public-read bucket
- **Pros:** Simplest URLs.
- **Cons:** No access control for drafts/unlisted.

**Recommendation:** **Option A**.

**Decision:** A (API-issued short-lived presigned GET URL)

---

## TD-08: Upload Limits and Accepted Formats (policy contract)

**Scope:** Backend

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Reprodução via streaming (sem necessidade de download completo)"

**Context:** This phase does not transcode, so what plays in browsers depends on the accepted container/codec. Limits are enforced at initiate (API) and verified by the worker.

**Options:**

### Option A: MP4 and WebM only
- **Pros:** Browser-native playback without transcoding; simple validation.
- **Cons:** Rejects MOV/MKV/AVI users.

### Option B: Broad containers, no transcoding
- **Pros:** Permissive.
- **Cons:** Many accepted files will not play.

### Option C: Broad containers + transcode to H.264 MP4
- **Pros:** Best user experience.
- **Cons:** Outside phase scope (only metadata + thumbnail); heavy compute and storage.

**Recommendation:** **Option A** — max 10 GiB; fixed part size (e.g. 64 MiB ≈ 160 parts, far below the 10,000-part limit); declared size/type validated at initiate; real format verified by `ffprobe` in the worker (failure ⇒ `failed`); presigned-URL TTLs set in config.

**Decision:** A (MP4/WebM only, 10 GiB, 64 MiB parts)

---

## TD-09: Object Storage Server Image for Compose

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The C4 diagram says "S3 or MinIO", but the MinIO community repository is archived and distributes source only. `minio/minio` no longer exists on Docker Hub and `quay.io/minio/minio` no longer serves anonymous pulls. The service name, image, env keys and CORS origin are shared by `compose.yaml`, `.env.example` and the Joi schema (TD-02). The application code only speaks the S3 API (TD-02 Option A), so the server is a dev/local choice; production uses a real S3-compatible bucket.

| Check | Chainguard MinIO (`RELEASE.2026-11-23`) | SeaweedFS 4.56 |
|---|---|---|
| How CORS is configured | global env `MINIO_API_CORS_ALLOW_ORIGIN` | per bucket via `PutBucketCors` (needs an init step) |
| Image size / runs as | 236 MB / non-root (needs `user: 0` or writable volume) | 1.12 GB / needs `-ip.bind=0.0.0.0`, writable dir, 3 internal roles (master, volume, filer) |
| Pinnable tag | `latest` only → digest pin | versioned tags exist |
| License / upstream | AGPLv3, upstream archived | Apache 2.0, active |

**Options:**

### Option A: Chainguard MinIO (`cgr.dev/chainguard/minio`, digest-pinned)
- **Pros:** The literal "MinIO" of the C4 diagram. CORS is one global env var (`MINIO_API_CORS_ALLOW_ORIGIN`). Smallest image of the candidates (236 MB). Mature S3 behaviour.
- **Cons:** Only `latest` is published, so reproducibility depends on the digest. Upstream is archived, so long-term maintenance is the vendor's decision, not the project's. Non-root: `/data` needs `user: 0` or a writable volume.

### Option B: SeaweedFS (versioned tag)
- **Pros:** Documents multipart and `PutBucketCors`. Maintained, Apache 2.0, versioned tags (reproducible).
- **Cons:** Heaviest (1.12 GB, three internal roles). CORS is per bucket, so Compose needs an init step that calls `PutBucketCors`. Needs `-ip.bind=0.0.0.0` and a writable data dir.

### Option C: Garage
- **Pros:** Small image (38 MB), maintained, documents multipart and `PutBucketCors` as implemented.
- **Cons:** Requires layout assignment and key/bucket bootstrap before first use. AGPLv3.

**Recommendation:** **Option A (Chainguard MinIO, digest-pinned)** for the Compose dev service: the most operationally trivial candidate (one CORS env var, no init step), and it matches the C4 wording. Its weakness (archived upstream) is acceptable because the server is dev-only and the code depends only on the S3 API; Option B is the maintained fallback and swapping is a compose-and-env change. At implementation, validate a multi-part upload larger than the minimum part size against the chosen image.

**Decision:** A (Chainguard MinIO, digest-pinned)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Resumable upload protocol and handshake | A (S3 multipart, presigned parts) | **A** |
| TD-02 | Backend | Storage client, endpoints, key layout | A (AWS SDK v3, two endpoints) | **A** |
| TD-03 | Backend | Background job queue | A (pg-boss) | **A** |
| TD-04 | Repo-wide | Video worker topology | A (second entrypoint + compose service) | **A** |
| TD-05 | Backend | FFmpeg/ffprobe execution | A (spawn on presigned URL) | **A** |
| TD-06 | Backend | Public video identifier | A (crypto base62 `public_id`) | **A** |
| TD-07 | Backend | Streaming and download delivery | A (presigned GET) | **A** |
| TD-08 | Backend | Limits and accepted formats | A (MP4/WebM, 10 GiB) | **A** |
| TD-09 | Repo-wide | Object storage server image for Compose | A (Chainguard MinIO, digest-pinned) | **A** |
