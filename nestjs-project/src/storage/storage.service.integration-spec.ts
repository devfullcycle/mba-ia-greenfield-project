import { randomBytes, randomUUID } from 'crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import { MultipartUploadNotFoundError } from './storage.errors';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const PART_SIZE = 5 * 1024 * 1024; // S3 minimum size for every part but the last
const TAIL_SIZE = 1024;

describe('StorageService (integration)', () => {
  let module: TestingModule;
  let storage: StorageService;
  const createdKeys: string[] = [];

  const newKey = (): string => {
    const key = `test/${randomUUID()}/original`;
    createdKeys.push(key);
    return key;
  };

  const putPart = async (url: string, body: Buffer): Promise<Response> =>
    fetch(url, { method: 'PUT', body: new Uint8Array(body) });

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    for (const key of createdKeys) {
      await storage.deleteObject(key);
    }
    await module.close();
  });

  it('should sign client URLs for S3_PUBLIC_ENDPOINT and server calls for S3_ENDPOINT', async () => {
    const publicEndpoint = 'http://storage.public.test:9000';
    const signingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue({ ...storageConfig(), publicEndpoint })
      .compile();
    const signer = signingModule.get(StorageService);
    const key = newKey();

    // createMultipartUpload goes through the internal endpoint and succeeds
    // from inside the container.
    const uploadId = await signer.createMultipartUpload(key, 'video/mp4');
    const partUrl = new URL(
      await signer.signUploadPartUrl(key, uploadId, 1, 3600),
    );
    const internalUrl = new URL(
      await signer.signGetObjectUrl(key, {
        audience: 'internal',
        expiresInSeconds: 60,
      }),
    );

    expect(partUrl.origin).toBe(publicEndpoint);
    expect(partUrl.searchParams.get('partNumber')).toBe('1');
    expect(partUrl.searchParams.get('uploadId')).toBe(uploadId);
    expect(partUrl.searchParams.get('X-Amz-Expires')).toBe('3600');
    expect(internalUrl.origin).toBe(new URL(process.env.S3_ENDPOINT!).origin);

    await signer.abortMultipartUpload(key, uploadId);
    await signingModule.close();
  });

  it('should upload parts through presigned URLs and complete into an object of the uploaded size', async () => {
    const key = newKey();
    const firstPart = randomBytes(PART_SIZE);
    const secondPart = randomBytes(TAIL_SIZE);
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    const firstResponse = await putPart(
      await storage.signUploadPartUrl(key, uploadId, 1, 3600),
      firstPart,
    );
    const secondResponse = await putPart(
      await storage.signUploadPartUrl(key, uploadId, 2, 3600),
      secondPart,
    );
    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);

    const parts = await storage.listParts(key, uploadId);
    expect(parts.map((part) => part.partNumber)).toEqual([1, 2]);
    expect(parts.map((part) => part.size)).toEqual([PART_SIZE, TAIL_SIZE]);

    await storage.completeMultipartUpload(key, uploadId, parts);

    const info = await storage.headObject(key);
    expect(info).toEqual({
      contentLength: PART_SIZE + TAIL_SIZE,
      contentType: 'video/mp4',
    });
  });

  it('should return null from headObject for a missing key', async () => {
    await expect(storage.headObject(newKey())).resolves.toBeNull();
  });

  it('should serve a Range request on a presigned GET URL with 206 and the requested bytes', async () => {
    const key = newKey();
    const body = randomBytes(4096);
    await storage.putObject(key, body, 'video/mp4');

    const url = await storage.signGetObjectUrl(key, {
      audience: 'client',
      expiresInSeconds: 7200,
      responseContentType: 'video/mp4',
    });
    const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });
    const received = Buffer.from(await response.arrayBuffer());

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 0-99/4096');
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(received.equals(body.subarray(0, 100))).toBe(true);
  });

  it('should apply the response Content-Disposition override on a presigned GET URL', async () => {
    const key = newKey();
    await storage.putObject(key, randomBytes(16), 'video/mp4');

    const url = await storage.signGetObjectUrl(key, {
      audience: 'client',
      expiresInSeconds: 900,
      responseContentDisposition: 'attachment; filename="clip.mp4"',
    });
    const response = await fetch(url);
    await response.arrayBuffer();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="clip.mp4"',
    );
  });

  it('should leave no object after deleteObject', async () => {
    const key = newKey();
    await storage.putObject(key, randomBytes(16), 'video/mp4');

    await storage.deleteObject(key);

    await expect(storage.headObject(key)).resolves.toBeNull();
  });

  it('should raise MultipartUploadNotFoundError from listParts once the upload is gone, and tolerate aborting it again', async () => {
    const key = newKey();
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    await storage.abortMultipartUpload(key, uploadId);

    await expect(storage.listParts(key, uploadId)).rejects.toBeInstanceOf(
      MultipartUploadNotFoundError,
    );
    // Aborting a gone upload is a no-op on MinIO; S3 answers NoSuchUpload,
    // which the service translates. Either way no raw SDK error escapes.
    const abortOutcome = await storage.abortMultipartUpload(key, uploadId).then(
      () => null,
      (error: unknown) => error,
    );
    expect(
      abortOutcome === null ||
        abortOutcome instanceof MultipartUploadNotFoundError,
    ).toBe(true);
  });
});
