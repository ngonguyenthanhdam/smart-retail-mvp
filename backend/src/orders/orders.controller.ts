import { Body, Controller, Get, Header, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth.types';
import { OrdersService } from './orders.service';
import { ShopService } from './shop.service';

/** Public store catalog projection (no login). */
@Controller('shop')
@Public()
export class ShopController {
  constructor(private readonly shop: ShopService) {}
  @Get('stores')
  @Header('Cache-Control', 'no-store')
  stores() {
    return this.shop.stores();
  }
  @Get('products')
  @Header('Cache-Control', 'no-store')
  products(@Query() query: unknown) {
    return this.shop.products(query);
  }
  @Get('categories')
  @Header('Cache-Control', 'no-store')
  categories(@Query() query: unknown) {
    return this.shop.categories(query);
  }
  @Get('images/:filename')
  @Header('Cache-Control', 'public, max-age=300')
  @Header('X-Content-Type-Options', 'nosniff')
  image(@Param('filename') filename: string) {
    return this.shop.image(filename);
  }
}

/**
 * Customer orders. Every handler names its roles: CUSTOMER places, pays for, reads and cancels
 * its own orders; store roles read and move orders of their store; ownership is checked again in the service.
 */
@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Post()
  @Roles('CUSTOMER')
  @Header('Cache-Control', 'no-store')
  place(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.orders.place(body, user);
  }

  @Get()
  @Roles('CUSTOMER', 'ADMIN', 'STORE_MANAGER', 'STAFF')
  @Header('Cache-Control', 'no-store')
  list(@Query() query: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.orders.list(query, user);
  }

  @Get(':id')
  @Roles('CUSTOMER', 'ADMIN', 'STORE_MANAGER', 'STAFF')
  @Header('Cache-Control', 'no-store')
  detail(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.orders.detail(id, user);
  }

  @Post(':id/cancel')
  @Roles('CUSTOMER')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  cancel(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.orders.customerCancel(id, body, user);
  }

  @Post(':id/payments')
  @Roles('CUSTOMER')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  pay(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.orders.pay(id, body, user);
  }

  @Post(':id/payments/:paymentId/cancel')
  @Roles('CUSTOMER')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  cancelPayment(@Param('id') id: string, @Param('paymentId') paymentId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.orders.cancelPayment(id, paymentId, user);
  }

  @Patch(':id/status')
  @Roles('ADMIN', 'STORE_MANAGER', 'STAFF')
  @Header('Cache-Control', 'no-store')
  status(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.orders.staffAction(id, body, user);
  }
}
