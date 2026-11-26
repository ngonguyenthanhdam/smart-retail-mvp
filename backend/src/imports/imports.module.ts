import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { PurchasesModule } from '../purchases/purchases.module';
import { ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';
import { ImportPlanner } from './import-plan';
@Module({
  imports: [DatabaseModule, PurchasesModule],
  controllers: [ImportsController],
  providers: [ImportsService, ImportPlanner],
})
export class ImportsModule {}
