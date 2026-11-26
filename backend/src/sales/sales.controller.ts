import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth.types';
import { SalesService } from './sales.service';
import { PaymentLedger } from '../payments/payment-ledger';
@Controller('sales')
@Roles('ADMIN', 'STORE_MANAGER', 'STAFF')
export class SalesController {
  constructor(private readonly service: SalesService, private readonly ledger: PaymentLedger) {}
  @Post()
  @Roles('STAFF')
  @Header('Cache-Control', 'no-store')
  create(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(body, user);
  }
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Query() query: Record<string, unknown>, @CurrentUser() user: AuthenticatedUser) {
    if (this.ledger.separate && query.paymentMethod === 'MOMO') {
      const page = await this.ledger.sales.list(query, user);
      return { ...page, items: page.items.map(sale => ({ ...sale, sandboxDemo: true })) };
    }
    return this.service.list(query, user);
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  detail(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.detail(id, user);
  }
}
