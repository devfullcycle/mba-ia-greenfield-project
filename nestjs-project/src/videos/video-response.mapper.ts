import type { Video } from './entities/video.entity';
import type { VideoResponseDto } from './dto/video-response.dto';

/** Public representation of a video — storage keys and upload id never leak. */
export function toVideoResponse(
  video: Video,
  appUrl: string,
): VideoResponseDto {
  const base = `/videos/${video.slug}`;
  return {
    id: video.id,
    slug: video.slug,
    url: `${appUrl.replace(/\/$/, '')}${base}`,
    title: video.title,
    status: video.status,
    original_filename: video.original_filename,
    content_type: video.content_type,
    size_bytes: video.size_bytes,
    duration_seconds: video.duration_seconds,
    metadata: video.metadata,
    processing_error: video.processing_error,
    stream_url: `${base}/stream`,
    download_url: `${base}/download`,
    thumbnail_url: video.thumbnail_key ? `${base}/thumbnail` : null,
    channel: {
      id: video.channel.id,
      nickname: video.channel.nickname,
      name: video.channel.name,
    },
    created_at: video.created_at,
    processed_at: video.processed_at,
  };
}
