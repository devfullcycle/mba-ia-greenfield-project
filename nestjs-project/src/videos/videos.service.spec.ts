import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { QueueService } from '../queue/queue.service';
import { MultipartUploadNotFoundError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import type { CreateUploadDto } from './dto/create-upload.dto';
import { Video } from './entities/video.entity';
import {
  MAX_UPLOAD_SIZE_BYTES,
  PUBLIC_ID_MAX_ATTEMPTS,
  UPLOAD_PART_SIZE_BYTES,
  VideoProcessingStatus,
} from './videos.constants';
import {
  FileTooLargeException,
  PartNumberOutOfRangeException,
  UnsupportedFormatException,
  UploadIncompleteException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoNotUploadingException,
} from './videos.exceptions';
import { VideosService } from './videos.service';

const USER_ID = 'user-1';
const CHANNEL_ID = 'channel-1';
const UPLOAD_ID = 'upload-1';

const uniqueViolation = (column: string): QueryFailedError =>
  new QueryFailedError('INSERT INTO "videos"', [], {
    code: '23505',
    detail: `Key (${column})=(x) already exists.`,
  } as unknown as Error);

describe('VideosService', () => {
  let service: VideosService;
  let videoRepository: { insert: jest.Mock; createQueryBuilder: jest.Mock };

  /** The draft passed to the `call`-th videoRepository.insert. */
  const insertedDraft = (call: number): Video =>
    (videoRepository.insert.mock.calls[call] as [Video])[0];
  let queryBuilder: Record<string, jest.Mock>;
  let channelsService: { findByUserIdOrFail: jest.Mock };
  let storageService: {
    createMultipartUpload: jest.Mock;
    abortMultipartUpload: jest.Mock;
    signUploadPartUrl: jest.Mock;
    signGetObjectUrl: jest.Mock;
    listParts: jest.Mock;
    completeMultipartUpload: jest.Mock;
    headObject: jest.Mock;
    deleteObject: jest.Mock;
  };
  let queueService: { sendInTransaction: jest.Mock };
  let queryRunner: {
    connect: jest.Mock;
    startTransaction: jest.Mock;
    commitTransaction: jest.Mock;
    rollbackTransaction: jest.Mock;
    release: jest.Mock;
    manager: { update: jest.Mock };
  };

  const validDto = (overrides: Partial<CreateUploadDto> = {}) => ({
    filename: 'clip.mp4',
    content_type: 'video/mp4',
    size_bytes: 52428800,
    ...overrides,
  });

  beforeEach(async () => {
    queryBuilder = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(null),
    };
    videoRepository = {
      insert: jest.fn().mockResolvedValue(undefined),
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
    };
    channelsService = {
      findByUserIdOrFail: jest.fn().mockResolvedValue({ id: CHANNEL_ID }),
    };
    storageService = {
      createMultipartUpload: jest.fn().mockResolvedValue(UPLOAD_ID),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      signUploadPartUrl: jest
        .fn()
        .mockImplementation((_key: string, _uploadId: string, part: number) =>
          Promise.resolve(`https://storage.test/part-${part}`),
        ),
      signGetObjectUrl: jest.fn().mockResolvedValue('https://storage.test/get'),
      listParts: jest.fn(),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      headObject: jest.fn(),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };
    queueService = { sendInTransaction: jest.fn().mockResolvedValue('job-1') };
    queryRunner = {
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      manager: { update: jest.fn().mockResolvedValue({ affected: 1 }) },
    };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storageService },
        { provide: QueueService, useValue: queueService },
        {
          provide: DataSource,
          useValue: { createQueryRunner: jest.fn(() => queryRunner) },
        },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  describe('initUpload', () => {
    it('should create the draft in the caller channel and return the part plan', async () => {
      const result = await service.initUpload(USER_ID, validDto());

      expect(result).toEqual({
        public_id: expect.stringMatching(/^[A-Za-z0-9_-]{11}$/) as string,
        processing_status: VideoProcessingStatus.UPLOADING,
        part_size_bytes: UPLOAD_PART_SIZE_BYTES,
        part_count: 4,
      });
      const draft = insertedDraft(0);
      expect(draft).toMatchObject({
        channel_id: CHANNEL_ID,
        public_id: result.public_id,
        upload_id: UPLOAD_ID,
        storage_key: `videos/${draft.id}/original`,
        original_filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: 52428800,
      });
      expect(storageService.createMultipartUpload).toHaveBeenCalledWith(
        draft.storage_key,
        'video/mp4',
      );
    });

    it('should round part_count up when the size is not a multiple of the part size', async () => {
      const result = await service.initUpload(
        USER_ID,
        validDto({ size_bytes: UPLOAD_PART_SIZE_BYTES * 2 + 1 }),
      );

      expect(result.part_count).toBe(3);
    });

    it.each([
      ['clip.webm', 'video/webm'],
      ['CLIP.MP4', 'video/mp4'],
    ])('should accept %s declared as %s', async (filename, contentType) => {
      await expect(
        service.initUpload(
          USER_ID,
          validDto({ filename, content_type: contentType }),
        ),
      ).resolves.toBeDefined();
    });

    it.each([
      ['clip.mov', 'video/quicktime'],
      ['clip.mov', 'video/mp4'],
      ['clip.webm', 'video/mp4'],
      ['clip', 'video/mp4'],
    ])(
      'should reject %s declared as %s with UnsupportedFormatException',
      async (filename, contentType) => {
        await expect(
          service.initUpload(
            USER_ID,
            validDto({ filename, content_type: contentType }),
          ),
        ).rejects.toBeInstanceOf(UnsupportedFormatException);
        expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
      },
    );

    it('should accept exactly 10 GiB and reject one byte more', async () => {
      await expect(
        service.initUpload(
          USER_ID,
          validDto({ size_bytes: MAX_UPLOAD_SIZE_BYTES }),
        ),
      ).resolves.toBeDefined();

      await expect(
        service.initUpload(
          USER_ID,
          validDto({ size_bytes: MAX_UPLOAD_SIZE_BYTES + 1 }),
        ),
      ).rejects.toBeInstanceOf(FileTooLargeException);
    });

    it('should retry with a new public_id when the insert collides on public_id', async () => {
      videoRepository.insert
        .mockRejectedValueOnce(uniqueViolation('public_id'))
        .mockResolvedValueOnce(undefined);

      const result = await service.initUpload(USER_ID, validDto());

      expect(videoRepository.insert).toHaveBeenCalledTimes(2);
      const first = insertedDraft(0);
      const second = insertedDraft(1);
      expect(second.public_id).not.toBe(first.public_id);
      expect(result.public_id).toBe(second.public_id);
    });

    it('should give up after the maximum attempts and abort the multipart upload', async () => {
      videoRepository.insert.mockRejectedValue(uniqueViolation('public_id'));

      await expect(
        service.initUpload(USER_ID, validDto()),
      ).rejects.toBeInstanceOf(QueryFailedError);

      expect(videoRepository.insert).toHaveBeenCalledTimes(
        PUBLIC_ID_MAX_ATTEMPTS,
      );
      const draft = insertedDraft(0);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        draft.storage_key,
        UPLOAD_ID,
      );
    });

    it('should not retry other insert errors and should abort the multipart upload', async () => {
      videoRepository.insert.mockRejectedValue(uniqueViolation('storage_key'));

      await expect(
        service.initUpload(USER_ID, validDto()),
      ).rejects.toBeInstanceOf(QueryFailedError);

      expect(videoRepository.insert).toHaveBeenCalledTimes(1);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledTimes(1);
    });
  });

  describe('findOwnedOrFail', () => {
    it('should reject a malformed public_id without querying', async () => {
      await expect(
        service.findOwnedOrFail(USER_ID, 'not-a-valid-id!'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(videoRepository.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('should reject a video that is missing or owned by someone else', async () => {
      await expect(
        service.findOwnedOrFail(USER_ID, 'AAAAAAAAAAA'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        'channel.user_id = :userId',
        { userId: USER_ID },
      );
    });
  });

  describe('signParts', () => {
    const uploadingVideo = (
      overrides: Partial<Video> = {},
    ): Partial<Video> => ({
      id: 'video-1',
      public_id: 'AAAAAAAAAAA',
      storage_key: 'videos/video-1/original',
      upload_id: UPLOAD_ID,
      size_bytes: 52428800, // 4 parts
      processing_status: VideoProcessingStatus.UPLOADING,
      ...overrides,
    });

    it('should sign one URL per requested part, valid for one hour', async () => {
      queryBuilder.getOne.mockResolvedValue(uploadingVideo());
      const before = Date.now();

      const result = await service.signParts(USER_ID, 'AAAAAAAAAAA', {
        part_numbers: [1, 4],
      });

      expect(result.parts.map((p) => p.part_number)).toEqual([1, 4]);
      expect(result.parts[1].url).toBe('https://storage.test/part-4');
      expect(storageService.signUploadPartUrl).toHaveBeenCalledWith(
        'videos/video-1/original',
        UPLOAD_ID,
        4,
        3600,
      );
      const expiresAt = Date.parse(result.parts[0].expires_at);
      expect(expiresAt).toBeGreaterThanOrEqual(before + 3600 * 1000);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + 3600 * 1000);
    });

    it('should reject a part number above part_count', async () => {
      queryBuilder.getOne.mockResolvedValue(uploadingVideo());

      await expect(
        service.signParts(USER_ID, 'AAAAAAAAAAA', { part_numbers: [5] }),
      ).rejects.toBeInstanceOf(PartNumberOutOfRangeException);
      expect(storageService.signUploadPartUrl).not.toHaveBeenCalled();
    });

    it('should reject a video that is no longer uploading', async () => {
      queryBuilder.getOne.mockResolvedValue(
        uploadingVideo({
          processing_status: VideoProcessingStatus.PROCESSING,
          upload_id: null,
        }),
      );

      await expect(
        service.signParts(USER_ID, 'AAAAAAAAAAA', { part_numbers: [1] }),
      ).rejects.toBeInstanceOf(VideoNotUploadingException);
    });
  });

  describe('completeUpload', () => {
    const PUBLIC_ID = 'AAAAAAAAAAA';
    const SIZE = 20971520; // 2 parts: 16 MiB + 4 MiB
    const KEY = 'videos/video-1/original';
    const parts = [
      { partNumber: 1, etag: '"e1"', size: 16777216 },
      { partNumber: 2, etag: '"e2"', size: 4194304 },
    ];

    beforeEach(() => {
      queryBuilder.getOne.mockResolvedValue({
        id: 'video-1',
        public_id: PUBLIC_ID,
        storage_key: KEY,
        upload_id: UPLOAD_ID,
        size_bytes: SIZE,
        processing_status: VideoProcessingStatus.UPLOADING,
      });
      storageService.listParts.mockResolvedValue(parts);
      storageService.headObject.mockResolvedValue({
        contentLength: SIZE,
        contentType: 'video/mp4',
      });
    });

    it('should complete the upload, move the video to processing and enqueue the job in one transaction', async () => {
      const result = await service.completeUpload(USER_ID, PUBLIC_ID);

      expect(result).toEqual({
        public_id: PUBLIC_ID,
        processing_status: VideoProcessingStatus.PROCESSING,
      });
      expect(storageService.completeMultipartUpload).toHaveBeenCalledWith(
        KEY,
        UPLOAD_ID,
        parts,
      );
      expect(queryRunner.manager.update).toHaveBeenCalledWith(
        Video,
        { id: 'video-1', processing_status: VideoProcessingStatus.UPLOADING },
        {
          processing_status: VideoProcessingStatus.PROCESSING,
          upload_id: null,
        },
      );
      expect(queueService.sendInTransaction).toHaveBeenCalledWith(
        'video-processing',
        { video_id: 'video-1' },
        queryRunner,
      );
      expect(queryRunner.commitTransaction).toHaveBeenCalled();
      expect(queryRunner.rollbackTransaction).not.toHaveBeenCalled();
      expect(queryRunner.release).toHaveBeenCalled();
    });

    it('should reject a video that is not uploading', async () => {
      queryBuilder.getOne.mockResolvedValue({
        processing_status: VideoProcessingStatus.PROCESSING,
        upload_id: null,
      });

      await expect(
        service.completeUpload(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotUploadingException);
      expect(storageService.listParts).not.toHaveBeenCalled();
    });

    it('should reject when a part is missing, without completing the upload', async () => {
      storageService.listParts.mockResolvedValue([parts[0]]);

      await expect(
        service.completeUpload(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(UploadIncompleteException);
      expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
      expect(queryRunner.startTransaction).not.toHaveBeenCalled();
    });

    it('should delete the object and reject when its size differs from the declared size', async () => {
      storageService.headObject.mockResolvedValue({
        contentLength: SIZE - 1,
        contentType: 'video/mp4',
      });

      await expect(
        service.completeUpload(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(FileTooLargeException);
      expect(storageService.deleteObject).toHaveBeenCalledWith(KEY);
      expect(queryRunner.startTransaction).not.toHaveBeenCalled();
    });

    it('should roll back the status change when the enqueue fails', async () => {
      queueService.sendInTransaction.mockRejectedValue(new Error('queue down'));

      await expect(service.completeUpload(USER_ID, PUBLIC_ID)).rejects.toThrow(
        'queue down',
      );
      expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(queryRunner.commitTransaction).not.toHaveBeenCalled();
      expect(queryRunner.release).toHaveBeenCalled();
    });

    it('should reject without enqueuing when a concurrent finalize already moved the video', async () => {
      queryRunner.manager.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.completeUpload(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotUploadingException);
      expect(queueService.sendInTransaction).not.toHaveBeenCalled();
      expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
    });

    it('should accept an upload already completed by a previous attempt when the object has the declared size', async () => {
      storageService.listParts.mockRejectedValue(
        new MultipartUploadNotFoundError(KEY, UPLOAD_ID),
      );

      await expect(
        service.completeUpload(USER_ID, PUBLIC_ID),
      ).resolves.toMatchObject({
        processing_status: VideoProcessingStatus.PROCESSING,
      });
      expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
      expect(queueService.sendInTransaction).toHaveBeenCalled();
    });

    it('should reject a missing upload whose object is absent', async () => {
      storageService.listParts.mockRejectedValue(
        new MultipartUploadNotFoundError(KEY, UPLOAD_ID),
      );
      storageService.headObject.mockResolvedValue(null);

      await expect(
        service.completeUpload(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(UploadIncompleteException);
    });
  });

  describe('read endpoints', () => {
    const PUBLIC_ID = 'AAAAAAAAAAA';
    const baseVideo = (overrides: Partial<Video> = {}): Partial<Video> => ({
      id: 'video-1',
      public_id: PUBLIC_ID,
      original_filename: 'My Clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 52428800,
      storage_key: 'videos/video-1/original',
      processing_status: VideoProcessingStatus.READY,
      failure_reason: null,
      duration_seconds: 12.5,
      width: 1920,
      height: 1080,
      video_codec: 'h264',
      audio_codec: 'aac',
      container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
      thumbnail_key: 'videos/video-1/thumbnail.jpg',
      created_at: new Date('2026-12-11T10:00:00Z'),
      processed_at: new Date('2026-12-11T10:01:00Z'),
      ...overrides,
    });

    describe('getVideo', () => {
      it('should return null metadata and no thumbnail_url for a video still uploading', async () => {
        queryBuilder.getOne.mockResolvedValue(
          baseVideo({
            processing_status: VideoProcessingStatus.UPLOADING,
            duration_seconds: null,
            width: null,
            height: null,
            video_codec: null,
            audio_codec: null,
            container_format: null,
            thumbnail_key: null,
            processed_at: null,
          }),
        );

        const result = await service.getVideo(USER_ID, PUBLIC_ID);

        expect(result).toMatchObject({
          public_id: PUBLIC_ID,
          processing_status: VideoProcessingStatus.UPLOADING,
          duration_seconds: null,
          thumbnail_url: null,
          processed_at: null,
        });
        expect(storageService.signGetObjectUrl).not.toHaveBeenCalled();
      });

      it('should sign a one-hour client URL for an existing thumbnail', async () => {
        queryBuilder.getOne.mockResolvedValue(baseVideo());

        const result = await service.getVideo(USER_ID, PUBLIC_ID);

        expect(result.thumbnail_url).toBe('https://storage.test/get');
        expect(storageService.signGetObjectUrl).toHaveBeenCalledWith(
          'videos/video-1/thumbnail.jpg',
          { audience: 'client', expiresInSeconds: 3600 },
        );
      });
    });

    describe('getPlaybackUrl', () => {
      it('should sign a two-hour client URL with the video content type', async () => {
        queryBuilder.getOne.mockResolvedValue(baseVideo());
        const before = Date.now();

        const result = await service.getPlaybackUrl(USER_ID, PUBLIC_ID);

        expect(result.url).toBe('https://storage.test/get');
        expect(storageService.signGetObjectUrl).toHaveBeenCalledWith(
          'videos/video-1/original',
          {
            audience: 'client',
            expiresInSeconds: 7200,
            responseContentType: 'video/mp4',
          },
        );
        expect(Date.parse(result.expires_at)).toBeGreaterThanOrEqual(
          before + 7200 * 1000,
        );
      });

      it.each([
        VideoProcessingStatus.UPLOADING,
        VideoProcessingStatus.PROCESSING,
        VideoProcessingStatus.FAILED,
      ])('should reject a video in %s', async (status) => {
        queryBuilder.getOne.mockResolvedValue(
          baseVideo({ processing_status: status }),
        );

        await expect(
          service.getPlaybackUrl(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(VideoNotReadyException);
      });
    });

    describe('getDownloadUrl', () => {
      it('should sign a 15-minute client URL that downloads under the original filename', async () => {
        queryBuilder.getOne.mockResolvedValue(baseVideo());

        await service.getDownloadUrl(USER_ID, PUBLIC_ID);

        expect(storageService.signGetObjectUrl).toHaveBeenCalledWith(
          'videos/video-1/original',
          {
            audience: 'client',
            expiresInSeconds: 900,
            responseContentDisposition: expect.stringMatching(
              /^attachment; filename="My Clip\.mp4"/,
            ) as string,
          },
        );
      });

      it('should reject a video that is not ready', async () => {
        queryBuilder.getOne.mockResolvedValue(
          baseVideo({ processing_status: VideoProcessingStatus.PROCESSING }),
        );

        await expect(
          service.getDownloadUrl(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(VideoNotReadyException);
      });
    });
  });
});
