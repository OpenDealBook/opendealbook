import pg from 'pg';

import { setTimeout as sleep } from 'node:timers/promises';

const DEADLINE_MS = 10_000;

function rethrowWithSqlState(error: pg.DatabaseError): never {
  throw new Error(`${error.message} (SQLSTATE ${error.code})`, {
    cause: error,
  });
}

export async function withHeldTransaction({
  connectionString,
  hold,
  waiterQueryContains,
  work,
}: {
  connectionString: string;
  hold: pg.QueryConfig;
  waiterQueryContains: string;
  work: () => Promise<unknown>;
}): Promise<void> {
  const holder = new pg.Client({ connectionString });
  holder.on('error', () => undefined);
  const observer = new pg.Client({ connectionString });
  try {
    await holder.connect();
    await observer.connect();
    await holder.query(`set lock_timeout = ${DEADLINE_MS}`);
    await holder.query('begin');
    await holder.query(hold).catch(rethrowWithSqlState);
    const run = work();
    const deadline = Date.now() + DEADLINE_MS;
    let workAwaitsLock = false;
    while (!workAwaitsLock) {
      if (Date.now() > deadline) {
        throw new Error(
          `no session waited on a lock for a query matching "${waiterQueryContains}" within ${DEADLINE_MS}ms`,
        );
      }
      await sleep(50);
      const { rows } = await observer.query(
        "select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and strpos(query, $1) > 0",
        [waiterQueryContains],
      );
      workAwaitsLock = rows.length > 0;
    }
    await holder.query('commit').catch(rethrowWithSqlState);
    await run;
  } finally {
    await holder.query('rollback').catch(() => undefined);
    await Promise.all([holder.end(), observer.end()]);
  }
}
