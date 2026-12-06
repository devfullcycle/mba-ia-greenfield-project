export const VIDEO_PROCESS_QUEUE = 'video.process';

export interface VideoProcessJobData {
  videoId: string;
}

/** Shared by producer and consumer so both agree on the queue policy. */
export const VIDEO_PROCESS_QUEUE_POLICY = 'exclusive' as const;
