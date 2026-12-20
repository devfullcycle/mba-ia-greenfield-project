---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/phases/phase-03-videos/library-refs.md: "2026-12-20T16:28:16Z"
  docs/project-plan.md: "2026-11-29T20:24:44Z"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-20T16:18:42Z"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-10-28T14:39:40Z"
  docs/decisions/technical-decisions-next-frontend-config-base.md: "2026-10-28T14:39:40Z"
  docs/decisions/technical-decisions-next-frontend-msw-foundation.md: "2026-10-28T14:39:40Z"
  docs/phases/phase-01-configuracao-base/context.md: "2026-10-28T14:39:40Z"
  docs/phases/phase-02-auth/context.md: "2026-10-28T14:39:40Z"
  docs/phases/phase-02-auth-frontend/context.md: "2026-10-28T14:39:40Z"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-10-28T14:39:39Z"
---

# phase-03-videos — Context

## Scope

**Phase name:** Upload e Processamento de Vídeos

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

**Out of scope:** interface de vídeo no frontend (`next-frontend`) — telas de upload, acompanhamento de status e player ficam para fases futuras; nesta fase o lado frontend das decisões Cross-layer é apenas contrato da API.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:**

- `nestjs-project` — `nestjs-project` (API, worker de vídeo e infraestrutura em Docker).

**Deferred subprojects:** `next-frontend` (telas de upload, acompanhamento de status e player ficam para fases futuras)

**Sequencing notes:** > Depende de: Fase 01, Fase 02

**Neighbors (for boundary detection only):**

- **Phase 02:** Fluxo completo de criação de conta, confirmação por e-mail, login, logout e recuperação de senha.
- **Phase 04:** Edição das informações do vídeo, fluxo de rascunho e publicação, painel de administração do canal e página pública. (Depende de: Fase 02, Fase 03)

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Message queue technology for video processing jobs | decided | B — pg-boss on PostgreSQL | pg-boss |
| phase-03-videos/TD-02 | phase | Backend | Bucket layout and object key naming | decided | A — one bucket, one prefix per video (internal UUID) | — |
| phase-03-videos/TD-03 | phase | Cross-layer | How thumbnails are delivered to the browser | decided | A — private thumbnails via presigned GET URLs | — |
| phase-03-videos/TD-04 | phase | Cross-layer | Upload protocol for files up to 10GB | decided | A — S3 multipart upload direct to storage with presigned URLs | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
|     └─ Last revision: 2026-11-29 — MinIO does not support the `AbortIncompleteMultipartUpload` lifecycle action… | | | | | | |
| phase-03-videos/TD-05 | phase | Cross-layer | Draft pre-registration and upload-completion handshake | decided | A — client-driven handshake (init → parts → finalize) | — |
| phase-03-videos/TD-06 | phase | Cross-layer | Browser upload client and signing contract | decided | B — custom client over `fetch` with project-defined endpoints | — |
|     └─ Last revision: 2026-11-29 — Phase 03 has no browser client (video UI out of scope): E2E tests exercise init… | | | | | | |
| phase-03-videos/TD-07 | phase | Backend | Worker codebase and packaging | decided | A — same `nestjs-project` codebase, separate entrypoint and Compose service | — |
| phase-03-videos/TD-08 | phase | Backend | FFmpeg integration in Node.js | decided | A — spawn `ffprobe`/`ffmpeg` directly with `child_process` | — |
|     └─ Last revision: 2026-11-29 — Persisted metadata set for Phase 03: duration, width, height, video codec… | | | | | | |
| phase-03-videos/TD-09 | phase | Backend | How the worker reads the source video | decided | A — read from storage via presigned GET URL (HTTP range requests) | — |
| phase-03-videos/TD-10 | phase | Cross-layer | Status model for the video | decided | B — two independent fields: processing status and publication status | — |
| phase-03-videos/TD-11 | phase | Backend | What happens when processing fails | decided | B — permanent errors handled in the worker; exhausted retries go to a DLQ | — |
| phase-03-videos/TD-12 | phase | Cross-layer | How the frontend learns about status changes | decided | A — polling through the BFF while processing | — |
| phase-03-videos/TD-13 | phase | Cross-layer | Public video identifier for the unique URL | decided | B — random short ID in a dedicated unique column | — |
| phase-03-videos/TD-14 | phase | Cross-layer | Playback (streaming) and download delivery | decided | A — progressive playback from storage via presigned GET URLs | — |
|     └─ Last revision: 2026-11-29 — Phase 03 access rule: only the authenticated owner of a video can obtain… | | | | | | |
| phase-03-videos/TD-15 | phase | Cross-layer | Accepted video formats policy | decided | A — allowlist at upload init + codec verification in the worker | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase)

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-02, phase-03-videos/TD-03 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-15 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-05, phase-03-videos/TD-10 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-01, phase-03-videos/TD-07, phase-03-videos/TD-08, phase-03-videos/TD-09, phase-03-videos/TD-10, phase-03-videos/TD-11, phase-03-videos/TD-12 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-01, phase-03-videos/TD-07, phase-03-videos/TD-08, phase-03-videos/TD-09, phase-03-videos/TD-11 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-13 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-14, phase-03-videos/TD-15 |
| Download do vídeo pelo usuário | phase-03-videos/TD-14 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** the project already runs PostgreSQL, has no Redis, and runs only through Docker Compose. Transactional enqueue with the draft video row removes the "draft without job" inconsistency without extra patterns, and the heartbeat/expiration model matches multi-minute FFmpeg jobs. Expected volume is one job per upload, so the lower throughput is not the bottleneck. The queue does not depend on file size: the job carries only a reference to the stored object.
**Libraries:** pg-boss

### phase-03-videos/TD-02

**Recommendation:** Keyed by the internal UUID — one bucket keeps provisioning minimal in Docker and production, and a per-video prefix makes all of a video's files easy to find and remove together. With private thumbnails (TD-03) there is no per-type access difference left. Keys never use the user's original filename (stored in the database and applied on download through `Content-Disposition`), and never use the public short ID (TD-13), so links can change without moving objects.
**Libraries:** —

### phase-03-videos/TD-03

**Recommendation:** keeping every object private gives one access model across originals and thumbnails, matches the unlisted-visibility requirement of Phase 04 without exceptions, and needs no public-access configuration. Revisit Option B (or a CDN with signed access) at the production/deploy phase if listing pages show caching problems.
**Libraries:** —

### phase-03-videos/TD-04

**Recommendation:** it is the only option that keeps 10 GB of traffic entirely off NestJS and the Next.js BFF, and it matches the strict-BFF decision that already anticipated presigned storage URLs for videos. Per-part retry covers connection drops. The costs are configuration, not ongoing load.
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**
- 2026-11-29 — MinIO does not support the `AbortIncompleteMultipartUpload` lifecycle action (it rejects a rule with only that action and silently drops it when combined with others), so locally the storage-side cleanup of abandoned multipart uploads is MinIO's native stale-upload expiry, set to 48h via `MINIO_API_STALE_UPLOADS_EXPIRY` on the `minio` service (above the 24h reconciliation threshold, which stays the primary mechanism); the `AbortIncompleteMultipartUpload` lifecycle rule remains a requirement of the S3 bucket in production. The official `minio/minio` and `minio/mc` images are no longer published on Docker Hub; Compose uses `cgr.dev/chainguard/minio` for the server and the bucket-provisioning one-shot. Rationale: found during SI-03.1.1 — `mc ilm rule export` showed the abort action discarded, and the official images could not be pulled.

### phase-03-videos/TD-05

**Recommendation:** it keeps the flow identical across MinIO and S3, lets the server own the key and verify the object before processing, and enqueues the job atomically as TD-01 intends. The "closed before finalize" gap is narrow and is covered by a reconciliation job.
**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** TD-05 puts the server in charge of the key and of completing the upload, which is exactly where Uppy's contract fights the design. The remaining client logic is small, fully testable, and typed through the existing OpenAPI flow.
**Libraries:** —

**Revisions:**
- 2026-11-29 — Phase 03 has no browser client (video UI out of scope): E2E tests exercise init → parts → finalize with a small multi-part file, and a reference script/CLI committed to the repo, run on the host (reaching storage through the client-facing endpoint), demonstrates the 10 GB upload. The browser client of this TD is deferred to the phase that adds the video UI. Rationale: AMB-3 resolution — the multipart flow needs a stand-in client to be tested and demonstrated without the frontend.

### phase-03-videos/TD-07

**Recommendation:** the worker updates the same `videos` row and reads the same storage as the API, so sharing code inside `nestjs-project` removes schema drift risk at no infrastructure cost, while a separate Compose service still gives process isolation. Use a separate worker image (or build stage) with FFmpeg so the API image stays unchanged.
**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** this phase needs exactly two FFmpeg operations, and the deprecation of `fluent-ffmpeg` shows the risk of depending on a wrapper. Revisit Option B if later phases add transcoding or complex filter graphs.
**Libraries:** —

**Revisions:**
- 2026-11-29 — Persisted metadata set for Phase 03: duration, width, height, video codec, audio codec, container format and file size, stored as columns on the video row; the raw `ffprobe` JSON is not stored. Rationale: AMB-2 resolution — "extração de duração e metadados" needed a concrete field list to define the data model and the worker output.

### phase-03-videos/TD-09

**Recommendation:** probe and thumbnail need only a small part of the file, so downloading up to 10 GB per job would waste time, bandwidth and disk. Failed reads are covered by pg-boss retries. Option B becomes the better fit if a later phase adds full transcoding.
**Libraries:** —

### phase-03-videos/TD-10

**Recommendation:** upload/processing is a system lifecycle and draft/publication is a user decision, so separating them gives each phase its own field. Guarded transitions on `processing_status` also give the idempotency that TD-01 requires.
**Libraries:** —

### phase-03-videos/TD-11

**Recommendation:** it closes every path to a stuck `processing` state through pg-boss's own dead-letter mechanism and stops retrying files that can never be processed. In Phase 03, a failed video stays `failed` with its reason visible to the owner; there is no user-facing retry (re-uploading creates a new video), and the original file is kept so an operator can reprocess it.
**Libraries:** —

### phase-03-videos/TD-12

**Recommendation:** processing in this phase is short (probe plus one frame), so a few seconds of delay is acceptable, and polling reuses the existing BFF path and tests. Revisit Option B if later phases add long jobs such as transcoding.
**Libraries:** —

### phase-03-videos/TD-13

**Recommendation:** the only option that is both short and unguessable, and the `UNIQUE` constraint turns "sem conflito" into a database guarantee. Option C is ruled out by the unlisted-visibility requirement.
**Libraries:** —

### phase-03-videos/TD-14

**Recommendation:** it meets "sem necessidade de download completo" with the storage's native Range support, keeps all media traffic off NestJS and the BFF, and needs no transcoding. Download comes almost for free with a `Content-Disposition` override. Revisit Option C if a later phase adds transcoding.
**Libraries:** —

**Revisions:**
- 2026-11-29 — Phase 03 access rule: only the authenticated owner of a video can obtain its playback and download URLs; public/unlisted access arrives with Phase 04 visibility. Rationale: AMB-1 resolution — every Phase 03 video is a draft (TD-10), so no other user is authorized yet.

### phase-03-videos/TD-15

**Recommendation:** rejecting unsupported types at init protects the 10 GB upload path from wasted transfers, and confirming codecs with `ffprobe` keeps the guarantee that every `ready` video plays without transcoding, which is what TD-14 assumes. The initial allowlist follows MDN's broadly supported combinations (MP4 with H.264/AAC; WebM with VP8/VP9/AV1 and Opus/Vorbis); HEVC is excluded because browser support is not universal. Widening the list later (or adding remuxing in a future phase) is a non-breaking change.
**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.
**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.
**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.
**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.
**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.
**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.
**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.
**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.
**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.
**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.
**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.
**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.

**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.
**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority — Auth.js's value (DB adapters, OAuth providers, magic-link, `getServerSession` helpers) is mostly unused in this configuration. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern; a misconfigured Auth.js callback is a longer fault-isolation loop. (3) **Compatibility with Next.js 16 / React 19.** Built-in `next/headers` `cookies()` is the canonical primitive both runtimes already use; Auth.js v5 versions track Next.js majors with a lag, adding compatibility risk that Option A does not have. Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive (loses RSC personalization).
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Three reasons. (1) **Defense in depth on the cookie content** — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection; the marginal cost is one ~3KB dep. (2) **Single cookie to manage** simplifies logout (one `session.destroy()` call) and avoids the orphan-cookie failure mode of Option A. (3) **Room to carry minimal user metadata** (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome (avatar, channel name) without a per-render `/auth/me` round-trip — Phase 04+ gains compound here. Option A is a viable downgrade if the team rejects `iron-session` for any reason; the migration A→B (or B→A) is a one-Route-Handler refactor with no test changes downstream because the BFF interface is unchanged. Option C is rejected: it solves a problem (server-side revocation) the project does not have at the cost of infrastructure the project does not own.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A (RSC still needs server-side refresh) — adopting B means doing both. Option C's pre-emptive timer is rejected because the failure modes (multiple tabs, sleep/wake) outweigh the latency saving and force a `"use client"` shell near the root.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Three reasons. (1) **Decoupled from TD-05** — works with Route Handlers OR Server Actions; the form code does not change if TD-05 is revisited later. (2) **Aligned with shadcn's canonical form primitive** — the project already commits to `radix-nova` shadcn (`components.json`); `npx shadcn@latest add form` produces react-hook-form wrappers; choosing react-hook-form means using the supported primitive instead of hand-rolling around it. (3) **Zod-first developer ergonomics match the rest of the FE foundation** — `next-frontend-config-base/TD-01` chose Zod 4 for env; the same schemas-as-source-of-truth pattern carries to forms with zero new validator paradigm. Option B is rejected for impedance with shadcn's primitive and for over-investing in progressive-enhancement that the strict-BFF model does not require. Option C is rejected for the per-field boilerplate and the loss of client-side feedback on a project that values quick, type-safe form iteration.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Three reasons. (1) **Strict-BFF alignment.** `next-frontend-config-base/TD-03` named Route Handlers as the BFF surface; Option A keeps every mutation visible under `app/api/**`. (2) **Test scaffold already exists** — `next-frontend/CLAUDE.md` § Testing and `next-frontend-msw-foundation` were authored for Route-Handlers-as-functions; Option A reuses them with zero invention. (3) **Single mutation surface** — Phase 02 sets the precedent for Phases 03–07; uniformity beats per-mutation idiom-picking when the cost of inconsistency compounds (Option C). Option B has real ergonomic appeal for the simplest forms but fragments the BFF surface and forces test-pattern reinvention; if the team later wants progressive enhancement for specific forms, the migration A→B is per-form and doesn't require touching unrelated routes — A is the safer default and the cheaper baseline.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Two reinforcing reasons. (1) **No first-render flicker, no round-trip** — the session is delivered in the same response as the page HTML; the Client Provider hydrates with the correct initial state; users never see "Login" briefly turn into their avatar. (2) **No new BFF endpoint** — the cookie is the source of truth, RSC reads it, the Provider broadcasts it; the BFF surface stays minimal. The `router.refresh()` requirement after mid-session mutations is a small price (one line in the relevant mutation handler) for the structural benefits. Option B is rejected for the double-read-and-flicker; Option C is dominated by Option B and rejected.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Three reasons. (1) **First-paint-correct** — the user sees the right outcome on the first paint, no skeleton, no flicker. (2) **Single integration pattern across both flows** — confirmation is RSC-only; reset is RSC + Client form (TD-04, TD-05 patterns reused) — both share the "RSC owns the token, Client Component owns the input" split. (3) **Email-prefetch behavior** is solved at the backend's idempotent-confirmation level (a small note for `/plan-build` to confirm; not a separate TD). Option B's Route-Handler-as-link-target adds redirects for no clean gain. Option C is dominated.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger
**Revisions:**
- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.
**Libraries:** —

### next-frontend-config-base/TD-01

**Recommendation:** Three converging reasons: (1) **Type-inference matches the FE's strict-TS culture** — `lib/env.ts` exports a typed `env` object with no `as` casts, satisfying the project's "Type Safety" working principle. (2) **Ecosystem gravity in Next.js / React 19** — Zod is the de-facto schema language for App Router (Server Actions inputs, form resolvers, future contract validation), so introducing it once at the env layer compounds value for forms in Phase 02+. (3) **Direct enablement of TD-02 Option A (`@t3-oss/env-nextjs`)** — t3-env's first-citizen validator. Backend parity with Joi is not load-bearing: env schemas are not shared FE↔BE (different runtimes, different key sets); two validators across two subprojects is a bounded cost.
**Libraries:** zod

### next-frontend-config-base/TD-02

**Recommendation:** The only option that combines (i) **type-level NEXT_PUBLIC_ prefix enforcement**, (ii) **runtime Proxy-based leak detection**, and (iii) **single-file, single-import-path consumer ergonomics**. Option B reaches roughly the same _structural_ outcome at higher implementation and maintenance cost, with a weaker guarantee (no prefix enforcement, no proxy). Option C is unsafe at any non-trivial team size. The marginal cost over B is one ~3KB dep — well-spent for the strongest boundary among the three.
**Libraries:** @t3-oss/env-nextjs

### next-frontend-config-base/TD-03

**Recommendation:** Aligned with the BFF testing strategy and architectural commitment already documented in `next-frontend/CLAUDE.md` (Route Handlers as the only NestJS caller; BFF tests stub `fetch` via MSW). Eliminates CORS, eliminates public exposure of the backend URL, and produces the smallest correct foundation. Option B's `NEXT_PUBLIC_API_URL` is a future-proofing concession with no current consumer — and adding a public key later is a non-breaking change, while removing one is breaking. Option C ties a foundational decision to infra work explicitly deferred elsewhere. The Docker networking gap (how server-in-container resolves the backend) is a separate orthogonal decision, surfaced below.
**Libraries:** —

### next-frontend-msw-foundation/TD-01

**Recommendation:** Three reasons. (1) **MSW's own best-practice recommends it** — the project should not invent its own scheme when the official one is documented and matches the codebase's domain orientation. (2) **Domain ownership tracks the codebase**, not the project plan — `components/`, `app/api/`, and any future feature folders will be organized by domain (auth, videos, channels), so handler files mirror that vocabulary and remain stable as phases come and go. (3) **Append-only growth with minimal merge conflicts** — each phase touches a new file plus one line in the barrel, which is the smallest practical concurrent-PR footprint. Option A is acceptable through Phase 02 alone (~5–7 endpoints) but accumulates costs that B avoids from day one; bootstrapping directly into B costs one extra file and one barrel and pays off by Phase 03. Option C's phase coupling is rejected outright — domain-by-phase is a category error.
**Libraries:** —

### next-frontend-msw-foundation/TD-02

**Recommendation:** The browser worker is a future capability with no documented current consumer; wiring it now (Option B) is speculative investment, and wiring it incoherently (Option C) actively misleads developers into thinking interception works when it doesn't under strict BFF. Option A keeps the foundation minimal, aligns 1:1 with everything CLAUDE.md and the existing rules currently document, and is non-breaking to extend.
**Libraries:** —

### next-frontend-msw-foundation/TD-03

**Recommendation:** Reasons: (1) **Option B's determinism + readability is the right baseline** — every fixture in Phase 02 (5–7 endpoints, single-record-mostly) is naturally hand-written, and the diff-revealing override pattern is the highest-value benefit. (2) **Bulk-collection cases will arrive (Phase 07 home page grid, Phase 06 comment threads) and inline hand-written lists of 20+ items are genuinely tedious** — keeping faker available as a scoped tool is pragmatic. (3) **Per-fixture local seeding eliminates the global-cursor pitfall** that makes Option C structurally fragile — using `faker.seed(N)` immediately before a collection-builder run scopes the determinism to that fixture and isolates it from upstream changes to other factories.
**Libraries:** —

### next-frontend-msw-foundation/TD-04

**Recommendation:** The user's "import only what it needs" requirement is satisfied at the *authoring* layer by TD-01 (per-domain files; each phase adds one file). At the *runtime* layer, loading all handlers is the canonical MSW v2 model and imposes no cost on tests that don't fetch the extra URLs. `onUnhandledRequest: "error"` enforces that a phase's test cannot accidentally invoke a route outside its scope (the fetch fails loudly with "no handler matched"), which is the strongest version of "stays inside its phase" available. Option B's per-suite composition pays real boilerplate cost for an explicitness gain that TD-01 already provides at a different layer. Option C invents a Vitest-projects-shaped problem for a phase-shaped concern.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, ... _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function... _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and... _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning... _(from phase 01)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma → link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. Documented as a known gap. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | a tela de confirmação da conta não será implementada nesta fase corrente, será adiada — the umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred per Non-UI rows above. The 3 ship-this-phase telas (signup, login, forgot-password) are inventoried and covered by their own verbs; the umbrella bullet itself is deferred to the phase that lands the missing screens. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Guard (simple, delegates to Passport) | E2E only |
| Strategy (Passport) | E2E via guard |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |

### next-frontend

_Deferred subproject — out of scope for this phase (video UI deferred to future phases); testing requirements will be defined when the frontend video work is planned._
