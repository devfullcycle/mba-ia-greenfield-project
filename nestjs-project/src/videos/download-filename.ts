const MAX_FILE_NAME_LENGTH = 255;
const MAX_EXTENSION_LENGTH = 10;

/**
 * Cleans a file name sent by the client: keeps only the last path segment,
 * drops control characters and quotes, and caps the length. Returns null when
 * nothing usable is left.
 */
export function sanitizeOriginalFileName(
  raw: string | undefined,
): string | null {
  if (raw === undefined) {
    return null;
  }
  const lastSegment = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = lastSegment
    // eslint-disable-next-line no-control-regex -- control characters are exactly what is being removed
    .replace(/[\u0000-\u001f\u007f"]/g, '')
    .trim()
    .slice(0, MAX_FILE_NAME_LENGTH);
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? null : cleaned;
}

/** Name of the file the user saves: `{name}-{publicId}{.ext}`, or `{publicId}` alone. */
export function buildDownloadFilename(
  publicId: string,
  originalFileName: string | null,
): string {
  if (originalFileName === null) {
    return publicId;
  }
  const dot = originalFileName.lastIndexOf('.');
  const hasExtension = dot > 0 && dot < originalFileName.length - 1;
  const name = hasExtension ? originalFileName.slice(0, dot) : originalFileName;
  const rawExtension = hasExtension ? originalFileName.slice(dot + 1) : '';
  const extension =
    /^[A-Za-z0-9]+$/.test(rawExtension) &&
    rawExtension.length <= MAX_EXTENSION_LENGTH
      ? `.${rawExtension.toLowerCase()}`
      : '';
  const base = hasExtension && extension === '' ? originalFileName : name;
  return `${base.trim()}-${publicId}${extension}`;
}

/**
 * `Content-Disposition: attachment` header value. It carries a plain ASCII
 * `filename` for old clients and the real name in `filename*` (RFC 5987), so
 * accents and other characters survive.
 */
export function buildContentDisposition(filename: string): string {
  const asciiFallback = filename
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/\\/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
