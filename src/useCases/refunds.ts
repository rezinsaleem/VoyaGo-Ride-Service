import RideRepository, { type SeatList } from '../repositories/rideRepo';
import WalletRepository from '../repositories/walletRepo';
import type { Passenger } from '../entities/ride';
import { getRazorpay } from '../services/payments';
import { sendMail } from '../services/sendMail';
import { logger } from '../observability/logger';
import { splitFare } from '../utilities/fare';

/** Tries per seat before a refund waits for a person (the sweep stops picking it). */
export const MAX_REFUND_ATTEMPTS = 5;
/** A "processing" claim older than this belongs to a worker that died. */
export const STALE_CLAIM_MS = 10 * 60_000;

const rides = new RideRepository();
const wallets = new WalletRepository();

export interface RefundSummary {
  refunded: number;
  failed: number;
}

const staleBefore = () => new Date(Date.now() - STALE_CLAIM_MS);

/**
 * Refunds one paid seat of a cancelled ride. Safe to run more than once, from
 * more than one place:
 * - the claim lets one worker at a time act on a seat;
 * - Razorpay's own record of what was already refunded decides the amount, so a
 *   worker that died after refunding but before recording never refunds twice;
 * - the ledger reversal is keyed `refund:<paymentId>`, so it is written once,
 *   and it is written before the seat is marked refunded.
 */
async function refundSeat(
  rideId: string,
  paymentId: string,
  list: SeatList,
): Promise<'refunded' | 'failed' | 'skipped'> {
  const ride = await rides.claimRefund(rideId, paymentId, staleBefore(), MAX_REFUND_ATTEMPTS, list);
  if (!ride) return 'skipped';
  const seat = (ride[list] as Passenger[]).find((p) => p.paymentId === paymentId)!;
  // Why the money goes back: the passenger cancelled, or the driver did.
  const byPassenger = seat.refund?.reason === 'booking_cancelled';

  try {
    const razorpay = getRazorpay();
    const payment = await razorpay.payments.fetch(paymentId);
    const paid = Number(payment.amount);
    const owed = paid - Number(payment.amount_refunded ?? 0);
    let refundId: string;
    if (owed > 0) {
      const refund = await razorpay.payments.refund(paymentId, {
        amount: owed,
        notes: {
          rideId,
          reason: byPassenger ? 'booking cancelled by passenger' : 'ride cancelled by driver',
        },
      });
      refundId = refund.id;
    } else {
      // An earlier attempt refunded but didn't get to record it: find that refund.
      const earlier = await razorpay.payments.fetchMultipleRefund(paymentId);
      refundId = earlier.items?.[0]?.id ?? 'already-refunded';
    }

    // Undo exactly what the booking wrote to the ledger, before marking the seat
    // refunded: if this fails, the retry finds nothing owed and completes it.
    const { total, platform, driver } = splitFare(paid);
    const key = `refund:${paymentId}`;
    const driverName = (await wallets.nameOf(ride.riderId)) ?? 'Driver';
    await Promise.all([
      wallets.addTransaction(
        seat.id,
        seat.name,
        'credit',
        total,
        byPassenger
          ? 'Refund: you cancelled your booking'
          : 'Refund: the driver cancelled the ride',
        rideId,
        key,
      ),
      wallets.addTransaction(
        ride.riderId,
        driverName,
        'debit',
        driver,
        byPassenger
          ? `${seat.name} cancelled their booking`
          : `Ride cancelled: refund to ${seat.name}`,
        rideId,
        key,
      ),
      wallets.addTransaction(
        'admin',
        'VoyaGo Admin',
        'debit',
        platform,
        `Platform fee returned to ${seat.name}`,
        rideId,
        key,
      ),
    ]);
    await rides.finishRefund(
      rideId,
      paymentId,
      { status: 'refunded', refundId, amount: paid },
      list,
    );

    if (seat.email) {
      const trip = `from ${ride.start_address} to ${ride.end_address}`;
      sendMail(
        seat.email,
        byPassenger
          ? 'Booking cancelled: full refund on its way'
          : 'Your ride was cancelled: full refund on its way',
        `Hello ${seat.name},\n\n` +
          (byPassenger
            ? `You cancelled your booking for the ride ${trip}.\n\n`
            : `The driver has cancelled your ride ${trip}.\n\n`) +
          `We have refunded ₹${total} to the card or account you paid with. ` +
          `Banks usually show it within 5 to 7 working days.\n\n` +
          (byPassenger
            ? ''
            : 'Sorry for the change of plans. You can search for another ride on VoyaGo.\n\n') +
          `VoyaGo Team`,
      ).catch((err: Error) => logger.error('Failed to send refund email:', err.message));
    }
    return 'refunded';
  } catch (error) {
    const message =
      (error as { error?: { description?: string } }).error?.description ??
      (error as Error).message;
    logger.error(`Refund failed for payment ${paymentId} on ride ${rideId}:`, message);
    await rides.finishRefund(rideId, paymentId, { status: 'failed', error: String(message) }, list);
    return 'failed';
  }
}

/** Refunds every seat of a ride that is owed one: a cancelled ride's, or cancelled bookings'. */
export async function settleRefunds(rideId: string): Promise<RefundSummary> {
  const ride = await rides.findById(rideId);
  const summary: RefundSummary = { refunded: 0, failed: 0 };
  if (!ride) return summary;
  for (const list of ['passengers', 'cancelledBookings'] as const) {
    const owed = ((ride[list] ?? []) as Passenger[]).filter(
      (p) => p.paymentId && p.refund && p.refund.status !== 'refunded',
    );
    // One at a time: a ride has at most a handful of seats, and it keeps Razorpay calls gentle.
    for (const seat of owed) {
      const result = await refundSeat(rideId, seat.paymentId!, list);
      if (result !== 'skipped') summary[result] += 1;
    }
  }
  return summary;
}

/** One pass of the retry sweep: refunds left pending, failed or stuck mid-claim. */
export async function retryDueRefunds(): Promise<RefundSummary> {
  const due = await rides.findRefundsDue(staleBefore(), MAX_REFUND_ATTEMPTS);
  const total: RefundSummary = { refunded: 0, failed: 0 };
  for (const { _id } of due) {
    const { refunded, failed } = await settleRefunds(String(_id));
    total.refunded += refunded;
    total.failed += failed;
  }
  return total;
}

/** Retries owed refunds every few minutes. The timer never keeps the process alive. */
export function startRefundRetries(everyMs = 5 * 60_000): () => void {
  const run = () =>
    retryDueRefunds()
      .then(({ refunded, failed }) => {
        if (refunded || failed) logger.info(`Refund retry: ${refunded} refunded, ${failed} failed`);
      })
      .catch((err: Error) => logger.error('Refund retry sweep failed:', err.message));
  void run();
  const timer = setInterval(run, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
