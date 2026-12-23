import { clockMinutes } from './schedule';

/** VoyaGo serves India: ride days and times are Indian Standard Time (UTC+5:30). */
export const IST_OFFSET_MINUTES = 330;
/** A passenger who cancels at least this long before departure is refunded in full. */
export const FREE_CANCELLATION_HOURS = 24;

/**
 * The moment a ride leaves: its calendar day (stored at UTC midnight) at its
 * "06:30 AM" time, read as Indian time. Null if the time can't be read.
 */
export function departureOf(rideDate: Date | string, rideTime: string): Date | null {
  const day = new Date(rideDate);
  const minutes = clockMinutes(rideTime);
  if (Number.isNaN(day.getTime()) || minutes === null) return null;
  const midnightUtc = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  return new Date(midnightUtc + (minutes - IST_OFFSET_MINUTES) * 60_000);
}

/**
 * What cancelling a booking now means. A passenger may cancel until departure;
 * the refund is full up to FREE_CANCELLATION_HOURS before it, and none after.
 */
export function cancellationTerms(rideDate: Date | string, rideTime: string, now = new Date()) {
  const departure = departureOf(rideDate, rideTime);
  if (!departure) return { departed: false, refundable: false, refundableUntil: null };
  const refundableUntil = new Date(departure.getTime() - FREE_CANCELLATION_HOURS * 3600_000);
  return {
    departed: now >= departure,
    refundable: now <= refundableUntil,
    refundableUntil,
  };
}
