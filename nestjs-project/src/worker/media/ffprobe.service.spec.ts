import { Test } from '@nestjs/testing';
import { VideoFailureReason } from '../../videos/videos.constants';
import { FFPROBE_TIMEOUT_MS } from '../worker.constants';
import { FfprobeService, parseProbeOutput } from './ffprobe.service';
import { PermanentMediaError } from './media.errors';
import { ProcessRunner, type ProcessResult } from './process-runner';

const MP4_PROBE_FIXTURE = {
  streams: [
    {
      index: 0,
      codec_name: 'h264',
      codec_type: 'video',
      width: 1280,
      height: 720,
    },
    { index: 1, codec_name: 'aac', codec_type: 'audio', sample_rate: '48000' },
  ],
  format: {
    format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
    duration: '12.480000',
    size: '1048576',
  },
};

const ok = (stdout: string): ProcessResult => ({
  exitCode: 0,
  stdout: Buffer.from(stdout),
  stderr: '',
  killed: false,
});

describe('FfprobeService', () => {
  let service: FfprobeService;
  const runner = { run: jest.fn<Promise<ProcessResult>, unknown[]>() };

  beforeEach(async () => {
    runner.run.mockReset();
    const module = await Test.createTestingModule({
      providers: [FfprobeService, { provide: ProcessRunner, useValue: runner }],
    }).compile();
    service = module.get(FfprobeService);
  });

  it('should convert the ffprobe JSON into the persisted fields', async () => {
    runner.run.mockResolvedValue(ok(JSON.stringify(MP4_PROBE_FIXTURE)));

    const metadata = await service.probe('http://minio:9000/signed');

    expect(metadata).toEqual({
      durationSeconds: 12.48,
      width: 1280,
      height: 720,
      videoCodec: 'h264',
      audioCodec: 'aac',
      containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
    });
    expect(runner.run).toHaveBeenCalledWith(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        'http://minio:9000/signed',
      ],
      { timeoutMs: FFPROBE_TIMEOUT_MS, signal: undefined },
    );
  });

  it('should raise CORRUPT_FILE when ffprobe cannot parse the input', async () => {
    runner.run.mockResolvedValue({
      exitCode: 1,
      stdout: Buffer.alloc(0),
      stderr:
        'http://minio:9000/signed: Invalid data found when processing input',
      killed: false,
    });

    await expect(service.probe('http://minio:9000/signed')).rejects.toEqual(
      expect.objectContaining({ reason: VideoFailureReason.CORRUPT_FILE }),
    );
  });

  it('should raise a transient error when ffprobe fails for another reason', async () => {
    runner.run.mockResolvedValue({
      exitCode: 1,
      stdout: Buffer.alloc(0),
      stderr: 'Server returned 5XX Server Error reply',
      killed: false,
    });

    const error = await service
      .probe('http://minio:9000/signed')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentMediaError);
  });

  it('should raise a transient error when ffprobe is killed', async () => {
    runner.run.mockResolvedValue({
      exitCode: null,
      stdout: Buffer.alloc(0),
      stderr: '',
      killed: true,
    });

    const error = await service
      .probe('http://minio:9000/signed')
      .catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(PermanentMediaError);
  });
});

describe('parseProbeOutput', () => {
  it('should raise CORRUPT_FILE for output that is not JSON', () => {
    expect(() => parseProbeOutput('not json')).toThrow(PermanentMediaError);
  });

  it('should raise CORRUPT_FILE when there is no video stream', () => {
    const audioOnly = {
      streams: [{ codec_name: 'aac', codec_type: 'audio' }],
      format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '3.0' },
    };

    let error: unknown;
    try {
      parseProbeOutput(JSON.stringify(audioOnly));
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(PermanentMediaError);
    expect((error as PermanentMediaError).reason).toBe(
      VideoFailureReason.CORRUPT_FILE,
    );
  });

  it('should keep duration null when the container declares none', () => {
    const webm = {
      streams: [
        { codec_name: 'vp9', codec_type: 'video', width: 640, height: 360 },
      ],
      format: { format_name: 'matroska,webm', duration: 'N/A' },
    };

    expect(parseProbeOutput(JSON.stringify(webm))).toEqual({
      durationSeconds: null,
      width: 640,
      height: 360,
      videoCodec: 'vp9',
      audioCodec: null,
      containerFormat: 'matroska,webm',
    });
  });
});
