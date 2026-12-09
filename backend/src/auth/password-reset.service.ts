import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { hash } from 'bcrypt';
import { PrismaService } from '../database/prisma.service';
import { parseForgotPassword, parseResetPassword } from './password-reset.dto';
import { ResetMailer } from './reset-mailer.service';
import { AuthService } from './auth.service';
import { storefrontCustomerOnly } from './storefront-channel';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const GENERIC_RESPONSE = {
  message: 'If an account with that email exists, a password reset link has been sent.',
};

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly mailer: ResetMailer,
    private readonly auth: AuthService,
  ) {}

  /**
   * Origin of the e-mailed link. Internal accounts (ADMIN, STORE_MANAGER, STAFF) work on the store
   * computer only, so their link always opens the local back office (FRONTEND_ORIGIN, e.g.
   * http://localhost:3000) — never the public ngrok storefront, which refuses internal accounts.
   * Customers get LINK_ORIGIN (the public origin while the public demo runs).
   */
  private linkOrigin(roleCode: string): string {
    return roleCode === 'CUSTOMER'
      ? this.config.getOrThrow<string>('LINK_ORIGIN')
      : this.config.getOrThrow<string>('FRONTEND_ORIGIN');
  }

  async request(input: unknown): Promise<{ message: string }> {
    const { email: typed } = parseForgotPassword(input);
    const select = { id: true, email: true, role: { select: { code: true } } } as const;
    let users = await this.prisma.user.findMany({
      where: { email: typed, isActive: true, deletedAt: null },
      select,
      take: 2,
    });
    // Emails are case-insensitive (same rule as sign-in); an ambiguous match sends nothing.
    if (!users.length)
      users = await this.prisma.user.findMany({
        where: { email: { equals: typed, mode: 'insensitive' }, isActive: true, deletedAt: null },
        select,
        take: 2,
      });
    const user = users.length === 1 ? users[0] : null;
    if (!user) return GENERIC_RESPONSE;
    const email = user.email;

    const token = randomBytes(32).toString('hex');
    const tokenHash = digest(token);
    const updated = await this.prisma.user.updateMany({
      where: { id: user.id, email, isActive: true, deletedAt: null },
      data: {
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    });
    if (!updated.count) return GENERIC_RESPONSE;

    const link = new URL('/reset-password', this.linkOrigin(user.role.code));
    link.hash = new URLSearchParams({ token }).toString();
    try {
      await this.mailer.sendPasswordReset(email, link.toString());
    } catch {
      await this.prisma.user.updateMany({
        where: { id: user.id, passwordResetTokenHash: tokenHash },
        data: { passwordResetTokenHash: null, passwordResetExpiresAt: null },
      });
      this.logger.warn(
        'Password reset email could not be delivered. Check the SMTP service and configuration.',
      );
    }
    return GENERIC_RESPONSE;
  }

  async reset(input: unknown, storefront = false): Promise<{ message: string }> {
    const { token, newPassword } = parseResetPassword(input);
    const tokenHash = digest(token);
    const user = await this.prisma.user.findFirst({
      where: {
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { gt: new Date() },
        isActive: true,
        deletedAt: null,
      },
      select: { id: true, role: { select: { code: true } } },
    });
    if (!user) throw new BadRequestException('The reset link is invalid or has expired.');
    // The public storefront never changes an internal account's password; the link stays valid
    // so it can still be used on the store computer (http://localhost:3000).
    if (storefront && user.role.code !== 'CUSTOMER') throw storefrontCustomerOnly();

    const passwordHash = await hash(newPassword, 12);

    const result = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { gt: new Date() },
        isActive: true,
        deletedAt: null,
      },
      data: { passwordHash, passwordResetTokenHash: null, passwordResetExpiresAt: null },
    });
    if (result.count !== 1)
      throw new BadRequestException('The reset link is invalid or has expired.');
    // Failed attempts made before the reset must not keep the new password locked out.
    this.auth.clearLoginLockout(user.id);
    return { message: 'Your password has been reset. You can now sign in.' };
  }
}
