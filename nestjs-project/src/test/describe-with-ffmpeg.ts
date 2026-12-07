import { spawnSync } from 'node:child_process';

const hasFfmpeg = ['ffmpeg', 'ffprobe'].every(
  (bin) => spawnSync(bin, ['-version']).status === 0,
);

/** Skips the suite where ffmpeg is missing; run it in the `video-worker` container. */
export const describeWithFfmpeg = hasFfmpeg ? describe : describe.skip;
