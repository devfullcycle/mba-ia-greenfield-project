import { randomUUID } from 'crypto';
import {
  DeleteObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { Test } from '@nestjs/testing';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import { requestPresigned } from '../test/presigned-request';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const PART_SIZE_MIN_BYTES = 5 * 1024 * 1024; // S3/MinIO minimum for non-last parts

describe('StorageService (integration)', () => {
  let service: StorageService;
  let storage: ConfigType<typeof storageConfig>;
  let cleanupClient: S3Client;
  const createdKeys: string[] = [];

  const newKey = (): string => {
    const key = `integration/${randomUUID()}.bin`;
    createdKeys.push(key);
    return key;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();

    service = module.get(StorageService);
    storage = module.get<ConfigType<typeof storageConfig>>(storageConfig.KEY);

    const cleanupConfig: S3ClientConfig = {
      endpoint: storage.endpoint,
      region: storage.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: storage.accessKey,
        secretAccessKey: storage.secretKey,
      },
    };
    cleanupClient = new S3Client(cleanupConfig);
  });

  afterAll(async () => {
    for (const key of createdKeys) {
      await cleanupClient.send(
        new DeleteObjectCommand({ Bucket: storage.bucket, Key: key }),
      );
    }
    cleanupClient.destroy();
  });

  it('completes a multipart upload and reports the stored size equal to the uploaded size', async () => {
    const key = newKey();
    const firstPart = Buffer.alloc(PART_SIZE_MIN_BYTES, 'a');
    const lastPart = Buffer.alloc(1000, 'b');

    const uploadId = await service.createMultipartUpload(key, 'video/mp4');

    const etags: { partNumber: number; etag: string }[] = [];
    for (const [index, part] of [firstPart, lastPart].entries()) {
      const partNumber = index + 1;
      const url = await service.getPartUploadUrl(key, uploadId, partNumber);
      const response = await requestPresigned(
        url,
        storage.endpoint,
        'PUT',
        {},
        part,
      );
      expect(response.status).toBe(200);
      const etag = response.headers.etag;
      expect(etag).toBeDefined();
      etags.push({ partNumber, etag: etag as string });
    }

    await service.completeMultipartUpload(key, uploadId, etags);

    const head = await service.headObject(key);
    expect(head).toEqual({
      contentLength: firstPart.length + lastPart.length,
    });
  });

  it('returns null from headObject for a key that does not exist', async () => {
    const head = await service.headObject(
      `integration/missing-${randomUUID()}`,
    );

    expect(head).toBeNull();
  });

  it('aborts a multipart upload so it no longer appears in the listing', async () => {
    const key = newKey();
    const uploadId = await service.createMultipartUpload(key, 'video/mp4');

    const before = await service.listMultipartUploads(key);
    expect(before.map((upload) => upload.uploadId)).toContain(uploadId);

    await service.abortMultipartUpload(key, uploadId);

    const after = await service.listMultipartUploads(key);
    expect(after.map((upload) => upload.uploadId)).not.toContain(uploadId);
  });

  it('lists multipart uploads by a partial key prefix', async () => {
    const folder = `integration/prefix-${randomUUID()}/`;
    const key = `${folder}original`;
    const uploadId = await service.createMultipartUpload(key, 'video/mp4');

    const matching = await service.listMultipartUploads(folder);
    const other = await service.listMultipartUploads(`${folder}nope`);
    await service.abortMultipartUpload(key, uploadId);

    expect(matching.map((upload) => upload.uploadId)).toEqual([uploadId]);
    expect(other).toEqual([]);
  });

  it('serves a presigned GET that honours Range: bytes=0-99 with 206 and 100 bytes', async () => {
    const key = newKey();
    const uploadId = await service.createMultipartUpload(key, 'video/mp4');
    const content = Buffer.alloc(1000, 'c');
    const partUrl = await service.getPartUploadUrl(key, uploadId, 1);
    const upload = await requestPresigned(
      partUrl,
      storage.endpoint,
      'PUT',
      {},
      content,
    );
    await service.completeMultipartUpload(key, uploadId, [
      { partNumber: 1, etag: upload.headers.etag as string },
    ]);

    const url = await service.getObjectUrl(key);
    const response = await requestPresigned(url, storage.endpoint, 'GET', {
      range: 'bytes=0-99',
    });

    expect(response.status).toBe(206);
    expect(response.body.length).toBe(100);
  });

  it('signs presigned URLs with the public host, not the Docker service name', async () => {
    const url = await service.getObjectUrl(newKey());
    const publicHost = new URL(storage.publicEndpoint).host;

    expect(new URL(url).host).toBe(publicHost);
    expect(new URL(url).host).not.toContain('minio');
  });

  it('responds with Content-Disposition attachment when a download URL sets ResponseContentDisposition', async () => {
    const key = newKey();
    const uploadId = await service.createMultipartUpload(key, 'video/mp4');
    const partUrl = await service.getPartUploadUrl(key, uploadId, 1);
    const upload = await requestPresigned(
      partUrl,
      storage.endpoint,
      'PUT',
      {},
      Buffer.alloc(10, 'd'),
    );
    await service.completeMultipartUpload(key, uploadId, [
      { partNumber: 1, etag: upload.headers.etag as string },
    ]);

    const url = await service.getObjectUrl(key, {
      responseContentDisposition: 'attachment; filename="video.mp4"',
    });
    const response = await requestPresigned(url, storage.endpoint, 'GET');

    expect(response.status).toBe(200);
    expect(response.headers['content-disposition']).toBe(
      'attachment; filename="video.mp4"',
    );
  });
});
