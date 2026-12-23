import { describe, expect, it } from 'vitest';
import { clashesWith, clockMinutes, durationMinutes } from '../src/utilities/schedule';

describe('clockMinutes', () => {
  it('reads 12-hour and 24-hour times', () => {
    expect(clockMinutes('06:30 AM')).toBe(390);
    expect(clockMinutes('12:15 PM')).toBe(735);
    expect(clockMinutes('12:15 AM')).toBe(15);
    expect(clockMinutes('2:30 pm')).toBe(870);
    expect(clockMinutes('14:30')).toBe(870);
    expect(clockMinutes('noon')).toBeNull();
  });
});

describe('durationMinutes', () => {
  it('reads Google duration text', () => {
    expect(durationMinutes('45 mins')).toBe(45);
    expect(durationMinutes('6 hours 2 mins')).toBe(362);
    expect(durationMinutes('1 day 3 hours')).toBe(1620);
  });
});

describe('clashesWith', () => {
  const afternoon = [{ rideTime: '01:00 PM', duration: '2 hours' }]; // 1-3 PM

  it('refuses a ride that starts within two hours of another ending', () => {
    expect(clashesWith(afternoon, '04:00 PM', '1 hour')).toBe(true);
  });
  it('refuses a ride that would end within two hours of another starting', () => {
    expect(clashesWith(afternoon, '10:30 AM', '1 hour')).toBe(true); // ends 11:30, next at 1
    expect(clashesWith(afternoon, '10:00 AM', '1 hour')).toBe(false); // exactly two hours is enough
  });
  it('allows a ride earlier in the day with enough rest before the next', () => {
    expect(clashesWith(afternoon, '07:00 AM', '2 hours')).toBe(false); // ends 9, next at 1
  });
  it('allows a ride later in the day with enough rest after', () => {
    expect(clashesWith(afternoon, '05:00 PM', '2 hours')).toBe(false);
  });
  it('allows anything when the driver has no other ride that day', () => {
    expect(clashesWith([], '01:00 PM', '2 hours')).toBe(false);
  });
});
