import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { AiProviderModule } from '../ai-provider/ai-provider.module';
import { CustomerAssistantController } from './customer-assistant.controller';
import { CustomerAssistantService } from './customer-assistant.service';
import { CustomerData } from './customer-data';

@Module({
  imports: [DatabaseModule, AiProviderModule],
  controllers: [CustomerAssistantController],
  providers: [CustomerAssistantService, CustomerData],
})
export class CustomerAssistantModule {}
