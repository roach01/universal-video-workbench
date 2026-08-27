import { Controller, Get, HttpException, HttpStatus } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service.js';
import { ServerConfigService } from './server-config/server-config.service.js';

@Controller('health')
export class HealthController {
  constructor(private readonly serverConfig: ServerConfigService, private readonly prisma: PrismaService) {}

  @Get()
  health() {
    return { status: 'ok' };
  }

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    await this.serverConfig.load();
    await this.prisma.refresh();
    const setup = this.serverConfig.getStatus();
    if (setup.state !== 'READY' || !this.prisma.isReady()) {
      throw new HttpException({ status: 'not-ready', setup }, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return { status: 'ready', setup };
  }
}
