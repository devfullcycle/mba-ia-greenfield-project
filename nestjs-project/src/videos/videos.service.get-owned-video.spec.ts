import { VideoNotFoundException } from '../common/exceptions/domain.exception';
import { VideosService } from './videos.service';
import { fake } from '../test/fake';

function setup(video: Record<string, unknown> | null = {}) {
  const videoRepository = {
    findOne: jest.fn().mockResolvedValue(
      video && {
        id: 'video-id',
        public_id: 'dQw4w9WgXcQ',
        title: 'aula',
        processing_status: 'pending_upload',
        publication_status: 'draft',
        size_bytes: '1073741824',
        duration_seconds: null,
        width: null,
        height: null,
        video_codec: null,
        audio_codec: null,
        bitrate: null,
        container: null,
        thumbnail_key: null,
        failure_reason: null,
        created_at: new Date('2026-12-06T19:41:25.000Z'),
        ...video,
      },
    ),
  };
  const storage = { presignGet: jest.fn().mockResolvedValue('http://signed') };
  const service = new VideosService(
    fake(videoRepository),
    fake(),
    fake(storage),
    fake(),
    fake(),
    fake(),
  );
  return { service, storage };
}

describe('VideosService.getOwnedVideo', () => {
  it('returns thumbnail_url null and no signing when there is no thumbnail_key', async () => {
    const { service, storage } = setup();

    const result = await service.getOwnedVideo('dQw4w9WgXcQ', 'user');

    expect(result.thumbnail_url).toBeNull();
    expect(storage.presignGet).not.toHaveBeenCalled();
    expect(result.created_at).toBe('2026-12-06T19:41:25.000Z');
  });

  it('presigns the thumbnail when thumbnail_key exists', async () => {
    const { service, storage } = setup({
      thumbnail_key: 'videos/video-id/thumbnail.jpg',
    });

    const result = await service.getOwnedVideo('dQw4w9WgXcQ', 'user');

    expect(storage.presignGet).toHaveBeenCalledWith(
      'videos/video-id/thumbnail.jpg',
    );
    expect(result.thumbnail_url).toBe('http://signed');
  });

  it('converts driver strings (bigint/numeric) into numbers', async () => {
    const { service } = setup({
      size_bytes: '10737418240',
      duration_seconds: '3.021',
      bitrate: '812345',
    });

    const result = await service.getOwnedVideo('dQw4w9WgXcQ', 'user');

    expect(result.size_bytes).toBe(10737418240);
    expect(result.duration_seconds).toBe(3.021);
    expect(result.bitrate).toBe(812345);
  });

  it('keeps null metadata as null (not 0)', async () => {
    const { service } = setup();

    const result = await service.getOwnedVideo('dQw4w9WgXcQ', 'user');

    expect(result.duration_seconds).toBeNull();
    expect(result.bitrate).toBeNull();
  });

  it('hides a video owned by another user', async () => {
    const { service } = setup(null);

    await expect(
      service.getOwnedVideo('dQw4w9WgXcQ', 'other'),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
  });
});
