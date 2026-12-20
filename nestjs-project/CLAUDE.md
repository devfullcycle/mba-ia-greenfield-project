# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **MinIO:** `docker compose ps minio` shows `healthy`, and `minio-init` exited with code `0` (bucket created)
- **Video worker:** `docker compose logs video-worker` contains `Video worker started`

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`; also hosts the pg-boss queue (schema `PG_BOSS_SCHEMA`, default `pgboss`)
- `mailpit` — SMTP sink, ports `1025` (SMTP) and `8025` (web UI)
- `minio` — S3-compatible object storage, ports `9000` (S3 API) and `9001` (console), image `cgr.dev/chainguard/minio`
- `minio-init` — one-shot that creates the `S3_BUCKET` bucket (idempotent) and exits
- `video-worker` — video processing worker (FFmpeg), no published port; built from `Dockerfile.worker.dev`

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

**Video worker and tests:**
- The FFmpeg-dependent suite (`video-processing.handler.integration-spec.ts`) is skipped in `nestjs-api`, whose image has no FFmpeg. Run the worker tests inside the worker container: `docker compose exec video-worker npx jest src/worker --runInBand`.
- Tests share the database with the running worker but **not the queue**: `src/test/setup-env.ts` (loaded by both Jest configs) sets `PG_BOSS_SCHEMA=pgboss_test`, while the worker polls the default `pgboss` schema. The full suite (`npm test`, `npm run test:e2e`) therefore runs with the whole Compose stack up; never point the tests at the worker's schema, or the worker will consume and process the jobs the tests enqueue.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Videos (Phase 03)

Decisions: `docs/decisions/technical-decisions-phase-03-videos.md`. Plan and progress: `docs/phases/phase-03-videos/`.

### Modules and processes

| Path | Role | Loaded by |
|---|---|---|
| `src/storage/` | `StorageService`: S3 client (AWS SDK v3) for multipart upload, presigned URLs, head/put/delete. Two endpoints: `S3_ENDPOINT` (internal, `http://minio:9000`) and `S3_PUBLIC_ENDPOINT` (host-facing, used only to sign URLs handed to clients) | API + worker |
| `src/queue/` | `QueueService` wrapping pg-boss: queue creation on startup, `sendInTransaction` (enqueue inside a TypeORM transaction), `work`, `workWithMetadata`, `schedule` | API + worker |
| `src/videos/` | `VideosModule`: HTTP endpoints, draft creation, part signing, upload finalize, read/playback/download URLs | API only |
| `src/worker/` + `src/worker.ts` | `WorkerModule` in a standalone Nest application context (no HTTP listener): job handlers and FFmpeg services | worker only |
| `src/database/typeorm-options.ts` | TypeORM options shared by `AppModule` and `WorkerModule` | API + worker |

The worker compiles to `dist-worker/` (`tsconfig.worker.json`, `npm run build:worker`) and runs with `exec node dist-worker/worker` under tini, so SIGTERM reaches it and pg-boss stops cleanly. It does **not** watch files: after changing worker code, run `docker compose restart video-worker`. Only `Dockerfile.worker.dev` installs `ffmpeg`/`ffprobe`; the API image has none.

### Upload flow (never through the API)

The file bytes go straight from the client to MinIO with presigned S3 multipart URLs; the API only signs and verifies.

1. `POST /videos/uploads` — validates size (≤ 10 GiB) and format (`video/mp4` + `.mp4`, `video/webm` + `.webm`), creates the draft row (`uploading`), starts the multipart upload and returns `public_id`, `part_size_bytes` (16 MiB) and `part_count`.
2. `POST /videos/:public_id/upload/parts` — signs up to 100 `UploadPart` URLs per request (valid 1 h).
3. The client `PUT`s each part to MinIO.
4. `POST /videos/:public_id/upload/complete` — completes the multipart upload, checks the object with `HeadObject`, then in **one transaction** sets the video to `processing` and enqueues the `video-processing` job.

Reference client: `scripts/upload-video.mjs`. It runs on the **host** (it reads a local file and talks to `localhost`). This is the only exception to the container-only rule, and it is documented in `README.md`.

### Read endpoints

- `GET /videos/:public_id` — metadata, status and a presigned thumbnail URL.
- `GET /videos/:public_id/playback` — presigned GET URL (2 h); S3 range requests give progressive streaming.
- `GET /videos/:public_id/download` — presigned GET URL (15 min) with `Content-Disposition: attachment`.

All video endpoints require JWT (global guard) and are **owner-only** in Phase 03 (ambiguity `AMB-1` in `validation.md`, resolved by `TD-14`; public visibility arrives in Phase 04). A malformed `public_id`, a missing video and another user's video all answer `404 VIDEO_NOT_FOUND`. `public_id` is 11 base64url characters, unique in the database, with retry on collision.

### Status lifecycle

`uploading → processing → ready | failed` (`videos.processing_status`). `uploading` is the draft state. Per `TD-10`, the processing status is the system lifecycle only; the publication status (user decision) is a separate field that Phase 04 adds. `failure_reason` records why a video failed:

| Reason | Set by |
|---|---|
| `UNSUPPORTED_FORMAT` | worker: codecs outside the allowlist (mp4: H.264/AAC; webm: VP8/VP9/AV1 with Opus/Vorbis) |
| `CORRUPT_FILE` | worker: ffprobe cannot read the file |
| `PROCESSING_FAILED` | DLQ handler, after the retries are exhausted |
| `UPLOAD_INCOMPLETE` | reconciliation sweep, for a draft still `uploading` after 24 h |

Every worker status change is a conditional update (`WHERE processing_status = <expected>`), so duplicated or late jobs are no-ops.

### Queues (pg-boss)

| Queue | Producer | Consumer |
|---|---|---|
| `video-processing` (`{ video_id }`, 2 retries with backoff, 2 h expiry, 120 s heartbeat) | API, on complete | `VideoProcessingHandler`: ffprobe → allowlist → thumbnail (`ffmpeg`, frame at 10% of the duration) → `ready` |
| `video-processing-dlq` | pg-boss, after the retries | `VideoProcessingDeadLetterHandler` → `failed` / `PROCESSING_FAILED` |
| `video-upload-reconcile` | pg-boss cron `0 * * * *` (UTC) | `UploadReconciliationHandler` → `failed` / `UPLOAD_INCOMPLETE` and aborts the multipart upload |

Error handling in the worker: a `PermanentMediaError` marks the video `failed` and completes the job; any other error is rethrown so pg-boss retries it and, at the end, sends it to the DLQ.

### Storage layout

- Original: `videos/{video.id}/original`
- Thumbnail: `videos/{video.id}/thumbnail.jpg`

Abandoned multipart uploads are cleaned by the hourly reconciliation (primary mechanism) and, as a fallback, by MinIO's `MINIO_API_STALE_UPLOADS_EXPIRY=48h`. MinIO ignores the S3 `AbortIncompleteMultipartUpload` lifecycle action, so that rule only applies to production S3.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
