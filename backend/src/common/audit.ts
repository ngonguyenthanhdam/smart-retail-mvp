import type { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../database/prisma.service';

export const jsonValue = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

export const audit = (
  tx: Prisma.TransactionClient | PrismaService,
  actorId: string,
  action: string,
  recordId: string,
  detail: unknown = {},
) => tx.aiAuditEvent.create({ data: { actorId, action, recordId, detail: jsonValue(detail) } });
