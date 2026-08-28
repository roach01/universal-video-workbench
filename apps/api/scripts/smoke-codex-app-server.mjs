import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const suppliedDataDirectory = process.env.CODEX_SMOKE_DATA_DIR?.trim();
const temporaryDataDirectory = suppliedDataDirectory
  ? null
  : await mkdtemp(path.join(tmpdir(), 'uvb-codex-smoke-'));
const dataDirectory = path.resolve(suppliedDataDirectory || temporaryDataDirectory);
const userId = process.env.CODEX_SMOKE_USER_ID?.trim() || 'smoke-user';
const expectAuthorization = process.env.CODEX_SMOKE_EXPECT_AUTH === '1';

process.env.SERVER_DATA_DIR = dataDirectory;

const { CodexRuntimeManager } = await import('../dist/codex/codex-runtime.manager.js');
const runtime = new CodexRuntimeManager();

try {
  const result = await runtime.withClient(userId, async (client) => {
    const account = await client.request('account/read', { refreshToken: false });
    if (!account?.account) return { connected: false, modelCount: 0 };
    const models = await client.request('model/list', { cursor: null, limit: 100, includeHidden: false });
    return { connected: true, modelCount: Array.isArray(models?.data) ? models.data.length : 0 };
  });
  if (expectAuthorization && !result.connected) {
    throw new Error('Codex smoke expected an authorized ChatGPT account');
  }
  process.stdout.write(`Codex app-server initialized; authorized=${result.connected}; models=${result.modelCount}\n`);
} finally {
  runtime.onModuleDestroy();
  if (temporaryDataDirectory) {
    const resolvedTemporaryRoot = path.resolve(tmpdir());
    if (dataDirectory.startsWith(`${resolvedTemporaryRoot}${path.sep}`) && path.basename(dataDirectory).startsWith('uvb-codex-smoke-')) {
      await rm(dataDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
