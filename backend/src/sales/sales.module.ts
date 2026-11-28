import { ZaloPayGateway } from '../payments/zalopay-gateway';
import { ZaloPayService } from '../payments/zalopay.service';
import { ZaloPayController } from '../payments/zalopay.controller';
import { PaymentLedger } from '../payments/payment-ledger';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';
@Module({
  imports: [DatabaseModule],
  controllers: [SalesController, ZaloPayController],
  exports: [PaymentLedger],
  providers: [SalesService, PaymentLedger, ZaloPayGateway, ZaloPayService],
})
export class SalesModule {}
