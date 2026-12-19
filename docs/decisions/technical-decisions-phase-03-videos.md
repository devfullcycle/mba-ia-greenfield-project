---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-14
scope_description: "Backend foundation for video upload and processing: message queue technology, direct-to-storage resumable upload of files up to 10GB, object storage layout and URL signing, video worker runtime and FFmpeg integration, unique public video identifier, streaming/download delivery, and the video status lifecycle with failure handling."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the video module (pre-registration, upload orchestration, streaming/download endpoints), the object storage integration, the processing queue and the video worker, plus the new Compose services (object storage, queue broker, worker).
- `next-frontend/` — Frontend deferred: Phase 03 lists no screen capability in `docs/project-plan.md` (the video player and watch page belong to Fase 05). No open decision in this document. The only frontend-relevant contracts (upload handshake, streaming URL) are recorded as `Cross-layer` TDs below so the future frontend inherits them.

_Fixed by the project, not reopened here:_ the object storage technology is S3-compatible (`docs/diagrams/software-arch.mermaid` — "Object Storage: S3 or MinIO"), run locally as MinIO in Docker and swapped for AWS S3 in production. The decisions below cover **how** it is used, not **which** storage.

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the message queue as `TBD`. The API must publish a "process this video" job after an upload completes and a separate worker must consume it, with retries, so FFmpeg work never runs on the request path. The choice adds a new container to `compose.yaml`, new env keys (Joi schema + `.env.example`) and shapes the producer/consumer code on both the API and the worker.

**Options:**

### Option A: BullMQ on Redis (`@nestjs/bullmq` + `bullmq`)
- Redis-backed job queue with first-class NestJS integration (`BullModule.forRootAsync`, `registerQueue`, `@InjectQueue`, `@Processor` + `WorkerHost`). Jobs carry JSON payloads; retries (`attempts` + exponential `backoff`), deduplication via custom `jobId`, delayed jobs and `UnrecoverableError` are built in.
- **Pros:** Official NestJS recipe (docs.nestjs.com/techniques/queues) — same DI patterns already used for TypeORM/Mailer. Retries/backoff/idempotent `jobId` cover the failure-handling needs of TD-08 without custom code. Redis is a small, standard container (`redis:7-alpine`). Worker concurrency and graceful shutdown handled by the library.
- **Cons:** Adds Redis as new infrastructure (one more container and env group). Redis persistence must be configured (AOF) if jobs must survive a broker restart. At-least-once delivery — the processor must be idempotent.

### Option B: RabbitMQ (`amqplib` / `@golevelup/nestjs-rabbitmq`)
- AMQP broker with exchanges/queues; NestJS has a transport for it (`@nestjs/microservices`) and community wrappers. Retries are modelled with dead-letter exchanges + TTL queues.
- **Pros:** Mature broker, protocol-level acks, routing flexibility (fan-out to future consumers, e.g., notifications). Language-agnostic — a non-Node worker could consume it later.
- **Cons:** Heavier container and operational model. Retry/backoff/deduplication must be assembled manually (DLX + TTL + message ids). The `@golevelup` wrapper requires `@nestjs/common ^11.1.24`, above some installed ranges; the official microservices transport is RPC/event-oriented rather than a job queue. More moving parts for a single job type.

### Option C: pg-boss (PostgreSQL-backed queue)
- Job queue stored in PostgreSQL tables (`SKIP LOCKED`), reusing the existing `db` service. Retries, expiration and singleton jobs supported.
- **Pros:** No new infrastructure — reuses PostgreSQL 17 already in the stack. Transactional enqueue possible (job inserted in the same DB transaction as the status change).
- **Cons:** No official NestJS module (manual lifecycle wiring). Puts queue polling load on the primary database that also serves the API. Diverges from the architecture diagram, which models the queue as its own container — and the phase brief expects a real queue service alongside storage and worker.

**Recommendation:** **Option A (BullMQ on Redis)** — it is the queue the NestJS docs integrate natively (same `forRootAsync` + `ConfigType` pattern already used in phases 01–02), it delivers retries, backoff, `jobId` deduplication and unrecoverable errors out of the box (needed by TD-08), and Redis is a lightweight dedicated container matching the diagram's separate "Message Queue" box. RabbitMQ's routing power is unused with a single job type, and pg-boss would load the primary database with queue polling.

**Decision:** A (BullMQ on Redis)

**Libraries:** `@nestjs/bullmq@^11.0.5`, `bullmq@^5.81.0`

---

## TD-02: Large File Upload Strategy (up to 10GB)

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** `docs/project-plan.md` requires 10GB uploads "sem impactar a performance do sistema" and, in "Pontos de Atenção", that the upload "permita retomar em caso de falha de conexão". Streaming 10GB through the NestJS process would hold a request for hours and consume API bandwidth/memory. The upload handshake is a contract between the backend and the future frontend client (Cross-layer).

**Options:**

### Option A: S3 Multipart Upload with presigned part URLs (direct-to-storage)
- `POST` to the API pre-registers the video (draft) and calls `CreateMultipartUpload`; the API returns one presigned `UploadPart` URL per part. The client `PUT`s each part directly to the storage and keeps the returned `ETag`s; a final API call runs `CompleteMultipartUpload`. A resume endpoint lists already-uploaded parts (`ListParts`) and re-signs URLs for the missing ones.
- **Pros:** The file bytes never pass through the API — the API only signs URLs (milliseconds per request). Native S3 feature, identical on MinIO and AWS S3 (up to 10,000 parts, 5 GiB per part, 5 TiB per object). Resumable per part; parts can be uploaded in parallel. Uses only `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`.
- **Cons:** Multi-step handshake the client must implement (split file, PUT parts, collect ETags, complete). Storage CORS must expose `ETag` for browser clients. Abandoned uploads leave orphan parts (mitigated by a bucket lifecycle rule `AbortIncompleteMultipartUpload` in production).

### Option B: tus resumable protocol through the API (`@tus/server` + S3 store)
- The API hosts a tus endpoint; the client (e.g., `tus-js-client`/Uppy) sends `PATCH` chunks to the API, which forwards them to S3 via the tus S3 store.
- **Pros:** Standard resumable protocol with mature clients; resume handled by the protocol (`HEAD` for offset). Per-chunk upload keeps each request short.
- **Cons:** All 10GB still flow through the API process and its network — the exact load the plan asks to avoid; scaling uploads means scaling the API. Adds a protocol server mounted outside NestJS controllers (outside the global guard / filter conventions).

### Option C: Single presigned `PUT` URL
- The API returns one presigned `PutObject` URL and the client uploads the whole file in one request.
- **Pros:** Simplest handshake; bytes bypass the API.
- **Cons:** S3 caps a single `PUT` at 5 GiB — cannot satisfy 10GB. No resume: a dropped connection restarts from zero.

**Recommendation:** **Option A (multipart + presigned part URLs)** — it is the only option that keeps the 10GB transfer completely off the API (meeting "sem impacto na performance") while also delivering per-part resume, and it is portable between MinIO (dev) and S3 (prod) with no extra protocol server. The handshake cost lands on the future frontend, which can use a small part-uploader loop.

**Decision:** A (S3 multipart upload with presigned part URLs)

**Libraries:** `@aws-sdk/client-s3@^3.1190.0`, `@aws-sdk/s3-request-presigner@^3.1190.0`

**Revisions:**
- 2026-12-14 — `docs/diagrams/software-arch.mermaid` and `CLAUDE.md` must reflect the direct upload (Frontend → Object Storage: "Uploads parts (presigned)") and the API role reduced to signing/completing (resolves validation IC-2). Rationale: the diagram still declared `API → Storage: Uploads`, which contradicts this decision.

---

## TD-03: Object Storage Layout and URL Signing Endpoints

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Video originals and thumbnails must be stored with a predictable layout, and presigned URLs must be usable by two kinds of clients: containers on the Compose network (worker, API — host `minio`, per the Docker Networking rule) and the end-user's browser on the host machine (which cannot resolve `minio`). Bucket names, key layout and endpoint variables are cited by the Joi schema, `.env.example`, `compose.yaml` and the storage service — a cross-component contract.

**Options:**

### Option A: Single private bucket, per-video prefix, two signing endpoints
- One private bucket (`S3_BUCKET`, default `streamtube`). Keys: `videos/{videoId}/original{.ext}` and `videos/{videoId}/thumbnail.jpg`. All access is via short-lived presigned URLs. The API keeps two S3 clients: an internal one (`S3_ENDPOINT=http://minio:9000`) for server-side calls and worker reads, and a public one (`S3_PUBLIC_ENDPOINT`, e.g. `http://localhost:9000`) used only to sign URLs handed to browsers. The bucket is created idempotently on application bootstrap.
- **Pros:** Everything about one video lives under one prefix (trivial cleanup in later phases). Private bucket — access policy stays in the API (owner checks, ready-only playback). Two endpoints respect the Docker Networking rule while producing browser-reachable URLs. No extra init container.
- **Cons:** Two S3 client instances to configure. Thumbnails also go through presigned URLs (no permanent public URL / CDN-friendly path yet).

### Option B: Separate buckets per artifact (`videos` private, `thumbnails` public-read)
- Originals in a private bucket; thumbnails in a public-read bucket served by permanent URLs.
- **Pros:** Thumbnails are cacheable forever by URL; no signing per thumbnail render.
- **Cons:** Two buckets to provision and keep consistent; public bucket policy must be applied at startup (MinIO policy API) — more infra code. Thumbnails of draft/failed videos would be publicly reachable, leaking unpublished content before Fase 04 defines visibility.

**Recommendation:** **Option A** — one private bucket with a per-video prefix keeps all access decisions in the API (important while visibility rules are still a Fase 04 concern) and the dual-endpoint signing is the minimal way to honour the Docker Networking rule and still give browsers a reachable URL.

**Decision:** A (Single private bucket, per-video prefix, two signing endpoints)

**Libraries:** `@aws-sdk/client-s3@^3.1190.0`, `@aws-sdk/s3-request-presigner@^3.1190.0`

**Revisions:**
- 2026-12-14 — Storage integration tests and e2e tests run against the real MinIO service of `compose.yaml` (no filesystem adapter); `.claude/skills/testing-guide-nestjs-project/references/external-systems.md` is updated to say so (resolves validation IC-1). Rationale: multipart upload, presigned URLs and Range/206 are S3 behaviours a filesystem adapter cannot exercise.
- 2026-12-14 — Compose pins `minio/minio:RELEASE.2025-09-07T16-13-09Z`, the last community image published before MinIO moved to source-only distribution (Oct 2025); production swaps to AWS S3 via env only (resolves validation AMB-3). Rationale: a pinned tag keeps `docker compose up` reproducible now that `latest` is frozen.

---

## TD-04: Video Worker Runtime

**Scope:** Repo-wide

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The diagram defines a separate "Video Worker (FFmpeg)" container. It must reuse the entity model, config validation and storage client of the API, and must run under `docker compose up` alongside the API. This decides the code layout of `nestjs-project/` and the Compose topology.

**Options:**

### Option A: Same NestJS codebase, separate entrypoint and container
- A second bootstrap file (`src/worker.ts`) creates a standalone Nest application context (`NestFactory.createApplicationContext(WorkerModule)`) that registers only the BullMQ processor and its dependencies (TypeORM, storage, config). Compose runs it as its own service (`video-worker`) from the same image, with FFmpeg installed in the image.
- **Pros:** Reuses entities, config namespaces, Joi validation and the storage service with zero duplication. Independent process and container — CPU-heavy FFmpeg never competes with the API event loop, and the worker can be scaled separately (`docker compose up --scale video-worker=N`). One `package.json`, one test suite, one lint/tsc gate.
- **Cons:** The image carries FFmpeg even for the API container (bigger dev image). Shared codebase requires discipline so the worker module does not pull HTTP-only modules.

### Option B: BullMQ sandboxed processor inside the API process
- `registerQueue({ processors: [path] })` forks a child process per job from the API container.
- **Pros:** No extra container; crash isolation per job.
- **Cons:** Still consumes the API container's CPU/memory — contradicts the diagram's separate worker. NestJS DI is unavailable in sandboxed processors (per NestJS docs), so repositories/config must be rebuilt by hand.

### Option C: Standalone worker project (separate package/language)
- A new subproject (e.g., `video-worker/`) with its own manifest consuming the queue.
- **Pros:** Fully independent deployable; could use a different language/runtime.
- **Cons:** Duplicates entity/config/storage code or requires a shared package (monorepo tooling not decided). Second test/lint/tsc pipeline. Overkill for one job type.

**Recommendation:** **Option A** — a second entrypoint in the same NestJS project gives the diagram's separate worker container while reusing every module already validated in phases 01–02, and keeps a single Definition-of-Done pipeline.

**Decision:** A (Same NestJS codebase, separate entrypoint and container)

**Libraries:** —

---

## TD-05: Metadata Extraction and Thumbnail Generation (FFmpeg integration)

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker must read duration/format/stream metadata and grab one frame as a thumbnail from files of up to 10GB. Two orthogonal choices: how Node talks to FFmpeg, and how the binary reaches the file.

**Options:**

### Option A: Spawn `ffprobe`/`ffmpeg` directly, reading the object over HTTP via a presigned URL
- The worker signs an internal GET URL and passes it as FFmpeg input. `ffprobe -v error -print_format json -show_format -show_streams <url>` returns JSON metadata; `ffmpeg -ss <t> -i <url> -frames:v 1 -vf scale=… -f image2 pipe:1` returns a JPEG on stdout, which is uploaded with `PutObject`. FFmpeg's HTTP demuxer issues `Range` requests, so only headers/index and the frames near `t` are transferred.
- **Pros:** No 10GB download to worker disk — probe and thumbnail read a few MB. No third-party wrapper: `child_process.spawn` with argument arrays (no shell injection). FFmpeg comes from the OS package (`apt install ffmpeg`) in the image.
- **Cons:** Must parse `ffprobe` JSON and map exit codes/`stderr` to errors manually. Files whose index (`moov` atom) is at the end incur an extra range seek (still far below a full download).

### Option B: `fluent-ffmpeg` wrapper with full download to a temp file
- Download the object to the worker's local disk, then use `fluent-ffmpeg` (`ffprobe()`, `screenshots()`).
- **Pros:** Familiar fluent API, many examples.
- **Cons:** `fluent-ffmpeg` is flagged on npm as "Package no longer supported" (deprecated). A full 10GB download per job multiplies storage I/O and requires large ephemeral disk on the worker.

### Option C: `ffmpeg-static` / `ffprobe-static` npm binaries
- Ship FFmpeg binaries via npm packages instead of the OS package manager.
- **Pros:** No system package; binary version pinned in `package-lock.json`.
- **Cons:** Large binaries inside `node_modules` (shared with the API via the dev bind mount); postinstall downloads from GitHub; still needs a spawn layer (A) or a wrapper (B).

**Recommendation:** **Option A** — spawning the system `ffprobe`/`ffmpeg` on a presigned URL avoids an unmaintained wrapper and, crucially for 10GB files, avoids downloading the whole object: metadata and a single frame are fetched with range requests. Thumbnail frame: `min(10% of duration, 10s)`, scaled to 1280px width (JPEG).

**Decision:** A (Spawn system ffprobe/ffmpeg over a presigned URL)

**Libraries:** —

---

## TD-06: Unique Video URL Identifier

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** "Pontos de Atenção" asks for "uma URL curta e única que nunca conflite com outro vídeo". The identifier appears in every public route (`/videos/{id}`), in the DB (unique index) and in frontend links (Cross-layer).

**Options:**

### Option A: Expose the UUID primary key
- Routes use the existing `uuid` PK (`/videos/9b2f…`).
- **Pros:** Zero extra column; collision-free by construction.
- **Cons:** 36 chars — not "curta". Exposes the internal key; couples public URLs to the PK forever.

### Option B: Random 11-char base64url slug (`crypto.randomBytes`) with unique index + retry
- Generate 8 random bytes → 11-char `[A-Za-z0-9_-]` string (64 bits of entropy, YouTube-like). Store in `videos.slug` with a unique index; on the (astronomically rare) `23505` violation, regenerate and retry — the same pre-check + retry pattern used by `ChannelsService` for nicknames.
- **Pros:** Short, URL-safe, non-sequential (no enumeration of other users' uploads). No dependency — Node `crypto`. DB unique index makes "nunca conflite" a hard guarantee, not a probability.
- **Cons:** Extra column + index. Retry loop needed for correctness (rarely exercised).

### Option C: Sqids/Hashids encoding of a sequential number
- Add a serial column and encode it with `sqids`.
- **Pros:** Short, deterministic, no collision by construction.
- **Cons:** Decodable — reveals upload count/order; needs a serial column and a new dependency; alphabet/salt becomes a permanent contract.

**Recommendation:** **Option B** — a random 11-char base64url slug is short and non-enumerable, needs no new library, and the unique index plus retry gives a hard no-conflict guarantee. The slug is the only identifier exposed in `/videos/{slug}` routes; the UUID stays internal.

**Decision:** B (Random 11-char base64url slug with unique index + retry)

**Libraries:** —

---

## TD-07: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback must start without downloading the whole file — i.e., HTTP `Range` requests answered with `206 Partial Content` — and users must be able to download the file. The diagram already draws "Frontend → Object Storage: Streams", while the API owns access rules (only `ready` videos; owner-only for others).

**Options:**

### Option A: API authorizes, then redirects (`302`) to a short-lived presigned GET URL
- `GET /videos/{slug}/stream` checks access and answers `302 Location: <presigned URL>`. The browser/`<video>` element follows and sends `Range` requests straight to the storage, which answers `206 Partial Content`. `GET /videos/{slug}/download` does the same with `ResponseContentDisposition: attachment; filename="…"` signed into the URL.
- **Pros:** Matches the diagram (frontend streams from storage). Video bytes never traverse the API. Range/`206`, `Accept-Ranges`, `Content-Range` handled natively by S3/MinIO. Works unchanged with a CDN in front of S3 later.
- **Cons:** Presigned URLs are bearer links until they expire (kept short, e.g. 1h). Storage endpoint must be reachable from the client (see TD-03 public endpoint).

### Option B: API proxies bytes with Range support
- The API parses `Range`, calls `GetObject` with the same range and pipes the stream back with `206`.
- **Pros:** Single origin; access checked per request; URLs never leak.
- **Cons:** Every byte watched passes through the API — the bandwidth/CPU load the plan wants to avoid; long-lived connections on the API. Re-implements range parsing/validation already provided by the storage.

### Option C: HLS/DASH adaptive streaming (transcode to segments)
- The worker transcodes into multiple renditions + playlists; players fetch segments.
- **Pros:** Adaptive bitrate, best UX on poor networks.
- **Cons:** Transcoding 10GB inputs is orders of magnitude more CPU/storage than the phase requires (the plan asks for duration/metadata + thumbnail, not transcoding). Out of scope for Fase 03.

**Recommendation:** **Option A** — redirecting to a short-lived presigned URL gives true range-based streaming (`206`) and downloads served by the storage itself, keeps the API out of the data path, and follows the existing "Frontend → Object Storage: Streams" relation in the architecture diagram.

**Decision:** A (302 redirect to short-lived presigned GET URL)

**Libraries:** `@aws-sdk/client-s3@^3.1190.0`, `@aws-sdk/s3-request-presigner@^3.1190.0`

**Revisions:**
- 2026-12-14 — Access matrix (resolves validation AMB-2 and DG-1): `ready` videos are public — anyone, including anonymous users, may read metadata (`GET /videos/{slug}`), stream, download and fetch the thumbnail. `draft`/`processing`/`failed` videos are visible only to the owning channel's user; everyone else gets `404 VIDEO_NOT_FOUND`; the owner gets `409 VIDEO_NOT_READY` on stream/download/thumbnail of a non-ready video. To identify the owner on these `@Public()` routes, the global `JwtAuthGuard` attaches `request.user` when a valid bearer token is present on a public route and silently ignores missing/invalid tokens there (optional authentication). Rationale: the project overview allows anonymous watching; unpublished uploads must not leak.

---

## TD-08: Video Status Lifecycle and Processing Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The video row is created before any byte is uploaded (draft), moves to processing after the upload completes, and ends ready or failed. Statuses are read by the API (access rules), written by both API and worker, and exposed in API responses — a cross-component contract with the queue (TD-01) semantics (at-least-once delivery, retries).

**Options:**

### Option A: Status enum on `videos` + queue-native retries + terminal `failed`
- `status` enum `draft → processing → ready | failed`. `draft` at pre-registration; `processing` when the upload is completed and the job is enqueued (`jobId = video id` deduplicates re-sends); the worker writes metadata + thumbnail and sets `ready`. Transient errors are retried by the queue (3 attempts, exponential backoff); invalid media throws an unrecoverable error (no retry). On the final failure the worker sets `failed` and stores `processing_error`. Processing is idempotent (a `ready` video is skipped).
- **Pros:** Single source of truth in the row the API already reads. Retries/backoff come from the queue library. Idempotency + `jobId` dedupe make re-sending `complete` safe (client retry after a network error).
- **Cons:** No per-attempt history in the DB (attempt history lives in the queue while retained). A crash between "status=processing" commit and enqueue leaves a `processing` row without a job — mitigated by making `complete` re-enqueue idempotently when called again on a `processing` video.

### Option B: Separate `video_processing_jobs` table (attempt log) + status on video
- Each attempt inserts a row (started/finished/error); the video status is derived/updated from it.
- **Pros:** Full audit of attempts in SQL; easy operational dashboards.
- **Cons:** Second table + migration and dual writes per attempt; duplicates state the queue already keeps; not required by any capability of the phase.

**Recommendation:** **Option A** — the four-state enum maps 1:1 to the brief (rascunho → processando → pronto/erro), relies on the queue's retries instead of re-implementing them, and the idempotent `jobId` makes the upload-complete call safely retryable. Publication/visibility (`draft → published`) is a Fase 04 concern and will be modelled separately there.

**Decision:** A (Status enum + queue retries + terminal failed)

**Libraries:** —

**Revisions:**
- 2026-12-14 — `videos.status` models only the upload/processing lifecycle (`draft` = pre-registered, upload in progress). Publication/visibility (Fase 04 "Fluxo de rascunho → publicação") will be a separate attribute added in Fase 04 and does not reuse this enum (resolves validation AMB-1). Rationale: the two flows are orthogonal — a `ready` video can still be unpublished.

---

## TD-09: Upload Limits and Accepted Formats Policy

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The 10GB limit, the multipart part size and the presigned URL lifetimes are cited by the DTO validation, the storage handshake, the env schema and the future client. They must be fixed once.

**Options:**

### Option A: Fixed 10 GiB cap, 100 MiB parts, MIME allowlist, server-side size check on completion
- Max size `10 GiB` (10,737,418,240 bytes) validated on pre-registration (declared `file_size`) and re-checked with `HeadObject` before marking `processing` (actual size must equal the declared one). Part size `100 MiB` (≥ 5 MiB S3 minimum; 10 GiB → 103 parts, far under the 10,000 limit), configurable via env. Allowed `content_type`: `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska`. Upload URLs expire in 6h (re-signable via the resume endpoint); playback/download URLs expire in 1h.
- **Pros:** Declared size enables computing the part plan up front; the post-upload `HeadObject` check prevents clients from bypassing the cap. MIME allowlist rejects obvious non-video uploads before any byte is sent (FFmpeg remains the real validator).
- **Cons:** The client must know the file size before starting (always true for browser `File` objects).

### Option B: No declared size; per-part signing on demand with running total
- The client asks for part URLs as it goes; the server tracks uploaded bytes and aborts past 10 GiB.
- **Pros:** Supports unknown-length streams.
- **Cons:** More round-trips and server state; the cap is only enforced late; no up-front part plan for parallel uploads.

**Recommendation:** **Option A** — browser files always have a known size, so declaring it lets the API reject >10 GiB before any upload, return the full part plan for parallel PUTs, and verify the real object size with `HeadObject` before processing.

**Decision:** A (10 GiB cap, 100 MiB parts, MIME allowlist, size check on completion)

**Libraries:** —

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Message Queue Technology | BullMQ on Redis | A (BullMQ on Redis) |
| TD-02 | Cross-layer | Large File Upload Strategy (up to 10GB) | S3 multipart with presigned part URLs | A (S3 multipart upload with presigned part URLs) |
| TD-03 | Backend | Object Storage Layout and URL Signing Endpoints | Single private bucket + per-video prefix + dual endpoints | A (Single private bucket, per-video prefix, two signing endpoints) |
| TD-04 | Repo-wide | Video Worker Runtime | Same codebase, separate entrypoint and container | A (Same NestJS codebase, separate entrypoint and container) |
| TD-05 | Backend | Metadata Extraction and Thumbnail Generation | Spawn system ffprobe/ffmpeg over presigned URL | A (Spawn system ffprobe/ffmpeg over a presigned URL) |
| TD-06 | Cross-layer | Unique Video URL Identifier | Random 11-char base64url slug + unique index | B (Random 11-char base64url slug with unique index + retry) |
| TD-07 | Cross-layer | Streaming and Download Delivery | 302 redirect to presigned GET (storage serves 206) | A (302 redirect to short-lived presigned GET URL) |
| TD-08 | Backend | Video Status Lifecycle and Failure Handling | Status enum + queue retries + terminal failed | A (Status enum + queue retries + terminal failed) |
| TD-09 | Cross-layer | Upload Limits and Accepted Formats Policy | 10 GiB cap, 100 MiB parts, MIME allowlist | A (10 GiB cap, 100 MiB parts, MIME allowlist, size check on completion) |
