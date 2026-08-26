import yauzl, { type Entry, type ZipFile } from 'yauzl';
import { decodeSkillResource, isSkillTextResource } from './skill-resources.js';

export interface SkillArchivePackage {
  markdown: string;
  resources: Record<string, string>;
}

export async function readSkillPackageFromZip(buffer: Buffer, maxExtractedBytes: number, maxResourceBytes: number): Promise<SkillArchivePackage> {
  const zip = await openZip(buffer);
  return new Promise<SkillArchivePackage>((resolve, reject) => {
    let total = 0;
    let settled = false;
    let skillMarkdown: string | undefined;
    let skillFileName: string | undefined;
    const resourceFiles = new Map<string, Buffer>();
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      zip.close();
      reject(error);
    };
    zip.on('error', fail);
    zip.on('entry', (entry: Entry) => {
      const normalized = entry.fileName.replaceAll('\\', '/');
      if (normalized.startsWith('/') || normalized.split('/').includes('..')) return fail(new Error('ZIP 包含路径穿越条目'));
      total += entry.uncompressedSize;
      if (total > maxExtractedBytes) return fail(new Error('ZIP 解压后超过大小限制'));
      const parts = normalized.split('/').filter(Boolean);
      const isSkillFile = parts.at(-1)?.toLowerCase() === 'skill.md' && parts.length <= 2;
      const isTextResource = parts.some((part) => part.toLowerCase() === 'references') && isSkillTextResource(parts.at(-1) ?? '');
      if ((!isSkillFile && !isTextResource) || /\/$/.test(normalized)) {
        zip.readEntry();
        return;
      }
      zip.openReadStream(entry, (error, stream) => {
        if (error || !stream) return fail(error ?? new Error('无法读取 SKILL.md'));
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('error', fail);
        stream.on('end', () => {
          try {
            const content = Buffer.concat(chunks);
            if (isSkillFile) {
              if (skillMarkdown !== undefined) return fail(new Error('ZIP 只能包含一个 SKILL.md'));
              skillMarkdown = decodeSkillResource(content, normalized);
              skillFileName = normalized;
            } else {
              resourceFiles.set(normalized, content);
            }
            zip.readEntry();
          } catch (error) {
            fail(error instanceof Error ? error : new Error('无法读取 Skill 文件'));
          }
        });
      });
    });
    zip.on('end', () => {
      if (settled) return;
      settled = true;
      zip.close();
      if (skillMarkdown === undefined || skillFileName === undefined) return reject(new Error('ZIP 中未找到 SKILL.md'));
      try {
        const separator = skillFileName.lastIndexOf('/');
        const root = separator >= 0 ? skillFileName.slice(0, separator + 1) : '';
        const prefix = `${root}references/`;
        const resources: Record<string, string> = {};
        let resourceBytes = 0;
        for (const [fileName, content] of resourceFiles) {
          if (!fileName.startsWith(prefix)) continue;
          resourceBytes += content.length;
          if (resourceBytes > maxResourceBytes) throw new Error('Skill 引用资源超过大小限制');
          resources[fileName.slice(root.length)] = decodeSkillResource(content, fileName);
        }
        resolve({ markdown: skillMarkdown, resources });
      } catch (error) {
        reject(error instanceof Error ? error : new Error('无法读取 Skill 引用资源'));
      }
    });
    zip.readEntry();
  });
}

function openZip(buffer: Buffer): Promise<ZipFile> {
  return new Promise((resolve, reject) => yauzl.fromBuffer(buffer, { lazyEntries: true, autoClose: false }, (error, zip) => {
    if (error || !zip) reject(error ?? new Error('无效 ZIP'));
    else resolve(zip);
  }));
}
