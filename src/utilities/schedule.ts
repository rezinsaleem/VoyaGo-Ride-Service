/** A driver's existing ride on the same day, as far as the schedule check needs it. */
export interface ScheduledRide {
  rideTime: string;
  duration: string;
}

/** Rest a driver needs between two rides. */
export const GAP_MINUTES = 120;

/** "02:30 PM", "2:30 pm" or "14:30" as minutes after midnight; null if unreadable. */
export function clockMinutes(text: string): number | null {
  const m = text?.trim().match(/^(\d{1,2}):(\d{2})\s*(?:([ap])\.?\s*m\.?)?$/i);
  if (!m) return null;
  let hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (m[3]) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0);
  }
  return hours > 23 || minutes > 59 ? null : hours * 60 + minutes;
}

/** Google's duration text ("45 mins", "6 hours 2 mins", "1 day 3 hours") in minutes. */
export function durationMinutes(text: string): number {
  const units: Record<string, number> = { day: 1440, hour: 60, hr: 60, min: 1 };
  let total = 0;
  for (const [, n, unit] of text?.matchAll(/(\d+)\s*(day|hour|hr|min)/gi) ?? []) {
    total += Number(n) * units[unit.toLowerCase()];
  }
  return total;
}

/**
 * True when a ride at `rideTime` lasting `duration` would overlap one of the
 * driver's other rides that day, counting a two-hour gap on either side: a
 * driver can't be on two rides at once, before or after.
 */
export function clashesWith(
  existing: ScheduledRide[],
  rideTime: string,
  duration: string,
): boolean {
  const start = clockMinutes(rideTime);
  if (start === null) return false;
  const end = start + durationMinutes(duration);
  return existing.some((ride) => {
    const otherStart = clockMinutes(ride.rideTime);
    if (otherStart === null) return false;
    const otherEnd = otherStart + durationMinutes(ride.duration);
    return start < otherEnd + GAP_MINUTES && otherStart < end + GAP_MINUTES;
  });
}
