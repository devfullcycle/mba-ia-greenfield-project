import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';

const MiB = 1024 * 1024;

/**
 * Queue prefix used by tests so jobs never reach the `video-worker` container,
 * which consumes the default `streamtube` prefix on the same Redis.
 */
export const TEST_QUEUE_PREFIX = 'streamtube-test';

/** Smallest legal S3 part size keeps multipart tests fast. */
export const TEST_PART_SIZE = 5 * MiB;

export const testVideoConfig = {
  uploadPartSizeBytes: TEST_PART_SIZE,
  uploadUrlExpirationSeconds: 600,
  playbackUrlExpirationSeconds: 600,
  processingAttempts: 2,
};

export const testAppConfig = {
  port: 3000,
  nodeEnv: 'test',
  url: 'http://localhost:3000',
};

let counter = 0;

export async function createUserWithChannel(
  dataSource: DataSource,
): Promise<{ user: User; channel: Channel }> {
  const n = `${Date.now()}_${++counter}`;
  const user = await dataSource.getRepository(User).save({
    email: `video_user_${n}@example.com`,
    password: 'hashed',
    is_confirmed: true,
  });
  const channel = await dataSource.getRepository(Channel).save({
    name: `user_${n}`,
    nickname: `user_${n}`.slice(0, 50),
    user_id: user.id,
  });
  return { user, channel };
}

export async function insertVideo(
  dataSource: DataSource,
  channel: Channel,
  overrides: Partial<Video> = {},
): Promise<Video> {
  const id = randomUUID();
  const repo = dataSource.getRepository(Video);
  return repo.save(
    repo.create({
      id,
      channel_id: channel.id,
      slug: randomUUID().replace(/-/g, '').slice(0, 11),
      title: 'Test video',
      original_filename: 'test.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      storage_key: `videos/${id}/original.mp4`,
      upload_id: null,
      status: VideoStatus.DRAFT,
      ...overrides,
    }),
  );
}
