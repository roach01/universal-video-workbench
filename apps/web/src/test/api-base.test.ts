import { describe, expect, it } from 'vitest';
import { resolveApiBaseUrl } from '../lib/api-base';

describe('resolveApiBaseUrl', () => {
  it('keeps loopback API requests on the same hostname as the web app', () => {
    expect(resolveApiBaseUrl('http://127.0.0.1:55001/api/v1', 'http://localhost:55000'))
      .toBe('http://localhost:55001/api/v1');
    expect(resolveApiBaseUrl('http://localhost:55001/api/v1', 'http://127.0.0.1:55000'))
      .toBe('http://127.0.0.1:55001/api/v1');
  });

  it('resolves a relative API path against the current origin', () => {
    expect(resolveApiBaseUrl('/api/v1', 'http://127.0.0.1:55000'))
      .toBe('http://127.0.0.1:55000/api/v1');
  });

  it('does not rewrite a configured remote API hostname', () => {
    expect(resolveApiBaseUrl('https://api.example.com/api/v1', 'https://app.example.com'))
      .toBe('https://api.example.com/api/v1');
  });
});
