import { randomBytes } from 'crypto';
import request from 'supertest';
import type { SignedUrlResponseDto } from '../src/videos/dto/signed-url-response.dto';
import type { UploadInitResponseDto } from '../src/videos/dto/upload-init-response.dto';
import type { VideoResponseDto } from '../src/videos/dto/video-response.dto';
import { Video } from '../src/videos/entities/video.entity';
import {
  VideoProcessingStatus,
  videoStorageKeys,
} from '../src/videos/videos.constants';
import {
  bodyOf,
  createVideosE2eApp,
  type ErrorBody,
  resetVideosE2eState,
  seedConfirmedUser,
  type SeededUser,
  type VideosE2eContext,
} from './utils/videos-e2e';

const MINUTE_MS = 60 * 1000;
const VIDEO_SIZE = 8192;
// JPEG start-of-image marker followed by filler bytes; the storage only needs
// the bytes and the stored content type.
const THUMBNAIL_BYTES = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  randomBytes(256),
]);

describe('videos-read', () => {
  let ctx: VideosE2eContext;
  let owner: SeededUser;
  let other: SeededUser;

  const api = () => request(ctx.app.getHttpServer());

  const get = (path: string, token: string | null) => {
    const req = api().get(path);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req;
  };

  const createDraft = async (filename = 'clip.mp4'): Promise<string> => {
    const res = await api()
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ filename, content_type: 'video/mp4', size_bytes: 52428800 })
      .expect(201);
    return bodyOf<UploadInitResponseDto>(res).public_id;
  };

  /**
   * "ready video": the worker does not run in this suite, so the test stores
   * the original and the thumbnail and marks the row ready itself.
   */
  const createReadyVideo = async (): Promise<string> => {
    const publicId = await createDraft('My Clip.mp4');
    const repo = ctx.dataSource.getRepository(Video);
    const draft = await repo.findOneByOrFail({ public_id: publicId });
    await ctx.storage.abortMultipartUpload(draft.storage_key, draft.upload_id!);
    await ctx.storage.putObject(
      draft.storage_key,
      randomBytes(VIDEO_SIZE),
      'video/mp4',
    );
    const thumbnailKey = videoStorageKeys.thumbnail(draft.id);
    await ctx.storage.putObject(thumbnailKey, THUMBNAIL_BYTES, 'image/jpeg');
    await repo.update(
      { id: draft.id },
      {
        processing_status: VideoProcessingStatus.READY,
        upload_id: null,
        size_bytes: VIDEO_SIZE,
        thumbnail_key: thumbnailKey,
        duration_seconds: 12.5,
        width: 1280,
        height: 720,
        video_codec: 'h264',
        audio_codec: 'aac',
        container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
        processed_at: new Date(),
      },
    );
    return publicId;
  };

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
    other = await seedConfirmedUser(ctx);
  });

  // 1. GET /videos/:public_id

  test('returns-uploading-video-with-null-metadata', async () => {
    const publicId = await createDraft();

    const res = await get(`/videos/${publicId}`, owner.accessToken).expect(200);

    expect(res.body).toMatchObject({
      public_id: publicId,
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 52428800,
      processing_status: 'uploading',
      created_at: expect.any(String) as string,
    });
    for (const field of [
      'failure_reason',
      'duration_seconds',
      'width',
      'height',
      'video_codec',
      'audio_codec',
      'container_format',
      'thumbnail_url',
      'processed_at',
    ]) {
      expect(bodyOf<Record<string, unknown>>(res)[field]).toBeNull();
    }
  });

  test('ready-video-exposes-reachable-thumbnail', async () => {
    const publicId = await createReadyVideo();

    const res = await get(`/videos/${publicId}`, owner.accessToken).expect(200);

    expect(res.body).toMatchObject({
      processing_status: 'ready',
      duration_seconds: 12.5,
      width: 1280,
      height: 720,
      video_codec: 'h264',
      audio_codec: 'aac',
      processed_at: expect.any(String) as string,
    });
    const { thumbnail_url: thumbnailUrl } = bodyOf<VideoResponseDto>(res);
    expect(thumbnailUrl).toEqual(expect.any(String));
    const thumbnail = await fetch(thumbnailUrl!);
    const bytes = Buffer.from(await thumbnail.arrayBuffer());
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');
    expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });

  // 2. GET /videos/:public_id/playback

  test('returns-playback-url-that-serves-range', async () => {
    const publicId = await createReadyVideo();
    const requestedAt = Date.now();

    const res = await get(
      `/videos/${publicId}/playback`,
      owner.accessToken,
    ).expect(200);

    expect(res.body).toEqual({
      url: expect.any(String) as string,
      expires_at: expect.any(String) as string,
    });
    const expiresIn =
      Date.parse(bodyOf<SignedUrlResponseDto>(res).expires_at) - requestedAt;
    expect(expiresIn).toBeGreaterThanOrEqual(115 * MINUTE_MS);
    expect(expiresIn).toBeLessThanOrEqual(125 * MINUTE_MS);

    const media = await fetch(bodyOf<SignedUrlResponseDto>(res).url, {
      headers: { Range: 'bytes=0-1023' },
    });
    await media.arrayBuffer();
    expect(media.status).toBe(206);
    expect(media.headers.get('content-range')).toMatch(/^bytes 0-1023\//);
    expect(media.headers.get('content-type')).toBe('video/mp4');
  });

  test('rejects-playback-of-video-not-ready', async () => {
    const publicId = await createDraft();

    const res = await get(
      `/videos/${publicId}/playback`,
      owner.accessToken,
    ).expect(409);

    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_READY');
  });

  // 3. GET /videos/:public_id/download

  test('returns-download-url-with-attachment-disposition', async () => {
    const publicId = await createReadyVideo();
    const requestedAt = Date.now();

    const res = await get(
      `/videos/${publicId}/download`,
      owner.accessToken,
    ).expect(200);

    const expiresIn =
      Date.parse(bodyOf<SignedUrlResponseDto>(res).expires_at) - requestedAt;
    expect(expiresIn).toBeGreaterThanOrEqual(10 * MINUTE_MS);
    expect(expiresIn).toBeLessThanOrEqual(20 * MINUTE_MS);

    const file = await fetch(bodyOf<SignedUrlResponseDto>(res).url);
    await file.arrayBuffer();
    expect(file.status).toBe(200);
    const disposition = file.headers.get('content-disposition') ?? '';
    expect(disposition.startsWith('attachment')).toBe(true);
    expect(disposition).toContain('My Clip.mp4');
  });

  test('rejects-download-of-video-not-ready', async () => {
    const publicId = await createDraft();

    const res = await get(
      `/videos/${publicId}/download`,
      owner.accessToken,
    ).expect(409);

    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_READY');
  });

  // 4. Access control (all three endpoints)

  test('hides-video-of-another-user', async () => {
    const publicId = await createReadyVideo();

    for (const path of [
      `/videos/${publicId}`,
      `/videos/${publicId}/playback`,
      `/videos/${publicId}/download`,
    ]) {
      const res = await get(path, other.accessToken).expect(404);
      expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_FOUND');
    }
  });

  test('requires-authentication', async () => {
    const publicId = await createReadyVideo();

    for (const path of [
      `/videos/${publicId}`,
      `/videos/${publicId}/playback`,
      `/videos/${publicId}/download`,
    ]) {
      await get(path, null).expect(401);
    }
  });
});
