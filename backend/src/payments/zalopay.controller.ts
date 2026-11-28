import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth.types';
import { ZaloPayService } from './zalopay.service';

@Controller('payments/zalopay')
@Roles('STAFF')
export class ZaloPayController {
  constructor(private service: ZaloPayService) {}
  @Get('register')
  @Header('Cache-Control', 'no-store')
  register(@CurrentUser() user: AuthenticatedUser) {
    return this.service.register(user);
  }
  @Get('history')
  @Roles('ADMIN', 'STORE_MANAGER', 'STAFF')
  @Header('Cache-Control', 'no-store')
  history(@CurrentUser() user: AuthenticatedUser, @Query('cursor') cursor?: string) {
    return this.service.history(user, cursor);
  }
  @Post()
  create(@Body() input: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(input, user);
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  detail(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.detail(id, user);
  }
  @Post(':id/cancel')
  cancel(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.cancel(id, user);
  }
}
