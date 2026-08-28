import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { CodexAppServerClient } from '../src/codex/codex-app-server.client.js';

async function nextJsonLine(stream: PassThrough): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    stream.once('data', (chunk: Buffer) => resolve(JSON.parse(chunk.toString().trim()) as Record<string, unknown>));
  });
}

describe('CodexAppServerClient', () => {
  it('performs the experimental initialize handshake before other requests', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const client = new CodexAppServerClient({ input, output });

    const initializing = client.initialize();
    const request = await nextJsonLine(input);
    expect(request).toMatchObject({
      method: 'initialize',
      params: { clientInfo: { name: 'universal-video-workbench', version: '0.2.0' }, capabilities: { experimentalApi: true } },
    });
    output.write(`${JSON.stringify({ id: request.id, result: { userAgent: 'codex-cli/0.150.1', codexHome: '/tmp/codex', platformFamily: 'unix', platformOs: 'linux' } })}\n`);
    await initializing;

    expect(await nextJsonLine(input)).toEqual({ method: 'initialized' });
    client.close();
  });

  it('routes dynamic tool calls through the host and returns their result', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const client = new CodexAppServerClient({ input, output });
    const handler = vi.fn().mockResolvedValue({ contentItems: [{ type: 'inputText', text: '{"valid":true}' }], success: true });
    client.setRequestHandler(handler);

    output.write(`${JSON.stringify({ method: 'item/tool/call', id: 'tool-request-1', params: { threadId: 'director', turnId: 'turn-1', tool: 'canvas.validate', arguments: {} } })}\n`);

    expect(await nextJsonLine(input)).toEqual({
      id: 'tool-request-1',
      result: { contentItems: [{ type: 'inputText', text: '{"valid":true}' }], success: true },
    });
    expect(handler).toHaveBeenCalledWith('item/tool/call', expect.objectContaining({ threadId: 'director', tool: 'canvas.validate' }));
    client.close();
  });
});
