import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dataDirectory = await mkdtemp(path.join(tmpdir(), 'uvb-codex-responses-inspect-'));
let capturedRequest = null;
const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  if (request.method === 'POST') {
    capturedRequest = {
      path: request.url,
      authorized: request.headers.authorization === 'Bearer smoke-key',
      body: JSON.parse(body),
    };
  }
  response.writeHead(502, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: { message: 'intentional smoke response' } }));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Failed to start mock Responses server');

process.env.SERVER_DATA_DIR = dataDirectory;
const { CodexAppServerClient } = await import('../dist/codex/codex-app-server.client.js');
const { createCodexAppServerLaunch } = await import('../dist/codex/codex-runtime.manager.js');
const profile = {
  type: 'responses',
  id: 'smoke-provider',
  name: 'Smoke Responses',
  baseUrl: `http://127.0.0.1:${address.port}`,
  apiKey: 'smoke-key',
  models: [{ id: 'deepseek-v4-pro', displayName: 'DeepSeek V4 Pro', efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], contextWindow: 1_048_576 }],
};
const launch = createCodexAppServerLaunch('smoke-user', dataDirectory, process.env, profile);
await mkdir(launch.codexHome, { recursive: true, mode: 0o700 });
await writeFile(path.join(launch.codexHome, 'models.json'), `${JSON.stringify(launch.modelCatalog, null, 2)}\n`, { mode: 0o600 });
await mkdir(launch.workspace, { recursive: true, mode: 0o555 });
await chmod(launch.workspace, 0o555).catch(() => undefined);
const child = spawn(launch.command, launch.args, { cwd: launch.workspace, env: launch.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-8_000); });
const client = new CodexAppServerClient({ input: child.stdin, output: child.stdout, close: () => child.kill() });

try {
  await client.initialize();
  client.setRequestHandler(async () => ({ contentItems: [{ type: 'inputText', text: '{}' }], success: true }));
  const thread = await client.request('thread/start', {
    model: 'deepseek-v4-pro',
    modelProvider: 'uvb_text',
    approvalPolicy: 'never',
    sandbox: 'read-only',
    baseInstructions: 'Use the supplied canvas tools.',
    developerInstructions: 'Use only explicitly supplied dynamic tools and native collaboration tools.',
    ephemeral: true,
    historyMode: 'paginated',
    environments: [],
    runtimeWorkspaceRoots: [],
    dynamicTools: [
      { type: 'function', name: 'canvas_inspect', description: 'Inspect canvas', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      { type: 'function', name: 'canvas_apply', description: 'Apply canvas operations', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      { type: 'function', name: 'canvas_validate', description: 'Validate canvas', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      { type: 'function', name: 'canvas_finish', description: 'Finish canvas', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      { type: 'function', name: 'assets_search', description: 'Search assets', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      { type: 'function', name: 'user_ask', description: 'Ask the user', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      { type: 'function', name: 'session_set_title', description: 'Name the conversation', inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false } },
    ],
  }, 30_000);
  await client.request('turn/start', {
    threadId: thread.thread.id,
    input: [{ type: 'text', text: 'Inspect the canvas.', text_elements: [] }],
    effort: 'low',
    environments: [],
    runtimeWorkspaceRoots: [],
    approvalPolicy: 'never',
  }, 30_000);
  const deadline = Date.now() + 10_000;
  while (!capturedRequest && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  if (!capturedRequest) throw new Error('Codex did not call the mock Responses endpoint');
  const tools = Array.isArray(capturedRequest.body.tools)
    ? capturedRequest.body.tools.map((tool) => tool && typeof tool === 'object' ? {
      type: tool.type,
      name: tool.name,
      nested: Array.isArray(tool.tools) ? tool.tools.map((item) => item?.name).filter(Boolean) : [],
    } : null).filter(Boolean)
    : [];
  const customToolNames = tools
    .filter((tool) => tool.type === 'function' && /^(canvas_|assets_|user_|session_)/.test(String(tool.name)))
    .map((tool) => tool.name);
  const expectedCustomToolNames = ['canvas_inspect', 'canvas_apply', 'canvas_validate', 'canvas_finish', 'assets_search', 'user_ask', 'session_set_title'];
  const expectedCollaborationToolNames = [
    'collaboration.followup_task',
    'collaboration.interrupt_agent',
    'collaboration.list_agents',
    'collaboration.send_message',
    'collaboration.spawn_agent',
    'collaboration.wait_agent',
  ];
  const allToolNames = tools.flatMap((tool) => tool.type === 'namespace'
    ? tool.nested.map((name) => `${tool.name}.${name}`)
    : [tool.name]);
  if (capturedRequest.path !== '/responses') throw new Error(`Unexpected Responses path: ${capturedRequest.path}`);
  if (!capturedRequest.authorized) throw new Error('Codex did not read the provider API key from its environment');
  if (JSON.stringify(customToolNames) !== JSON.stringify(expectedCustomToolNames)) {
    throw new Error(`Unexpected custom tools: ${JSON.stringify(customToolNames)}`);
  }
  if (JSON.stringify(allToolNames) !== JSON.stringify([...expectedCollaborationToolNames, ...expectedCustomToolNames])) {
    throw new Error(`Codex exposed tools outside the collaboration and canvas allowlist: ${JSON.stringify(allToolNames)}`);
  }
  process.stdout.write(`Codex custom Responses provider initialized; collaboration=${expectedCollaborationToolNames.length}; canvas=${expectedCustomToolNames.length}\n`);
} catch (error) {
  if (stderr.trim()) process.stderr.write(`${stderr.trim()}\n`);
  throw error;
} finally {
  client.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(dataDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
