import { BadRequestException } from '@nestjs/common';
import {
  InvalidUploadStateException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import { UploadOperation } from './videos.constants';
import { VideosService } from './videos.service';
import { fake } from '../test/fake';

const PART = 67108864;

function setup(video: Record<string, unknown> | null = {}) {
  const videoRepository = {
    findOne: jest.fn().mockResolvedValue(
      video && {
        id: 'video-id',
        upload_id: 'upload-1',
        processing_status: 'pending_upload',
        size_bytes: '1073741824',
        ...video,
      },
    ),
  };
  const storage = {
    presignUploadPart: jest.fn().mockResolvedValue('url-part'),
    presignListParts: jest.fn().mockResolvedValue('url-list'),
    presignCompleteMultipartUpload: jest.fn().mockResolvedValue('url-complete'),
    presignAbortMultipartUpload: jest.fn().mockResolvedValue('url-abort'),
  };
  const service = new VideosService(
    fake(videoRepository),
    fake(),
    fake(storage),
    fake({ partSizeBytes: PART, uploadUrlExpirationSeconds: 3600 }),
    fake(),
    fake(),
  );
  return { service, storage };
}

describe('VideosService.signUploadOperation', () => {
  it.each([
    [UploadOperation.UPLOAD_PART, 'presignUploadPart', 'PUT', 'url-part'],
    [UploadOperation.LIST_PARTS, 'presignListParts', 'GET', 'url-list'],
    [
      UploadOperation.COMPLETE,
      'presignCompleteMultipartUpload',
      'POST',
      'url-complete',
    ],
    [
      UploadOperation.ABORT,
      'presignAbortMultipartUpload',
      'DELETE',
      'url-abort',
    ],
  ])('maps %s to %s', async (operation, method, httpMethod, url) => {
    const { service, storage } = setup();

    const result = await service.signUploadOperation('pub', 'user', {
      operation,
      part_number: 1,
    });

    expect(storage[method as keyof typeof storage]).toHaveBeenCalledTimes(1);
    expect(result.url).toBe(url);
    expect(result.method).toBe(httpMethod);
    expect(new Date(result.expires_at).getTime()).toBeGreaterThan(Date.now());
  });

  it('passes key, upload id and part number to the storage', async () => {
    const { service, storage } = setup();

    await service.signUploadOperation('pub', 'user', {
      operation: UploadOperation.UPLOAD_PART,
      part_number: 16,
    });

    expect(storage.presignUploadPart).toHaveBeenCalledWith(
      expect.stringContaining('video-id'),
      'upload-1',
      16,
    );
  });

  it('rejects part_number above total_parts', async () => {
    const { service, storage } = setup();

    await expect(
      service.signUploadOperation('pub', 'user', {
        operation: UploadOperation.UPLOAD_PART,
        part_number: 17,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.presignUploadPart).not.toHaveBeenCalled();
  });

  it('rejects when upload is not pending', async () => {
    const { service } = setup({ processing_status: 'uploaded' });

    await expect(
      service.signUploadOperation('pub', 'user', {
        operation: UploadOperation.LIST_PARTS,
      }),
    ).rejects.toBeInstanceOf(InvalidUploadStateException);
  });

  it('hides a video owned by another user', async () => {
    const { service } = setup(null);

    await expect(
      service.signUploadOperation('pub', 'other', {
        operation: UploadOperation.LIST_PARTS,
      }),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
  });
});
