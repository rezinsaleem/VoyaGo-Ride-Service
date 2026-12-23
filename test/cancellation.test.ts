import { describe, expect, it } from 'vitest';
import { cancellationTerms, departureOf } from '../src/utilities/cancellation';

const DAY = new Date('2030-05-10T00:00:00.000Z'); // 10 May, as stored

describe('departureOf', () => {
  it('reads the day and time as Indian time', () => {
    // 06:30 IST on 10 May is 01:00 UTC.
    expect(departureOf(DAY, '06:30 AM')?.toISOString()).toBe('2030-05-10T01:00:00.000Z');
    // 02:00 AM IST is still the previous evening in UTC.
    expect(departureOf(DAY, '02:00 AM')?.toISOString()).toBe('2030-05-09T20:30:00.000Z');
  });
  it('is null for an unreadable time', () => expect(departureOf(DAY, 'soon')).toBeNull());
});

describe('cancellationTerms', () => {
  const at = (iso: string) => cancellationTerms(DAY, '06:30 AM', new Date(iso));

  it('refunds in full up to exactly 24 hours before departure', () => {
    expect(at('2030-05-08T12:00:00.000Z')).toMatchObject({ departed: false, refundable: true });
    expect(at('2030-05-09T01:00:00.000Z')).toMatchObject({ refundable: true }); // exactly 24h
  });
  it('still lets the passenger cancel inside 24 hours, without a refund', () => {
    expect(at('2030-05-09T01:01:00.000Z')).toMatchObject({ departed: false, refundable: false });
  });
  it('counts the ride as gone from its departure on', () => {
    expect(at('2030-05-10T01:00:00.000Z')).toMatchObject({ departed: true, refundable: false });
  });
});
