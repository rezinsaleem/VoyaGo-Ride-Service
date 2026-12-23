import { describe, expect, it } from 'vitest';
import { bookingCancelledMail, dayText, rideChangedMails } from '../src/utilities/notices';

const ride = {
  start_address: 'Kochi',
  end_address: 'Bengaluru',
  rideDate: new Date('2030-05-10T00:00:00.000Z'),
  rideTime: '06:30 AM',
  car: 'Swift',
  additionalInfo: 'No smoking',
};
const passengers = [
  { name: 'Arjun', email: 'arjun@example.com' },
  { name: 'Arjun', email: 'arjun@example.com' }, // a second seat
  { name: 'Meera', email: 'meera@example.com' },
  { name: 'No mail' },
];

describe('dayText', () => {
  it('reads the stored day in UTC', () => expect(dayText(ride.rideDate)).toBe('Fri 10 May'));
});

describe('rideChangedMails', () => {
  it('sends one email per passenger, not per seat', () => {
    const mails = rideChangedMails(ride, { ...ride, rideTime: '07:15 AM' }, passengers, 'Anjali');
    expect(mails.map((m) => m.to)).toEqual(['arjun@example.com', 'meera@example.com']);
    expect(mails[0].subject).toBe('Your ride to Bengaluru has changed');
    expect(mails[0].text).toContain('Anjali changed the ride');
    expect(mails[0].text).toContain(
      'It now leaves on Fri 10 May at 07:15 AM (was Fri 10 May at 06:30 AM).',
    );
  });

  it('lists every change that matters to a passenger', () => {
    const [mail] = rideChangedMails(
      ride,
      { ...ride, car: 'Innova', additionalInfo: '' },
      passengers.slice(0, 1),
    );
    expect(mail.text).toContain('The car is now Innova (was Swift).');
    expect(mail.text).toContain('The driver removed their note.');
    expect(mail.text).not.toContain('It now leaves');
  });

  it('stays quiet when nothing a passenger booked changed', () => {
    expect(rideChangedMails(ride, { ...ride, additionalInfo: ' No smoking ' }, passengers)).toEqual(
      [],
    );
  });
});

describe('bookingCancelledMail', () => {
  const driver = { name: 'Anjali', email: 'anjali@example.com' };

  it('tells the driver the seats are back on sale and the earnings go back', () => {
    const mail = bookingCancelledMail(ride, driver, 'Arjun', 2, 3, true)!;
    expect(mail.to).toBe('anjali@example.com');
    expect(mail.subject).toBe('Arjun cancelled their booking');
    expect(mail.text).toContain(
      'Arjun cancelled 2 seats on your ride from Kochi to Bengaluru on Fri 10 May at 06:30 AM.',
    );
    expect(mail.text).toContain('your earnings from those seats come off your wallet');
    expect(mail.text).toContain('The seats are back on sale: 3 seats now free.');
  });

  it('says the driver keeps the money for a late cancellation', () => {
    const mail = bookingCancelledMail(ride, driver, 'Arjun', 1, 1, false)!;
    expect(mail.text).toContain('there is no refund and you keep your earnings');
    expect(mail.text).toContain('The seat is back on sale: 1 seat now free.');
  });

  it('is null without the driver’s email', () =>
    expect(bookingCancelledMail(ride, { name: 'Anjali' }, 'Arjun', 1, 1, true)).toBeNull());
});
