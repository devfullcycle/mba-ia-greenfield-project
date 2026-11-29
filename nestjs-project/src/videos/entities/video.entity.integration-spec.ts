import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { CreateAuthTokens1777579850478 } from '../../database/migrations/1777579850478-CreateAuthTokens';
import { CreateUsersAndChannels1775687773260 } from '../../database/migrations/1775687773260-CreateUsersAndChannels';
import { CreateVideosTable1795916413313 } from '../../database/migrations/1795916413313-CreateVideosTable';
import { AddOriginalFilenameToVideos1795974334647 } from '../../database/migrations/1795974334647-AddOriginalFilenameToVideos';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { VideoStatus } from '../video-status.enum';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, Video];
const TEN_GIGABYTES = 10 * 1024 * 1024 * 1024;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;
  let channelCounter = 0;

  beforeAll(async () => {
    // Schema comes from the migrations, not from synchronize: the acceptance
    // criteria are about the migration, and synchronize would race with it on
    // the shared dev database.
    dataSource = createTestDataSource(ALL_ENTITIES, {
      synchronize: false,
      migrations: [
        CreateUsersAndChannels1775687773260,
        CreateAuthTokens1777579850478,
        CreateVideosTable1795916413313,
        AddOriginalFilenameToVideos1795974334647,
      ],
    });
    await dataSource.initialize();
    await dataSource.runMigrations();

    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
  });

  async function createChannel(): Promise<Channel> {
    channelCounter += 1;
    const user = await userRepository.save(
      userRepository.create({
        email: `video_owner_${channelCounter}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `Video Owner ${channelCounter}`,
        nickname: `vowner${channelCounter}`,
        user_id: user.id,
      }),
    );
  }

  function buildVideo(owner: Channel, overrides: Partial<Video> = {}): Video {
    return videoRepository.create({
      public_id: `pub${Math.random().toString(36).slice(2, 10)}`,
      owner_id: owner.id,
      status: VideoStatus.UPLOADING,
      storage_key: 'videos/original.mp4',
      declared_size_bytes: 1024,
      ...overrides,
    });
  }

  it('should enforce a unique public_id', async () => {
    const owner = await createChannel();
    await videoRepository.save(buildVideo(owner, { public_id: 'dupe1234' }));

    const duplicate = videoRepository.save(
      buildVideo(owner, { public_id: 'dupe1234' }),
    );

    await expect(duplicate).rejects.toBeInstanceOf(QueryFailedError);
  });

  it('should reject a video without status (not null, no default)', async () => {
    const owner = await createChannel();
    const video = buildVideo(owner);
    // Simulate a missing status: the column must not accept null.
    video.status = null as unknown as VideoStatus;

    await expect(videoRepository.save(video)).rejects.toBeInstanceOf(
      QueryFailedError,
    );
  });

  it('should reject a video without public_id (not null)', async () => {
    const owner = await createChannel();
    const video = buildVideo(owner);
    video.public_id = null as unknown as string;

    await expect(videoRepository.save(video)).rejects.toBeInstanceOf(
      QueryFailedError,
    );
  });

  it('should apply defaults for id, timestamps and nullable lifecycle fields', async () => {
    const owner = await createChannel();

    const saved = await videoRepository.save(buildVideo(owner));
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(found.created_at).toBeInstanceOf(Date);
    expect(found.updated_at).toBeInstanceOf(Date);
    expect(found.upload_id).toBeNull();
    expect(found.duration_seconds).toBeNull();
    expect(found.metadata).toBeNull();
    expect(found.thumbnail_key).toBeNull();
    expect(found.failure_reason).toBeNull();
  });

  it('should round-trip declared_size_bytes above 2^31 as a number', async () => {
    const owner = await createChannel();

    const saved = await videoRepository.save(
      buildVideo(owner, { declared_size_bytes: TEN_GIGABYTES }),
    );
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.declared_size_bytes).toBe(TEN_GIGABYTES);
  });

  it('should reject a video whose owner channel does not exist', async () => {
    const owner = await createChannel();
    const video = buildVideo(owner, {
      owner_id: '00000000-0000-4000-8000-000000000000',
    });

    await expect(videoRepository.save(video)).rejects.toBeInstanceOf(
      QueryFailedError,
    );
  });

  it('should create the (status, created_at) index', async () => {
    const rows: { indexname: string }[] = await dataSource.query(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'videos' AND indexname = 'IDX_videos_status_created_at'`,
    );

    expect(rows).toHaveLength(1);
  });
});
