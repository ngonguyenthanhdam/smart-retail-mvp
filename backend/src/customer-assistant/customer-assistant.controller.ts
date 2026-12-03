import { Body, Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CustomerAssistantService } from './customer-assistant.service';

/**
 * Shopping assistant of the storefront. CUSTOMER accounts only: the role and the customer id come
 * from the verified session cookie, never from the request body.
 */
@Controller('shop/assistant')
@Roles('CUSTOMER')
export class CustomerAssistantController {
  constructor(private readonly assistant: CustomerAssistantService) {}

  @Get('status')
  @Header('Cache-Control', 'no-store')
  status(@CurrentUser() user: AuthenticatedUser) {
    return this.assistant.status(user);
  }

  @Post('messages')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  ask(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.assistant.ask(body, user);
  }

  @Post('reset')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reset(@CurrentUser() user: AuthenticatedUser) {
    return this.assistant.reset(user);
  }
}
