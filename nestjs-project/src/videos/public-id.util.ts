import { randomBytes } from 'node:crypto';

const PUBLIC_ID_BYTES = 8;

/**
 * Short, unguessable public identifier for a video's unique URL:
 * 8 random bytes encoded as base64url → 11 characters of [A-Za-z0-9_-].
 * Uniqueness is enforced by the database; callers retry on a unique violation.
 */
export function generatePublicId(): string {
  return randomBytes(PUBLIC_ID_BYTES).toString('base64url');
}
