import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';

const WRITER_WAIT_MS = 30_000;
const BUSY_TIMEOUT_MS = 5_000;

function writerBusy(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = (error as Error & { cause?: { originalCode?: string; originalMessage?: string } }).cause;
  return cause?.originalCode === '5' || cause?.originalCode === 'SQLITE_BUSY'
    || /database is locked|SQLITE_BUSY/iu.test(`${error.message} ${cause?.originalMessage ?? ''}`);
}

/** Reserve SQLite's one writer before Prisma invokes business code. WAL does
 * not permit a stale read snapshot to upgrade into a writer, and busy_timeout
 * cannot repair that upgrade. Waiting is confined to BEGIN IMMEDIATE; a
 * transaction callback (which may include external effects) is never replayed.
 */
export class PrismaSqliteWriteAdapter extends PrismaBetterSqlite3 {
  override async connect() {
    const adapter = await super.connect();
    const startTransaction = adapter.startTransaction.bind(adapter);
    adapter.startTransaction = async isolationLevel => {
      // Keep the official adapter's mutex, transaction object and cleanup. Its
      // pinned implementation starts a deferred BEGIN; replace that empty
      // transaction before the caller has executed any reads or writes.
      const transaction = await startTransaction(isolationLevel);
      let began = false;
      try {
        await adapter.executeScript('ROLLBACK');
        const deadline = Date.now() + WRITER_WAIT_MS;
        for (let attempt = 0; ; attempt++) {
          try {
            // better-sqlite3 waits synchronously. A zero timeout for this one
            // acquisition lets other local connections finish their work.
            await adapter.executeScript('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE');
            began = true;
            break;
          } catch (error) {
            if (!writerBusy(error) || Date.now() >= deadline) throw error;
          } finally {
            await adapter.executeScript(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
          }
          await new Promise(resolve => setTimeout(resolve, Math.min(100, 10 + attempt * 10)));
        }
        return transaction;
      } catch (error) {
        if (began) await adapter.executeScript('ROLLBACK').catch(() => undefined);
        await transaction.rollback();
        throw error;
      }
    };
    return adapter;
  }
}
