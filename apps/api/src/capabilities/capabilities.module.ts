import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CapabilitiesController } from './capabilities.controller.js';

@Module({ imports: [AuthModule], controllers: [CapabilitiesController] })
export class CapabilitiesModule {}
