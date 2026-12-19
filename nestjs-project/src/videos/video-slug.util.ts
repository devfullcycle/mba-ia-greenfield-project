import { randomBytes } from 'node:crypto';

export const VIDEO_SLUG_LENGTH = 11;

/**
 * Short, URL-safe, non-sequential public identifier for a video
 * (8 random bytes → 11 base64url chars, 64 bits of entropy).
 * Uniqueness is guaranteed by the `videos.slug` unique index (TD-06).
 */
export function generateVideoSlug(): string {
  return randomBytes(8).toString('base64url');
}
