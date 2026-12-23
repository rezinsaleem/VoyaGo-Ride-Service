// src/repositories/rideRepo.ts

import { PublishRideInterface } from '../utilities/interface';
import rideModel, { type Passenger } from '../entities/ride';

/** The two lists a paid seat can sit in. */
export type SeatList = 'passengers' | 'cancelledBookings';
import { EARTH_RADIUS_KM, LatLng } from '../utilities/geo';
import { logger } from '../observability/logger';

export default class RideRepository {
  /**
   * Available rides on a given day whose start is within `radiusKm` of `from` and
   * whose end is within `radiusKm` of `to`. Runs entirely in MongoDB on 2dsphere
   * indexes (previously: two paid Distance Matrix calls per ride, in a loop).
   */
  async findNearby(from: LatLng, to: LatLng, day: { start: Date; end: Date }, radiusKm: number) {
    const radians = radiusKm / EARTH_RADIUS_KM;
    return rideModel
      .find({
        status: 'available',
        numSeats: { $gt: 0 },
        rideDate: { $gte: day.start, $lt: day.end },
        start_location: { $geoWithin: { $centerSphere: [[from.lng, from.lat], radians] } },
        end_location: { $geoWithin: { $centerSphere: [[to.lng, to.lat], radians] } },
      })
      .lean();
  }

  /** One-off, idempotent: add GeoJSON points to rides created before geo search existed. */
  async backfillLocations(): Promise<number> {
    const result = await rideModel.updateMany({ start_location: { $exists: false } }, [
      {
        $set: {
          start_location: { type: 'Point', coordinates: ['$start_lng', '$start_lat'] },
          end_location: { type: 'Point', coordinates: ['$end_lng', '$end_lat'] },
        },
      },
    ]);
    return result.modifiedCount;
  }

  async findActiveRide(riderId: string, rideDate: string) {
    try {
      return await rideModel.find({
        riderId,
        rideDate,
        status: 'available',
      });
    } catch (error) {
      logger.error('Error finding active ride:', error);
      throw new Error('Error finding active ride', { cause: error });
    }
  }

  // Method to save a new ride
  async saveRide(rideData: PublishRideInterface) {
    try {
      const newRide = new rideModel(rideData);
      await newRide.save();
      return { message: 'RideCreated', rideId: newRide._id };
    } catch (error) {
      logger.error('Error saving ride:', error);
      return { message: 'ErrorSavingRide', error };
    }
  }

  // Method to find a ride by its ID
  async findRideById(rideId: any) {
    try {
      return await rideModel.findById(rideId);
    } catch (error) {
      logger.error('Error finding ride by ID:', error);
      throw new Error('Error finding ride by ID', { cause: error });
    }
  }

  findById = async (id: string) => {
    try {
      const ride = await rideModel.findById(id);
      return ride;
    } catch (error) {
      logger.error('Error finding ride: ', (error as Error).message);
      throw new Error('Ride search failed', { cause: error });
    }
  };

  /**
   * Cancels a ride only if `requesterId` is its driver. The ownership check and the
   * update are one atomic query, so there's no window between checking and writing.
   * The same write marks every paid seat's refund as pending, so a crash right
   * after cancelling can't leave a paid passenger without a refund on record.
   */
  cancelByRider = async (
    id: string,
    requesterId: string,
  ): Promise<'cancelled' | 'not_found' | 'forbidden' | 'already_cancelled'> => {
    const updated = await rideModel.findOneAndUpdate(
      { _id: id, riderId: requesterId, status: { $ne: 'cancelled' } },
      {
        $set: {
          status: 'cancelled',
          'passengers.$[paid].refund': { status: 'pending', attempts: 0, reason: 'ride_cancelled' },
        },
      },
      {
        new: true,
        arrayFilters: [{ 'paid.paymentId': { $exists: true }, 'paid.refund': { $exists: false } }],
      },
    );
    if (updated) return 'cancelled';

    const ride = await rideModel.findById(id, { riderId: 1, status: 1 }).lean();
    if (!ride) return 'not_found';
    if (ride.riderId !== requesterId) return 'forbidden';
    return 'already_cancelled';
  };

  /**
   * Books one seat in a single atomic update: the seat check, the decrement and the
   * passenger push happen together, so two passengers paying for the last seat at the
   * same moment can't both get it. Keyed on paymentId so a retried request is a no-op.
   */
  bookSeat = async (
    id: string,
    passenger: {
      id: string;
      name: string;
      phoneNumber: number;
      image: string;
      email?: string;
      amountPaid?: number;
    },
    paymentId: string,
  ): Promise<'success' | 'duplicate' | 'failed'> => {
    const updated = await rideModel.findOneAndUpdate(
      {
        _id: id,
        status: 'available',
        numSeats: { $gt: 0 },
        // A payment already used, even for a booking since cancelled, never books again.
        'passengers.paymentId': { $ne: paymentId },
        'cancelledBookings.paymentId': { $ne: paymentId },
      },
      {
        $push: { passengers: { ...passenger, paymentId } },
        $inc: { numSeats: -1 },
      },
      { new: true },
    );
    if (updated) return 'success';

    const ride = await rideModel
      .findById(id, { 'passengers.paymentId': 1, 'cancelledBookings.paymentId': 1 })
      .lean();
    if (!ride) throw new Error('Ride not found');
    const used = [...ride.passengers, ...(ride.cancelledBookings ?? [])];
    if (used.some((p) => p.paymentId === paymentId)) return 'duplicate';
    return 'failed'; // full or no longer available
  };

  findAll = async () => {
    try {
      const rides = await rideModel.find();
      return rides;
    } catch (error) {
      logger.error('Error finding Rides: ', (error as Error).message);
      throw new Error('Rides search failed', { cause: error });
    }
  };

  /**
   * Gives a passenger's seats back: moves their `seats` from `passengers` to
   * `cancelledBookings` and frees them, in one write. It only applies while the
   * ride is available and the passenger still holds exactly as many seats as
   * the caller read, so a seat booked or cancelled meanwhile makes it a no-op
   * (returns null) instead of being lost. Paid seats get a pending refund when
   * `refundable`.
   */
  releaseBooking = async (
    rideId: string,
    passengerId: string,
    seats: Passenger[],
    refundable: boolean,
  ) => {
    const cancelledAt = new Date();
    const moved = seats.map((seat) => ({
      ...seat,
      cancelledAt,
      ...(refundable && seat.paymentId
        ? { refund: { status: 'pending', attempts: 0, reason: 'booking_cancelled' } }
        : {}),
    }));
    const held = {
      $size: { $filter: { input: '$passengers', cond: { $eq: ['$$this.id', passengerId] } } },
    };
    return rideModel.findOneAndUpdate(
      { _id: rideId, status: 'available', $expr: { $eq: [held, seats.length] } },
      {
        $pull: { passengers: { id: passengerId } },
        $push: { cancelledBookings: { $each: moved } },
        $inc: { numSeats: seats.length },
      },
      { new: true },
    );
  };

  /** Owed refunds in `list`: pending or failed under the limit, or a stale claim. */
  private owed = (staleBefore: Date, maxAttempts: number) => ({
    $or: [
      { 'refund.status': { $in: ['pending', 'failed'] }, 'refund.attempts': { $lt: maxAttempts } },
      { 'refund.status': 'processing', 'refund.claimedAt': { $lt: staleBefore } },
    ],
  });

  /**
   * Claims one seat's refund for this worker: pending or failed (under the
   * attempt limit), or a processing claim older than `staleBefore`. Returns the
   * ride if this call won the claim, null if someone else holds it or it's done.
   */
  claimRefund = async (
    rideId: string,
    paymentId: string,
    staleBefore: Date,
    maxAttempts: number,
    list: SeatList = 'passengers',
  ) =>
    rideModel
      .findOneAndUpdate(
        {
          _id: rideId,
          [list]: { $elemMatch: { paymentId, ...this.owed(staleBefore, maxAttempts) } },
        },
        {
          $set: {
            [`${list}.$.refund.status`]: 'processing',
            [`${list}.$.refund.claimedAt`]: new Date(),
          },
          $inc: { [`${list}.$.refund.attempts`]: 1 },
        },
        { new: true },
      )
      .lean();

  /** Records how a claimed refund ended. */
  finishRefund = async (
    rideId: string,
    paymentId: string,
    outcome:
      | { status: 'refunded'; refundId: string; amount: number }
      | { status: 'failed'; error: string },
    list: SeatList = 'passengers',
  ) => {
    const at = `${list}.$.refund`;
    const set: Record<string, unknown> = { [`${at}.status`]: outcome.status };
    if (outcome.status === 'refunded') {
      set[`${at}.refundId`] = outcome.refundId;
      set[`${at}.amount`] = outcome.amount;
      set[`${at}.at`] = new Date();
    } else {
      set[`${at}.error`] = outcome.error;
    }
    await rideModel.updateOne({ _id: rideId, [`${list}.paymentId`]: paymentId }, { $set: set });
  };

  /** Ids of rides with refunds still to make (or stuck mid-claim), oldest first. */
  findRefundsDue = async (staleBefore: Date, maxAttempts: number, limit = 50) =>
    rideModel
      .find(
        {
          $or: [
            { passengers: { $elemMatch: this.owed(staleBefore, maxAttempts) } },
            { cancelledBookings: { $elemMatch: this.owed(staleBefore, maxAttempts) } },
          ],
        },
        { _id: 1 },
      )
      .sort({ updatedAt: 1 })
      .limit(limit)
      .lean();

  /**
   * Applies a planned edit only if the ride is still the driver's, still
   * available, and still has exactly `booked` passengers. A seat booked between
   * reading the ride and saving makes this a no-op (returns null) instead of
   * writing a seat count that no longer adds up.
   */
  updateIfUnchanged = async (
    id: string,
    riderId: string,
    booked: number,
    update: Record<string, unknown>,
  ) =>
    rideModel.findOneAndUpdate(
      { _id: id, riderId, status: 'available', passengers: { $size: booked } },
      { $set: update },
      { new: true },
    );

  /**
   * Rides `userId` drives or has a seat on, newest day first, capped at `limit`.
   * Each side of the $or has its own index (riderId, passengers.id).
   */
  findByUser = async (userId: string, limit = 100) =>
    rideModel
      .find(
        {
          $or: [
            { riderId: userId },
            { 'passengers.id': userId },
            { 'cancelledBookings.id': userId },
          ],
        },
        {
          start_address: 1,
          end_address: 1,
          rideDate: 1,
          rideTime: 1,
          duration: 1,
          pricePerSeat: 1,
          numSeats: 1,
          status: 1,
          riderId: 1,
          'passengers.id': 1,
          'passengers.refund.status': 1,
          'cancelledBookings.id': 1,
          'cancelledBookings.refund.status': 1,
        },
      )
      .sort({ rideDate: -1, _id: -1 })
      .limit(limit)
      .lean();
}
