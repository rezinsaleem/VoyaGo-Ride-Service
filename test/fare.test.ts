import { describe, expect, it } from 'vitest';
import { splitFare } from '../src/utilities/fare';

describe('splitFare', () => {
  it('keeps 7% for the platform and the rest for the driver', () => {
    expect(splitFare(79000)).toEqual({ total: 790, platform: 55, driver: 735 });
  });
  it('always adds back up to what the passenger paid, for whole rupees', () => {
    for (const rupees of [250, 333, 720, 999]) {
      const { total, platform, driver } = splitFare(rupees * 100);
      expect(platform + driver).toBe(total);
    }
  });
});
