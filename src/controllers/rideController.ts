import RideUseCase from '../useCases/rideUseCase';
import { RideRequest, RideSearchRequest } from '../utilities/interface';
import { logger } from '../observability/logger';
import { RideChanges } from '../utilities/rideEdit';

const rideUseCase = new RideUseCase();

export default class RideController {
  publishRide = async (
    call: { request: RideRequest },
    callback: (error: any, response: any) => void,
  ) => {
    const {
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
      rideDate,
      rideTime,
      pricePerSeat,
      car,
      additionalInfo,
      status,
      riderId,
    } = call.request;

    try {
      const response = await rideUseCase.publishRide(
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
        rideDate,
        rideTime,
        pricePerSeat,
        car,
        additionalInfo,
        status,
        riderId,
      );

      callback(null, response);
    } catch (error) {
      logger.error('Error while publishing ride:', error);

      callback(null, { error: (error as Error).message });
    }
  };

  getRide = async (
    call: {
      request: {
        id: string;
      };
    },
    callback: (error: any, response: any) => void,
  ) => {
    try {
      const { id } = call.request;
      const user = await rideUseCase.getRide(id);
      callback(null, user);
    } catch (error) {
      logger.error('Error fetching Ride:', error);
      callback(null, { error: (error as Error).message });
    }
  };

  searchRides = async (
    call: { request: RideSearchRequest },
    callback: (error: any, response: any) => void,
  ) => {
    const { start_lat, start_lng, start_address, end_lat, end_lng, end_address, date } =
      call.request;

    try {
      const response = await rideUseCase.searchRides(
        start_lat,
        start_lng,
        start_address,
        end_lat,
        end_lng,
        end_address,
        date,
      );
      callback(null, response);
    } catch (error) {
      logger.error('Error while Searching ride:', error);

      callback(null, { error: (error as Error).message });
    }
  };

  paymentSuccess = async (
    call: {
      request: {
        id: string;
        amount: number;
        paymentType: string;
        paymentId: string;
        passengerName: string;
        passengerId: string;
        passengerPhone: number;
        passengerImage: string;
        passengerEmail: string;
        riderId: string;
        riderName: string;
        riderEmail: string;
        riderPhone: number;
      };
    },
    callback: (error: any, response: any) => void,
  ) => {
    try {
      const {
        id,
        amount,
        paymentType,
        paymentId,
        passengerName,
        passengerId,
        passengerImage,
        passengerPhone,
        passengerEmail,
        riderId,
        riderName,
        riderEmail,
        riderPhone,
      } = call.request;
      const response = await rideUseCase.paymentSuccess(
        id,
        amount,
        paymentType,
        paymentId,
        passengerName,
        passengerId,
        passengerPhone,
        passengerImage,
        passengerEmail,
        riderId,
        riderName,
        riderEmail,
        riderPhone,
      );
      callback(null, response);
    } catch (error) {
      logger.error('Error while Booking:', error);
      callback(null, { error: (error as Error).message });
    }
  };

  getRides = async (call: any, callback: (error: any, response: any) => void) => {
    try {
      const rides = await rideUseCase.getRides();
      callback(null, rides);
    } catch (error) {
      logger.error('Error fetching Rides:', error);
      callback(null, { error: (error as Error).message });
    }
  };

  updateRide = async (
    call: { request: { id: string; requesterId: string } & RideChanges },
    callback: (error: Error | null, response: unknown) => void,
  ) => {
    const { id, requesterId, ...changes } = call.request;
    try {
      callback(null, await rideUseCase.updateRide(id, requesterId, changes));
    } catch (error) {
      logger.error('Error updating ride:', error);
      callback(null, { message: (error as Error).message });
    }
  };

  cancelBooking = async (
    call: { request: { id: string; passengerId: string; riderName?: string; riderEmail?: string } },
    callback: (error: Error | null, response: unknown) => void,
  ) => {
    try {
      const { id, passengerId, riderName, riderEmail } = call.request;
      callback(
        null,
        await rideUseCase.cancelBooking(id, passengerId, { name: riderName, email: riderEmail }),
      );
    } catch (error) {
      logger.error('Error cancelling booking:', error);
      callback(null, { message: (error as Error).message });
    }
  };

  getUserRides = async (
    call: { request: { userId: string } },
    callback: (error: Error | null, response: unknown) => void,
  ) => {
    try {
      callback(null, await rideUseCase.getUserRides(call.request.userId));
    } catch (error) {
      logger.error('Error fetching ride history:', error);
      callback(null, { rides: [], error: (error as Error).message });
    }
  };

  cancelRide = async (
    call: {
      request: {
        id: string;
        requesterId: string;
      };
    },
    callback: (error: any, response: any) => void,
  ) => {
    try {
      const { id, requesterId } = call.request;
      const response = await rideUseCase.cancelRide(id, requesterId);
      callback(null, response);
    } catch (error) {
      logger.error('Error fetching Rides:', error);
      callback(null, { error: (error as Error).message });
    }
  };
}
