import { randomUUID } from 'crypto';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { generatePublicId } from '../public-id.util';
import { VideoProcessingStatus } from '../videos.constants';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

const PG_UNIQUE_VIOLATION = '23505';
const PG_FOREIGN_KEY_VIOLATION = '23503';
const PG_INVALID_TEXT_REPRESENTATION = '22P02';

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    // The schema comes from the migrations (the suite's shared DB is migrated),
    // so this also checks that the entity matches the migrated table.
    dataSource = createTestDataSource(ALL_ENTITIES, { synchronize: false });
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `video_owner_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Owner',
      nickname: `owner_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
  });

  const buildVideo = (overrides: Partial<Video> = {}): Partial<Video> => {
    const id = randomUUID();
    return {
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 52428800,
      storage_key: `videos/${id}/original`,
      ...overrides,
    };
  };

  const expectPgError = async (
    promise: Promise<unknown>,
    code: string,
  ): Promise<void> => {
    const error = await promise.then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(QueryFailedError);
    expect((error as QueryFailedError & { code: string }).code).toBe(code);
  };

  it('should default processing_status to uploading and map numeric columns to numbers', async () => {
    const saved = await videoRepository.save(buildVideo());

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.processing_status).toBe(VideoProcessingStatus.UPLOADING);
    expect(found.size_bytes).toBe(52428800);
    expect(found.failure_reason).toBeNull();
    expect(found.upload_id).toBeNull();
  });

  it('should reject two videos with the same public_id', async () => {
    const publicId = generatePublicId();
    await videoRepository.insert(buildVideo({ public_id: publicId }));

    await expectPgError(
      videoRepository.insert(buildVideo({ public_id: publicId })),
      PG_UNIQUE_VIOLATION,
    );
  });

  it('should reject two videos with the same storage_key', async () => {
    const first = buildVideo();
    await videoRepository.insert(first);

    await expectPgError(
      videoRepository.insert(buildVideo({ storage_key: first.storage_key })),
      PG_UNIQUE_VIOLATION,
    );
  });

  it('should reject a video whose channel does not exist', async () => {
    await expectPgError(
      videoRepository.insert(buildVideo({ channel_id: randomUUID() })),
      PG_FOREIGN_KEY_VIOLATION,
    );
  });

  it('should reject a processing_status outside the enum', async () => {
    const video = buildVideo();

    await expectPgError(
      dataSource.query(
        `INSERT INTO videos (id, public_id, channel_id, original_filename, content_type, size_bytes, storage_key, processing_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'published')`,
        [
          video.id,
          video.public_id,
          video.channel_id,
          video.original_filename,
          video.content_type,
          video.size_bytes,
          video.storage_key,
        ],
      ),
      PG_INVALID_TEXT_REPRESENTATION,
    );
  });
});
