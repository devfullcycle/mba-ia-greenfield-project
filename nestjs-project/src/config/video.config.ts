import { registerAs } from '@nestjs/config';

export default registerAs('video', () => ({
  uploadPartSizeBytes: parseInt(
    process.env.VIDEO_UPLOAD_PART_SIZE_BYTES || '104857600',
    10,
  ),
  uploadUrlExpirationSeconds: parseInt(
    process.env.VIDEO_UPLOAD_URL_EXPIRATION_SECONDS || '21600',
    10,
  ),
  playbackUrlExpirationSeconds: parseInt(
    process.env.VIDEO_PLAYBACK_URL_EXPIRATION_SECONDS || '3600',
    10,
  ),
  processingAttempts: parseInt(
    process.env.VIDEO_PROCESSING_ATTEMPTS || '3',
    10,
  ),
}));
