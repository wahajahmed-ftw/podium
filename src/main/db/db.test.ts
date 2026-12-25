import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate } from './db';

const version = (db: Database.Database) => db.pragma('user_version', { simple: true });
const tables = (db: Database.Database) => db.prepare("select name from sqlite_master where type = 'table' order by name").pluck().all();

describe('migrate', () => {
  it('brings a new database to the latest version, with the sessions table', () => {
    const db = new Database(':memory:');
    migrate(db);
    expect(version(db)).toBe(MIGRATIONS.length);
    expect(tables(db)).toContain('sessions');
  });

  it('applies only the migrations after the stored version, and running again changes nothing', () => {
    const db = new Database(':memory:');
    migrate(db, ['create table a (x)']);
    migrate(db, ['create table a (x)', 'create table b (x)']); // re-running the first would throw "table a already exists"
    migrate(db, ['create table a (x)', 'create table b (x)']);
    expect(version(db)).toBe(2);
    expect(tables(db)).toEqual(['a', 'b']);
  });

  it('rolls a failing migration back whole and keeps the version before it', () => {
    const db = new Database(':memory:');
    expect(() => migrate(db, ['create table a (x)', 'create table b (x); create tabel c (x)'])).toThrow();
    expect(version(db)).toBe(1);
    expect(tables(db)).toEqual(['a']);
  });

  it('refuses a database written by a newer app instead of running on it', () => {
    const db = new Database(':memory:');
    db.pragma('user_version = 3');
    expect(() => migrate(db, ['create table a (x)'])).toThrow(/newer/);
    expect(tables(db)).toEqual([]);
  });
});
