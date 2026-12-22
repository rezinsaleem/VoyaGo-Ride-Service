import mongoose from 'mongoose';
import { env } from './env';
import { logger } from '../observability/logger';

/** Connects to MongoDB; rejects (so startup fails fast) if the database is unreachable. */
export async function connectDB(): Promise<void> {
  await mongoose.connect(env.MONGO_URI, { serverSelectionTimeoutMS: 10_000 });
  logger.info('MongoDB connected');
}

export async function disconnectDB(): Promise<void> {
  await mongoose.disconnect();
}

export default connectDB;
