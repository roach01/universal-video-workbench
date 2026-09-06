import { describe, expect, it } from 'vitest';
import { TransactionQueue } from '../src/prisma/transaction-queue.js';

describe('SQLite write transactions', () => {
  it('serializes streaming writes and releases the writer after an error', async () => {
    const queue = new TransactionQueue();
    const events: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const first = queue.run(async () => { events.push('first:start'); await held; events.push('first:end'); return 1; });
    const failed = queue.run(async () => { events.push('failed'); throw new Error('rollback'); });
    const last = queue.run(async () => { events.push('last'); return 3; });
    await Promise.resolve();
    expect(events).toEqual(['first:start']);
    release();
    expect(await Promise.allSettled([first, failed, last])).toMatchObject([{ status: 'fulfilled', value: 1 }, { status: 'rejected' }, { status: 'fulfilled', value: 3 }]);
    expect(events).toEqual(['first:start', 'first:end', 'failed', 'last']);
  });
});
