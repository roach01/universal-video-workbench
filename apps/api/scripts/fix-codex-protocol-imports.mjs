import { readdir, readFile, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const apiDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const generatedDirectory = path.join(apiDirectory, 'src', 'codex', 'generated');

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(fullPath) : entry.name.endsWith('.ts') ? [fullPath] : [];
  }));
  return nested.flat();
}

for (const sourcePath of await sourceFiles(generatedDirectory)) {
  const source = await readFile(sourcePath, 'utf8');
  const normalized = source.replace(/(from\s+["'])(\.\.?\/[^"']+?)(["'];?)/g, (match, prefix, specifier, suffix) => {
    const candidate = specifier.endsWith('.js') ? specifier.slice(0, -3) : specifier;
    try {
      if (statSync(path.resolve(path.dirname(sourcePath), candidate)).isDirectory()) {
        return `${prefix}${candidate}/index.js${suffix}`;
      }
    } catch {
      // The generated import points at a file, whose JavaScript extension is added below.
    }
    return /\.[a-z0-9]+$/i.test(specifier) ? match : `${prefix}${specifier}.js${suffix}`;
  });
  if (normalized !== source) await writeFile(sourcePath, normalized, 'utf8');
}
