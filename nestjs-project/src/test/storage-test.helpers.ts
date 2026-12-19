import storageConfig from '../config/storage.config';

/**
 * Storage config for tests running inside the `nestjs-api` container.
 * URLs signed for browsers use S3_PUBLIC_ENDPOINT (http://localhost:9000),
 * which does not resolve to MinIO from inside a container — tests sign
 * "public" URLs with the Compose service host instead so they can follow them.
 */
export function testStorageConfig(
  overrides: Partial<ReturnType<typeof storageConfig>> = {},
): ReturnType<typeof storageConfig> {
  const base = storageConfig();
  return { ...base, publicEndpoint: base.endpoint, ...overrides };
}

/** Simulates the browser: PUTs one part to a presigned URL and returns its ETag. */
export async function putPart(url: string, body: Buffer): Promise<string> {
  const response = await fetch(url, {
    method: 'PUT',
    body: new Uint8Array(body),
  });
  if (!response.ok) {
    throw new Error(
      `Part upload failed: ${response.status} ${await response.text()}`,
    );
  }
  const etag = response.headers.get('etag');
  if (!etag) throw new Error('Storage did not return an ETag');
  return etag;
}
