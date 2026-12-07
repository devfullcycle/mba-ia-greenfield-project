import { EventEmitter } from 'node:events';
import { spawn, SpawnOptions } from 'node:child_process';
import { MediaToolError, UnsupportedMediaError } from './media-tools.errors';
import { MediaToolsService } from './media-tools.service';

jest.mock('node:child_process', () => ({ spawn: jest.fn() }));

const spawnMock = spawn as unknown as jest.Mock<
  unknown,
  [string, string[], SpawnOptions]
>;

function fakeProcess(options: {
  stdout?: string | Buffer;
  stderr?: string;
  code?: number;
  spawnError?: Error;
}) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  setImmediate(() => {
    if (options.spawnError) {
      child.emit('error', options.spawnError);
      return;
    }
    if (options.stdout) child.stdout.emit('data', Buffer.from(options.stdout));
    if (options.stderr) child.stderr.emit('data', Buffer.from(options.stderr));
    child.emit('close', options.code ?? 0);
  });
  return child;
}

const probeJson = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1280, height: 720 },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '3.021000',
      bit_rate: '812345',
    },
    ...overrides,
  });

describe('MediaToolsService.probe', () => {
  const service = new MediaToolsService();

  beforeEach(() => spawnMock.mockReset());

  it('normalizes metadata of an MP4 with audio', async () => {
    spawnMock.mockReturnValue(fakeProcess({ stdout: probeJson() }));

    await expect(service.probe('http://x/video')).resolves.toEqual({
      durationSeconds: 3.021,
      width: 1280,
      height: 720,
      videoCodec: 'h264',
      audioCodec: 'aac',
      bitrate: 812345,
      container: 'mp4',
    });
  });

  it('returns audioCodec null when there is no audio stream', async () => {
    spawnMock.mockReturnValue(
      fakeProcess({
        stdout: probeJson({
          streams: [
            { codec_type: 'video', codec_name: 'h264', width: 2, height: 2 },
          ],
        }),
      }),
    );

    const result = await service.probe('http://x/video');

    expect(result.audioCodec).toBeNull();
    expect(result.videoCodec).toBe('h264');
  });

  it('detects WebM', async () => {
    spawnMock.mockReturnValue(
      fakeProcess({
        stdout: probeJson({
          format: { format_name: 'matroska,webm', duration: '1.0' },
        }),
      }),
    );

    const result = await service.probe('http://x/video');

    expect(result.container).toBe('webm');
    expect(result.bitrate).toBeNull();
  });

  it.each([
    ['avi', {}],
    ['mov,mp4,m4a,3gp,3g2,mj2', { tags: { major_brand: 'qt  ' } }],
  ])('rejects unsupported container %s', async (formatName, extra) => {
    spawnMock.mockReturnValue(
      fakeProcess({
        stdout: probeJson({
          format: { format_name: formatName, duration: '1', ...extra },
        }),
      }),
    );

    await expect(service.probe('http://x/video')).rejects.toBeInstanceOf(
      UnsupportedMediaError,
    );
  });

  it('rejects with the process stderr when ffprobe exits non-zero', async () => {
    spawnMock.mockReturnValue(
      fakeProcess({ stderr: 'Invalid data found', code: 1 }),
    );

    const error = (await service
      .probe('http://x/video')
      .catch((e: unknown) => e)) as MediaToolError;

    expect(error).toBeInstanceOf(MediaToolError);
    expect(error.stderr).toContain('Invalid data found');
    expect(error.exitCode).toBe(1);
  });

  it('rejects when the binary cannot be spawned', async () => {
    spawnMock.mockReturnValue(
      fakeProcess({ spawnError: new Error('spawn ffprobe ENOENT') }),
    );

    await expect(service.probe('x')).rejects.toBeInstanceOf(MediaToolError);
  });

  it('passes the source as one array argument, without a shell', async () => {
    spawnMock.mockReturnValue(fakeProcess({ stdout: probeJson() }));
    const hostile = 'http://x/a; rm -rf /';

    await service.probe(hostile);

    const [tool, args, options] = spawnMock.mock.calls[0];
    expect(tool).toBe('ffprobe');
    expect(args[args.length - 1]).toBe(hostile);
    expect(options.shell).toBeUndefined();
  });
});

describe('MediaToolsService.extractFrame', () => {
  it('returns the ffmpeg stdout bytes as the frame', async () => {
    spawnMock.mockReturnValue(
      fakeProcess({ stdout: Buffer.from([0xff, 0xd8, 0x01]) }),
    );

    const frame = await new MediaToolsService().extractFrame('src', 0.3);

    expect(frame[0]).toBe(0xff);
    expect(spawnMock.mock.calls.at(-1)![1]).toEqual(
      expect.arrayContaining(['-ss', '0.3', '-i', 'src']),
    );
  });
});
