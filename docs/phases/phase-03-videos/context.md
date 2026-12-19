---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-14T21:43:06+00:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-14T22:18:42+00:00"
  docs/decisions/technical-decisions-phase-01-configuracao-base.md: "2026-12-14T21:43:49+00:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-12-14T21:43:49+00:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-14T21:43:49+00:00"
  docs/phases/phase-02-auth/context.md: "2026-12-14T21:43:49+00:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-14T21:43:06+00:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** Edição de informações do vídeo, categorias, visibilidade público/unlisted, fluxo rascunho → publicação, painel do canal (Fase 04); player e página de visualização (Fase 05); interações sociais (Fase 06); telas de upload no frontend.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — Fase 03 has no screen capability; the upload/watch UI lands with Fases 04–05.

**Sequencing notes:** Depends on Fase 01 — Configuração Base do Projeto and Fase 02 — Cadastro, Login e Gerenciamento de Conta (videos belong to the user's channel; upload endpoints require the JWT guard).

**Neighbors (for boundary detection only):**

- **Phase 02:** Cadastro, Login e Gerenciamento de Conta (prior) — users, channels (1:1), JWT global guard, domain exception filter.
- **Phase 04:** Gerenciamento de Vídeos e Canal (next) — video editing, categories, visibility, draft → publication, channel panel.

**Pontos de Atenção (project-plan.md §4) relevant to this phase:** upload of up to 10GB must not lock the system and must allow resuming after a connection failure; video processing runs in background; each video needs a short, unique URL; plan storage growth; playback must start without downloading the whole file.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Message Queue Technology | decided | A (BullMQ on Redis) | @nestjs/bullmq@^11.0.5, bullmq@^5.81.0 |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Cross-layer | Large File Upload Strategy (up to 10GB) | decided | A (S3 multipart + presigned part URLs) | @aws-sdk/client-s3@^3.1190.0, @aws-sdk/s3-request-presigner@^3.1190.0 |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Object Storage Layout and URL Signing Endpoints | decided | A (Single private bucket + dual signing endpoints) | @aws-sdk/client-s3@^3.1190.0, @aws-sdk/s3-request-presigner@^3.1190.0 |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Repo-wide | Video Worker Runtime | decided | A (Same codebase, separate worker entrypoint/container) | — |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Metadata Extraction and Thumbnail Generation | decided | A (Spawn ffprobe/ffmpeg over presigned URL) | — |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Cross-layer | Unique Video URL Identifier | decided | B (Random 11-char base64url slug) | — |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Cross-layer | Streaming and Download Delivery | decided | A (302 to presigned GET; storage serves 206) | @aws-sdk/client-s3@^3.1190.0, @aws-sdk/s3-request-presigner@^3.1190.0 |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Backend | Video Status Lifecycle and Failure Handling | decided | A (Status enum + queue retries + terminal failed) | — |
| phase-03-videos/TD-09 | technical-decisions-phase-03-videos.md | Cross-layer | Upload Limits and Accepted Formats Policy | decided | A (10 GiB cap, 100 MiB parts, MIME allowlist) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase)

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-03 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-04 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02, phase-03-videos/TD-09 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-02, phase-03-videos/TD-08 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-08 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-05 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-06 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-07 |
| Download do vídeo pelo usuário | phase-03-videos/TD-07 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** BullMQ on Redis — it is the queue the NestJS docs integrate natively (same `forRootAsync` + `ConfigType` pattern already used in phases 01–02), it delivers retries, backoff, `jobId` deduplication and unrecoverable errors out of the box (needed by TD-08), and Redis is a lightweight dedicated container matching the diagram's separate "Message Queue" box.

**Libraries:** `@nestjs/bullmq@^11.0.5`, `bullmq@^5.81.0`

### phase-03-videos/TD-02

**Recommendation:** Multipart + presigned part URLs — the only option that keeps the 10GB transfer completely off the API while also delivering per-part resume, portable between MinIO (dev) and S3 (prod) with no extra protocol server.

**Libraries:** `@aws-sdk/client-s3@^3.1190.0`, `@aws-sdk/s3-request-presigner@^3.1190.0`

**Revisions:**
- 2026-12-14 — Diagram/CLAUDE.md updated to show Frontend → Object Storage direct part upload (resolves IC-2).

### phase-03-videos/TD-03

**Recommendation:** One private bucket with a per-video prefix (`videos/{videoId}/original{.ext}`, `videos/{videoId}/thumbnail.jpg`) keeps all access decisions in the API; dual endpoints (`S3_ENDPOINT` internal, `S3_PUBLIC_ENDPOINT` for browser-facing signatures) honour the Docker Networking rule; bucket created idempotently on bootstrap.

**Libraries:** `@aws-sdk/client-s3@^3.1190.0`, `@aws-sdk/s3-request-presigner@^3.1190.0`

**Revisions:**
- 2026-12-14 — Storage tests run against the real MinIO service; testing reference updated (resolves IC-1).
- 2026-12-14 — Compose pins `minio/minio:RELEASE.2025-09-07T16-13-09Z` (resolves AMB-3).

### phase-03-videos/TD-04

**Recommendation:** A second entrypoint (`src/worker.ts`, `NestFactory.createApplicationContext(WorkerModule)`) in the same NestJS project, run as its own Compose service from the same image with FFmpeg installed, reusing entities/config/storage and a single DoD pipeline.

**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** Spawn the system `ffprobe`/`ffmpeg` (argument arrays, no shell) on an internal presigned URL so metadata and one frame are fetched with range requests instead of downloading 10GB; thumbnail at `min(10% of duration, 10s)`, scaled to 1280px width, JPEG.

**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** Random 11-char base64url slug (`crypto.randomBytes(8)`), unique index, regenerate-and-retry on collision; the slug is the only identifier exposed in `/videos/{slug}` routes.

**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** API authorizes and answers `302` to a short-lived presigned GET URL; the storage serves `Range` requests with `206 Partial Content`; download signs `ResponseContentDisposition: attachment`.

**Libraries:** `@aws-sdk/client-s3@^3.1190.0`, `@aws-sdk/s3-request-presigner@^3.1190.0`

**Revisions:**
- 2026-12-14 — Access matrix: `ready` videos public (metadata, stream, download, thumbnail); non-ready visible only to the owner (others `404 VIDEO_NOT_FOUND`; owner `409 VIDEO_NOT_READY` on media routes). `JwtAuthGuard` gains optional authentication on `@Public()` routes (resolves AMB-2, DG-1).

### phase-03-videos/TD-08

**Recommendation:** Four-state enum `draft → processing → ready | failed`; queue retries (3 attempts, exponential backoff), `UnrecoverableError` for invalid media, terminal `failed` with `processing_error`, idempotent processing and `jobId`-deduplicated re-enqueue on repeated `complete`.

**Libraries:** —

**Revisions:**
- 2026-12-14 — `status` is the processing lifecycle only; Fase 04 publication is a separate attribute (resolves AMB-1).

### phase-03-videos/TD-09

**Recommendation:** Max 10 GiB validated on pre-registration and re-checked with `HeadObject` before processing; 100 MiB parts (env-configurable); MIME allowlist `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska`; upload URLs 6h (re-signable), playback/download URLs 1h.

**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** @nestjs/config — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Joi — First-class integration with `@nestjs/config` via `validationSchema`, zero custom wiring, native string-to-number coercion.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Namespaced/grouped with registerAs — Clear file boundaries per domain, typed injection via `ConfigType<typeof xxxConfig>`, natural scalability.

**Libraries:** —

### phase-02-auth/TD-02

**Recommendation:** Custom guards with `@nestjs/jwt` (decision diverged from the Passport recommendation) — global `JwtAuthGuard` registered as `APP_GUARD`, `@Public()` opt-out.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-06

**Recommendation:** class-validator + class-transformer — documented NestJS approach; project already uses decorators extensively.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Custom Domain Exception Filter — `{ statusCode, error, message }` with machine-readable domain codes.

**Libraries:** —

### phase-02-auth/TD-10

**Recommendation:** `[a-z0-9_]` nickname allowlist with random fallback; collision handled by pre-check + retry in `ChannelsService`.

**Libraries:** —

## Inherited Conventions

- Config via `@nestjs/config` `registerAs(name, …)` factories, one file per domain in `src/config/`, injected with `ConfigType<typeof x>` + `@Inject(x.KEY)`. _(from phase 01)_
- Every env variable is declared in the Joi schema `src/config/env.validation.ts` and in `.env.example`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` with `autoLoadEntities: true`, `synchronize: false`; schema changes only through generated migrations in `src/database/migrations/`. _(from phase 01)_
- Docker Compose service names are the only valid hosts between containers (never `localhost`). _(from phase 01)_
- All endpoints are protected by the global `JwtAuthGuard`; public routes opt out with `@Public()`; `@CurrentUser()` yields `{ sub, email }`. _(from phase 02)_
- Services throw `DomainException` subclasses (`src/common/exceptions/domain.exception.ts`); the global filter renders `{ statusCode, error, message }`. _(from phase 02)_
- Each user owns exactly one channel (`channels.user_id` unique) created at registration by `ChannelsService`. _(from phase 02)_
- Controllers are documented with `@nestjs/swagger` (`@ApiTags`, `@ApiOperation`, `@ApiResponse` per status, `ApiErrorEnvelope` for errors, `@ApiBearerAuth('access-token')` on protected handlers). _(from phase 02 / openapi task)_
- Integration and e2e suites share the `db` database and run `--runInBand`; e2e tests reproduce `main.ts` global pipes/filters manually. _(from phase 02)_
- Unique-violation collisions are resolved with a pre-check + retry loop, not savepoints (SI-02.15). _(from phase 02)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | Delivered later by `phase-02-auth-frontend`; not related to Fase 03. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

Refer to the `testing-guide-nestjs-project` Skill (`SKILL.md` §3 Feature Implementation Checklist):

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit (mocked repos) + Integration (real DB) |
| Service with side-effect dependency (storage, queue) | Integration with the real external system |
| Module with configured imports (`BullModule.registerQueue`, `TypeOrmModule.forFeature`) | Unit: compilation test |
| Controller | E2E only |
| DTO | E2E: one validation wiring test per endpoint |
| Queue processor | Integration: submit a job, assert processing outcome (`artifacts/future-types.md`) |

External systems (`references/external-systems.md`): PostgreSQL — real (Docker); Message Queue — real Redis broker in Docker for BullMQ (TD-01), isolated per test run by queue prefix; **Object Storage — real MinIO service from `compose.yaml` in development and tests, S3 in production** _(updated by plan-resolve: IC-1; the guide's previous local-filesystem strategy cannot exercise multipart/presign/Range)_; Email — Mailpit.

### next-frontend

_Deferred subproject — no Fase 03 surface._
