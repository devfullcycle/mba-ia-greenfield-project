import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideosService } from './videos.service';
import {
  MAX_UPLOAD_SIZE_BYTES,
  UPLOAD_PART_SIZE_BYTES,
  VIDEO_PROCESS_JOB_NAME,
} from './videos.constants';

const CHANNEL_ID = '11111111-1111-4111-8111-111111111111';
const VIDEO_ID = '22222222-2222-4222-8222-222222222222';
const PUBLIC_ID = 'abcDEF12345';
const UPLOAD_ID = 'upload-123';
const STORAGE_KEY = `videos/${PUBLIC_ID}/original`;
const ONE_MIB = 1024 * 1024;

interface RepositoryMock {
  findOne: jest.Mock;
  create: jest.Mock;
  save: jest.Mock;
}

interface StorageMock {
  createMultipartUpload: jest.Mock;
  getPartUploadUrl: jest.Mock;
  completeMultipartUpload: jest.Mock;
  abortMultipartUpload: jest.Mock;
  headObject: jest.Mock;
}

function buildVideo(overrides: Partial<Video> = {}): Video {
  return {
    id: VIDEO_ID,
    public_id: PUBLIC_ID,
    owner_id: CHANNEL_ID,
    status: VideoStatus.UPLOADING,
    storage_key: STORAGE_KEY,
    upload_id: UPLOAD_ID,
    declared_size_bytes: 3 * UPLOAD_PART_SIZE_BYTES,
    duration_seconds: null,
    metadata: null,
    thumbnail_key: null,
    failure_reason: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  } as Video;
}

describe('VideosService (upload flow)', () => {
  let service: VideosService;
  let repository: RepositoryMock;
  let storage: StorageMock;
  let queue: { add: jest.Mock };

  beforeEach(async () => {
    repository = {
      findOne: jest.fn(),
      create: jest.fn((data: Partial<Video>) => data),
      save: jest.fn((data: Partial<Video>) => Promise.resolve(data)),
    };
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue(UPLOAD_ID),
      getPartUploadUrl: jest.fn((_key: string, _id: string, part: number) =>
        Promise.resolve(`https://public.test/part/${part}`),
      ),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      headObject: jest.fn(),
    };
    queue = { add: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: StorageService, useValue: storage },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  describe('initUpload', () => {
    it('rejects a declared size above 10GB with UPLOAD_SIZE_EXCEEDED and creates nothing', async () => {
      const tooBig = MAX_UPLOAD_SIZE_BYTES + 1;

      await expect(
        service.initUpload(CHANNEL_ID, {
          sizeBytes: tooBig,
          contentType: 'video/mp4',
        }),
      ).rejects.toMatchObject({ errorCode: 'UPLOAD_SIZE_EXCEEDED' });

      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
      expect(repository.save).not.toHaveBeenCalled();
    });

    it('saves a draft in the uploading state and opens the multipart upload', async () => {
      const result = await service.initUpload(CHANNEL_ID, {
        sizeBytes: 3 * UPLOAD_PART_SIZE_BYTES + ONE_MIB,
        contentType: 'video/mp4',
      });

      expect(storage.createMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/.+\/original$/),
        'video/mp4',
      );
      expect(repository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          owner_id: CHANNEL_ID,
          status: VideoStatus.UPLOADING,
          upload_id: UPLOAD_ID,
          declared_size_bytes: 3 * UPLOAD_PART_SIZE_BYTES + ONE_MIB,
        }),
      );
      const { publicId, ...rest } = result;
      expect(publicId).toHaveLength(11);
      expect(rest).toEqual({
        status: VideoStatus.UPLOADING,
        partSizeBytes: UPLOAD_PART_SIZE_BYTES,
        partCount: 4,
      });
    });

    it('stores the sanitized original file name, or null when none is sent', async () => {
      await service.initUpload(CHANNEL_ID, {
        sizeBytes: ONE_MIB,
        contentType: 'video/mp4',
        fileName: 'C:\\Users\\me\\holiday "2026".mp4',
      });
      await service.initUpload(CHANNEL_ID, {
        sizeBytes: ONE_MIB,
        contentType: 'video/mp4',
      });

      expect(repository.save).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ original_filename: 'holiday 2026.mp4' }),
      );
      expect(repository.save).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ original_filename: null }),
      );
    });

    it('aborts the multipart upload and rethrows when saving the draft fails', async () => {
      const dbError = new Error('insert failed');
      repository.save.mockRejectedValueOnce(dbError);

      await expect(
        service.initUpload(CHANNEL_ID, {
          sizeBytes: 10,
          contentType: 'video/mp4',
        }),
      ).rejects.toBe(dbError);

      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/.+\/original$/),
        UPLOAD_ID,
      );
    });
  });

  describe('getPartUrls', () => {
    it('throws VIDEO_NOT_FOUND when the video does not belong to the channel', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.getPartUrls(CHANNEL_ID, PUBLIC_ID, [1]),
      ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_FOUND' });
      expect(repository.findOne).toHaveBeenCalledWith({
        where: { public_id: PUBLIC_ID, owner_id: CHANNEL_ID },
      });
    });

    it('throws INVALID_VIDEO_STATE when the video is no longer uploading', async () => {
      repository.findOne.mockResolvedValue(
        buildVideo({ status: VideoStatus.UPLOADED }),
      );

      await expect(
        service.getPartUrls(CHANNEL_ID, PUBLIC_ID, [1]),
      ).rejects.toMatchObject({ errorCode: 'INVALID_VIDEO_STATE' });
      expect(storage.getPartUploadUrl).not.toHaveBeenCalled();
    });

    it('throws INVALID_PART_NUMBER for a part outside 1..partCount', async () => {
      repository.findOne.mockResolvedValue(buildVideo());

      await expect(
        service.getPartUrls(CHANNEL_ID, PUBLIC_ID, [1, 4]),
      ).rejects.toMatchObject({ errorCode: 'INVALID_PART_NUMBER' });
      expect(storage.getPartUploadUrl).not.toHaveBeenCalled();
    });

    it('returns one presigned URL per requested part', async () => {
      repository.findOne.mockResolvedValue(buildVideo());

      const result = await service.getPartUrls(CHANNEL_ID, PUBLIC_ID, [1, 3]);

      expect(storage.getPartUploadUrl).toHaveBeenCalledWith(
        STORAGE_KEY,
        UPLOAD_ID,
        1,
      );
      expect(result).toEqual({
        parts: [
          { partNumber: 1, url: 'https://public.test/part/1' },
          { partNumber: 3, url: 'https://public.test/part/3' },
        ],
      });
    });
  });

  describe('completeUpload', () => {
    const parts = [{ partNumber: 1, etag: '"etag-1"' }];

    it('throws INVALID_VIDEO_STATE without calling storage when the video is not uploading', async () => {
      repository.findOne.mockResolvedValue(
        buildVideo({ status: VideoStatus.FAILED }),
      );

      await expect(
        service.completeUpload(CHANNEL_ID, PUBLIC_ID, parts),
      ).rejects.toMatchObject({ errorCode: 'INVALID_VIDEO_STATE' });
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
    });

    it('marks the video failed and throws UPLOAD_SIZE_MISMATCH when the stored size differs', async () => {
      const video = buildVideo({ declared_size_bytes: 1000 });
      repository.findOne.mockResolvedValue(video);
      storage.headObject.mockResolvedValue({ contentLength: 999 });

      await expect(
        service.completeUpload(CHANNEL_ID, PUBLIC_ID, parts),
      ).rejects.toMatchObject({ errorCode: 'UPLOAD_SIZE_MISMATCH' });

      expect(repository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: VideoStatus.FAILED,
          failure_reason: 'UPLOAD_SIZE_MISMATCH',
        }),
      );
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('marks the video uploaded and enqueues video.process with its id', async () => {
      const video = buildVideo({ declared_size_bytes: 1000 });
      repository.findOne.mockResolvedValue(video);
      storage.headObject.mockResolvedValue({ contentLength: 1000 });

      const result = await service.completeUpload(CHANNEL_ID, PUBLIC_ID, parts);

      expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
        STORAGE_KEY,
        UPLOAD_ID,
        parts,
      );
      expect(repository.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: VideoStatus.UPLOADED }),
      );
      expect(queue.add).toHaveBeenCalledWith(
        VIDEO_PROCESS_JOB_NAME,
        { videoId: VIDEO_ID },
        { jobId: `video-process-${VIDEO_ID}` },
      );
      expect(result).toEqual({
        publicId: PUBLIC_ID,
        status: VideoStatus.UPLOADED,
      });
    });
  });
});
