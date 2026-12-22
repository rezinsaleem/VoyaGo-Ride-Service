import { format } from 'node:util';
import pino from 'pino';
import { env } from '../config/env';
import { requestContext } from './context';

/**
 * Structured JSON logger. Every line carries the service name and, inside a
 * request, its requestId (and userId once known) so one user action can be
 * followed across the gateway and the services.
 */
export const pinoLogger = pino({
  level: env.LOG_LEVEL,
  base: { service: 'ride-service' },
  timestamp: pino.stdTimeFunctions.isoTime,
  // Never write credentials to logs, wherever they appear in a logged object.
  redact: {
    paths: [
      'password',
      '*.password',
      'newPassword',
      '*.newPassword',
      'currentPassword',
      '*.currentPassword',
      'token',
      '*.token',
      'refreshToken',
      '*.refreshToken',
      'resetToken',
      '*.resetToken',
      'otp',
      '*.otp',
      'signature',
      '*.signature',
      'credential',
      '*.credential',
      'req.headers.authorization',
      'req.headers.cookie',
    ],
    censor: '[redacted]',
  },
  mixin() {
    const ctx = requestContext.getStore();
    return ctx ? { requestId: ctx.requestId, ...(ctx.userId ? { userId: ctx.userId } : {}) } : {};
  },
  hooks: {
    // Accept console-style calls, e.g. logger.error('Payment failed:', err):
    // an Error argument becomes the structured `err` field, the rest joins the message.
    logMethod(args, method) {
      if (typeof args[0] !== 'string' || args.length === 1) {
        return method.apply(this, args as Parameters<typeof method>);
      }
      const [msg, ...rest] = args as unknown[];
      const err = rest.find((a) => a instanceof Error);
      const others = rest.filter((a) => a !== err);
      const text = others.length ? `${msg} ${format(...others)}` : (msg as string);
      return err ? method.call(this, { err }, text) : method.call(this, text);
    },
  },
  ...(env.NODE_ENV === 'development' && process.stdout.isTTY
    ? {
        transport: {
          target: 'pino-pretty',
          options: { translateTime: 'HH:MM:ss.l', ignore: 'pid,hostname' },
        },
      }
    : {}),
});

type Level = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
/** Accepts pino's (obj, msg) form and console-style (msg, ...args); see hooks.logMethod. */
type LogFn = (msgOrObj: unknown, ...args: unknown[]) => void;

export const logger = pinoLogger as unknown as Omit<pino.Logger, Level> & Record<Level, LogFn>;
