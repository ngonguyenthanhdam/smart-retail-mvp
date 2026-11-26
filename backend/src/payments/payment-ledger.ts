import { ConflictException, Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { SalesService } from '../sales/sales.service';

/** All reservation, reconciliation and invoice operations for a wallet use this same connection. */
@Injectable()
export class PaymentLedger implements OnModuleDestroy {
  readonly db: PrismaService;
  readonly sales: SalesService;
  readonly separate: boolean;

  constructor(config: ConfigService, primary: PrismaService, sales: SalesService) {
    const url = config.get<string>('POS_DEMO_DATABASE_URL');
    this.separate = !!url;
    this.db = url ? new PrismaService(new ConfigService({ DATABASE_URL: url })) : primary;
    this.sales = url ? new SalesService(this.db) : sales;
  }

  async onModuleDestroy() {
    if (this.separate) await this.db.$disconnect();
  }

  actor(user: AuthenticatedUser): AuthenticatedUser {
    if (!this.separate || user.role !== 'STAFF') return user;
    // Namespace per employee and store so local demo users and transferred staff cannot collide.
    const bytes = createHash('sha256').update(['retailsense-pos-demo', user.id, user.locationId].join('/')).digest();
    bytes[6] = (bytes[6]! & 15) | 0x80;
    bytes[8] = (bytes[8]! & 63) | 0x80;
    const id = bytes.subarray(0, 16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    return { ...user, id };
  }

  async recordCashier(tx: Prisma.TransactionClient, actor: AuthenticatedUser) {
    const username = 'pos-' + actor.id;
    const row = await tx.user.upsert({
      where: { id: actor.id }, update: {},
      create: {
        id: actor.id, username, email: username + '@pos.invalid', fullName: actor.fullName,
        passwordHash: '!', isActive: false, createdAt: new Date(),
        role: { connect: { code: 'STAFF' } }, location: { connect: { id: actor.locationId! } },
      },
      select: { username: true, isActive: true, locationId: true, role: { select: { code: true } } },
    });
    if (row.username !== username || row.isActive !== false || row.locationId !== actor.locationId || row.role.code !== 'STAFF')
      throw new ConflictException('Sandbox cashier identity mismatch.');
  }
}
