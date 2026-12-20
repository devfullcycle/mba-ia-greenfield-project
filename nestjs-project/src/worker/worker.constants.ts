/**
 * Validity of the internal presigned GET URL that ffprobe/ffmpeg read the
 * original from (TD-09). Covers both process timeouts with margin.
 */
export const SOURCE_URL_TTL_SECONDS = 15 * 60;

/** ffprobe reads only the container header and index. */
export const FFPROBE_TIMEOUT_MS = 2 * 60 * 1000;

/** ffmpeg seeks to one frame and encodes it as JPEG. */
export const THUMBNAIL_TIMEOUT_MS = 3 * 60 * 1000;

/** Thumbnail frame position as a fraction of the duration (TD-08). */
export const THUMBNAIL_POSITION_RATIO = 0.1;

/** Hourly sweep of abandoned upload drafts, in UTC (TD-05). */
export const UPLOAD_RECONCILE_CRON = '0 * * * *';

/** A draft in `uploading` untouched for this long is abandoned (TD-05). */
export const UPLOAD_ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;

/** Drafts loaded per reconciliation query. */
export const UPLOAD_RECONCILE_BATCH_SIZE = 100;

/** Bytes of stderr kept from a child process for logs and classification. */
export const PROCESS_STDERR_LIMIT_BYTES = 8 * 1024;
