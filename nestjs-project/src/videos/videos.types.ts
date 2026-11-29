import type { VideoStatus } from './video-status.enum';

export interface InitUploadInput {
  sizeBytes: number;
  contentType: string;
  fileName?: string;
}

export interface InitUploadResult {
  publicId: string;
  status: VideoStatus;
  partSizeBytes: number;
  partCount: number;
}

export interface PartUploadUrl {
  partNumber: number;
  url: string;
}

export interface PartUrlsResult {
  parts: PartUploadUrl[];
}

export interface CompletedPartInput {
  partNumber: number;
  etag: string;
}

export interface CompleteUploadResult {
  publicId: string;
  status: VideoStatus;
}

export interface VideoProcessJobData {
  videoId: string;
}

export interface ProcessingResult {
  durationSeconds: number;
  metadata: Record<string, unknown>;
  thumbnailKey: string;
}

export interface VideoView {
  publicId: string;
  status: VideoStatus;
  durationSeconds: number | null;
  metadata: Record<string, unknown> | null;
  thumbnailUrl: string | null;
}

export interface PlaybackUrlResult {
  url: string;
  expiresInSeconds: number;
}
