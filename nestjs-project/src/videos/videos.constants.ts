/** Fase 03 upload cap: 10 GiB (TD-09). */
export const MAX_VIDEO_SIZE_BYTES = 10 * 1024 * 1024 * 1024;

/** Accepted MIME types and the extension used in the storage key (TD-09). */
export const VIDEO_CONTENT_TYPE_EXTENSIONS = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
} as const;

export type AllowedVideoContentType =
  keyof typeof VIDEO_CONTENT_TYPE_EXTENSIONS;

export const ALLOWED_VIDEO_CONTENT_TYPES = Object.keys(
  VIDEO_CONTENT_TYPE_EXTENSIONS,
) as AllowedVideoContentType[];

/** Storage layout: one private bucket, per-video prefix (TD-03). */
export function videoOriginalKey(
  videoId: string,
  contentType: AllowedVideoContentType,
): string {
  return `videos/${videoId}/original.${VIDEO_CONTENT_TYPE_EXTENSIONS[contentType]}`;
}

export function videoThumbnailKey(videoId: string): string {
  return `videos/${videoId}/thumbnail.jpg`;
}
