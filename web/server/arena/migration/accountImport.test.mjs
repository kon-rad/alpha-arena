import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { validateSource } from './accountImport.js';

function fixture(sql) {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE challenges(id TEXT PRIMARY KEY,address TEXT,origin TEXT,message TEXT,expiry INTEGER); CREATE TABLE users(id TEXT PRIMARY KEY,address TEXT UNIQUE,name TEXT DEFAULT '',bio TEXT DEFAULT '',public INTEGER DEFAULT 0,revision INTEGER DEFAULT 1); CREATE TABLE drafts(id TEXT PRIMARY KEY,owner TEXT,body TEXT,revision INTEGER DEFAULT 1,request_id TEXT,request_hash TEXT,UNIQUE(owner,request_id));");
  db.exec(sql);
  return db;
}
test('accepts a known historical sessions schema and empty lazily-created tables', () => {
  const db = fixture('CREATE TABLE sessions(token TEXT PRIMARY KEY,owner TEXT,origin TEXT,expiry INTEGER)');
  try { assert.deepEqual(validateSource(db), ['challenges', 'drafts', 'sessions', 'users']); } finally { db.close(); }
});
test('refuses an unrecognized table, altered types, lost uniqueness or executable database objects', () => {
  for (const sql of [
    'CREATE TABLE unknown(x TEXT)',
    'CREATE TABLE sessions(token TEXT PRIMARY KEY,owner TEXT,origin TEXT,expiry TEXT)',
    'CREATE TABLE sessions(token TEXT,owner TEXT,origin TEXT,expiry INTEGER)',
    'CREATE TABLE sessions(token TEXT PRIMARY KEY,owner TEXT,origin TEXT,expiry INTEGER); CREATE VIEW v AS SELECT * FROM sessions',
  ]) {
    const db = fixture(sql);
    try { assert.throws(() => validateSource(db)); } finally { db.close(); }
  }
});
test('refuses a modified partial uniqueness condition', () => {
  const db = fixture(`CREATE TABLE sessions(token TEXT PRIMARY KEY,owner TEXT,origin TEXT,expiry INTEGER); CREATE TABLE compute_funding(id TEXT PRIMARY KEY,wallet TEXT NOT NULL,persona TEXT,amount INTEGER NOT NULL,header TEXT NOT NULL,created TEXT NOT NULL,receipt TEXT,tx TEXT UNIQUE);
    CREATE UNIQUE INDEX compute_funding_open ON compute_funding(wallet) WHERE receipt IS NOT NULL`);
  try { assert.throws(() => validateSource(db), /unique constraints/); } finally { db.close(); }
});
