import { registerAs } from '@nestjs/config';

// All keys are required by envValidationSchema; the fallbacks only satisfy
// strict typing and are never used at runtime.
export default registerAs('storage', () => ({
  endpoint: process.env.S3_ENDPOINT ?? '',
  publicEndpoint: process.env.S3_PUBLIC_ENDPOINT ?? '',
  region: process.env.S3_REGION ?? '',
  accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
  bucket: process.env.S3_BUCKET ?? '',
}));
