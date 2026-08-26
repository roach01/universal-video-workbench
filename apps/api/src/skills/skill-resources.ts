const textResourceExtension = /\.(?:md|txt|json|ya?ml)$/i;

export function isSkillTextResource(fileName: string): boolean {
  return textResourceExtension.test(fileName);
}

export function decodeSkillResource(buffer: Buffer, fileName: string): string {
  if (buffer.includes(0)) throw new Error(`Skill 引用资源不是文本文件：${fileName}`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new Error(`Skill 引用资源不是有效 UTF-8：${fileName}`);
  }
}

export function renderSkillResources(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  return Object.entries(value)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([fileName, content]) => `## Bundled resource: ${fileName}\n\n${content}`)
    .join('\n\n');
}
