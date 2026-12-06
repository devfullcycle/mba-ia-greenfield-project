import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { ProcessingStatus, PublicationStatus } from '../videos.constants';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'video_owner@example.com', password: 'hashed' });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Owner',
      nickname: 'owner',
      user_id: user.id,
    });
  });

  function newVideo(overrides: Partial<Video> = {}): Video {
    return videoRepository.create({
      public_id: 'abcDEF12345',
      channel_id: channel.id,
      title: 'Aula',
      original_filename: 'aula.mp4',
      content_type: 'video/mp4',
      size_bytes: '1048576',
      ...overrides,
    });
  }

  it('applies default statuses when only required fields are set', async () => {
    const saved = await videoRepository.save(newVideo());

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.processing_status).toBe(ProcessingStatus.PENDING_UPLOAD);
    expect(found.publication_status).toBe(PublicationStatus.DRAFT);
    expect(found.duration_seconds).toBeNull();
    expect(found.upload_id).toBeNull();
  });

  it('enforces a unique public_id', async () => {
    await videoRepository.save(newVideo());

    await expect(videoRepository.save(newVideo())).rejects.toMatchObject({
      driverError: { code: '23505' },
    });
  });

  it('enforces the channel foreign key', async () => {
    await expect(
      videoRepository.save(
        newVideo({ channel_id: '00000000-0000-0000-0000-000000000000' }),
      ),
    ).rejects.toMatchObject({ driverError: { code: '23503' } });
  });
});
