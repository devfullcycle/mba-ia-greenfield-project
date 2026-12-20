# phase-03-videos — Progress

**Status:** completed
**SIs:** 12/12 completed

### SI-03.1.1 — Infra: MinIO no Docker Compose e variáveis de storage
- **Status:** completed
- **Tests:** 14 passing (`src/config/env.validation.integration-spec.ts`)
- **Observations:**
  - **Imagem:** as imagens oficiais `minio/minio` e `minio/mc` não existem mais no Docker Hub (e o Quay exige login). Por decisão do usuário, `minio` e `minio-init` usam `cgr.dev/chainguard/minio` (inclui shell e `mc`; a `minio-client` da Chainguard não tem shell). A imagem só publica a tag `latest` sem assinatura paga, então não há versão fixada.
  - **Lifecycle:** o MinIO rejeita uma regra só com `AbortIncompleteMultipartUpload` e descarta a ação em silêncio quando ela vem com outra ação (confirmado com `mc ilm rule export`). Por decisão do usuário, o backstop local é a limpeza nativa `MINIO_API_STALE_UPLOADS_EXPIRY=48h` no serviço `minio`, e o `minio-init` só cria o bucket. O AC "bucket tem regra de lifecycle AbortIncompleteMultipartUpload" foi substituído por essa configuração (verificada via `mc admin config get --json` → `envOverride` 48h). A regra continua sendo requisito do bucket S3 de produção — sugestão: registrar como Revision no TD-02/TD-04 via `/decide`.
  - **Boot sem `S3_*`:** coberto pelo teste do schema Joi (que o `ConfigModule` usa em `app.module.ts`). A tentativa de bootar o `dist/main.js` dentro do container não produziu saída em 150s (carregamento lento pelo bind mount no Windows), então não serviu como verificação.
  - **Fora do escopo:** `.env.example` tem `MAIL_FROM="StreamTube" <noreply@streamtube.com>` sem aspas no valor inteiro, o mesmo problema já corrigido no `.env`.
  - **Para o SI-03.4 em diante:** dentro do container, `S3_PUBLIC_ENDPOINT=http://localhost:9000` não alcança o MinIO; os specs E2E preveem apontá-lo para o endpoint interno no ambiente de teste.
  - **Ferramentas:** no Git Bash, comandos `docker` com caminhos absolutos precisam de `MSYS_NO_PATHCONV=1`.

### SI-03.1.2 — Implementar StorageModule com clientes S3 interno e de assinatura
- **Status:** completed
- **Tests:** 7 passing (`src/storage/storage.module.spec.ts`, `src/storage/storage.service.integration-spec.ts`); `tsc --noEmit` exit 0
- **Observations:**
  - Os dois `S3Client` usam `requestChecksumCalculation`/`responseChecksumValidation: 'WHEN_REQUIRED'`. No padrão `WHEN_SUPPORTED`, o SDK põe CRC32 na URL de `UploadPart` e `x-amz-checksum-mode` no `GetObject`, que clientes HTTP comuns (browser, curl, ffmpeg) não atendem.
  - `signGetObjectUrl` recebe `audience: 'client' | 'internal'`: `client` assina com `S3_PUBLIC_ENDPOINT` e `internal` com `S3_ENDPOINT` (URLs consumidas pelo worker, TD-09).
  - O override de `S3_PUBLIC_ENDPOINT` nas suítes de teste é feito por `src/test/setup-env.ts`, registrado em `setupFiles` do Jest unit (`package.json`) e e2e (`test/jest-e2e.json`), depois do `dotenv/config`.
  - O AC "URL de `UploadPart` tem o host de `S3_PUBLIC_ENDPOINT`" é verificado com um endpoint público distinto injetado via `overrideProvider(storageConfig.KEY)`, já que nas suítes os dois endpoints são iguais.

### SI-03.2 — Criar entidade Video, migration e gerador de public_id
- **Status:** completed
- **Tests:** suíte unit/integration completa: 28 suítes / 169 testes passando (26 suítes na rodada completa + `migrations` e `auth.service` re-rodadas após as correções abaixo); `tsc --noEmit` exit 0
- **Observations:**
  - Migration `1796996188054-CreateVideos` gerada com `migration:generate` (sem SQL à mão) e aplicada no banco de desenvolvimento; o diff entidade × schema migrado ficou vazio.
  - `created_at`/`updated_at`/`processed_at` declarados como `timestamptz` (o `@CreateDateColumn` do TypeORM gera `timestamp` sem fuso por padrão); `size_bytes` (bigint) e `duration_seconds` (numeric) usam um transformer para `number`.
  - Como `Channel` agora tem `OneToMany` para `Video`, todo `DataSource` de teste que carrega `Channel` precisa carregar `Video`: adicionado às listas `ALL_ENTITIES` de 10 arquivos de teste existentes; `cleanAllTables` passou a apagar `videos` antes de `channels`.
  - `migrations.integration-spec.ts`: os `DROP TABLE ... CASCADE` em paralelo (`Promise.all`) entraram em deadlock com a nova FK `videos → channels`; trocado por um único `DROP TABLE` com todas as tabelas. A falha deixou o banco de dev sem a tabela `migrations`; o schema foi recriado e as 3 migrations reaplicadas.
  - `auth.service.integration-spec.ts`: o primeiro `beforeAll` (boot a frio de JWT + Mailer + TypeORM pelo bind mount do Windows) passou dos 5 s padrão do Jest; os 8 `beforeAll` que chamam `createAuthTestModule()` ganharam timeout de 30 s, no mesmo padrão dos `*.module.spec.ts`.
  - **Fora do escopo:** a suíte unit/integration não tem `testTimeout` global (o e2e tem 60000); outras suítes podem estourar os 5 s da mesma forma em máquinas lentas. Também aparece o aviso do `pg` "Calling client.query() when the client is already executing a query is deprecated".

### SI-03.3 — Infra: módulo de fila pg-boss com enqueue transacional
- **Status:** completed
- **Tests:** 8 passing (`src/queue/queue.module.spec.ts`, `src/queue/queue.service.integration-spec.ts`); `tsc --noEmit` exit 0
- **Observations:**
  - **pg-boss 12.41.0 é só ESM** (`"type": "module"`, export nomeado `PgBoss`). Em runtime funciona (TypeScript 5.9 com `nodenext` + `require(esm)` do Node 25), mas o Jest não carregava o pacote. O `transform` do Jest (unit em `package.json` e e2e em `test/jest-e2e.json`) passou a converter para CommonJS só os 5 pacotes ESM envolvidos (`pg-boss`, `rrule-temporal`, `serialize-error`, `temporal-spec`, `non-error`) via `transformIgnorePatterns` + ts-jest com `allowJs`. A suíte completa ainda não rodou com essa config — fica para a verificação final.
  - Na v12 o tipo do adapter é exportado como `Db` (alias de `IDatabase`). O adapter usa `queryRunner.query(text, values, true)` (resultado estruturado): sem isso o TypeORM devolve `[rows, rowCount]` para `UPDATE`/`DELETE ... RETURNING`.
  - `updateQueue` rejeita opções vazias; o boot cria filas ausentes e só atualiza as que têm opções. Se o boot falhar depois do `start()`, o pg-boss é parado antes de propagar o erro (senão o pool fica aberto e o Jest não termina).
  - Conexões do pg-boss usam `application_name = streamtube-pgboss` (acréscimo, usado pelo teste de `stop()`).
  - A fila `video-upload-reconcile` é criada aqui com opções padrão; o `schedule` dela fica para o SI-03.10.
  - `QueueModule` não foi registrado no `AppModule` (o plano não pede); o `VideosModule` o importa no SI-03.6.

### SI-03.4 — Endpoint POST /videos/uploads
- **Status:** completed
- **Tests:** 26 passing — 19 unit/integration (`videos.service.spec`, `videos.service.integration-spec`, `videos.module.spec`, `channels.service.integration-spec`) + 7 E2E (`test/videos-upload-init.e2e-spec.ts`, derivado de `specs/videos-upload-init.plan.md`); `tsc --noEmit` exit 0
- **Observations:**
  - O `CreateUploadDto` valida só forma/tipo (`filename` 1–255, `content_type` string, `size_bytes` inteiro ≥ 1). O allowlist de formato/extensão e o limite de 10 GiB ficam no `VideosService`, porque os ACs esperam 415/413 e no DTO o `ValidationPipe` responderia 400. As Validation Rules do plano listam esses limites junto das regras de DTO.
  - `VideosController` usa `@SkipThrottle()`: o `ThrottlerGuard` (10 req/min) é global via `APP_GUARD` e bloquearia o polling de status (TD-12) e a assinatura de partes. É o mesmo padrão do `AppController`.
  - Compensação: se o insert do rascunho falhar, o multipart aberto no MinIO é abortado. O `public_id` tenta de novo até 5 vezes, só em colisão de unique dessa coluna.
  - `ChannelsService.findByUserIdOrFail` é novo (busca do canal do usuário fica no módulo de canais), com testes de integração próprios.
  - Helper compartilhado `test/utils/videos-e2e.ts`: app com os globais do `main.ts`, usuário confirmado com canal e login via `POST /auth/login`, além de um reset que aborta multiparts abertos e limpa as tabelas e o throttler.
  - Correção do SI-03.1.2: no `test/jest-e2e.json`, o `setupFiles` apontava para `<rootDir>/src/...`, mas o `rootDir` é `test/`. Corrigido para `<rootDir>/../src/test/setup-env.ts`. O e2e não tinha rodado desde então.

### SI-03.5 — Endpoint POST /videos/:public_id/upload/parts
- **Status:** completed
- **Tests:** 27 passing — 20 unit/integration (`videos.service.spec`, `videos.service.integration-spec`) + 7 E2E (`test/videos-upload-parts.e2e-spec.ts`, derivado de `specs/videos-upload-parts.plan.md`); `tsc --noEmit` exit 0
- **Observations:**
  - A resposta segue o API Contract (`{ parts: [{ part_number, url, expires_at }] }`); o AC #1 fala em "2 itens", que são os itens de `parts`.
  - O `public_id` do path não passa pelo `ValidationPipe`: o formato é checado em `findOwnedOrFail` para responder 404 `VIDEO_NOT_FOUND`, e não 400, como pedem as Validation Rules.
  - O intervalo `1..part_count` depende do vídeo e é checado no serviço (`PartNumberOutOfRangeException`, que tem código `VALIDATION_ERROR` e status 400). O DTO cuida do tamanho (1–100), da unicidade e de inteiros ≥ 1. O `part_count` é derivado de `size_bytes` por `partCountFor`, compartilhado com o init (não há coluna).
  - A rota responde 200 (`@HttpCode`), não o 201 padrão do POST, porque não cria recurso.

### SI-03.6 — Endpoint POST /videos/:public_id/upload/complete
- **Status:** completed
- **Tests:** 58 passing — 38 unit/integration (`videos.service.spec`, `videos.module.spec`, `videos.service.integration-spec`, `storage.service.integration-spec`) + 20 E2E (`test/videos-upload-complete.e2e-spec.ts`, derivado de `specs/videos-upload-complete.plan.md`, mais os E2E de init e parts re-rodados porque o helper mudou); `tsc --noEmit` exit 0
- **Observations:**
  - O `UPDATE uploading → processing` (com `upload_id = null`) é condicional ao status atual e roda na mesma transação do `sendInTransaction`. Com `affected = 0` (finalize concorrente), lança `VIDEO_NOT_UPLOADING` e desfaz a transação.
  - **Acréscimo ao plano (retry após falha no enqueue):** o rollback devolve o vídeo a `uploading`, mas o multipart já foi concluído no storage. No retry, `ListParts` responde `NoSuchUpload`. Nesse caso, se o objeto final existe com o tamanho declarado, o finalize pula direto para a transação; se não, responde `UPLOAD_INCOMPLETE`. Coberto por teste de integração (falha no enqueue seguida de retry com sucesso).
  - O `StorageService` traduz `NoSuchUpload` em `MultipartUploadNotFoundError` (novo `src/storage/storage.errors.ts`), em `listParts` e em `abortMultipartUpload`. No MinIO, abortar um upload que não existe mais é no-op (sem erro); no S3 a resposta é `NoSuchUpload`. O SI-03.10 (reconciliação) já pode contar com isso.
  - No 413 (tamanho divergente), o objeto é apagado e o vídeo fica em `uploading`, com o `upload_id` de um multipart já concluído. O plano não define outra transição; a varredura de reconciliação do SI-03.10 o levará a `failed` (`UPLOAD_INCOMPLETE`) após 24 h.
  - Helper de E2E: passou a expor o `PgBoss`, e o reset apaga objetos e jobs de `video-processing` e ignora `MultipartUploadNotFoundError` ao abortar.
  - O E2E de falha no enqueue usa `jest.spyOn` na instância do `QueueService` do app, que tem o mesmo efeito do `overrideProvider` descrito no spec, sem precisar de um segundo bootstrap.

### SI-03.7 — Endpoints GET de status, reprodução e download
- **Status:** completed
- **Tests:** 51 passing — 43 unit/integration (`videos.service.spec`, `content-disposition.util.spec`, `videos.service.integration-spec`) + 8 E2E (`test/videos-read.e2e-spec.ts`, derivado de `specs/videos-read.plan.md`); `tsc --noEmit` exit 0
- **Observations:**
  - O `Content-Disposition` do download usa `attachment; filename="<ASCII seguro>"; filename*=UTF-8''<percent-encoded>` (RFC 6266, `content-disposition.util.ts`), para que nomes com acento, aspas ou barra invertida não quebrem o cabeçalho. O plano fala só em `filename="{original_filename}"`.
  - O `expires_at` é calculado antes da assinatura, então a URL vale pelo menos até esse instante. TTLs: thumbnail 1 h, playback 2 h, download 15 min (constantes em `videos.constants.ts`).
  - No E2E, o "vídeo ready" é montado pelo teste, porque o worker não roda nessa suíte: aborta o multipart do rascunho, grava o original e uma thumbnail (bytes com marcador JPEG e `image/jpeg`) direto no MinIO e marca a linha como `ready`. O reset do helper passou a apagar também as thumbnails.

### SI-03.8 — Infra: processo do Video Worker (entrypoint, imagem com FFmpeg e serviço no Compose)
- **Status:** completed
- **Tests:** 1 passing (`src/worker/worker.module.spec.ts`); `tsc --noEmit` exit 0; lint exit 0. Critérios de aceite verificados manualmente: o `video-worker` fica em `running` sem porta publicada; dentro dele, `ffprobe`/`ffmpeg` 5.1.9 (Debian 12) respondem; o `nestjs-api` continua sem FFmpeg; o `docker compose stop video-worker` registra `Stopping pg-boss` e as conexões `streamtube-pgboss` caem para 0; o worker alcança `minio:9000` (200) e o banco por `db`.
- **Observations:**
  - A imagem do worker é o `Dockerfile.worker.dev` (mesma base `node:25.6.0-slim` + `ffmpeg` via apt). A versão do FFmpeg fica fixada pela tag da base (Debian 12 → 5.1.x). O `Dockerfile.dev` da API não mudou.
  - O Compose roda `npm run build:worker && exec node dist-worker/worker`, não `nest start --watch`: o Nest CLI morre com SIGTERM sem repassar o sinal ao processo filho, e o stop matava o worker sem rodar os shutdown hooks (exit 143 sem `Stopping pg-boss`). Com `exec node` + `init: true` (tini), o SIGTERM chega direto ao worker. Para pegar alteração de código: `docker compose restart video-worker`. O `start:worker:dev` (watch) continua disponível para uso manual. O exit 143 após o stop limpo é o comportamento do `enableShutdownHooks`, que reemite o sinal depois dos hooks.
  - O worker compila para `dist-worker/` (`tsconfig.worker.json`), separado do `dist/` da API, para que os dois builds não apaguem a saída um do outro (`deleteOutDir`). `dist-worker` entrou no `.gitignore` e no `exclude` do `tsconfig.json` e do `tsconfig.build.json`; sem isso, o segundo build lia os `.d.ts` gerados como entrada (TS5055).
  - As opções de conexão do TypeORM foram extraídas para `src/database/typeorm-options.ts`, usado pelo `AppModule` e pelo `WorkerModule`. O `WorkerModule` registra `Video`, `Channel` e `User` no `forFeature`: `Channel` e `User` entram só para o TypeORM montar as relações `Video → Channel → User`.
  - O worker valida o `.env` com o mesmo `envValidationSchema` da API (que exige também JWT e SMTP); ele lê o mesmo `.env` pelo volume compartilhado.
  - Sem handlers registrados ainda, o processo continua vivo pelos timers do pg-boss (confirmado com 90 s em `running`). Os handlers entram no SI-03.9/10.
  - A compilação no container é lenta neste ambiente (bind mount do Windows): o `build:worker` leva alguns minutos a cada start do serviço.

### SI-03.9 — Implementar processamento do vídeo (metadados, validação de codec e thumbnail)
- **Status:** completed
- **Tests:** 40 passing, sendo 35 unitários no container da API (`ffprobe.service.spec`, `codec-allowlist.spec`, `process-runner.spec`, `video-processing.handler.spec`) e 5 de integração no container `video-worker` (`video-processing.handler.integration-spec`, com MP4 H.264/AAC e HEVC gerados por `ffmpeg`, arquivo ilegível, original ausente no storage e vídeo já `ready`); `tsc --noEmit` exit 0; lint exit 0. Smoke test com a fila real: um job enviado pelo pg-boss ao worker em execução deixou o vídeo `ready` em ~3 s, com metadados, thumbnail JPEG no MinIO e o job `completed`.
- **Observations:**
  - Classificação de erros: viram `CORRUPT_FILE` o stdout do ffprobe que não é JSON, a ausência de stream de vídeo e as mensagens de entrada ilegível no stderr (`Invalid data found…`, `moov atom not found`, `EBML header parsing failed`, `could not find codec parameters`). Qualquer outra falha do ffprobe ou do ffmpeg (HTTP 404/5xx do storage, timeout, abort) é transitória e vai para retry. Uma falha na thumbnail também é transitória; se persistir, o job esgota as tentativas e cai na DLQ (SI-03.10).
  - Allowlist: o container probado precisa bater com o `content_type` declarado no upload (MP4 declarado mas WebM no arquivo é rejeitado), porque o playback usa o `content_type` como `Content-Type`. Arquivo sem stream de áudio é aceito; o plano não trata desse caso.
  - WebM gravado em navegador costuma não declarar duração (`N/A`). Nesse caso `duration_seconds` fica `null` e a thumbnail é tirada no segundo 0.
  - `ProcessRunner` (injetável) roda os binários sem shell, com timeout (ffprobe 2 min, ffmpeg 3 min) e kill pelo `job.signal` do pg-boss (job expirado ou shutdown). A URL interna do original vale 15 min (`worker.constants.ts`).
  - `QueueService.work()` processa um job por vez (`batchSize` 1, concorrência padrão do pg-boss). O payload está tipado em `src/queue/queue.types.ts` (`VideoProcessingJobData`).
  - O teste de integração com FFmpeg roda só no container `video-worker` (`docker compose exec video-worker npx jest src/worker/handlers/video-processing.handler.integration-spec.ts`); no container da API ele é pulado (`describe.skip` quando não há `ffmpeg`). O libx265 imprime `set_mempolicy: Operation not permitted` no container, o que é inofensivo.
  - Ajuste fora do SI: `queue.service.integration-spec` (teste de shutdown) contava as conexões `streamtube-pgboss` de qualquer origem e falhava com o `video-worker` rodando. Agora conta só as do próprio container (`client_addr = inet_client_addr()`).
  - Atenção para a verificação final: o `video-worker` em execução consome os jobs que os E2E de `complete` enfileiram no mesmo banco. O E2E `completes-upload-and-starts-processing` lê a linha logo depois do `complete` e espera `processing`; o worker pode já tê-la marcado `failed` (bytes aleatórios viram `CORRUPT_FILE`). Por isso o E2E deve rodar com o `video-worker` parado.

### SI-03.10 — Implementar dead letter queue e reconciliação de uploads abandonados
- **Status:** completed
- **Tests:** 6 passing (integração): `video-processing-dlq.handler.integration-spec` (3: `processing` → `failed`/`PROCESSING_FAILED`; vídeo `ready` e vídeo `failed` inalterados) e `upload-reconciliation.handler.integration-spec` (3: rascunho de 25 h vira `failed`/`UPLOAD_INCOMPLETE` e o multipart some; rascunho de 23 h inalterado; rascunho cujo multipart já sumiu também vira `failed`); `tsc --noEmit` exit 0; lint exit 0. Smoke test com a fila real: um job de vídeo sem original no storage falhou nas 3 tentativas, caiu na DLQ e deixou o vídeo `failed`/`PROCESSING_FAILED` em ~10 s, com o `sourceOutput` no log. O schedule `video-upload-reconcile` existe com `0 * * * *` (UTC).
- **Observations:**
  - O handler da DLQ recebe o job com `includeMetadata` (`QueueService.workWithMetadata`) para ler `sourceId`, `sourceRetryCount` e `sourceOutput`. O `schedule()` roda a cada start do worker; o pg-boss trata como upsert.
  - Reconciliação: primeiro faz o update condicional `uploading → failed` (com `upload_id = null`) e só depois o abort, para que um `complete` concorrente não leve o rascunho a `processing` depois do abort. `NoSuchUpload` (já abortado ou limpo pelo MinIO) conta como sucesso. Qualquer outra falha no abort é logada, a varredura continua e o job termina com erro listando os vídeos afetados; o vídeo já fica `failed`, e o stale-upload do MinIO / lifecycle do S3 é o backstop. Lê em lotes de 100 pelo índice `(processing_status, updated_at)`.
  - O critério "o multipart não aparece mais em `ListMultipartUploads`" é verificado com `ListParts` → `NoSuchUpload` no upload específico, que é equivalente e não exige um método novo no `StorageService`.
  - Os retries do `video-processing` (`retryLimit: 2` com backoff) levaram cerca de 10 s no total no smoke test.

### SI-03.11 — Criar cliente de upload de referência e demonstrar o upload de 10 GB
- **Status:** completed
- **Tests:** 5 passing (`node --test scripts/lib/part-plan.test.mjs` no host, Node 24: 10 GiB → 640 partes de 16 MiB; última parte menor; arquivo menor que uma parte; entradas inválidas; lotes de 100). Demonstrações no host, contra `localhost:3000` e `localhost:9000`:
  - **50 MB** (MP4 H.264/AAC 1080p, 30 s; 4 partes) com `--interrupt-part 2`: só a parte 2 foi reenviada (2 tentativas); `ready` com `duration_seconds: 30`; o script imprimiu `public_id`, duração e status.
  - **~10 GB** (9.967.156.841 bytes = 9,3 GiB; 595 partes; 1000,8 s de vídeo com `moov` no fim do arquivo): upload em 612 s (~15,5 MiB/s), 0 retries; `ready` com metadados e thumbnail. Memória do `nestjs-api`: 630 MiB antes, pico de 636 MiB, 605 MiB depois. Rede recebida pelo `nestjs-api` durante o upload: +0,3 MB; pelo `minio`: +9,9 GB.
- **Observations:**
  - Cada parte é lida para um `Buffer` de 16 MiB (offset/tamanho de `part-plan.mjs`), para o `fetch` enviar `Content-Length`, que o UploadPart exige. Com concorrência N, o cliente usa cerca de N × 16 MiB de memória. As URLs são assinadas lote a lote, logo antes do envio, para não expirarem (1 h). Uma resposta 403 (URL expirada) faz o cliente reassinar a parte. Erro de rede e 5xx disparam retry só da parte, até 5 tentativas com backoff exponencial.
  - `--interrupt-part <n>` é uma opção de demonstração que aborta a primeira tentativa da parte `n` no meio da transferência.
  - O critério "os logs da API registram apenas init, parts, complete e os GET" foi verificado pelos contadores de rede, porque a API não tem log de requisições HTTP. As URLs das partes apontam para `localhost:9000` (o script imprime o host do storage a cada lote) e o `nestjs-api` recebeu só 0,3 MB durante o upload de 9,3 GiB.
  - Limitação: o access token vale 15 min (`JWT_ACCESS_EXPIRATION`), e o upload de 10 GB levou ~10 min neste ambiente (Docker Desktop no Windows). Os PUTs das partes não usam o token, mas a assinatura dos lotes e o `complete` usam. Num upload mais lento o token pode expirar no meio. O script não faz refresh do token; no cliente real (fase do frontend) o BFF faz isso.
  - Os arquivos de teste ficam em `nestjs-project/tmp/` (adicionado ao `.gitignore`) e foram gerados com o FFmpeg do container `video-worker` (comandos no README). Para a demonstração, o dev server da API foi iniciado e depois encerrado; o usuário de demonstração foi registrado pela API e confirmado direto no banco.

## Verificação final (2026-12-11)

- **Unit + integration** (`npm test -- --runInBand`, container `nestjs-api`): 40 suítes / 265 testes passando; 1 suíte (5 testes) pulada, a integração com FFmpeg, que roda no `video-worker`.
- **Worker** (`npx jest --runInBand src/worker`, container `video-worker`): 8 suítes / 47 testes passando, incluindo a integração com FFmpeg.
- **E2E** (`npm run test:e2e`, com o `video-worker` parado): 7 suítes / 80 testes passando.
- **Host** (`node --test scripts/lib/part-plan.test.mjs`): 5 testes passando.
- **`npx tsc --noEmit`:** exit 0.
- **`npm run lint`:** os arquivos criados ou alterados nesta fase passam. O lint do projeto inteiro ainda tem **150 erros que já existiam antes da fase** (`auth.service.spec`, `auth.e2e-spec`, `mail.service.integration-spec`, `channels.service.spec`, filtros de exceção, `channels.service.ts`, linhas antigas de `auth.service.integration-spec` / `env.validation.integration-spec` / `users.service.integration-spec` / `create-test-data-source`). A maioria é `no-unsafe-member-access`/`no-unsafe-assignment` em `res.body` e `expect.any`. Na verificação, os 64 erros dos arquivos novos desta fase (E2E de vídeos, `videos.service.spec`, `test/utils/videos-e2e.ts`) foram corrigidos com o helper `bodyOf<T>()` e o tipo `ErrorBody` (`test/utils/videos-e2e.ts`), sem mudança de comportamento; os testes afetados foram reexecutados e passam.

## Tarefas separadas (fora do escopo da fase)

- ~~Zerar os 150 erros de lint que já existiam no projeto (podem usar o mesmo padrão `bodyOf<T>()`).~~ Resolvido em 2026-12-20: `npm run lint` com 0 erros (23 warnings de `no-unsafe-argument`, regra configurada como `warn`). `bodyOf<T>()`/`ErrorBody` foram movidos para `test/utils/http-body.ts` (o `videos-e2e.ts` reexporta); helper do Mailpit tipado; mocks do `auth.service.spec` tipados como propriedades `jest.MockedFunction` (padrão dos specs da fase 03); `channels.service.ts` lê `code`/`detail` do `QueryFailedError` como `unknown`. Sem mudança de comportamento: unit+integration 265 passando (5 skipped), e2e 80 passando, `tsc` exit 0.
- Resolvido em 2026-12-20: o script `test:e2e` não tinha `--runInBand` (o `CLAUDE.md` dizia que tinha). Com 4 CPUs, o Jest rodava até 3 suítes e2e em paralelo no mesmo banco, e uma limpava as tabelas da outra (13 falhas com FK violation numa máquina lenta). O script agora é `jest --runInBand --config ./test/jest-e2e.json`.
- `.env.example`: aspas em `MAIL_FROM` (SI-03.1.1).
- Jest unit/integration sem `testTimeout` global (SI-03.2).
- Aviso de depreciação do `pg` (SI-03.3).
- ~~Os E2E e o `video-worker` usam o mesmo banco. Hoje o E2E precisa rodar com o worker parado; um banco de teste separado resolveria isso.~~ Resolvido em 2026-12-20 com um schema do pg-boss só para os testes: o schema passou a vir de `PG_BOSS_SCHEMA` (validado por Joi, padrão `pgboss`, namespace `queue` registrado por `ConfigModule.forFeature` no `QueueModule`) e o `src/test/setup-env.ts` força `pgboss_test`. O worker em execução só lê `pgboss`, então não consome os jobs dos testes, e a suíte inteira roda com o Compose todo no ar. As tabelas de domínio continuam compartilhadas com o ambiente de dev (os testes limpam as tabelas); um banco de teste separado continua sendo uma melhoria possível.
- Atualizar os artefatos do pipeline (`/plan-context`, `/plan-validate`, `/plan-build`, `/plan-test-specs`) depois da Revision do TD-04.
- ~~O `CLAUDE.md` da raiz ainda diz "Message Queue (TBD)"; a decisão foi pg-boss no PostgreSQL. O `nestjs-project/CLAUDE.md` também pode citar o serviço `video-worker`.~~ Resolvido em 2026-12-20: a raiz cita pg-boss, `minio` e `video-worker`; o `nestjs-project/CLAUDE.md` ganhou os serviços novos, a verificação de MinIO e do worker, as regras de teste com o worker e a seção "Videos (Phase 03)".
- Refresh do access token no cliente de upload (ou no BFF do frontend) para uploads de mais de 15 min.
