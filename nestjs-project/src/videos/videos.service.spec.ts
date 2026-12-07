import { QueryFailedError } from 'typeorm';
import {
  UnsupportedVideoFormatException,
  VideoNotFoundException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import { VideosService } from './videos.service';
import { fake } from '../test/fake';

const MAX = 10737418240;
const PART = 67108864;

function uniqueError(): QueryFailedError {
  return Object.assign(new QueryFailedError('INSERT', [], new Error()), {
    code: '23505',
  });
}

function setup() {
  const videoRepository = {
    create: jest.fn((v: object) => ({ ...v })),
    save: jest.fn((v: object) =>
      Promise.resolve({
        id: 'video-id',
        processing_status: 'pending_upload',
        publication_status: 'draft',
        ...v,
      }),
    ),
    update: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
    findOne: jest.fn(),
  };
  const channelRepository = {
    findOneByOrFail: jest.fn().mockResolvedValue({ id: 'channel-id' }),
  };
  const storage = {
    createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
  };
  const service = new VideosService(
    fake(videoRepository),
    fake(channelRepository),
    fake(storage),
    fake({ maxVideoSizeBytes: MAX, partSizeBytes: PART }),
    fake(),
    fake(),
  );
  return { service, videoRepository, channelRepository, storage };
}

const dto = {
  filename: 'aula.mp4',
  content_type: 'video/mp4',
  size_bytes: 1073741824,
};

describe('VideosService.createDraft', () => {
  it('returns the part plan and persists the upload id', async () => {
    const { service, videoRepository, storage } = setup();

    const result = await service.createDraft('user-id', dto);

    expect(result).toEqual({
      public_id: expect.stringMatching(/^[0-9A-Za-z]{11}$/) as string,
      processing_status: 'pending_upload',
      publication_status: 'draft',
      part_size_bytes: PART,
      total_parts: 16,
    });
    expect(storage.createMultipartUpload).toHaveBeenCalledWith(
      'videos/video-id/source',
      'video/mp4',
    );
    expect(videoRepository.update).toHaveBeenCalledWith('video-id', {
      upload_id: 'upload-1',
    });
    expect(videoRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'aula', channel_id: 'channel-id' }),
    );
  });

  it('rejects files above the size limit before touching storage', async () => {
    const { service, videoRepository, storage } = setup();

    await expect(
      service.createDraft('user-id', { ...dto, size_bytes: MAX + 1 }),
    ).rejects.toBeInstanceOf(VideoTooLargeException);
    expect(videoRepository.save).not.toHaveBeenCalled();
    expect(storage.createMultipartUpload).not.toHaveBeenCalled();
  });

  it('rejects unsupported content types', async () => {
    const { service, videoRepository } = setup();

    await expect(
      service.createDraft('user-id', { ...dto, content_type: 'video/avi' }),
    ).rejects.toBeInstanceOf(UnsupportedVideoFormatException);
    expect(videoRepository.save).not.toHaveBeenCalled();
  });

  it('retries with a new public_id on unique violation', async () => {
    const { service, videoRepository } = setup();
    videoRepository.save.mockRejectedValueOnce(uniqueError());

    await service.createDraft('user-id', dto);

    expect(videoRepository.save).toHaveBeenCalledTimes(2);
  });

  it('gives up after repeated unique violations', async () => {
    const { service, videoRepository } = setup();
    videoRepository.save.mockRejectedValue(uniqueError());

    await expect(service.createDraft('user-id', dto)).rejects.toBeInstanceOf(
      QueryFailedError,
    );
    expect(videoRepository.save).toHaveBeenCalledTimes(5);
  });

  it('removes the draft when the multipart upload cannot be started', async () => {
    const { service, videoRepository, storage } = setup();
    storage.createMultipartUpload.mockRejectedValue(new Error('storage down'));

    await expect(service.createDraft('user-id', dto)).rejects.toThrow(
      'storage down',
    );
    expect(videoRepository.delete).toHaveBeenCalledWith('video-id');
  });
});

describe('VideosService.findOwnedByPublicId', () => {
  it('throws VideoNotFoundException when no owned video matches', async () => {
    const { service, videoRepository } = setup();
    videoRepository.findOne.mockResolvedValue(null);

    await expect(
      service.findOwnedByPublicId('abc', 'user-id'),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
  });
});
