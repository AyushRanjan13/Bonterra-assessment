import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { initializeSchema } from './schema.js';

export const DEFAULT_DB_PATH = path.resolve(process.cwd(), 'data', 'bonterra.db');

export function resolveDbPath(explicitPath?: string): string {
  const fromEnv = process.env.BRIDGE_DB_PATH?.trim();
  const chosen = explicitPath?.trim() || fromEnv || DEFAULT_DB_PATH;
  if (chosen === ':memory:') {
    return chosen;
  }
  return path.resolve(chosen);
}

export function openDatabase(dbPath?: string): Database.Database {
  const resolved = resolveDbPath(dbPath);
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }

  const db = new Database(resolved);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');

  initializeSchema(db);
  return db;
}
