import { EventEmitter } from 'node:events';
import { createInterface, type Interface as ReadLineInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { InitializeResponse } from './generated/InitializeResponse.js';

export interface CodexAppServerTransport {
  input: Writable;
  output: Readable;
  close?: () => void;
}

type JsonObject = Record<string, unknown>;
type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: NodeJS.Timeout;
};

export class CodexAppServerRpcError extends Error {
  constructor(public readonly code: number, message: string, public readonly data?: unknown) {
    super(message);
    this.name = 'CodexAppServerRpcError';
  }
}

export class CodexAppServerClient {
  private readonly events = new EventEmitter();
  private readonly lines: ReadLineInterface;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private closed = false;
  private requestHandler: ((method: string, params: unknown, requestId: unknown) => Promise<unknown>) | null = null;
  private readonly activeServerRequests = new Set<unknown>();
  private readonly clearedServerRequests = new Set<unknown>();

  constructor(private readonly transport: CodexAppServerTransport) {
    this.lines = createInterface({ input: transport.output });
    this.lines.on('line', (line) => { void this.receive(line); });
    this.lines.on('close', () => this.close(new Error('Codex app-server transport closed')));
  }

  async initialize(): Promise<InitializeResponse> {
    const response = await this.request<InitializeResponse>('initialize', {
      clientInfo: { name: 'universal-video-workbench', title: 'Universal Video Workbench', version: '0.2.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    this.notify('initialized');
    return response;
  }

  request<T>(method: string, params?: unknown, timeoutMs = 30_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Codex app-server client is closed'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request timed out: ${method}`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.send({ method, id, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.send(params === undefined ? { method } : { method, params });
  }

  onNotification(listener: (method: string, params: unknown) => void): () => void {
    this.events.on('notification', listener);
    return () => this.events.off('notification', listener);
  }

  onClose(listener: (reason: Error) => void): () => void {
    this.events.on('closed', listener);
    return () => this.events.off('closed', listener);
  }

  setRequestHandler(handler: (method: string, params: unknown, requestId: unknown) => Promise<unknown>): void {
    this.requestHandler = handler;
  }

  close(reason: Error = new Error('Codex app-server client closed')): void {
    if (this.closed) return;
    this.closed = true;
    this.lines.close();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(reason);
    }
    this.pending.clear();
    this.events.emit('closed', reason);
    this.events.removeAllListeners();
    this.transport.close?.();
  }

  private send(message: JsonObject): void {
    if (this.closed) throw new Error('Codex app-server client is closed');
    this.transport.input.write(`${JSON.stringify(message)}\n`);
  }

  private async receive(line: string): Promise<void> {
    let message: JsonObject;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      message = parsed as JsonObject;
    } catch {
      return;
    }

    if (typeof message.id === 'number' && typeof message.method !== 'string') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      const error = message.error;
      if (error && typeof error === 'object' && !Array.isArray(error)) {
        const rpcError = error as JsonObject;
        pending.reject(new CodexAppServerRpcError(
          typeof rpcError.code === 'number' ? rpcError.code : -1,
          typeof rpcError.message === 'string' ? rpcError.message : 'Codex app-server request failed',
          rpcError.data,
        ));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (typeof message.method !== 'string') return;
    if (message.id !== undefined) {
      await this.handleServerRequest(message.id, message.method, message.params);
      return;
    }
    if (message.method === 'serverRequest/resolved') {
      const id = (message.params as { requestId?: unknown } | undefined)?.requestId;
      if (this.activeServerRequests.has(id)) this.clearedServerRequests.add(id);
    }
    this.events.emit('notification', message.method, message.params);
  }

  private async handleServerRequest(id: unknown, method: string, params: unknown): Promise<void> {
    this.activeServerRequests.add(id);
    try {
      if (!this.requestHandler) throw new CodexAppServerRpcError(-32601, `Unsupported server request: ${method}`);
      const result = await this.requestHandler(method, params, id);
      if (!this.closed && !this.clearedServerRequests.has(id)) this.send({ id, result });
    } catch (error) {
      const rpcError = error instanceof CodexAppServerRpcError ? error : new CodexAppServerRpcError(-32000, error instanceof Error ? error.message : 'Tool call failed');
      if (!this.closed && !this.clearedServerRequests.has(id)) this.send({ id, error: { code: rpcError.code, message: rpcError.message, data: rpcError.data } });
    } finally {
      this.activeServerRequests.delete(id);
      this.clearedServerRequests.delete(id);
    }
  }
}
