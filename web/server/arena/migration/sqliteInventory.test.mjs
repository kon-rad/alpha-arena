import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inventorySqlite } from './sqliteInventory.js';

test('inventory reads a consistent schema and counts without exposing rows or changing the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-inventory-'));
  const path = join(dir, 'test.sqlite');
  try {
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE "a""b" (id TEXT PRIMARY KEY, value TEXT); CREATE INDEX item_value ON "a""b"(value);');
    db.prepare('INSERT INTO "a""b" VALUES (?, ?)').run('user', 'private-value');
    db.close();
    const result = inventorySqlite(path);
    assert.equal(result.tables[0].name, 'a"b');
    assert.equal(result.tables[0].rowCount, 1);
    assert.equal(result.tables[0].indexes[0].name, 'item_value');
    assert.ok(!JSON.stringify(result).includes('private-value'));
    assert.throws(() => inventorySqlite(join(dir, 'missing.sqlite')));
    const check = new DatabaseSync(path, { readOnly: true });
    assert.equal(check.prepare('SELECT count(*) AS n FROM "a""b"').get().n, 1);
    check.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
