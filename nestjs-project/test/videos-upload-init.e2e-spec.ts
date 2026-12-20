import request from 'supertest';
import type { UploadInitResponseDto } from '../src/videos/dto/upload-init-response.dto';
import { Video } from '../src/videos/entities/video.entity';
import {
  bodyOf,
  createVideosE2eApp,
  type ErrorBody,
  resetVideosE2eState,
  seedConfirmedUser,
  type SeededUser,
  type VideosE2eContext,
} from './utils/videos-e2e';

const VALID_BODY = {
  filename: 'clip.mp4',
  content_type: 'video/mp4',
  size_bytes: 52428800,
};

describe('videos-upload-init', () => {
  let ctx: VideosE2eContext;
  let owner: SeededUser;

  const postUpload = (
    body: object,
    token: string | null = owner.accessToken,
  ) => {
    const req = request(ctx.app.getHttpServer()).post('/videos/uploads');
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  };

  const countVideos = (): Promise<number> =>
    ctx.dataSource.getRepository(Video).count();

  beforeAll(async () => {
    ctx = await createVideosE2eApp();
  });

  afterAll(async () => {
    await resetVideosE2eState(ctx);
    await ctx.app.close();
  });

  beforeEach(async () => {
    await resetVideosE2eState(ctx);
    owner = await seedConfirmedUser(ctx);
  });

  // 1. POST /videos/uploads

  test('creates-draft-and-returns-multipart-plan', async () => {
    const res = await postUpload(VALID_BODY).expect(201);

    expect(bodyOf<UploadInitResponseDto>(res).public_id).toMatch(
      /^[A-Za-z0-9_-]{11}$/,
    );
    expect(bodyOf<UploadInitResponseDto>(res).processing_status).toBe(
      'uploading',
    );
    expect(bodyOf<UploadInitResponseDto>(res).part_size_bytes).toBe(16777216);
    expect(bodyOf<UploadInitResponseDto>(res).part_count).toBe(4);
  });

  test('persists-draft-row-with-upload-id', async () => {
    const res = await postUpload(VALID_BODY).expect(201);

    const videos = await ctx.dataSource
      .getRepository(Video)
      .findBy({ public_id: bodyOf<UploadInitResponseDto>(res).public_id });
    expect(videos).toHaveLength(1);
    const [video] = videos;
    expect(video.processing_status).toBe('uploading');
    expect(video.upload_id).not.toBeNull();
    expect(video.storage_key).toBe(`videos/${video.id}/original`);
    expect(video.channel_id).toBe(owner.channelId);
  });

  test('rejects-file-larger-than-10gb', async () => {
    const res = await postUpload({
      ...VALID_BODY,
      size_bytes: 10737418241,
    }).expect(413);

    expect(bodyOf<ErrorBody>(res).error).toBe('FILE_TOO_LARGE');
    expect(await countVideos()).toBe(0);
  });

  test('rejects-content-type-outside-allowlist', async () => {
    const res = await postUpload({
      ...VALID_BODY,
      filename: 'clip.mov',
      content_type: 'video/quicktime',
    }).expect(415);

    expect(bodyOf<ErrorBody>(res).error).toBe('UNSUPPORTED_FORMAT');
    expect(await countVideos()).toBe(0);
  });

  test('rejects-extension-not-matching-content-type', async () => {
    const res = await postUpload({
      ...VALID_BODY,
      filename: 'clip.mov',
    }).expect(415);

    expect(bodyOf<ErrorBody>(res).error).toBe('UNSUPPORTED_FORMAT');
  });

  test('rejects-unknown-body-field', async () => {
    const res = await postUpload({ ...VALID_BODY, title: 'x' }).expect(400);

    expect(bodyOf<ErrorBody>(res).error).toBe('VALIDATION_ERROR');
  });

  test('requires-authentication', async () => {
    await postUpload(VALID_BODY, null).expect(401);

    expect(await countVideos()).toBe(0);
  });
});
