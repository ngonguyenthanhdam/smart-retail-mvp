import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth.types';
import { PromotionsService } from './promotions.service';

/** Store promotions: STORE_MANAGER of the assigned store only (not ADMIN, STAFF or CUSTOMER). */
@Controller('promotions')
@Roles('STORE_MANAGER')
export class PromotionsController {
  constructor(private readonly promotions: PromotionsService) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Query() query: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.promotions.list(query, user);
  }
  @Get('options')
  @Header('Cache-Control', 'no-store')
  options(@CurrentUser() user: AuthenticatedUser) {
    return this.promotions.options(user);
  }
  @Post()
  @Header('Cache-Control', 'no-store')
  create(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.promotions.create(body, user);
  }
  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  update(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.promotions.update(id, body, user);
  }
  @Post(':id/end')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  end(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.promotions.end(id, user);
  }
  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.promotions.remove(id, user);
  }
}
