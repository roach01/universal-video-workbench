import { ArgumentsHost, Catch, HttpException, HttpStatus, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DomainError } from './domain-error.js';

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<Request & { requestId?: string }>();
    const response = context.getResponse<Response>();
    const status = error instanceof HttpException ? error.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const domainError = error instanceof DomainError ? error : undefined;
    const message = error instanceof HttpException
      ? (typeof error.getResponse() === 'string' ? String(error.getResponse()) : (error.getResponse() as { message?: string }).message ?? error.message)
      : '服务器内部错误';

    response.status(status).json({
      code: domainError?.code ?? (status === 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR'),
      message,
      ...(domainError?.details === undefined ? {} : { details: domainError.details }),
      requestId: request.requestId ?? 'unknown',
    });
  }
}
