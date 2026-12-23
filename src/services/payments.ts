import Razorpay from 'razorpay';
import { requireEnv } from '../config/env';

let client: Razorpay | undefined;

/** The Razorpay client, created on first use so the service boots without payment keys. */
export function getRazorpay(): Razorpay {
  client ??= new Razorpay({
    key_id: requireEnv('RAZORPAY_KEY_ID', 'Payments'),
    key_secret: requireEnv('RAZORPAY_KEY_SECRET', 'Payments'),
  });
  return client;
}
