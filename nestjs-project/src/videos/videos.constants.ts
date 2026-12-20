export enum VideoProcessingStatus {
  UPLOADING = 'uploading',
  PROCESSING = 'processing',
  READY = 'ready',
  FAILED = 'failed',
}

export enum VideoFailureReason {
  UNSUPPORTED_FORMAT = 'UNSUPPORTED_FORMAT',
  CORRUPT_FILE = 'CORRUPT_FILE',
  PROCESSING_FAILED = 'PROCESSING_FAILED',
  UPLOAD_INCOMPLETE = 'UPLOAD_INCOMPLETE',
}

export const PUBLIC_ID_LENGTH = 11;

/** 10 GiB — upper bound of an uploaded video. */
export const MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024 * 1024;

/** Fixed multipart part size (16 MiB); every part except the last uses it. */
export const UPLOAD_PART_SIZE_BYTES = 16 * 1024 * 1024;

/** Accepted upload formats: content type → required filename extension. */
export const ALLOWED_VIDEO_FORMATS: Readonly<Record<string, string>> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
};

/** Number of multipart parts for a file of the given size. */
export const partCountFor = (sizeBytes: number): number =>
  Math.ceil(sizeBytes / UPLOAD_PART_SIZE_BYTES);

/** Most part URLs signed by one request. */
export const MAX_PARTS_PER_SIGN_REQUEST = 100;

/** Validity of a presigned UploadPart URL (1 hour). */
export const UPLOAD_PART_URL_TTL_SECONDS = 60 * 60;

/** Validity of the presigned thumbnail URL returned by GET /videos/:public_id. */
export const THUMBNAIL_URL_TTL_SECONDS = 60 * 60;

/** Validity of a presigned progressive-playback URL. */
export const PLAYBACK_URL_TTL_SECONDS = 2 * 60 * 60;

/** Validity of a presigned download URL. */
export const DOWNLOAD_URL_TTL_SECONDS = 15 * 60;

/** Shape of a public_id: 11 base64url characters. */
export const PUBLIC_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/** Attempts to insert a draft before giving up on public_id collisions. */
export const PUBLIC_ID_MAX_ATTEMPTS = 5;

export const videoStorageKeys = {
  original: (videoId: string): string => `videos/${videoId}/original`,
  thumbnail: (videoId: string): string => `videos/${videoId}/thumbnail.jpg`,
} as const;
