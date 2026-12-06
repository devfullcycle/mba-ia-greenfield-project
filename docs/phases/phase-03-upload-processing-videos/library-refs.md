---
libs:
  "@aws-sdk/client-s3":
    version: "v3 (latest)"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-06"
  "@aws-sdk/s3-request-presigner":
    version: "v3 (latest)"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-06"
  "pg-boss":
    version: "v12"
    context7_id: "/timgit/pg-boss"
    fetched_at: "2026-12-06"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-upload-processing-videos.md: "2026-12-06T16:25:23.029471400-03:00"
---

# Library References — phase-03-upload-processing-videos

Fetched via Context7 on 2026-12-06. Backend only (`nestjs-project/`).

### @aws-sdk/client-s3

Used by TD-02, TD-01, TD-07. Client with custom endpoint (S3-compatible server) needs `forcePathStyle: true` and a `region`:

```typescript
const client = new S3Client({
  endpoint: 'http://localhost:9000', // STORAGE_PUBLIC_ENDPOINT when signing for the browser
  forcePathStyle: true,
  region: 'us-east-1',
  credentials: { accessKeyId, secretAccessKey },
});
```

### @aws-sdk/s3-request-presigner

Presigning any operation (UploadPart, GetObject, ...) with client + command; `expiresIn` is optional and defaults to 900 s:

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetObjectCommand } from '@aws-sdk/client-s3';

const url = await getSignedUrl(client, new GetObjectCommand({ Bucket, Key }), { expiresIn: 3600 });
```

Checksum behaviour (contract gotcha for TD-02): the SDK defaults `requestChecksumCalculation` and `responseChecksumValidation` to `WHEN_SUPPORTED`. Presigning runs the full middleware stack, so with the default a checksum header (request) / `x-amz-checksum-mode=ENABLED` (GetObject) can be signed into the URL, which breaks browser PUTs and some S3-compatible servers (`BadDigest`). Set both to `WHEN_REQUIRED` on the presigning client:

```typescript
new S3Client({ /* ... */, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
```

### pg-boss

Used by TD-03.

- Job options (`send`): `retryLimit`, `retryDelay`, `retryBackoff`, `retryDelayMax`, `startAfter`, `singletonKey`, `singletonSeconds`, `expireInSeconds`, `deleteAfterSeconds`, `deadLetter`, `priority`, `heartbeatSeconds`.
- Custom DB adapter: pass `{ db }` to `send()` (or the constructor) with the interface below; this is how a TypeORM `QueryRunner` can be adapted so enqueue joins an existing transaction:

```typescript
interface Db {
  executeSql(text: string, values: any[]): Promise<{ rows: any[] }>;
}
await boss.send('process-video', { videoId }, { retryLimit: 3, retryBackoff: true, db: txAdapter });
```

- Worker: `boss.work(queue, options, handler)`; `{ transactional: true }` runs handler and job completion in one transaction and passes a `tx` with `executeSql` as the second argument.
