import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { requestContext, sanitizeRequestId } from './context';
import { logger } from './logger';

type Callback = (error: { code?: number; message?: string } | null, response?: unknown) => void;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (call: any, callback: Callback) => unknown;

/**
 * Wraps gRPC handlers so each call runs in a request context (requestId from the
 * caller's `x-request-id` metadata) and produces one log line with its outcome
 * and duration.
 */
export function instrument<T extends Record<string, Handler>>(handlers: T): T {
  const wrapped: Record<string, Handler> = {};
  for (const [rpc, handler] of Object.entries(handlers)) {
    wrapped[rpc] = (call, callback) => {
      const requestId = sanitizeRequestId(call.metadata?.get('x-request-id')) ?? randomUUID();
      const started = performance.now();
      return requestContext.run({ requestId }, () =>
        handler(call, (error, response) => {
          const durationMs = Math.round((performance.now() - started) * 10) / 10;
          if (error)
            logger.warn({ rpc, code: error.code, durationMs }, `${rpc} failed: ${error.message}`);
          else logger.info({ rpc, durationMs }, `${rpc} ok`);
          callback(error, response);
        }),
      );
    };
  }
  return wrapped as T;
}
