import { randomBytes } from 'node:crypto';
import { PUBLIC_ID_LENGTH } from './videos.constants';

const ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

// Largest multiple of 62 that fits in a byte; bytes >= this are rejected so
// every character stays equally likely (no modulo bias).
const MAX_UNBIASED_BYTE = 248;

export function generatePublicId(): string {
  let id = '';
  while (id.length < PUBLIC_ID_LENGTH) {
    for (const byte of randomBytes(PUBLIC_ID_LENGTH * 2)) {
      if (byte >= MAX_UNBIASED_BYTE) continue;
      id += ALPHABET[byte % ALPHABET.length];
      if (id.length === PUBLIC_ID_LENGTH) break;
    }
  }
  return id;
}
