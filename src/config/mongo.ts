import mongoose from 'mongoose';
import { env } from './env';

/** Connects to MongoDB; rejects (so startup fails fast) if the database is unreachable. */
export async function connectDB(): Promise<void> {
  await mongoose.connect(env.MONGO_URI, { serverSelectionTimeoutMS: 10_000 });
  console.log('MongoDB connected');
}

export async function disconnectDB(): Promise<void> {
  await mongoose.disconnect();
}

export default connectDB;
