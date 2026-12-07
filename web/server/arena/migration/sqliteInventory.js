import { DatabaseSync } from 'node:sqlite';
import { statSync } from 'node:fs';

const identifier = (value) => '"' + value.replaceAll('"', '""') + '"';

/** Inspect one consistent, read-only snapshot without exposing stored values. */
export function inventorySqlite(path) {
  if (typeof path !== 'string' || !path || path === ':memory:')
    throw new Error('An existing SQLite file is required');
  if (!statSync(path).isFile()) throw new Error('SQLite path is not a file');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('BEGIN');
    const integrity = db.prepare('PRAGMA quick_check').all().map((row) => Object.values(row)[0]);
    if (integrity.length !== 1 || integrity[0] !== 'ok')
      throw new Error('SQLite integrity check failed');
    const objects = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    const tables = objects.filter((object) => object.type === 'table').map((table) => {
      const quoted = identifier(table.name);
      const columns = db.prepare(`PRAGMA table_info(${quoted})`).all().map((column) => ({
        name: column.name, type: column.type, notNull: !!column.notnull,
        primaryKeyPosition: column.pk, defaultValue: column.dflt_value,
      }));
      const count = db.prepare(`SELECT count(*) AS count FROM ${quoted}`).get().count;
      return { name: table.name, rowCount: count, columns,
        indexes: objects.filter((object) => object.type === 'index' && object.tbl_name === table.name).map(({ name, sql }) => ({ name, sql })),
        foreignKeys: db.prepare(`PRAGMA foreign_key_list(${quoted})`).all(),
        definition: table.sql };
    });
    db.exec('COMMIT');
    return { tables, otherObjects: objects.filter((object) => !['table', 'index'].includes(object.type)) };
  } finally {
    db.close();
  }
}
