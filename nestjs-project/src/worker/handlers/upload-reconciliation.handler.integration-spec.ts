import { randomUUID } from 'crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { MultipartUploadNotFoundError } from '../../storage/storage.errors';
import { StorageService } from '../../storage/storage.service';
import { cleanAllTables } from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video } from '../../videos/entities/video.entity';
import { generatePublicId } from '../../videos/public-id.util';
import {
  VideoFailureReason,
  VideoProcessingStatus,
  videoStorageKeys,
} from '../../videos/videos.constants';
import { WorkerModule } from '../worker.module';
import { UploadReconciliationHandler } from './upload-reconciliation.handler';

const HOUR_MS = 60 * 60 * 1000;

describe('UploadReconciliationHandler (integration)', () => {
  let module: TestingModule;
  let handler: UploadReconciliationHandler;
  let storage: StorageService;
  let dataSource: DataSource;
  const openUploads: { key: string; uploadId: string }[] = [];

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    handler = module.get(UploadReconciliationHandler);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
  }, 60000);

  afterAll(async () => {
    for (const { key, uploadId } of openUploads) {
      await storage.abortMultipartUpload(key, uploadId).catch((error) => {
        if (!(error instanceof MultipartUploadNotFoundError)) throw error;
      });
    }
    await cleanAllTables(dataSource);
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  /** A draft with a real open multipart upload, last touched `ageMs` ago. */
  const seedDraft = async (ageMs: number): Promise<Video> => {
    const user = await dataSource.getRepository(User).save({
      email: `draft_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'Draft',
      nickname: `draft_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
    const id = randomUUID();
    const storageKey = videoStorageKeys.original(id);
    const uploadId = await storage.createMultipartUpload(
      storageKey,
      'video/mp4',
    );
    openUploads.push({ key: storageKey, uploadId });
    await dataSource.getRepository(Video).save({
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 52428800,
      storage_key: storageKey,
      upload_id: uploadId,
      processing_status: VideoProcessingStatus.UPLOADING,
    });
    // @UpdateDateColumn sets updated_at on save; backdate it directly.
    await dataSource.query('UPDATE videos SET updated_at = $1 WHERE id = $2', [
      new Date(Date.now() - ageMs),
      id,
    ]);
    return dataSource.getRepository(Video).findOneByOrFail({ id });
  };

  const reload = (video: Video): Promise<Video> =>
    dataSource.getRepository(Video).findOneByOrFail({ id: video.id });

  it('should fail an abandoned draft with UPLOAD_INCOMPLETE and abort its multipart upload', async () => {
    const draft = await seedDraft(25 * HOUR_MS);

    await handler.handle();

    expect(await reload(draft)).toMatchObject({
      processing_status: VideoProcessingStatus.FAILED,
      failure_reason: VideoFailureReason.UPLOAD_INCOMPLETE,
      upload_id: null,
    });
    await expect(
      storage.listParts(draft.storage_key, draft.upload_id!),
    ).rejects.toBeInstanceOf(MultipartUploadNotFoundError);
  });

  it('should leave a draft younger than 24 hours unchanged', async () => {
    const draft = await seedDraft(23 * HOUR_MS);

    await handler.handle();

    expect(await reload(draft)).toMatchObject({
      processing_status: VideoProcessingStatus.UPLOADING,
      failure_reason: null,
      upload_id: draft.upload_id,
    });
    await expect(
      storage.listParts(draft.storage_key, draft.upload_id!),
    ).resolves.toEqual([]);
  });

  it('should still fail the draft when its multipart upload is already gone', async () => {
    const draft = await seedDraft(25 * HOUR_MS);
    await storage.abortMultipartUpload(draft.storage_key, draft.upload_id!);

    await expect(handler.handle()).resolves.toBeUndefined();

    expect(await reload(draft)).toMatchObject({
      processing_status: VideoProcessingStatus.FAILED,
      failure_reason: VideoFailureReason.UPLOAD_INCOMPLETE,
    });
  });
});
