import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import storageConfig from '../config/storage.config';
import { sourceKey } from './storage-keys';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const MIB = 1024 * 1024;

async function compile(publicEndpoint?: string) {
  if (publicEndpoint) process.env.STORAGE_PUBLIC_ENDPOINT = publicEndpoint;
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
      StorageModule,
    ],
  }).compile();
  await module.init();
  return module;
}

describe('StorageService (integration)', () => {
  const originalPublicEndpoint = process.env.STORAGE_PUBLIC_ENDPOINT;
  let moduleRef: Awaited<ReturnType<typeof compile>>;
  let storage: StorageService;

  beforeAll(async () => {
    // Signed URLs are fetched from inside the container, so the signing host
    // must be reachable from it (the browser-facing host is asserted below).
    moduleRef = await compile(
      process.env.STORAGE_ENDPOINT ?? 'http://storage:9000',
    );
    storage = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    await moduleRef.close();
    if (originalPublicEndpoint === undefined) {
      delete process.env.STORAGE_PUBLIC_ENDPOINT;
    } else {
      process.env.STORAGE_PUBLIC_ENDPOINT = originalPublicEndpoint;
    }
  });

  it('completes a 2-part multipart upload using only presigned URLs', async () => {
    const key = sourceKey(randomUUID());
    const part1 = Buffer.alloc(5 * MIB, 'a');
    const part2 = Buffer.alloc(1024, 'b');

    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    const etags: string[] = [];
    for (const [index, body] of [part1, part2].entries()) {
      const url = await storage.presignUploadPart(key, uploadId, index + 1);
      const res = await fetch(url, { method: 'PUT', body });
      expect(res.status).toBe(200);
      etags.push(res.headers.get('etag')!);
    }

    const completeUrl = await storage.presignCompleteMultipartUpload(
      key,
      uploadId,
    );
    const xml = `<CompleteMultipartUpload>${etags
      .map(
        (etag, i) =>
          `<Part><PartNumber>${i + 1}</PartNumber><ETag>${etag}</ETag></Part>`,
      )
      .join('')}</CompleteMultipartUpload>`;
    const completed = await fetch(completeUrl, { method: 'POST', body: xml });
    expect(completed.status).toBe(200);

    expect(await storage.headObject(key)).toEqual({
      size: part1.length + part2.length,
    });
  });

  it('lists uploaded parts and aborts through presigned URLs', async () => {
    const key = sourceKey(randomUUID());
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const putUrl = await storage.presignUploadPart(key, uploadId, 1);
    await fetch(putUrl, { method: 'PUT', body: Buffer.alloc(10, 'x') });

    const listed = await fetch(await storage.presignListParts(key, uploadId));
    expect(listed.status).toBe(200);
    expect(await listed.text()).toContain('<PartNumber>1</PartNumber>');

    const aborted = await fetch(
      await storage.presignAbortMultipartUpload(key, uploadId),
      { method: 'DELETE' },
    );
    expect(aborted.status).toBe(204);
    expect(await storage.headObject(key)).toBeNull();
  });

  it('headObject returns null for a missing key without throwing', async () => {
    await expect(
      storage.headObject(`videos/${randomUUID()}/source`),
    ).resolves.toBeNull();
  });

  it('presignGet downloads the object and honours the download filename', async () => {
    const key = sourceKey(randomUUID());
    await storage.putObject(key, Buffer.from('hello'), 'video/mp4');

    const plain = await fetch(await storage.presignGet(key));
    expect(plain.status).toBe(200);
    expect(await plain.text()).toBe('hello');

    const download = await fetch(
      await storage.presignGet(key, { downloadFilename: 'aula.mp4' }),
    );
    expect(download.headers.get('content-disposition')).toBe(
      'attachment; filename="aula.mp4"',
    );
  });

  it('signs URLs with the public endpoint host, not the internal one', async () => {
    const other = await compile('http://public.example.test:9000');
    try {
      const url = await other
        .get(StorageService)
        .presignUploadPart('videos/x/source', 'upload-id', 1);
      expect(new URL(url).host).toBe('public.example.test:9000');
      expect(new URL(url).hostname).not.toBe('storage');
    } finally {
      await other.close();
    }
  });
});
