# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **MinIO:** `curl -sf http://localhost:9000/minio/health/live` — expect HTTP 200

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
- `video-worker` — same image as the API, runs `npm run start:worker:dev` (BullMQ consumer + FFmpeg). Starts with `docker compose up -d`; it is background infrastructure for the video pipeline, not the API server
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `redis` — Redis 7 (BullMQ backend), port `6379`
- `minio` — S3-compatible object storage (pinned `minio/minio:RELEASE.2025-09-07T16-13-09Z`), API port `9000`, console `9001`, user `streamtube` / password `streamtube-secret`. The bucket (`S3_BUCKET`) is created by the API/worker on startup
- `mailpit` — SMTP sink, UI on port `8025`

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs video-worker   # expect "Video worker started"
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
npm run start:worker:dev                 # Video worker in watch mode (output in dist-worker/) — normally run by the video-worker service
npm run start:worker                     # Run the compiled worker (dist/worker.js)

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
npm run migration:run                    # Apply TypeORM migrations
npm run openapi:export                   # Regenerate openapi.json (commit it when routes/DTOs change)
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

Video tests use the real `redis`, `minio` and FFmpeg binaries (no mocks for external systems in integration/e2e):

- Jobs are enqueued with the queue prefix `streamtube-test` (`TEST_QUEUE_PREFIX` in `src/test/video-test.helpers.ts`, applied by overriding `queueConfig.KEY`), so the running `video-worker` container never consumes test jobs. Tests that need a consumer start `WorkerModule`/`VideoProcessingModule` in-process.
- Inside the container `localhost:9000` is not MinIO, so tests sign "public" URLs with the internal endpoint (`testStorageConfig()` in `src/test/storage-test.helpers.ts`) and follow them with `fetch`.
- Test videos are generated on the fly with FFmpeg `lavfi` sources (`generateTestVideo()` in `src/test/video-fixture.helpers.ts`) — no binary fixtures in the repo.
- Tests use 5 MiB parts (`TEST_PART_SIZE`, the S3 minimum) to keep multipart uploads fast.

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

## Video Worker Build

`start:worker:dev` compiles with `tsconfig.worker.json` into `dist-worker/` (git-ignored) so its watch build never deletes the API's `dist/`. Both outputs are excluded in `tsconfig.json`/`tsconfig.build.json`. The `ffmpeg`/`ffprobe` binaries come from `Dockerfile.dev` (`apt install ffmpeg`).

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module
- Two entrypoints share the same code base: `src/main.ts` (HTTP API, `AppModule`) and `src/worker.ts` (video worker, `WorkerModule` via `createApplicationContext`, no HTTP). Shared root wiring lives in `src/config/config-module.options.ts`, `src/database/typeorm-root.module.ts` and `src/queue/bull-root.module.ts`
- Global `JwtAuthGuard`: routes are private by default; `@Public()` routes still receive `request.user` when a valid bearer token is sent (read it with `@OptionalUser()`), which is how owners see their own non-ready videos

### Videos (Fase 03)

- `src/videos/` — `VideosModule`: `Video` entity (`videos` table, status `draft → processing → ready | failed`), `VideoUploadsService` (pre-register + S3 multipart with presigned part URLs, resume via ListParts, complete + size check + enqueue), `VideosService` (access matrix and presigned playback URLs), `VideoProcessingProducer` (queue `video-processing`, job `video.process`, `jobId video-{id}`)
- `src/storage/` — `StorageModule`/`StorageService`: the only code that talks to S3/MinIO. Two clients: internal (`S3_ENDPOINT`) and public (`S3_PUBLIC_ENDPOINT`, used only to sign URLs for browsers)
- `src/video-processing/` — `VideoProcessingModule` (worker only): `FfmpegService` (spawns `ffprobe`/`ffmpeg` over a presigned URL), `VideoProcessingService` (idempotent `process`/`markFailed`), `VideoProcessor` (BullMQ `WorkerHost`, invalid media → `UnrecoverableError`)
- Endpoints: `POST /videos`, `GET /videos/:slug/upload`, `POST /videos/:slug/upload/complete` (authenticated); `GET /videos/:slug`, `/stream`, `/download`, `/thumbnail` (public; media routes answer `302` to a presigned storage URL, which serves `Range` with `206`)
- Limits: 10 GiB per file (`MAX_VIDEO_SIZE_BYTES`), part size `VIDEO_UPLOAD_PART_SIZE_BYTES` (min 5 MiB), MIME allowlist in `src/videos/videos.constants.ts`
- Decisions: `docs/decisions/technical-decisions-phase-03-videos.md`; plan: `docs/phases/phase-03-videos/`

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
