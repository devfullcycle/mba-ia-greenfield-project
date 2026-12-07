export const PUBLIC_ID_LENGTH = 11;

export enum ProcessingStatus {
  PENDING_UPLOAD = 'pending_upload',
  UPLOADED = 'uploaded',
  PROCESSING = 'processing',
  READY = 'ready',
  FAILED = 'failed',
}

export enum PublicationStatus {
  DRAFT = 'draft',
}

export const ALLOWED_VIDEO_CONTENT_TYPES: readonly string[] = [
  'video/mp4',
  'video/webm',
];

export const MAX_TITLE_LENGTH = 255;
export const PUBLIC_ID_MAX_ATTEMPTS = 5;
export const PG_UNIQUE_VIOLATION = '23505';

export enum UploadOperation {
  UPLOAD_PART = 'upload_part',
  LIST_PARTS = 'list_parts',
  COMPLETE = 'complete',
  ABORT = 'abort',
}

// One signature per part: a 10 GiB upload needs 161 calls, far above the
// global limit meant for the auth endpoints.
export const UPLOAD_SIGNATURE_THROTTLE = {
  default: { limit: 300, ttl: 60_000 },
} as const;
