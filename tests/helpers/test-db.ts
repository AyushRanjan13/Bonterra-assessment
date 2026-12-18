import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { openDatabase } from '../../src/db/connection.js';
import { seedDatabase } from '../../src/db/seed.js';

export interface TempDbHandle {
  dbPath: string;
  db: Database.Database;
  cleanup: () => void;
}

export function createTempSeededDb(): TempDbHandle {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bonterra-test-'));
  const dbPath = path.join(dir, 'test.db');
  const db = openDatabase(dbPath);
  seedDatabase(db, { reset: true });

  return {
    dbPath,
    db,
    cleanup: () => {
      try {
        db.close();
      } catch {
        // Ignore if already closed
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
