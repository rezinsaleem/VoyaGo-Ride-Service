import mongoose, { Schema, Document } from 'mongoose';
import { GeoPoint, toPoint } from '../utilities/geo';

// Define the Passenger interface
interface Passenger {
  id: string;
  name: string;
  phoneNumber: number;
  image: string;
  paymentId?: string;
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
      type: [
        {
          id: { type: String, required: true },
          name: { type: String, required: true },
          phoneNumber: { type: Number, required: true },
          image: { type: String, required: true },
          // Razorpay payment that paid for this seat; makes booking idempotent.
          paymentId: { type: String },
        },
      ],
      required: true,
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

// Create the Ride model
const rideModel = mongoose.model<RideInterface>('Rides', RideSchema);

export default rideModel;
