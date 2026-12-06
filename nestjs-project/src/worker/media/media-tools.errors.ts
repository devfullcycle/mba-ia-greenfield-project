/** The file is readable but its real container is not MP4 or WebM. */
export class UnsupportedMediaError extends Error {
  constructor(public readonly detectedFormat: string) {
    super(`Unsupported media container: ${detectedFormat || 'unknown'}`);
    this.name = 'UnsupportedMediaError';
  }
}

/** `ffprobe`/`ffmpeg` could not be run or exited with an error. */
export class MediaToolError extends Error {
  constructor(
    public readonly tool: string,
    public readonly exitCode: number | null,
    public readonly stderr: string,
  ) {
    super(`${tool} failed (exit ${exitCode ?? 'n/a'}): ${stderr.trim()}`);
    this.name = 'MediaToolError';
  }
}
