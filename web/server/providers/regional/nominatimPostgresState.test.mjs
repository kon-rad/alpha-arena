import test from 'node:test';
import assert from 'node:assert/strict';
import { createNominatimPostgresState, provisionNominatimPostgres } from './nominatimPostgresState.js';

// These validation tests do not replace PostgreSQL multi-process tests.
test('PostgreSQL coordinator requires an explicit shared namespace and pool', () => {
  assert.throws(() => createNominatimPostgresState({namespace: 'shared'}), /pool/);
  assert.throws(() => createNominatimPostgresState({namespace: '',sql: {reserve(){}}}), /namespace/);
});
test('provisioning rejects missing or partial legacy state before making a query', async () => {
  const sql = {begin() { assert.fail('must not contact database'); }};
  await assert.rejects(provisionNominatimPostgres(sql, 'shared', null), /legacy UTC day/);
  await assert.rejects(provisionNominatimPostgres(sql, 'shared', {day:'2026-12-08',count:3,pausedUntil:0,nextStartAt:0,dispatchToken:'unfinished'}), /marker/);
});
test('an unreachable PostgreSQL pool refuses public dispatch', async () => {
  const sql = {reserve: async () => {throw Error('unavailable');}};
  const store = createNominatimPostgresState({sql,namespace:'shared'});
  let invoked = false;
  const result = await store.dispatch('2026-12-08',{clock:()=>1,dailyCap:3,minSpacingMs:1100},()=>{invoked=true;});
  assert.equal(result.status,'unavailable');
  assert.equal(invoked,false);
  assert.equal(store.status().error,'unavailable');
});
