import { generatePublicId } from './public-id.util';

describe('generatePublicId', () => {
  it('returns 11 base62 characters', () => {
    const id = generatePublicId();

    expect(id).toHaveLength(11);
    expect(id).toMatch(/^[0-9A-Za-z]{11}$/);
  });

  it('returns distinct values across many calls', () => {
    const ids = new Set(Array.from({ length: 1000 }, generatePublicId));

    expect(ids.size).toBe(1000);
  });
});
