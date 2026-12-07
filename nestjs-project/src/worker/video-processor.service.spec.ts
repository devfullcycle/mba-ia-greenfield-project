import {
  MediaToolError,
  UnsupportedMediaError,
} from './media/media-tools.errors';
import { VideoProcessorService } from './video-processor.service';
import { fake } from '../test/fake';

const metadata = {
  durationSeconds: 20,
  width: 320,
  height: 240,
  videoCodec: 'h264',
  audioCodec: null,
  bitrate: 1000,
  container: 'mp4' as const,
};

function setup(status = 'uploaded') {
  const videoRepository = {
    findOneBy: jest
      .fn()
      .mockResolvedValue({ id: 'vid', processing_status: status }),
    update: jest
      .fn<Promise<void>, [unknown, Record<string, unknown>]>()
      .mockResolvedValue(undefined),
  };
  const storage = {
    presignGet: jest.fn().mockResolvedValue('http://storage/source'),
    putObject: jest.fn().mockResolvedValue(undefined),
  };
  const media = {
    probe: jest.fn().mockResolvedValue(metadata),
    extractFrame: jest.fn().mockResolvedValue(Buffer.from([0xff, 0xd8])),
    withLocalCopy: jest.fn(),
  };
  const service = new VideoProcessorService(
    fake(videoRepository),
    fake(storage),
    fake(media),
  );
  return { service, videoRepository, storage, media };
}

const lastUpdate = (repo: {
  update: jest.Mock<Promise<void>, [unknown, Record<string, unknown>]>;
}) => repo.update.mock.calls.at(-1)![1];

describe('VideoProcessorService.process', () => {
  it('skips a video that is already ready', async () => {
    const { service, videoRepository, media } = setup('ready');

    await service.process('vid', { isLastAttempt: false });

    expect(videoRepository.update).not.toHaveBeenCalled();
    expect(media.probe).not.toHaveBeenCalled();
  });

  it('drops the job when the video does not exist', async () => {
    const { service, videoRepository } = setup();
    videoRepository.findOneBy.mockResolvedValue(null);

    await expect(
      service.process('vid', { isLastAttempt: false }),
    ).resolves.toBeUndefined();
    expect(videoRepository.update).not.toHaveBeenCalled();
  });

  it('marks processing, extracts the frame at ~10% and stores metadata as ready', async () => {
    const { service, videoRepository, storage, media } = setup();

    await service.process('vid', { isLastAttempt: false });

    expect(videoRepository.update.mock.calls[0][1]).toMatchObject({
      processing_status: 'processing',
    });
    expect(media.extractFrame).toHaveBeenCalledWith('http://storage/source', 2);
    expect(storage.putObject).toHaveBeenCalledWith(
      'videos/vid/thumbnail.jpg',
      expect.any(Buffer),
      'image/jpeg',
    );
    expect(lastUpdate(videoRepository)).toEqual({
      duration_seconds: '20',
      width: 320,
      height: 240,
      video_codec: 'h264',
      audio_codec: null,
      bitrate: '1000',
      container: 'mp4',
      thumbnail_key: 'videos/vid/thumbnail.jpg',
      processing_status: 'ready',
    });
  });

  it('marks failed with a reason and does not rethrow on unsupported media', async () => {
    const { service, videoRepository, storage, media } = setup();
    media.probe.mockRejectedValue(new UnsupportedMediaError('avi'));

    await expect(
      service.process('vid', { isLastAttempt: false }),
    ).resolves.toBeUndefined();

    expect(lastUpdate(videoRepository)).toEqual({
      processing_status: 'failed',
      failure_reason: expect.stringContaining('avi') as string,
    });
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('rethrows a transient error without failing the video before the last attempt', async () => {
    const { service, videoRepository, storage } = setup();
    storage.presignGet.mockRejectedValue(new Error('storage down'));

    await expect(
      service.process('vid', { isLastAttempt: false }),
    ).rejects.toThrow('storage down');

    expect(lastUpdate(videoRepository)).toMatchObject({
      processing_status: 'processing',
    });
  });

  it('marks failed and rethrows on the last attempt', async () => {
    const { service, videoRepository, storage } = setup();
    storage.presignGet.mockRejectedValue(new Error('storage down'));

    await expect(
      service.process('vid', { isLastAttempt: true }),
    ).rejects.toThrow('storage down');

    expect(lastUpdate(videoRepository)).toEqual({
      processing_status: 'failed',
      failure_reason: 'Processing failed: storage down',
    });
  });

  it('falls back to a local copy when the tools cannot read the URL', async () => {
    const { service, media, videoRepository } = setup();
    media.probe.mockRejectedValueOnce(
      new MediaToolError('ffprobe', 1, 'http 403'),
    );
    media.withLocalCopy.mockImplementation(
      (_url: string, fn: (path: string) => unknown) => fn('/tmp/video/source'),
    );

    await service.process('vid', { isLastAttempt: false });

    expect(media.withLocalCopy).toHaveBeenCalledWith(
      'http://storage/source',
      expect.any(Function),
    );
    expect(media.probe).toHaveBeenLastCalledWith('/tmp/video/source');
    expect(lastUpdate(videoRepository)).toMatchObject({
      processing_status: 'ready',
    });
  });
});
