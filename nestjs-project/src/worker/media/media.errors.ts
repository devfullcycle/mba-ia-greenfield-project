import type { VideoFailureReason } from '../../videos/videos.constants';

/**
 * A failure that retrying cannot fix (the file itself is the problem). The
 * handler marks the video `failed` with `reason` and completes the job
 * (TD-11). Any other error is treated as transient and retried.
 */
export class PermanentMediaError extends Error {
  constructor(
    readonly reason: VideoFailureReason,
    message: string,
  ) {
    super(message);
    this.name = 'PermanentMediaError';
  }
}
