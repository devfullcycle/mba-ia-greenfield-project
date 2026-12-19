---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-14T21:43:06+00:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-14T22:18:42+00:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-12-14T21:43:49+00:00"
affected_subprojects: [nestjs-project]
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o ciclo completo de vídeo no backend: pré-cadastro do vídeo como rascunho e upload direto ao object storage (MinIO/S3) de arquivos de até 10GB via multipart pré-assinado e retomável, enfileiramento automático do processamento em BullMQ/Redis, um worker FFmpeg em container próprio que extrai duração/metadados e gera a thumbnail, URL única curta por vídeo e entrega de streaming (Range/`206`) e download servidos pelo storage — com a infraestrutura nova (storage, fila e worker) subindo no `compose.yaml`.

---

## Step Implementations

### SI-03.1 — Infraestrutura de Storage, Fila e Worker no Compose + Configuração

**Description:** Adiciona MinIO, Redis e o serviço `video-worker` ao Compose, instala FFmpeg na imagem e as bibliotecas da fase, e cria os namespaces de configuração validados por Joi — base de todos os SIs seguintes.

**Technical actions:**

1. Instalar em `nestjs-project`: `@nestjs/bullmq@^11.0.5`, `bullmq@^5.81.0`, `@aws-sdk/client-s3@^3.1190.0`, `@aws-sdk/s3-request-presigner@^3.1190.0` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`)
2. `Dockerfile.dev` — acrescentar `ffmpeg` ao `apt install` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05`)
3. `compose.yaml` — serviço `minio` (`minio/minio:RELEASE.2025-09-07T16-13-09Z`, `server /data --console-address ":9001"`, portas `9000`/`9001`, volume `minio-data`) (per `phase-03-videos/TD-03`); serviço `redis` (`redis:7-alpine`, `--appendonly yes`, porta `6379`, healthcheck `redis-cli ping`, volume `redis-data`) (per `phase-03-videos/TD-01`); serviço `video-worker` com a mesma imagem/volume da API, `command: npm run start:worker:dev`, `restart: unless-stopped`, dependente de `db` (healthy), `redis` (healthy) e `minio` (per `phase-03-videos/TD-04`); `nestjs-api` passa a depender de `redis` e `minio`; ambos os serviços Node usam `image: streamtube-nestjs-dev` para compartilhar o build
4. Criar `src/config/storage.config.ts` — `registerAs('storage', …)`: `S3_ENDPOINT` (default `http://minio:9000`), `S3_PUBLIC_ENDPOINT` (default `http://localhost:9000`), `S3_REGION` (`us-east-1`), `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET` (`streamtube`) (per `phase-03-videos/TD-03`)
5. Criar `src/config/queue.config.ts` — `registerAs('queue', …)`: `REDIS_HOST` (`redis`), `REDIS_PORT` (`6379`), `QUEUE_PREFIX` (`streamtube`) (per `phase-03-videos/TD-01`)
6. Criar `src/config/video.config.ts` — `registerAs('video', …)`: `VIDEO_UPLOAD_PART_SIZE_BYTES` (`104857600`, mínimo `5242880`), `VIDEO_UPLOAD_URL_EXPIRATION_SECONDS` (`21600`), `VIDEO_PLAYBACK_URL_EXPIRATION_SECONDS` (`3600`), `VIDEO_PROCESSING_ATTEMPTS` (`3`) (per `phase-03-videos/TD-09`, `phase-03-videos/TD-08`)
7. Estender `src/config/env.validation.ts` e `.env.example` com todas as chaves acima (`S3_ACCESS_KEY`/`S3_SECRET_KEY` obrigatórias); registrar os três namespaces em uma opção de `ConfigModule` compartilhada (`src/config/config-module.options.ts`) usada por `AppModule` e pelo futuro `WorkerModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` (novas chaves, obrigatoriedade e mínimo do part size) | Integration: Joi schema | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` sobe `db`, `mailpit`, `minio`, `redis`, `nestjs-api` e `video-worker`; `docker compose exec redis redis-cli ping` retorna `PONG`
- A suíte existente continua verde com as novas variáveis no `.env`
- Iniciar a aplicação sem `S3_ACCESS_KEY` falha na validação Joi; `VIDEO_UPLOAD_PART_SIZE_BYTES=1024` é rejeitado (mínimo de 5 MiB do S3)

---

### SI-03.2 — StorageModule (cliente S3 interno/público, multipart e URLs pré-assinadas)

**Description:** Encapsula todo o acesso ao object storage em um `StorageService` reutilizado pela API e pelo worker, com criação idempotente do bucket e assinatura de URLs pelo endpoint correto.

**Technical actions:**

1. Criar `src/storage/storage.service.ts` — dois `S3Client` (`forcePathStyle: true`): interno (`S3_ENDPOINT`) e público (`S3_PUBLIC_ENDPOINT`, usado só para assinar URLs entregues a clientes) (per `phase-03-videos/TD-03`)
2. Métodos: `ensureBucket()` (`HeadBucket` → `CreateBucket`, chamado em `onModuleInit`), `createMultipartUpload(key, contentType)`, `presignUploadPart(key, uploadId, partNumber, expiresIn)`, `listUploadedParts(key, uploadId)` (paginado por `PartNumberMarker`), `completeMultipartUpload(key, uploadId, parts)`, `abortMultipartUpload(key, uploadId)`, `getObjectSize(key)` (`HeadObject`), `putObject(key, body, contentType)`, `deleteObject(key)`, `presignPublicGet(key, { expiresIn, contentType?, downloadFileName? })` e `presignInternalGet(key, expiresIn)` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-05`, `phase-03-videos/TD-07`)
3. Erros do S3 em `completeMultipartUpload` (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`, `NoSuchUpload`) são convertidos em `InvalidUploadPartsException` (Error Catalog)
4. Criar `src/storage/storage.module.ts` — provê e exporta `StorageService`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: MinIO real — bucket, multipart completo, ListParts, HeadObject, put/delete, URLs públicas vs internas, `206` em GET com Range | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilation | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1 — MinIO e `storage.config.ts` precisam existir

**Acceptance criteria:**

- Um upload multipart de 2 partes (6 MiB + 1 MiB) via URLs pré-assinadas é concluído e `getObjectSize` devolve o tamanho exato
- URLs de `presignPublicGet` usam o host de `S3_PUBLIC_ENDPOINT`; as de `presignInternalGet` usam o host de `S3_ENDPOINT`
- Um GET com `Range: bytes=0-1023` numa URL pré-assinada retorna `206` com `Content-Range`
- Completar com um ETag inválido lança `InvalidUploadPartsException`

---

### SI-03.3 — Entidade Video, Migration CreateVideos e Relação com Canal

**Description:** Cria a tabela `videos` ligada ao canal, com status, chaves de storage, slug único e metadados, e mantém o teste de migrations reversível.

**Technical actions:**

1. Criar `src/videos/video-status.enum.ts` — `VideoStatus` = `draft | processing | ready | failed` (per `phase-03-videos/TD-08`)
2. Criar `src/videos/entities/video.entity.ts` — `@Entity('videos')` conforme Data Model; `size_bytes` `bigint` com transformer para `number`; `@ManyToOne(() => Channel, (c) => c.videos, { onDelete: 'CASCADE' })` com `@JoinColumn({ name: 'channel_id' })` (per `phase-03-videos/TD-06`, `phase-03-videos/TD-08`)
3. Adicionar `@OneToMany(() => Video, (v) => v.channel) videos` em `src/channels/entities/channel.entity.ts` (lado inverso, sem mudança de schema)
4. Gerar `src/database/migrations/<timestamp>-CreateVideos.ts` via `npm run migration:generate` e revisar SQL (enum, FK `ON DELETE CASCADE`, índices)
5. Atualizar `src/database/migrations.integration-spec.ts` — incluir `Video` e a nova migration; dropar também os tipos enum (`verification_tokens_type_enum`, `videos_status_enum`) no `beforeAll` para que a suíte seja reexecutável; atualizar `cleanAllTables` em `src/test/create-test-data-source.ts` para limpar `videos` primeiro
6. Criar `src/videos/videos.module.ts` com `TypeOrmModule.forFeature([Video])`, exportando `TypeOrmModule`; registrar em `AppModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: unique `slug`, default `draft`, enum, FK + cascade ao remover canal, bigint > 2^31 | `src/videos/entities/video.entity.integration-spec.ts` |
| Migrations | Integration: aplicar 3 migrations e reverter a última | `src/database/migrations.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `npm run migration:run` cria `videos` e `videos_status_enum`; `migration:revert` remove ambos
- Inserir dois vídeos com o mesmo `slug` viola a constraint única
- Remover um canal remove seus vídeos; `size_bytes = 10737418240` é persistido e lido como `number`

---

### SI-03.4 — Autenticação Opcional em Rotas Públicas

**Description:** Permite que rotas `@Public()` reconheçam o dono quando um bearer token válido é enviado, sem nunca rejeitar a requisição — pré-requisito da matriz de acesso dos vídeos.

**Technical actions:**

1. Em `src/auth/guards/jwt-auth.guard.ts`, quando a rota é `@Public()`: se houver header `Bearer`, verificar o token e anexar `request.user`; token ausente ou inválido segue anônimo (retorna `true`) (per `phase-03-videos/TD-07` revisão DG-1)
2. Criar `src/auth/decorators/optional-user.decorator.ts` — `@OptionalUser()` devolve `JwtPayload | undefined`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `JwtAuthGuard` | Unit: rota pública com token válido anexa `user`; com token inválido/ausente libera sem `user` | `src/auth/guards/jwt-auth.guard.spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- Rotas públicas existentes (`/auth/*`, `GET /`) continuam respondendo igual com ou sem token
- Em rota pública, `request.user` é preenchido apenas quando o token é válido

---
### SI-03.5 — Pré-cadastro do Vídeo e Início do Upload Multipart

**Description:** `POST /videos` cria o vídeo como rascunho com slug único, abre o upload multipart no storage e devolve o plano de partes com URLs pré-assinadas — o arquivo nunca passa pela API.

**Technical actions:**

1. Criar `src/videos/video-slug.util.ts` — `generateVideoSlug()` = `crypto.randomBytes(8).toString('base64url')` (11 chars `[A-Za-z0-9_-]`) (per `phase-03-videos/TD-06`)
2. Criar `src/videos/videos.constants.ts` — `MAX_VIDEO_SIZE_BYTES = 10737418240`, `ALLOWED_VIDEO_CONTENT_TYPES` + extensões (`mp4`, `mov`, `webm`, `mkv`), chave `videos/{id}/original.{ext}` e `videos/{id}/thumbnail.jpg` (per `phase-03-videos/TD-09`, `phase-03-videos/TD-03`)
3. Criar `src/videos/dto/create-video.dto.ts` (`title`, `file_name`, `file_size`, `content_type` — regras na tabela de validação) e `src/videos/dto/video-response.dto.ts`/`upload-plan.dto.ts` para o OpenAPI
4. Adicionar `ChannelsService.findByUserId(userId)` em `src/channels/channels.service.ts`
5. Criar `src/videos/video-uploads.service.ts` — `initiate(userId, dto)`: busca o canal (`CHANNEL_NOT_FOUND`), gera `id` (`randomUUID`) e chave, chama `createMultipartUpload`, insere o vídeo `draft` com slug (pré-check + retry em `23505`, até 5 tentativas); se o insert falhar, aborta o multipart (compensação); calcula `part_count = ceil(file_size / part_size)` e assina as URLs (per `phase-03-videos/TD-02`, `phase-03-videos/TD-08`)
6. Criar `src/videos/videos.controller.ts` — `POST /videos` (`@ApiBearerAuth('access-token')`, `201`) e registrar controller, `StorageModule`, `ChannelsModule` em `VideosModule`
7. Adicionar `VideoNotFoundException`, `VideoNotReadyException`, `VideoUploadNotInProgressException`, `InvalidUploadPartsException`, `VideoSizeMismatchException`, `ChannelNotFoundException` em `src/common/exceptions/domain.exception.ts`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generateVideoSlug` | Unit: formato e tamanho | `src/videos/video-slug.util.spec.ts` |
| `VideoUploadsService.initiate` | Unit: plano de partes, retry de slug, compensação (mocks) | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService.initiate` | Integration: DB + MinIO reais — draft persistido, upload aberto, compensação aborta o multipart | `src/videos/video-uploads.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: DB real | `src/channels/channels.service.integration-spec.ts` |
| `VideosModule` | Unit: compilation | `src/videos/videos.module.spec.ts` |
| `POST /videos` | E2E: 201 + shape, 400 validação, 401 sem token, 10 GiB aceito (103 partes), > 10 GiB rejeitado | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.2 — storage; SI-03.3 — entidade

**Acceptance criteria:**

- `POST /videos` autenticado com `file_size = 10737418240` retorna `201` com `status: "draft"`, `slug` de 11 chars, `upload.part_size = 104857600`, `upload.part_count = 103` e 103 URLs
- `file_size = 10737418241` ou `content_type: "image/png"` retornam `400` com `error: "VALIDATION_ERROR"`
- Sem token retorna `401`; o vídeo aparece na tabela com `status = 'draft'` antes de qualquer byte ser enviado

---

### SI-03.6 — Retomada do Upload (partes enviadas + URLs renovadas)

**Description:** `GET /videos/{slug}/upload` permite retomar um upload interrompido: lista as partes já recebidas pelo storage e assina URLs novas só para as que faltam.

**Technical actions:**

1. `VideoUploadsService.getUploadStatus(userId, slug)` — exige dono (`VIDEO_NOT_FOUND` caso contrário) e `status = draft` (`VIDEO_UPLOAD_NOT_IN_PROGRESS`); chama `listUploadedParts` e assina as partes ausentes de `1..part_count` (per `phase-03-videos/TD-02`)
2. `GET /videos/:slug/upload` no `VideosController` (`200`, autenticado)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService.getUploadStatus` | Unit: dono/status/missing parts | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService.getUploadStatus` | Integration: parte enviada ao MinIO aparece em `uploaded_parts` | `src/videos/video-uploads.service.integration-spec.ts` |
| `GET /videos/:slug/upload` | E2E: 200, 404 para não-dono, 409 após completar | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.5

**Acceptance criteria:**

- Após enviar a parte 1 de 2, a resposta traz `uploaded_parts: [{ part_number: 1, … }]` e `parts` só com a parte 2
- Outro usuário recebe `404 VIDEO_NOT_FOUND`

---

### SI-03.7 — Conclusão do Upload e Enfileiramento do Processamento

**Description:** `POST /videos/{slug}/upload/complete` fecha o multipart, confere o tamanho real, move o vídeo para `processing` e publica o job `video.process` na fila BullMQ.

**Technical actions:**

1. Registrar `BullModule.forRootAsync` (conexão Redis + `prefix` de `queue.config`) em `AppModule` e `BullModule.registerQueue({ name: 'video-processing' })` em `VideosModule` (per `phase-03-videos/TD-01`)
2. Criar `src/videos/video-processing.queue.ts` — nome da fila, nome do job e `VideoProcessingJobData` (Events/Messages) + `VideoProcessingProducer` que chama `queue.add('video.process', { videoId }, { jobId: 'video-{videoId}', attempts, backoff: exponential 5000ms, removeOnComplete: true, removeOnFail: 1000 })` (per `phase-03-videos/TD-08`)
3. `VideoUploadsService.complete(userId, slug, dto)` — `draft`: `completeMultipartUpload` → `getObjectSize`; se diferente de `size_bytes`, apaga o objeto, marca `failed` com `processing_error` e lança `VIDEO_SIZE_MISMATCH`; senão grava `status = processing`, `upload_id = null` e enfileira. `processing`: re-enfileira (idempotente por `jobId`) e devolve o vídeo. `ready`/`failed`: `VIDEO_UPLOAD_NOT_IN_PROGRESS` (per `phase-03-videos/TD-08`, `phase-03-videos/TD-09`)
4. Criar `src/videos/dto/complete-upload.dto.ts` e `POST /videos/:slug/upload/complete` (`202 Accepted`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService.complete` | Unit: ramos draft/processing/ready, size mismatch | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService.complete` | Integration: MinIO + Redis + DB reais — job `video-{id}` na fila, status `processing`, reenvio não duplica job | `src/videos/video-uploads.service.integration-spec.ts` |
| `POST /videos/:slug/upload/complete` | E2E: 202, 400 ETag inválido, 404 não-dono, 409 em vídeo `failed` | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.5, SI-03.6

**Acceptance criteria:**

- Completar com os ETags corretos retorna `202` com `status: "processing"` e existe exatamente um job `video-{id}` na fila `video-processing`
- Repetir o `complete` retorna `202` sem criar um segundo job
- ETag inválido retorna `400 INVALID_UPLOAD_PARTS`; o vídeo continua `draft`

---

### SI-03.8 — Worker de Vídeo (FFmpeg): Metadados, Thumbnail e Ciclo de Falha

**Description:** Cria o processo worker separado que consome `video.process`, extrai duração/metadados com `ffprobe`, gera a thumbnail com `ffmpeg` lendo o objeto via URL pré-assinada e conclui o vídeo como `ready` ou `failed`.

**Technical actions:**

1. Criar `src/video-processing/ffmpeg.service.ts` — `probe(url)` executa `ffprobe -v error -print_format json -show_format -show_streams` via `spawn` (args em array, sem shell) e mapeia para `VideoMetadata`; `extractFrame(url, atSeconds)` executa `ffmpeg -ss <t> -i <url> -frames:v 1 -vf scale='min(1280,iw)':-2 -f image2 -c:v mjpeg pipe:1` e devolve o `Buffer` JPEG; arquivo sem stream de vídeo ou `ffprobe` com "Invalid data" → `InvalidMediaError` (per `phase-03-videos/TD-05`)
2. Criar `src/video-processing/video-processing.service.ts` — `process(videoId)`: ignora vídeo inexistente, `ready` ou fora de `processing` (idempotência); assina URL interna, `probe`, frame em `min(duração × 10%, 10s)`, `putObject` da thumbnail e grava `status = ready`, `duration_seconds`, `metadata`, `thumbnail_key`, `processed_at`; `markFailed(videoId, message)` grava `failed` + `processing_error` (per `phase-03-videos/TD-08`)
3. Criar `src/video-processing/video-processing.processor.ts` — `@Processor('video-processing')` estendendo `WorkerHost`; converte `InvalidMediaError` em `UnrecoverableError`; `@OnWorkerEvent('failed')` chama `markFailed` na última tentativa ou em erro irrecuperável (catch-and-log permitido em background) (per `phase-03-videos/TD-01`)
4. Criar `src/video-processing/video-processing.module.ts`, `src/worker.module.ts` (Config compartilhado + TypeORM + `BullModule.forRootAsync` + `VideoProcessingModule`) e `src/worker.ts` (`NestFactory.createApplicationContext(WorkerModule)` + `enableShutdownHooks`) (per `phase-03-videos/TD-04`)
5. Scripts `start:worker` (`node dist/worker`) e `start:worker:dev` (`nest start --watch --path tsconfig.worker.json --entryFile worker`) + `tsconfig.worker.json` com `outDir: ./dist-worker` para não colidir com o `dist/` da API em modo watch; ignorar `dist-worker/` no git

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `FfmpegService` | Integration: ffprobe/ffmpeg reais sobre vídeo gerado com `lavfi` servido pelo MinIO; arquivo inválido → `InvalidMediaError` | `src/video-processing/ffmpeg.service.integration-spec.ts` |
| `VideoProcessingService` | Unit: ramos de idempotência, cálculo do instante do frame | `src/video-processing/video-processing.service.spec.ts` |
| `VideoProcessor` + `VideoProcessingService` | Integration: Redis + MinIO + DB + FFmpeg reais — job leva a `ready` com thumbnail; mídia inválida leva a `failed` sem retry | `src/video-processing/video-processing.processor.integration-spec.ts` |
| `WorkerModule` / `VideoProcessingModule` | Unit: compilation | `src/video-processing/video-processing.module.spec.ts` |

**Dependencies:** SI-03.2, SI-03.3, SI-03.7 — contrato do job

**Acceptance criteria:**

- Um MP4 de 3s publicado como job termina `ready` com `duration_seconds ≈ 3`, `metadata.width = 320`, `metadata.height = 240` e `videos/{id}/thumbnail.jpg` (JPEG) no bucket
- Um arquivo que não é vídeo termina `failed` com `processing_error` preenchido após uma única tentativa
- `docker compose logs video-worker` mostra o worker iniciado e consumindo a fila `video-processing`

---

### SI-03.9 — Leitura Pública, Streaming, Download e Thumbnail

**Description:** Expõe a URL única do vídeo e os redirecionamentos para o storage, que atende `Range`/`206` (streaming) e download como anexo, aplicando a matriz de acesso por status.

**Technical actions:**

1. Criar `src/videos/videos.service.ts` — `findForViewer(slug, viewerId?)` aplica a matriz (não-`ready` só para o dono, senão `VIDEO_NOT_FOUND`); `getMediaUrl(slug, viewerId, kind)` exige `ready` (`VIDEO_NOT_READY` para o dono) e assina via `presignPublicGet` — `stream` com `ResponseContentType`, `download` com `ResponseContentDisposition: attachment` (nome sanitizado + `filename*` UTF-8), `thumbnail` com `image/jpeg` (per `phase-03-videos/TD-07`)
2. No `VideosController`: `GET /videos/:slug`, `GET /videos/:slug/stream`, `GET /videos/:slug/download`, `GET /videos/:slug/thumbnail` — `@Public()` + `@OptionalUser()`; mídia responde `302` com `Location` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-06`)
3. Montar `VideoResponseDto` (inclui `url` = `{APP_URL}/videos/{slug}`, `stream_url`, `download_url`, `thumbnail_url`, canal `{ id, nickname, name }`); `upload_id` e chaves de storage nunca são expostos

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: matriz de acesso por status/dono | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: DB + MinIO — URL de download contém `response-content-disposition=attachment` | `src/videos/videos.service.integration-spec.ts` |
| `GET /videos/:slug*` | E2E: anônimo vê `ready`, 404 para draft de outro, dono vê draft, 409 dono em mídia não pronta, 302 + `206` com Range na `Location` | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.4, SI-03.5

**Acceptance criteria:**

- `GET /videos/{slug}` anônimo de vídeo `ready` retorna `200`; de vídeo `draft` retorna `404 VIDEO_NOT_FOUND`; o dono autenticado recebe `200` com `status: "draft"`
- `GET /videos/{slug}/stream` retorna `302`; seguir o `Location` com `Range: bytes=0-1023` retorna `206` e `Content-Range: bytes 0-1023/<tamanho>`
- `GET /videos/{slug}/download` retorna `302` para URL que responde com `Content-Disposition: attachment`

---

### SI-03.10 — Pipeline Ponta a Ponta e Documentação da Fase

**Description:** Prova o fluxo completo (pré-cadastro → upload direto → complete → worker → `ready` → streaming) com toda a infraestrutura real e alinha a documentação de IA e arquitetura ao código.

**Technical actions:**

1. Criar `test/video-pipeline.e2e-spec.ts` — sobe a API e um `WorkerModule` no mesmo processo de teste (prefixo de fila próprio do teste), envia as partes para as URLs pré-assinadas, completa e aguarda `status = ready`; valida thumbnail, metadados e `206`
2. Atualizar `docs/diagrams/software-arch.mermaid` — fila `BullMQ (Redis)`, `Frontend → Object Storage: Uploads parts (presigned)` e API `Signs URLs` (per `phase-03-videos/TD-02` revisão IC-2)
3. Atualizar `CLAUDE.md` (raiz) e `nestjs-project/CLAUDE.md` — módulo de vídeos, endpoints, fila/worker, storage, serviços do Compose e comandos do worker
4. Atualizar `.claude/skills/testing-guide-nestjs-project/references/external-systems.md` — storage real em MinIO e fila BullMQ com prefixo por suíte (per `phase-03-videos/TD-03` revisão IC-1)
5. Regenerar `nestjs-project/openapi.json` (`npm run openapi:export`) e ajustar `api.http` com exemplos dos endpoints de vídeo

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Pipeline upload → processamento → streaming | E2E: infraestrutura real (DB, MinIO, Redis, FFmpeg) | `test/video-pipeline.e2e-spec.ts` |
| `exportSpec` | Integration: rotas `/videos` presentes no documento | `src/openapi-export.integration-spec.ts` |

**Dependencies:** SI-03.8, SI-03.9

**Acceptance criteria:**

- O e2e do pipeline termina com o vídeo `ready`, `duration_seconds > 0`, thumbnail acessível e `206` no streaming
- `openapi.json` contém as 7 rotas de vídeo; `CLAUDE.md` cita apenas arquivos e comandos existentes

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK | Gerado pela aplicação (`randomUUID`) antes do insert para compor a chave de storage |
| channel_id | uuid | FK → channels.id, not null, `ON DELETE CASCADE` | Dono do vídeo (canal do usuário autenticado) |
| slug | varchar(11) | unique, not null | Identificador da URL única — base64url aleatório de 8 bytes (TD-06) |
| title | varchar(100) | not null | Informado no pré-cadastro |
| status | enum `videos_status_enum` | not null, default `'draft'`, valores `draft`, `processing`, `ready`, `failed` | Ciclo de upload/processamento (TD-08) |
| original_filename | varchar(255) | not null | Nome enviado pelo cliente; usado só no `Content-Disposition` do download |
| content_type | varchar(100) | not null | Um de `ALLOWED_VIDEO_CONTENT_TYPES` |
| size_bytes | bigint | not null | Tamanho declarado; conferido com `HeadObject` no complete (TD-09). Transformer → `number` |
| storage_key | varchar(512) | not null | `videos/{id}/original.{ext}` (TD-03) |
| upload_id | varchar(1024) | nullable | `UploadId` do multipart; `null` após o complete. Nunca exposto |
| thumbnail_key | varchar(512) | nullable | `videos/{id}/thumbnail.jpg`, gravado pelo worker |
| duration_seconds | double precision | nullable | `format.duration` do ffprobe |
| metadata | jsonb | nullable | `VideoMetadata` (abaixo) |
| processing_error | text | nullable | Mensagem da falha terminal |
| processed_at | timestamp | nullable | Quando o worker concluiu |
| created_at | timestamp | not null, auto | `@CreateDateColumn` |
| updated_at | timestamp | not null, auto | `@UpdateDateColumn` |

**Relations:** Video → Channel (many-to-one, owning side `channel_id`); Channel → Video (one-to-many, inverse)
**Indexes:** `(slug)` unique, `(channel_id)`

**`VideoMetadata` (jsonb):** `{ format_name: string, bit_rate: number | null, width: number, height: number, video_codec: string, audio_codec: string | null, frame_rate: number | null }`

**Status transitions:**

| From | To | Who | When |
|------|----|-----|------|
| — | draft | API | `POST /videos` |
| draft | processing | API | `POST /videos/{slug}/upload/complete` com tamanho confirmado |
| draft | failed | API | complete com tamanho divergente (`VIDEO_SIZE_MISMATCH`) |
| processing | ready | Worker | probe + thumbnail concluídos |
| processing | failed | Worker | erro irrecuperável ou última tentativa falhou |

---

### API Contracts

Todas as respostas de erro seguem o envelope herdado `{ statusCode, error, message }`.

#### POST /videos (SI-03.5)

**Request headers:** `Authorization: Bearer <access_token>`, `Content-Type: application/json`

**Request body:**
- title: string, required — 1..100 caracteres
- file_name: string, required — 1..255 caracteres
- file_size: integer, required — 1..10737418240 (10 GiB)
- content_type: string, required — `video/mp4` | `video/quicktime` | `video/webm` | `video/x-matroska`

**Response 201:** `VideoResponse` (abaixo) + `upload`:
- upload.part_size: integer (bytes)
- upload.part_count: integer
- upload.expires_at: string (ISO-8601)
- upload.parts: array of `{ part_number: integer, url: string }` — `PUT` direto no storage; o cliente guarda o header `ETag` de cada resposta

**Error responses:**
- 400 VALIDATION_ERROR: corpo inválido (inclui `file_size` > 10 GiB e `content_type` fora da lista)
- 401: token ausente/inválido
- 404 CHANNEL_NOT_FOUND: usuário sem canal

---

#### GET /videos/:slug/upload (SI-03.6)

**Request headers:** `Authorization: Bearer <access_token>`

**Response 200:**
- part_size: integer
- part_count: integer
- expires_at: string (ISO-8601)
- uploaded_parts: array of `{ part_number: integer, etag: string, size: integer }`
- parts: array of `{ part_number: integer, url: string }` — apenas as partes ainda não recebidas

**Error responses:**
- 401: token ausente/inválido
- 404 VIDEO_NOT_FOUND: slug inexistente ou vídeo de outro canal
- 409 VIDEO_UPLOAD_NOT_IN_PROGRESS: `status` diferente de `draft`

---

#### POST /videos/:slug/upload/complete (SI-03.7)

**Request headers:** `Authorization: Bearer <access_token>`, `Content-Type: application/json`

**Request body:**
- parts: array, required, 1..10000 itens de `{ part_number: integer 1..10000, etag: string não vazio }`

**Response 202:** `VideoResponse` com `status: "processing"`

**Error responses:**
- 400 VALIDATION_ERROR: corpo inválido
- 400 INVALID_UPLOAD_PARTS: storage rejeitou as partes (ETag errado, ordem, parte < 5 MiB, upload inexistente)
- 400 VIDEO_SIZE_MISMATCH: objeto final difere de `file_size` (vídeo vai para `failed`)
- 401: token ausente/inválido
- 404 VIDEO_NOT_FOUND: slug inexistente ou de outro canal
- 409 VIDEO_UPLOAD_NOT_IN_PROGRESS: vídeo `ready` ou `failed`

---

#### GET /videos/:slug (SI-03.9)

**Request headers:** `Authorization: Bearer <access_token>` opcional

**Response 200 — `VideoResponse`:**
- id: string (uuid)
- slug: string
- url: string — `{APP_URL}/videos/{slug}`
- title: string
- status: `draft` | `processing` | `ready` | `failed`
- original_filename: string
- content_type: string
- size_bytes: integer
- duration_seconds: number | null
- metadata: `VideoMetadata` | null
- processing_error: string | null
- stream_url: string — `/videos/{slug}/stream`
- download_url: string — `/videos/{slug}/download`
- thumbnail_url: string | null — `/videos/{slug}/thumbnail` quando há thumbnail
- channel: `{ id: string, nickname: string, name: string }`
- created_at: string, processed_at: string | null

**Error responses:**
- 404 VIDEO_NOT_FOUND: slug inexistente, ou vídeo não `ready` e o solicitante não é o dono

---

#### GET /videos/:slug/stream · GET /videos/:slug/download · GET /videos/:slug/thumbnail (SI-03.9)

**Request headers:** `Authorization: Bearer <access_token>` opcional

**Response 302:** header `Location` com URL pré-assinada do storage (validade `VIDEO_PLAYBACK_URL_EXPIRATION_SECONDS`). O storage responde `200`, ou `206 Partial Content` + `Content-Range` quando a requisição traz `Range`. `download` assina `Content-Disposition: attachment; filename="…"; filename*=UTF-8''…`; `thumbnail` assina `Content-Type: image/jpeg`.

**Error responses:**
- 404 VIDEO_NOT_FOUND: como em `GET /videos/:slug`
- 409 VIDEO_NOT_READY: o dono pede mídia de vídeo não `ready`

#### Validation Rules — Upload

| Field | Rule | Error message |
|-------|------|---------------|
| title | string, 1..100 | title must be shorter than or equal to 100 characters |
| file_name | string, 1..255 | file_name must be shorter than or equal to 255 characters |
| file_size | inteiro ≥ 1 e ≤ 10737418240 | file_size must not be greater than 10737418240 |
| content_type | um dos 4 MIME permitidos | content_type must be one of the following values: … |
| parts[].part_number | inteiro 1..10000 | part_number must not be greater than 10000 |
| parts[].etag | string não vazia | etag should not be empty |

---

### Authorization Matrix

| Endpoint | Public | Authenticated | Notes |
|----------|--------|---------------|-------|
| POST /videos | | ✓ | Vídeo criado no canal do usuário do token |
| GET /videos/:slug/upload | | ✓ | Somente o dono; outros recebem 404 |
| POST /videos/:slug/upload/complete | | ✓ | Somente o dono; outros recebem 404 |
| GET /videos/:slug | ✓ | (opcional) | `ready`: qualquer pessoa. Não `ready`: só o dono (token opcional), demais 404 |
| GET /videos/:slug/stream | ✓ | (opcional) | Igual acima; dono com vídeo não `ready` recebe 409 |
| GET /videos/:slug/download | ✓ | (opcional) | Igual a stream |
| GET /videos/:slug/thumbnail | ✓ | (opcional) | Igual a stream |

---

### Error Catalog

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| VIDEO_NOT_FOUND | 404 | Video not found | Slug inexistente; vídeo de outro canal nas rotas de upload; vídeo não `ready` para quem não é dono |
| VIDEO_NOT_READY | 409 | Video is not ready yet | Dono pede stream/download/thumbnail de vídeo `draft`, `processing` ou `failed` |
| VIDEO_UPLOAD_NOT_IN_PROGRESS | 409 | Video upload is not in progress | `GET …/upload` fora de `draft`; `complete` com vídeo `ready`/`failed` |
| INVALID_UPLOAD_PARTS | 400 | Uploaded parts are invalid or incomplete | `CompleteMultipartUpload` rejeitado pelo storage |
| VIDEO_SIZE_MISMATCH | 400 | Uploaded file size does not match the declared size | `HeadObject.ContentLength` ≠ `size_bytes` |
| CHANNEL_NOT_FOUND | 404 | Channel not found | Usuário autenticado sem canal em `POST /videos` |

---

### Events/Messages

#### Queue `video-processing` — job `video.process`

| Field | Value |
|-------|-------|
| Broker | Redis (`REDIS_HOST`:`REDIS_PORT`), BullMQ, chave prefixada por `QUEUE_PREFIX` |
| Producer | `VideoProcessingProducer` (API) — chamado por `VideoUploadsService.complete` |
| Consumer | `VideoProcessor` (`@Processor('video-processing')`) no container `video-worker` |
| Payload | `{ videoId: string (uuid) }` |
| Options | `jobId: "video-{videoId}"` (deduplicação), `attempts: VIDEO_PROCESSING_ATTEMPTS` (3), `backoff: { type: 'exponential', delay: 5000 }`, `removeOnComplete: true`, `removeOnFail: 1000` |
| Delivery | At-least-once — o consumidor é idempotente (ignora vídeo inexistente, `ready` ou fora de `processing`) |

**Outcomes:**

| Situação | Efeito no job | Efeito no vídeo |
|----------|---------------|-----------------|
| Probe + thumbnail OK | completed | `ready`, `duration_seconds`, `metadata`, `thumbnail_key`, `processed_at` |
| Mídia inválida (sem stream de vídeo / "Invalid data") | `UnrecoverableError` → failed sem retry | `failed`, `processing_error` |
| Erro transitório (rede, storage, timeout) | retry com backoff até `attempts` | permanece `processing`; na última tentativa → `failed` |
| Vídeo removido/inexistente | completed (descartado) | — |

---

## Dependency Map

```
SI-03.1 (root — infraestrutura e configuração)
├── SI-03.2 — StorageModule (precisa de MinIO + storage.config)
├── SI-03.3 — Entidade Video + migration
│
SI-03.4 (root, independente — autenticação opcional em rotas públicas)

SI-03.2 + SI-03.3
└── SI-03.5 — Pré-cadastro + início do multipart
    └── SI-03.6 — Retomada do upload
        └── SI-03.7 — Complete + enfileiramento (contrato do job)
            └── SI-03.8 — Worker FFmpeg (consome o job; também depende de SI-03.2 e SI-03.3)

SI-03.4 + SI-03.5
└── SI-03.9 — Leitura pública, streaming, download, thumbnail

SI-03.8 + SI-03.9
└── SI-03.10 — E2E do pipeline + documentação
```

Linearized implementation order: SI-03.1 → SI-03.2, SI-03.3, SI-03.4 (paralelos) → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8 → SI-03.9 → SI-03.10

## Deliverables

- [ ] SI-03.1 — Infraestrutura de Storage, Fila e Worker no Compose + Configuração
- [ ] SI-03.2 — StorageModule (cliente S3 interno/público, multipart e URLs pré-assinadas)
- [ ] SI-03.3 — Entidade Video, Migration CreateVideos e Relação com Canal
- [ ] SI-03.4 — Autenticação Opcional em Rotas Públicas
- [ ] SI-03.5 — Pré-cadastro do Vídeo e Início do Upload Multipart
- [ ] SI-03.6 — Retomada do Upload (partes enviadas + URLs renovadas)
- [ ] SI-03.7 — Conclusão do Upload e Enfileiramento do Processamento
- [ ] SI-03.8 — Worker de Vídeo (FFmpeg): Metadados, Thumbnail e Ciclo de Falha
- [ ] SI-03.9 — Leitura Pública, Streaming, Download e Thumbnail
- [ ] SI-03.10 — Pipeline Ponta a Ponta e Documentação da Fase

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`cd nestjs-project && docker compose exec nestjs-api npm run build`)
