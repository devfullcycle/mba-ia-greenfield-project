/**
 * Builds an RFC 6266 `attachment` Content-Disposition value with an ASCII
 * fallback (`filename`) and the exact UTF-8 name (`filename*`, RFC 5987).
 */
export function buildAttachmentDisposition(fileName: string): string {
  const asciiFallback =
    fileName
      .normalize('NFKD')
      .replace(/[^\x20-\x7e]/g, '')
      .replace(/["\\]/g, '')
      .trim() || 'video';
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
