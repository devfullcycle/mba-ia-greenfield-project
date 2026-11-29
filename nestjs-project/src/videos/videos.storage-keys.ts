/** Storage keys for a video's objects. Both the API and the worker build keys here. */
export function buildOriginalKey(publicId: string): string {
  return `videos/${publicId}/original`;
}

export function buildThumbnailKey(publicId: string): string {
  return `videos/${publicId}/thumbnail.jpg`;
}
