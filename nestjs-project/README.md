# StreamTube — Backend (NestJS)

API REST da plataforma de vídeos StreamTube: autenticação, canais e o upload e processamento de vídeos.

Tudo roda em Docker. Os comandos `npm`, `npx` e `node` são sempre executados **dentro do container** (`docker compose exec ...`), nunca no host.

## Serviços do `compose.yaml`

| Serviço | Para que serve | Porta no host |
|---|---|---|
| `nestjs-api` | API NestJS | 3000 |
| `video-worker` | Worker que processa vídeos (ffmpeg e ffprobe) | — (sem HTTP) |
| `db` | PostgreSQL 17 | 5432 |
| `minio` | Armazenamento de objetos (API S3), console em 9001 | 9000, 9001 |
| `minio-init` | Cria o bucket `streamtube-videos` e termina | — |
| `redis` | Fila BullMQ | 6379 |
| `mailpit` | Caixa de e-mail de desenvolvimento (SMTP 1025) | 8025 (interface) |

As imagens do MinIO estão fixadas por digest, porque o Chainguard gratuito só publica a tag `latest`.

## Subir o ambiente

```bash
cd nestjs-project
cp .env.example .env            # só na primeira vez
docker compose up -d
docker compose ps               # todos devem estar "running"
docker compose exec nestjs-api npm install     # só na primeira vez
docker compose exec nestjs-api npm run migration:run
```

Os containers `nestjs-api` e `video-worker` sobem ociosos (`tail -f /dev/null`). Os processos da aplicação são iniciados à mão, cada um num terminal:

```bash
# Terminal 1 — API (modo watch)
docker compose exec nestjs-api npm run start:dev

# Terminal 2 — worker de vídeo (consome a fila e roda a limpeza periódica)
docker compose exec video-worker npm run start:worker
```

O worker só é necessário para o vídeo sair de `uploaded` e chegar a `ready`. Sem ele, o upload e as demais rotas funcionam, mas o processamento fica na fila.

Para derrubar tudo: `docker compose down` (acrescente `-v` para apagar o banco e os objetos).

## Variáveis de ambiente

O `.env.example` traz todos os valores. Dentro do Docker, o host de cada serviço é o **nome do serviço** (`db`, `redis`, `minio`), nunca `localhost`.

| Grupo | Variáveis |
|---|---|
| App | `PORT`, `SWAGGER_ENABLED` (`true` liga o Swagger em `/api/docs`; fora do `.env.example`, desligado por padrão) |
| Banco | `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE` |
| JWT | `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRATION` (15m), `JWT_REFRESH_EXPIRATION` (7d) |
| E-mail | `MAIL_HOST`, `MAIL_PORT`, `MAIL_FROM` |
| Storage | `STORAGE_ENDPOINT` (interno, usado pela API e pelo worker), `STORAGE_PUBLIC_ENDPOINT` (host nas URLs presigned, acessível pelo cliente), `STORAGE_REGION`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_BUCKET` |
| Fila | `REDIS_HOST`, `REDIS_PORT` |
| Limpeza | `CLEANUP_INTERVAL_MS` (padrão 1 hora), `CLEANUP_MIN_AGE_MS` (padrão 24 horas) |

## Testar manualmente

### Pré-requisitos

- Ambiente no ar, API rodando e `SWAGGER_ENABLED=true` no `.env` se quiser a interface do Swagger.
- `curl` e, opcionalmente, `jq` no host.
- Documentação interativa: <http://localhost:3000/api/docs> (botão **Authorize** aceita o `access_token`). O contrato completo também está em [`openapi.json`](openapi.json), regenerado com `npm run openapi:export`.

Os exemplos usam estas variáveis. Ajuste a URL se mudar a porta:

```bash
export API=http://localhost:3000
```

### Convenções da API

- Rotas autenticadas exigem `Authorization: Bearer <access_token>`. Sem token ou com token inválido a resposta é `401`.
- Erros de domínio seguem este formato, com `error` estável para o cliente tratar:

  ```json
  { "statusCode": 404, "error": "VIDEO_NOT_FOUND", "message": "Video aBc123xYz09 was not found" }
  ```

- Erros de validação voltam como `400` com `message` em lista.
- As rotas de autenticação têm limite de **10 requisições por minuto**; acima disso a resposta é `429`. Se esbarrar nisso durante os testes, espere um minuto.

---

### Saúde

#### `GET /`

Rota pública que responde `Hello World!`. Serve para ver se a API subiu.

```bash
curl -i $API/
```

---

### Autenticação (`/auth`)

Fluxo mínimo: registrar → confirmar o e-mail → logar.

#### `POST /auth/register`

Cria o usuário (e o canal dele) e envia o e-mail de confirmação. Corpo: `email` e `password` (8 a 128 caracteres).

| Status | Quando |
|---|---|
| 201 | Usuário criado; devolve `id` e `email` |
| 400 | Corpo inválido |
| 409 | E-mail já cadastrado |

```bash
curl -i -X POST $API/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"ana@example.com","password":"senha-forte-123"}'
```

#### `GET /auth/confirm-email?token=...`

Confirma o e-mail. O token vem no link do e-mail: abra o Mailpit em <http://localhost:8025>, abra a mensagem e copie o valor de `token` do link.

| Status | Quando |
|---|---|
| 204 | E-mail confirmado |
| 400 | Falta o `token` |
| 401 | Token inválido ou expirado |

```bash
curl -i "$API/auth/confirm-email?token=COLE_O_TOKEN_AQUI"
```

#### `POST /auth/resend-confirmation`

Reenvia o e-mail de confirmação. Não faz nada (e responde igual) se o e-mail já está confirmado ou não existe. Corpo: `email`.

| Status | Quando |
|---|---|
| 204 | Enviado, ou ignorado em silêncio |
| 400 | Corpo inválido |

```bash
curl -i -X POST $API/auth/resend-confirmation \
  -H 'Content-Type: application/json' -d '{"email":"ana@example.com"}'
```

#### `POST /auth/login`

Autentica um usuário **confirmado** e devolve o par de tokens. Corpo: `email` e `password`.

| Status | Quando |
|---|---|
| 200 | `access_token` e `refresh_token` |
| 400 | Corpo inválido |
| 401 | E-mail ou senha incorretos |
| 403 | E-mail ainda não confirmado |

```bash
curl -s -X POST $API/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"ana@example.com","password":"senha-forte-123"}' | tee /tmp/login.json

export TOKEN=$(jq -r .access_token /tmp/login.json)
export REFRESH=$(jq -r .refresh_token /tmp/login.json)
```

#### `POST /auth/refresh`

Troca um refresh token válido por um novo par de tokens. O refresh token usado é consumido: reutilizá-lo dá `401`. Corpo: `refresh_token`.

| Status | Quando |
|---|---|
| 200 | Novo `access_token` e `refresh_token` |
| 400 | Corpo inválido |
| 401 | Token inválido, expirado ou já usado |

```bash
curl -s -X POST $API/auth/refresh \
  -H 'Content-Type: application/json' \
  -d "{\"refresh_token\":\"$REFRESH\"}"
```

#### `POST /auth/forgot-password`

Envia o e-mail de redefinição de senha (visível no Mailpit). Não revela se o e-mail existe. Corpo: `email`.

| Status | Quando |
|---|---|
| 204 | Enviado, ou ignorado em silêncio |
| 400 | Corpo inválido |

```bash
curl -i -X POST $API/auth/forgot-password \
  -H 'Content-Type: application/json' -d '{"email":"ana@example.com"}'
```

#### `POST /auth/reset-password`

Define a nova senha. O token está no link do e-mail do Mailpit (`.../auth/reset-password?token=...`); copie só o valor do `token`, porque o link em si é um `GET` e esta rota é um `POST`. O token vale 1 hora. Corpo: `token` e `new_password` (8 a 128 caracteres).

| Status | Quando |
|---|---|
| 204 | Senha redefinida |
| 400 | Corpo inválido |
| 401 | Token inválido ou expirado |

```bash
curl -i -X POST $API/auth/reset-password \
  -H 'Content-Type: application/json' \
  -d '{"token":"COLE_O_TOKEN_AQUI","new_password":"outra-senha-123"}'
```

#### `GET /auth/me` 🔒

Devolve `sub` (id do usuário) e `email` do token.

```bash
curl -s $API/auth/me -H "Authorization: Bearer $TOKEN"
```

#### `POST /auth/logout` 🔒

Revoga todos os refresh tokens do usuário. Responde `204`.

```bash
curl -i -X POST $API/auth/logout -H "Authorization: Bearer $TOKEN"
```

---

### Vídeos (`/videos`) 🔒

Todas as rotas de vídeo exigem token e valem só para o **dono** do vídeo. Um vídeo de outra pessoa responde igual a um vídeo que não existe (`404 VIDEO_NOT_FOUND`), para não revelar que ele existe.

O arquivo **não passa pela API**. O cliente envia as partes direto ao MinIO por URLs presigned, e a API só coordena. O limite é de **10 GB** por vídeo, em partes de **16 MiB**.

Ciclo de vida do vídeo:

```
uploading ──complete──▶ uploaded ──worker──▶ processing ──▶ ready
    │                       │                     │
    └───────────────────────┴─────────────────────┴──▶ failed
```

#### `POST /videos`

Inicia o upload: cria o vídeo como rascunho e abre o multipart no storage.

Corpo:

| Campo | Obrigatório | Descrição |
|---|---|---|
| `sizeBytes` | sim | Tamanho do arquivo em bytes; de 1 até 10 GB |
| `contentType` | sim | Tipo de mídia, por exemplo `video/mp4` |
| `fileName` | não | Nome original, por exemplo `ferias.mp4`. Dá o nome e a extensão do arquivo baixado |

| Status | Quando |
|---|---|
| 201 | `publicId`, `status` (`uploading`), `partSizeBytes` e `partCount` |
| 400 | Corpo inválido, ou `UPLOAD_SIZE_EXCEEDED` (acima de 10 GB) |
| 401 | Sem token |

```bash
curl -s -X POST $API/videos \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"sizeBytes": 1048576, "contentType": "video/mp4", "fileName": "ferias.mp4"}'
```

#### `POST /videos/:publicId/part-urls`

Devolve uma URL presigned de upload (`PUT`) para cada parte pedida. As partes são numeradas a partir de 1, até `partCount`. Corpo: `partNumbers`, uma lista de inteiros.

| Status | Quando |
|---|---|
| 200 | `parts`, uma lista com `partNumber` e `url` |
| 400 | Corpo inválido, ou `INVALID_PART_NUMBER` (fora de `1..partCount`) |
| 401 | Sem token |
| 404 | `VIDEO_NOT_FOUND` |
| 409 | `INVALID_VIDEO_STATE` (o vídeo não está mais em `uploading`) |

```bash
curl -s -X POST $API/videos/$PUBLIC_ID/part-urls \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"partNumbers": [1]}'
```

#### `POST /videos/:publicId/complete`

Conclui o upload: finaliza o multipart, confere o tamanho do objeto e enfileira o processamento. Corpo: `parts`, uma lista de `{ "partNumber": 1, "etag": "..." }` com o `ETag` que o storage devolveu em cada `PUT`.

| Status | Quando |
|---|---|
| 202 | `publicId` e `status` (`uploaded`); o processamento foi enfileirado |
| 400 | Corpo inválido (`parts` vazio ou parte sem `etag`) |
| 401 | Sem token |
| 404 | `VIDEO_NOT_FOUND` |
| 409 | `INVALID_VIDEO_STATE` (já concluído, por exemplo) |
| 422 | `UPLOAD_SIZE_MISMATCH`: o tamanho enviado difere do declarado; o vídeo vai para `failed` |

#### `GET /videos/:publicId`

Estado do vídeo. Serve para acompanhar o processamento.

| Status | Quando |
|---|---|
| 200 | `publicId`, `status`, `durationSeconds`, `metadata` (saída do ffprobe) e `thumbnailUrl` (URL presigned). Os três últimos são `null` até o processamento terminar |
| 401 | Sem token |
| 404 | `VIDEO_NOT_FOUND` |

```bash
curl -s $API/videos/$PUBLIC_ID -H "Authorization: Bearer $TOKEN" | jq
```

#### `GET /videos/:publicId/stream-url`

URL presigned para **reproduzir** o vídeo. O MinIO responde com suporte a HTTP Range, então o player busca só o trecho de que precisa. A URL expira em `expiresInSeconds` (3600); o cliente pede outra em reproduções longas.

| Status | Quando |
|---|---|
| 200 | `url` e `expiresInSeconds` |
| 401 | Sem token |
| 404 | `VIDEO_NOT_FOUND` |
| 409 | `VIDEO_NOT_READY` (o vídeo ainda não está `ready`) |

#### `GET /videos/:publicId/download-url`

URL presigned para **baixar** o arquivo. O MinIO responde com `Content-Disposition: attachment`. O arquivo se chama `{nome}-{publicId}.{extensão}`, tirados do `fileName` enviado no início do upload (por exemplo `ferias-aBc123xYz09.mp4`). Sem `fileName`, o nome é só o `publicId`.

| Status | Quando |
|---|---|
| 200 | `url` e `expiresInSeconds` |
| 401 | Sem token |
| 404 | `VIDEO_NOT_FOUND` |
| 409 | `VIDEO_NOT_READY` |

---

### Fluxo completo de vídeo, passo a passo

Pressupõe API e **worker** rodando e `TOKEN` definido (veja `/auth/login`).

**1. Gerar um vídeo de teste.** O host pode não ter ffmpeg, então use o do worker. O arquivo aparece na pasta `nestjs-project` por causa do volume:

```bash
docker compose exec video-worker ffmpeg -y -f lavfi \
  -i testsrc=duration=5:size=640x360:rate=25 -pix_fmt yuv420p sample.mp4
ls -l sample.mp4
```

**2. Iniciar o upload** com o tamanho real do arquivo:

```bash
SIZE=$(stat -c %s sample.mp4)
PUBLIC_ID=$(curl -s -X POST $API/videos \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"sizeBytes\": $SIZE, \"contentType\": \"video/mp4\", \"fileName\": \"sample.mp4\"}" \
  | jq -r .publicId)
echo $PUBLIC_ID
```

**3. Pedir a URL da parte 1.** Um arquivo de até 16 MiB tem uma parte só (veja o caso de várias partes abaixo):

```bash
URL=$(curl -s -X POST $API/videos/$PUBLIC_ID/part-urls \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"partNumbers": [1]}' | jq -r '.parts[0].url')
```

**4. Enviar a parte direto ao MinIO** e guardar o `ETag` da resposta (as aspas fazem parte do valor):

```bash
ETAG=$(curl -s -D - -o /dev/null -X PUT --data-binary @sample.mp4 "$URL" \
  | grep -i '^etag:' | cut -d' ' -f2 | tr -d '\r')
echo $ETAG
```

**5. Concluir o upload:**

```bash
curl -i -X POST $API/videos/$PUBLIC_ID/complete \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"parts\": [{\"partNumber\": 1, \"etag\": $(jq -Rn --arg e "$ETAG" '$e')}]}"
```

A resposta é `202` com `status: "uploaded"`.

**6. Acompanhar o processamento** até o `status` virar `ready` (alguns segundos, com o worker rodando):

```bash
curl -s $API/videos/$PUBLIC_ID -H "Authorization: Bearer $TOKEN" | jq '{status, durationSeconds, thumbnailUrl}'
```

Se virar `failed`, o motivo fica em `failure_reason` no banco (`NOT_A_VIDEO` para um arquivo que não é vídeo).

**7. Reproduzir com Range.** Peça a URL e busque só os 100 primeiros bytes; o storage deve responder `206 Partial Content`:

```bash
STREAM=$(curl -s $API/videos/$PUBLIC_ID/stream-url -H "Authorization: Bearer $TOKEN" | jq -r .url)
curl -s -D - -o /dev/null -H 'Range: bytes=0-99' "$STREAM"
```

Para assistir de verdade, abra o `$STREAM` no VLC ou num navegador.

**8. Baixar o arquivo.** `-J` usa o nome do `Content-Disposition`, que deve ser `sample-<publicId>.mp4`:

```bash
DOWNLOAD=$(curl -s $API/videos/$PUBLIC_ID/download-url -H "Authorization: Bearer $TOKEN" | jq -r .url)
curl -OJ "$DOWNLOAD"
```

**9. Ver o thumbnail.** Pegue `thumbnailUrl` do passo 6 e abra no navegador.

**Arquivo com mais de uma parte.** Acima de 16 MiB, divida o arquivo e envie cada parte com o próprio número. Para um arquivo de, por exemplo, 40 MiB (`partCount` = 3):

```bash
split -b 16M -d --numeric-suffixes=1 -a 1 grande.mp4 parte_   # parte_1, parte_2, parte_3
curl -s -X POST $API/videos/$PUBLIC_ID/part-urls \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"partNumbers": [1,2,3]}' | jq -r '.parts[] | "\(.partNumber) \(.url)"'
# envie parte_N para a URL do partNumber N com "curl -X PUT --data-binary @parte_N", guarde cada ETag
# e passe todas em "parts" no /complete
```

**Erros para provocar de propósito:**

- `/complete` duas vezes → `409 INVALID_VIDEO_STATE`.
- `stream-url` logo depois do `/complete`, antes de `ready` → `409 VIDEO_NOT_READY`.
- Pedir o vídeo com o token de outro usuário → `404 VIDEO_NOT_FOUND`.
- Enviar ao `/complete` um arquivo de tamanho diferente do declarado → `422 UPLOAD_SIZE_MISMATCH`.

### Olhando o storage, a fila e o banco

- **Console do MinIO:** <http://localhost:9001> (usuário `streamtube`, senha `streamtube-secret`), bucket `streamtube-videos`. O original fica em `videos/<publicId>/original` e o thumbnail em `videos/<publicId>/thumbnail.jpg`.
- **E-mails:** <http://localhost:8025> (Mailpit).
- **Banco:** `docker compose exec db psql -U streamtube -d streamtube -c "select public_id, status, failure_reason from videos;"`
- **Fila:** `docker compose exec redis redis-cli keys 'bull:video-processing:*'`

### Limpeza automática

O worker agenda o job `video.cleanup` (a cada `CLEANUP_INTERVAL_MS`). Ele aborta uploads abandonados há mais de `CLEANUP_MIN_AGE_MS`, apaga vídeos `failed` ou que nunca terminaram de subir (com os objetos), e reenfileira vídeos presos em `uploaded`. Para ver o efeito rápido, reduza os dois valores no `.env` (mínimo de 1000 ms cada) e reinicie o worker.

## Banco de dados e migrations

```bash
docker compose exec nestjs-api npm run migration:run       # aplica
docker compose exec nestjs-api npm run migration:revert    # desfaz a última
# gera a partir das entidades:
docker compose exec nestjs-api npm run migration:generate -- src/database/migrations/NomeDaMudanca
```

A aplicação usa `synchronize: false`: o schema só muda por migration.

## Testes

Todos rodam no container. Os testes de integração e e2e compartilham um banco e **precisam** de `--runInBand`.

```bash
docker compose exec nestjs-api npm test -- --runInBand       # unitários e de integração
docker compose exec nestjs-api npm run test:e2e -- --runInBand
docker compose exec video-worker npm run test:worker          # precisa do ffmpeg, por isso roda no worker
docker compose exec nestjs-api npx tsc --noEmit
docker compose exec nestjs-api npm run lint
docker compose exec nestjs-api npm run build
```

Convenção dos sufixos: `*.spec.ts` é unitário (tudo mockado), `*.integration-spec.ts` usa Postgres, MinIO e Redis reais, e `test/*.e2e-spec.ts` exercita o ciclo HTTP com `supertest`. Os testes do worker (`src/worker/**/*.integration-spec.ts`) ficam de fora de `npm test` porque dependem do ffmpeg.

Para rodar um arquivo só: `docker compose exec nestjs-api npm test -- --runInBand caminho/do/arquivo.spec.ts`.

## Problemas comuns

- **`429 Too Many Requests` nas rotas de auth:** limite de 10 requisições por minuto. Espere um minuto.
- **`403` no login:** o e-mail ainda não foi confirmado; veja o Mailpit.
- **Vídeo preso em `uploaded`:** o worker não está rodando. Inicie `npm run start:worker` no `video-worker`; o job volta a ser consumido, e a limpeza também reenfileira esses vídeos depois da idade mínima.
- **`type "videos_status_enum" already exists` ao migrar:** a tabela `videos` foi criada sem passar pela migration. Rodar `migrations.integration-spec.ts` limpa e reaplica todas as migrations no banco configurado.
- **A URL presigned não abre:** ela é assinada para `STORAGE_PUBLIC_ENDPOINT` (`localhost:9000`). Use-a do host, não de dentro de um container, e confira se não expirou.
- **Jest que não termina:** pode haver processos antigos no container. Veja com `docker compose exec nestjs-api ps -eo pid,etime,args | grep jest`.

## Estrutura

```
src/
  auth/        autenticação (JWT, refresh, confirmação de e-mail, reset de senha)
  users/       usuários
  channels/    canais (todo usuário tem um)
  videos/      entidade, upload, leitura, URLs de reprodução e limpeza
  storage/     StorageService (S3/MinIO, URLs presigned)
  queue/       fila BullMQ `video-processing`
  worker/      entrypoint do worker, processor e serviços de ffprobe e ffmpeg
  core/        configuração e banco compartilhados pela API e pelo worker
  config/      configs tipadas e validação de variáveis de ambiente
  database/    data source e migrations
test/          testes e2e
specs/         planos de teste que originaram os e2e
```
