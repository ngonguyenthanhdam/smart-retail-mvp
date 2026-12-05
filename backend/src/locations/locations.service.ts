import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { deletionOptions, removeUnused } from '../common/unused-master';
import { PrismaService } from '../database/prisma.service';
import { databaseError, serializable } from '../common/database-errors';
import { assignGlobalProducts } from '../store-products/assignment';
import { uuidValue } from '../common/validation';
import { locationQuery, parseLocation } from './location.dto';

const locationSelect = {
  id: true,
  code: true,
  name: true,
  locationType: true,
  address: true,
  district: true,
  city: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** OBS-03: location codes differing only by letter case ("FC-ST01" / "fc-st01") are refused. */
async function codeFree(tx: Prisma.TransactionClient, code: string | undefined, id?: string) {
  if (!code) return;
  const other = await tx.location.findFirst({
    where: { code: { equals: code, mode: 'insensitive' }, ...(id ? { NOT: { id } } : {}) },
    select: { id: true },
  });
  if (other) throw new ConflictException('This code, username or email is already in use.');
}

@Injectable()
export class LocationsService {
  constructor(private readonly prisma: PrismaService) {}

  remove(id: string, actorId: string) { return removeUnused(this.prisma, 'locations', id, actorId); }

  async list(input: unknown) {
    const { search, status, type, page, pageSize } = locationQuery(input);
    const where: Prisma.LocationWhereInput = {
      deletedAt: null,
      ...(type ? { locationType: type } : {}),
      ...(status === 'active'
        ? { isActive: true }
        : status === 'inactive'
          ? { OR: [{ isActive: false }, { isActive: null }] }
          : {}),
      ...(search
        ? {
            AND: [
              {
                OR: ['code', 'name', 'city'].map((key) => ({
                  [key]: { contains: search, mode: 'insensitive' },
                })),
              },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction(
      [
        this.prisma.location.findMany({
          where,
          select: locationSelect,
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.prisma.location.count({ where }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return { items: await deletionOptions(this.prisma, 'locations', items), total, page, pageSize };
  }

  async detail(rawId: string) {
    const location = await this.prisma.location.findFirst({
      where: { id: uuidValue(rawId), deletedAt: null },
      select: locationSelect,
    });
    if (!location) throw new NotFoundException('Location not found.');
    return location;
  }

  private async requireSingleWarehouse(
    tx: Prisma.TransactionClient,
    locationType: string,
    active: boolean,
    exceptId?: string,
  ) {
    if (
      locationType === 'CENTRAL_WAREHOUSE' &&
      active &&
      (await tx.location.count({
        where: {
          locationType: 'CENTRAL_WAREHOUSE',
          isActive: true,
          deletedAt: null,
          ...(exceptId ? { id: { not: exceptId } } : {}),
        },
      }))
    )
      throw new ConflictException(
        'An active central warehouse already exists. Deactivate it before activating another.',
      );
  }

  async create(input: unknown) {
    const data = parseLocation(input);
    try {
      return await serializable(this.prisma,
        async (tx) => {
          await codeFree(tx, data.code);
          const location = await tx.location.create({
            data: { ...data, createdAt: new Date() },
            select: locationSelect,
          });
          if (location.locationType === 'STORE' && location.isActive)
            await assignGlobalProducts(tx, location.id);
          return location;
        },
      );
    } catch (error) {
      databaseError(error);
    }
  }

  async update(rawId: string, input: unknown) {
    const id = uuidValue(rawId);
    const data = parseLocation(input, true);
    try {
      return await serializable(this.prisma,
        async (tx) => {
          const current = await tx.location.findFirst({ where: { id, deletedAt: null } });
          if (!current) throw new NotFoundException('Location not found.');
          await codeFree(tx, data.code, id);
          const active = data.isActive ?? current.isActive === true;
          if (!active && current.isActive) {
            if (await tx.payment.count({ where: { locationId: id, status: { in: ['CREATING', 'VERIFYING', 'PENDING', 'REVIEW_REQUIRED'] } } }))
              throw new ConflictException({ code: 'OPEN_PAYMENT', message: 'This location has an open payment. Settle or reconcile it first.' });
            if (await tx.purchaseOrder.count({ where: { locationId: id, status: 'DRAFT' } }))
              throw new ConflictException({ code: 'OPEN_PURCHASE', message: 'Receive, cancel or delete the draft purchases of this location first.' });
          }
          const type = data.locationType ?? current.locationType;
          if (type !== 'STORE' && (await tx.storeProduct.count({ where: { locationId: id } }))) {
            throw new ConflictException(
              'A location with store product configurations must remain a store.',
            );
          }
          if (
            !active &&
            (await tx.user.count({ where: { locationId: id, isActive: true, deletedAt: null } }))
          ) {
            throw new ConflictException(
              'Transfer or deactivate the active accounts assigned to this location first.',
            );
          }
          if (
            type !== 'STORE' &&
            (await tx.user.count({
              where: {
                locationId: id,
                deletedAt: null,
                role: { code: { in: ['STORE_MANAGER', 'STAFF'] } },
              },
            }))
          )
            throw new ConflictException(
              'Transfer the manager and staff accounts before changing this location to a warehouse.',
            );
          await this.requireSingleWarehouse(tx, type, active, id);
          const location = await tx.location.update({ where: { id }, data, select: locationSelect });
          if (active && type === 'STORE' && (!current.isActive || current.locationType !== 'STORE'))
            await assignGlobalProducts(tx, id);
          return location;
        },
      );
    } catch (error) {
      databaseError(error);
    }
  }
}
