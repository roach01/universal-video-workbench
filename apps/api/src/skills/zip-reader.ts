import yauzl, { type Entry, type ZipFile } from 'yauzl';

export async function readSkillMarkdownFromZip(buffer: Buffer, maxExtractedBytes: number): Promise<string> {
  const zip = await openZip(buffer);
  return new Promise<string>((resolve, reject) => {
    let total = 0;
    let settled = false;
    let skillMarkdown: string | undefined;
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
      if (!isSkillFile || /\/$/.test(normalized)) {
        zip.readEntry();
        return;
      }
      zip.openReadStream(entry, (error, stream) => {
        if (error || !stream) return fail(error ?? new Error('无法读取 SKILL.md'));
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('error', fail);
        stream.on('end', () => {
          if (skillMarkdown !== undefined) return fail(new Error('ZIP 只能包含一个 SKILL.md'));
          skillMarkdown = Buffer.concat(chunks).toString('utf8');
          zip.readEntry();
        });
      });
    });
    zip.on('end', () => {
      if (settled) return;
      settled = true;
      zip.close();
      if (skillMarkdown === undefined) reject(new Error('ZIP 中未找到 SKILL.md'));
      else resolve(skillMarkdown);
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
