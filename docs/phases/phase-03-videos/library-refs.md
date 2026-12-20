---
libs:
  pg-boss:
    version: "^12.41.0"
    context7_id: "/timgit/pg-boss"
    fetched_at: "2026-12-20T16:27:52Z"
  "@aws-sdk/client-s3":
    version: "^3.1180.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-20T16:27:52Z"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1180.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-20T16:27:52Z"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-20T16:18:42Z"
---

# phase-03-videos — Library References

Distilled docs for libraries decided in this slice. Pulled via Context7. Re-fetch when the underlying TD changes (resolve refreshes this file when the lib set in `## Decisions Index` drifts from the cached set here).

## pg-boss

**Source:** `/timgit/pg-boss` (Context7), High reputation, 1457 snippets. Docs served at tag `12.41.0`, which matches the installed version (`nestjs-project/node_modules/pg-boss` = 12.41.0). Maps to `phase-03-videos/TD-01` (queue on PostgreSQL), `TD-05` (transactional enqueue on finalize) and `TD-11` (dead letter queue).

### Queue creation with retry and dead letter (TD-01, TD-11)

The dead letter queue must exist before a queue can reference it, so create it first.

```js
await boss.createQueue('order-processing-dlq')
await boss.createQueue('order-processing', {
  retryLimit: 5,
  retryDelay: 60,
  retryBackoff: true,
  deadLetter: 'order-processing-dlq'
})
```

`createQueue(name, options)` options: `policy` (`standard` default, `short`, `singleton`, `stately`, `exclusive`, `key_strict_fifo`), `partition`, `deadLetter`, `warningQueueSize`, `notify`, `retryLimit`, `retryDelay` (seconds), `retryBackoff`.

### Transactional enqueue through a custom adapter (TD-01, TD-05)

`send()`, `insert()`, `complete()` and the other job calls accept a `db` option. It takes any object with this interface (the same shape as the `pg` module), so the job insert joins a transaction the caller already owns:

```ts
interface Db {
  executeSql(text: string, values: any[]): Promise<{ rows: any[] }>;
}
```

pg-boss ships adapters for some ORMs (for example, `fromDrizzle(tx, sql)`). TypeORM is not among them, so this project wraps the TypeORM `QueryRunner` in its own `executeSql` adapter.

### Workers (TD-01, TD-11)

- `work(name, handler)`: the handler receives an **array** of jobs: `boss.work('q', async ([ job ]) => { ... })`.
- `job.signal` is an `AbortSignal`. On a queue with `heartbeatSeconds`, it aborts when the job is no longer active under this worker's claim, for example when it expired, failed, completed, was cancelled or was deleted. A handler that runs past `expireInSeconds` has its batch failed and every signal aborted. Pass the signal to long I/O so it stops early.
- With `includeMetadata: true`, jobs are `JobWithMetadata`. Jobs that reach a dead letter queue carry `sourceName`, `sourceId`, `sourceCreatedOn`, `sourceRetryCount`, `sourceOutput` and `sourceRootId` from the original job.

### Scheduling (TD-05 reconciliation)

`schedule(name, cron, data?, options?)` sends a job to the queue on a cron expression or an RRULE. **If the schedule already exists, it is updated** (upsert), so it is safe to call on every worker start. `tz` defaults to UTC. Other options: `key` (more than one schedule per queue), `missed` (`skip` default, or `once`), `precision` (`minute` default, or `second`).

### Shutdown (TD-07 worker process)

`stop(options)` stops maintenance, scheduling and every `work()` poller.

- `graceful` (default `true`) waits for active jobs, up to `timeout`.
- `timeout` defaults to 30000 ms.
- `close` (default `true`) closes the pool that pg-boss manages. `stop({ close: false })` keeps `send()` and `fetch()` usable.
- `graceful: false` fails active jobs immediately.

## @aws-sdk/client-s3

**Source:** `/aws/aws-sdk-js-v3` (Context7), High reputation, 13643 snippets. **Version note:** Context7 serves this monorepo from `main` and has no tag for the installed `3.1180.0`. The APIs used below (client configuration, the multipart commands, `HeadObject`) are stable across v3. Maps to `phase-03-videos/TD-04` (multipart upload directly to storage), `TD-05` (finalize: `ListParts`, `CompleteMultipartUpload`, `HeadObject`) and `TD-02` (one bucket, one prefix per video).

### Client against MinIO (TD-04)

A custom `endpoint` string bypasses the SDK's rule-based endpoint resolution. `forcePathStyle: true` puts the bucket in the URL path (`http://host:port/bucket/key`), which MinIO needs.

```ts
const client = new S3Client({
  endpoint: 'http://minio:9000',
  forcePathStyle: true,
  region: 'us-east-1',
  credentials: { accessKeyId, secretAccessKey },
});
```

TD-04 uses two clients: an internal one (`S3_ENDPOINT`, for every call the API and the worker make) and a signing one (`S3_PUBLIC_ENDPOINT`, used only by `getSignedUrl`). SigV4 signs the host, so a URL signed for `minio:9000` cannot be rewritten to `localhost:9000` afterwards.

### Commands used in this phase

`CreateMultipartUploadCommand`, `UploadPartCommand` (presigned only, see below), `ListPartsCommand`, `CompleteMultipartUploadCommand`, `AbortMultipartUploadCommand`, `HeadObjectCommand`, `GetObjectCommand` (presigned only), `PutObjectCommand` (thumbnail) and `DeleteObjectCommand`.

### Response header overrides on GetObject (TD-14 download)

`GetObject` can override `Cache-Control`, `Content-Disposition`, `Content-Encoding`, `Content-Language`, `Content-Type` and `Expires` through the `response-*` query parameters (command input: `ResponseContentDisposition`, etc.). **These parameters require a signed request**, either an Authorization header or a presigned URL. That is how the download URL forces `Content-Disposition: attachment`.

## @aws-sdk/s3-request-presigner

**Source:** `/aws/aws-sdk-js-v3` (Context7), same monorepo and same version note as `@aws-sdk/client-s3`. Maps to `phase-03-videos/TD-04` (presigned `UploadPart` URLs), `TD-03` (thumbnail URL), `TD-09` (worker reads the source through a presigned GET) and `TD-14` (playback and download URLs).

### getSignedUrl

```js
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';

const url = await getSignedUrl(client, new GetObjectCommand(params), { expiresIn: 3600 });
```

- Works for any S3 command, for example `UploadPartCommand` for each multipart part.
- `expiresIn` is in seconds and **defaults to 900** (15 minutes) when omitted. Always pass it explicitly. This phase uses 1 h for part URLs, 2 h for playback, 15 min for download and 1 h for the thumbnail.
- The options object (`RequestPresigningArguments`, including `expiresIn` and `signingDate`) is forwarded to the SigV4 presigner.
- Signing is a local computation. It opens no connection, so the signing client never needs to reach `S3_PUBLIC_ENDPOINT` from inside Docker.
