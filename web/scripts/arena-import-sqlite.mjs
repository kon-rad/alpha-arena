#!/usr/bin/env node
import postgres from 'postgres';
import { importAccountSnapshot } from '../server/arena/migration/accountImport.js';

const [path, schema, ...extra] = process.argv.slice(2);
if (!path || !schema || extra.length || !process.env.DATABASE_URL) {
  console.error('Usage: DATABASE_URL=... node scripts/arena-import-sqlite.mjs /path/to/sqlite new_staging_schema');
  process.exitCode = 2;
} else {
  const sql = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 5, onnotice() {} });
  try {
    const counts = await importAccountSnapshot({ path, schema, sql });
    console.log(JSON.stringify({ schema, rows: counts }, null, 2));
  } catch (error) {
    // Database detail can contain private rows or a connection URL.
    console.error('Import failed; verify the staging schema before retrying.');
    if (!error.code) console.error(error.message);
    process.exitCode = 1;
  } finally { await sql.end(); }
}
