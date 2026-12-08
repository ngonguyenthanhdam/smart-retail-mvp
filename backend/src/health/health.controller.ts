import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { Public } from '../auth/auth.decorators';

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Public()
  async check(): Promise<{ status: 'ok'; environment?: 'sandbox'; public?: true }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({
        status: 'error',
        message: 'Database unavailable',
      });
    }

    if (process.env.RETAILSENSE_SANDBOX === 'true') return { status: 'ok', environment: 'sandbox' };
    // Lets the public launcher confirm this backend accepts the configured public (ngrok) origin.
    return process.env.PUBLIC_ORIGIN?.trim() ? { status: 'ok', public: true } : { status: 'ok' };
  }
}
