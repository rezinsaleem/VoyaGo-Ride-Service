import { AsyncLocalStorage } from 'node:async_hooks';

/** Per-request data available to any code running on behalf of that request. */
export interface RequestContext {
  requestId: string;
  userId?: string;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

/** Accepts a caller-supplied request id only if it looks like one (no log injection). */
export function sanitizeRequestId(value: unknown): string | undefined {
  const id = Array.isArray(value) ? value[0] : value;
  return typeof id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(id) ? id : undefined;
}
