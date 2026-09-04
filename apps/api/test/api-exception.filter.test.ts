import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiExceptionFilter } from '../src/common/api-exception.filter.js';

afterEach(() => vi.restoreAllMocks());

describe('ApiExceptionFilter', () => {
  it('does not write another response after streamed headers were sent', () => {
    const error = Object.assign(new Error('Premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' });
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const response = {
      headersSent: true,
      destroyed: true,
      status: vi.fn(() => { throw new Error('Cannot set headers after they are sent'); }),
      json: vi.fn(),
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', originalUrl: '/api/v1/storage/local/token', requestId: 'request-stream' }),
        getResponse: () => response,
      }),
    };

    expect(() => new ApiExceptionFilter().catch(error, host as never)).not.toThrow();
    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).not.toHaveBeenCalled();
  });

  it('logs an unexpected login failure with request context and the original stack', () => {
    const error = Object.assign(new Error('RefreshSession table is missing'), { code: 'P2021' });
    const loggerError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const request = { method: 'POST', originalUrl: '/api/v1/auth/login', requestId: 'request-123' };
    const host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    };

    new ApiExceptionFilter().catch(error, host as never);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      code: 'INTERNAL_ERROR',
      message: '服务器内部错误',
      requestId: 'request-123',
    });
    expect(loggerError).toHaveBeenCalledOnce();
    expect(loggerError).toHaveBeenCalledWith({
      event: 'http.request.failed',
      requestId: 'request-123',
      method: 'POST',
      path: '/api/v1/auth/login',
      status: 500,
      errorName: 'Error',
      errorCode: 'P2021',
      errorMessage: 'RefreshSession table is missing',
    }, error.stack);
  });

  it('redacts credentials from 5xx logs and omits the request query string', () => {
    const error = new Error('Cannot connect to mysql://admin:database-secret@db:3306/workbench; password=backup-secret');
    const loggerError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'POST', originalUrl: '/api/v1/auth/login?access_token=query-secret', requestId: 'request-456' }),
        getResponse: () => response,
      }),
    };

    new ApiExceptionFilter().catch(error, host as never);

    const [payload, stack] = loggerError.mock.calls[0]!;
    expect(payload).toEqual(expect.objectContaining({
      path: '/api/v1/auth/login',
      errorMessage: 'Cannot connect to mysql://[REDACTED]@db:3306/workbench; password=[REDACTED]',
    }));
    expect(stack).not.toContain('database-secret');
    expect(stack).not.toContain('backup-secret');
    expect(JSON.stringify(payload)).not.toContain('query-secret');
  });
});
