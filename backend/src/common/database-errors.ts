import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../database/prisma.service';

/** PostgreSQL aborted the transaction (serialization failure or deadlock), including raw queries (P2010). */
function writeConflict(error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2034') return true;
    const cause = (error.meta as { driverAdapterError?: { cause?: { kind?: string; originalCode?: string } } } | undefined)
      ?.driverAdapterError?.cause;
    if (error.code === 'P2010' && (cause?.kind === 'TransactionWriteConflict' || cause?.originalCode === '40001' || cause?.originalCode === '40P01'))
      return true;
  }
  return error instanceof Error && error.name === 'DriverAdapterError' &&
    typeof error.cause === 'object' && error.cause !== null &&
    'kind' in error.cause && error.cause.kind === 'TransactionWriteConflict';
}

// Retry only transactions that PostgreSQL aborted; never retry an ambiguous commit.
export async function serializable<T>(
  prisma: PrismaService,
  action: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(action, { isolationLevel: 'Serializable', timeout: 15000 });
    } catch (error) {
      if (!writeConflict(error) || attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
}

export function databaseError(
  error: unknown,
  duplicateMessage = 'This code, username or email is already in use.',
): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      throw new ConflictException(duplicateMessage);
    }
  }
  if (writeConflict(error)) {
    throw new ConflictException('The data changed while saving. Refresh and try again.');
  }

  throw error;
}
