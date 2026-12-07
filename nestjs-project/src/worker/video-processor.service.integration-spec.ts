import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { UnsupportedMediaError } from './media/media-tools.errors';
import { VideoProcessorService } from './video-processor.service';
import { fake } from '../test/fake';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessorService (integration)', () => {
  let dataSource: DataSource;
  let service: VideoProcessorService;
  const storage = {
    presignGet: jest.fn().mockResolvedValue('http://storage/source'),
    putObject: jest.fn().mockResolvedValue(undefined),
  };
  const media = {
    probe: jest.fn(),
    extractFrame: jest.fn(),
    withLocalCopy: jest.fn(),
  };

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    service = new VideoProcessorService(
      dataSource.getRepository(Video),
      fake(storage),
      fake(media),
    );
  });

  afterAll(() => dataSource.destroy());

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    jest.clearAllMocks();
    media.probe.mockResolvedValue({
      durationSeconds: 3.021,
      width: 320,
      height: 240,
      videoCodec: 'h264',
      audioCodec: null,
      bitrate: 812345,
      container: 'mp4',
    });
    media.extractFrame.mockResolvedValue(Buffer.from([0xff, 0xd8]));
  });

  async function createVideo(): Promise<string> {
    const user = await dataSource.getRepository(User).save(
      dataSource.getRepository(User).create({
        email: `processor_${Date.now()}@example.com`,
        password: 'hashed',
      }),
    );
    const channel = await new ChannelsService(dataSource).createChannel(
      user.id,
      user.email,
    );
    const video = await dataSource.getRepository(Video).save(
      dataSource.getRepository(Video).create({
        channel_id: channel.id,
        public_id: 'abcdefghijk',
        title: 'aula',
        original_filename: 'aula.mp4',
        content_type: 'video/mp4',
        size_bytes: '1024',
        processing_status: 'uploaded',
      } as Partial<Video>),
    );
    return video.id;
  }

  const load = (id: string) =>
    dataSource.getRepository(Video).findOneByOrFail({ id });

  it('persists metadata, thumbnail key and ready status', async () => {
    const id = await createVideo();

    await service.process(id, { isLastAttempt: false });

    const video = await load(id);
    expect(video.processing_status).toBe('ready');
    expect(Number(video.duration_seconds)).toBeCloseTo(3.021, 3);
    expect(video.width).toBe(320);
    expect(video.height).toBe(240);
    expect(video.video_codec).toBe('h264');
    expect(video.audio_codec).toBeNull();
    expect(video.bitrate).toBe('812345');
    expect(video.container).toBe('mp4');
    expect(video.thumbnail_key).toBe(`videos/${id}/thumbnail.jpg`);
  });

  it('does not repeat effects when the video is reprocessed', async () => {
    const id = await createVideo();
    await service.process(id, { isLastAttempt: false });
    media.probe.mockClear();
    storage.putObject.mockClear();
    const before = await load(id);

    await service.process(id, { isLastAttempt: false });

    expect(media.probe).not.toHaveBeenCalled();
    expect(storage.putObject).not.toHaveBeenCalled();
    const after = await load(id);
    expect(after.updated_at).toEqual(before.updated_at);
  });

  it('persists failed with a reason for unsupported media', async () => {
    const id = await createVideo();
    media.probe.mockRejectedValue(new UnsupportedMediaError('avi'));

    await service.process(id, { isLastAttempt: false });

    const video = await load(id);
    expect(video.processing_status).toBe('failed');
    expect(video.failure_reason).toContain('avi');
    expect(video.thumbnail_key).toBeNull();
  });

  it('recovers from a transient failure on retry and clears failure state', async () => {
    const id = await createVideo();
    media.probe.mockRejectedValueOnce(new Error('network'));

    await expect(service.process(id, { isLastAttempt: false })).rejects.toThrow(
      'network',
    );
    expect((await load(id)).processing_status).toBe('processing');

    await service.process(id, { isLastAttempt: false });

    const video = await load(id);
    expect(video.processing_status).toBe('ready');
    expect(video.failure_reason).toBeNull();
  });
});
