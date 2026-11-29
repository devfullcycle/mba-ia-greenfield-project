export const STORAGE_CLIENTS = {
  // Used for server-side operations (multipart, HEAD) against the internal endpoint.
  INTERNAL: 'STORAGE_INTERNAL_CLIENT',
  // Used only to sign presigned URLs, so the host in the signature is the public one.
  PUBLIC: 'STORAGE_PUBLIC_CLIENT',
} as const;

export const STORAGE_PRESIGN_DEFAULT_EXPIRES_IN_SECONDS = 900;
