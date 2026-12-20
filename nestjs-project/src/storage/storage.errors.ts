/** The multipart upload no longer exists (already completed or aborted). */
export class MultipartUploadNotFoundError extends Error {
  constructor(
    public readonly key: string,
    public readonly uploadId: string,
  ) {
    super(`Multipart upload ${uploadId} for ${key} does not exist`);
    this.name = 'MultipartUploadNotFoundError';
  }
}
