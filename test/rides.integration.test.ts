import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectDB, disconnectDB } from '../src/config/mongo';
import rideModel from '../src/entities/ride';
import walletModel from '../src/entities/wallet';
import RideRepository from '../src/repositories/rideRepo';
import WalletRepository from '../src/repositories/walletRepo';
import { SEARCH_RADIUS_KM, utcDayRange } from '../src/utilities/geo';

const KOCHI = { lat: 9.9312, lng: 76.2673 };
const ALUVA = { lat: 10.1004, lng: 76.357 }; // ~21 km from Kochi
const THRISSUR = { lat: 10.5276, lng: 76.2144 };
const KOZHIKODE = { lat: 11.2588, lng: 75.7804 }; // ~85 km past Thrissur
const DAY = '2030-05-10';

const rides = new RideRepository();
const wallets = new WalletRepository();

function makeRide(overrides: Record<string, unknown> = {}) {
  const {
    from = KOCHI,
    to = THRISSUR,
    ...rest
  } = overrides as {
    from?: typeof KOCHI;
    to?: typeof KOCHI;
  } & Record<string, unknown>;
  return rideModel.create({
    start_lat: from.lat,
    start_lng: from.lng,
    start_address: 'Start',
    end_lat: to.lat,
    end_lng: to.lng,
    end_address: 'End',
    routeName: 'NH544',
    distance: '70 km',
    duration: '2 hours 0 mins',
    numSeats: 3,
    rideDate: new Date(`${DAY}T09:00:00.000Z`),
    rideTime: '09:00 AM',
    pricePerSeat: 300,
    car: 'Swift',
    status: 'available',
    riderId: 'driver-1',
    passengers: [],
    ...rest,
  });
}

const passenger = (n: number) => ({
  id: `p${n}`,
  name: `P${n}`,
  phoneNumber: 9876543210,
  image: 'img',
});

beforeAll(async () => {
  await connectDB();
  await mongoose.connection.dropDatabase();
  await rideModel.syncIndexes(); // 2dsphere indexes are required by $geoWithin on large sets
  await walletModel.syncIndexes();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await disconnectDB();
});

beforeEach(async () => {
  await rideModel.deleteMany({});
  await walletModel.deleteMany({});
});

describe('findNearby (geo search)', () => {
  const day = utcDayRange(DAY)!;

  it('derives GeoJSON points from lat/lng on save', async () => {
    const ride = await makeRide();
    expect(ride.get('start_location')).toMatchObject({
      type: 'Point',
      coordinates: [KOCHI.lng, KOCHI.lat],
    });
  });

  it('matches rides whose both ends are within the radius', async () => {
    const near = await makeRide({ from: ALUVA });
    const found = await rides.findNearby(KOCHI, THRISSUR, day, SEARCH_RADIUS_KM);
    expect(found.map((r) => String(r._id))).toEqual([String(near._id)]);
  });

  it('excludes a different destination, another day, full and cancelled rides', async () => {
    await makeRide({ to: KOZHIKODE });
    await makeRide({ rideDate: new Date('2030-05-11T09:00:00.000Z') });
    await makeRide({ numSeats: 0 });
    await makeRide({ status: 'cancelled' });
    expect(await rides.findNearby(KOCHI, THRISSUR, day, SEARCH_RADIUS_KM)).toHaveLength(0);
  });

  it('respects the radius', async () => {
    await makeRide({ from: ALUVA });
    expect(await rides.findNearby(KOCHI, THRISSUR, day, 10)).toHaveLength(0);
  });

  it('backfills points on rides saved before geo search existed', async () => {
    const legacy = await makeRide();
    await rideModel.collection.updateOne(
      { _id: legacy._id as mongoose.Types.ObjectId },
      { $unset: { start_location: '', end_location: '' } },
    );

    expect(await rides.backfillLocations()).toBe(1);
    expect(await rides.backfillLocations()).toBe(0); // idempotent
    expect(await rides.findNearby(KOCHI, THRISSUR, day, SEARCH_RADIUS_KM)).toHaveLength(1);
  });
});

describe('bookSeat', () => {
  it('gives the last seat to exactly one of many concurrent passengers', async () => {
    const ride = await makeRide({ numSeats: 1 });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        rides.bookSeat(String(ride._id), passenger(i), `pay_${i}`),
      ),
    );
    const after = await rideModel.findById(ride._id).lean();

    expect(results.filter((r) => r === 'success')).toHaveLength(1);
    expect(results.filter((r) => r === 'failed')).toHaveLength(9);
    expect(after!.numSeats).toBe(0);
    expect(after!.passengers).toHaveLength(1);
  });

  it('treats a replayed payment as a duplicate instead of booking twice', async () => {
    const ride = await makeRide({ numSeats: 3 });
    const id = String(ride._id);
    expect(await rides.bookSeat(id, passenger(1), 'pay_same')).toBe('success');
    expect(await rides.bookSeat(id, passenger(1), 'pay_same')).toBe('duplicate');
    expect((await rideModel.findById(id).lean())!.numSeats).toBe(2);
  });

  it('refuses to book a cancelled ride', async () => {
    const ride = await makeRide({ status: 'cancelled' });
    expect(await rides.bookSeat(String(ride._id), passenger(1), 'pay_x')).toBe('failed');
  });

  it('throws for an unknown ride', async () => {
    await expect(
      rides.bookSeat(new mongoose.Types.ObjectId().toString(), passenger(1), 'p'),
    ).rejects.toThrow('Ride not found');
  });
});

describe('cancelByRider', () => {
  it('lets only the driver cancel, once', async () => {
    const ride = await makeRide();
    const id = String(ride._id);
    expect(await rides.cancelByRider(id, 'someone-else')).toBe('forbidden');
    expect(await rides.cancelByRider(id, 'driver-1')).toBe('cancelled');
    expect(await rides.cancelByRider(id, 'driver-1')).toBe('already_cancelled');
    expect(await rides.cancelByRider(new mongoose.Types.ObjectId().toString(), 'driver-1')).toBe(
      'not_found',
    );
  });
});

describe('wallet ledger', () => {
  const credit = (paymentId: string, amount = 300) =>
    wallets.addTransaction(
      'driver-1',
      'Driver',
      'credit',
      amount,
      'Seat booked',
      'ride-1',
      paymentId,
    );

  it('creates the wallet on first credit and accumulates the balance', async () => {
    expect(await credit('pay_1')).toBe('recorded');
    expect(await credit('pay_2', 200)).toBe('recorded');
    const wallet = await walletModel.findOne({ userId: 'driver-1' }).lean();
    expect(wallet!.balance).toBe(500);
    expect(wallet!.transactions).toHaveLength(2);
  });

  it('records a payment once even when replayed concurrently', async () => {
    await credit('pay_0'); // wallet exists
    const results = await Promise.all(Array.from({ length: 5 }, () => credit('pay_dup')));
    const wallet = await walletModel.findOne({ userId: 'driver-1' }).lean();

    expect(results.filter((r) => r === 'recorded')).toHaveLength(1);
    expect(wallet!.balance).toBe(600);
    expect(wallet!.transactions.filter((t) => t.paymentId === 'pay_dup')).toHaveLength(1);
  });
});

describe('ride history (getUserRides)', () => {
  // Imported here so the other suites don't load mail and payment setup.
  const history = async (userId: string) => {
    const { default: RideUseCase } = await import('../src/useCases/rideUseCase');
    return new RideUseCase().getUserRides(userId);
  };

  it('lists rides the user drives and rides they have a seat on, newest first', async () => {
    const older = await makeRide({ rideDate: new Date('2030-05-01T00:00:00.000Z') });
    const booked = await makeRide({
      riderId: 'driver-2',
      rideDate: new Date('2030-05-08T00:00:00.000Z'),
      numSeats: 1,
      passengers: [passenger(1), { ...passenger(2), id: 'driver-1' }],
    });
    const newer = await makeRide({ rideDate: new Date('2030-05-09T00:00:00.000Z') });
    await makeRide({ riderId: 'someone-else' }); // not theirs

    const { rides: list } = await history('driver-1');

    expect(list.map((r) => r._id)).toEqual([
      String(newer._id),
      String(booked._id),
      String(older._id),
    ]);
    expect(list.map((r) => r.role)).toEqual(['driver', 'passenger', 'driver']);
  });

  it('gives a passenger seat counts but no other passengers', async () => {
    await makeRide({
      riderId: 'driver-2',
      numSeats: 0,
      passengers: [passenger(1), passenger(2), passenger(2)],
    });

    const [ride] = (await history('p2')).rides;

    expect(ride).toMatchObject({ role: 'passenger', seatsLeft: 0, seatsBooked: 3, mySeats: 2 });
    expect(ride).not.toHaveProperty('passengers');
    expect(ride.rideDate).toBe(`${DAY}T09:00:00.000Z`);
  });

  it('returns nothing without a user id', async () => {
    await makeRide();
    expect((await history('')).rides).toEqual([]);
  });
});

describe('updateRide', () => {
  const edit = async (id: string, requesterId: string, o: Record<string, unknown> = {}) => {
    const { default: RideUseCase } = await import('../src/useCases/rideUseCase');
    return new RideUseCase().updateRide(id, requesterId, {
      rideDate: DAY,
      rideTime: '09:00 AM',
      numSeats: 3,
      pricePerSeat: 300,
      car: 'Swift',
      additionalInfo: '',
      ...o,
    });
  };

  it('lets the driver change their ride, storing seats left', async () => {
    const ride = await makeRide({ numSeats: 2, passengers: [passenger(1)] });
    const res = await edit(String(ride._id), 'driver-1', { rideTime: '10:30 AM', numSeats: 4 });
    expect(res).toMatchObject({ message: 'success', seatsBooked: 1, scheduleChanged: true });
    const saved = await rideModel.findById(ride._id).lean();
    expect(saved).toMatchObject({ rideTime: '10:30 AM', numSeats: 3 });
  });

  it('refuses anyone but the driver, and unknown rides', async () => {
    const ride = await makeRide();
    expect((await edit(String(ride._id), 'someone-else')).message).toBe('Forbidden');
    expect((await edit(String(new mongoose.Types.ObjectId()), 'driver-1')).message).toBe(
      'Ride not found',
    );
  });

  it('does not save when a seat was booked after the ride was read', async () => {
    const ride = await makeRide();
    // The edit was planned against 0 passengers; a booking lands before the write.
    await rides.bookSeat(String(ride._id), passenger(1), 'pay_race');
    const saved = await rides.updateIfUnchanged(String(ride._id), 'driver-1', 0, { numSeats: 1 });
    expect(saved).toBeNull();
    const after = await rideModel.findById(ride._id).lean();
    expect(after).toMatchObject({ numSeats: 2 });
    expect(after!.passengers).toHaveLength(1);
  });

  it("won't move a ride onto another of the driver's rides that day", async () => {
    // Ride days are stored at UTC midnight, as the app sends them.
    const midnight = new Date(`${DAY}T00:00:00.000Z`);
    await makeRide({ rideTime: '01:00 PM', rideDate: midnight }); // 2 hours: 1-3 PM
    const ride = await makeRide({ rideTime: '06:00 AM', rideDate: midnight });
    // Moving earlier in the morning is fine; onto the afternoon ride is not.
    expect((await edit(String(ride._id), 'driver-1', { rideTime: '07:00 AM' })).message).toBe(
      'success',
    );
    const res = await edit(String(ride._id), 'driver-1', { rideTime: '02:00 PM' });
    expect(res).toMatchObject({
      reason: 'conflict',
      message: expect.stringMatching(/another ride/),
    });
  });
});
