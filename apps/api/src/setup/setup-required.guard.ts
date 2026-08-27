import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '../common/domain-error.js';
import { ServerConfigService } from '../server-config/server-config.service.js';

@Injectable()
export class SetupRequiredGuard implements CanActivate {
  constructor(private readonly serverConfig: ServerConfigService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const path = request.path.replace(/^\/api\/v1/, '');
    if (path === '/health' || path.startsWith('/health/') || path.startsWith('/setup/')) return true;
    await this.serverConfig.load();
    const status = this.serverConfig.getStatus();
    if (status.state === 'READY') return true;
    if (status.state === 'DEGRADED') {
      throw new DomainError('SERVER_DEGRADED', status.issue || '服务器配置异常', HttpStatus.SERVICE_UNAVAILABLE);
    }
    throw new DomainError('SETUP_REQUIRED', status.state === 'INITIALIZING' ? '服务器正在初始化' : '服务器尚未完成初始化', HttpStatus.SERVICE_UNAVAILABLE);
  }
}
