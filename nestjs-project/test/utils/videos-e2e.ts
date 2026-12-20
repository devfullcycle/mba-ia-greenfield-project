import { randomUUID } from 'crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import * as argon2 from 'argon2';
import type { PgBoss } from 'pg-boss';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, Not, IsNull } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { Channel } from '../../src/channels/entities/channel.entity';
import { PG_BOSS, QUEUE_NAMES } from '../../src/queue/queue.constants';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import { MultipartUploadNotFoundError } from '../../src/storage/storage.errors';
import { StorageService } from '../../src/storage/storage.service';
import { cleanAllTables } from '../../src/test/create-test-data-source';
import { User } from '../../src/users/entities/user.entity';
import { Video } from '../../src/videos/entities/video.entity';
import { bodyOf } from './http-body';

export { bodyOf, type ErrorBody } from './http-body';

export interface VideosE2eContext {
  app: INestApplication<App>;
  dataSource: DataSource;
  storage: StorageService;
  boss: PgBoss;
  throttlerStorage: ThrottlerStorageService;
}

export interface SeededUser {
  userId: string;
  channelId: string;
  accessToken: string;
}

const PASSWORD = 'password123';

/** Boots AppModule with the same global pipe and filters as main.ts. */
export async function createVideosE2eApp(): Promise<VideosE2eContext> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();

  return {
    app,
    dataSource: moduleFixture.get(DataSource),
    storage: moduleFixture.get(StorageService),
    boss: moduleFixture.get<PgBoss>(PG_BOSS),
    throttlerStorage:
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage),
  };
}

/** Creates a confirmed user with a channel and logs in through POST /auth/login. */
export async function seedConfirmedUser(
  ctx: VideosE2eContext,
): Promise<SeededUser> {
  const email = `owner_${randomUUID()}@example.com`;
  const user = await ctx.dataSource.getRepository(User).save({
    email,
    password: await argon2.hash(PASSWORD),
    is_confirmed: true,
  });
  const channel = await ctx.dataSource.getRepository(Channel).save({
    name: 'Owner',
    nickname: `owner_${randomUUID().slice(0, 8)}`,
    user_id: user.id,
  });

  const res = await request(ctx.app.getHttpServer())
    .post('/auth/login')
    .send({ email, password: PASSWORD })
    .expect(200);

  return {
    userId: user.id,
    channelId: channel.id,
    accessToken: bodyOf<{ access_token: string }>(res).access_token,
  };
}

/**
 * Aborts the multipart uploads still open for draft videos, removes objects
 * and video-processing jobs created by the test, then wipes the tables.
 */
export async function resetVideosE2eState(
  ctx: VideosE2eContext,
): Promise<void> {
  const openDrafts = await ctx.dataSource
    .getRepository(Video)
    .find({ where: { upload_id: Not(IsNull()) } });
  for (const video of openDrafts) {
    try {
      await ctx.storage.abortMultipartUpload(
        video.storage_key,
        video.upload_id!,
      );
    } catch (error) {
      // Completed by a finalize that failed afterwards (413, enqueue error).
      if (!(error instanceof MultipartUploadNotFoundError)) throw error;
    }
  }
  const videos = await ctx.dataSource.getRepository(Video).find();
  for (const video of videos) {
    await ctx.storage.deleteObject(video.storage_key);
    if (video.thumbnail_key) {
      await ctx.storage.deleteObject(video.thumbnail_key);
    }
  }
  await ctx.boss.deleteAllJobs(QUEUE_NAMES.VIDEO_PROCESSING);
  await cleanAllTables(ctx.dataSource);
  ctx.throttlerStorage.storage.clear();
}
