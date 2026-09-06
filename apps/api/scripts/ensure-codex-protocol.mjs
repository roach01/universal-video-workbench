import { spawn } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const apiDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const generatedDirectory = path.join(apiDirectory, 'src', 'codex', 'generated');
const markerPath = path.join(generatedDirectory, '.codex-version');
const requiredFiles = [
  path.join(generatedDirectory, 'InitializeResponse.ts'),
  path.join(generatedDirectory, 'serde_json', 'JsonValue.ts'),
  path.join(generatedDirectory, 'v2', 'ThreadStartParams.ts'),
];
const require = createRequire(import.meta.url);
const codexPackagePath = require.resolve('@openai/codex/package.json');
const codexPackage = JSON.parse(await readFile(codexPackagePath, 'utf8'));
const apiPackage = JSON.parse(await readFile(path.join(apiDirectory, 'package.json'), 'utf8'));
const configuredVersion = apiPackage.dependencies?.['@openai/codex'];
const installedVersion = codexPackage.version;

if (configuredVersion !== installedVersion) {
  throw new Error(`Codex runtime version mismatch: package.json=${configuredVersion}, installed=${installedVersion}`);
}

await writeFile(path.join(apiDirectory, 'src', 'codex', 'protocol-version.ts'), `// Generated from the pinned Codex package.\nexport const CODEX_APP_SERVER_PROTOCOL_VERSION = '${installedVersion}' as const;\n`, 'utf8');

const force = process.argv.includes('--force');
const currentVersion = await readFile(markerPath, 'utf8').catch(() => '');
const complete = (await Promise.all(requiredFiles.map((file) => access(file).then(() => true, () => false)))).every(Boolean);
if (!force && complete && currentVersion.trim() === installedVersion) process.exit(0);

await rm(generatedDirectory, { recursive: true, force: true });
await mkdir(path.dirname(generatedDirectory), { recursive: true });
const codexEntrypoint = path.join(path.dirname(codexPackagePath), 'bin', 'codex.js');
await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [
    codexEntrypoint,
    'app-server',
    'generate-ts',
    '--experimental',
    '--out',
    generatedDirectory,
  ], { cwd: apiDirectory, stdio: 'inherit', windowsHide: true });
  child.once('error', reject);
  child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Codex protocol generation failed with exit code ${code}`)));
});
await import('./fix-codex-protocol-imports.mjs');
await writeFile(markerPath, `${installedVersion}\n`, 'utf8');
process.stdout.write(`Generated Codex app-server protocol ${installedVersion}\n`);
