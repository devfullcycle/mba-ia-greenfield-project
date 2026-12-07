import {
  InvalidUploadStateException,
  UploadNotCompleteException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import { VideosService } from './videos.service';
import { fake } from '../test/fake';

function setup(
  options: {
    video?: Record<string, unknown> | null;
    object?: { size: number } | null;
    affected?: number;
  } = {},
) {
  const { video = {}, object = { size: 1073741824 }, affected = 1 } = options;
  const videoRepository = {
    findOne: jest.fn().mockResolvedValue(
      video && {
        id: 'video-id',
        public_id: 'dQw4w9WgXcQ',
        processing_status: 'pending_upload',
        size_bytes: '1073741824',
        ...video,
      },
    ),
  };
  const storage = { headObject: jest.fn().mockResolvedValue(object) };
  const manager = { update: jest.fn().mockResolvedValue({ affected }) };
  const dataSource = {
    transaction: jest.fn((cb: (m: unknown) => Promise<void>) => cb(manager)),
  };
  const queue = { enqueueVideoProcessing: jest.fn().mockResolvedValue('job') };
  const service = new VideosService(
    fake(videoRepository),
    fake(),
    fake(storage),
    fake(),
    fake(queue),
    fake(dataSource),
  );
  return { service, storage, manager, dataSource, queue };
}

describe('VideosService.completeUpload', () => {
  it('marks the video uploaded and enqueues inside the same transaction', async () => {
    const { service, manager, queue, dataSource } = setup();

    const result = await service.completeUpload('dQw4w9WgXcQ', 'user');

    expect(result).toEqual({
      public_id: 'dQw4w9WgXcQ',
      processing_status: 'uploaded',
    });
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(manager.update).toHaveBeenCalledWith(
      expect.anything(),
      { id: 'video-id', processing_status: 'pending_upload' },
      { processing_status: 'uploaded', upload_id: null },
    );
    expect(queue.enqueueVideoProcessing).toHaveBeenCalledWith('video-id', {
      manager,
    });
  });

  it('rejects when the object is missing in the storage', async () => {
    const { service, dataSource, queue } = setup({ object: null });

    await expect(service.completeUpload('pub', 'user')).rejects.toBeInstanceOf(
      UploadNotCompleteException,
    );
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(queue.enqueueVideoProcessing).not.toHaveBeenCalled();
  });

  it('rejects when the object size differs from size_bytes', async () => {
    const { service, dataSource } = setup({ object: { size: 10 } });

    await expect(service.completeUpload('pub', 'user')).rejects.toBeInstanceOf(
      UploadNotCompleteException,
    );
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('rejects when the video is not pending upload, without touching storage', async () => {
    const { service, storage } = setup({
      video: { processing_status: 'uploaded' },
    });

    await expect(service.completeUpload('pub', 'user')).rejects.toBeInstanceOf(
      InvalidUploadStateException,
    );
    expect(storage.headObject).not.toHaveBeenCalled();
  });

  it('rejects and does not enqueue when a concurrent call already moved the video', async () => {
    const { service, queue } = setup({ affected: 0 });

    await expect(service.completeUpload('pub', 'user')).rejects.toBeInstanceOf(
      InvalidUploadStateException,
    );
    expect(queue.enqueueVideoProcessing).not.toHaveBeenCalled();
  });

  it('hides a video owned by another user', async () => {
    const { service } = setup({ video: null });

    await expect(service.completeUpload('pub', 'other')).rejects.toBeInstanceOf(
      VideoNotFoundException,
    );
  });
});
