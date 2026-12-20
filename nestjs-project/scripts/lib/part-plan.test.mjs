// Run on the host: node --test scripts/lib/part-plan.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chunk, planParts } from './part-plan.mjs';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const PART_SIZE = 16 * MiB;

describe('planParts', () => {
  it('splits 10 GiB into 640 parts of 16 MiB', () => {
    const parts = planParts(10 * GiB, PART_SIZE);

    assert.equal(parts.length, 640);
    assert.ok(parts.every((p) => p.size === PART_SIZE));
    assert.deepEqual(parts[0], { partNumber: 1, offset: 0, size: PART_SIZE });
    assert.deepEqual(parts[639], {
      partNumber: 640,
      offset: 639 * PART_SIZE,
      size: PART_SIZE,
    });
  });

  it('makes the last part smaller when the size is not a multiple', () => {
    const size = 50 * MiB + 123;

    const parts = planParts(size, PART_SIZE);

    assert.equal(parts.length, 4);
    assert.deepEqual(parts.map((p) => p.size), [
      PART_SIZE,
      PART_SIZE,
      PART_SIZE,
      2 * MiB + 123,
    ]);
    assert.equal(
      parts.reduce((total, p) => total + p.size, 0),
      size,
    );
  });

  it('uses a single part for a file smaller than the part size', () => {
    assert.deepEqual(planParts(1000, PART_SIZE), [
      { partNumber: 1, offset: 0, size: 1000 },
    ]);
  });

  it('rejects invalid sizes', () => {
    assert.throws(() => planParts(0, PART_SIZE), RangeError);
    assert.throws(() => planParts(1.5, PART_SIZE), RangeError);
    assert.throws(() => planParts(100, 0), RangeError);
  });
});

describe('chunk', () => {
  it('splits 640 part numbers into batches of at most 100', () => {
    const batches = chunk(
      Array.from({ length: 640 }, (_, i) => i + 1),
      100,
    );

    assert.equal(batches.length, 7);
    assert.equal(batches[6].length, 40);
    assert.equal(batches[6][39], 640);
  });
});
