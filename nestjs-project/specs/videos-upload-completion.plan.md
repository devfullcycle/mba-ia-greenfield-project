---
subproject: backend
runner: jest+supertest
scope: phase-03-upload-processing-videos
si: SI-03.7
target_file: nestjs-project/test/videos-upload-completion.e2e-spec.ts
---

# POST /videos/{publicId}/upload/completion Test Plan

## Application Overview

Confirma o fim do upload verificando o objeto no storage, marca o vídeo como `uploaded` e enfileira o processamento `video.process` na mesma transação. Somente o dono.

## Test Scenarios

### 1. Complete upload

**Setup:** `beforeEach` limpa as tabelas de teste e a tabela de jobs do `pg-boss`; sobe `AppModule` com os pipes/filters globais; cria dois usuários confirmados (A e B) com `access_token`; usuário A cria um rascunho via POST /videos; o serviço `storage` do Compose está ativo. Para cenários com objeto presente, o teste envia o multipart pelas URLs de POST .../upload/signatures (parte única com o tamanho declarado) e conclui o multipart no storage.

#### 1.1. completes-upload-and-enqueues-job

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. Enviar o objeto completo ao storage usando as URLs assinadas
  2. POST /videos/{publicId}/upload/completion como usuário A
    - expect: status 202
    - expect: `processing_status` igual a `uploaded`
    - expect: existe exatamente um job `video.process` com payload `{ "videoId": <id do vídeo> }` na fila

#### 1.2. rejects-completion-without-object

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos/{publicId}/upload/completion como usuário A sem enviar nenhuma parte
    - expect: status 409
    - expect: `error` igual a `UPLOAD_NOT_COMPLETE`
    - expect: `processing_status` do vídeo continua `pending_upload` e nenhum job criado

#### 1.3. rejects-completion-with-size-mismatch

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. Enviar ao storage um objeto com tamanho diferente do `size_bytes` declarado
  2. POST /videos/{publicId}/upload/completion como usuário A
    - expect: status 409
    - expect: `error` igual a `UPLOAD_NOT_COMPLETE`

### 2. State and ownership

**Setup:** igual ao grupo 1.

#### 2.1. rejects-second-completion

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. Completar o upload com sucesso (202)
  2. POST /videos/{publicId}/upload/completion novamente como usuário A
    - expect: status 409
    - expect: `error` igual a `INVALID_UPLOAD_STATE`
    - expect: continua existindo apenas um job `video.process`

#### 2.2. hides-video-of-another-user

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos/{publicId}/upload/completion como usuário B
    - expect: status 404
    - expect: `error` igual a `VIDEO_NOT_FOUND`
