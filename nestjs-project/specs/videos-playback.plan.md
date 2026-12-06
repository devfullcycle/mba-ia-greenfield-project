---
subproject: backend
runner: jest+supertest
scope: phase-03-upload-processing-videos
si: SI-03.12
target_file: nestjs-project/test/videos-playback.e2e-spec.ts
---

# GET /videos/{publicId}/playback Test Plan

## Application Overview

Emite a URL pré-assinada de curta duração para reprodução em streaming; o player faz requisições Range direto no storage. Somente o dono e somente com o vídeo `ready`.

## Test Scenarios

### 1. Issue playback URL

**Setup:** `beforeEach` limpa as tabelas de teste; sobe `AppModule` com os pipes/filters globais; cria dois usuários confirmados (A e B) com `access_token`; cria no banco um vídeo de A em `ready` e grava no storage, em `videos/{id}/source`, um arquivo de teste com mais de 1 KiB; o serviço `storage` do Compose está ativo.

#### 1.1. returns-presigned-url

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId}/playback como usuário A
    - expect: status 200
    - expect: `url` e `expires_at` presentes

#### 1.2. supports-range-requests-on-the-url

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId}/playback como usuário A e obter `url`
  2. GET `url` diretamente no storage com header `Range: bytes=0-1023`
    - expect: status 206
    - expect: corpo com exatamente 1024 bytes

### 2. State and ownership

**Setup:** igual ao grupo 1, com um segundo vídeo de A em `processing`.

#### 2.1. rejects-video-not-ready

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId do vídeo em processing}/playback como usuário A
    - expect: status 409
    - expect: `error` igual a `VIDEO_NOT_READY`

#### 2.2. hides-video-of-another-user

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId}/playback como usuário B
    - expect: status 404
    - expect: `error` igual a `VIDEO_NOT_FOUND`
