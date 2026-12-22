// src/repositories/rideRepo.ts

import { PublishRideInterface } from "../utilities/interface";
import rideModel from "../entities/ride";

export default class RideRepository {

  async findRideByDate(date: string) {
    try {
      return await rideModel.find({
        rideDate: { $gte: date }, 
        status: "available" 
      }).lean();
    } catch (error) {
      console.error("Error finding active ride:", error);
      throw new Error("Error finding active ride");
    }
  }

  async findActiveRide(riderId: string, rideDate: string) {
    try {
      return await rideModel.find({
        riderId,
        rideDate,
        status: "available" 
      });
    } catch (error) {
      console.error("Error finding active ride:", error);
      throw new Error("Error finding active ride");
    }
  }

  // Method to save a new ride
  async saveRide(rideData: PublishRideInterface) {
    try {
      const newRide = new rideModel(rideData);
      await newRide.save();
      return { message: "RideCreated", rideId: newRide._id };
    } catch (error) {
      console.error("Error saving ride:", error);
      return { message: "ErrorSavingRide", error };
    }
  }

  // Method to find a ride by its ID
  async findRideById(rideId: any) {
    try {
      return await rideModel.findById(rideId);
    } catch (error) {
      console.error("Error finding ride by ID:", error);
      throw new Error("Error finding ride by ID");
    }
  }

  findById = async (id: string) => {
    try {
      const ride = await rideModel.findById(id)
      return ride;
    } catch (error) {
      console.error('Error finding ride: ', (error as Error).message);
      throw new Error('Ride search failed');
    }
  };

  /**
   * Cancels a ride only if `requesterId` is its driver. The ownership check and the
   * update are one atomic query, so there's no window between checking and writing.
   */
  cancelByRider = async (
    id: string,
    requesterId: string
  ): Promise<'cancelled' | 'not_found' | 'forbidden' | 'already_cancelled'> => {
    const updated = await rideModel.findOneAndUpdate(
      { _id: id, riderId: requesterId, status: { $ne: 'cancelled' } },
      { $set: { status: 'cancelled' } },
      { new: true }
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
    passenger: { id: string; name: string; phoneNumber: number; image: string },
    paymentId: string
  ): Promise<'success' | 'duplicate' | 'failed'> => {
    const updated = await rideModel.findOneAndUpdate(
      {
        _id: id,
        status: 'available',
        numSeats: { $gt: 0 },
        'passengers.paymentId': { $ne: paymentId },
      },
      {
        $push: { passengers: { ...passenger, paymentId } },
        $inc: { numSeats: -1 },
      },
      { new: true }
    );
    if (updated) return 'success';

    const ride = await rideModel.findById(id, { passengers: 1 }).lean();
    if (!ride) throw new Error('Ride not found');
    if (ride.passengers.some((p) => p.paymentId === paymentId)) return 'duplicate';
    return 'failed'; // full or no longer available
  };
  

  findAll = async () => {
    try {
      const rides = await rideModel.find()
      return rides;
    } catch (error) {
      console.error('Error finding Rides: ', (error as Error).message);
      throw new Error('Rides search failed');
    }
  }; 

  // Add other methods as needed (e.g., updateRide, deleteRide, etc.)
}
