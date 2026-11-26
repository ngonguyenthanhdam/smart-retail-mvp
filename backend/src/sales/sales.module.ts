import { MomoController } from '../payments/momo.controller';
import { MomoGateway } from '../payments/momo-gateway';
import { MomoService } from '../payments/momo.service';
import { PaymentLedger } from '../payments/payment-ledger';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';
@Module({
  imports: [DatabaseModule],
  controllers: [SalesController, MomoController],
  providers: [SalesService, PaymentLedger, MomoGateway, MomoService],
})
export class SalesModule {}
