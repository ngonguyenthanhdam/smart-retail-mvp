import { Body, Controller, Get, Header, HttpCode, Patch, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { AUTH_COOKIE, authCookieOptions, readAuthCookie } from './auth-cookie';
import { CurrentUser, Public, Roles } from './auth.decorators';
import { AuthService } from './auth.service';
import { ROLE_CODES, type AuthenticatedUser } from './auth.types';
import { PasswordResetService } from './password-reset.service';
import { isStorefrontRequest, storefrontCustomerOnly } from './storefront-channel';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
    private readonly passwords: PasswordResetService,
  ) {}

  @Public()
  @Post('forgot-password')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  forgotPassword(@Body() body: unknown) {
    return this.passwords.request(body);
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async resetPassword(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.passwords.reset(body, isStorefrontRequest(request.headers));
    response.clearCookie(
      AUTH_COOKIE,
      authCookieOptions(this.config.getOrThrow<boolean>('AUTH_COOKIE_SECURE')),
    );
    return result;
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async login(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthenticatedUser> {
    const { user, token } = await this.auth.login(body);
    if (isStorefrontRequest(request.headers) && user.role !== 'CUSTOMER') {
      // The session was just issued; revoke it so it can never be used from the public URL.
      await this.auth.revoke(token);
      throw storefrontCustomerOnly();
    }
    response.cookie(AUTH_COOKIE, token, {
      ...authCookieOptions(this.config.getOrThrow<boolean>('AUTH_COOKIE_SECURE')),
      maxAge: this.config.getOrThrow<number>('JWT_EXPIRES_SECONDS') * 1000,
    });
    return user;
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    await this.auth.revoke(readAuthCookie(request.headers.cookie));
    response.clearCookie(
      AUTH_COOKIE,
      authCookieOptions(this.config.getOrThrow<boolean>('AUTH_COOKIE_SECURE')),
    );
  }

  @Public()
  @Post('register')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async register(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthenticatedUser> {
    const { user, token } = await this.auth.register(body);
    response.cookie(AUTH_COOKIE, token, {
      ...authCookieOptions(this.config.getOrThrow<boolean>('AUTH_COOKIE_SECURE')),
      maxAge: this.config.getOrThrow<number>('JWT_EXPIRES_SECONDS') * 1000,
    });
    return user;
  }

  @Roles(...ROLE_CODES)
  @Get('me')
  @Header('Cache-Control', 'no-store')
  me(@CurrentUser() user: AuthenticatedUser): AuthenticatedUser {
    return user;
  }

  @Roles('CUSTOMER')
  @Patch('me')
  @Header('Cache-Control', 'no-store')
  updateMe(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown): Promise<AuthenticatedUser> {
    return this.auth.updateProfile(user, body);
  }
}
