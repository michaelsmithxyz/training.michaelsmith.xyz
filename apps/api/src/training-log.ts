import { DurableObject } from 'cloudflare:workers';

import { migrate } from './schema.ts';

/** One athlete's training log, stored in the Durable Object's SQLite database. */
export class TrainingLog extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(() => {
      migrate(ctx.storage);
      return Promise.resolve();
    });
  }

  /** Runs a trivial query against the object's SQLite storage and reports the database size in bytes. */
  health(): { databaseBytes: number } {
    this.ctx.storage.sql.exec('SELECT 1').one();
    return { databaseBytes: this.ctx.storage.sql.databaseSize };
  }
}
