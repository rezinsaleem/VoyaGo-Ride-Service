import 'dotenv/config';
import { z } from 'zod';

/** Treats an empty string (e.g. `KEY=` in a .env file) as "not set". */
const optional = z.preprocess((v) => (v === '' ? undefined : v), z.string().optional());
const secret = z.string().min(16, 'must be at least 16 characters');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  GRPC_HOST: z.string().min(1).default('0.0.0.0'),
  GRPC_PORT: z.coerce.number().int().positive().default(50003),
  MONGO_URI: z.string().min(1).default('mongodb://localhost:27017/VoyaGo-Ride'),
  RAZORPAY_KEY_ID: optional,
  RAZORPAY_KEY_SECRET: optional,
  SMTP_USER: optional,
  SMTP_PASS: optional,
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:');
  for (const issue of parsed.error.issues) {
    console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;

/** Returns the value or throws a descriptive error naming the missing variable. */
export function requireEnv<K extends keyof Env>(key: K, feature: string): NonNullable<Env[K]> {
  const value = env[key];
  if (value === undefined || value === null) {
    throw new Error(`${feature} is not configured: set ${String(key)}`);
  }
  return value as NonNullable<Env[K]>;
}
