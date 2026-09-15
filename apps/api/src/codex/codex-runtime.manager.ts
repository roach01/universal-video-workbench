import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { serverDataDirectory } from '../config/environment.js';
import { CodexAppServerClient } from './codex-app-server.client.js';
import { CODEX_APP_SERVER_PROTOCOL_VERSION } from './protocol-version.js';

const IDLE_TIMEOUT_MS = 5 * 60_000;
const inheritedEnvironmentKeys = [
  'Path', 'PATH', 'PATHEXT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
] as const;

export interface CodexAppServerLaunch {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  codexHome: string;
  workspace: string;
  modelCatalog?: { models: Array<Record<string, unknown>> };
}

export interface CodexChatGptRuntimeProfile {
  type: 'chatgpt';
  proxyUrl?: string | null;
}

export interface CodexResponsesRuntimeProfile {
  type: 'responses';
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  proxyUrl?: string | null;
  models: Array<{ id: string; displayName: string; efforts: string[]; contextWindow?: number; supportsVision?: boolean }>;
}

export type CodexRuntimeProfile = CodexChatGptRuntimeProfile | CodexResponsesRuntimeProfile;

export function codexRuntimeKey(userId: string, profile: CodexRuntimeProfile): string {
  return profile.type === 'chatgpt' ? `${userId}:chatgpt` : `${userId}:responses:${profile.id}`;
}

function codexEntrypoint(): string {
  const require = createRequire(import.meta.url);
  return path.join(path.dirname(require.resolve('@openai/codex/package.json')), 'bin', 'codex.js');
}

export function createCodexAppServerLaunch(
  userId: string,
  dataDirectory = serverDataDirectory,
  sourceEnvironment: NodeJS.ProcessEnv = process.env,
  profile: CodexRuntimeProfile = { type: 'chatgpt' },
): CodexAppServerLaunch {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) throw new Error('Invalid user id for CODEX_HOME');
  if (profile.type === 'responses' && !/^[A-Za-z0-9_-]{1,128}$/.test(profile.id)) throw new Error('Invalid provider id for CODEX_HOME');
  const codexHome = profile.type === 'chatgpt'
    ? path.resolve(dataDirectory, 'agents', 'codex', userId)
    : path.resolve(dataDirectory, 'agents', 'codex', userId, 'providers', profile.id);
  const workspace = path.resolve(dataDirectory, 'agents', 'workspaces', userId);
  const env: NodeJS.ProcessEnv = { CODEX_HOME: codexHome };
  for (const key of inheritedEnvironmentKeys) {
    if (sourceEnvironment[key]) env[key] = sourceEnvironment[key];
  }
  if (sourceEnvironment.SERVER_RUNTIME === 'docker' && !env.SSL_CERT_FILE) {
    env.SSL_CERT_FILE = '/etc/ssl/certs/ca-certificates.crt';
  }
  if (profile.proxyUrl) {
    const proxy = new URL(profile.proxyUrl);
    if (sourceEnvironment.SERVER_RUNTIME === 'docker' && ['localhost', '127.0.0.1', '::1'].includes(proxy.hostname)) {
      proxy.hostname = 'host.docker.internal';
    }
    const proxyUrl = proxy.toString();
    env.HTTP_PROXY = proxyUrl;
    env.HTTPS_PROXY = proxyUrl;
    env.ALL_PROXY = proxyUrl;
    env.NO_PROXY = '127.0.0.1,localhost,::1';
  }
  const args = [
    codexEntrypoint(), 'app-server', '--stdio', '--strict-config',
      '--disable', 'shell_tool',
      '--disable', 'unified_exec',
      '--disable', 'shell_snapshot',
      '--disable', 'view_image',
      '--disable', 'browser_use',
      '--disable', 'browser_use_external',
      '--disable', 'browser_use_full_cdp_access',
      '--disable', 'computer_use',
      '--disable', 'image_generation',
      '--disable', 'in_app_browser',
      '--disable', 'in_app_local_automation',
      '--disable', 'apps',
      '--disable', 'plugins',
      '--disable', 'hooks',
      '--disable', 'memories',
      '--disable', 'skill_mcp_dependency_install',
      '--disable', 'goals',
      '--enable', 'skip_host_skill_discovery',
      '-c', 'web_search="disabled"',
      '-c', 'apps._default.enabled=false',
      '-c', 'agents.enabled=true',
      '-c', 'orchestrator.skills.enabled=false',
      '-c', 'orchestrator.mcp.enabled=false',
      '-c', 'tools.update_plan.enabled=false',
      '--enable', 'default_mode_request_user_input',
      '--enable', 'multi_agent',
      // Respect each model's catalog version instead of forcing V2 onto V1 models.
      '-c', 'features.multi_agent_v2.enabled=false',
      '-c', 'tools.experimental_request_user_input.enabled=true',
      '-c', 'approval_policy="never"',
      '-c', 'sandbox_mode="read-only"',
      '-c', 'cli_auth_credentials_store="file"',
      '-c', 'file_opener="none"',
      '-c', 'check_for_update_on_startup=false',
      '-c', 'feedback.enabled=false',
  ];
  let modelCatalog: CodexAppServerLaunch['modelCatalog'];
  if (profile.type === 'chatgpt') {
    args.push('-c', 'forced_login_method="chatgpt"');
  } else {
    env.UVB_AGENT_PROVIDER_API_KEY = profile.apiKey;
    const catalogPath = path.join(codexHome, 'models.json').replace(/\\/g, '/');
    args.push(
      '-c', 'model_provider="uvb_text"',
      '-c', `model_catalog_json=${JSON.stringify(catalogPath)}`,
      '-c', 'forced_login_method="api"',
      '-c', `model_providers.uvb_text.name=${JSON.stringify(profile.name)}`,
      '-c', `model_providers.uvb_text.base_url=${JSON.stringify(new URL(profile.baseUrl).toString())}`,
      '-c', 'model_providers.uvb_text.wire_api="responses"',
      '-c', 'model_providers.uvb_text.env_key="UVB_AGENT_PROVIDER_API_KEY"',
      '-c', 'model_providers.uvb_text.requires_openai_auth=false',
    );
    modelCatalog = {
      models: profile.models.map((model, index) => ({
        slug: model.id,
        prefer_websockets: false,
        support_verbosity: true,
        default_verbosity: 'low',
        apply_patch_tool_type: 'freeform',
        web_search_tool_type: 'text',
        input_modalities: model.supportsVision ? ['text', 'image'] : ['text'],
        supports_image_detail_original: false,
        truncation_policy: { mode: 'tokens', limit: 10_000 },
        supports_parallel_tool_calls: true,
        tool_mode: null,
        // DeepSeek drops v2 agent_message.encrypted_content task payloads.
        multi_agent_version: 'v1',
        use_responses_lite: false,
        include_skills_usage_instructions: false,
        auto_review_model_override: null,
        context_window: model.contextWindow ?? 128_000,
        max_context_window: model.contextWindow ?? 128_000,
        effective_context_window_percent: 95,
        auto_compact_token_limit: Math.floor((model.contextWindow ?? 128_000) * 0.8),
        comp_hash: '3000',
        reasoning_summary_format: 'experimental',
        default_reasoning_summary: 'none',
        display_name: model.displayName,
        description: `${profile.name} Responses API model`,
        default_reasoning_level: model.efforts.includes('high') ? 'high' : model.efforts[0] ?? 'medium',
        supported_reasoning_levels: model.efforts.map((effort) => ({ effort, description: `${effort} reasoning effort` })),
        shell_type: 'shell_command',
        visibility: 'list',
        minimal_client_version: '0.144.0',
        supported_in_api: true,
        availability_nux: null,
        upgrade: null,
        priority: index + 1,
        model_messages: { instructions_template: 'You are a constrained canvas orchestration agent.' },
        experimental_supported_tools: [],
        supports_search_tool: false,
        default_service_tier: null,
        supports_reasoning_summaries: true,
        base_instructions: 'You are a constrained canvas orchestration agent.',
      })),
    };
  }
  return {
    command: process.execPath,
    args,
    env,
    codexHome,
    workspace,
    ...(modelCatalog ? { modelCatalog } : {}),
  };
}

interface RuntimeEntry {
  client: CodexAppServerClient;
  child: ChildProcessWithoutNullStreams;
  references: number;
  idleTimer: NodeJS.Timeout | null;
}

@Injectable()
export class CodexRuntimeManager implements OnModuleDestroy {
  private readonly runtimes = new Map<string, RuntimeEntry>();
  private readonly starting = new Map<string, Promise<RuntimeEntry>>();

  async withClient<T>(
    userId: string,
    operation: (client: CodexAppServerClient) => Promise<T>,
    profile: CodexRuntimeProfile = { type: 'chatgpt' },
  ): Promise<T> {
    const runtimeKey = codexRuntimeKey(userId, profile);
    const entry = await this.ensure(userId, profile, runtimeKey);
    entry.references += 1;
    this.clearIdle(entry);
    try {
      return await operation(entry.client);
    } finally {
      entry.references -= 1;
      this.scheduleIdle(runtimeKey, entry);
    }
  }

  async retain(userId: string, profile: CodexRuntimeProfile = { type: 'chatgpt' }): Promise<() => void> {
    const runtimeKey = codexRuntimeKey(userId, profile);
    const entry = await this.ensure(userId, profile, runtimeKey);
    entry.references += 1;
    this.clearIdle(entry);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      entry.references -= 1;
      this.scheduleIdle(runtimeKey, entry);
    };
  }

  closeUser(userId: string): void {
    const prefix = `${userId}:`;
    for (const runtimeKey of [...this.runtimes.keys()]) {
      if (runtimeKey.startsWith(prefix)) this.closeRuntime(runtimeKey);
    }
  }

  private closeRuntime(runtimeKey: string): void {
    const entry = this.runtimes.get(runtimeKey);
    if (!entry) return;
    this.runtimes.delete(runtimeKey);
    this.clearIdle(entry);
    entry.client.close();
  }

  onModuleDestroy(): void {
    for (const runtimeKey of [...this.runtimes.keys()]) this.closeRuntime(runtimeKey);
  }

  private async ensure(userId: string, profile: CodexRuntimeProfile, runtimeKey: string): Promise<RuntimeEntry> {
    const existing = this.runtimes.get(runtimeKey);
    if (existing) return existing;
    const pending = this.starting.get(runtimeKey);
    if (pending) return pending;
    const starting = this.start(userId, profile, runtimeKey).finally(() => this.starting.delete(runtimeKey));
    this.starting.set(runtimeKey, starting);
    return starting;
  }

  private async start(userId: string, profile: CodexRuntimeProfile, runtimeKey: string): Promise<RuntimeEntry> {
    const launch = createCodexAppServerLaunch(userId, serverDataDirectory, process.env, profile);
    await mkdir(launch.codexHome, { recursive: true, mode: 0o700 });
    if (launch.modelCatalog) {
      await writeFile(path.join(launch.codexHome, 'models.json'), `${JSON.stringify(launch.modelCatalog, null, 2)}\n`, { mode: 0o600 });
    }
    await mkdir(launch.workspace, { recursive: true, mode: 0o555 });
    const workspaceEntries = await readdir(launch.workspace);
    if (workspaceEntries.length) throw new Error('Codex Agent workspace must remain empty');
    await chmod(launch.workspace, 0o555).catch(() => undefined);

    const child = spawn(launch.command, launch.args, {
      cwd: launch.workspace,
      env: launch.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stderr.on('data', () => undefined);
    const client = new CodexAppServerClient({ input: child.stdin, output: child.stdout, close: () => child.kill() });
    const entry: RuntimeEntry = { client, child, references: 0, idleTimer: null };
    child.once('exit', () => {
      if (this.runtimes.get(runtimeKey) === entry) this.runtimes.delete(runtimeKey);
      client.close(new Error('Codex app-server exited'));
    });
    try {
      const initialized = await client.initialize();
      if (!initialized.userAgent.includes(CODEX_APP_SERVER_PROTOCOL_VERSION)) throw new Error('Codex app-server protocol version mismatch');
      this.runtimes.set(runtimeKey, entry);
      this.scheduleIdle(runtimeKey, entry);
      return entry;
    } catch (error) {
      client.close(error instanceof Error ? error : new Error('Codex app-server failed to initialize'));
      throw error;
    }
  }

  private clearIdle(entry: RuntimeEntry): void {
    if (!entry.idleTimer) return;
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }

  private scheduleIdle(runtimeKey: string, entry: RuntimeEntry): void {
    this.clearIdle(entry);
    if (entry.references > 0) return;
    entry.idleTimer = setTimeout(() => {
      if (entry.references === 0 && this.runtimes.get(runtimeKey) === entry) this.closeRuntime(runtimeKey);
    }, IDLE_TIMEOUT_MS);
    entry.idleTimer.unref();
  }
}
