---
subproject: backend
runner: jest+supertest
scope: phase-03-upload-processing-videos
si: SI-03.6
target_file: nestjs-project/test/videos-upload-signatures.e2e-spec.ts
---

# POST /videos/{publicId}/upload/signatures Test Plan

## Application Overview

Assina uma operação S3 do multipart por requisição, para o cliente enviar partes direto ao storage e retomar após falha. Somente o dono do vídeo, enquanto o upload está pendente.

## Test Scenarios

### 1. Sign upload operations

**Setup:** `beforeEach` limpa as tabelas de teste; sobe `AppModule` com os pipes/filters globais; cria dois usuários confirmados (A e B) com `access_token`; usuário A cria um rascunho via POST /videos (`size_bytes` de 1 GiB, 16 partes); o serviço `storage` do Compose está ativo.

#### 1.1. signs-upload-part

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos/{publicId}/upload/signatures como usuário A com `{ "operation": "upload_part", "part_number": 1 }`
    - expect: status 201
    - expect: `url` presente, `method` igual a `PUT` e `expires_at` em ISO-8601 no futuro

#### 1.2. rejects-upload-part-without-part-number

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos/{publicId}/upload/signatures como usuário A com `{ "operation": "upload_part" }`
    - expect: status 400

#### 1.3. rejects-part-number-above-total-parts

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos/{publicId}/upload/signatures como usuário A com `{ "operation": "upload_part", "part_number": 17 }`
    - expect: status 400

### 2. Ownership and state

**Setup:** igual ao grupo 1.

#### 2.1. hides-video-of-another-user

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. POST /videos/{publicId}/upload/signatures como usuário B com `{ "operation": "list_parts" }`
    - expect: status 404
    - expect: `error` igual a `VIDEO_NOT_FOUND`

#### 2.2. rejects-signature-after-upload-started-processing

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. Atualizar diretamente no banco o `processing_status` do vídeo para `uploaded`
  2. POST /videos/{publicId}/upload/signatures como usuário A com `{ "operation": "list_parts" }`
    - expect: status 409
    - expect: `error` igual a `INVALID_UPLOAD_STATE`
