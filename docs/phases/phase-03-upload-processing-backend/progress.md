# phase-03-upload-processing-backend — Progress

**Status:** completed
**SIs:** 17/17 completed

### SI-03.1 — Fixar o baseline de Node do backend
- **Status:** completed
- **Tests:** no tests (infra); full suite 23/23 suites, 144/144 tests passing; `tsc --noEmit` exit 0
- **Observations:**
  - Dockerfile.dev → node:24.15-slim, package.json `engines` >=24.15 and `@types/node` ^24 edited; `package-lock.json` regenerated in the container (see below).
  - Docker up: image built on node:24.15 (`node --version` = v24.15.0), `npm install` in container done (`package-lock.json` regenerated, `@types/node` 24.19.4). `npx tsc --noEmit` exit 0.
  - (Historical, resolved below) first run was not green: 2 suites fail for environment/pre-existing reasons, not Node baseline: (a) `src/auth/auth.service.integration-spec.ts` — `secretOrPrivateKey must have a value` because `nestjs-project/.env` does not exist (only `.env.example`; `JWT_SECRET` unset in container); (b) `src/database/migrations.integration-spec.ts` — orphan enum `verification_tokens_type_enum` left in the dev DB after a prior run; the spec's `DROP TABLE` list does not drop enum types. Fix of (b) requires dropping that DB type, which was denied; needs user approval.
  - Created `nestjs-project/.env` from `.env.example` (gitignored). Its `MAIL_FROM` was unquoted (`<...>` breaks dotenv); quoted it locally as `MAIL_FROM="StreamTube <noreply@streamtube.com>"`. `.env.example` itself still has the unquoted line — out of scope for SI-03.1.
  - After `.env`: `src/openapi-export.integration-spec.ts` PASSES. `src/auth/auth.service.integration-spec.ts`: 4 of 30 fail — the `register` describe's `beforeAll` exceeds the 5s hook timeout, reproducible when run alone (`-t register`). Root cause found: the `register` `beforeAll` builds `MailModule`, and `MailerModule` (`@nestjs-modules/mailer` 2.3.4) does `require('preview-email')` on every transporter init, even without the `preview` option. `preview-email` pulls `pug`, `mailparser`, `nodemailer`, `open`, etc. A cold `require('preview-email')` inside Jest takes ~5.9 s per test file (measured; the `ds.initialize` and Nest compile of the rest take ms), which exceeds the 5 s hook timeout. Not related to the Node 24 baseline. Fix applied (A): `jest.mock('preview-email', () => ({}))` in `src/auth/auth.service.integration-spec.ts` with a comment explaining why. Result: 25/25 passing. Other specs that load the mailer (`mail.module.spec.ts`, `auth.module.spec.ts`, `users.module.spec.ts`, `test/*.e2e-spec.ts`) were not changed; they passed in the last full run.
  - Full serial run (`npm test -- --runInBand`): 22/23 suites and 143/144 tests pass. Only failure: `src/database/migrations.integration-spec.ts` on the orphan enum `verification_tokens_type_enum` (drop denied; needs user approval). `npx tsc --noEmit` exit 0.
  - Checked SI-02.4 (`CreateAuthTokens` migration + `migrations.integration-spec.ts`, commit 809057e): on a fresh throwaway database both tests pass (up creates tables and enum, down drops them). The orphan enum in the dev DB is leftover from a `synchronize` run (auth specs create the same enum type) that was not dropped by the migrations spec's `DROP TABLE` list. The preview-email mock does not touch this path.
  - Approved `DROP TYPE IF EXISTS verification_tokens_type_enum` on dev DB was attempted (without CASCADE): refused by Postgres, because `verification_tokens.type` depends on the enum. The enum is NOT orphan anymore: the migrations spec's `afterAll` re-applies migrations, which recreates the table and enum. CASCADE was not used (would drop the column). Root cause is recurring, not a one-off leftover: the spec's `beforeAll` drops the tables but not the enum, so every run after a migrated state fails with `already exists`. Fix needs a change to the SI-02.4 spec (drop the enum in `beforeAll`) — awaiting user authorization.
  - Observed: the Jest process does not exit on its own after the run (stays alive after the summary); needed a manual stop. Not investigated yet.
  - Final: SI-03.1 acceptance met (`node --version` v24.15.0; `tsc --noEmit` exit 0; `npm test -- --runInBand` 23/23 suites, 144/144 tests).
  - Test-infra fixes applied to get the suite green (outside the SI's own scope, approved by user): `.env` created locally (gitignored) with `MAIL_FROM` quoted; `jest.mock('preview-email')` in `auth.service.integration-spec.ts`; `DROP TYPE IF EXISTS` for `verification_tokens_type_enum` in `beforeAll` of `migrations.integration-spec.ts` (SI-02.4 spec). Dev DB `streamtube` was not otherwise touched.

### SI-03.2 — Migrar o backend para o Nest 12 e atualizar o baseline de dependências
- **Status:** completed
- **Tests:** no tests (infra); full suite 23/23 suites, 144/144 tests; e2e 52/52; `tsc --noEmit` exit 0; `npm run build` exit 0; `npm run lint` exit 0 (no errors, no warnings); `npm audit --audit-level=critical` exit 0; `npm ls @nestjs/core` = 12.6.3
- **Observations:**
  - Dependency migration committed in a0ae6e9; lint fixes committed in b968b92 (separate task within this SI).
  - `nest upgrade` could not run with the project's local v11 CLI (local bin takes precedence over the global one) and its schematic collection resolves to a dry run when given a path. Workaround: local `@nestjs/cli@^12`, then `nest upgrade` resolved `@nestjs/schematics` by name after `npm i --no-save @nestjs/schematics@^12 --legacy-peer-deps`. The first full install left an inconsistent `node_modules` (EACCES renaming a bind-mounted folder); it was removed and reinstalled, and `package-lock.json` was regenerated from `package.json`.
  - Upgrade did not bump `@nestjs/throttler` (no known v12 release to the schematic) nor `@nestjs-modules/mailer`; set manually to `@nestjs/throttler@^6.8.0` and `@nestjs-modules/mailer@^4` (runtime dependencies).
  - Upgrade wrote a stray NUL byte at the end of `src/app.module.ts`; removed.
  - `tsconfig.json`: `baseUrl` removed (deprecated in TS 6; `paths` now `./src/*`), `rootDir` added (`.` main, `./src` build), `strict: false` kept to preserve v11 behaviour. Note: `.claude/rules/typescript-strict.md` expects `strict`; left as-is by decision.
  - `preview-email` mock in `auth.service.integration-spec.ts` (SI-03.1 workaround for mailer 2) removed: mailer 4 no longer loads `preview-email`.
  - e2e: `ThrottlerStorage.storage.clear()` does not reset the private `hitExpirations` map in @nestjs/throttler 6.8; cleared through a typed cast in the e2e `beforeEach` (both describe blocks). Stale hits otherwise kept returning 429 across tests.
  - `auth.service.spec.ts` rewritten with typed mock variables (same 27 tests); `auth.service.integration-spec.ts` `revoked_at: null` in `findBy` replaced by `IsNull()` (TypeORM drops `null` in `where`).
  - Not reviewed in depth: the "retry padrão, erros tipados" adaptation of `src/mail/` (SI-03.2 technical action 3). Code compiles and the Mailpit integration tests pass without changes there.
  - `tsconfig.json` `paths` alias `@/*` is not used by any file; no runtime resolution configured (Jest `moduleNameMapper` / `dist` rewrite not set up).

### SI-03.3 — Infra: MinIO no compose e configuração de storage
- **Status:** completed
- **Tests:** env.validation unit (`src/config/env.validation.spec.ts`) + integration (`env.validation.integration-spec.ts`): 13 passing; `tsc --noEmit` exit 0; `npm run lint` exit 0 (no errors, no warnings); `docker compose config` parses. Infra acceptance: `minio` running; `minio-init` created bucket `streamtube-videos` (exit 0, verified via `mc ls`). Full suite is run in final verification.
- **Observations:**
  - Official `minio/minio`, `minio/mc` (Docker Hub) and `quay.io/minio/*` were denied for this account (`unauthorized`/`denied`), even after `docker login`. Switched to Chainguard images the user indicated: `chainguard/minio:latest` (server) and `chainguard/minio-client:latest` (`mc`).
  - Chainguard client has no `/bin/sh`, so `minio-init` is shell-free: `MC_HOST_local` env carries the credentials and `restart: on-failure:10` covers the race with server startup (no shell retry loop).
  - Implemented: `minio` (server + console 9001) and `minio-init` services in `compose.yaml` with volume `minio-data`; `src/config/storage.config.ts` (`registerAs('storage')`) registered in `app.module.ts`; Joi keys `STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_BUCKET` (required, URI for endpoints) and `STORAGE_REGION` (default `us-east-1`); documented in `.env.example`.
  - Image tags are `latest` (unpinned); pin a version once it is chosen.
  - Decision to confirm: TD-01 names MinIO; the container image is now Chainguard's build of MinIO (same server binary and S3 API). Recorded here, not in the TD.
  - Env var names were chosen by this SI (the plan fixes behaviour, not names): `STORAGE_*`.
  - `STORAGE_PUBLIC_ENDPOINT=http://localhost:9000` uses `localhost` on purpose: it is the browser-facing host used for presigned URLs (TD-02), not a service-to-service connection.
  - Joi `uri()` accepts `minio:9000` as a URI (scheme `minio:`), so the negative tests use scheme-less values (`minio`, `localhost`).
  - `.env.example` is updated, and the local gitignored `nestjs-project/.env` got the same storage block (needed for the app to boot with the new required keys).
  - `env.validation.integration-spec.ts` `requiredEnv` fixture gained the storage keys (otherwise its "accept" cases fail with the new required keys).

### SI-03.4 — Implementar o StorageService
- **Status:** completed
- **Tests:** 7 passing (`storage.service.integration-spec.ts` 6 + `storage.module.spec.ts` 1); `tsc --noEmit` exit 0; `npm run lint` exit 0; `npm audit --audit-level=critical` exit 0
- **Observations:**
  - Added `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` (^3.1179.0) via `npm install` in the container; `package.json` and `package-lock.json` updated.
  - Two S3 clients: the internal one (`STORAGE_ENDPOINT`) for server operations, and a public one (`STORAGE_PUBLIC_ENDPOINT`) used only to sign presigned URLs, so the signed host is the public one (TD-02).
  - `headObject` returns `null` only on 404; other errors propagate.
  - Integration tests reach presigned URLs by connecting to the internal endpoint while sending the public `Host` header (the header covered by the signature), since `localhost:9000` is not reachable from inside the container.
  - `StorageService` also exposes `abortMultipartUpload` and `listMultipartUploads` (TD-10 cleanup job, used in SI-03.17); covered by one integration test (abort + listing).
  - `npm run lint` (with `--fix`) reformatted the two new service files after the first test run; storage tests re-run green afterwards.

### SI-03.5 — Infra: Redis e fila BullMQ
- **Status:** completed
- **Tests:** 21 passing across `src/queue` and `src/config` (includes `queue.module.spec.ts` 1, `queue.module.integration-spec.ts` 2, and the new env validation cases); `tsc --noEmit` exit 0; `npm run lint` exit 0
- **Observations:**
  - Added `redis` (image `redis:7-alpine`, healthcheck `redis-cli ping`) to `compose.yaml`; `docker compose ps` shows it `running` and `healthy`.
  - Added `queue.config.ts` (`registerAs('queue')`); `REDIS_HOST` required and `REDIS_PORT` default 6379 in Joi; documented in `.env.example`. The local gitignored `.env` got the same block.
  - `QueueModule` registers the `video-processing` queue with `attempts: 3` and exponential `backoff` (1000 ms) via `queue.constants.ts`.
  - Installed `@nestjs/bullmq` 12.0.2 (aligned with Nest 12) and `bullmq` 6.7.10. Also installed `ioredis` 5.11.1 as a direct dependency: BullMQ loads it as an optional package, and without it the worker loops on "could not load the optional 'ioredis' package" and Jest never exits.
  - Existing env-validation fixtures gained `REDIS_HOST`, because it is now required.
  - Integration test waits by polling job state and re-reads the job after the state matches, so `returnvalue` is current.
  - Jest process hang observed in earlier SI-03.1 (`migrations` spec) is still uninvestigated; not related to this SI.


### SI-03.6 — Criar a entidade Video e a migration
- **Status:** completed
- **Tests:** 8 passing across `src/videos` (`video.entity.integration-spec.ts` 7, `videos.module.spec.ts` 1); `tsc --noEmit` exit 0; `npm run lint` exit 0
- **Observations:**
  - Migration generated via `npm run migration:generate` (`1795916413313-CreateVideosTable.ts`). Diff contained only the `videos` table. Applied, reverted and re-applied on the dev DB; `\d videos` matches the Data Model (unique `public_id`, index `(status, created_at)`, FK to `channels`).
  - Decision: `owner` is a `Channel` (FK `owner_id` → `channels.id`). The Data Model left it `_undetermined_`; the channel is the public identity that owns content. To confirm.
  - No inverse `Channel.videos` side: adding it would make the 11 specs that use `createTestDataSource` with `synchronize: true` on the shared DB need `Video` in their entity lists. Add it when a SI needs to list a channel's videos. This deviates from the "both sides of a relation" rule.
  - `public_id` is `varchar(16)`; TD-08 says ~11 characters, so 16 leaves room.
  - No default for `status`: the pre-cadastro sets it explicitly (in SI-03.8).
  - The video integration spec builds the schema from the migrations (`synchronize: false`), not from `synchronize`, to avoid racing with the migration on the shared dev DB.
  - Lint reformatted the generated migration (quotes and line breaks only; SQL unchanged).

### SI-03.7 — Implementar o fluxo de upload no VideosService
- **Status:** completed
- **Tests:** 32 passing across `src/videos` and `src/storage` (`videos.service.spec.ts` 10, `videos.service.integration-spec.ts` 7, `videos.module.spec.ts` 1, plus the SI-03.4 and SI-03.6 suites); `tsc --noEmit` exit 0; `npm run lint` exit 0
- **Observations:**
  - `nanoid` installed as `^3.3.20`, not v6: the project is CommonJS (no `"type": "module"`) and nanoid v6 is ESM-only, so `require` fails. `library-refs.md` already anticipated this.
  - New code `INVALID_PART_NUMBER` (400) for part numbers outside `1..partCount`. The Error Catalog has no code for this case; it has been added to the plan's Error Catalog.
  - Size mismatch moves the video `uploading → failed` with `failure_reason = 'UPLOAD_SIZE_MISMATCH'`. TD-07 does not list this transition explicitly; it is the only source of `failed` at this stage.
  - `complete` sets `uploaded` and enqueues `video.process`; `processing` is set by the worker (SI-03.12). If the enqueue fails after the save, the video stays `uploaded` with no job. Nothing recovers it yet; TD-10 cleanup (SI-03.17) must cover it.
  - `initUpload` aborts the multipart upload if saving the draft fails (compensation).
  - The service takes `channelId` as the owner. The controller in SI-03.8 must resolve the channel from the authenticated user.
  - Part size 16 MiB, so 10GB is 640 parts (S3 limit is 10000).
  - `public_id` generated with nanoid (11 characters, alphabet `[A-Za-z0-9]`).
  - Presigned-request helper moved from the SI-03.4 spec to `src/test/presigned-request.ts` so both integration specs share it.
  - The integration spec aborts multipart uploads left open under `videos/` in `afterAll`.

### SI-03.8 — Endpoint POST /videos
- **Status:** completed
- **Tests:** e2e `test/videos-init.e2e-spec.ts` 4 passing (spec `videos-init.plan.md`); full e2e 56/56; `src/channels` + `src/videos` 52/52; `tsc --noEmit` exit 0; `npm run lint` exit 0; `openapi.json` regenerated (`POST /videos` added, 82 lines added, nothing removed)
- **Observations:**
  - Owner resolution: the controller calls `ChannelsService.getByUserId(user.sub)` and passes the channel id to `VideosService`. Every registered user has a channel, so a miss is treated as an error (`CHANNEL_NOT_FOUND`, 404), which was not in the Error Catalog. Both `CHANNEL_NOT_FOUND` and `INVALID_PART_NUMBER` (from SI-03.7) are now in the plan's Error Catalog. SI-03.9 and SI-03.10 reuse the same lookup; if it grows, move it into a service.
  - Found by the e2e: `queueConfig` was never added to the `ConfigModule.forRoot` `load` list in `AppModule`, so the app did not boot. SI-03.5 tests loaded it explicitly, which hid this. Fixed.
  - `cleanAllTables` (shared test helper) now deletes `videos` before `channels`, guarded by `to_regclass('public.videos')` so it works where the table does not exist. Without this, leftover video rows broke the channel specs with an FK violation.
  - The e2e aborts multipart uploads left under `videos/` in `afterAll`.
  - The OpenAPI document declares the 400 and 401 responses; no 404, because `CHANNEL_NOT_FOUND` is an internal inconsistency, not a client error.

### SI-03.9 — Endpoint POST /videos/:publicId/part-urls
- **Status:** completed
- **Tests:** e2e `test/videos-part-urls.e2e-spec.ts` 5/5 passing (spec `videos-part-urls.plan.md`); `tsc --noEmit` exit 0; `npm run lint` exit 0; `openapi.json` regenerated (`POST /videos/{publicId}/part-urls` added, 188 lines added, nothing removed)
- **Observations:**
  - The route returns `200`, not `201`, as the spec requires; the OpenAPI document declares 200, 400, 401, 404 and 409.
  - The controller resolves the channel with `ChannelsService.getByUserId`, the same as `POST /videos`. `VideosService.getPartUrls` returns `VIDEO_NOT_FOUND` for both a missing video and one owned by another channel, so the response does not reveal which.
  - The e2e checks that each URL carries a `partNumber=` query parameter. It does not sign or PUT a real part; the presigned-host behaviour is covered by the SI-03.4 integration spec.
  - Tests must run through `npm run test:e2e` (it sets `--experimental-vm-modules`). Calling `npx jest --config ./test/jest-e2e.json` directly fails with an ESM error.

### SI-03.10 — Endpoint POST /videos/:publicId/complete
- **Status:** completed
- **Tests:** e2e `test/videos-complete.e2e-spec.ts` 6/6 passing (spec `videos-complete.plan.md`); `tsc --noEmit` exit 0; `npm run lint` exit 0; `openapi.json` regenerated (`POST /videos/{publicId}/complete` added, 304 lines added, nothing removed)
- **Observations:**
  - The route returns `202`, as the spec requires. The OpenAPI document declares 202, 400, 401, 404, 409 and 422 (`UPLOAD_SIZE_MISMATCH`).
  - The success test uses real MinIO: it requests part 1 with `part-urls`, sends a 5 MiB body, and completes with the returned etag. It then checks that the `video-processing` queue holds one `video.process` job with `videoId` equal to the row id. The queue is drained in `beforeEach`.
  - The mismatch test uploads 1 MiB against a 5 MiB declaration. S3 accepts a single part below 5 MiB because it is the last part, so the stored size is the real mismatch.
  - A second `complete` returns `409` before any storage call, because the status check runs first.
  - `StorageService` does not expose the endpoint, so the e2e reads it from `storageConfig.KEY`. The integration spec already does the same.
  - The enqueue-after-save gap from SI-03.7 still applies: a failed enqueue leaves the video `uploaded` with no job. Not covered by this SI; it belongs to the cleanup in SI-03.17.

### SI-03.11 — Infra: worker de vídeo em container próprio
- **Status:** completed
- **Tests:** `src/worker/worker.module.spec.ts` 1 passing (compile test); e2e full 67/67 passing; `src/videos/videos.module.spec.ts` still passing; `tsc --noEmit` exit 0; `npm run lint` exit 0; `openapi.json` unchanged in this SI
- **Observations:**
  - Config and database wiring moved out of `AppModule` into `src/core/core.module.ts` (`CoreModule`), imported by both `AppModule` and `WorkerModule`, so the two processes cannot drift. The e2e suite (67/67) confirms the API boots the same way.
  - `WorkerModule` also imports `UsersModule`, which the plan did not list. `Channel` has a relation to `User`, and TypeORM `autoLoadEntities` only loads entities of imported modules, so without it the worker fails at DataSource init (`Entity metadata for Channel#user was not found`). The compile test caught it.
  - `WorkerModule` imports `VideosModule`, so its controller is instantiated in the worker context. No route is mounted, since there is no HTTP server, but the module still carries HTTP code. This is the cost TD-04 already names.
  - `Dockerfile.worker` uses the same base as `Dockerfile.dev` (`node:24.15-slim`) plus `ffmpeg` (ffmpeg 5.1.9 in the image, ffprobe included). The container's CMD is the same idle `tail -f` as the dev image, so the worker process is started explicitly with `npm run start:worker`. That process is not started yet; there is no processor until SI-03.12.
  - The `video-worker` container is running (idle), to satisfy the acceptance criteria; no application process was started in it.
  - `start:worker` runs `nest start --entryFile worker/main-worker`. The flag was checked with `nest start --help`; the script itself was not run in this SI.
  - SI-03.12 must register the `@Processor` in `WorkerModule` (or a module it imports) for the queue to be consumed.

### SI-03.12 — Processar o vídeo: metadados e thumbnail
- **Status:** completed
- **Tests:** processor unit 6/6 (`nestjs-api`); media integration 5/5 and processor integration 3/3 (`video-worker`, through `npm run test:worker`); API unit+integration 199/199 and e2e 67/67 on `streamtube_verify`; `tsc --noEmit` exit 0; `npm run lint` exit 0; `openapi.json` unchanged in this SI (304 lines from SI-03.10)
- **Observations:**
  - Dev DB orphan (`videos` table and `videos_status_enum` with no `migrations` row): root cause found in SI-03.13. `migrations.integration-spec.ts` dropped `users`, `channels`, token tables and `migrations` and re-applied only two migrations, so `videos` and its enum survived without their migration record. Fixed in SI-03.13. The orphan on the dev DB `streamtube` was not touched; the SI-03.12 suite was verified on `streamtube_verify`.
  - The integration specs that need ffmpeg run in `video-worker` (`npm run test:worker`). The API image has no ffmpeg, so `testPathIgnorePatterns` in the API Jest config excludes `src/worker/**/*.integration-spec.ts`.
  - The worker reads the original through a presigned GET signed for the internal endpoint (`StorageService.getInternalObjectUrl`). ffprobe and ffmpeg read it over HTTP with range requests, so the 10GB file is never downloaded whole. The thumbnail is written with `putObject` (`videos/{publicId}/thumbnail.jpg`).
  - Idempotency: `startProcessing` returns null for `ready` and `failed` videos, so a repeated job does nothing. A video already in `processing` is treated as a retry. The thumbnail key is fixed, so a second write overwrites the same object. The re-run test through the real queue confirms the metadata and thumbnail are unchanged.
  - Failure: `@OnWorkerEvent('failed')` marks the video failed only when `attemptsMade` reaches `attempts` (3). The integration test through the real queue asserts `attemptsMade === 3` and `failure_reason = NOT_A_VIDEO`.
  - Failure codes: `NOT_A_VIDEO` (ffprobe exits non-zero or finds no video stream), `FFMPEG_FAILED`, `MEDIA_TIMEOUT`, and `PROCESSING_ERROR` for errors outside the media tools. A non-video file retries twice before it is failed. Throwing `UnrecoverableError` for `NOT_A_VIDEO` would skip the retries; not done here, to keep one failure path.
  - `VideosService` gained `startProcessing`, `completeProcessing` and `failProcessing`; the processor uses them and `VideosModule` exports the service. The storage key helpers moved to `videos.storage-keys.ts`.
  - The processor is registered in `WorkerModule`, so the worker container now consumes the queue when it runs `npm run start:worker`. It is still not started in the container.

### SI-03.13 — Implementar leitura e URLs de reprodução no VideosService
- **Status:** completed
- **Tests:** `videos.playback.spec.ts` 12/12; `videos.playback.integration-spec.ts` 5/5 (MinIO serves the stream URL with `206` and `Content-Range`, the download URL with `Content-Disposition: attachment`); full API suite 217/217 (36 suites, `--runInBand`), e2e 67/67, worker 8/8, all on `streamtube_verify`; `tsc --noEmit` exit 0; `npm run lint` exit 0; `openapi.json` unchanged
- **Observations:**
  - `VideosService` gained `getVideo`, `getStreamUrl` and `getDownloadUrl`, all scoped to the owner channel (`VIDEO_NOT_FOUND` otherwise). New `VideoNotReadyException` (`VIDEO_NOT_READY`, 409, per the SI-03.14 to SI-03.16 contracts).
  - Stream and download URLs live 3600 s (`PLAYBACK_URL_EXPIRES_IN_SECONDS`), returned as `expiresInSeconds`. The plan does not fix a value; 3600 is a choice, to cover a long playback before the client renews.
  - The download filename is the `publicId`, with no extension, because the content type is not stored on the video. If the browser should save `.mp4`, the entity needs the content type; not done here.
  - `getVideo` signs the thumbnail URL only when `thumbnail_key` is set, so it is `null` while the video is uploading or processing.
  - Root cause of the dev DB orphan found: `migrations.integration-spec.ts` was stale after SI-03.6. It now includes `CreateVideosTable` and `videos`, drops tables one at a time (concurrent `DROP ... CASCADE` deadlocked once `videos` referenced `channels`), drops `videos_status_enum`, and leaves the DB fully migrated. Its tests: 3 now (apply 3 migrations and 5 tables; revert `videos` and its enum; revert the token tables).
  - Running the suite against the dev DB `streamtube` will now remove the orphan through that spec (0 rows in `videos`). I did not run it there; your call.
  - Stale Jest processes from earlier runs (some hours old) were still alive in `nestjs-api` and had stalled new runs; they were killed. Likely a source of the earlier hang on the migrations spec.

### SI-03.14 — Endpoint GET /videos/:publicId
- **Status:** completed
- **Tests:** e2e `test/videos-get.e2e-spec.ts` 4/4 (spec `videos-get.plan.md`); full e2e 71/71 on `streamtube_verify`; `tsc --noEmit` exit 0; `npm run lint` exit 0; `openapi.json` regenerated (`GET /videos/{publicId}` added, 388 lines in total versus the base, nothing removed)
- **Observations:**
  - The route returns `200` with `publicId`, `status`, `durationSeconds`, `metadata` and `thumbnailUrl`; the last three are `null` while the video is processing. The OpenAPI document declares 200, 401 and 404.
  - The e2e creates the videos directly in the database (status `ready` or `processing`) and stores a real thumbnail in MinIO, so it does not depend on the worker.
  - The e2e asserts that `thumbnailUrl` contains the thumbnail key; it does not fetch the URL (the fetch is covered by the SI-03.13 integration spec).

### SI-03.15 — Endpoint GET /videos/:publicId/stream-url
- **Status:** completed
- **Tests:** e2e `test/videos-stream-url.e2e-spec.ts` 4/4 (spec `videos-stream-url.plan.md`); full e2e 75/75 on `streamtube_verify`; `tsc --noEmit` exit 0; `npm run lint` exit 0; `openapi.json` regenerated (`GET /videos/{publicId}/stream-url` added, nothing removed)
- **Observations:**
  - The route returns `200` with `url` and `expiresInSeconds`; the OpenAPI document declares 200, 401, 404 and 409.
  - The e2e fetches the returned URL from MinIO with `Range: bytes=0-99` and asserts `206` with 100 bytes. The storage object is a real 200-byte file, not a video; the URL does not depend on the content.
  - The e2e creates the `ready` and `processing` videos directly in the database, so it does not depend on the worker.

### SI-03.16 — Endpoint GET /videos/:publicId/download-url
- **Status:** completed
- **Tests:** e2e `test/videos-download-url.e2e-spec.ts` 4/4 (spec `videos-download-url.plan.md`); full e2e 79/79 on `streamtube_verify`; `tsc --noEmit` exit 0; `npm run lint` exit 0; `openapi.json` regenerated (`GET /videos/{publicId}/download-url` added, nothing removed)
- **Observations:**
  - The route returns `200` with `url` and `expiresInSeconds`; the OpenAPI document declares 200, 401, 404 and 409.
  - The e2e fetches the URL from MinIO and asserts `200`, a `Content-Disposition` starting with `attachment`, and a body equal to the stored object.
  - The downloaded file is named after the `publicId`, with no extension (see SI-03.13).

### SI-03.17 — Job de limpeza de uploads abandonados e vídeos com falha
- **Status:** completed
- **Tests:** `cleanup.service.spec.ts` 9/9; `cleanup.scheduler.spec.ts` 1/1; processor spec 9/9; `cleanup.service.integration-spec.ts` 8/8 (Postgres and MinIO real); worker integration 10/10 in `video-worker` (scheduler registered in Redis; `video.cleanup` consumed through the real queue); storage integration 7/7 (new test for partial prefix); env validation 13/13; full API suite 236/236 (39 suites, `--runInBand`), e2e 79/79, all on `streamtube_verify`; `tsc --noEmit` exit 0; `npm run lint` exit 0; `openapi.json` unchanged
- **Observations:**
  - Bug found in `StorageService.listMultipartUploads` (SI-03.4): MinIO matches the `Prefix` parameter against the whole key only, so a partial prefix such as `videos/` returned nothing, while no prefix lists everything. Fixed by listing without the prefix and filtering by `startsWith` in the service, so it behaves the same on MinIO and S3. A new storage integration test covers it.
  - Consequence of that bug: the `afterAll` cleanups in the earlier integration and e2e specs (they list by `videos/`) never aborted anything, and about 70 incomplete multipart uploads had piled up in the dev bucket. With the fix, the next runs aborted them; the bucket has 0 pending uploads now.
  - `CleanupService.run(now)` aborts every multipart upload older than the minimum age (including those with no video row), then removes `failed` videos by `updated_at` and `uploading` videos by `created_at`, deleting the original and thumbnail objects before the row. If an object delete fails, the row stays and the next run retries. Videos `ready`, `uploaded` and `processing` are never touched.
  - Configuration: `CLEANUP_INTERVAL_MS` (default 1 hour) and `CLEANUP_MIN_AGE_MS` (default 24 hours), validated with Joi (minimum 1000 ms), exposed by `queueConfig`, listed in `.env.example`. The defaults are my choice; the plan does not fix them.
  - The worker registers the scheduler with `upsertJobScheduler('video-cleanup', { every })` in `CleanupScheduler` (`OnApplicationBootstrap`). The upsert keeps one scheduler across restarts and across several worker containers. `video.cleanup` runs in the same processor as `video.process`, which now dispatches by job name; `onFailed` ignores a failed cleanup job instead of trying to fail a video.
  - Requeue (approved after the first report): `CleanupService` also queues `video.process` for videos left in `uploaded` for longer than the minimum age, which covers the enqueue-after-save gap from SI-03.7. `completeUpload` and the cleanup now use one fixed job id per video (`video-process-{videoId}`, no `:` because BullMQ rejects it), so a video whose job still exists is not queued twice, while a job that was never queued or was removed is created again. Tests: unit 3, integration 2 (job queued once; two runs leave one job).
  - The integration test moves the clock by passing `now` to `run`, because a multipart upload cannot be aged in MinIO; database rows are aged with SQL.
  - The worker process is still not started in the container; the scheduler and the consumer run in the worker integration spec through `createApplicationContext(WorkerModule)`.

## Final verification

Run on the dev database `streamtube` (default `DB_DATABASE`), after the migrations spec had cleaned the orphan.

- Unit and integration (`npm test -- --runInBand`): 241/241, 39 suites. This command covers both suffixes, so `npm run test:integration` was not run separately.
- E2E (`npm run test:e2e -- --runInBand`): 79/79, 9 suites.
- Worker integration (`npm run test:worker`, in `video-worker`): 10/10, 2 suites.
- `npx tsc --noEmit`: exit 0. `npm run lint`: exit 0, no errors or warnings. `npm run build`: exit 0.
- `openapi.json`: regenerated; the video endpoints added, nothing removed.

Follow-ups and decisions recorded for the user:
- Dev DB: the `videos` table had 1 leftover test row (not 0) when the migrations spec dropped it. The orphan is gone and `CreateVideosTable` is registered.
- `nestjs-project/tsconfig.build.tsbuildinfo` was generated by `npm run build` and is untracked; it is not in `.gitignore`. Left out of the commit; adding it to `.gitignore` is a separate change.
- Chainguard MinIO image and unpinned `latest` tags (SI-03.3), `nanoid` v3 instead of v6 (SI-03.7), the video owner being a Channel (TD-07 left it open) and the download filename without extension (SI-03.13) remain choices to confirm.
- Out-of-scope items noted earlier: `.env.example` `MAIL_FROM` quoting; `tsconfig` `paths` `@/*` unused.

## Changes after the first commits (review round)

Requested by the user after `9932ccc` and `81943ba`; verified again on the dev database.

- **Download file name:** `POST /videos` accepts an optional `fileName`. The video stores it in the new `original_filename` column (migration `AddOriginalFilenameToVideos`, generated with the CLI). The download is named `{name}-{publicId}.{extension}`, or `{publicId}` alone without `fileName`. The header carries a plain ASCII `filename` and an RFC 5987 `filename*`, so accents survive. The name is sanitized (last path segment, no quotes or control characters, at most 255 characters). The plan's `POST /videos` contract and `Video` table were updated with the user's approval. This replaces the earlier observation that the file had no extension.
- **MinIO images:** pinned by digest in `compose.yaml` (`chainguard/minio` and `chainguard/minio-client`), because the free Chainguard tier only publishes `latest`. `*.tsbuildinfo` is now in `nestjs-project/.gitignore`.
- **Decisions the user settled:** owner is a Channel, `nanoid` v3, and the cleanup defaults (1 hour interval, 24 hours minimum age) stay as they are; the download name is the item above.
- **README:** `nestjs-project/README.md` was rewritten with every endpoint, the manual test commands (`curl`) and the full upload-to-download flow.
- **Re-verification:** unit and integration 256/256 (40 suites), e2e 79/79, worker 10/10, `tsc`, lint and `build` exit 0.
- **Editor lint report:** the user saw `no-unsafe-call` ("type that could not be resolved") in `videos.playback.integration-spec.ts` and other files of the videos module. `eslint` with the project config and TypeScript 6.0.3 reports none, and `tsc --noEmit` passes. The only lint finding was a prettier formatting error in a new file, fixed. The Nest 12 packages are ESM-only (`"type": "module"`) in a CommonJS project, so the editor's TypeScript server must be the workspace one (6.x) to resolve them; an older bundled one would turn those imports into `error` types. Not changed in the repo; see the report.
- **Open item (pre-existing):** in the exported `openapi.json` every DTO schema has empty `properties` (`RegisterDto` too), because `npm run openapi:export` runs through `ts-node` without the Swagger CLI plugin. The live Swagger at `/api/docs` is correct. This also means `fileName` is not in the exported file.
