import { Module } from '@nestjs/common';
import { GeminiClient } from './gemini.client';

/** One Gemini client (and one in-memory quota) shared by the ADMIN and CUSTOMER assistants. */
@Module({
  providers: [GeminiClient],
  exports: [GeminiClient],
})
export class AiProviderModule {}
