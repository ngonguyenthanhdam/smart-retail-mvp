import {
  BadRequestException,
  ConflictException,
  Injectable,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { Prisma } from '../../generated/prisma/client';
import { serializable } from '../common/database-errors';
import { bodyObject, emailAddress, passwordValue, requiredText } from '../common/validation';
import { PrismaService } from '../database/prisma.service';
import { isRoleCode, type AuthenticatedUser } from './auth.types';

const accountSelect = {
  id: true,
  username: true,
  email: true,
  fullName: true,
  isActive: true,
  deletedAt: true,
  locationId: true,
  role: { select: { code: true } },
  location: { select: { id: true, code: true, name: true, locationType: true } },
} as const;

type Account = Awaited<ReturnType<AuthService['findAccount']>>;
const INVALID_LOGIN = 'Invalid username/email or password.';

@Injectable()
export class AuthService implements OnModuleInit {
  private dummyHash = '';

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyHash = await bcrypt.hash(randomBytes(32).toString('hex'), 12);
  }

  findAccount(id: string) {
    return this.prisma.user.findUnique({ where: { id }, select: accountSelect });
  }

  private normalize(account: Account): AuthenticatedUser | null {
    if (
      !account ||
      account.isActive !== true ||
      account.deletedAt ||
      !isRoleCode(account.role.code)
    )
      return null;
    const customer = account.role.code === 'CUSTOMER';
    if (
      account.role.code !== 'ADMIN' && !customer &&
      (!account.locationId || account.location?.locationType !== 'STORE')
    )
      return null;
    return {
      id: account.id,
      username: account.username,
      email: account.email,
      fullName: account.fullName,
      role: account.role.code,
      // A customer never carries a staff store scope, even if a legacy row has one.
      locationId: customer ? null : account.locationId,
      location: account.location && !customer
        ? { id: account.location.id, code: account.location.code, name: account.location.name }
        : null,
    };
  }

  async currentUser(id: string): Promise<AuthenticatedUser> {
    const user = this.normalize(await this.findAccount(id));
    if (!user) throw new UnauthorizedException();
    return user;
  }

  async login(input: unknown): Promise<{ user: AuthenticatedUser; token: string }> {
    if (!input || typeof input !== 'object') throw new UnauthorizedException(INVALID_LOGIN);
    const { identifier, password } = input as Record<string, unknown>;
    if (
      typeof identifier !== 'string' ||
      typeof password !== 'string' ||
      !identifier.trim() ||
      identifier.trim().length > 255 ||
      !password ||
      Buffer.byteLength(password) > 72
    ) {
      throw new UnauthorizedException(INVALID_LOGIN);
    }

    const key = identifier.trim();
    let accounts = await this.prisma.user.findMany({
      where: { OR: [{ username: key }, { email: key }] },
      select: { ...accountSelect, passwordHash: true },
      take: 2,
    });
    // Emails are case-insensitive. Fall back only when the exact form matched nobody; an
    // ambiguous match (two legacy rows differing by case) still signs nobody in.
    if (!accounts.length)
      accounts = await this.prisma.user.findMany({
        where: { OR: [{ username: { equals: key, mode: 'insensitive' } }, { email: { equals: key, mode: 'insensitive' } }] },
        select: { ...accountSelect, passwordHash: true },
        take: 2,
      });
    const account = accounts.length === 1 ? accounts[0] : null;
    const matches = await bcrypt.compare(password, account?.passwordHash ?? this.dummyHash);
    const user = this.normalize(account ?? null);
    if (!matches || !user) throw new UnauthorizedException(INVALID_LOGIN);
    return { user, token: await this.jwt.signAsync({ sub: user.id }) };
  }

  /** Self-service customer sign-up. The server assigns role CUSTOMER and no store scope. */
  async register(input: unknown): Promise<{ user: AuthenticatedUser; token: string }> {
    const { fullName, email, password } = parseRegistration(input);
    const passwordHash = await bcrypt.hash(password, 12);
    const id = await serializable(this.prisma, async (tx) => {
      // Serialize sign-ups of the same address; the unique index is case-sensitive.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('register:' || ${email}))`;
      const taken = await tx.user.findFirst({
        where: { OR: [{ email: { equals: email, mode: 'insensitive' } }, { username: { equals: email, mode: 'insensitive' } }] },
        select: { id: true },
      });
      if (taken) throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'This email is already registered.' });
      const role = await tx.role.findUnique({ where: { code: 'CUSTOMER' } });
      if (!role) throw new ServiceUnavailableException('Customer accounts are not available yet.');
      const username = await uniqueUsername(tx, email);
      const created = await tx.user.create({
        data: { username, email, fullName, passwordHash, roleId: role.id, locationId: null, isActive: true, createdAt: new Date() },
        select: { id: true },
      });
      return created.id;
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'This email is already registered.' });
      throw error;
    });
    const user = await this.currentUser(id);
    return { user, token: await this.jwt.signAsync({ sub: user.id }) };
  }
}

export function parseRegistration(input: unknown) {
  const body = bodyObject(input, ['fullName', 'email', 'password']);
  const fullName = requiredText(body.fullName, 'Full name', 150).replace(/\s+/g, ' ');
  if (fullName.length < 2) throw new BadRequestException({ code: 'INVALID_NAME', message: 'Enter your full name.' });
  const email = emailAddress(body.email).toLowerCase();
  return { fullName, email, password: passwordValue(body.password) };
}

/** Username derived from the email local part: lowercase [a-z0-9._-], unique case-insensitively. */
async function uniqueUsername(tx: Prisma.TransactionClient, email: string) {
  const stem = (email.split('@')[0] ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9._-]+/g, '')
    .replace(/^[._-]+|[._-]+$/g, '').slice(0, 60) || 'customer';
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = attempt ? `${stem}.${randomBytes(3).toString('hex')}` : stem;
    // A username must never equal someone else's email, or the login identifier becomes ambiguous.
    const clash = await tx.user.findFirst({
      where: { OR: [{ username: { equals: candidate, mode: 'insensitive' } }, { email: { equals: candidate, mode: 'insensitive' } }] },
      select: { id: true },
    });
    if (!clash) return candidate;
  }
  throw new ConflictException({ code: 'USERNAME_GENERATION_FAILED', message: 'Try again.' });
}
