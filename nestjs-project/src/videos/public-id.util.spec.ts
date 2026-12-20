import { PUBLIC_ID_LENGTH } from './videos.constants';
import { generatePublicId } from './public-id.util';

describe('generatePublicId', () => {
  it('should return 11 characters from the base64url alphabet', () => {
    const publicId = generatePublicId();

    expect(publicId).toHaveLength(PUBLIC_ID_LENGTH);
    expect(publicId).toMatch(/^[A-Za-z0-9_-]{11}$/);
  });

  it('should return distinct values on successive calls', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => generatePublicId()));

    expect(ids.size).toBe(1000);
  });
});
