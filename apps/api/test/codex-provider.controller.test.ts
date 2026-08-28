import { describe, expect, it } from 'vitest';
import { canUseCodexBrowserLogin } from '../src/agent-providers/codex-provider.controller.js';

describe('canUseCodexBrowserLogin', () => {
  it.each(['localhost', '127.0.0.1', '127.42.0.9', '::1', '[::1]'])('allows a local loopback browser at %s', (hostname) => {
    expect(canUseCodexBrowserLogin('local', hostname)).toBe(true);
  });

  it('uses device code for remote hosts and Docker', () => {
    expect(canUseCodexBrowserLogin('local', '192.168.1.8')).toBe(false);
    expect(canUseCodexBrowserLogin('local', 'studio.example.com')).toBe(false);
    expect(canUseCodexBrowserLogin('docker', 'localhost')).toBe(false);
  });
});
