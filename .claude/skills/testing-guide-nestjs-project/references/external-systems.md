> Part of the `testing-guide-nestjs-project` skill (see `../SKILL.md`).

# External System Strategies

How each external system is handled in tests. These strategies were confirmed with the team.

---

## PostgreSQL — Real (Docker)

**Strategy:** Real database via the Docker `db` service (already in `compose.yaml`).

**Connection config for tests:**
```typescript
{
  type: 'postgres',
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? 'streamtube',
  password: process.env.DB_PASSWORD ?? 'streamtube',
  database: process.env.DB_DATABASE ?? 'streamtube',
  synchronize: true, // auto-create tables in test setup
}
```

**Test isolation:**
- Use `dataSource.query('DELETE FROM "table_name"')` to clean tables between tests
- Do NOT use `repository.delete({})` — throws `Empty criteria(s) are not allowed`
- Alternative: `repository.clear()` (truncates the table)
- For complex foreign key chains, delete in reverse dependency order or use `TRUNCATE ... CASCADE`
- Use `beforeEach` for cleanup to ensure each test starts with a clean state

**Entity setup:**
- Use `synchronize: true` in test DataSource to auto-create tables from entities
- For integration tests, import only the entities needed by the test — not all entities
- For E2E tests, import `AppModule` which includes all entities via their domain modules

---

## Object Storage — Real MinIO (Docker)

**Strategy:** Real S3-compatible storage via the Docker `minio` service (decided in Fase 03 — `phase-03-videos/TD-03`, revision IC-1). The local-filesystem adapter originally planned here was dropped: presigned URLs, multipart uploads and `Range`/`206` responses only exist on a real S3 API, so a filesystem fake would hide exactly the behaviour under test. Production swaps MinIO for AWS S3 by changing env vars only.

**Setup:**
- `StorageService` (`src/storage/storage.service.ts`) is the only code that talks to S3.
- In tests, provide the storage config with `testStorageConfig()` (`src/test/storage-test.helpers.ts`). It signs "public" URLs with the internal endpoint (`http://minio:9000`) because `localhost:9000` is not MinIO from inside the container.
- Simulate the browser with `putPart(url, buffer)` (PUT to a presigned part URL, returns the ETag) and plain `fetch` for GETs (e.g. `Range: bytes=0-1023` → expect `206`).
- Generate real media with `generateTestVideo()` (`src/test/video-fixture.helpers.ts`, FFmpeg `lavfi`) — no binary fixtures.
- Use unique keys per test (`videos/{uuid}/...` or `test/<suite>-<uuid>/...`) and delete them in `afterAll`. Abort multipart uploads you leave open.

```typescript
providers: [
  StorageService,
  { provide: storageConfig.KEY, useValue: testStorageConfig() },
],
```

---

## Message Queue — Real BullMQ on Redis (Docker)

**Strategy:** Real BullMQ on the Docker `redis` service (`phase-03-videos/TD-01`). Queue `video-processing`, job `video.process`, payload `{ videoId }`.

**Test isolation:**
- The `video-worker` container consumes the default prefix `streamtube` on the same Redis. Tests MUST use the prefix `streamtube-test` (`TEST_QUEUE_PREFIX` in `src/test/video-test.helpers.ts`) by overriding `queueConfig.KEY`, otherwise the container steals the jobs.
- Clean with `queue.obliterate({ force: true })` in `beforeEach`/`afterAll`.
- Publisher tests: assert the job by its deterministic id (`queue.getJob(videoProcessingJobId(id))`).
- Consumer tests: start `VideoProcessingModule` (or `WorkerModule`) in-process with `moduleRef.init()` and poll the DB until the video leaves `processing`.

```typescript
Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(queueConfig.KEY)
  .useValue({ ...queueConfig(), prefix: TEST_QUEUE_PREFIX })
  .overrideProvider(storageConfig.KEY)
  .useValue(testStorageConfig())
  .overrideProvider(videoConfig.KEY)
  .useValue(testVideoConfig);
```

---

## FFmpeg — Real binaries

**Strategy:** `ffprobe`/`ffmpeg` installed in the dev image (`Dockerfile.dev`). `FfmpegService` integration tests and the worker/pipeline tests run the real binaries over presigned MinIO URLs; only `VideoProcessingService` unit tests mock `FfmpegService`.

---

## Email — Mailpit (Real SMTP Capture)

**Strategy:** Mailpit — a local SMTP server that captures all emails for inspection via its API. No emails are actually delivered.

**Setup:**
- Add Mailpit to `compose.yaml`:
```yaml
mailpit:
  image: axllent/mailpit
  ports:
    - "1025:1025"   # SMTP
    - "8025:8025"   # Web UI / API
```

**NestJS configuration:**
```typescript
// In mail module or config
{
  transport: {
    host: process.env.SMTP_HOST ?? 'localhost',
    port: Number(process.env.SMTP_PORT ?? 1025),
  },
}
```

**Integration test:**
```typescript
describe('MailService (integration)', () => {
  beforeEach(async () => {
    // Clear all captured emails via Mailpit API
    await fetch('http://localhost:8025/api/v1/messages', { method: 'DELETE' });
  });

  it('should send confirmation email', async () => {
    await mailService.sendConfirmation('user@test.com', 'token-123');

    // Query Mailpit API for captured emails
    const response = await fetch('http://localhost:8025/api/v1/messages');
    const data = await response.json();

    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].To[0].Address).toBe('user@test.com');
    expect(data.messages[0].Subject).toContain('confirm');
  });
});
```

**Key points:**
- Mailpit captures ALL emails — no mocking, no side effects
- Use Mailpit's REST API (`http://localhost:8025/api/v1/messages`) to inspect sent emails
- Clear captured emails in `beforeEach` to ensure test isolation
- Web UI at `http://localhost:8025` for manual debugging
- Tests the full SMTP transport path — if the SMTP config is wrong, the test fails
