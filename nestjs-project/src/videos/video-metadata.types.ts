export interface VideoMetadata {
  format_name: string;
  bit_rate: number | null;
  width: number;
  height: number;
  video_codec: string;
  audio_codec: string | null;
  frame_rate: number | null;
}
