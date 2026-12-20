import type { MediaMetadata } from './media.types';

interface AllowedCombination {
  /** Name that must appear in ffprobe's comma-separated `format_name`. */
  container: string;
  videoCodecs: readonly string[];
  audioCodecs: readonly string[];
}

/**
 * Codec combinations every major browser plays without transcoding (TD-15,
 * after MDN). Keyed by the content type accepted at upload init, so the
 * stored file must match what the video declares. HEVC is excluded.
 */
const ALLOWED_COMBINATIONS: Readonly<Record<string, AllowedCombination>> = {
  'video/mp4': {
    container: 'mp4',
    videoCodecs: ['h264'],
    audioCodecs: ['aac'],
  },
  'video/webm': {
    container: 'webm',
    videoCodecs: ['vp8', 'vp9', 'av1'],
    audioCodecs: ['opus', 'vorbis'],
  },
};

/**
 * True when the probed file is a supported combination for the declared
 * content type. A file without an audio stream is accepted.
 */
export function isSupportedMedia(
  contentType: string,
  metadata: MediaMetadata,
): boolean {
  const allowed = ALLOWED_COMBINATIONS[contentType];
  if (!allowed) {
    return false;
  }
  return (
    metadata.containerFormat.split(',').includes(allowed.container) &&
    allowed.videoCodecs.includes(metadata.videoCodec) &&
    (metadata.audioCodec === null ||
      allowed.audioCodecs.includes(metadata.audioCodec))
  );
}
