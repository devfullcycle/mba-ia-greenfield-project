---
kind: phase
name: phase-03-upload-processing-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-upload-processing-videos/context.md: "2026-12-06T16:33:48.030964600-03:00"
  docs/phases/phase-03-upload-processing-videos/library-refs.md: "2026-12-06T16:33:41.976221200-03:00"
  docs/decisions/technical-decisions-phase-03-upload-processing-videos.md: "2026-12-06T16:25:23.029471400-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-05T07:12:36.354013600-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Backend-only (`nestjs-project/`; the planning limit is the API endpoints and what must exist behind them): provide object storage for videos and thumbnails, a background job queue with a worker that consumes it, upload of files up to 10 GiB without holding the API (S3 multipart with API-presigned part URLs), automatic draft pre-registration of the `Video` when the upload starts, automatic post-upload processing (duration and metadata), automatic thumbnail from a video frame, a unique public URL identifier per video, streaming playback without full download, and download by the user. `next-frontend/` is deferred.

---

## Step Implementations

### SI-03.1 — Dependências, config `storage` e serviço de storage no Compose

**Description:** Instala as bibliotecas decididas, cria o namespace de config `storage` validado por Joi e adiciona o servidor S3-compatível ao Compose, para que os demais SIs encontrem storage configurado.

**Technical actions:**

1. Instalar `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` (per `phase-03-upload-processing-videos/TD-02`) e `pg-boss` (per `phase-03-upload-processing-videos/TD-03`) em `nestjs-project/package.json`
2. Criar `src/config/storage.config.ts` — `registerAs('storage', ...)` com `endpoint` (`STORAGE_ENDPOINT`, host interno), `publicEndpoint` (`STORAGE_PUBLIC_ENDPOINT`, usado só para assinar), `region`, `accessKey`, `secretKey`, `bucket`, TTLs das URLs pré-assinadas, `maxSizeBytes` (10 GiB) e `partSizeBytes` (64 MiB) (per `phase-03-upload-processing-videos/TD-02`, `TD-08`)
3. Adicionar as chaves `STORAGE_*` ao schema Joi em `src/config/env.validation.ts`, registrar `storageConfig` em `ConfigModule.forRoot({ load })` de `src/app.module.ts` e documentar as variáveis em `.env.example` (padrão `phase-01-configuracao-base/TD-01`, `TD-03`)
4. Adicionar o serviço `storage` em `nestjs-project/compose.yaml` com a imagem `cgr.dev/chainguard/minio` fixada por digest (resolver o digest com `docker pull` na implementação), `user: 0` ou volume gravável em `/data`, porta de API exposta ao host e `MINIO_API_CORS_ALLOW_ORIGIN` com a origem do frontend; hosts internos usam o nome do serviço `storage`, nunca `localhost` (per `phase-03-upload-processing-videos/TD-09`, `TD-02`)
5. Adicionar `storage` em `depends_on` de `nestjs-api` e incluir `STORAGE_ENDPOINT=http://storage:9000` / `STORAGE_PUBLIC_ENDPOINT=http://localhost:9000` nos exemplos de env

**Tests:** _(empty — Infra)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d storage` deixa o serviço `storage` em `running` e respondendo ao health endpoint S3 do servidor
- Iniciar a aplicação sem `STORAGE_ACCESS_KEY` ou `STORAGE_SECRET_KEY` falha na validação Joi com mensagem listando as variáveis ausentes
- `npx tsc --noEmit` termina com código 0 após registrar o namespace `storage`

---

### SI-03.2 — StorageModule com cliente S3 e URLs pré-assinadas

**Description:** Centraliza o acesso ao object storage em um `StorageService` que fala só a API S3, com um cliente interno e um cliente de assinatura apontando para o endpoint público.

**Technical actions:**

1. Criar `src/storage/storage.service.ts` — `StorageService` injetando `storageConfig.KEY`; cliente interno (`STORAGE_ENDPOINT`) para `HeadObject`, `PutObject`, `CreateBucket`/`HeadBucket` e `CreateMultipartUpload`; cliente de assinatura (`STORAGE_PUBLIC_ENDPOINT`) com `forcePathStyle: true`, `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'` (per `phase-03-upload-processing-videos/TD-02`; ver `library-refs.md` → `@aws-sdk/client-s3`)
2. Implementar em `StorageService`: `ensureBucket()` (executado em `OnModuleInit`), `createMultipartUpload(key, contentType)`, `presignUploadPart`, `presignListParts`, `presignCompleteMultipartUpload`, `presignAbortMultipartUpload` (via `getSignedUrl` do `@aws-sdk/s3-request-presigner`), `headObject(key)` retornando `{ size }` ou `null` se ausente, `presignGet(key, { downloadFilename? })` usando `ResponseContentDisposition` para download, e `putObject(key, body, contentType)`
3. Criar helpers de chave em `src/storage/storage-keys.ts` — `sourceKey(videoId)` = `videos/{videoId}/source` e `thumbnailKey(videoId)` = `videos/{videoId}/thumbnail.jpg` (per `phase-03-upload-processing-videos/TD-02`)
4. Criar `src/storage/storage.module.ts` exportando `StorageService` (provider único; sem `forRoot` dinâmico)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: multipart real no servidor S3 (create → URL `UploadPart` com `fetch` → `Complete` → `headObject`; objeto ausente retorna `null`; URL de `presignGet` baixa o conteúdo e respeita `response-content-disposition`) | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilation test | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- Um upload multipart de 2 partes (a primeira com no mínimo 5 MiB) feito apenas com URLs pré-assinadas termina com `headObject` retornando o tamanho somado das partes
- A URL de `presignGet` com `downloadFilename: "aula.mp4"` responde com header `Content-Disposition: attachment; filename="aula.mp4"`
- `headObject` de uma chave inexistente retorna `null` sem lançar exceção
- As URLs assinadas contêm o host de `STORAGE_PUBLIC_ENDPOINT`, não o host interno `storage`

---

### SI-03.3 — Entidade Video, gerador de `public_id` e migration

**Description:** Cria a persistência do vídeo (rascunho desde o início do upload) e o identificador público único, dentro de um `VideosModule` próprio.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` — `Video` com todos os campos de `### Data Model → Video`, enums `ProcessingStatus` (`pending_upload`, `uploaded`, `processing`, `ready`, `failed`) e `PublicationStatus` (`draft`; default), relação `ManyToOne` para `Channel` via `channel_id` (padrão de `channels/entities/channel.entity.ts`)
2. Criar `src/videos/public-id.util.ts` — `generatePublicId()` com 11 caracteres base62 via `node:crypto` (`randomBytes` + rejeição de viés), no padrão de `channels/nickname.util.ts` (per `phase-03-upload-processing-videos/TD-06`)
3. Criar `src/videos/videos.module.ts` com `TypeOrmModule.forFeature([Video])` e importá-lo em `src/app.module.ts` (entidade fica no módulo dono, não em `channels/`)
4. Gerar a migration com `npm run migration:generate` em `src/database/migrations/` (tabela `videos`, índice único em `public_id`, índices em `channel_id` e `processing_status`) e executar `npm run migration:run` (padrão `CreateAuthTokens`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: constraints (unique `public_id`, FK `channel_id`), defaults (`processing_status = pending_upload`, `publication_status = draft`) | `src/videos/entities/video.entity.integration-spec.ts` |
| `generatePublicId` | Unit: 11 caracteres, somente alfabeto base62, valores distintos em N chamadas | `src/videos/public-id.util.spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- Inserir dois `Video` com o mesmo `public_id` viola a constraint única (código Postgres `23505`)
- Um `Video` criado só com os campos obrigatórios fica com `processing_status = 'pending_upload'` e `publication_status = 'draft'`
- Inserir um `Video` com `channel_id` inexistente viola a chave estrangeira
- `npm run migration:run` aplica a migration sem erro e `npm run migration:revert` a desfaz

---

### SI-03.4 — QueueModule (produtor `pg-boss` sobre o TypeORM)

**Description:** Cria o lado produtor da fila `video.process` no Postgres existente, com adaptador que permite enfileirar dentro da transação TypeORM em andamento.

**Technical actions:**

1. Criar `src/queue/pg-boss-db.adapter.ts` — objeto `Db` do `pg-boss` (`executeSql(text, values) → { rows }`) sobre um `QueryRunner`/`EntityManager` do TypeORM; cada chamada do produtor é um único statement parametrizado (per `phase-03-upload-processing-videos/TD-03`; ver `library-refs.md` → `pg-boss`)
2. Criar `src/queue/queue.constants.ts` — nome da fila `video.process` e opções padrão de retry (`retryLimit`, `retryBackoff`, `expireInSeconds` lidos de config)
3. Criar `src/queue/queue.service.ts` — `QueueService` que na inicialização instala o schema do `pg-boss` (`start()`) e cria a fila `video.process` se ausente; expõe `enqueueVideoProcessing(videoId, { manager? })` que chama `send('video.process', { videoId }, { singletonKey: videoId, ...opções, db })`
4. Criar `src/queue/queue.module.ts` exportando `QueueService` e importá-lo onde o produtor for usado

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `QueueService` | Integration: job gravado na tabela do `pg-boss` com payload `{ videoId }`; `singletonKey` evita job duplicado; rollback da transação do chamador descarta o job | `src/queue/queue.service.integration-spec.ts` |
| `QueueModule` | Unit: compilation test | `src/queue/queue.module.spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- Enfileirar `video.process` com `{ videoId }` cria exatamente um job com esse payload no estado `created`
- Enfileirar duas vezes o mesmo `videoId` enquanto o primeiro job está ativo não cria um segundo job
- Enfileirar dentro de uma transação TypeORM que sofre rollback não deixa job na fila

---

### SI-03.5 — Endpoint POST /videos (rascunho + início do multipart)

**Description:** Pré-cadastra o vídeo como rascunho e inicia o multipart no storage antes de qualquer byte ser enviado, devolvendo o `public_id` e o plano de partes.

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-create.plan.md`
**Authorization:** Authenticated (owner = usuário do JWT)

**Technical actions:**

1. Adicionar em `src/common/exceptions/domain.exception.ts` as exceções `VideoNotFoundException` (404), `VideoTooLargeException` (413), `UnsupportedVideoFormatException` (415), `InvalidUploadStateException` (409), `UploadNotCompleteException` (409) e `VideoNotReadyException` (409), com os `errorCode` de `### Error Catalog`
2. Criar `src/videos/dto/create-video.dto.ts` (`filename`, `content_type`, `size_bytes` com `class-validator`) e `src/videos/dto/video-upload.response.dto.ts` (`public_id`, `processing_status`, `publication_status`, `part_size_bytes`, `total_parts`), com decoradores `@nestjs/swagger`
3. Criar `src/videos/videos.service.ts` — `VideosService.createDraft(userId, dto)`: resolve o canal do usuário, valida `size_bytes` ≤ 10 GiB (`VIDEO_TOO_LARGE`) e `content_type` (`UNSUPPORTED_VIDEO_FORMAT`), gera `public_id` com retry em `23505`, grava `Video` com `title` derivado de `filename`, chama `StorageService.createMultipartUpload(sourceKey(id), content_type)` e persiste `upload_id`; e `findOwnedByPublicId(publicId, userId)` lançando `VIDEO_NOT_FOUND` para inexistente ou de outro usuário (reutilizado pelos SIs seguintes)
4. Criar `src/videos/videos.controller.ts` — `POST /videos` com `@CurrentUser()`, `@HttpCode(201)`, `@ApiBearerAuth('access-token')` e respostas de erro via `ApiErrorEnvelope`; importar `StorageModule` e `ChannelsModule` em `VideosModule` e registrar controller/service

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.createDraft` | Unit: limite de tamanho, formato inválido, retry de `public_id` em `23505` (mock repo/storage) | `src/videos/videos.service.spec.ts` |
| `VideosService.createDraft` | Integration: `Video` persistido com status iniciais e `upload_id`, multipart real aberto no storage, `findOwnedByPublicId` isola por usuário | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `POST /videos` com `{ filename: "aula.mp4", content_type: "video/mp4", size_bytes: 1073741824 }` autenticado retorna `201` com `public_id` de 11 caracteres, `processing_status: "pending_upload"`, `publication_status: "draft"`, `part_size_bytes: 67108864` e `total_parts: 16`
- `POST /videos` com `size_bytes` acima de 10737418240 retorna `413` com `error: "VIDEO_TOO_LARGE"`
- `POST /videos` com `content_type: "video/avi"` retorna `415` com `error: "UNSUPPORTED_VIDEO_FORMAT"`
- `POST /videos` sem `Authorization` retorna `401`
- `POST /videos` com `size_bytes` ausente retorna `400`

---

### SI-03.6 — Endpoint POST /videos/{publicId}/upload/signatures

**Description:** Assina uma operação S3 do multipart por requisição, para que o cliente envie as partes direto ao storage e possa retomar após falha.

**Route:** POST /videos/{publicId}/upload/signatures
**Test Specs:** see `nestjs-project/specs/videos-upload-signatures.plan.md`
**Authorization:** Authenticated owner

**Technical actions:**

1. Criar `src/videos/dto/sign-upload.dto.ts` — `operation` (`@IsIn(['upload_part','list_parts','complete','abort'])`) e `part_number` (`@ValidateIf` quando `operation = upload_part`, `@IsInt`, `@Min(1)`), e `src/videos/dto/upload-signature.response.dto.ts` (`url`, `method`, `expires_at`)
2. Adicionar `VideosService.signUploadOperation(publicId, userId, dto)` — usa `findOwnedByPublicId`, exige `processing_status = pending_upload` (`INVALID_UPLOAD_STATE`), valida `part_number` ≤ `total_parts` calculado de `size_bytes` e delega ao método `presign*` correspondente de `StorageService`, calculando `expires_at` pelo TTL configurado
3. Adicionar `POST /videos/:publicId/upload/signatures` em `VideosController` (`@HttpCode(201)`, `@ApiBearerAuth('access-token')`, erros via `ApiErrorEnvelope`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.signUploadOperation` | Unit: mapeamento operação → método de assinatura, estado inválido, `part_number` fora do intervalo, vídeo de outro usuário (mock storage/repo) | `src/videos/videos.service.sign-upload.spec.ts` |

**Dependencies:** SI-03.5

**Acceptance criteria:**

- `POST /videos/{publicId}/upload/signatures` com `{ operation: "upload_part", part_number: 1 }` retorna `201` com `url`, `method: "PUT"` e `expires_at`
- A mesma rota com `{ operation: "upload_part" }` sem `part_number` retorna `400`
- A mesma rota com `part_number` maior que `total_parts` retorna `400`
- `POST` para o `publicId` de outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`
- `POST` quando `processing_status` não é `pending_upload` retorna `409` com `error: "INVALID_UPLOAD_STATE"`

---

### SI-03.7 — Endpoint POST /videos/{publicId}/upload/completion

**Description:** Confirma o fim do upload verificando o objeto no storage, marca o vídeo como `uploaded` e enfileira o processamento na mesma transação.

**Route:** POST /videos/{publicId}/upload/completion
**Test Specs:** see `nestjs-project/specs/videos-upload-completion.plan.md`
**Authorization:** Authenticated owner

**Technical actions:**

1. Adicionar `VideosService.completeUpload(publicId, userId)` — usa `findOwnedByPublicId`, exige `processing_status = pending_upload` (`INVALID_UPLOAD_STATE`), chama `StorageService.headObject(sourceKey(id))` e lança `UPLOAD_NOT_COMPLETE` se o objeto não existir ou o tamanho for diferente de `size_bytes`
2. Na mesma transação TypeORM, atualizar `processing_status = uploaded`, limpar `upload_id` e chamar `QueueService.enqueueVideoProcessing(id, { manager })` para que a gravação e o job sejam atômicos (per `phase-03-upload-processing-videos/TD-03`)
3. Criar `src/videos/dto/upload-completion.response.dto.ts` (`public_id`, `processing_status`) e adicionar `POST /videos/:publicId/upload/completion` em `VideosController` com `@HttpCode(202)`; importar `QueueModule` em `VideosModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.completeUpload` | Unit: objeto ausente, tamanho divergente, estado inválido, sucesso chama o enqueue (mock storage/queue) | `src/videos/videos.service.complete-upload.spec.ts` |
| `VideosService.completeUpload` | Integration: status `uploaded` e job `video.process` gravados juntos; falha no enqueue faz rollback do status | `src/videos/videos.service.complete-upload.integration-spec.ts` |

**Dependencies:** SI-03.4, SI-03.5

**Acceptance criteria:**

- `POST /videos/{publicId}/upload/completion` após o multipart completo retorna `202` com `processing_status: "uploaded"` e existe um job `video.process` com `{ videoId }` na fila
- A mesma rota sem o objeto no storage retorna `409` com `error: "UPLOAD_NOT_COMPLETE"` e o vídeo continua em `pending_upload`
- A mesma rota com objeto de tamanho diferente de `size_bytes` retorna `409` com `error: "UPLOAD_NOT_COMPLETE"`
- A segunda chamada após o sucesso retorna `409` com `error: "INVALID_UPLOAD_STATE"` e não cria novo job
- `POST` para o `publicId` de outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.8 — Worker: segundo entrypoint, imagem com FFmpeg e serviço no Compose

**Description:** Cria o processo do worker como segundo entrypoint do mesmo projeto, em container próprio com FFmpeg, sem servidor HTTP.

**Technical actions:**

1. Refatorar `nestjs-project/Dockerfile.dev` em targets nomeados — `api` (comportamento atual, target padrão) e `worker` (mesma base mais `ffmpeg` via `apt`, que fornece `ffprobe`) (per `phase-03-upload-processing-videos/TD-04`)
2. Criar `src/worker/worker.module.ts` — `WorkerModule` com `ConfigModule` (mesmas configs e schema Joi), `TypeOrmModule.forRootAsync` (padrão de `app.module.ts`), `TypeOrmModule.forFeature([Video])` e `StorageModule`
3. Criar `src/worker.ts` — `NestFactory.createApplicationContext(WorkerModule)` com `enableShutdownHooks()` (sem `listen`)
4. Adicionar scripts `start:worker` (`nest start --entryFile worker`) e `start:worker:dev` (`nest start --watch --entryFile worker`) em `package.json`
5. Adicionar o serviço `video-worker` em `nestjs-project/compose.yaml` — `build.target: worker`, mesmo volume do código, `depends_on` com `db` (healthy) e `storage`, variáveis `DB_HOST=db` e `STORAGE_ENDPOINT=http://storage:9000` (nomes de serviço, nunca `localhost`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Unit: compilation test | `src/worker/worker.module.spec.ts` |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `docker compose up -d video-worker` mantém o serviço em `running` sem expor porta HTTP
- `docker compose exec video-worker ffprobe -version` retorna a versão instalada
- O container `nestjs-api` continua sem `ffmpeg` e a API sobe com `start:dev` sem depender do worker
- `npx tsc --noEmit` termina com código 0 incluindo `src/worker.ts`

---

### SI-03.9 — MediaToolsService: ffprobe e extração de frame via `child_process.spawn`

**Description:** Encapsula a execução de `ffprobe` e `ffmpeg` sobre uma URL pré-assinada, devolvendo metadados normalizados e um frame JPEG em memória.

**Technical actions:**

1. Criar `src/worker/media/media-tools.service.ts` — `probe(url)` executa `ffprobe -v error -show_format -show_streams -of json <url>` com `spawn` (sem shell, argumentos em array) e retorna `{ durationSeconds, width, height, videoCodec, audioCodec, bitrate, container }` (per `phase-03-upload-processing-videos/TD-05`)
2. Em `probe`, rejeitar o arquivo (erro tipado `UnsupportedMediaError`) quando o container real não for MP4 ou WebM (per `phase-03-upload-processing-videos/TD-08`)
3. Implementar `extractFrame(url, atSeconds)` com `ffmpeg -ss <t> -i <url> -frames:v 1 -f image2pipe -vcodec mjpeg pipe:1`, devolvendo o JPEG como `Buffer`
4. Implementar o fallback por job `withLocalCopy(url, fn)` que baixa a origem para um arquivo temporário e apaga ao final, usado quando a leitura direta da URL falhar (per `phase-03-upload-processing-videos/TD-05`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `MediaToolsService.probe` | Unit: parsing do JSON do `ffprobe` (com e sem stream de áudio), container não suportado, saída de erro do processo (spawn mockado) | `src/worker/media/media-tools.service.spec.ts` |
| `MediaToolsService` | Integration: `ffprobe`/`ffmpeg` reais sobre um MP4 curto gerado no teste com `ffmpeg -f lavfi` (executar no container `video-worker`) | `src/worker/media/media-tools.service.integration-spec.ts` |

**Dependencies:** SI-03.8

**Acceptance criteria:**

- `probe` de um MP4 de 3 segundos com áudio retorna duração próxima de 3, `width`/`height` do arquivo, `videoCodec` e `audioCodec` preenchidos
- `probe` de um MP4 sem trilha de áudio retorna `audioCodec: null`
- `probe` de um arquivo que não é MP4/WebM lança `UnsupportedMediaError`
- `extractFrame` devolve um buffer que começa com a assinatura JPEG (`FF D8`)

---

### SI-03.10 — Consumidor `video.process`: metadados e thumbnail

**Description:** Consome a fila no worker, extrai os metadados e a thumbnail do vídeo enviado e leva o `Video` ao estado `ready` ou `failed`, de forma idempotente.

**Technical actions:**

1. Criar `src/worker/worker-queue.service.ts` — `WorkerQueueService` com conexão `pg-boss` própria (parâmetros de `databaseConfig`, sem reaproveitar o `DataSource` da API), que em `OnApplicationBootstrap` inicia o `pg-boss`, garante a fila `video.process` e registra `work('video.process', handler)`; encerra com `stop()` no shutdown (per `phase-03-upload-processing-videos/TD-03`, `TD-04`)
2. Criar `src/worker/video-processor.service.ts` — `VideoProcessorService.process(videoId)`: ignora se o vídeo já está `ready`; marca `processing`; gera URL GET pré-assinada de `sourceKey(videoId)` via `StorageService`; chama `MediaToolsService.probe` (fallback `withLocalCopy` se a leitura da URL falhar)
3. Em `process`, extrair um frame em ~10% da duração (`extractFrame`), gravar `thumbnailKey(videoId)` com `StorageService.putObject`, persistir `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `bitrate`, `container`, `thumbnail_key` e marcar `ready` (per `phase-03-upload-processing-videos/TD-05`)
4. Tratar falhas: `UnsupportedMediaError` marca `failed` com `failure_reason` e conclui o job sem repetir; erros transitórios são relançados para o retry do `pg-boss`, e na última tentativa o vídeo vira `failed`
5. Registrar `WorkerQueueService`, `VideoProcessorService` e `MediaToolsService` em `WorkerModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessorService` | Unit: já `ready` é ignorado, formato não suportado marca `failed`, erro transitório relançado, thumbnail em ~10% da duração (mock storage/media) | `src/worker/video-processor.service.spec.ts` |
| `VideoProcessorService` | Integration: transições de status e metadados persistidos no Postgres, sem duplicar efeitos ao reprocessar | `src/worker/video-processor.service.integration-spec.ts` |
| `WorkerQueueService` | Integration: job `video.process` enfileirado é consumido e o `Video` chega a `ready` com MP4 real no storage (executar no container `video-worker`) | `src/worker/worker-queue.service.integration-spec.ts` |

**Dependencies:** SI-03.4, SI-03.9

**Acceptance criteria:**

- Após enfileirar `video.process` para um MP4 válido, o `Video` passa por `processing` e termina em `ready` com `duration_seconds`, `width`, `height`, `video_codec`, `container` e `bitrate` preenchidos
- O objeto `videos/{videoId}/thumbnail.jpg` existe no storage e `thumbnail_key` aponta para ele
- Um arquivo que não é MP4/WebM termina em `failed` com `failure_reason` preenchido e o job é concluído sem novas tentativas
- Processar duas vezes o mesmo `videoId` já `ready` não altera os metadados nem recria a thumbnail
- Um vídeo sem trilha de áudio termina em `ready` com `audio_codec` nulo

---

### SI-03.11 — Endpoint GET /videos/{publicId}

**Description:** Expõe ao dono o estado do vídeo, os metadados extraídos e a URL da thumbnail, permitindo acompanhar o processamento.

**Route:** GET /videos/{publicId}
**Test Specs:** see `nestjs-project/specs/videos-get.plan.md`
**Authorization:** Authenticated owner

**Technical actions:**

1. Criar `src/videos/dto/video.response.dto.ts` com os campos de `### API Contracts → GET /videos/{publicId}` (converter `bigint` retornado como string em número) e decoradores `@nestjs/swagger`
2. Adicionar `VideosService.getOwnedVideo(publicId, userId)` — usa `findOwnedByPublicId` e, quando `thumbnail_key` existe, inclui `thumbnail_url` via `StorageService.presignGet`
3. Adicionar `GET /videos/:publicId` em `VideosController` (`@ApiBearerAuth('access-token')`, erros via `ApiErrorEnvelope`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getOwnedVideo` | Unit: `thumbnail_url` só com `thumbnail_key`, conversão de `bigint`, vídeo de outro usuário (mock repo/storage) | `src/videos/videos.service.get-owned-video.spec.ts` |

**Dependencies:** SI-03.5, SI-03.10 _(os critérios de metadados e thumbnail exigem o processamento do worker)_

**Acceptance criteria:**

- `GET /videos/{publicId}` do dono retorna `200` com `processing_status`, `publication_status: "draft"`, `size_bytes` numérico e `thumbnail_url: null` enquanto não houver thumbnail
- A mesma rota após o processamento retorna `thumbnail_url` com URL pré-assinada e `duration_seconds` preenchido
- `GET` para o `publicId` de outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`
- `GET` sem `Authorization` retorna `401`

---

### SI-03.12 — Endpoint GET /videos/{publicId}/playback

**Description:** Emite a URL pré-assinada de curta duração para reprodução em streaming, com Range direto no storage.

**Route:** GET /videos/{publicId}/playback
**Test Specs:** see `nestjs-project/specs/videos-playback.plan.md`
**Authorization:** Authenticated owner

**Technical actions:**

1. Criar `src/videos/dto/video-url.response.dto.ts` (`url`, `expires_at`), compartilhado com o endpoint de download, com decoradores `@nestjs/swagger`
2. Adicionar `VideosService.getPlaybackUrl(publicId, userId)` — usa `findOwnedByPublicId`, exige `processing_status = ready` (`VIDEO_NOT_READY`) e devolve `StorageService.presignGet(sourceKey(id))` com o TTL de playback da config (per `phase-03-upload-processing-videos/TD-07`)
3. Adicionar `GET /videos/:publicId/playback` em `VideosController` (`@ApiBearerAuth('access-token')`, erros via `ApiErrorEnvelope`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getPlaybackUrl` | Unit: vídeo não `ready`, vídeo de outro usuário, `expires_at` coerente com o TTL (mock storage/repo) | `src/videos/videos.service.playback.spec.ts` |

**Dependencies:** SI-03.5, SI-03.10 _(só há vídeo `ready` depois do processamento do worker)_

**Acceptance criteria:**

- `GET /videos/{publicId}/playback` de um vídeo `ready` retorna `200` com `url` e `expires_at`
- Uma requisição `GET` com `Range: bytes=0-1023` à `url` retornada responde `206` com 1024 bytes
- `GET` de um vídeo ainda em `processing` retorna `409` com `error: "VIDEO_NOT_READY"`
- `GET` para o `publicId` de outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.13 — Endpoint GET /videos/{publicId}/download

**Description:** Emite a URL pré-assinada que força o download do arquivo original com o nome de arquivo do envio.

**Route:** GET /videos/{publicId}/download
**Test Specs:** see `nestjs-project/specs/videos-download.plan.md`
**Authorization:** Authenticated owner

**Technical actions:**

1. Adicionar `VideosService.getDownloadUrl(publicId, userId)` — usa `findOwnedByPublicId`, exige `processing_status = ready` (`VIDEO_NOT_READY`) e devolve `StorageService.presignGet(sourceKey(id), { downloadFilename: original_filename })`, que aplica `response-content-disposition` de anexo (per `phase-03-upload-processing-videos/TD-07`)
2. Adicionar `GET /videos/:publicId/download` em `VideosController` reutilizando `VideoUrlResponseDto` (`@ApiBearerAuth('access-token')`, erros via `ApiErrorEnvelope`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getDownloadUrl` | Unit: nome do arquivo repassado ao storage, vídeo não `ready`, vídeo de outro usuário (mock storage/repo) | `src/videos/videos.service.download.spec.ts` |

**Dependencies:** SI-03.12

**Acceptance criteria:**

- `GET /videos/{publicId}/download` de um vídeo `ready` retorna `200` com `url` e `expires_at`
- Um `GET` à `url` retornada responde com `Content-Disposition: attachment` contendo o nome original do arquivo
- `GET` de um vídeo ainda em `uploaded` retorna `409` com `error: "VIDEO_NOT_READY"`
- `GET` para o `publicId` de outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.14 — Atualizar o contrato OpenAPI e os exemplos de requisição

**Description:** Mantém o `openapi.json` versionado e o `api.http` alinhados com os novos endpoints de vídeo (per `openapi-docs-nestjs/TD-02`).

**Technical actions:**

1. Executar `npm run openapi:export` no container `nestjs-api` e versionar o `nestjs-project/openapi.json` atualizado, contendo as seis rotas de `### API Contracts` e o schema `ApiErrorEnvelope` reutilizado
2. Adicionar em `nestjs-project/api.http` exemplos das seis rotas de `/videos` (criar rascunho, assinar `upload_part`, concluir, consultar, `playback`, `download`) seguindo o formato dos exemplos de autenticação

**Tests:** _(empty — Infra)_

**Dependencies:** SI-03.5, SI-03.6, SI-03.7, SI-03.11, SI-03.12, SI-03.13

**Acceptance criteria:**

- `openapi.json` contém os paths `/videos`, `/videos/{publicId}`, `/videos/{publicId}/upload/signatures`, `/videos/{publicId}/upload/completion`, `/videos/{publicId}/playback` e `/videos/{publicId}/download`
- Rodar `npm run openapi:export` novamente não gera diferença no `openapi.json`

---

## Technical Specifications

### Data Model

#### Video

Owned by a new `VideosModule` (`src/videos/entities/video.entity.ts`) — not by `channels/` or `users/` (single responsibility). Created as a draft by the create-draft endpoint, before any byte is uploaded (per `phase-03-upload-processing-videos/TD-01`).

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated |
| public_id | varchar(11) | unique, not null — base62, 11 chars, generated with `node:crypto`; retry on unique violation 23505 (per `phase-03-upload-processing-videos/TD-06`) |
| channel_id | uuid | FK → `channels.id`, not null |
| title | varchar(255) | not null — defaults to the original file name without extension (editable in Phase 04) |
| original_filename | varchar(255) | not null |
| content_type | varchar(100) | not null — `video/mp4` or `video/webm` (per `phase-03-upload-processing-videos/TD-08`) |
| size_bytes | bigint | not null — declared at create, ≤ 10 GiB; verified against `HeadObject` at upload completion |
| upload_id | varchar(255) | nullable — S3 multipart `UploadId`; cleared after completion/abort |
| processing_status | enum | not null, default `pending_upload` — `pending_upload` → `uploaded` → `processing` → `ready` \| `failed` (per `phase-03-upload-processing-videos/TD-01`) |
| publication_status | enum | not null, default `draft` — separate from `processing_status` so Phase 04's publish/visibility flow does not reshape the table (per `phase-03-upload-processing-videos/TD-01`) |
| duration_seconds | numeric(12,3) | nullable — set by the worker |
| width | integer | nullable — set by the worker |
| height | integer | nullable — set by the worker |
| video_codec | varchar(50) | nullable — set by the worker |
| audio_codec | varchar(50) | nullable — set by the worker (null when the file has no audio stream) |
| bitrate | bigint | nullable — bits per second, set by the worker |
| container | varchar(100) | nullable — container format reported by `ffprobe`, set by the worker |
| thumbnail_key | varchar(255) | nullable — `videos/{videoId}/thumbnail.jpg` once generated |
| failure_reason | varchar(255) | nullable — set when `processing_status = failed` |
| created_at | timestamptz | default now() |
| updated_at | timestamptz | default now(), updated on change |

Storage object keys (not columns — derived from `id`, per `phase-03-upload-processing-videos/TD-02`): source `videos/{videoId}/source`, thumbnail `videos/{videoId}/thumbnail.jpg`.

**Relations:** `Channel` has many `Video` (many-to-one from `Video.channel_id`; ownership of a video = `channel.user_id` equals the authenticated user).
**Indexes:** unique on `public_id`; index on `channel_id`; index on `processing_status`.
**Migration:** generated with the TypeORM CLI as a new file under `src/database/migrations/` (pattern: `CreateAuthTokens`); `synchronize` stays `false`. `bigint` columns are returned as strings by the driver — map to number in the response DTO.

### API Contracts

All endpoints are protected by the global `JwtAuthGuard` (no `@Public()`), documented with `@nestjs/swagger` (`@ApiBearerAuth('access-token')`, `ApiErrorEnvelope` for errors) and exported through the existing `openapi.json` flow. The browser never calls these endpoints directly (strict BFF is a frontend concern and deferred here); the part bytes go client → storage through presigned URLs (per `phase-03-upload-processing-videos/TD-01`). `{publicId}` is the 11-char `public_id`.

#### POST /videos (SI-03.5)

Pre-registers the draft `Video`, fixes the storage key and starts the S3 multipart upload (per `phase-03-upload-processing-videos/TD-01`, `TD-02`, `TD-08`).

**Request headers:**
- Authorization: Bearer {access_token}
- Content-Type: application/json

**Request body:**
- filename: string, required — original file name, max 255 characters
- content_type: string, required — one of `video/mp4`, `video/webm`
- size_bytes: integer, required — min 1, max 10737418240 (10 GiB)

**Response 201:**
- public_id: string (11 chars)
- processing_status: string — `pending_upload`
- publication_status: string — `draft`
- part_size_bytes: integer — 67108864 (64 MiB)
- total_parts: integer — `ceil(size_bytes / part_size_bytes)`

**Error responses:**
- 401 INVALID_TOKEN / TOKEN_EXPIRED: missing, invalid or expired access token
- 413 VIDEO_TOO_LARGE: when `size_bytes` exceeds 10 GiB
- 415 UNSUPPORTED_VIDEO_FORMAT: when `content_type` is not `video/mp4` or `video/webm`
- 400 validation error: when the request body fails schema validation

---

#### POST /videos/{publicId}/upload/signatures (SI-03.6)

Signs **one** S3 operation of the multipart upload against `STORAGE_PUBLIC_ENDPOINT` (per `phase-03-upload-processing-videos/TD-02`). The browser-facing client uses the returned URL directly against storage; ETag handling stays client-side.

**Request headers:**
- Authorization: Bearer {access_token}
- Content-Type: application/json

**Request body:**
- operation: string, required — one of `upload_part`, `list_parts`, `complete`, `abort`
- part_number: integer, required when `operation = upload_part` — min 1, max `total_parts`

**Response 201:**
- url: string — presigned URL (short-lived)
- method: string — `PUT` for `upload_part`, `GET` for `list_parts`, `POST` for `complete`, `DELETE` for `abort`
- expires_at: string (ISO-8601)

**Error responses:**
- 401 INVALID_TOKEN / TOKEN_EXPIRED: missing, invalid or expired access token
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not owned by the caller
- 409 INVALID_UPLOAD_STATE: when `processing_status` is not `pending_upload`
- 400 validation error: when `operation` is invalid or `part_number` is missing / out of range

---

#### POST /videos/{publicId}/upload/completion (SI-03.7)

"Upload finished": verifies the object with `HeadObject`, moves the video to `uploaded` and enqueues the processing job in the same flow (per `phase-03-upload-processing-videos/TD-01`, `TD-03`). The client calls this after completing the multipart upload against storage.

**Request headers:**
- Authorization: Bearer {access_token}

**Response 202:**
- public_id: string
- processing_status: string — `uploaded`

**Error responses:**
- 401 INVALID_TOKEN / TOKEN_EXPIRED: missing, invalid or expired access token
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not owned by the caller
- 409 INVALID_UPLOAD_STATE: when `processing_status` is not `pending_upload`
- 409 UPLOAD_NOT_COMPLETE: when the source object is missing in storage or its size differs from `size_bytes`

---

#### GET /videos/{publicId} (SI-03.9)

Returns the video state and extracted metadata. In this phase only the owner can read a video (all videos are `draft`); visibility rules for unlisted/public arrive in Phases 04/05.

**Request headers:**
- Authorization: Bearer {access_token}

**Response 200:**
- public_id: string
- title: string
- processing_status: string — `pending_upload` | `uploaded` | `processing` | `ready` | `failed`
- publication_status: string — `draft`
- size_bytes: integer
- duration_seconds: number | null
- width: integer | null
- height: integer | null
- video_codec: string | null
- audio_codec: string | null
- bitrate: integer | null
- container: string | null
- thumbnail_url: string | null — presigned GET URL, only when the thumbnail exists
- failure_reason: string | null
- created_at: string (ISO-8601)

**Error responses:**
- 401 INVALID_TOKEN / TOKEN_EXPIRED: missing, invalid or expired access token
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not owned by the caller

---

#### GET /videos/{publicId}/playback (SI-03.9)

Issues a short-lived presigned GET URL for streaming; the player does HTTP Range requests directly against storage (per `phase-03-upload-processing-videos/TD-07`).

**Request headers:**
- Authorization: Bearer {access_token}

**Response 200:**
- url: string — presigned GET URL
- expires_at: string (ISO-8601)

**Error responses:**
- 401 INVALID_TOKEN / TOKEN_EXPIRED: missing, invalid or expired access token
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not owned by the caller
- 409 VIDEO_NOT_READY: when `processing_status` is not `ready`

---

#### GET /videos/{publicId}/download (SI-03.9)

Issues a short-lived presigned GET URL whose `response-content-disposition` is `attachment` with the original file name (per `phase-03-upload-processing-videos/TD-07`).

**Request headers:**
- Authorization: Bearer {access_token}

**Response 200:**
- url: string — presigned GET URL
- expires_at: string (ISO-8601)

**Error responses:**
- 401 INVALID_TOKEN / TOKEN_EXPIRED: missing, invalid or expired access token
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not owned by the caller
- 409 VIDEO_NOT_READY: when `processing_status` is not `ready`

---

#### Validation Rules — upload

- `size_bytes`: integer, min 1, max 10737418240 — `VIDEO_TOO_LARGE` (413) when above the limit, checked by the service so the catalog code is returned instead of a generic validation error
- `content_type`: only `video/mp4` and `video/webm` — `UNSUPPORTED_VIDEO_FORMAT` (415); the real format is verified later by `ffprobe` in the worker (per `phase-03-upload-processing-videos/TD-08`)
- `part_number`: integer between 1 and `total_parts` (≤ 10,000 by S3 contract; ≈ 160 for 10 GiB with 64 MiB parts)
- Presigned URL TTLs come from config (`storage` namespace), never hardcoded

### Authorization Matrix

Every endpoint requires authentication (global `JwtAuthGuard`, no `@Public()`). Ownership (`Video.channel_id` → `channels.user_id` equals the JWT `sub`) is checked in `VideosService`, not in the controller or guard. A non-owner receives `404 VIDEO_NOT_FOUND` so the existence of other users' videos is not disclosed. Anonymous read access to videos is not part of this phase (Phases 04/05 add publication/visibility rules on top of the access check defined here, per `phase-03-upload-processing-videos/TD-07`).

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ | ✓ | ✓ |
| POST /videos/{publicId}/upload/signatures | ✗ | ✗ | ✓ |
| POST /videos/{publicId}/upload/completion | ✗ | ✗ | ✓ |
| GET /videos/{publicId} | ✗ | ✗ | ✓ |
| GET /videos/{publicId}/playback | ✗ | ✗ | ✓ |
| GET /videos/{publicId}/download | ✗ | ✗ | ✓ |

---

### Error Catalog

Same error envelope already used by `DomainExceptionFilter` (`{ statusCode, error, message }` with a domain `error` code), inherited from `phase-02-auth/TD-07`. New codes are added as `DomainException` subclasses in `src/common/exceptions/domain.exception.ts`. Existing `INVALID_TOKEN` / `TOKEN_EXPIRED` are reused for authentication failures.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | Vídeo inexistente, ou que pertence a outro usuário |
| VIDEO_TOO_LARGE | 413 | `size_bytes` acima de 10 GiB no create-draft |
| UNSUPPORTED_VIDEO_FORMAT | 415 | `content_type` diferente de `video/mp4` / `video/webm` |
| INVALID_UPLOAD_STATE | 409 | Operação de upload com `processing_status` diferente de `pending_upload` |
| UPLOAD_NOT_COMPLETE | 409 | Conclusão solicitada sem objeto no storage ou com tamanho diferente do declarado |
| VIDEO_NOT_READY | 409 | Playback/download solicitado com `processing_status` diferente de `ready` |

Worker-side failures are not HTTP errors: they set `processing_status = failed` and `failure_reason` (e.g., `ffprobe` cannot read the file or the real format is not MP4/WebM, per `phase-03-upload-processing-videos/TD-08`).

---

### Events/Messages

#### video.process

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideosService` (upload completion, per `phase-03-upload-processing-videos/TD-03`) — a single parameterised `send` through the pg-boss `Db` adapter over the TypeORM `QueryRunner`
**Consumer:** `VideoWorker` — second entrypoint `src/worker.ts` running as the `video-worker` Compose service (per `phase-03-upload-processing-videos/TD-04`); owns its own pg-boss connection
**Trigger:** the upload completion endpoint moved the video to `uploaded`
**Delivery semantics:** at-least-once (pg-boss retries) — the handler must be idempotent: it skips videos already `ready` and overwrites metadata/thumbnail deterministically (per `phase-03-upload-processing-videos/TD-03`)
**Processing:** sets `processing_status = processing`; runs `ffprobe` on a presigned GET URL of `videos/{videoId}/source` (temp-disk download as per-job fallback); extracts one JPEG frame at ~10% of the duration to `videos/{videoId}/thumbnail.jpg`; persists duration, resolution, codecs, bitrate, container; ends in `ready` or `failed` (per `phase-03-upload-processing-videos/TD-05`)

---

## Dependency Map

SI-03.1 (root — dependências, config `storage`, storage no Compose)
├── SI-03.2 — depends on SI-03.1 (config `storage` antes do `StorageService`)
│   ├── SI-03.5 — depends on SI-03.2 + SI-03.3 (storage e entidade antes de criar o rascunho)
│   │   ├── SI-03.6 — depends on SI-03.5 (reutiliza `findOwnedByPublicId`)
│   │   ├── SI-03.7 — depends on SI-03.4 + SI-03.5 (fila e rascunho antes da conclusão)
│   │   ├── SI-03.11 — depends on SI-03.5 + SI-03.10 (metadados vêm do worker)
│   │   └── SI-03.12 — depends on SI-03.5 + SI-03.10 (só há vídeo `ready` após o worker)
│   │       └── SI-03.13 — depends on SI-03.12 (reutiliza `VideoUrlResponseDto`)
│   └── SI-03.8 — depends on SI-03.2 + SI-03.3 (worker usa storage e entidade)
│       └── SI-03.9 — depends on SI-03.8 (FFmpeg na imagem do worker)
│           └── SI-03.10 — depends on SI-03.4 + SI-03.9 (consumidor usa fila e ferramentas de mídia)
├── SI-03.3 — depends on SI-03.1 (entidade e migration; independente do storage)
└── SI-03.4 — depends on SI-03.1 (fila; independente de storage e entidade)
SI-03.14 — depends on SI-03.5, SI-03.6, SI-03.7, SI-03.11, SI-03.12, SI-03.13 (openapi.json final)

---

## Deliverables

- [ ] SI-03.1 — Dependências, config `storage` e serviço de storage no Compose
- [ ] SI-03.2 — StorageModule com cliente S3 e URLs pré-assinadas
- [ ] SI-03.3 — Entidade Video, gerador de `public_id` e migration
- [ ] SI-03.4 — QueueModule (produtor `pg-boss` sobre o TypeORM)
- [ ] SI-03.5 — Endpoint POST /videos (rascunho + início do multipart)
- [x] SI-03.6 — Endpoint POST /videos/{publicId}/upload/signatures
- [ ] SI-03.7 — Endpoint POST /videos/{publicId}/upload/completion
- [ ] SI-03.8 — Worker: segundo entrypoint, imagem com FFmpeg e serviço no Compose
- [ ] SI-03.9 — MediaToolsService: ffprobe e extração de frame via `child_process.spawn`
- [ ] SI-03.10 — Consumidor `video.process`: metadados e thumbnail
- [ ] SI-03.11 — Endpoint GET /videos/{publicId}
- [ ] SI-03.12 — Endpoint GET /videos/{publicId}/playback
- [ ] SI-03.13 — Endpoint GET /videos/{publicId}/download
- [ ] SI-03.14 — Atualizar o contrato OpenAPI e os exemplos de requisição

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] Integration tests de mídia e do consumidor pass no container do worker (`cd nestjs-project && docker compose exec video-worker npm run test:integration`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
