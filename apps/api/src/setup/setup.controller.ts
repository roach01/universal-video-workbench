import { Body, Controller, Get, Post } from '@nestjs/common';
import {
  initializeServerInputSchema,
  testServerDatabaseInputSchema,
  testServerStorageInputSchema,
  type InitializeServerInput,
  type TestServerDatabaseInput,
  type TestServerStorageInput,
} from '@uvb/contracts';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { SetupService } from './setup.service.js';

@Controller('setup')
export class SetupController {
  constructor(private readonly setup: SetupService) {}

  @Get('status')
  status() { return this.setup.status(); }

  @Post('database/test')
  testDatabase(@Body(new ZodValidationPipe(testServerDatabaseInputSchema)) input: TestServerDatabaseInput) {
    return this.setup.testDatabase(input.database);
  }

  @Post('storage/test')
  testStorage(@Body(new ZodValidationPipe(testServerStorageInputSchema)) input: TestServerStorageInput) {
    return this.setup.testStorage(input.storage);
  }

  @Post('initialize')
  initialize(@Body(new ZodValidationPipe(initializeServerInputSchema)) input: InitializeServerInput) {
    return this.setup.initialize(input);
  }
}
