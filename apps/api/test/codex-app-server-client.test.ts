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
    output.write(`${JSON.stringify({ id: request.id, result: { userAgent: 'codex-cli/0.154.0', codexHome: '/tmp/codex', platformFamily: 'unix', platformOs: 'linux' } })}\n`);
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
    expect(handler).toHaveBeenCalledWith('item/tool/call', expect.objectContaining({ threadId: 'director', tool: 'canvas.validate' }), 'tool-request-1');
    client.close();
  });

  it('leaves an official question unanswered until the host submits a real answer', async () => {
    const input = new PassThrough(), output = new PassThrough();
    const client = new CodexAppServerClient({ input, output });
    const sent: unknown[] = [];
    input.on('data', (chunk: Buffer) => sent.push(JSON.parse(chunk.toString().trim())));
    let answer!: (value: unknown) => void;
    client.setRequestHandler(() => new Promise(resolve => { answer = resolve; }));
    output.write(JSON.stringify({ method: 'item/tool/requestUserInput', id: 'question', params: { autoResolutionMs: 1 } }) + '\n');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(sent).toEqual([]);
    const actual = { answers: { direction: { answers: ['三个风格'] } } };
    answer(actual);
    await vi.waitFor(() => expect(sent).toEqual([{ id: 'question', result: actual }]));
    client.close();
  });

  it.each(['resolved', 'closed'])('suppresses a late RPC answer after the request is %s', async state => {
    const input = new PassThrough(), output = new PassThrough();
    const client = new CodexAppServerClient({ input, output });
    const sent: unknown[] = [];
    input.on('data', (chunk: Buffer) => sent.push(JSON.parse(chunk.toString().trim())));
    let answer!: (value: unknown) => void;
    client.setRequestHandler(() => new Promise(resolve => { answer = resolve; }));
    output.write(JSON.stringify({ method: 'item/tool/requestUserInput', id: 'question', params: {} }) + '\n');
    if (state === 'resolved') output.write(JSON.stringify({ method: 'serverRequest/resolved', params: { requestId: 'question' } }) + '\n');
    else client.close();
    answer({ answers: {} });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(sent).toEqual([]);
    client.close();
  });
});
