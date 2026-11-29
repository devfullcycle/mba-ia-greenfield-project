import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { PLAYBACK_URL_EXPIRES_IN_SECONDS } from './videos.constants';
import { VideosService } from './videos.service';

const CHANNEL_ID = '11111111-1111-4111-8111-111111111111';
const PUBLIC_ID = 'abcDEF12345';
const STORAGE_KEY = `videos/${PUBLIC_ID}/original`;
const THUMBNAIL_KEY = `videos/${PUBLIC_ID}/thumbnail.jpg`;

function buildVideo(overrides: Partial<Video> = {}): Video {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    public_id: PUBLIC_ID,
    owner_id: CHANNEL_ID,
    status: VideoStatus.READY,
    storage_key: STORAGE_KEY,
    upload_id: null,
    declared_size_bytes: 1024,
    duration_seconds: 12.5,
    metadata: { streams: [] },
    thumbnail_key: THUMBNAIL_KEY,
    failure_reason: null,
    original_filename: null,
    ...overrides,
  } as Video;
}

describe('VideosService (playback)', () => {
  let service: VideosService;
  let repository: { findOne: jest.Mock };
  let storage: { getObjectUrl: jest.Mock };

  beforeEach(async () => {
    repository = { findOne: jest.fn() };
    storage = {
      getObjectUrl: jest.fn((key: string) =>
        Promise.resolve(`https://public.test/${key}`),
      ),
    };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: StorageService, useValue: storage },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: {} },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  describe('getVideo', () => {
    it('returns the state with a presigned thumbnail URL', async () => {
      repository.findOne.mockResolvedValue(buildVideo());

      const view = await service.getVideo(CHANNEL_ID, PUBLIC_ID);

      expect(view).toEqual({
        publicId: PUBLIC_ID,
        status: VideoStatus.READY,
        durationSeconds: 12.5,
        metadata: { streams: [] },
        thumbnailUrl: `https://public.test/${THUMBNAIL_KEY}`,
      });
      expect(repository.findOne).toHaveBeenCalledWith({
        where: { public_id: PUBLIC_ID, owner_id: CHANNEL_ID },
      });
    });

    it('returns null fields and no thumbnail URL while the video is processing', async () => {
      repository.findOne.mockResolvedValue(
        buildVideo({
          status: VideoStatus.PROCESSING,
          duration_seconds: null,
          metadata: null,
          thumbnail_key: null,
        }),
      );

      const view = await service.getVideo(CHANNEL_ID, PUBLIC_ID);

      expect(view.durationSeconds).toBeNull();
      expect(view.metadata).toBeNull();
      expect(view.thumbnailUrl).toBeNull();
      expect(storage.getObjectUrl).not.toHaveBeenCalled();
    });

    it('throws VIDEO_NOT_FOUND for a missing or foreign video', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.getVideo(CHANNEL_ID, PUBLIC_ID),
      ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_FOUND' });
    });
  });

  describe('getStreamUrl', () => {
    it('returns the presigned URL of the original and its lifetime', async () => {
      repository.findOne.mockResolvedValue(buildVideo());

      const result = await service.getStreamUrl(CHANNEL_ID, PUBLIC_ID);

      expect(result).toEqual({
        url: `https://public.test/${STORAGE_KEY}`,
        expiresInSeconds: PLAYBACK_URL_EXPIRES_IN_SECONDS,
      });
      expect(storage.getObjectUrl).toHaveBeenCalledWith(STORAGE_KEY, {
        expiresIn: PLAYBACK_URL_EXPIRES_IN_SECONDS,
      });
    });

    it.each([
      VideoStatus.UPLOADING,
      VideoStatus.UPLOADED,
      VideoStatus.PROCESSING,
      VideoStatus.FAILED,
    ])('throws VIDEO_NOT_READY when the video is %s', async (status) => {
      repository.findOne.mockResolvedValue(buildVideo({ status }));

      await expect(
        service.getStreamUrl(CHANNEL_ID, PUBLIC_ID),
      ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_READY' });
      expect(storage.getObjectUrl).not.toHaveBeenCalled();
    });

    it('throws VIDEO_NOT_FOUND for a missing or foreign video', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.getStreamUrl(CHANNEL_ID, PUBLIC_ID),
      ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_FOUND' });
    });
  });

  describe('getDownloadUrl', () => {
    it('names the file after the public id when no original name was sent', async () => {
      repository.findOne.mockResolvedValue(buildVideo());

      const result = await service.getDownloadUrl(CHANNEL_ID, PUBLIC_ID);

      expect(result.expiresInSeconds).toBe(PLAYBACK_URL_EXPIRES_IN_SECONDS);
      expect(storage.getObjectUrl).toHaveBeenCalledWith(STORAGE_KEY, {
        expiresIn: PLAYBACK_URL_EXPIRES_IN_SECONDS,
        responseContentDisposition: `attachment; filename="${PUBLIC_ID}"; filename*=UTF-8''${PUBLIC_ID}`,
      });
    });

    it('names the file {name}-{publicId}.{extension} from the original file name', async () => {
      repository.findOne.mockResolvedValue(
        buildVideo({ original_filename: 'holiday.MP4' }),
      );

      await service.getDownloadUrl(CHANNEL_ID, PUBLIC_ID);

      expect(storage.getObjectUrl).toHaveBeenCalledWith(STORAGE_KEY, {
        expiresIn: PLAYBACK_URL_EXPIRES_IN_SECONDS,
        responseContentDisposition: `attachment; filename="holiday-${PUBLIC_ID}.mp4"; filename*=UTF-8''holiday-${PUBLIC_ID}.mp4`,
      });
    });

    it('throws VIDEO_NOT_READY when the video is not ready', async () => {
      repository.findOne.mockResolvedValue(
        buildVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.getDownloadUrl(CHANNEL_ID, PUBLIC_ID),
      ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_READY' });
    });

    it('throws VIDEO_NOT_FOUND for a missing or foreign video', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.getDownloadUrl(CHANNEL_ID, PUBLIC_ID),
      ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_FOUND' });
    });
  });
});
