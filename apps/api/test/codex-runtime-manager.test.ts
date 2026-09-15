import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { codexRuntimeKey, createCodexAppServerLaunch } from '../src/codex/codex-runtime.manager.js';

describe('Codex runtime launch', () => {
  it('isolates ChatGPT and Responses app-server processes for the same user', () => {
    expect(codexRuntimeKey('user-1', { type: 'chatgpt' })).toBe('user-1:chatgpt');
    expect(codexRuntimeKey('user-1', {
      type: 'responses', id: 'provider-1', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'secret', models: [],
    })).toBe('user-1:responses:provider-1');
  });

  it('uses an isolated CODEX_HOME, keeps native subagents enabled, and disables execution or network tools', () => {
    const launch = createCodexAppServerLaunch('user-1', 'D:/uvb-data', {
      Path: 'C:/Windows/System32',
      SystemRoot: 'C:/Windows',
      DATABASE_URL: 'mysql://secret',
      JWT_ACCESS_SECRET: 'secret',
    });

    expect(launch.codexHome).toBe(path.resolve('D:/uvb-data', 'agents/codex/user-1'));
    expect(launch.workspace).toBe(path.resolve('D:/uvb-data', 'agents/workspaces/user-1'));
    expect(launch.args).toEqual(expect.arrayContaining([
      'app-server', '--stdio', '--strict-config',
      '--disable', 'shell_tool', '--disable', 'unified_exec',
      '--disable', 'view_image', '--disable', 'browser_use', '--disable', 'computer_use',
      '--disable', 'image_generation', '-c', 'web_search="disabled"',
      '-c', 'agents.enabled=true',
      '-c', 'orchestrator.skills.enabled=false',
      '-c', 'orchestrator.mcp.enabled=false',
      '-c', 'tools.update_plan.enabled=false',
      '-c', 'tools.experimental_request_user_input.enabled=true',
      '--enable', 'default_mode_request_user_input',
    ]));
    expect(launch.args[launch.args.indexOf('multi_agent') - 1]).toBe('--enable');
    expect(launch.args).toContain('features.multi_agent_v2.enabled=false');
    expect(launch.modelCatalog).toBeUndefined();
    expect(launch.env).toMatchObject({ CODEX_HOME: launch.codexHome, Path: 'C:/Windows/System32', SystemRoot: 'C:/Windows' });
    expect(launch.env).not.toHaveProperty('DATABASE_URL');
    expect(launch.env).not.toHaveProperty('JWT_ACCESS_SECRET');
  });

  it('maps a loopback Agent proxy to the Docker host without exposing unrelated environment secrets', () => {
    const launch = createCodexAppServerLaunch('user-1', '/app/data', {
      PATH: '/usr/local/bin:/usr/bin',
      SERVER_RUNTIME: 'docker',
      DATABASE_URL: 'mysql://secret',
    }, { type: 'chatgpt', proxyUrl: 'http://127.0.0.1:7890' });

    expect(launch.env).toMatchObject({
      HTTP_PROXY: 'http://host.docker.internal:7890/',
      HTTPS_PROXY: 'http://host.docker.internal:7890/',
      ALL_PROXY: 'http://host.docker.internal:7890/',
      SSL_CERT_FILE: '/etc/ssl/certs/ca-certificates.crt',
    });
    expect(launch.env).not.toHaveProperty('DATABASE_URL');
  });

  it('launches a Responses text model without ChatGPT login and keeps its key out of arguments and catalog', () => {
    const launch = createCodexAppServerLaunch('user-1', '/app/data', { SERVER_RUNTIME: 'docker' }, {
      type: 'responses',
      id: 'provider-1',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'deepseek-secret-key',
      proxyUrl: null,
      models: [{ id: 'deepseek-v4-pro', displayName: 'DeepSeek V4 Pro', efforts: ['low', 'high', 'max'] }],
    });

    expect(launch.codexHome).toBe(path.resolve('/app/data', 'agents/codex/user-1/providers/provider-1'));
    expect(launch.env.UVB_AGENT_PROVIDER_API_KEY).toBe('deepseek-secret-key');
    expect(launch.args).toEqual(expect.arrayContaining([
      '-c', 'model_provider="uvb_text"',
      '-c', 'model_providers.uvb_text.wire_api="responses"',
      '-c', 'model_providers.uvb_text.env_key="UVB_AGENT_PROVIDER_API_KEY"',
      '-c', 'forced_login_method="api"',
    ]));
    expect(launch.args).not.toContain('forced_login_method="chatgpt"');
    expect(launch.args).not.toContain('preferred_auth_method="apikey"');
    expect(launch.args).toContain('features.multi_agent_v2.enabled=false');
    expect(JSON.stringify({ args: launch.args, catalog: launch.modelCatalog })).not.toContain('deepseek-secret-key');
    expect(launch.modelCatalog?.models[0]).toMatchObject({
      slug: 'deepseek-v4-pro',
      multi_agent_version: 'v1',
      supported_in_api: true,
      experimental_supported_tools: [],
      supports_search_tool: false,
      supports_reasoning_summaries: true,
      auto_compact_token_limit: 102_400,
    });
  });
});
