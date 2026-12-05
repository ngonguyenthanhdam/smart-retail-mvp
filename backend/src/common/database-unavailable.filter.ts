import { ArgumentsHost, Catch, HttpStatus } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Response } from 'express';

const UNREACHABLE_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '57P01', '57P03', '08001', '08006']);
const UNREACHABLE_KINDS = new Set(['DatabaseNotReachable', 'ConnectionClosed', 'SocketTimeout']);

/** True when the error (or one of its causes) says the database cannot be reached right now. */
export function databaseUnavailable(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current && typeof current === 'object' && depth < 6; depth += 1) {
    const value = current as { name?: unknown; code?: unknown; kind?: unknown; cause?: unknown; meta?: { driverAdapterError?: unknown } };
    if (value.name === 'PrismaClientInitializationError') return true;
    if (typeof value.code === 'string' && UNREACHABLE_CODES.has(value.code)) return true;
    if (typeof value.kind === 'string' && UNREACHABLE_KINDS.has(value.kind)) return true;
    current = value.cause ?? value.meta?.driverAdapterError;
  }
  return false;
}

/**
 * OBS-05: a database outage answers 503 (retry later) instead of 500, with no internal details.
 * Every other error keeps Nest's default handling.
 */
@Catch()
export class DatabaseUnavailableFilter extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    if (host.getType() === 'http' && databaseUnavailable(exception)) {
      const response = host.switchToHttp().getResponse<Response>();
      if (!response.headersSent) {
        response.status(HttpStatus.SERVICE_UNAVAILABLE).setHeader('Retry-After', '10').json({
          statusCode: 503,
          code: 'DATABASE_UNAVAILABLE',
          message: 'The service is temporarily unavailable. Please try again shortly.',
        });
        return;
      }
    }
    super.catch(exception, host);
  }
}
