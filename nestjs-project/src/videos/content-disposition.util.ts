/**
 * `attachment` Content-Disposition for a user-supplied filename (RFC 6266):
 * an ASCII-safe `filename` for old clients plus the exact name, UTF-8
 * percent-encoded, in `filename*`.
 */
export function attachmentContentDisposition(filename: string): string {
  const asciiFallback = filename
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
