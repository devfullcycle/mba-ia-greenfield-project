/**
 * Splits a file into multipart upload parts: every part has `partSizeBytes`
 * except the last, which holds the remainder. Part numbers start at 1, as in
 * S3 UploadPart.
 *
 * @param {number} sizeBytes total file size
 * @param {number} partSizeBytes size of every part except the last
 * @returns {{ partNumber: number, offset: number, size: number }[]}
 */
export function planParts(sizeBytes, partSizeBytes) {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
    throw new RangeError(`sizeBytes must be a positive integer, got ${sizeBytes}`);
  }
  if (!Number.isSafeInteger(partSizeBytes) || partSizeBytes < 1) {
    throw new RangeError(
      `partSizeBytes must be a positive integer, got ${partSizeBytes}`,
    );
  }

  const parts = [];
  for (let offset = 0; offset < sizeBytes; offset += partSizeBytes) {
    parts.push({
      partNumber: parts.length + 1,
      offset,
      size: Math.min(partSizeBytes, sizeBytes - offset),
    });
  }
  return parts;
}

/**
 * Splits `items` into consecutive batches of at most `batchSize`.
 *
 * @template T
 * @param {T[]} items
 * @param {number} batchSize
 * @returns {T[][]}
 */
export function chunk(items, batchSize) {
  const batches = [];
  for (let i = 0; i < items.length; i += batchSize) {
    batches.push(items.slice(i, i + batchSize));
  }
  return batches;
}
