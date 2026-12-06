---
subproject: backend
runner: jest+supertest
scope: phase-03-upload-processing-videos
si: SI-03.13
target_file: nestjs-project/test/videos-download.e2e-spec.ts
---

# GET /videos/{publicId}/download Test Plan

## Application Overview

Emite a URL pré-assinada que força o download do arquivo original com o nome de arquivo do envio. Somente o dono e somente com o vídeo `ready`.

## Test Scenarios

### 1. Issue download URL

**Setup:** `beforeEach` limpa as tabelas de teste; sobe `AppModule` com os pipes/filters globais; cria dois usuários confirmados (A e B) com `access_token`; cria no banco um vídeo de A em `ready` com `original_filename` igual a `aula.mp4` e grava um arquivo de teste em `videos/{id}/source`; o serviço `storage` do Compose está ativo.

#### 1.1. returns-presigned-url

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId}/download como usuário A
    - expect: status 200
    - expect: `url` e `expires_at` presentes

#### 1.2. url-forces-attachment-with-original-filename

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId}/download como usuário A e obter `url`
  2. GET `url` diretamente no storage
    - expect: status 200
    - expect: header `Content-Disposition` começa com `attachment` e contém `aula.mp4`

### 2. State and ownership

**Setup:** igual ao grupo 1, com um segundo vídeo de A em `uploaded`.

#### 2.1. rejects-video-not-ready

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId do vídeo em uploaded}/download como usuário A
    - expect: status 409
    - expect: `error` igual a `VIDEO_NOT_READY`

#### 2.2. hides-video-of-another-user

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T19:41:25Z

**Steps:**
  1. GET /videos/{publicId}/download como usuário B
    - expect: status 404
    - expect: `error` igual a `VIDEO_NOT_FOUND`
