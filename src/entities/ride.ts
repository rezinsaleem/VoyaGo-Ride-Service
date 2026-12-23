import mongoose, { Schema, Document } from 'mongoose';
import { GeoPoint, toPoint } from '../utilities/geo';

/**
 * Where a paid seat's refund stands after the driver cancels. Set to pending in
 * the same write that cancels the ride; "processing" is a claim by one worker,
 * and a claim older than a few minutes is taken over (the worker died).
 */
export interface Refund {
  status: 'pending' | 'processing' | 'refunded' | 'failed';
  attempts: number;
  claimedAt?: Date;
  refundId?: string;
  amount?: number; // paise actually refunded
  at?: Date;
  error?: string;
  /** Why it is owed: the driver cancelled the ride, or the passenger their booking. */
  reason?: 'ride_cancelled' | 'booking_cancelled';
}

// Define the Passenger interface
export interface Passenger {
  id: string;
  name: string;
  phoneNumber: number;
  image: string;
  paymentId?: string;
  email?: string; // for the refund email; absent on bookings made before refunds
  amountPaid?: number; // paise
  refund?: Refund;
}

export interface CancelledSeat extends Passenger {
  cancelledAt: Date;
}

// Define the Ride interface
interface RideInterface extends Document {
  start_lat: number;
  start_lng: number;
  start_address: string;
  end_lat: number;
  end_lng: number;
  end_address: string;
  routeName: string;
  distance: string;
  duration: string;
  numSeats: number;
  rideDate: string;
  rideTime: string;
  pricePerSeat: number;
  car: string;
  additionalInfo?: string;
  status: string;
  riderId: string;
  passengers: Passenger[]; // Define passengers as an array of Passenger objects
  cancelledBookings: CancelledSeat[];
  // Derived from the lat/lng fields; used by the geo search.
  start_location?: GeoPoint;
  end_location?: GeoPoint;
}

const PointSchema = new Schema(
  {
    type: { type: String, enum: ['Point'], required: true },
    coordinates: { type: [Number], required: true },
  },
  { _id: false },
);

/** One booked seat. */
const SeatSchema = new Schema({
  id: { type: String, required: true },
  name: { type: String, required: true },
  phoneNumber: { type: Number, required: true },
  image: { type: String, required: true },
  // Razorpay payment that paid for this seat; makes booking idempotent.
  paymentId: { type: String },
  email: { type: String },
  amountPaid: { type: Number },
  refund: {
    type: new Schema(
      {
        status: {
          type: String,
          enum: ['pending', 'processing', 'refunded', 'failed'],
          required: true,
        },
        attempts: { type: Number, default: 0 },
        claimedAt: Date,
        refundId: String,
        amount: Number,
        at: Date,
        error: String,
        reason: { type: String, enum: ['ride_cancelled', 'booking_cancelled'] },
      },
      { _id: false },
    ),
  },
});

/** A seat the passenger gave up: the seat as booked, plus when. */
const CancelledSeatSchema = new Schema({
  ...SeatSchema.obj,
  cancelledAt: { type: Date, required: true },
});

// Define the Ride schema
const RideSchema: Schema = new Schema(
  {
    start_lat: {
      type: Number,
      required: true,
    },
    start_lng: {
      type: Number,
      required: true,
    },
    start_address: {
      type: String,
      required: true,
    },
    end_lat: {
      type: Number,
      required: true,
    },
    end_lng: {
      type: Number,
      required: true,
    },
    end_address: {
      type: String,
      required: true,
    },
    routeName: {
      type: String,
      required: true,
    },
    distance: {
      type: String,
      required: true,
    },
    duration: {
      type: String,
      required: true,
    },
    numSeats: {
      type: Number,
      required: true,
    },
    rideDate: {
      type: Date,
      required: true,
    },
    rideTime: {
      type: String,
      required: true,
    },
    pricePerSeat: {
      type: Number,
      required: true,
    },
    car: {
      type: String,
      required: true,
    },
    additionalInfo: {
      type: String,
    },
    status: {
      type: String,
      default: 'Available',
    },
    riderId: {
      type: String,
      required: true,
    },
    passengers: {
      type: [SeatSchema],
      required: true,
      default: [],
    },
    // Bookings the passenger cancelled: kept for their history and refund.
    cancelledBookings: {
      type: [CancelledSeatSchema],
      default: [],
    },
  },
  {
    timestamps: true,
  },
);

RideSchema.add({ start_location: PointSchema, end_location: PointSchema });

// Keep the GeoJSON points in sync with the lat/lng the rest of the app uses.
RideSchema.pre('validate', function () {
  const ride = this as unknown as RideInterface;
  ride.start_location = toPoint({ lat: ride.start_lat, lng: ride.start_lng });
  ride.end_location = toPoint({ lat: ride.end_lat, lng: ride.end_lng });
});

// Search filters by day and status, then by distance from the start point.
RideSchema.index({ rideDate: 1, status: 1, start_location: '2dsphere' });
RideSchema.index({ end_location: '2dsphere' });
RideSchema.index({ riderId: 1, rideDate: 1 });
// Ride history: the rides a user has a seat on.
RideSchema.index({ 'passengers.id': 1, rideDate: -1 });
// Refunds still owed, for the retry sweep. Sparse: almost every ride has none.
RideSchema.index({ 'passengers.refund.status': 1 }, { sparse: true });
RideSchema.index({ 'cancelledBookings.refund.status': 1 }, { sparse: true });
// Ride history: bookings a passenger cancelled still show.
RideSchema.index({ 'cancelledBookings.id': 1 }, { sparse: true });

// Create the Ride model
const rideModel = mongoose.model<RideInterface>('Rides', RideSchema);

export default rideModel;
