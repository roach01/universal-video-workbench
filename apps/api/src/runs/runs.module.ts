import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/assets.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { RunsController } from './runs.controller.js';
import { RunsService } from './runs.service.js';

@Module({ imports: [AuthModule, AssetsModule], controllers: [RunsController], providers: [RunsService], exports: [RunsService] })
export class RunsModule {}
