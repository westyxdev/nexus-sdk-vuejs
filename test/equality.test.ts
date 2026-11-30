import { describe, expect, it } from 'vitest';
import { sameValue } from '../src/equality';

describe('sameValue', () => {
  it('compares bigints by value, at any depth and in any key order', () => {
    expect(sameValue({ a: 1n, b: [2n] }, { b: [2n], a: 1n })).toBe(true);
    expect(sameValue({ a: 1n }, { a: 2n })).toBe(false);
  });

  it('keeps array order significant', () => {
    expect(sameValue([1, 2], [2, 1])).toBe(false);
    expect(sameValue([1, [2, 3]], [1, [2, 3]])).toBe(true);
  });

  it('tells an absent key from one holding undefined', () => {
    expect(sameValue({ a: undefined }, {})).toBe(false);
    expect(sameValue({}, { a: undefined })).toBe(false);
  });

  it('treats NaN as equal to itself, and an array as different from an indexed object', () => {
    expect(sameValue(NaN, NaN)).toBe(true);
    expect(sameValue([1], { 0: 1 })).toBe(false);
  });

  it('tells null and primitives apart from objects', () => {
    expect(sameValue(null, {})).toBe(false);
    expect(sameValue({ a: null }, { a: {} })).toBe(false);
    expect(sameValue('1', 1)).toBe(false);
    expect(sameValue([1, 2], [1, 2, 3])).toBe(false);
    expect(sameValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });
});
