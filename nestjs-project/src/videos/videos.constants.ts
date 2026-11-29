import { VideoStatus } from './video-status.enum';

export const MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024 * 1024;
export const UPLOAD_PART_SIZE_BYTES = 16 * 1024 * 1024;

export const PUBLIC_ID_LENGTH = 11;
export const PUBLIC_ID_ALPHABET =
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export const VIDEO_PROCESS_JOB_NAME = 'video.process';
/**
 * One id per video, so queuing the same video twice does not create a second
 * job while the first still exists. BullMQ rejects ':' in custom job ids.
 */
export function buildProcessJobId(videoId: string): string {
  return `video-process-${videoId}`;
}

export const VIDEO_CLEANUP_JOB_NAME = 'video.cleanup';
export const VIDEO_CLEANUP_SCHEDULER_ID = 'video-cleanup';

export const VIDEO_STATUS_TRANSITIONS: Readonly<
  Record<VideoStatus, readonly VideoStatus[]>
> = {
  [VideoStatus.UPLOADING]: [VideoStatus.UPLOADED, VideoStatus.FAILED],
  [VideoStatus.UPLOADED]: [VideoStatus.PROCESSING, VideoStatus.FAILED],
  [VideoStatus.PROCESSING]: [VideoStatus.READY, VideoStatus.FAILED],
  [VideoStatus.READY]: [],
  [VideoStatus.FAILED]: [],
};

/** Lifetime of the presigned stream and download URLs. The client renews them. */
export const PLAYBACK_URL_EXPIRES_IN_SECONDS = 3600;
