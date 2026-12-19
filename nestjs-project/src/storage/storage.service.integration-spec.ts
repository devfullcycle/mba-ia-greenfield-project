import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { InvalidUploadPartsException } from '../common/exceptions/domain.exception';
import { putPart, testStorageConfig } from '../test/storage-test.helpers';
import { StorageService } from './storage.service';

const MiB = 1024 * 1024;

describe('StorageService (integration — MinIO)', () => {
  let storage: StorageService;
  const createdKeys: string[] = [];

  const newKey = () => {
    const key = `tests/storage/${randomUUID()}/original.mp4`;
    createdKeys.push(key);
    return key;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        StorageService,
        { provide: storageConfig.KEY, useValue: testStorageConfig() },
      ],
    }).compile();
    storage = moduleRef.get(StorageService);
    await storage.ensureBucket();
  });

  afterAll(async () => {
    await Promise.all(
      createdKeys.map((key) =>
        storage.deleteObject(key).catch(() => undefined),
      ),
    );
  });

  it('should be idempotent when ensuring an existing bucket', async () => {
    await expect(storage.ensureBucket()).resolves.toBeUndefined();
  });

  it('should complete a 2-part multipart upload done through presigned URLs', async () => {
    const key = newKey();
    const first = Buffer.alloc(6 * MiB, 1);
    const second = Buffer.alloc(1 * MiB, 2);
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    const url1 = await storage.presignUploadPart(key, uploadId, 1, 600);
    const url2 = await storage.presignUploadPart(key, uploadId, 2, 600);
    const etag2 = await putPart(url2, second);
    const etag1 = await putPart(url1, first);

    await storage.completeMultipartUpload(key, uploadId, [
      { partNumber: 2, etag: etag2 },
      { partNumber: 1, etag: etag1 },
    ]);

    expect(await storage.getObjectSize(key)).toBe(7 * MiB);
  });

  it('should list the parts already uploaded for a resumable upload', async () => {
    const key = newKey();
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const url = await storage.presignUploadPart(key, uploadId, 1, 600);
    const etag = await putPart(url, Buffer.alloc(5 * MiB, 3));

    const parts = await storage.listUploadedParts(key, uploadId);

    expect(parts).toEqual([{ partNumber: 1, etag, size: 5 * MiB }]);
    await storage.abortMultipartUpload(key, uploadId);
  });

  it('should throw InvalidUploadPartsException when an ETag does not match', async () => {
    const key = newKey();
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const url = await storage.presignUploadPart(key, uploadId, 1, 600);
    await putPart(url, Buffer.alloc(1024, 4));

    await expect(
      storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: '"00000000000000000000000000000000"' },
      ]),
    ).rejects.toBeInstanceOf(InvalidUploadPartsException);
    await storage.abortMultipartUpload(key, uploadId);
  });

  it('should throw InvalidUploadPartsException for an unknown upload id', async () => {
    await expect(
      storage.completeMultipartUpload(newKey(), 'does-not-exist', [
        { partNumber: 1, etag: '"x"' },
      ]),
    ).rejects.toBeInstanceOf(InvalidUploadPartsException);
  });

  it('should serve a byte range with 206 Partial Content from a presigned GET', async () => {
    const key = newKey();
    await storage.putObject(key, Buffer.alloc(4096, 7), 'video/mp4');
    const url = await storage.presignPublicGet(key, {
      expiresIn: 600,
      contentType: 'video/mp4',
    });

    const response = await fetch(url, { headers: { Range: 'bytes=0-1023' } });

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 0-1023/4096');
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect((await response.arrayBuffer()).byteLength).toBe(1024);
  });

  it('should sign download URLs with an attachment Content-Disposition', async () => {
    const key = newKey();
    await storage.putObject(key, Buffer.from('video-bytes'), 'video/mp4');
    const url = await storage.presignPublicGet(key, {
      expiresIn: 600,
      downloadFileName: 'Férias 2026.mp4',
    });

    const response = await fetch(url);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="Ferias 2026.mp4"; filename*=UTF-8''F%C3%A9rias%202026.mp4`,
    );
  });

  it('should delete objects', async () => {
    const key = newKey();
    await storage.putObject(key, Buffer.from('x'), 'text/plain');
    await storage.deleteObject(key);
    await expect(storage.getObjectSize(key)).rejects.toThrow();
  });

  it('should sign public URLs with the public endpoint and internal URLs with the internal one', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        StorageService,
        {
          provide: storageConfig.KEY,
          useValue: testStorageConfig({
            publicEndpoint: 'http://videos.example.test:9000',
          }),
        },
      ],
    }).compile();
    const service = moduleRef.get(StorageService);
    const internalHost = new URL(storageConfig().endpoint).host;

    const publicUrl = await service.presignPublicGet('a/b.mp4', {
      expiresIn: 60,
    });
    const internalUrl = await service.presignInternalGet('a/b.mp4', 60);

    expect(new URL(publicUrl).host).toBe('videos.example.test:9000');
    expect(new URL(internalUrl).host).toBe(internalHost);
  });
});
