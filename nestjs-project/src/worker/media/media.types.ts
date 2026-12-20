/** Metadata extracted by ffprobe and persisted on the video row (TD-08). */
export interface MediaMetadata {
  /** null when the container does not declare a duration. */
  durationSeconds: number | null;
  width: number;
  height: number;
  videoCodec: string;
  /** null when the file has no audio stream. */
  audioCodec: string | null;
  /** ffprobe `format_name`, e.g. `mov,mp4,m4a,3gp,3g2,mj2`. */
  containerFormat: string;
}
