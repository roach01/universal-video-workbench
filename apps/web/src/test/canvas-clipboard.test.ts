import { canvasGraphSchema } from '@uvb/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCanvasClipboard, readClipboardContents, serializeCanvasClipboard, writeClipboardText } from '../lib/canvas-clipboard';

afterEach(() => vi.unstubAllGlobals());

const graph = canvasGraphSchema.parse({
  nodes: [{ id: 'image', name: '图片', type: 'generate.image', position: { x: 20, y: 30 }, groupId: 'group',
    config: { prompt: '{{node:source}}', resolution: '2k' }, coverAssetId: 'paid-result',
    resultSnapshot: { output: { assetIds: ['paid-result'] }, artifacts: [], capturedAt: '2026-09-20T00:00:00.000Z' } }],
  groups: [{ id: 'group', name: '分组', position: { x: 100, y: 200 }, width: 400, height: 300 }],
  edges: [{ id: 'reference', source: 'source', target: 'image', referenceRole: 'subject' }],
  viewport: { x: 0, y: 0, zoom: 1 },
});

describe('canvas clipboard data', () => {
  it('round-trips node settings, results, references and parent geometry without any in-memory selection', () => {
    expect(parseCanvasClipboard(serializeCanvasClipboard(graph, ['image']))).toEqual({
      format: 'uvb.canvas-selection', version: 1, graph, selectedIds: ['image'],
    });
  });

  it.each(['', '普通文本', '{}', JSON.stringify({ graph }), JSON.stringify({ format: 'uvb.canvas-selection', version: 2, graph, selectedIds: ['image'] })])('does not treat ordinary or unsupported clipboard text as nodes: %s', text => {
    expect(parseCanvasClipboard(text)).toBeNull();
  });

  it('rejects missing selections, duplicate ids and malformed graphs', () => {
    const payload = JSON.parse(serializeCanvasClipboard(graph, ['image']));
    for (const selectedIds of [[], ['missing'], ['image', 'image']]) {
      expect(parseCanvasClipboard(JSON.stringify({ ...payload, selectedIds }))).toBeNull();
    }
    expect(parseCanvasClipboard(JSON.stringify({ ...payload, graph: { ...graph, nodes: [...graph.nodes, ...graph.nodes] } }))).toBeNull();
    expect(parseCanvasClipboard(JSON.stringify({ ...payload, graph: { ...graph, groups: [] } }))).toBeNull();
  });
});

describe('system clipboard access', () => {
  it('writes actual node data and propagates clipboard failures', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Permission denied'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const text = serializeCanvasClipboard(graph, ['image']);
    await writeClipboardText(text);
    expect(writeText).toHaveBeenCalledWith(text);
    await expect(writeClipboardText(text)).rejects.toThrow('Permission denied');
  });

  it('reads fresh system content on every invocation and exposes media files', async () => {
    const text = serializeCanvasClipboard(graph, ['image']);
    const read = vi.fn()
      .mockResolvedValueOnce([{ types: ['text/plain'], getType: async () => ({ text: async () => text }) }])
      .mockResolvedValueOnce(['image/png', 'audio/mpeg', 'video/mp4'].map(type => ({ types: [type], getType: async () => new Blob(['media'], { type }) })))
      .mockResolvedValueOnce([{ types: ['text/plain'], getType: async () => ({ text: async () => '新文本' }) }]);
    vi.stubGlobal('navigator', { clipboard: { read } });
    expect(await readClipboardContents()).toEqual({ text, files: [] });
    const media = await readClipboardContents();
    expect(media.text).toBe('');
    expect(media.files.map(file => file.type)).toEqual(['image/png', 'audio/mpeg', 'video/mp4']);
    expect(await readClipboardContents()).toEqual({ text: '新文本', files: [] });
  });
});
