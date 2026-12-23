import { describe, expect, it } from 'vitest';
import { CurrentRide, RideChanges, planRideEdit } from '../src/utilities/rideEdit';

const NOW = new Date('2030-05-09T12:00:00.000Z');
const ride = (o: Partial<CurrentRide> = {}): CurrentRide => ({
  rideDate: new Date('2030-05-10T00:00:00.000Z'),
  rideTime: '09:00 AM',
  numSeats: 3,
  pricePerSeat: 300,
  status: 'available',
  passengers: [],
  ...o,
});
const changes = (o: Partial<RideChanges> = {}): RideChanges => ({
  rideDate: '2030-05-10',
  rideTime: '09:00 AM',
  numSeats: 3,
  pricePerSeat: 300,
  car: 'Swift',
  additionalInfo: '',
  ...o,
});
const booked = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}` }));

describe('planRideEdit', () => {
  it('changes anything editable while nobody has booked', () => {
    const plan = planRideEdit(
      ride(),
      changes({
        rideDate: '2030-05-12T00:00:00.000Z',
        rideTime: '07:15 PM',
        numSeats: 4,
        pricePerSeat: 350,
      }),
      NOW,
    );
    expect(plan).toMatchObject({
      ok: true,
      scheduleChanged: true,
      update: {
        rideDate: new Date('2030-05-12T00:00:00.000Z'),
        rideTime: '07:15 PM',
        numSeats: 4,
        pricePerSeat: 350,
      },
    });
  });

  it('stores seats left: seats offered minus those booked', () => {
    const plan = planRideEdit(
      ride({ numSeats: 1, passengers: booked(2) }),
      changes({ numSeats: 4 }),
      NOW,
    );
    expect(plan.ok && plan.update.numSeats).toBe(2);
  });

  it("won't offer fewer seats than are booked", () => {
    const plan = planRideEdit(
      ride({ numSeats: 1, passengers: booked(2) }),
      changes({ numSeats: 1 }),
      NOW,
    );
    expect(plan).toMatchObject({
      ok: false,
      reason: 'invalid',
      message: expect.stringMatching(/at least 2/),
    });
  });

  it('locks the price and the day once someone has booked, but not the time', () => {
    const taken = ride({ numSeats: 2, passengers: booked(1) });
    expect(planRideEdit(taken, changes({ pricePerSeat: 280 }), NOW)).toMatchObject({
      ok: false,
      message: /price/,
    });
    expect(planRideEdit(taken, changes({ rideDate: '2030-05-11' }), NOW)).toMatchObject({
      ok: false,
      message: /day/,
    });
    expect(planRideEdit(taken, changes({ rideTime: '10:30 AM' }), NOW)).toMatchObject({
      ok: true,
      booked: 1,
      scheduleChanged: true,
    });
  });

  it('refuses rides that are cancelled or have left, as conflicts', () => {
    expect(planRideEdit(ride({ status: 'cancelled' }), changes(), NOW)).toMatchObject({
      reason: 'conflict',
    });
    const yesterday = ride({ rideDate: new Date('2030-05-08T00:00:00.000Z') });
    expect(planRideEdit(yesterday, changes(), NOW)).toMatchObject({
      reason: 'conflict',
      message: /left/,
    });
  });

  it('validates the new values', () => {
    const bad: Partial<RideChanges>[] = [
      { rideDate: 'soon' },
      { rideDate: '2030-05-01' },
      { rideTime: '25:00' },
      { numSeats: 0 },
      { numSeats: 9 },
      { numSeats: 2.5 },
      { pricePerSeat: 0 },
      { car: '  ' },
    ];
    for (const o of bad)
      expect(planRideEdit(ride(), changes(o), NOW)).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('notes no schedule change when only the car or note changes', () => {
    const plan = planRideEdit(
      ride(),
      changes({ car: 'Dzire', additionalInfo: '  One bag each  ' }),
      NOW,
    );
    expect(plan).toMatchObject({
      ok: true,
      scheduleChanged: false,
      update: { car: 'Dzire', additionalInfo: 'One bag each' },
    });
  });
});
