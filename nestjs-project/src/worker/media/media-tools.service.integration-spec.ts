import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UnsupportedMediaError } from './media-tools.errors';
import { MediaToolsService } from './media-tools.service';
import { describeWithFfmpeg } from '../../test/describe-with-ffmpeg';

/** Requires ffmpeg/ffprobe: run inside the `video-worker` container. */
describeWithFfmpeg('MediaToolsService (integration)', () => {
  const service = new MediaToolsService();
  let dir: string;
  let withAudio: string;
  let withoutAudio: string;
  let avi: string;

  const ffmpeg = (...args: string[]) =>
    execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
  const video = [
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=3:size=320x240:rate=25',
  ];
  const audio = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'media-it-'));
    withAudio = join(dir, 'with-audio.mp4');
    withoutAudio = join(dir, 'no-audio.mp4');
    avi = join(dir, 'clip.avi');
    ffmpeg(...video, ...audio, '-pix_fmt', 'yuv420p', '-shortest', withAudio);
    ffmpeg(...video, '-an', '-pix_fmt', 'yuv420p', withoutAudio);
    ffmpeg(...video, '-c:v', 'mpeg4', avi);
  }, 60000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('probes an MP4 with audio', async () => {
    const result = await service.probe(withAudio);

    expect(result.durationSeconds).toBeGreaterThan(2.5);
    expect(result.durationSeconds).toBeLessThan(3.5);
    expect(result.width).toBe(320);
    expect(result.height).toBe(240);
    expect(result.videoCodec).toBe('h264');
    expect(result.audioCodec).toEqual(expect.any(String));
    expect(result.container).toBe('mp4');
  });

  it('returns audioCodec null for an MP4 without audio', async () => {
    const result = await service.probe(withoutAudio);

    expect(result.audioCodec).toBeNull();
  });

  it('rejects a file that is not MP4/WebM', async () => {
    await expect(service.probe(avi)).rejects.toBeInstanceOf(
      UnsupportedMediaError,
    );
  });

  it('extracts a JPEG frame', async () => {
    const frame = await service.extractFrame(withAudio, 0.3);

    expect(frame[0]).toBe(0xff);
    expect(frame[1]).toBe(0xd8);
  });

  describe('withLocalCopy', () => {
    let server: Server;
    let url: string;

    beforeAll(async () => {
      server = createServer((_req, res) => {
        res.setHeader('content-type', 'video/mp4');
        res.end(readFileSync(withAudio));
      });
      await new Promise<void>((resolve) => server.listen(0, resolve));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v`;
    });

    afterAll(() => new Promise((resolve) => server.close(resolve)));

    it('downloads to a temp file, passes its path and removes it afterwards', async () => {
      let seenPath = '';

      const result = await service.withLocalCopy(url, async (path) => {
        seenPath = path;
        expect(existsSync(path)).toBe(true);
        return service.probe(path);
      });

      expect(result.container).toBe('mp4');
      expect(existsSync(seenPath)).toBe(false);
      expect(readdirSync(tmpdir()).some((d) => seenPath.includes(d))).toBe(
        false,
      );
    });

    it('removes the temp file even when fn throws', async () => {
      let seenPath = '';

      await expect(
        service.withLocalCopy(url, (path) => {
          seenPath = path;
          return Promise.reject(new Error('boom'));
        }),
      ).rejects.toThrow('boom');

      expect(existsSync(seenPath)).toBe(false);
    });
  });
});
