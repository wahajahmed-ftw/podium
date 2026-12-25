/// <reference types="vite/client" />
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import init from './migrations/001-init.sql?raw';
import stageRuns from './migrations/002-stage-runs.sql?raw';

/** In order; migration N takes the database from user_version N-1 to N. Never edit one that has shipped, add the next. */
export const MIGRATIONS = [init, stageRuns];

/** Applies each pending migration in its own transaction, so a failure leaves the database at the version before it. */
export function migrate(db: Database.Database, migrations = MIGRATIONS): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > migrations.length) throw new Error(`Database is version ${current}, newer than this app (${migrations.length})`);
  for (let v = current; v < migrations.length; v++) {
    db.transaction(() => {
      db.exec(migrations[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

export function openDb(file: string): Database.Database {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}
