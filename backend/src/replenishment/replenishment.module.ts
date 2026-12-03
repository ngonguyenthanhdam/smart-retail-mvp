import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { AlertsModule } from '../alerts/alerts.module';
import { PurchasesModule } from '../purchases/purchases.module';
import { ReplenishmentController } from './replenishment.controller';
import { ReplenishmentService } from './replenishment.service';
import { ReplenishmentCycleService } from './replenishment-cycle.service';
@Module({
  imports: [DatabaseModule, AlertsModule, PurchasesModule],
  controllers: [ReplenishmentController],
  providers: [ReplenishmentService, ReplenishmentCycleService],
  exports: [ReplenishmentCycleService, ReplenishmentService],
})
export class ReplenishmentModule {}
