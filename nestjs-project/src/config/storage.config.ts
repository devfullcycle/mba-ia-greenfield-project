import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  /** Internal endpoint — used by the API/worker inside the Docker network. */
  endpoint: process.env.STORAGE_ENDPOINT || 'http://storage:9000',
  /** Public endpoint — host baked into presigned URLs the client calls. */
  publicEndpoint:
    process.env.STORAGE_PUBLIC_ENDPOINT || 'http://localhost:9000',
  region: process.env.STORAGE_REGION || 'us-east-1',
  accessKey: process.env.STORAGE_ACCESS_KEY!,
  secretKey: process.env.STORAGE_SECRET_KEY!,
  bucket: process.env.STORAGE_BUCKET || 'streamtube-videos',
  uploadUrlExpirationSeconds: parseInt(
    process.env.STORAGE_UPLOAD_URL_EXPIRATION_SECONDS || '3600',
    10,
  ),
  playbackUrlExpirationSeconds: parseInt(
    process.env.STORAGE_PLAYBACK_URL_EXPIRATION_SECONDS || '900',
    10,
  ),
  maxVideoSizeBytes: parseInt(
    process.env.STORAGE_MAX_VIDEO_SIZE_BYTES || '10737418240',
    10,
  ),
  partSizeBytes: parseInt(
    process.env.STORAGE_PART_SIZE_BYTES || '67108864',
    10,
  ),
}));
