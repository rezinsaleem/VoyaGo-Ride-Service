import path from 'path';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { env } from './config/env';
import { instrument } from './observability/grpc';
import RideController from './controllers/rideController';
import { logger } from './observability/logger';

const rideController = new RideController();
import { connectDB, disconnectDB } from './config/mongo';
import { startRefundRetries } from './useCases/refunds';
import RideRepository from './repositories/rideRepo';

// proto/ sits at the repo root, one level above both src/ and dist/.
const PROTO_PATH = path.resolve(__dirname, '../proto/ride.proto');

const packageDef = protoLoader.loadSync(PROTO_PATH, {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const grpcObject = grpc.loadPackageDefinition(packageDef) as any;
const serviceDef = grpcObject.ride?.Ride?.service;
if (!serviceDef) {
  logger.error('Failed to load the Ride service from ride.proto');
  process.exit(1);
}

const server = new grpc.Server();

server.addService(
  serviceDef,
  instrument({
    PublishRide: rideController.publishRide,
    GetRide: rideController.getRide,
    SearchRides: rideController.searchRides,
    PaymentSuccess: rideController.paymentSuccess,
    GetRides: rideController.getRides,
    CancelRide: rideController.cancelRide,
    GetUserRides: rideController.getUserRides,
    UpdateRide: rideController.updateRide,
    CancelBooking: rideController.cancelBooking,
  }),
);

async function start(): Promise<void> {
  await connectDB();
  const backfilled = await new RideRepository().backfillLocations();
  if (backfilled > 0) logger.info(`Added geo points to ${backfilled} existing rides`);
  const address = `${env.GRPC_HOST}:${env.GRPC_PORT}`;
  await new Promise<void>((resolve, reject) => {
    server.bindAsync(address, grpc.ServerCredentials.createInsecure(), (err) =>
      err ? reject(err) : resolve(),
    );
  });
  logger.info(`Ride-Service gRPC server listening on ${address}`);
  // Finish refunds that failed or were interrupted, now and every few minutes.
  startRefundRetries();
}

async function shutdown(signal: string): Promise<void> {
  logger.info(`${signal} received, shutting down Ride-Service`);
  setTimeout(() => process.exit(1), 10_000).unref();
  try {
    await new Promise<void>((resolve) => server.tryShutdown(() => resolve()));
    await disconnectDB();
    process.exit(0);
  } catch (err) {
    logger.error('Error during shutdown:', err);
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

start().catch((err) => {
  logger.error('Failed to start Ride-Service:', err);
  process.exit(1);
});
