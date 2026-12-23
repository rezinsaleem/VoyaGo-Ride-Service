/**
 * Emails telling one side of a booking that the other side changed it. Pure:
 * they only build the text, so every case is unit-tested; the use case sends.
 */

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

interface Trip {
  start_address: string;
  end_address: string;
  rideDate: Date | string;
  rideTime: string;
}

interface Details extends Trip {
  car: string;
  additionalInfo?: string;
}

interface Person {
  name?: string;
  email?: string;
}

/** "Fri 25 Dec": ride days are stored at UTC midnight, so read them in UTC. */
export const dayText = (rideDate: Date | string) =>
  new Date(rideDate).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

const tripText = (t: Trip) =>
  `from ${t.start_address} to ${t.end_address} on ${dayText(t.rideDate)} at ${t.rideTime}`;

const seatText = (n: number) => `${n} seat${n === 1 ? '' : 's'}`;

/**
 * The driver edited a booked ride. Each passenger who changed what they booked
 * (day, time, car or note) gets one email, however many seats they hold.
 * Nothing is sent when only free seats changed.
 */
export function rideChangedMails(
  before: Details,
  after: Details,
  passengers: Person[],
  driverName = 'Your driver',
): Mail[] {
  const changes: string[] = [];
  const oldDay = dayText(before.rideDate);
  const newDay = dayText(after.rideDate);
  if (oldDay !== newDay || before.rideTime !== after.rideTime) {
    changes.push(
      `- It now leaves on ${newDay} at ${after.rideTime} (was ${oldDay} at ${before.rideTime}).`,
    );
  }
  if (before.car !== after.car) {
    changes.push(`- The car is now ${after.car} (was ${before.car}).`);
  }
  const oldNote = before.additionalInfo?.trim() ?? '';
  const newNote = after.additionalInfo?.trim() ?? '';
  if (oldNote !== newNote) {
    changes.push(
      newNote ? `- New note from the driver: "${newNote}"` : '- The driver removed their note.',
    );
  }
  if (changes.length === 0) return [];

  const seen = new Set<string>();
  const mails: Mail[] = [];
  for (const p of passengers) {
    if (!p.email || seen.has(p.email)) continue;
    seen.add(p.email);
    mails.push({
      to: p.email,
      subject: `Your ride to ${after.end_address} has changed`,
      text:
        `Hello ${p.name ?? 'there'},\n\n` +
        `${driverName} changed the ride you booked from ${after.start_address} ` +
        `to ${after.end_address}:\n\n${changes.join('\n')}\n\n` +
        `If this no longer works for you, you can cancel your booking under ` +
        `Profile, Trips. Cancelling at least 24 hours before departure gets ` +
        `you a full refund.\n\nVoyaGo Team`,
    });
  }
  return mails;
}

/** A passenger cancelled: tell the driver which seats are free again and what happened to the money. */
export function bookingCancelledMail(
  ride: Trip,
  driver: Person,
  passengerName: string,
  seatsReleased: number,
  seatsLeft: number,
  refunded: boolean,
): Mail | null {
  if (!driver.email) return null;
  const money = refunded
    ? `They cancelled at least 24 hours before departure, so they get a full refund ` +
      `and your earnings from ${seatsReleased === 1 ? 'that seat' : 'those seats'} come off your wallet.`
    : `They cancelled less than 24 hours before departure, so there is no refund ` +
      `and you keep your earnings.`;
  return {
    to: driver.email,
    subject: `${passengerName} cancelled their booking`,
    text:
      `Hello ${driver.name ?? 'there'},\n\n` +
      `${passengerName} cancelled ${seatText(seatsReleased)} on your ride ${tripText(ride)}.\n\n` +
      `${money}\n\n` +
      `${seatsReleased === 1 ? 'The seat is' : 'The seats are'} back on sale: ` +
      `${seatText(seatsLeft)} now free.\n\nVoyaGo Team`,
  };
}
