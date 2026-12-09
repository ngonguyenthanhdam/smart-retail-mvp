import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { Prisma } from '../../generated/prisma/client';
import { serializable } from '../common/database-errors';
import { bodyObject, emailAddress, passwordValue, requiredText } from '../common/validation';
import { phoneValue } from '../orders/order-rules';
import { PrismaService } from '../database/prisma.service';
import { isRoleCode, type AuthenticatedUser } from './auth.types';
import { LoginLockout } from './login-lockout';

const accountSelect = {
  id: true,
  username: true,
  email: true,
  fullName: true,
  phone: true,
  isActive: true,
  deletedAt: true,
  locationId: true,
  role: { select: { code: true } },
  location: { select: { id: true, code: true, name: true, locationType: true } },
} as const;

type Account = Awaited<ReturnType<AuthService['findAccount']>>;
const INVALID_LOGIN = 'Invalid username/email or password.';
const LOCKED_LOGIN = 'Too many failed sign-in attempts. This account is locked for 5 minutes.';

/**
 * BUG-SEC-02: a session token names the password it was issued for (a short digest of the bcrypt
 * hash, not the password), so a password reset or change ends every older session.
 */
function passwordStamp(passwordHash: string) {
  return createHash('sha256').update(passwordHash).digest('base64url').slice(0, 16);
}
const tokenId = (token: string) => createHash('sha256').update(token).digest('base64url');

function lockedError(retryAfterSeconds: number) {
  return new HttpException(
    { statusCode: 429, message: LOCKED_LOGIN, error: 'Too Many Requests', code: 'LOGIN_LOCKED', retryAfterSeconds },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

@Injectable()
export class AuthService implements OnModuleInit {
  private dummyHash = '';
  private readonly lockout = new LoginLockout();
  /** Signed-out tokens (digest → expiry, ms) until they would expire anyway. In memory: one process. */
  private readonly revoked = new Map<string, number>();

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
      phone: account.phone ?? null,
      role: account.role.code,
      // A customer never carries a staff store scope, even if a legacy row has one.
      locationId: customer ? null : account.locationId,
      location: account.location && !customer
        ? { id: account.location.id, code: account.location.code, name: account.location.name }
        : null,
    };
  }

  private issueToken(id: string, passwordHash: string) {
    // jti: two sign-ins in the same second must not share a token (sign-out revokes one token).
    return this.jwt.signAsync({ sub: id, pwd: passwordStamp(passwordHash), jti: randomBytes(12).toString('base64url') });
  }

  /** Session check of the auth guard: account still allowed, token not signed out, password unchanged. */
  async sessionUser(id: string, stamp: unknown, token: string): Promise<AuthenticatedUser> {
    if (typeof stamp !== 'string' || this.isRevoked(token)) throw new UnauthorizedException();
    const account = await this.prisma.user.findUnique({ where: { id }, select: { ...accountSelect, passwordHash: true } });
    if (!account || passwordStamp(account.passwordHash) !== stamp) throw new UnauthorizedException();
    const user = this.normalize(account);
    if (!user) throw new UnauthorizedException();
    return user;
  }

  /** Sign-out: the token stops working on the server too, not only in this browser. */
  async revoke(token: string | undefined) {
    if (!token) return;
    const payload = await this.jwt.verifyAsync<{ exp?: unknown }>(token, { algorithms: ['HS256'] }).catch(() => null);
    if (!payload || typeof payload.exp !== 'number') return;
    const now = Date.now();
    for (const [id, expires] of this.revoked) if (expires <= now) this.revoked.delete(id);
    this.revoked.set(tokenId(token), payload.exp * 1000);
  }

  private isRevoked(token: string) {
    const expires = this.revoked.get(tokenId(token));
    return expires !== undefined && expires > Date.now();
  }

  /** Password reset: forget earlier failed sign-ins of this account so the new password works at once. */
  clearLoginLockout(id: string) {
    this.lockout.succeed(`#account:${id}`);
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
    // Username and email of one account share a counter; other text is counted as typed.
    const lockKey = account ? `#account:${account.id}` : key;
    const locked = this.lockout.lockedFor(lockKey);
    if (locked) throw lockedError(locked);
    const matches = await bcrypt.compare(password, account?.passwordHash ?? this.dummyHash);
    const user = this.normalize(account ?? null);
    if (!matches) {
      // Wrong password (or no such account): counted per identifier; the 5th failure locks it.
      const remainingAttempts = this.lockout.fail(lockKey);
      if (!remainingAttempts) throw lockedError(this.lockout.lockedFor(lockKey));
      throw new UnauthorizedException({ statusCode: 401, message: INVALID_LOGIN, error: 'Unauthorized', code: 'INVALID_LOGIN', remainingAttempts });
    }
    if (!user) throw new UnauthorizedException(INVALID_LOGIN);
    this.lockout.succeed(lockKey);
    return { user, token: await this.issueToken(user.id, account!.passwordHash) };
  }

  /** Self-service customer sign-up. The server assigns role CUSTOMER and no store scope. */
  async register(input: unknown): Promise<{ user: AuthenticatedUser; token: string }> {
    const { fullName, email, phone, password } = parseRegistration(input);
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
        data: { username, email, fullName, phone, passwordHash, roleId: role.id, locationId: null, isActive: true, createdAt: new Date() },
        select: { id: true },
      });
      return created.id;
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'This email is already registered.' });
      throw error;
    });
    const user = await this.currentUser(id);
    return { user, token: await this.issueToken(user.id, passwordHash) };
  }

  /** A customer edits only their own name and phone; role, email, store and password stay untouched. */
  async updateProfile(current: AuthenticatedUser, input: unknown): Promise<AuthenticatedUser> {
    if (current.role !== 'CUSTOMER') throw new ForbiddenException('Your role cannot perform this action.');
    const { fullName, phone } = parseProfile(input);
    await this.prisma.user.update({ where: { id: current.id }, data: { fullName, phone } });
    return this.currentUser(current.id);
  }
}

function fullNameValue(value: unknown) {
  const fullName = requiredText(value, 'Full name', 150).replace(/\s+/g, ' ');
  if (fullName.length < 2) throw new BadRequestException({ code: 'INVALID_NAME', message: 'Enter your full name.' });
  return fullName;
}

/** Profile update: full name required; an empty phone clears it (accounts created before phones existed). */
export function parseProfile(input: unknown) {
  const body = bodyObject(input, ['fullName', 'phone']);
  const fullName = fullNameValue(body.fullName);
  const phone = body.phone === null || (typeof body.phone === 'string' && !body.phone.trim()) ? null : phoneValue(body.phone);
  return { fullName, phone };
}

/** Self-service sign-up fields. The confirmation is compared here and never stored; no role field is accepted. */
export function parseRegistration(input: unknown) {
  const body = bodyObject(input, ['fullName', 'email', 'phone', 'password', 'confirmPassword']);
  const fullName = fullNameValue(body.fullName);
  const email = emailAddress(body.email).toLowerCase();
  const phone = phoneValue(body.phone);
  const password = passwordValue(body.password);
  if (body.confirmPassword !== undefined && body.confirmPassword !== password)
    throw new BadRequestException({ code: 'PASSWORD_MISMATCH', message: 'Passwords do not match.' });
  return { fullName, email, phone, password };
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
