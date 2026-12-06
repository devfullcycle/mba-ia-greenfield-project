# phase-03-upload-processing-videos — Progress

**Status:** completed
**SIs:** 14/14 completed

### SI-03.1 — Dependências, config `storage` e serviço de storage no Compose
- **Status:** completed
- **Tests:** no tests
- **Observations:**
  - Chainguard MinIO fixado por digest `sha256:3afa53f9…6627e` (`RELEASE.2026-11-23`); roda com `user: "0"` sobre o bind mount `./minio:/data`, e `/minio/` foi adicionado ao `.gitignore` do `nestjs-project` para não versionar dados.
  - `.env` local (ignorado pelo git) recebeu as variáveis `STORAGE_*`; `STORAGE_ACCESS_KEY`/`STORAGE_SECRET_KEY` são obrigatórias no Joi, então outros ambientes precisam defini-las.
  - Além do plano, adicionei `STORAGE_CORS_ALLOW_ORIGIN` (default `http://localhost:3001`) lida só pelo `compose.yaml` para `MINIO_API_CORS_ALLOW_ORIGIN`.
  - `npm run lint` já falhava antes do SI (150 erros / 40 warnings em arquivos de teste, mesma contagem sem as mudanças); os arquivos tocados passam no ESLint.

### SI-03.2 — StorageModule com cliente S3 e URLs pré-assinadas
- **Status:** completed
- **Tests:** 6 passing (5 integration, 1 unit)
- **Observations:**
  - `StorageService` is not imported by `AppModule`; it is only exported by `StorageModule` for the videos module (SI-03.5+) to import.
  - The integration spec sets `STORAGE_PUBLIC_ENDPOINT` to the internal endpoint (`http://storage:9000`) so presigned URLs are fetchable from inside the container; the public-host assertion uses a separate module with a different host.
  - Added `presignListParts`/`presignAbortMultipartUpload` coverage (list + abort via presigned URLs) beyond the listed acceptance criteria.

### SI-03.3 — Entidade Video, gerador de `public_id` e migration
- **Status:** completed
- **Tests:** 5 passing (3 integration entity, 2 unit); migrations spec 2 passing
- **Observations:**
  - `Video` has a many-to-one to `Channel` with no inverse side, so `Channel` is untouched; `VideosModule` is registered in `AppModule`.
  - `bigint`/`numeric` columns are typed as `string` (driver behaviour); response DTOs must convert.
  - `cleanAllTables` now also clears `videos` (when the table exists) because of the FK to `channels`.
  - `migrations.integration-spec.ts` now expects 3 migrations/`videos` and also drops enum types in `beforeAll`; without that it failed with `type already exists` whenever the DB had leftover enums.
  - Migration `1796588012590-CreateVideos` generated via CLI; run, revert and re-run verified.
  - `VideosModule` has no service yet; it only exports `TypeOrmModule` for later SIs.

### SI-03.4 — QueueModule (produtor `pg-boss` sobre o TypeORM)
- **Status:** completed
- **Tests:** 5 passing (4 integration, 1 unit)
- **Observations:**
  - `pg-boss` v12 is ESM-only; Jest needed a `transform` split (`.ts` / `.js` via ts-jest with `allowJs`) and `transformIgnorePatterns` allowing `pg-boss`, `serialize-error`, `non-error` in `package.json`. `test/jest-e2e.json` was NOT changed; it needs the same fix before any e2e suite imports `QueueModule` (SI-03.7).
  - Queue is created with policy `exclusive` so `singletonKey` really dedups (one job per video queued or active); with the default `standard` policy it did not. A queue already created with another policy must be deleted (`pgboss.delete_queue`) to pick this up; done for the local DB.
  - `QueueService` uses its own pg-boss connection (from `databaseConfig`) with `supervise`/`schedule` off; the per-call `db` adapter (TypeORM `EntityManager`) is used only when `manager` is passed.
  - Added `src/config/queue.config.ts` (`QUEUE_RETRY_LIMIT`=3, `QUEUE_RETRY_BACKOFF`=true, `QUEUE_EXPIRE_IN_SECONDS`=3600; not in Joi/.env.example). `QueueModule` is not yet imported by `AppModule`/`VideosModule` (SI-03.7).

### SI-03.5 — Endpoint POST /videos (rascunho + início do multipart)
- **Status:** completed
- **Tests:** 13 passing (6 unit, 2 integration, 5 e2e from spec `videos-create.plan.md` → `test/videos-create.e2e-spec.ts`); full e2e suite 57 passing
- **Observations:**
  - Channel is resolved via `Repository<Channel>` (exported by `ChannelsModule`) with `findOneByOrFail`; `ChannelsService` has no lookup method and was left untouched.
  - If `createMultipartUpload` fails after the draft is inserted, the draft row is deleted and the error rethrown, so no orphan drafts remain.
  - `public_id` retry is capped at 5 attempts (`PUBLIC_ID_MAX_ATTEMPTS`); unique violation is read from `error.code` or `driverError.code`.
  - Added `"testTimeout": 60000` to `test/jest-e2e.json`: booting `AppModule` takes ~40s on a cold ts-jest cache and the existing `swagger.e2e-spec.ts` already timed out at the 5s default (beforeAll).
  - `npm run lint` errors on the new spec files are the same `no-unsafe-*` kind already present in existing test files; non-spec files in `src/videos` and `src/common` were checked with the spec files ignored.
  - Multipart uploads opened by the integration/e2e tests are never aborted in MinIO (no cleanup of open uploads).

### SI-03.6 — Endpoint POST /videos/{publicId}/upload/signatures
- **Status:** completed
- **Tests:** 10 passing (5 unit in `videos.service.sign-upload.spec.ts` incl. 4 operation mappings, 5 e2e from `videos-upload-signatures.plan.md`); full suite 177 unit/integration + 62 e2e passing
- **Observations:**
  - `part_number` above `total_parts` throws `BadRequestException`, so it goes through `ValidationExceptionFilter` (`400 VALIDATION_ERROR`); `total_parts` is recomputed from `size_bytes`/`partSizeBytes`.
  - Methods returned: `upload_part`→PUT, `list_parts`→GET, `complete`→POST, `abort`→DELETE; added `UploadOperation` enum to `videos.constants.ts`.
  - Tests run inside the `nestjs-api` container (`docker compose exec nestjs-api npx jest ...`); on the host ts-jest isn't resolvable.
  - Fixed `env.validation.integration-spec.ts`, broken since SI-03.1 (required `STORAGE_ACCESS_KEY`/`STORAGE_SECRET_KEY` missing from the fixture).

### SI-03.7 — Endpoint POST /videos/{publicId}/upload/completion
- **Status:** completed
- **Tests:** 15 passing (6 unit, 4 integration, 5 e2e from spec `videos-upload-completion.plan.md` → `test/videos-upload-completion.e2e-spec.ts`); regression of the other `videos.service*` suites passing (27 in the unit/integration group)
- **Observations:**
  - `VideosService` constructor gained `QueueService` and `DataSource`; the existing `videos.service.spec.ts`, `videos.service.sign-upload.spec.ts` and `videos.service.integration-spec.ts` were updated to pass the extra args.
  - The status change is a conditional `UPDATE ... WHERE processing_status = 'pending_upload'`; if it affects 0 rows (concurrent completion) it throws `INVALID_UPLOAD_STATE` and no job is enqueued.
  - `test/jest-e2e.json` now has the same `transform`/`transformIgnorePatterns` split as `package.json` so e2e suites can import `pg-boss` (pending since SI-03.4).
  - The e2e sets `STORAGE_PUBLIC_ENDPOINT` to the internal endpoint so the presigned URLs are fetchable inside the container, and uploads a real single-part multipart (1 KiB) to MinIO.
  - Task list not created: `TaskCreate`/`TaskUpdate` are not available in this session's toolset.
  - Full suite, tsc and lint were not re-run for this SI (reserved for final verification per the skill).

### SI-03.8 — Worker: segundo entrypoint, imagem com FFmpeg e serviço no Compose
- **Status:** completed
- **Tests:** 1 passing (unit, `src/worker/worker.module.spec.ts`)
- **Observations:**
  - `WorkerModule` registers `Video`, `Channel` and `User` via `forFeature` (plan listed only `Video`): `Video → Channel → User` relation metadata fails to build otherwise (`Entity metadata for Channel#user was not found`). Found on the first test run; fixed on fix attempt 1.
  - `Dockerfile.dev` is now multi-stage (`base`, `worker`, `api`); `api` is the last stage (default) and `nestjs-api` also sets `target: api` explicitly in `compose.yaml`. Both targets keep `CMD tail -f /dev/null`, so the worker container idles until `npm run start:worker[:dev]` is exec'd, mirroring how `nestjs-api` works.
  - Verified: `video-worker` stays `Up` with no published port; `ffprobe` 5.1.9 present in `video-worker` and absent in `nestjs-api`; `npm run start:worker` boots without error (ran 60s under `timeout`).
  - `WorkerModule` has no consumer/queue wiring yet (`QueueModule` not imported); that belongs to SI-03.10.
  - The module spec connects to the real Postgres (`TypeOrmModule.forRootAsync`), same pattern as `auth.module.spec.ts`.

### SI-03.9 — MediaToolsService: ffprobe e extração de frame via `child_process.spawn`
- **Status:** completed
- **Tests:** 15 passing (9 unit in `nestjs-api`, 6 integration in `video-worker`)
- **Observations:**
  - The integration spec needs `ffmpeg`/`ffprobe`, so it only runs in the `video-worker` container (`docker compose exec video-worker npx jest --runInBand src/worker/media/media-tools.service.integration-spec.ts`); in `nestjs-api` it would fail. The default `npm test` run in `nestjs-api` picks it up too, so the full-suite run at final verification must account for that (run it in `video-worker`, or exclude it from the `nestjs-api` run).
  - Container detection: `format_name` containing `webm` → `webm`; containing `mp4` → `mp4`, except QuickTime (`major_brand` `qt  `), which shares the `mov,mp4,...` demuxer name and is rejected as unsupported.
  - `probe`/`extractFrame` accept a URL or a local path; `withLocalCopy` downloads with `fetch` into an `mkdtemp` dir and always removes it. Added `media-tools.errors.ts` (`UnsupportedMediaError`, `MediaToolError`) and `media-tools.types.ts`.
  - `MediaToolsService` is not registered in `WorkerModule` yet; SI-03.10 wires it.
  - A type-only cast (`as FfprobeOutput`) was added to the `JSON.parse` call after the test run to clear an ESLint warning; `tsc` and ESLint were re-run clean, tests were not re-run after it.

### SI-03.10 — Consumidor `video.process`: metadados e thumbnail
- **Status:** completed
- **Tests:** 14 passing (7 unit, 4 integration in `nestjs-api`, 3 integration in `video-worker`); regression `worker.module.spec.ts` + `queue.service.integration-spec.ts` passing (5)
- **Observations:**
  - The first integration run failed (fix attempt 1 of 3) because my test fixtures inserted a `Channel` without the required `nickname`; fixed by using `ChannelsService.createChannel`. No production code change.
  - `STORAGE_PUBLIC_ENDPOINT=http://storage:9000` was added to the `video-worker` service in `compose.yaml` (not in the plan): `presignGet` signs with the public endpoint, which is `localhost:9000` by default and unreachable from the worker container. The container was recreated with `docker compose up -d video-worker`. The queue integration spec also sets the variable itself.
  - Added `VIDEO_PROCESS_QUEUE_POLICY` (`'exclusive'`) to `src/queue/queue.constants.ts`, used by `WorkerQueueService`; `QueueService` (SI-03.4) still hardcodes the same literal and was left untouched.
  - Last-attempt detection is `job.retryCount >= queueConfig.retryLimit`. On the last attempt the video becomes `failed` and the error is rethrown so the job also ends `failed`; unsupported media marks `failed` and returns normally (job `completed`, `retry_count` 0).
  - `WorkerModule` now loads `queueConfig` and registers `MediaToolsService`, `VideoProcessorService` and `WorkerQueueService`. `worker-queue.service.integration-spec.ts` needs ffmpeg and only runs in `video-worker`, like the media tools spec.
  - A job whose video row no longer exists is logged and dropped (completed) instead of retried.
  - Unit/ESLint on non-spec files in `src/worker` and `src/queue` is clean; `tsc --noEmit` exit 0.

### SI-03.11 — Endpoint GET /videos/{publicId}
- **Status:** completed
- **Tests:** 9 passing (5 unit `videos.service.get-owned-video.spec.ts`, 4 e2e `videos-get.e2e-spec.ts`)
- **Observations:**
  - `size_bytes`, `duration_seconds` and `bitrate` come from the driver as strings; `VideoResponseDto` conversion happens in `VideosService.getOwnedVideo` (null stays null).
  - `thumbnail_url` is a presigned GET (playback TTL) and is only generated when `thumbnail_key` exists; the e2e sets `STORAGE_PUBLIC_ENDPOINT = STORAGE_ENDPOINT` so the URL is fetchable inside the container.

### SI-03.12 — Endpoint GET /videos/{publicId}/playback
- **Status:** completed
- **Tests:** 11 passing (7 unit `videos.service.playback.spec.ts`, 4 e2e from `videos-playback.plan.md` → `test/videos-playback.e2e-spec.ts`); `tsc --noEmit` exit 0
- **Observations:**
  - `VideoUrlResponseDto` (`src/videos/dto/video-url.response.dto.ts`) is ready for reuse by SI-03.13.
  - `expires_at` is computed in the service from `playbackUrlExpirationSeconds`, the same value `StorageService.presignGet` uses for signing.
  - Any status other than `ready` (pending_upload, uploaded, processing, failed) yields `VIDEO_NOT_READY`; the unit spec covers all four.
  - Full suite and lint not re-run (reserved for final verification).

### SI-03.13 — Endpoint GET /videos/{publicId}/download
- **Status:** completed
- **Tests:** 11 passing (7 unit `videos.service.download.spec.ts`, 4 e2e from `videos-download.plan.md` → `test/videos-download.e2e-spec.ts`); `tsc --noEmit` exit 0; ESLint clean on the touched non-spec files
- **Observations:**
  - Reuses `VideoUrlResponseDto` from SI-03.12; `getDownloadUrl` duplicates the ready-check and `expires_at` logic of `getPlaybackUrl` (small enough to leave as is; a shared private helper could be extracted later).
  - The spec's second video is in `uploaded` (per the download plan), unlike the playback e2e which uses `processing`.
  - Full suite and lint not re-run (reserved for final verification).

### SI-03.14 — Atualizar o contrato OpenAPI e os exemplos de requisição
- **Status:** completed
- **Tests:** no tests (infra)
- **Observations:**
  - `npm run openapi:export` run twice in `nestjs-api`: second run produced an identical `openapi.json` (AC verified by byte comparison); the file now contains the six `/videos` paths.
  - `api.http` gained examples 10–15 under a new VÍDEOS section; the `videoPublicId` variable is captured from the `createVideo` response via REST Client `@name`.
  - Full suite, lint and build not run yet (final verification).
