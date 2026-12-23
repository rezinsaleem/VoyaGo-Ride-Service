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
