import { ZaloPayGateway } from '../payments/zalopay-gateway';
import { ZaloPayService } from '../payments/zalopay.service';
import { ZaloPayController } from '../payments/zalopay.controller';
import { PaymentLedger } from '../payments/payment-ledger';
import { OrderRefunds } from '../payments/order-refunds';
import { Module } from '@nestjs/common';
import { OrdersController, ShopController } from '../orders/orders.controller';
import { OrdersService } from '../orders/orders.service';
import { ShopService } from '../orders/shop.service';
import { ProductImages } from '../products/product-images';
import { DatabaseModule } from '../database/database.module';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';
@Module({
  imports: [DatabaseModule],
  controllers: [SalesController, ZaloPayController, ShopController, OrdersController],
  exports: [PaymentLedger],
  providers: [SalesService, PaymentLedger, ZaloPayGateway, ZaloPayService, OrderRefunds, OrdersService, ShopService, ProductImages],
})
export class SalesModule {}
