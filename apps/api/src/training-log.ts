import { DurableObject } from 'cloudflare:workers';

/** One athlete's training log, stored in the Durable Object's SQLite database. */
export class TrainingLog extends DurableObject<Env> {
  /** Runs a trivial query against the object's SQLite storage and reports the database size in bytes. */
  health(): { databaseBytes: number } {
    this.ctx.storage.sql.exec('SELECT 1').one();
    return { databaseBytes: this.ctx.storage.sql.databaseSize };
  }
}
