export interface UploadedPart {
  partNumber: number;
  etag: string;
  size: number;
}

export interface StoredObjectInfo {
  contentLength: number;
  contentType: string | undefined;
}

/**
 * Who will use a presigned URL:
 * - `client`: handed to callers outside Docker, signed for `S3_PUBLIC_ENDPOINT`.
 * - `internal`: consumed inside Docker (e.g. the worker's ffprobe/ffmpeg), signed for `S3_ENDPOINT`.
 */
export type SignedUrlAudience = 'client' | 'internal';

export interface SignedGetObjectOptions {
  expiresInSeconds: number;
  audience: SignedUrlAudience;
  responseContentType?: string;
  responseContentDisposition?: string;
}
