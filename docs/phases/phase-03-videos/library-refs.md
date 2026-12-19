---
libs:
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "unresolved (context7 MCP unreachable in this environment)"
    source: "https://docs.nestjs.com/techniques/queues"
    fetched_at: "2026-12-14T22:30:00+00:00"
  bullmq:
    version: "^5.81.0"
    context7_id: "unresolved (context7 MCP unreachable in this environment)"
    source: "https://docs.bullmq.io/guide/retrying-failing-jobs, https://docs.bullmq.io/patterns/stop-retrying-jobs"
    fetched_at: "2026-12-14T22:30:00+00:00"
  "@aws-sdk/client-s3":
    version: "^3.1190.0"
    context7_id: "unresolved (context7 MCP unreachable in this environment)"
    source: "https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/migrate-s3.html + installed dist-types"
    fetched_at: "2026-12-14T22:30:00+00:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1190.0"
    context7_id: "unresolved (context7 MCP unreachable in this environment)"
    source: "https://aws.amazon.com/blogs/developer/generate-presigned-url-modular-aws-sdk-javascript"
    fetched_at: "2026-12-14T22:30:00+00:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-14T22:18:42+00:00"
---

# phase-03-videos — Library References

Distilled docs for the libraries fixed by this phase's TDs. Versions are the ones installed in `nestjs-project/package-lock.json` (`@nestjs/bullmq 11.0.5`, `bullmq 5.81.6`, `@aws-sdk/client-s3 3.1190.0`, `@aws-sdk/s3-request-presigner 3.1190.0`; `@nestjs/core 11.1.16`).

> **Lookup note:** the context7 MCP server required by `CLAUDE.md` ("Library Documentation Lookup") was not reachable from the environment used for this phase, so each excerpt below was taken from the official documentation page listed in `source` and cross-checked against the installed package typings (`node_modules/**/dist-types`, `*.d.ts`). The `context7_id` is left unresolved so a later `/plan-resolve` run with context7 available can refresh this file.

## @nestjs/bullmq

**Maps to:** `phase-03-videos/TD-01` (A), `phase-03-videos/TD-04` (A).

- Install: `npm install --save @nestjs/bullmq bullmq` (ioredis comes as a `bullmq@5` dependency).
- Root connection — async factory, same pattern as `TypeOrmModule.forRootAsync`:

```typescript
BullModule.forRootAsync({
  inject: [queueConfig.KEY],
  useFactory: (cfg: ConfigType<typeof queueConfig>) => ({
    connection: { host: cfg.host, port: cfg.port },
    prefix: cfg.prefix, // default 'bull' — used here to isolate test runs
  }),
});
```

- Queue registration (in the feature module): `BullModule.registerQueue({ name: 'video-processing' })`.
- Producer: `constructor(@InjectQueue('video-processing') private readonly queue: Queue) {}` then `queue.add(name, data, opts)`. Options used: `jobId`, `attempts`, `backoff`, `removeOnComplete`, `removeOnFail`. The `repeat` option was removed (use `upsertJobScheduler`).
- Consumer: `@Processor('video-processing') class X extends WorkerHost { async process(job: Job) {} }` registered as a provider. BullMQ has no per-name handler decorators — switch on `job.name`.
- Worker events inside the processor: `@OnWorkerEvent('failed') onFailed(job: Job, err: Error) {}`.
- Sandboxed processors (`processors: [path]`) lose DI — not used (TD-04 picks a separate container instead).
- Test token: `getQueueToken('video-processing')` (exported from `@nestjs/bullmq`).

## bullmq

**Maps to:** `phase-03-videos/TD-01` (A), `phase-03-videos/TD-08` (A).

- Retries with exponential backoff (delay = `2 ^ (attempts - 1) * delay` ms):

```typescript
await queue.add('video.process', { videoId }, {
  jobId: `video-${videoId}`,
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
});
```

- A job added with a `jobId` that already exists in the queue (waiting, active, delayed, or retained completed/failed) is not added again (deduplication) — used to make `POST …/upload/complete` safely retryable. Completed jobs are removed (`removeOnComplete`) so a later re-process stays possible.
- Stop retrying: `throw new UnrecoverableError('…')` (`import { UnrecoverableError } from 'bullmq'`) moves the job straight to `failed`, overriding `attempts`.
- `job.attemptsMade` / `job.opts.attempts` identify the final failed attempt inside the `failed` worker event.
- Custom job ids must not contain `:` (Redis key separator) — use `video-<uuid>`.

## @aws-sdk/client-s3

**Maps to:** `phase-03-videos/TD-02`, `TD-03`, `TD-07` (A).

- Client for MinIO/S3: `new S3Client({ region, endpoint, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } })` — `forcePathStyle` is required by MinIO (`http://minio:9000/<bucket>/<key>`).
- Multipart commands and the fields used:
  - `CreateMultipartUploadCommand({ Bucket, Key, ContentType })` → `UploadId`.
  - `UploadPartCommand({ Bucket, Key, UploadId, PartNumber })` — only signed, never sent by the API.
  - `ListPartsCommand({ Bucket, Key, UploadId, MaxParts?, PartNumberMarker? })` → `Parts[{ PartNumber, ETag, Size }]`, `IsTruncated`, `NextPartNumberMarker` (paginate for > 1000 parts).
  - `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: [{ PartNumber, ETag }] } })` — parts in ascending order; S3 errors `InvalidPart`, `InvalidPartOrder`, `EntityTooSmall` (every part but the last must be ≥ 5 MiB), `NoSuchUpload`.
  - `HeadObjectCommand({ Bucket, Key })` → `ContentLength`.
  - `PutObjectCommand({ Bucket, Key, Body, ContentType })` — thumbnail upload from the worker.
  - `HeadBucketCommand` / `CreateBucketCommand` — idempotent bucket bootstrap (`NotFound` → create; `BucketAlreadyOwnedByYou` is success).
- `GetObjectCommand` accepts `ResponseContentDisposition` / `ResponseContentType`, which are signed into presigned URLs (download as attachment).
- Limits: 10,000 parts per upload, part 5 MiB–5 GiB, single `PUT` ≤ 5 GiB.

## @aws-sdk/s3-request-presigner

**Maps to:** `phase-03-videos/TD-02`, `TD-03`, `TD-05`, `TD-07` (A).

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
const url = await getSignedUrl(client, new GetObjectCommand({ Bucket, Key }), { expiresIn: 3600 });
```

- Default expiry is 15 minutes; `expiresIn` is in seconds (max 7 days with long-term keys).
- The signature covers the `host` header — a URL signed with the client whose `endpoint` is `http://localhost:9000` must be requested with `Host: localhost:9000`. Hence two clients (TD-03): the internal one (`S3_ENDPOINT=http://minio:9000`) for server calls and worker-side presigning, and the public one (`S3_PUBLIC_ENDPOINT`) only for URLs returned to browsers.
- Presigning is a local computation (no network call) — cheap enough to sign 103 part URLs per request.
