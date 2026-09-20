import { canvasGraphSchema, type CanvasGraph } from '@uvb/contracts';
import { z } from 'zod';

const clipboardSchema = z.object({
  format: z.literal('uvb.canvas-selection'),
  version: z.literal(1),
  graph: canvasGraphSchema,
  selectedIds: z.array(z.string().min(1).max(128)).min(1).max(600),
}).refine(({ graph, selectedIds }) => {
  const ids = [...graph.nodes, ...(graph.groups ?? [])].map(node => node.id);
  const available = new Set(ids);
  return available.size === ids.length && new Set(selectedIds).size === selectedIds.length && selectedIds.every(id => available.has(id));
});

export type CanvasClipboardPayload = z.infer<typeof clipboardSchema>;

export function serializeCanvasClipboard(graph: CanvasGraph, selectedIds: string[]): string {
  return JSON.stringify(clipboardSchema.parse({ format: 'uvb.canvas-selection', version: 1, graph, selectedIds }));
}

export function parseCanvasClipboard(text: string): CanvasClipboardPayload | null {
  try {
    const parsed = clipboardSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function writeClipboardText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  // Native copy events also work on local HTTP deployments without the async Clipboard API.
  let written = false;
  const copy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
    written = true;
  };
  document.addEventListener('copy', copy, { capture: true });
  try {
    if (!document.execCommand('copy') || !written) throw new Error('无法写入系统剪贴板');
  } finally {
    document.removeEventListener('copy', copy, { capture: true });
  }
}

export async function readClipboardContents(): Promise<{ text: string; files: File[] }> {
  if (!navigator.clipboard?.read) return { text: await navigator.clipboard.readText(), files: [] };
  const items = await navigator.clipboard.read();
  const files: File[] = [];
  let text = '';
  for (const item of items) {
    const mediaType = item.types.find(type => /^(image|audio|video)\//.test(type));
    if (mediaType) files.push(new File([await item.getType(mediaType)], '', { type: mediaType }));
    else if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
  }
  return { text, files };
}
