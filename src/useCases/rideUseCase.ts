import RideRepository from '../repositories/rideRepo';
import { PublishRideInterface } from '../utilities/interface';
import { SEARCH_RADIUS_KM, distanceKm, isValidLatLng, utcDayRange } from '../utilities/geo';
import { sendMail } from '../services/sendMail';
import WalletRepository from '../repositories/walletRepo';
import { getRazorpay } from '../services/payments';
import { splitFare } from '../utilities/fare';
import { settleRefunds } from './refunds';
import { cancellationTerms } from '../utilities/cancellation';
import type { Passenger } from '../entities/ride';
import { logger } from '../observability/logger';
import { clashesWith } from '../utilities/schedule';
import { RideChanges, planRideEdit } from '../utilities/rideEdit';
import { Mail, bookingCancelledMail, rideChangedMails } from '../utilities/notices';

/** Emails are best-effort: a mail failure must never fail (or crash) a booking. */
const notify = (to: string, subject: string, text: string) =>
  sendMail(to, subject, text).catch((err: Error) =>
    logger.error(`Failed to send "${subject}" email:`, err.message),
  );
const send = (mail: Mail | null) => mail && notify(mail.to, mail.subject, mail.text);

function validateRide(
  numSeats: number,
  pricePerSeat: number,
  riderId: string,
  rideDate: string,
): string | null {
  if (!riderId) return 'riderId is required';
  if (!Number.isInteger(numSeats) || numSeats < 1 || numSeats > 8)
    return 'numSeats must be between 1 and 8';
  if (!(pricePerSeat > 0)) return 'pricePerSeat must be greater than 0';
  if (!rideDate || Number.isNaN(Date.parse(rideDate))) return 'rideDate is invalid';
  return null;
}

const rideRepository = new RideRepository();
const walletRepository = new WalletRepository();

export default class PublishRideUseCase {
  publishRide = async (
    start_lat: number,
    start_lng: number,
    start_address: string,
    end_lat: number,
    end_lng: number,
    end_address: string,
    routeName: string,
    distance: string,
    duration: string,
    numSeats: number,
    rideDate: string,
    rideTime: string,
    pricePerSeat: number,
    car: string,
    additionalInfo: string,
    status: string,
    riderId: string,
  ) => {
    try {
      const invalid = validateRide(numSeats, pricePerSeat, riderId, rideDate);
      if (invalid) return { message: invalid };

      const date = rideDate.split('T')[0];
      const dateToCheck = `${date}T00:00:00.000+00:00`;
      // Find existing rides for the same date
      const existingRides = await rideRepository.findActiveRide(riderId, dateToCheck);
      if (clashesWith(existingRides, rideTime, duration)) {
        return {
          message: `Ride Already Exists, Select the start time which doesn't matters the other ride!`,
        };
      }

      const datePart = rideDate.split('T')[0];
      const newRideData: PublishRideInterface = {
        start_lat,
        start_lng,
        start_address,
        end_lat,
        end_lng,
        end_address,
        routeName,
        distance,
        duration,
        numSeats,
        rideDate: datePart,
        rideTime,
        pricePerSeat,
        car,
        additionalInfo,
        status,
        riderId,
        passengers: [],
      };

      // Save the ride
      const response = await rideRepository.saveRide(newRideData);

      if (response.message === 'RideCreated') {
        return { message: 'Success', rideId: response.rideId };
      } else {
        logger.error('Error creating ride:', response);
        return { message: 'RideNotCreated' };
      }
    } catch (error) {
      logger.error('Error in publishRide:', error);
      return { message: (error as Error).message };
    }
  };

  getRide = async (id: string) => {
    try {
      const ride = await rideRepository.findById(id);
      if (ride) {
        const response = {
          start_address: ride.start_address,
          end_address: ride.end_address,
          routeName: ride.routeName,
          distance: ride.distance,
          duration: ride.duration,
          numSeats: ride.numSeats,
          rideDate: ride.rideDate,
          rideTime: ride.rideTime,
          pricePerSeat: ride.pricePerSeat,
          car: ride.car,
          additionalInfo: ride.additionalInfo,
          status: ride.status,
          passengers: ride.passengers,
          riderId: ride.riderId,
          _id: String(ride._id),
        };
        return { ...response };
      } else {
        return { message: 'No Ride Found' };
      }
    } catch (error) {
      return { message: (error as Error).message };
    }
  };

  searchRides = async (
    start_lat: number,
    start_lng: number,
    _start_address: string,
    end_lat: number,
    end_lng: number,
    _end_address: string,
    date: string,
  ) => {
    try {
      const from = { lat: start_lat, lng: start_lng };
      const to = { lat: end_lat, lng: end_lng };
      const day = utcDayRange(date);
      if (!isValidLatLng(from) || !isValidLatLng(to) || !day) {
        return { message: 'Invalid search: start, destination and date are required' };
      }

      const rides = await rideRepository.findNearby(from, to, day, SEARCH_RADIUS_KM);

      // Distances are straight-line (haversine), for ranking and display.
      const ranked = rides
        .map((ride) => ({
          ...ride,
          _id: String(ride._id),
          startDistance: distanceKm(from, { lat: ride.start_lat, lng: ride.start_lng }),
          endDistance: distanceKm(to, { lat: ride.end_lat, lng: ride.end_lng }),
        }))
        .sort((a, b) => a.startDistance + a.endDistance - (b.startDistance + b.endDistance));

      return { rides: ranked };
    } catch (error) {
      logger.error('Error in Searching Ride:', error);
      return { message: (error as Error).message };
    }
  };

  paymentSuccess = async (
    id: string,
    amount: number,
    paymentType: string,
    paymentId: string,
    passengerName: string,
    passengerId: string,
    passengerPhone: number,
    passengerImage: string,
    passengerEmail: string,
    riderId: string,
    riderName: string,
    riderEmail: string,
    riderPhone: number,
  ) => {
    try {
      const {
        total: amountInRupees,
        platform: amountVoyaGo,
        driver: amountRider,
      } = splitFare(amount);

      // Atomic, idempotent seat booking (see RideRepository.bookSeat)
      const booking = await rideRepository.bookSeat(
        id,
        {
          id: passengerId,
          name: passengerName,
          phoneNumber: passengerPhone,
          image: passengerImage,
          email: passengerEmail,
          amountPaid: amount,
        },
        paymentId,
      );

      if (booking === 'failed') {
        // Paid, but the ride filled up (or was cancelled) in the meantime: refund in full.
        try {
          await getRazorpay().payments.refund(paymentId, { amount });
          return { message: 'Seats full, amount refunded successfully!' };
        } catch (refundError) {
          logger.error('Refund failed:', (refundError as Error).message);
          return { message: 'Refund failed. Please contact support.' };
        }
      }

      // "success" or "duplicate": write the ledger either way. Each entry is
      // idempotent per payment, so a retry after a partial failure completes the
      // ledger instead of skipping it or writing it twice.
      await Promise.all([
        walletRepository.addTransaction(
          passengerId,
          passengerName,
          'debit',
          amountInRupees,
          `Payment for ride with Rider ${riderName}`,
          id,
          paymentId,
        ),
        walletRepository.addTransaction(
          riderId,
          riderName,
          'credit',
          amountRider,
          `Earnings from ride booking by Passenger ${passengerName}`,
          id,
          paymentId,
        ),
        walletRepository.addTransaction(
          'admin',
          'VoyaGo Admin',
          'credit',
          amountVoyaGo,
          `Platform fee from ride booking by Passenger ${passengerName}`,
          id,
          paymentId,
        ),
      ]);

      if (booking === 'success') {
        // Emails only for the first confirmation, never for a replay.
        notify(
          passengerEmail,
          'Ride Booking Confirmation',
          `Hello ${passengerName},\n\n` +
            `Your ride booking has been successfully confirmed!\n\n` +
            `Ride Details:\n` +
            `- Rider Name: ${riderName}\n` +
            `- Rider Phone: ${riderPhone}\n` +
            `- Amount Paid: ₹${amountInRupees} (via ${paymentType})\n\n` +
            `If you have any questions or need assistance, feel free to contact the rider directly or reach out to our support team.\n\n` +
            `Thank you for choosing VoyaGo. Have a safe journey!\n\n` +
            `Best regards,\nVoyaGo Team`,
        );
        notify(
          riderEmail,
          'New Ride Booking',
          `Hello ${riderName},\n\n` +
            `A new booking has been made for your ride!\n\n` +
            `Passenger Details:\n` +
            `- Name: ${passengerName}\n` +
            `- Phone: ${passengerPhone}\n` +
            `- Email: ${passengerEmail}\n` +
            `- Final Amount Paid: ₹${amountRider} after deducting the platform charge ₹${amountVoyaGo} (wallet)\n\n` +
            `Please feel free to contact the passenger if needed.\n\n` +
            `Thank you for being a part of the VoyaGo community. We wish you a great journey!\n\n` +
            `Best regards,\nVoyaGo Team`,
        );
      }

      return { message: 'success' };
    } catch (error) {
      logger.error('Error in paymentSuccess:', error);
      return { message: (error as Error).message };
    }
  };

  getRides = async () => {
    try {
      const rides = await rideRepository.findAll();
      if (rides && rides.length > 0) {
        return { rides };
      } else {
        return { message: 'No Rides Found' };
      }
    } catch (error) {
      return { message: (error as Error).message };
    }
  };

  /** The driver edits their ride; see planRideEdit for what may change. */
  updateRide = async (id: string, requesterId: string, changes: RideChanges) => {
    const fail = (message: string, reason = '') => ({ message, reason, seatsBooked: 0 });
    if (!requesterId) return fail('Forbidden');
    const ride = await rideRepository.findById(id).catch(() => null);
    if (!ride) return fail('Ride not found');
    if (ride.riderId !== requesterId) return fail('Forbidden');

    const plan = planRideEdit(ride, changes);
    if (!plan.ok) return fail(plan.message, plan.reason);

    if (plan.scheduleChanged) {
      const sameDay = await rideRepository.findActiveRide(
        requesterId,
        plan.update.rideDate.toISOString(),
      );
      const others = sameDay.filter((r) => String(r._id) !== String(ride._id));
      if (clashesWith(others, plan.update.rideTime, ride.duration)) {
        return fail('You have another ride within two hours of that time', 'conflict');
      }
    }

    const saved = await rideRepository.updateIfUnchanged(
      id,
      requesterId,
      plan.booked,
      plan.update as unknown as Record<string, unknown>,
    );
    if (!saved) {
      return fail(
        'Someone booked a seat while you were editing. Reload and try again.',
        'conflict',
      );
    }
    if (plan.booked > 0) {
      // Passengers paid for this ride as it was: tell them what moved.
      const before = ride.toObject();
      const driverName = await walletRepository.nameOf(requesterId).catch(() => null);
      rideChangedMails(
        before,
        { ...before, ...plan.update },
        before.passengers,
        driverName ?? undefined,
      ).forEach(send);
    }
    return {
      message: 'success',
      reason: '',
      seatsBooked: plan.booked,
      scheduleChanged: plan.scheduleChanged,
    };
  };

  /**
   * A passenger cancels their booking: every seat they hold on the ride goes
   * back on sale, refunded in full if it's at least 24 hours before departure.
   */
  cancelBooking = async (
    id: string,
    passengerId: string,
    driver: { name?: string; email?: string } = {},
  ) => {
    const fail = (message: string, reason = '') => ({ message, reason, seatsReleased: 0 });
    const ride = passengerId ? await rideRepository.findById(id).catch(() => null) : null;
    if (!ride) return fail('Ride not found');
    const seats = ride.toObject().passengers.filter((p: Passenger) => p.id === passengerId);
    if (seats.length === 0) return fail('Booking not found');
    if (ride.status === 'cancelled') return fail('The driver cancelled this ride', 'conflict');

    const { departed, refundable } = cancellationTerms(ride.rideDate, ride.rideTime);
    if (departed) return fail('This ride has already left', 'conflict');

    const released = await rideRepository.releaseBooking(id, passengerId, seats, refundable);
    if (!released) return fail('Your booking changed meanwhile. Reload and try again.', 'conflict');
    send(
      bookingCancelledMail(
        ride,
        driver,
        seats[0].name,
        seats.length,
        Math.max(released.numSeats, 0),
        refundable,
      ),
    );

    const paid = seats.filter((s: Passenger) => s.paymentId);
    const refundAmount = refundable
      ? paid.reduce(
          (sum: number, s: Passenger) => sum + (s.amountPaid ?? ride.pricePerSeat * 100),
          0,
        )
      : 0;
    let refundsPending = 0;
    if (refundable && paid.length > 0) {
      const { failed } = await settleRefunds(id).catch((error: Error) => {
        logger.error(`Refunds for cancelled booking on ride ${id} will be retried:`, error.message);
        return { refunded: 0, failed: paid.length };
      });
      refundsPending = failed;
    } else if (seats[0].email) {
      // No refund to send, so no refund email: confirm the cancellation itself.
      notify(
        seats[0].email,
        'Booking cancelled',
        `Hello ${seats[0].name},\n\nYou cancelled your booking for the ride from ` +
          `${ride.start_address} to ${ride.end_address}. It was less than 24 hours ` +
          `before departure, so there is no refund.\n\nVoyaGo Team`,
      );
    }
    return {
      message: 'success',
      reason: '',
      seatsReleased: seats.length,
      refundable,
      refundAmount,
      refundsPending,
    };
  };

  /** A user's ride history; a passenger gets seat counts but never other passengers. */
  getUserRides = async (userId: string) => {
    if (!userId) return { rides: [] };
    const rides = await rideRepository.findByUser(userId);
    return {
      rides: rides.map((ride) => {
        const driving = ride.riderId === userId;
        const booked = ride.passengers.filter((p) => p.id === userId);
        const given = (ride.cancelledBookings ?? []).filter((p) => p.id === userId);
        // Seats still held show as the booking; with none left, the cancelled ones do.
        const mine = booked.length > 0 ? booked : given;
        return {
          _id: String(ride._id),
          role: driving ? 'driver' : 'passenger',
          start_address: ride.start_address,
          end_address: ride.end_address,
          rideDate: new Date(ride.rideDate).toISOString(),
          rideTime: ride.rideTime,
          duration: ride.duration,
          pricePerSeat: ride.pricePerSeat,
          seatsLeft: Math.max(ride.numSeats, 0),
          seatsBooked: ride.passengers.length,
          mySeats: driving ? 0 : mine.length,
          refundStatus: driving ? '' : (mine.find((p) => p.refund)?.refund?.status ?? ''),
          bookingCancelled: !driving && booked.length === 0 && given.length > 0,
          status: ride.status,
          riderId: ride.riderId,
        };
      }),
    };
  };

  /**
   * The driver cancels; every paid seat is refunded in full. Refunds that fail
   * here stay on record and the retry sweep (startRefundRetries) finishes them.
   */
  cancelRide = async (
    id: string,
    requesterId: string,
  ): Promise<{ message: string; refunded?: number; refundsPending?: number }> => {
    try {
      if (!requesterId) return { message: 'Forbidden' };
      const result = await rideRepository.cancelByRider(id, requesterId);
      const messages = {
        cancelled: 'success',
        not_found: 'Ride not found',
        forbidden: 'Forbidden',
        already_cancelled: 'Ride is already cancelled',
      } as const;
      if (result !== 'cancelled') return { message: messages[result] };
      // The ride is cancelled and the refunds are on record whatever happens next.
      const refunds = await settleRefunds(id).catch((error: Error) => {
        logger.error(`Refunds for cancelled ride ${id} will be retried:`, error.message);
        return { refunded: 0, failed: 0 };
      });
      return { message: 'success', refunded: refunds.refunded, refundsPending: refunds.failed };
    } catch (error) {
      logger.error(`Error canceling ride with ID ${id}:`, (error as Error).message);
      return { message: `Error: ${(error as Error).message}` };
    }
  };
}
