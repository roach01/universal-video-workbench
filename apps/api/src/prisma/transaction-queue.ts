/** SQLite admits a single writer. Do not let streaming Agent events contend
 * for that writer from multiple interactive transactions in this process. */
export class TransactionQueue {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work, work);
    this.tail = result.catch(() => undefined);
    return result;
  }
}
