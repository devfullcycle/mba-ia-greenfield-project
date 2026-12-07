import {
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import { VideosService } from './videos.service';
import { fake } from '../test/fake';

const PLAYBACK_TTL_SECONDS = 900;

function setup(video: Record<string, unknown> | null = {}) {
  const videoRepository = {
    findOne: jest.fn().mockResolvedValue(
      video && {
        id: 'video-id',
        processing_status: 'ready',
        original_filename: 'aula.mp4',
        ...video,
      },
    ),
  };
  const storage = { presignGet: jest.fn().mockResolvedValue('http://signed') };
  const config = { playbackUrlExpirationSeconds: PLAYBACK_TTL_SECONDS };
  const service = new VideosService(
    fake(videoRepository),
    fake(),
    fake(storage),
    fake(config),
    fake(),
    fake(),
  );
  return { service, storage };
}

describe('VideosService.getDownloadUrl', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('passes the original filename to the storage as download name', async () => {
    const { service, storage } = setup({ original_filename: 'minha aula.mp4' });

    const result = await service.getDownloadUrl('dQw4w9WgXcQ', 'user');

    expect(storage.presignGet).toHaveBeenCalledWith('videos/video-id/source', {
      downloadFilename: 'minha aula.mp4',
    });
    expect(result.url).toBe('http://signed');
  });

  it('sets expires_at from the playback TTL', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-06T20:00:00.000Z'));
    const { service } = setup();

    const result = await service.getDownloadUrl('dQw4w9WgXcQ', 'user');

    expect(result.expires_at).toBe('2026-12-06T20:15:00.000Z');
  });

  it.each(['pending_upload', 'uploaded', 'processing', 'failed'])(
    'rejects a video in %s without signing',
    async (status) => {
      const { service, storage } = setup({ processing_status: status });

      await expect(
        service.getDownloadUrl('dQw4w9WgXcQ', 'user'),
      ).rejects.toBeInstanceOf(VideoNotReadyException);
      expect(storage.presignGet).not.toHaveBeenCalled();
    },
  );

  it('hides a video owned by another user', async () => {
    const { service } = setup(null);

    await expect(
      service.getDownloadUrl('dQw4w9WgXcQ', 'other'),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
  });
});
