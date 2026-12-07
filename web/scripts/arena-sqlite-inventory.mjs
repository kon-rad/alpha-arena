#!/usr/bin/env node
import { inventorySqlite } from '../server/arena/migration/sqliteInventory.js';

const [path, ...extra] = process.argv.slice(2);
if (!path || extra.length) {
  console.error('Usage: node scripts/arena-sqlite-inventory.mjs /path/to/account.sqlite');
  process.exitCode = 2;
} else {
  try {
    console.log(JSON.stringify(inventorySqlite(path), null, 2));
  } catch (error) {
    console.error(`Inventory failed: ${error.message}`);
    process.exitCode = 1;
  }
}
