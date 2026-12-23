import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Razorpay is faked: payments in memory, with the API's own rule that the total
// refunded can never exceed what was paid.
const razorpay = vi.hoisted(() => {
  const payments = new Map<
    string,
    { amount: number; amount_refunded: number; refunds: string[] }
  >();
  let failNext = 0;
  const api = {
    payments: {
      fetch: vi.fn(async (id: string) => {
        const p = payments.get(id);
        if (!p) throw { error: { description: 'The id provided does not exist' } };
        return { id, amount: p.amount, amount_refunded: p.amount_refunded };
      }),
      refund: vi.fn(async (id: string, { amount }: { amount: number }) => {
        if (failNext > 0) {
          failNext -= 1;
          throw { error: { description: 'Gateway timeout' } };
        }
        const p = payments.get(id)!;
        if (p.amount_refunded + amount > p.amount)
          throw { error: { description: 'Refund amount exceeds payment' } };
        p.amount_refunded += amount;
        const refundId = `rfnd_${id}_${p.refunds.length + 1}`;
        p.refunds.push(refundId);
        return { id: refundId, amount };
      }),
      fetchMultipleRefund: vi.fn(async (id: string) => ({
        items: (payments.get(id)?.refunds ?? []).map((r) => ({ id: r })),
      })),
    },
  };
  return {
    api,
    payments,
    pay: (id: string, amount: number) =>
      payments.set(id, { amount, amount_refunded: 0, refunds: [] }),
    failNextRefunds: (n: number) => {
      failNext = n;
    },
  };
});
vi.mock('../src/services/payments', () => ({ getRazorpay: () => razorpay.api }));
vi.mock('../src/services/sendMail', () => ({ sendMail: vi.fn(async () => {}) }));

import { connectDB, disconnectDB } from '../src/config/mongo';
import rideModel from '../src/entities/ride';
import walletModel from '../src/entities/wallet';
import RideRepository from '../src/repositories/rideRepo';
import WalletRepository from '../src/repositories/walletRepo';
import { sendMail } from '../src/services/sendMail';
import { MAX_REFUND_ATTEMPTS, retryDueRefunds, settleRefunds } from '../src/useCases/refunds';
import RideUseCase from '../src/useCases/rideUseCase';

const rides = new RideRepository();
const wallets = new WalletRepository();
const useCase = new RideUseCase();
const DRIVER = 'driver-1';

/** A ride with paid seats, booked the way paymentSuccess books them (ledger included). */
async function rideWithPaidSeats(...seats: { id: string; paise: number }[]) {
  const ride = await rideModel.create({
    start_lat: 9.93,
    start_lng: 76.27,
    start_address: 'Kochi, Kerala, India',
    end_lat: 10.53,
    end_lng: 76.21,
    end_address: 'Thrissur, Kerala, India',
    routeName: 'NH544',
    distance: '80 km',
    duration: '2 hours',
    numSeats: 3,
    rideDate: new Date('2030-05-10T00:00:00.000Z'),
    rideTime: '09:00 AM',
    pricePerSeat: 790,
    car: 'Swift',
    status: 'available',
    riderId: DRIVER,
    passengers: [],
  });
  for (const { id, paise } of seats) {
    const paymentId = `pay_${id}`;
    razorpay.pay(paymentId, paise);
    await rides.bookSeat(
      String(ride._id),
      {
        id,
        name: id.toUpperCase(),
        phoneNumber: 9876543210,
        image: '',
        email: `${id}@x.dev`,
        amountPaid: paise,
      },
      paymentId,
    );
    const total = paise / 100;
    const platform = Math.round(total * 0.07);
    await wallets.addTransaction(
      id,
      id.toUpperCase(),
      'debit',
      total,
      'Payment',
      String(ride._id),
      paymentId,
    );
    await wallets.addTransaction(
      DRIVER,
      'Dee',
      'credit',
      total - platform,
      'Earnings',
      String(ride._id),
      paymentId,
    );
    await wallets.addTransaction(
      'admin',
      'VoyaGo Admin',
      'credit',
      platform,
      'Fee',
      String(ride._id),
      paymentId,
    );
  }
  return String(ride._id);
}

const balance = async (userId: string) =>
  (await walletModel.findOne({ userId }).lean())?.balance ?? 0;
const seatRefunds = async (rideId: string) =>
  (await rideModel.findById(rideId).lean())!.passengers.map((p) => p.refund?.status);

beforeAll(async () => {
  await connectDB();
  await mongoose.connection.dropDatabase();
  await rideModel.syncIndexes();
  await walletModel.syncIndexes();
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await disconnectDB();
});
beforeEach(async () => {
  await rideModel.deleteMany({});
  await walletModel.deleteMany({});
  razorpay.payments.clear();
  razorpay.failNextRefunds(0);
  vi.clearAllMocks();
});

describe('refunds when the driver cancels', () => {
  it('refunds every paid seat in full and reverses the ledger to zero', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 }, { id: 'p2', paise: 79000 });

    const res = await useCase.cancelRide(id, DRIVER);

    expect(res).toEqual({ message: 'success', refunded: 2, refundsPending: 0 });
    expect(await seatRefunds(id)).toEqual(['refunded', 'refunded']);
    expect(razorpay.payments.get('pay_p1')!.amount_refunded).toBe(79000);
    for (const who of ['p1', 'p2', DRIVER, 'admin']) expect(await balance(who)).toBe(0);
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  it('only lets the driver cancel, and refunds nothing otherwise', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    expect((await useCase.cancelRide(id, 'p1')).message).toBe('Forbidden');
    expect(razorpay.api.payments.refund).not.toHaveBeenCalled();
    expect(await seatRefunds(id)).toEqual([undefined]);
  });

  it('keeps a failed refund on record, and the retry sweep finishes it once', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 }, { id: 'p2', paise: 50000 });
    razorpay.failNextRefunds(1); // p1's refund times out

    const res = await useCase.cancelRide(id, DRIVER);
    expect(res).toMatchObject({ refunded: 1, refundsPending: 1 });
    expect(await seatRefunds(id)).toEqual(['failed', 'refunded']);
    expect(await balance('p1')).toBe(-790); // still out of pocket

    expect(await retryDueRefunds()).toEqual({ refunded: 1, failed: 0 });
    expect(await seatRefunds(id)).toEqual(['refunded', 'refunded']);
    expect(await balance('p1')).toBe(0);
    expect(await retryDueRefunds()).toEqual({ refunded: 0, failed: 0 }); // nothing left
  });

  it('never refunds twice when a worker died after refunding but before recording', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    await rides.cancelByRider(id, DRIVER);
    // Simulate the crash: Razorpay refunded, our record still says "processing", long ago.
    await razorpay.api.payments.refund('pay_p1', { amount: 79000 });
    await rideModel.updateOne(
      { _id: id },
      {
        $set: {
          'passengers.0.refund': {
            status: 'processing',
            attempts: 1,
            claimedAt: new Date(Date.now() - 3600_000),
          },
        },
      },
    );
    razorpay.api.payments.refund.mockClear();

    await retryDueRefunds();

    expect(razorpay.api.payments.refund).not.toHaveBeenCalled();
    const seat = (await rideModel.findById(id).lean())!.passengers[0];
    expect(seat.refund).toMatchObject({ status: 'refunded', refundId: 'rfnd_pay_p1_1' });
    expect(razorpay.payments.get('pay_p1')!.amount_refunded).toBe(79000);
    expect(await balance('p1')).toBe(0);
  });

  it('leaves a fresh claim alone, and running settle twice changes nothing', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    await useCase.cancelRide(id, DRIVER);
    await settleRefunds(id);
    await retryDueRefunds();
    expect(razorpay.api.payments.refund).toHaveBeenCalledTimes(1);
    expect(await balance('p1')).toBe(0);
    expect(await balance(DRIVER)).toBe(0);
  });

  it('stops retrying after the attempt limit, for a person to look at', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    razorpay.failNextRefunds(MAX_REFUND_ATTEMPTS + 1);
    await useCase.cancelRide(id, DRIVER);
    for (let i = 0; i < MAX_REFUND_ATTEMPTS + 2; i++) await retryDueRefunds();
    expect(razorpay.api.payments.refund).toHaveBeenCalledTimes(MAX_REFUND_ATTEMPTS);
    expect(await seatRefunds(id)).toEqual(['failed']);
  });

  it('shows a passenger the refund in their ride history', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    await useCase.cancelRide(id, DRIVER);
    const [ride] = (await useCase.getUserRides('p1')).rides;
    expect(ride).toMatchObject({
      role: 'passenger',
      status: 'cancelled',
      refundStatus: 'refunded',
    });
  });
});

describe('a passenger cancels their booking', () => {
  /** A ride day and "hh:mm AM" time, in Indian time, `hours` from now. */
  const inHours = (hours: number) => {
    const ist = new Date(Date.now() + hours * 3600_000 + 330 * 60_000); // shift to IST wall clock
    const h = ist.getUTCHours();
    const m = ist.getUTCMinutes();
    return {
      rideDate: new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate())),
      rideTime: `${String(h % 12 || 12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`,
    };
  };

  it('more than 24 hours ahead: frees the seat and refunds in full', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 }, { id: 'p2', paise: 79000 });

    const res = await useCase.cancelBooking(id, 'p1');

    expect(res).toMatchObject({
      message: 'success',
      seatsReleased: 1,
      refundable: true,
      refundAmount: 79000,
      refundsPending: 0,
    });
    const ride = (await rideModel.findById(id).lean())!;
    expect(ride.passengers.map((p) => p.id)).toEqual(['p2']);
    expect(ride.numSeats).toBe(2); // 3 offered, 1 still booked
    expect(ride.cancelledBookings[0]).toMatchObject({
      id: 'p1',
      refund: { status: 'refunded', reason: 'booking_cancelled' },
    });
    expect(await balance('p1')).toBe(0);
    expect(await balance(DRIVER)).toBe(735); // keeps p2's fare only
    expect(razorpay.payments.get('pay_p2')!.amount_refunded).toBe(0);
  });

  it('inside 24 hours: frees the seat but refunds nothing', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    await rideModel.updateOne({ _id: id }, { $set: inHours(2) });

    const res = await useCase.cancelBooking(id, 'p1');

    expect(res).toMatchObject({ message: 'success', refundable: false, refundAmount: 0 });
    expect(razorpay.api.payments.refund).not.toHaveBeenCalled();
    const ride = (await rideModel.findById(id).lean())!;
    expect(ride.numSeats).toBe(3);
    expect(ride.cancelledBookings[0].refund).toBeUndefined();
    expect(await balance(DRIVER)).toBe(735);
  });

  it('refuses after departure, on a cancelled ride, or without a booking', async () => {
    const left = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    await rideModel.updateOne({ _id: left }, { $set: inHours(-1) });
    expect(await useCase.cancelBooking(left, 'p1')).toMatchObject({
      reason: 'conflict',
      message: /already left/,
    });

    const gone = await rideWithPaidSeats({ id: 'p2', paise: 79000 });
    await useCase.cancelRide(gone, DRIVER);
    expect(await useCase.cancelBooking(gone, 'p2')).toMatchObject({
      reason: 'conflict',
      message: /driver cancelled/,
    });

    expect((await useCase.cancelBooking(gone, 'stranger')).message).toBe('Booking not found');
  });

  it('releases every seat the passenger holds, and only theirs', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 }, { id: 'p2', paise: 79000 });
    // p1 books a second seat with another payment.
    razorpay.pay('pay_p1b', 79000);
    await rides.bookSeat(
      id,
      { id: 'p1', name: 'P1', phoneNumber: 1, image: '', amountPaid: 79000 },
      'pay_p1b',
    );

    const res = await useCase.cancelBooking(id, 'p1');

    expect(res).toMatchObject({ seatsReleased: 2, refundAmount: 158000 });
    expect((await rideModel.findById(id).lean())!.passengers.map((p) => p.id)).toEqual(['p2']);
  });

  it("can't re-book a seat by replaying a cancelled booking's payment", async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    await useCase.cancelBooking(id, 'p1');
    const replay = await rides.bookSeat(
      id,
      { id: 'p1', name: 'P1', phoneNumber: 1, image: '' },
      'pay_p1',
    );
    expect(replay).toBe('duplicate');
    expect((await rideModel.findById(id).lean())!.passengers).toHaveLength(0);
  });

  it('shows the cancelled booking and its refund in the passenger history', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    await useCase.cancelBooking(id, 'p1');
    const [ride] = (await useCase.getUserRides('p1')).rides;
    expect(ride).toMatchObject({
      role: 'passenger',
      bookingCancelled: true,
      mySeats: 1,
      refundStatus: 'refunded',
      status: 'available',
    });
  });
});

describe('releaseBooking races', () => {
  it('does nothing if the passenger booked another seat after the read', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    const seats = (await rideModel.findById(id).lean())!.passengers.filter((p) => p.id === 'p1');
    razorpay.pay('pay_p1b', 79000);
    await rides.bookSeat(id, { id: 'p1', name: 'P1', phoneNumber: 1, image: '' }, 'pay_p1b');

    expect(await rides.releaseBooking(id, 'p1', seats, true)).toBeNull();
    expect((await rideModel.findById(id).lean())!.passengers).toHaveLength(2);
  });

  it('works for seats stored without a subdocument id', async () => {
    const id = await rideWithPaidSeats();
    await rideModel.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(id) },
      {
        $push: {
          passengers: { id: 'p9', name: 'P9', phoneNumber: 1, image: '', paymentId: 'pay_p9' },
        } as never,
      },
    );
    razorpay.pay('pay_p9', 50000);
    expect(await useCase.cancelBooking(id, 'p9')).toMatchObject({
      message: 'success',
      refundable: true,
    });
  });
});

describe('telling the other side', () => {
  const mailsTo = (to: string) =>
    vi.mocked(sendMail).mock.calls.filter(([address]) => address === to);
  const edit = (id: string, o: Record<string, unknown>) =>
    useCase.updateRide(id, DRIVER, {
      rideDate: '2030-05-10',
      rideTime: '09:00 AM',
      numSeats: 3,
      pricePerSeat: 790,
      car: 'Swift',
      additionalInfo: '',
      ...o,
    });

  it('emails the driver when a passenger cancels', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 }, { id: 'p2', paise: 79000 });

    await useCase.cancelBooking(id, 'p1', { name: 'Dee', email: 'dee@x.dev' });

    const [[, subject, text]] = mailsTo('dee@x.dev');
    expect(subject).toBe('P1 cancelled their booking');
    expect(text).toContain('P1 cancelled 1 seat on your ride from Kochi, Kerala, India');
    expect(text).toContain('2 seats now free');
    expect(text).toContain('full refund');
  });

  it("doesn't email the driver when the cancellation fails", async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    await useCase.cancelBooking(id, 'stranger', { name: 'Dee', email: 'dee@x.dev' });
    expect(mailsTo('dee@x.dev')).toHaveLength(0);
  });

  it('emails each booked passenger once when the driver moves the time', async () => {
    const id = await rideWithPaidSeats({ id: 'p1', paise: 79000 }, { id: 'p2', paise: 79000 });
    // p1 holds a second seat, from a second payment.
    await rideModel.updateOne(
      { _id: id },
      {
        $push: { passengers: { id: 'p1', name: 'P1', email: 'p1@x.dev', paymentId: 'pay_p1b' } },
        $inc: { numSeats: -1 },
      },
    );
    expect((await edit(id, { rideTime: '10:30 AM' })).message).toBe('success');

    expect(mailsTo('p1@x.dev')).toHaveLength(1);
    const [[, subject, text]] = mailsTo('p2@x.dev');
    expect(subject).toBe('Your ride to Thrissur, Kerala, India has changed');
    expect(text).toContain('Dee changed the ride');
    expect(text).toContain('at 10:30 AM (was Fri 10 May at 09:00 AM)');
  });

  it('stays quiet when only the free seats change, or nobody has booked', async () => {
    const booked = await rideWithPaidSeats({ id: 'p1', paise: 79000 });
    expect((await edit(booked, { numSeats: 2 })).message).toBe('success');
    const empty = await rideWithPaidSeats();
    expect((await edit(empty, { rideTime: '06:00 PM' })).message).toBe('success');
    expect(sendMail).not.toHaveBeenCalled();
  });
});
