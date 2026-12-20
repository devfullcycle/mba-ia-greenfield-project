import { randomBytes } from 'crypto';
import request from 'supertest';
import type { SignPartsResponseDto } from '../src/videos/dto/sign-parts-response.dto';
import type { UploadInitResponseDto } from '../src/videos/dto/upload-init-response.dto';
import { Video } from '../src/videos/entities/video.entity';
import { VideoProcessingStatus } from '../src/videos/videos.constants';
import {
  bodyOf,
  createVideosE2eApp,
  type ErrorBody,
  resetVideosE2eState,
  seedConfirmedUser,
  type SeededUser,
  type VideosE2eContext,
} from './utils/videos-e2e';

const PART_SIZE = 16777216;
const MINUTE_MS = 60 * 1000;

describe('videos-upload-parts', () => {
  let ctx: VideosE2eContext;
  let owner: SeededUser;
  let other: SeededUser;
  let publicId: string;

  const postParts = (id: string, body: object, token: string) =>
    request(ctx.app.getHttpServer())
      .post(`/videos/${id}/upload/parts`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const findVideo = (): Promise<Video> =>
    ctx.dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: publicId });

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
    const res = await request(ctx.app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: 52428800,
      })
      .expect(201);
    publicId = bodyOf<UploadInitResponseDto>(res).public_id;
  });

  // 1. POST /videos/:public_id/upload/parts

  test('returns-signed-urls-for-requested-parts', async () => {
    const requestedAt = Date.now();

    const res = await postParts(
      publicId,
      { part_numbers: [1, 2] },
      owner.accessToken,
    ).expect(200);

    expect(bodyOf<SignPartsResponseDto>(res).parts).toHaveLength(2);
    for (const part of bodyOf<SignPartsResponseDto>(res).parts) {
      expect(part).toEqual({
        part_number: expect.any(Number) as number,
        url: expect.any(String) as string,
        expires_at: expect.any(String) as string,
      });
      const expiresIn = Date.parse(part.expires_at) - requestedAt;
      expect(expiresIn).toBeGreaterThanOrEqual(55 * MINUTE_MS);
      expect(expiresIn).toBeLessThanOrEqual(65 * MINUTE_MS);
    }
    expect(
      bodyOf<SignPartsResponseDto>(res).parts.map(
        (p: { part_number: number }) => p.part_number,
      ),
    ).toEqual([1, 2]);
  });

  test('signed-url-accepts-part-upload', async () => {
    const res = await postParts(
      publicId,
      { part_numbers: [1] },
      owner.accessToken,
    ).expect(200);

    const upload = await fetch(bodyOf<SignPartsResponseDto>(res).parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(randomBytes(PART_SIZE)),
    });
    expect(upload.status).toBe(200);
    expect(upload.headers.get('etag')).toEqual(expect.any(String));

    const video = await findVideo();
    const parts = await ctx.storage.listParts(
      video.storage_key,
      video.upload_id!,
    );
    expect(parts.map((part) => part.partNumber)).toContain(1);
  });

  test('rejects-part-number-above-part-count', async () => {
    const res = await postParts(
      publicId,
      { part_numbers: [5] },
      owner.accessToken,
    ).expect(400);

    expect(bodyOf<ErrorBody>(res).error).toBe('VALIDATION_ERROR');
  });

  test('rejects-more-than-100-part-numbers', async () => {
    const partNumbers = Array.from({ length: 101 }, (_, i) => i + 1);

    const res = await postParts(
      publicId,
      { part_numbers: partNumbers },
      owner.accessToken,
    ).expect(400);

    expect(bodyOf<ErrorBody>(res).error).toBe('VALIDATION_ERROR');
  });

  test('hides-video-of-another-user', async () => {
    const res = await postParts(
      publicId,
      { part_numbers: [1] },
      other.accessToken,
    ).expect(404);

    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_FOUND');
  });

  test('returns-404-for-unknown-or-malformed-public-id', async () => {
    const unknown = await postParts(
      'AAAAAAAAAAA',
      { part_numbers: [1] },
      owner.accessToken,
    ).expect(404);
    expect(bodyOf<ErrorBody>(unknown).error).toBe('VIDEO_NOT_FOUND');

    const malformed = await postParts(
      'not-a-valid-id!',
      { part_numbers: [1] },
      owner.accessToken,
    ).expect(404);
    expect(bodyOf<ErrorBody>(malformed).error).toBe('VIDEO_NOT_FOUND');
  });

  test('rejects-video-not-uploading', async () => {
    await ctx.dataSource
      .getRepository(Video)
      .update(
        { public_id: publicId },
        { processing_status: VideoProcessingStatus.PROCESSING },
      );

    const res = await postParts(
      publicId,
      { part_numbers: [1] },
      owner.accessToken,
    ).expect(409);

    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_UPLOADING');
  });
});
