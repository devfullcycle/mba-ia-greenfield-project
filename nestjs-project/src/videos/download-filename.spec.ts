import {
  buildContentDisposition,
  buildDownloadFilename,
  sanitizeOriginalFileName,
} from './download-filename';

describe('sanitizeOriginalFileName', () => {
  it('returns null when no name is sent or nothing usable is left', () => {
    expect(sanitizeOriginalFileName(undefined)).toBeNull();
    expect(sanitizeOriginalFileName('   ')).toBeNull();
    expect(sanitizeOriginalFileName('..')).toBeNull();
    expect(sanitizeOriginalFileName('a/b/')).toBeNull();
  });

  it('keeps only the last path segment, with either separator', () => {
    expect(sanitizeOriginalFileName('/tmp/uploads/holiday.mp4')).toBe(
      'holiday.mp4',
    );
    expect(sanitizeOriginalFileName('C:\\Users\\me\\holiday.mp4')).toBe(
      'holiday.mp4',
    );
  });

  it('removes quotes and control characters and trims', () => {
    expect(sanitizeOriginalFileName('  my "best"\u0000 clip.mp4 ')).toBe(
      'my best clip.mp4',
    );
  });

  it('caps the length at 255 characters', () => {
    expect(sanitizeOriginalFileName('a'.repeat(400))).toHaveLength(255);
  });
});

describe('buildDownloadFilename', () => {
  it('uses the public id alone when there is no original name', () => {
    expect(buildDownloadFilename('abc123', null)).toBe('abc123');
  });

  it('builds {name}-{publicId}.{extension} and lower-cases the extension', () => {
    expect(buildDownloadFilename('abc123', 'holiday.MP4')).toBe(
      'holiday-abc123.mp4',
    );
  });

  it('keeps dots inside the name and splits only at the last one', () => {
    expect(buildDownloadFilename('abc123', 'my.clip.v2.mov')).toBe(
      'my.clip.v2-abc123.mov',
    );
  });

  it('adds no extension when the name has none', () => {
    expect(buildDownloadFilename('abc123', 'holiday')).toBe('holiday-abc123');
    expect(buildDownloadFilename('abc123', '.hidden')).toBe('.hidden-abc123');
  });

  it('does not treat an odd suffix as an extension', () => {
    expect(buildDownloadFilename('abc123', 'notes.not an ext')).toBe(
      'notes.not an ext-abc123',
    );
  });
});

describe('buildContentDisposition', () => {
  it('writes a plain filename and the UTF-8 encoded one', () => {
    expect(buildContentDisposition('holiday-abc123.mp4')).toBe(
      `attachment; filename="holiday-abc123.mp4"; filename*=UTF-8''holiday-abc123.mp4`,
    );
  });

  it('keeps accents in filename* and replaces them in the ASCII fallback', () => {
    expect(buildContentDisposition('Férias 2026-abc123.mp4')).toBe(
      `attachment; filename="F_rias 2026-abc123.mp4"; filename*=UTF-8''F%C3%A9rias%202026-abc123.mp4`,
    );
  });

  it('escapes characters that encodeURIComponent leaves alone', () => {
    expect(buildContentDisposition("a'b(c)*.mp4")).toContain(
      "filename*=UTF-8''a%27b%28c%29%2A.mp4",
    );
  });
});
