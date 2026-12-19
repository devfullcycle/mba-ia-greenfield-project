import { Test } from '@nestjs/testing';
import { WorkerModule } from '../worker.module';
import { FfmpegService } from './ffmpeg.service';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video-processing.processor';

describe('WorkerModule / VideoProcessingModule', () => {
  it('compiles the worker graph and provides the processor', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(moduleRef.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);
    expect(moduleRef.get(VideoProcessingService)).toBeInstanceOf(
      VideoProcessingService,
    );
    expect(moduleRef.get(FfmpegService)).toBeInstanceOf(FfmpegService);
    await moduleRef.close();
  });
});
