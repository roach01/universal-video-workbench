import { describe, expect, it, vi } from 'vitest';
import { SystemSettingsController } from '../src/system-settings/system-settings.controller.js';

const admin = { id: 'admin-1', email: 'admin@example.test', role: 'ADMIN' as const };
const user = { id: 'user-1', email: 'user@example.test', role: 'USER' as const };

describe('SystemSettingsController', () => {
  it('restricts network policies to administrators and updates one group at a time', async () => {
    const policies = {
      web: { corsOrigins: ['http://localhost:55000'] },
      providers: { textProviderAllowedPrivateHosts: ['localhost'], comfyUiAllowedHosts: ['localhost'], imageResultAllowedHosts: ['getapib.org'] },
      skills: { gitAllowedHosts: ['github.com'] },
    };
    const serverConfig = {
      getNetworkPolicies: vi.fn().mockResolvedValue(policies),
      replaceNetworkPolicyGroup: vi.fn().mockResolvedValue({ ...policies, web: { corsOrigins: ['https://workbench.example.test'] } }),
    };
    const controller = new SystemSettingsController(serverConfig as never);

    expect(() => controller.get(user)).toThrowError(expect.objectContaining({ code: 'ADMIN_REQUIRED' }));
    await expect(controller.get(admin)).resolves.toEqual(policies);
    await controller.updateWeb(admin, { corsOrigins: ['https://workbench.example.test'] });
    expect(serverConfig.replaceNetworkPolicyGroup).toHaveBeenCalledWith('web', { corsOrigins: ['https://workbench.example.test'] });
  });
});
