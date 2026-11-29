import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  PutObjectCommand,
  UploadPartCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import {
  STORAGE_CLIENTS,
  STORAGE_PRESIGN_DEFAULT_EXPIRES_IN_SECONDS,
} from './storage.constants';

export interface CompletedStoragePart {
  partNumber: number;
  etag: string;
}

export interface MultipartUploadSummary {
  key: string;
  uploadId: string;
  initiated: Date | undefined;
}

export interface ObjectUrlOptions {
  expiresIn?: number;
  responseContentDisposition?: string;
}

@Injectable()
export class StorageService implements OnModuleDestroy {
  constructor(
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
    @Inject(STORAGE_CLIENTS.INTERNAL)
    private readonly internalClient: S3Client,
    @Inject(STORAGE_CLIENTS.PUBLIC)
    private readonly publicClient: S3Client,
  ) {}

  onModuleDestroy(): void {
    this.internalClient.destroy();
    this.publicClient.destroy();
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const result = await this.internalClient.send(
      new CreateMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );

    if (!result.UploadId) {
      throw new Error(`Storage did not return an UploadId for key ${key}`);
    }
    return result.UploadId;
  }

  async getPartUploadUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresIn: number = STORAGE_PRESIGN_DEFAULT_EXPIRES_IN_SECONDS,
  ): Promise<string> {
    return getSignedUrl(
      this.publicClient,
      new UploadPartCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn },
    );
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedStoragePart[],
  ): Promise<void> {
    await this.internalClient.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts.map((part) => ({
            PartNumber: part.partNumber,
            ETag: part.etag,
          })),
        },
      }),
    );
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.internalClient.send(
      new AbortMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  /** Deletes an object. S3 answers success for a missing key, so a repeat is safe. */
  async deleteObject(key: string): Promise<void> {
    await this.internalClient.send(
      new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }),
    );
  }

  /**
   * Lists the incomplete multipart uploads whose key starts with `prefix`.
   * MinIO matches the `Prefix` request parameter against the whole key only, so
   * a partial prefix such as `videos/` returns nothing. The prefix is applied
   * here instead, which behaves the same on MinIO and on S3.
   */
  async listMultipartUploads(
    prefix?: string,
  ): Promise<MultipartUploadSummary[]> {
    const uploads: MultipartUploadSummary[] = [];
    let keyMarker: string | undefined;
    let uploadIdMarker: string | undefined;

    do {
      const page = await this.internalClient.send(
        new ListMultipartUploadsCommand({
          Bucket: this.config.bucket,
          KeyMarker: keyMarker,
          UploadIdMarker: uploadIdMarker,
        }),
      );

      for (const upload of page.Uploads ?? []) {
        if (
          upload.Key &&
          upload.UploadId &&
          (prefix === undefined || upload.Key.startsWith(prefix))
        ) {
          uploads.push({
            key: upload.Key,
            uploadId: upload.UploadId,
            initiated: upload.Initiated,
          });
        }
      }

      keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
      uploadIdMarker = page.IsTruncated ? page.NextUploadIdMarker : undefined;
    } while (keyMarker);

    return uploads;
  }

  async headObject(key: string): Promise<{ contentLength: number } | null> {
    try {
      const result = await this.internalClient.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      return { contentLength: result.ContentLength ?? 0 };
    } catch (error) {
      if (
        error instanceof Error &&
        error.name === 'NotFound' &&
        this.isNotFoundStatus(error)
      ) {
        return null;
      }
      throw error;
    }
  }

  async getObjectUrl(
    key: string,
    options: ObjectUrlOptions = {},
  ): Promise<string> {
    return getSignedUrl(
      this.publicClient,
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ResponseContentDisposition: options.responseContentDisposition,
      }),
      {
        expiresIn:
          options.expiresIn ?? STORAGE_PRESIGN_DEFAULT_EXPIRES_IN_SECONDS,
      },
    );
  }

  /**
   * Presigned GET URL signed for the internal endpoint. The worker reads the
   * object through it (ffprobe and ffmpeg accept HTTP inputs), so the file is
   * never downloaded in full.
   */
  async getInternalObjectUrl(
    key: string,
    expiresIn: number = STORAGE_PRESIGN_DEFAULT_EXPIRES_IN_SECONDS,
  ): Promise<string> {
    return getSignedUrl(
      this.internalClient,
      new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
      { expiresIn },
    );
  }

  /** Writes a whole object. Overwriting the same key keeps repeated writes idempotent. */
  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.internalClient.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.length,
      }),
    );
  }

  private isNotFoundStatus(error: Error): boolean {
    const metadata = (
      error as Error & { $metadata?: { httpStatusCode?: number } }
    ).$metadata;
    return metadata?.httpStatusCode === 404;
  }
}
