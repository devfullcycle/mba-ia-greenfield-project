# phase-03-videos — Progress

**Status:** completed
**SIs:** 10/10 completed
**DoD:** `npm test -- --runInBand` 226/226 (36 suites) · `npm run test:e2e` 67/67 (5 suites) · `npx tsc --noEmit` exit 0 · `npm run build` exit 0 (`dist/main.js` + `dist/worker.js`) · `npm run lint`: 0 problems in files created/changed by this phase; 141 pre-existing errors remain in 8 upstream test files (see SI-03.10)

### SI-03.1 — Infraestrutura de Storage, Fila e Worker no Compose + Configuração
- **Status:** completed
- **Tests:** 12/12 passing (env.validation.integration-spec.ts — 5 new Phase 03 cases + 4 existing; config suite)
- **Observations:**
  - `nestjs-api` and `video-worker` share the image `streamtube-nestjs-dev` (single build, FFmpeg installed via apt in `Dockerfile.dev`).
  - `video-worker` restarts until SI-03.8 adds the `start:worker:dev` script (`restart: unless-stopped` also covers the first boot before `npm install`).
  - MinIO pinned to `minio/minio:RELEASE.2025-09-07T16-13-09Z` (TD-03 revision); no healthcheck because the bucket is created by the application on bootstrap.
  - ConfigModule options extracted to `src/config/config-module.options.ts` so the worker bootstraps with the same namespaces and Joi schema.

### SI-03.2 — StorageModule (cliente S3 interno/público, multipart e URLs pré-assinadas)
- **Status:** completed
- **Tests:** 10/10 passing (storage.service.integration-spec.ts 9 — real MinIO: bucket bootstrap, multipart create/list/complete/abort, invalid ETag mapping, presigned GET with Range 206 and attachment; storage.module.spec.ts 1)
- **Observations:**
  - Domain exceptions for the whole phase (`CHANNEL_NOT_FOUND`, `VIDEO_NOT_FOUND`, `VIDEO_NOT_READY`, `VIDEO_UPLOAD_NOT_IN_PROGRESS`, `INVALID_UPLOAD_PARTS`, `VIDEO_SIZE_MISMATCH`) were added here because `completeMultipartUpload` already maps S3 errors to `InvalidUploadPartsException`.
  - `content-disposition.util.ts` builds an ASCII fallback plus RFC 5987 `filename*` for non-ASCII file names.
  - Tests sign "public" URLs with the internal endpoint (`testStorageConfig()`), since `localhost:9000` is not MinIO inside the container.

### SI-03.3 — Entidade Video, Migration CreateVideos e Relação com Canal
- **Status:** completed
- **Tests:** 9/9 passing (video.entity.integration-spec.ts 7; migrations.integration-spec.ts 2)
- **Observations:**
  - Migration `1797287188366-CreateVideos` generated with the TypeORM CLI and applied (`migrations` table has 3 rows).
  - Adding `Channel.videos` required `Video` in the entity list of 10 existing specs that build their own DataSource.
  - Fixed a pre-existing bug in `migrations.integration-spec.ts`: enum types were not dropped in cleanup, so a rerun failed with "type already exists" and the suite hung. Cleanup now drops tables sequentially and then `verification_tokens_type_enum` and `videos_status_enum`.
  - `cleanAllTables` deletes `videos` first (FK to channels).

### SI-03.4 — Autenticação Opcional em Rotas Públicas
- **Status:** completed
- **Tests:** 9/9 passing (jwt-auth.guard.spec.ts — 4 new optional-auth cases); auth e2e unchanged (52/52 at the time)
- **Observations:**
  - `JwtAuthGuard` now verifies the bearer token on `@Public()` routes too and attaches `request.user` when valid; an invalid or missing token on a public route is simply anonymous (never 401). `@OptionalUser()` reads it.
  - `ChannelsService.findByUserId` added (2 integration cases in channels.service.integration-spec.ts, 5/5).

### SI-03.5 — Pré-cadastro do Vídeo e Início do Upload Multipart
- **Status:** completed
- **Tests:** 14/14 unit (video-uploads.service.spec.ts) + 7/7 integration (video-uploads.service.integration-spec.ts) + 2/2 slug util; e2e in test/videos.e2e-spec.ts (POST /videos: 201 shape, 10 GiB plan, >10 GiB 400, MIME 400, 401)
- **Observations:**
  - Service code for SI-03.5, 03.6 and 03.7 lives in the same `VideoUploadsService` and was implemented together; tests are split per behaviour.
  - Compensation: if the draft insert fails, the multipart upload is aborted. Slug collisions are handled by pre-check plus retry on `23505`.
  - The 10 GiB e2e uses 5 MiB parts in tests (2048 presigned URLs) and only signs URLs: no bytes are sent.

### SI-03.6 — Retomada do Upload (partes enviadas + URLs renovadas)
- **Status:** completed
- **Tests:** covered by video-uploads.service unit/integration suites + e2e (resume lists part 1 and returns a URL only for part 2; non-owner 404)
- **Observations:**
  - Only the owner of a `draft` video can resume; any other status returns `VIDEO_UPLOAD_NOT_IN_PROGRESS`.

### SI-03.7 — Conclusão do Upload e Enfileiramento do Processamento
- **Status:** completed
- **Tests:** covered by video-uploads.service unit/integration suites + e2e (complete 202, retry still one job, unknown ETag 400 keeps draft, completing a ready video 409)
- **Observations:**
  - Retrying `complete` on a `processing` video re-enqueues with the same `jobId video-{id}` (BullMQ dedupes), so a client retry after a lost response is safe.
  - Size mismatch after `HeadObject` deletes the object and marks the video `failed` (`VIDEO_SIZE_MISMATCH`).

### SI-03.8 — Worker de Vídeo (FFmpeg): Metadados, Thumbnail e Ciclo de Falha
- **Status:** completed
- **Tests:** 15/15 passing (ffmpeg.service.integration-spec.ts 3 — real ffprobe/ffmpeg over MinIO; video-processing.service.spec.ts 9; video-processing.processor.integration-spec.ts 2 — Redis + MinIO + Postgres + FFmpeg; video-processing.module.spec.ts 1 — compiles WorkerModule)
- **Observations:**
  - `VideoProcessingModule` registers `TypeOrmModule.forFeature([Video, Channel, User])` instead of importing `VideosModule`: the worker needs only the repository, and `autoLoadEntities` needs the relation graph Video → Channel → User to build metadata.
  - Worker concurrency is 1 per process (FFmpeg is CPU/IO bound); scale by adding `video-worker` replicas.
  - `start:worker:dev` builds with `tsconfig.worker.json` into `dist-worker/` so the worker's watch build never wipes the API's `dist/`. `dist-worker` is git-ignored and excluded in both tsconfigs.
  - Test fixtures are generated with FFmpeg `lavfi` (`src/test/video-fixture.helpers.ts`); no binaries in the repo.
  - `docker compose logs video-worker` shows `Video worker started — consuming "video-processing"`.

### SI-03.9 — Leitura Pública, Streaming, Download e Thumbnail
- **Status:** completed
- **Tests:** 11/11 unit (videos.service.spec.ts) + 3/3 integration (videos.service.integration-spec.ts) + e2e (anonymous ready 200, draft hidden 404 for anonymous/other users and visible to owner, owner media 409, unknown slug 404, stream 302 → 206 with Content-Range, download 302 → attachment)
- **Observations:**
  - Media routes answer `302` to a presigned URL with `ResponseContentType`/`ResponseContentDisposition` overrides, so the API never proxies bytes.

### SI-03.10 — Pipeline Ponta a Ponta e Documentação da Fase
- **Status:** completed
- **Tests:** test/video-pipeline.e2e-spec.ts 1/1 (real MP4 > 1 part → multipart upload → complete → in-process WorkerModule → ready with duration/metadata → public thumbnail JPEG → stream 206); openapi-export.integration-spec.ts 10/10 (new: 7 video routes, security only on upload routes); test/videos.e2e-spec.ts 14/14
- **Observations:**
  - Updated `docs/diagrams/software-arch.mermaid` (BullMQ on Redis, MinIO, worker as Nest + FFmpeg, presigned URL relations), root `CLAUDE.md`, `nestjs-project/CLAUDE.md`, testing-guide `references/external-systems.md` (real MinIO and BullMQ prefix isolation) and `artifacts/services.md`, `openapi.json` (regenerated) and `api.http` (requests 10–16).
  - Shared e2e helpers in `test/video-e2e.helpers.ts` (typed response body and register/confirm/login via `MailService` spy).
  - Lint: every file created or changed by this phase is clean. `npm run lint` still exits 1 because of 141 errors that already existed upstream (150 on a clean checkout of `main`; 9 fixed in files this phase touched) in 8 test files: auth.service.spec, auth.service.integration-spec, auth.e2e-spec, channels.service.spec, domain/validation-exception.filter.spec, mail.service.integration-spec, users.service.integration-spec. Per the scope rules this is a separate task (suggested branch `bugfix/lint-baseline`).
  - Pre-existing upstream issue kept out of scope: `.env.example` has an unquoted `MAIL_FROM` with `<...>`, which breaks Compose parsing after `cp .env.example .env` (quote it).
  - The implement skill's per-SI pause for user review was skipped because the user asked for the whole phase to be delivered.
