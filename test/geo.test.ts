import { describe, expect, it } from 'vitest';
import { distanceKm, isValidLatLng, toPoint, utcDayRange } from '../src/utilities/geo';

describe('toPoint', () => {
  it('uses GeoJSON [lng, lat] order', () => {
    expect(toPoint({ lat: 9.93, lng: 76.26 })).toEqual({
      type: 'Point',
      coordinates: [76.26, 9.93],
    });
  });
});

describe('isValidLatLng', () => {
  it.each([
    [{ lat: 0, lng: 0 }, true],
    [{ lat: 90, lng: -180 }, true],
    [{ lat: 90.1, lng: 0 }, false],
    [{ lat: 0, lng: 180.5 }, false],
    [{ lat: Number.NaN, lng: 0 }, false],
    [{ lat: Infinity, lng: 0 }, false],
    [{ lat: '9.9' as unknown as number, lng: 76 }, false],
    [{ lng: 76 }, false],
  ])('%j -> %s', (point, expected) => {
    expect(isValidLatLng(point)).toBe(expected);
  });
});

describe('distanceKm', () => {
  it('is zero for the same point', () => {
    expect(distanceKm({ lat: 10, lng: 76 }, { lat: 10, lng: 76 })).toBe(0);
  });

  it('matches the known Kochi to Thrissur great-circle distance (~66 km)', () => {
    const d = distanceKm({ lat: 9.9312, lng: 76.2673 }, { lat: 10.5276, lng: 76.2144 });
    expect(d).toBeGreaterThan(65);
    expect(d).toBeLessThan(68);
  });

  it('is symmetric and rounded to 0.1 km', () => {
    const a = { lat: 12.9716, lng: 77.5946 };
    const b = { lat: 13.0827, lng: 80.2707 };
    expect(distanceKm(a, b)).toBe(distanceKm(b, a));
    expect(Number.isInteger(distanceKm(a, b) * 10)).toBe(true);
  });
});

describe('utcDayRange', () => {
  it('spans one UTC day from a date or ISO timestamp', () => {
    for (const input of ['2026-03-01', '2026-03-01T18:45:00.000Z']) {
      const r = utcDayRange(input)!;
      expect(r.start.toISOString()).toBe('2026-03-01T00:00:00.000Z');
      expect(r.end.toISOString()).toBe('2026-03-02T00:00:00.000Z');
    }
  });

  it('crosses month and year ends', () => {
    expect(utcDayRange('2026-12-31')!.end.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('returns null for an invalid date', () => {
    expect(utcDayRange('not-a-date')).toBeNull();
    expect(utcDayRange('')).toBeNull();
  });
});
