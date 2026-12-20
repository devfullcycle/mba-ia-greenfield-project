import { randomBytes } from 'crypto';
import request from 'supertest';
import type { SignPartsResponseDto } from '../src/videos/dto/sign-parts-response.dto';
import type { UploadInitResponseDto } from '../src/videos/dto/upload-init-response.dto';
import { QUEUE_NAMES } from '../src/queue/queue.constants';
import { QueueService } from '../src/queue/queue.service';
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

const DECLARED_SIZE = 20971520; // 2 parts
const FIRST_PART = 16777216;
const SECOND_PART = 4194304;

describe('videos-upload-complete', () => {
  let ctx: VideosE2eContext;
  let owner: SeededUser;
  let other: SeededUser;

  const api = () => request(ctx.app.getHttpServer());

  const postComplete = (publicId: string, token: string) =>
    api()
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${token}`);

  /** Creates the 2-part draft and PUTs the given part sizes (by part number). */
  const createDraftWithParts = async (
    partSizes: Record<number, number>,
  ): Promise<string> => {
    const init = await api()
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: DECLARED_SIZE,
      })
      .expect(201);
    const publicId = bodyOf<UploadInitResponseDto>(init).public_id;

    const partNumbers = Object.keys(partSizes).map(Number);
    const signed = await api()
      .post(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ part_numbers: partNumbers })
      .expect(200);
    for (const part of bodyOf<SignPartsResponseDto>(signed).parts) {
      const res = await fetch(part.url, {
        method: 'PUT',
        body: new Uint8Array(randomBytes(partSizes[part.part_number])),
      });
      expect(res.status).toBe(200);
    }
    return publicId;
  };

  const uploadAllParts = (): Promise<string> =>
    createDraftWithParts({ 1: FIRST_PART, 2: SECOND_PART });

  const findVideo = (publicId: string): Promise<Video> =>
    ctx.dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: publicId });

  const jobsFor = (videoId: string) =>
    ctx.boss.findJobs(QUEUE_NAMES.VIDEO_PROCESSING, {
      data: { video_id: videoId },
    });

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

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // 1. POST /videos/:public_id/upload/complete

  test('completes-upload-and-starts-processing', async () => {
    const publicId = await uploadAllParts();

    const res = await postComplete(publicId, owner.accessToken).expect(200);

    expect(res.body).toEqual({
      public_id: publicId,
      processing_status: 'processing',
    });
    const video = await findVideo(publicId);
    expect(video.processing_status).toBe('processing');
    expect(video.upload_id).toBeNull();
    const jobs = await jobsFor(video.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toEqual({ video_id: video.id });
  });

  test('rejects-when-a-part-is-missing', async () => {
    const publicId = await createDraftWithParts({ 1: FIRST_PART });

    const res = await postComplete(publicId, owner.accessToken).expect(409);

    expect(bodyOf<ErrorBody>(res).error).toBe('UPLOAD_INCOMPLETE');
    const video = await findVideo(publicId);
    expect(video.processing_status).toBe('uploading');
    await expect(jobsFor(video.id)).resolves.toHaveLength(0);
  });

  test('rejects-object-size-different-from-declared', async () => {
    // Final object: 16 MiB + 1 MiB = 17825792 bytes; declared: 20971520.
    const publicId = await createDraftWithParts({
      1: FIRST_PART,
      2: 1048576,
    });

    const res = await postComplete(publicId, owner.accessToken).expect(413);

    expect(bodyOf<ErrorBody>(res).error).toBe('FILE_TOO_LARGE');
    const video = await findVideo(publicId);
    await expect(ctx.storage.headObject(video.storage_key)).resolves.toBeNull();
    await expect(jobsFor(video.id)).resolves.toHaveLength(0);
  });

  test('second-call-is-rejected-without-new-job', async () => {
    const publicId = await uploadAllParts();
    await postComplete(publicId, owner.accessToken).expect(200);

    const res = await postComplete(publicId, owner.accessToken).expect(409);

    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_UPLOADING');
    const video = await findVideo(publicId);
    await expect(jobsFor(video.id)).resolves.toHaveLength(1);
  });

  test('hides-video-of-another-user', async () => {
    const publicId = await uploadAllParts();

    const res = await postComplete(publicId, other.accessToken).expect(404);

    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_FOUND');
    const video = await findVideo(publicId);
    expect(video.processing_status).toBe('uploading');
  });

  test('rolls-back-status-when-enqueue-fails', async () => {
    jest
      .spyOn(ctx.app.get(QueueService), 'sendInTransaction')
      .mockRejectedValueOnce(new Error('queue unavailable'));
    const publicId = await uploadAllParts();

    await postComplete(publicId, owner.accessToken).expect(500);

    const video = await findVideo(publicId);
    expect(video.processing_status).toBe('uploading');
    await expect(jobsFor(video.id)).resolves.toHaveLength(0);
  });
});
