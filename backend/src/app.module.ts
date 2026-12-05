import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { DatabaseUnavailableFilter } from './common/database-unavailable.filter';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from './config/environment';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { LocationsModule } from './locations/locations.module';
import { UsersModule } from './users/users.module';
import { UnitsModule } from './units/units.module';
import { ProductsModule } from './products/products.module';
import { StoreProductsModule } from './store-products/store-products.module';
import { InventoryModule } from './inventory/inventory.module';
import { PurchasesModule } from './purchases/purchases.module';
import { SalesModule } from './sales/sales.module';
import { ExpensesModule } from './expenses/expenses.module';
import { ReportsModule } from './reports/reports.module';
import { ForecastsModule } from './forecasts/forecasts.module';
import { ReplenishmentModule } from './replenishment/replenishment.module';
import { AlertsModule } from './alerts/alerts.module';
import { AiCenterModule } from './ai-center/ai-center.module';
import { CustomerAssistantModule } from './customer-assistant/customer-assistant.module';
import { PromotionsModule } from './promotions/promotions.module';
import { loadZaloPaySandboxEnv } from './config/zalopay-env';

// Committed ZaloPay Sandbox settings (backend/.env.zalopay) fill in only what the local configuration leaves empty.
loadZaloPaySandboxEnv();

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    HealthModule,
    AuthModule,
    LocationsModule,
    UsersModule,
    UnitsModule,
    ProductsModule,
    StoreProductsModule,
    InventoryModule,
    PurchasesModule,
    SalesModule,
    ExpensesModule,
    ReportsModule,
    ForecastsModule,
    ReplenishmentModule,
    AlertsModule,
    AiCenterModule,
    CustomerAssistantModule,
    PromotionsModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: DatabaseUnavailableFilter }],
})
export class AppModule {}
