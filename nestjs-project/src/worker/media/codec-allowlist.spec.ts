import { isSupportedMedia } from './codec-allowlist';
import type { MediaMetadata } from './media.types';

const MP4 = 'mov,mp4,m4a,3gp,3g2,mj2';
const WEBM = 'matroska,webm';

const media = (
  containerFormat: string,
  videoCodec: string,
  audioCodec: string | null,
): MediaMetadata => ({
  durationSeconds: 10,
  width: 1280,
  height: 720,
  videoCodec,
  audioCodec,
  containerFormat,
});

describe('isSupportedMedia', () => {
  it.each([
    ['video/mp4', media(MP4, 'h264', 'aac')],
    ['video/mp4', media(MP4, 'h264', null)],
    ['video/webm', media(WEBM, 'vp8', 'vorbis')],
    ['video/webm', media(WEBM, 'vp9', 'opus')],
    ['video/webm', media(WEBM, 'av1', 'opus')],
    ['video/webm', media(WEBM, 'vp9', null)],
  ])('should accept %s with %o', (contentType, metadata) => {
    expect(isSupportedMedia(contentType, metadata)).toBe(true);
  });

  it.each([
    ['HEVC in MP4', 'video/mp4', media(MP4, 'hevc', 'aac')],
    ['MP3 audio in MP4', 'video/mp4', media(MP4, 'h264', 'mp3')],
    ['H.264 in WebM', 'video/webm', media(WEBM, 'h264', 'opus')],
    ['AAC audio in WebM', 'video/webm', media(WEBM, 'vp9', 'aac')],
    ['WebM declared as MP4', 'video/mp4', media(WEBM, 'vp9', 'opus')],
    ['MP4 declared as WebM', 'video/webm', media(MP4, 'h264', 'aac')],
    [
      'Matroska that is not WebM',
      'video/webm',
      media('matroska', 'vp9', 'opus'),
    ],
    ['unknown content type', 'video/quicktime', media(MP4, 'h264', 'aac')],
  ])('should reject %s', (_label, contentType, metadata) => {
    expect(isSupportedMedia(contentType, metadata)).toBe(false);
  });
});
