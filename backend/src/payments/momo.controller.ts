import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth.types';
import { MomoService } from './momo.service';
import { PaymentLedger } from './payment-ledger';

@Controller('payments/momo')
export class MomoController {
  constructor(private readonly service: MomoService, private readonly ledger: PaymentLedger) {}
  @Get('receipts/:id')
  @Roles('ADMIN', 'STORE_MANAGER', 'STAFF')
  @Header('Cache-Control', 'no-store')
  async receipt(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    const row = await this.ledger.sales.detail(id, user, 'MOMO');
    return { ...row, sandboxDemo: this.ledger.separate };
  }
  @Get('register')
  @Roles('STAFF')
  @Header('Cache-Control', 'no-store')
  register(@CurrentUser() user: AuthenticatedUser) {
    return this.service.register(user);
  }
  @Get('review')
  @Roles('ADMIN', 'STORE_MANAGER', 'STAFF')
  @Header('Cache-Control', 'no-store')
  reviews(@CurrentUser() user: AuthenticatedUser) {
    return this.service.reviews(user);
  }
  @Post()
  @Roles('STAFF')
  @Header('Cache-Control', 'no-store')
  create(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(body, user);
  }
  @Get(':id')
  @Roles('ADMIN', 'STORE_MANAGER', 'STAFF')
  @Header('Cache-Control', 'no-store')
  detail(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.detail(id, user);
  }
  @Public()
  @Post('ipn')
  @HttpCode(204)
  async ipn(@Body() body: unknown) {
    await this.service.ipn(body);
  }
}
