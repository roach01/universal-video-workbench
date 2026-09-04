import { ArgumentsHost, Catch, HttpException, HttpStatus, Logger, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DomainError } from './domain-error.js';

function redactForLog(value: string): string {
  return value
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+:[^@\s/]+@/gi, '$1[REDACTED]@')
    .replace(/(\b(?:authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|password)\b\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]');
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(error: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<Request & { requestId?: string }>();
    const response = context.getResponse<Response>();
    const status = error instanceof HttpException ? error.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const domainError = error instanceof DomainError ? error : undefined;
    const rawErrorCode = domainError?.code ?? (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : undefined);
    const responseCommitted = response.headersSent || response.destroyed;
    const clientDisconnected = responseCommitted && (rawErrorCode === 'ERR_STREAM_PREMATURE_CLOSE' || rawErrorCode === 'ECONNRESET');
    const message = error instanceof HttpException
      ? (typeof error.getResponse() === 'string' ? String(error.getResponse()) : (error.getResponse() as { message?: string }).message ?? error.message)
      : '服务器内部错误';

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR && !clientDisconnected) {
      const errorCode = rawErrorCode?.slice(0, 64);
      const errorMessage = redactForLog(error instanceof Error ? error.message : String(error)).slice(0, 4_000);
      const errorStack = error instanceof Error && error.stack ? redactForLog(error.stack).slice(0, 20_000) : undefined;
      this.logger.error({
        event: 'http.request.failed',
        requestId: request.requestId ?? 'unknown',
        method: request.method,
        path: request.path ?? request.originalUrl?.split('?')[0] ?? request.url?.split('?')[0],
        status,
        errorName: error instanceof Error ? error.name : typeof error,
        ...(errorCode ? { errorCode } : {}),
        errorMessage,
      }, errorStack);
    }

    if (responseCommitted) return;
    response.status(status).json({
      code: domainError?.code ?? (status === 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR'),
      message,
      ...(domainError?.details === undefined ? {} : { details: domainError.details }),
      requestId: request.requestId ?? 'unknown',
    });
  }
}
