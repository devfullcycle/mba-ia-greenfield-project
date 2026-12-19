import {
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import { Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideosService } from './videos.service';

const config = {
  uploadPartSizeBytes: 104857600,
  uploadUrlExpirationSeconds: 21600,
  playbackUrlExpirationSeconds: 3600,
  processingAttempts: 3,
};
const app = { port: 3000, nodeEnv: 'test', url: 'http://localhost:3000' };

function makeVideo(status: VideoStatus, overrides: Partial<Video> = {}): Video {
  return Object.assign(new Video(), {
    id: 'video-1',
    slug: 'abcdefghijk',
    title: 'Clip',
    status,
    original_filename: 'clip.mp4',
    content_type: 'video/mp4',
    size_bytes: 1000,
    storage_key: 'videos/video-1/original.mp4',
    upload_id: null,
    thumbnail_key:
      status === VideoStatus.READY ? 'videos/video-1/thumbnail.jpg' : null,
    duration_seconds: null,
    metadata: null,
    processing_error: null,
    processed_at: null,
    created_at: new Date(),
    channel: Object.assign(new Channel(), {
      id: 'channel-1',
      nickname: 'owner',
      name: 'owner',
      user_id: 'owner-1',
    }),
    ...overrides,
  });
}

describe('VideosService', () => {
  let repo: { findOne: jest.Mock };
  let storage: { presignPublicGet: jest.Mock };
  let service: VideosService;

  beforeEach(() => {
    repo = { findOne: jest.fn() };
    storage = {
      presignPublicGet: jest.fn().mockResolvedValue('https://storage/signed'),
    };
    service = new VideosService(
      repo as unknown as Repository<Video>,
      storage as unknown as StorageService,
      config,
      app,
    );
  });

  describe('findForViewer — access matrix', () => {
    it('returns a ready video to anonymous viewers with its unique URL', async () => {
      repo.findOne.mockResolvedValue(makeVideo(VideoStatus.READY));

      const result = await service.findForViewer('abcdefghijk');

      expect(result.url).toBe('http://localhost:3000/videos/abcdefghijk');
      expect(result.thumbnail_url).toBe('/videos/abcdefghijk/thumbnail');
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.FAILED])(
      'hides a %s video from anonymous viewers and other users',
      async (status) => {
        repo.findOne.mockResolvedValue(makeVideo(status));

        await expect(
          service.findForViewer('abcdefghijk'),
        ).rejects.toBeInstanceOf(VideoNotFoundException);
        await expect(
          service.findForViewer('abcdefghijk', 'someone-else'),
        ).rejects.toBeInstanceOf(VideoNotFoundException);
      },
    );

    it('shows a non-ready video to its owner', async () => {
      repo.findOne.mockResolvedValue(makeVideo(VideoStatus.PROCESSING));

      const result = await service.findForViewer('abcdefghijk', 'owner-1');

      expect(result.status).toBe(VideoStatus.PROCESSING);
      expect(result.thumbnail_url).toBeNull();
    });

    it('throws VideoNotFoundException for an unknown slug', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.findForViewer('missing0000')).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
    });
  });

  describe('getMediaUrl', () => {
    it('signs the stream with the video content type', async () => {
      repo.findOne.mockResolvedValue(makeVideo(VideoStatus.READY));

      await service.getMediaUrl('abcdefghijk', 'stream');

      expect(storage.presignPublicGet).toHaveBeenCalledWith(
        'videos/video-1/original.mp4',
        { expiresIn: 3600, contentType: 'video/mp4' },
      );
    });

    it('signs the download as an attachment with the original file name', async () => {
      repo.findOne.mockResolvedValue(makeVideo(VideoStatus.READY));

      await service.getMediaUrl('abcdefghijk', 'download');

      expect(storage.presignPublicGet).toHaveBeenCalledWith(
        'videos/video-1/original.mp4',
        expect.objectContaining({ downloadFileName: 'clip.mp4' }),
      );
    });

    it('signs the thumbnail as a JPEG', async () => {
      repo.findOne.mockResolvedValue(makeVideo(VideoStatus.READY));

      await service.getMediaUrl('abcdefghijk', 'thumbnail');

      expect(storage.presignPublicGet).toHaveBeenCalledWith(
        'videos/video-1/thumbnail.jpg',
        { expiresIn: 3600, contentType: 'image/jpeg' },
      );
    });

    it('tells the owner a non-ready video is not ready yet', async () => {
      repo.findOne.mockResolvedValue(makeVideo(VideoStatus.PROCESSING));

      await expect(
        service.getMediaUrl('abcdefghijk', 'stream', 'owner-1'),
      ).rejects.toBeInstanceOf(VideoNotReadyException);
      expect(storage.presignPublicGet).not.toHaveBeenCalled();
    });

    it('answers 404 to anonymous viewers of a non-ready video', async () => {
      repo.findOne.mockResolvedValue(makeVideo(VideoStatus.DRAFT));

      await expect(
        service.getMediaUrl('abcdefghijk', 'download'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });
});
