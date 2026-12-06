---
subproject: backend
runner: jest+supertest
scope: phase-03-upload-processing-videos
si: SI-03.11
target_file: nestjs-project/test/videos-get.e2e-spec.ts
---

# GET /videos/{publicId} Test Plan

## Application Overview

Expõe ao dono o estado do vídeo, os metadados extraídos e a URL da thumbnail, para acompanhar o processamento. Nesta fase somente o dono lê o vídeo.

## Test Scenarios

### 1. Read video state

**Setup:** `beforeEach` limpa as tabelas de teste; sobe `AppModule` com os pipes/filters globais; cria dois usuários confirmados (A e B) com `access_token`; usuário A cria um rascunho via POST /videos; o serviço `storage` do Compose está ativo.

#### 1.1. returns-draft-without-thumbnail

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId} como usuário A
    - expect: status 200
    - expect: `processing_status` igual a `pending_upload` e `publication_status` igual a `draft`
    - expect: `size_bytes` é número
    - expect: `thumbnail_url` é `null`

#### 1.2. returns-metadata-and-thumbnail-after-processing

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. Preparar no banco o vídeo como processado: `processing_status = ready`, `duration_seconds` preenchido, `thumbnail_key = videos/{id}/thumbnail.jpg`, e gravar um JPEG de teste nessa chave do storage
  2. GET /videos/{publicId} como usuário A
    - expect: status 200
    - expect: `duration_seconds` preenchido
    - expect: `thumbnail_url` é uma URL pré-assinada que responde 200 com o JPEG

### 2. Ownership and authentication

**Setup:** igual ao grupo 1.

#### 2.1. hides-video-of-another-user

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId} como usuário B
    - expect: status 404
    - expect: `error` igual a `VIDEO_NOT_FOUND`

#### 2.2. rejects-anonymous-request

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId} sem header `Authorization`
    - expect: status 401
