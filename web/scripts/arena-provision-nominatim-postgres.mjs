#!/usr/bin/env node
import postgres from 'postgres';
import { readLegacyNominatimState } from '../server/providers/regional/nominatimLegacyState.js';
import { provisionNominatimPostgres } from '../server/providers/regional/nominatimPostgresState.js';

const [flag, file, ...extra] = process.argv.slice(2);
if (flag !== '--writers-stopped' || !file || extra.length) {
  console.error(
    'Usage: node scripts/arena-provision-nominatim-postgres.mjs --writers-stopped /path/to/state.json',
  );
  process.exitCode = 2;
} else if (
  !process.env.DATABASE_URL ||
  !process.env.GEV_NOMINATIM_POSTGRES_NAMESPACE
) {
  console.error(
    'DATABASE_URL and GEV_NOMINATIM_POSTGRES_NAMESPACE are required',
  );
  process.exitCode = 2;
} else {
  let sql;
  try {
    const seed = readLegacyNominatimState(file);
    sql = postgres(process.env.DATABASE_URL, {
      max: 2,
      connect_timeout: 5,
      onnotice() {},
    });
    await provisionNominatimPostgres(
      sql,
      process.env.GEV_NOMINATIM_POSTGRES_NAMESPACE,
      seed,
    );
    console.log('Nominatim PostgreSQL namespace provisioned.');
  } catch (error) {
    // Driver errors can contain the URL; print no connection details.
    console.error(
      'Nominatim PostgreSQL provisioning failed; source state is unchanged.',
    );
    process.exitCode = 1;
  } finally {
    if (sql) await sql.end();
  }
}
