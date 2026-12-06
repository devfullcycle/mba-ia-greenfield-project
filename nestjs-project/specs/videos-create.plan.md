---
subproject: backend
runner: jest+supertest
scope: phase-03-upload-processing-videos
si: SI-03.5
target_file: nestjs-project/test/videos-create.e2e-spec.ts
---

# POST /videos Test Plan

## Application Overview

Pré-cadastra o vídeo como rascunho e inicia o multipart no storage antes de qualquer byte ser enviado, devolvendo o `public_id` e o plano de partes. Exige usuário autenticado.

## Test Scenarios

### 1. Create draft and start multipart

**Setup:** `beforeEach` limpa as tabelas de teste (`cleanAllTables`); sobe `AppModule` com os pipes/filters globais do `main.ts`; registra e confirma um usuário e obtém `access_token`; o serviço `storage` do Compose está ativo.

#### 1.1. creates-draft-with-part-plan

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos autenticado com body `{ "filename": "aula.mp4", "content_type": "video/mp4", "size_bytes": 1073741824 }`
    - expect: status 201
    - expect: `public_id` com 11 caracteres
    - expect: `processing_status` igual a `pending_upload` e `publication_status` igual a `draft`
    - expect: `part_size_bytes` igual a 67108864 e `total_parts` igual a 16
    - expect: a tabela `videos` contém uma linha com esse `public_id`, `upload_id` preenchido e `channel_id` do canal do usuário

#### 1.2. rejects-file-above-10-gib

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos autenticado com `size_bytes` igual a 10737418241
    - expect: status 413
    - expect: `error` igual a `VIDEO_TOO_LARGE`
    - expect: nenhuma linha criada em `videos`

#### 1.3. rejects-unsupported-content-type

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos autenticado com `content_type` igual a `video/avi`
    - expect: status 415
    - expect: `error` igual a `UNSUPPORTED_VIDEO_FORMAT`

### 2. Authentication and validation

**Setup:** igual ao grupo 1.

#### 2.1. rejects-anonymous-request

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos sem header `Authorization` com body válido
    - expect: status 401

#### 2.2. rejects-missing-size-bytes

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos autenticado com body sem `size_bytes`
    - expect: status 400
