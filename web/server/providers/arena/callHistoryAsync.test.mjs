import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { callHistory } from './callHistory.js';

test('a revoked asynchronous session cannot receive a call response', async () => {
  const callStore = {
    async find() { return { id: 'call', owner: 'owner', persona: 'mira', status: 'active' }; },
    async active() { return true; },
  };
  const billing = { mode: 'x402', capabilities: () => ({}), allowed: async () => true, expires: async () => null };
  const runtime = { capabilities: () => ({}), transcribe: async () => 'private audio' };
  const route = callHistory(runtime, billing);
  let sent = false;
  await assert.rejects(route({ callStore, user: { id: 'owner' }, req: { method: 'POST' }, res: new EventEmitter(), path: 'me/calls/call/transcribe',
    send: () => { sent = true; }, stillSignedIn: async () => false }), (error) => error.status === 409);
  assert.equal(sent, false);
});
