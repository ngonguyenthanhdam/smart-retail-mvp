import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth.types';
import { MAX_BYTES } from './import-file';
import { ImportsService } from './imports.service';

const uploadFile = FileInterceptor('file', {
  limits: { fileSize: MAX_BYTES, files: 1, fields: 4, parts: 6, fieldSize: 8192 },
});

@Controller('imports')
@Roles('ADMIN', 'STORE_MANAGER')
export class ImportsController {
  constructor(private readonly service: ImportsService) {}
  @Get('templates')
  @Header('Cache-Control', 'no-store')
  templates(@CurrentUser() user: AuthenticatedUser) {
    return this.service.definitions(user);
  }
  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Query() query: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.service.list(query, user);
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  detail(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.detail(id, user);
  }
  @Post('inspect')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(uploadFile)
  inspect(@Body() body: unknown, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.service.inspect(body, file, user);
  }
  @Post('preview')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(uploadFile)
  preview(
    @Body() body: unknown,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.upload(body, file, user);
  }
  @Post(':id/confirm')
  @Header('Cache-Control', 'no-store')
  confirm(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.service.confirm(id, body, user);
  }
  @Post(':id/cancel')
  @Header('Cache-Control', 'no-store')
  cancel(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.service.cancel(id, body, user);
  }
  @Post(':id/revalidate')
  @Header('Cache-Control', 'no-store')
  revalidate(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.revalidate(id, body, user);
  }
  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  dismiss(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.dismiss(id, user);
  }
}
