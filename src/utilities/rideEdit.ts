/**
 * What a driver may change on a published ride, and how. Pure: no database, so
 * every rule is unit-tested; the repository then applies the result atomically.
 *
 * The route is never editable here (a new route is a new ride: cancel and
 * publish again). Once anyone has booked, the price and the day are locked,
 * because passengers paid that price for that day; the time, car and note can
 * still change, and the seats can't drop below what is booked.
 */

export interface RideChanges {
  rideDate: string; // the new day; only its YYYY-MM-DD part counts
  rideTime: string; // "06:30 AM"
  numSeats: number; // seats offered in total, booked ones included
  pricePerSeat: number;
  car: string;
  additionalInfo: string;
}

export interface CurrentRide {
  rideDate: Date | string;
  rideTime: string;
  numSeats: number; // as stored: seats still free
  pricePerSeat: number;
  status: string;
  passengers: unknown[];
}

export interface RideUpdate {
  rideDate: Date;
  rideTime: string;
  numSeats: number; // seats still free after the edit
  pricePerSeat: number;
  car: string;
  additionalInfo: string;
}

export type EditPlan =
  | { ok: true; update: RideUpdate; booked: number; scheduleChanged: boolean }
  | { ok: false; reason: 'conflict' | 'invalid'; message: string };

const MAX_SEATS = 8;
const TIME = /^(0?[1-9]|1[0-2]):[0-5]\d (AM|PM)$/;

const utcDay = (value: Date | string): string | null => {
  const day = typeof value === 'string' ? value.split('T')[0] : value.toISOString().slice(0, 10);
  const date = new Date(`${day}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

const invalid = (message: string): EditPlan => ({ ok: false, reason: 'invalid', message });
const conflict = (message: string): EditPlan => ({ ok: false, reason: 'conflict', message });

export function planRideEdit(
  current: CurrentRide,
  changes: RideChanges,
  now = new Date(),
): EditPlan {
  // Ride days are a calendar day at UTC midnight; anything before today's UTC
  // date has gone. (India is ahead of UTC, so this errs a few hours lenient.)
  const today = now.toISOString().slice(0, 10);
  const currentDay = utcDay(current.rideDate);
  if (current.status === 'cancelled') return conflict('This ride is cancelled');
  if (!currentDay || currentDay < today) return conflict('This ride has already left');

  const day = utcDay(changes.rideDate);
  const booked = current.passengers.length;
  const { numSeats, pricePerSeat } = changes;
  const car = changes.car?.trim() ?? '';

  if (!day) return invalid('Pick a valid day');
  if (day < today) return invalid('Pick a day from today on');
  if (!TIME.test(changes.rideTime ?? '')) return invalid('Time must look like 06:30 AM');
  if (!Number.isInteger(numSeats) || numSeats < 1 || numSeats > MAX_SEATS)
    return invalid(`Seats must be between 1 and ${MAX_SEATS}`);
  if (!(pricePerSeat > 0)) return invalid('Price per seat must be more than 0');
  if (!car) return invalid('Say which car you are driving');

  if (numSeats < booked) return invalid(`${booked} seats are booked, so offer at least ${booked}`);
  if (booked > 0 && pricePerSeat !== current.pricePerSeat)
    return invalid('The price is fixed once someone has booked');
  if (booked > 0 && day !== currentDay) return invalid('The day is fixed once someone has booked');

  return {
    ok: true,
    booked,
    scheduleChanged: day !== currentDay || changes.rideTime !== current.rideTime,
    update: {
      rideDate: new Date(`${day}T00:00:00.000Z`),
      rideTime: changes.rideTime,
      numSeats: numSeats - booked,
      pricePerSeat,
      car,
      additionalInfo: changes.additionalInfo?.trim() ?? '',
    },
  };
}
