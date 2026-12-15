import test from 'node:test';
import assert from 'node:assert/strict';
import { createVisitorTracker, extractVisitorIp } from './visitors.js';

test('extractVisitorIp prefers X-Real-IP and normalizes IPv4-mapped IPv6', () => {
  assert.equal(
    extractVisitorIp({
      headers: {
        'x-real-ip': '::ffff:203.0.113.42',
        'x-forwarded-for': '198.51.100.1',
      },
      socket: { remoteAddress: '127.0.0.1' },
    }),
    '203.0.113.42',
  );
});

test('extractVisitorIp falls back to X-Forwarded-For and ignores loopback', () => {
  assert.equal(
    extractVisitorIp({
      headers: { 'x-forwarded-for': '127.0.0.1, 198.51.100.9, 10.0.0.1' },
      socket: { remoteAddress: '127.0.0.1' },
    }),
    '198.51.100.9',
  );
  assert.equal(
    extractVisitorIp({
      headers: {},
      socket: { remoteAddress: '::1' },
    }),
    null,
  );
});

test('createVisitorTracker logs unique visitors once and caches seen IPs', async () => {
  const queries = [];
  const stored = new Set();
  const fakeSql = (strings, ...values) => {
    const text = strings.join('?').trim();
    queries.push({ text, values });
    if (text.startsWith('CREATE TABLE')) return Promise.resolve([]);
    if (text.startsWith('INSERT INTO arena_unique_visitors')) {
      const ip = values[0];
      if (stored.has(ip)) return Promise.resolve([]);
      stored.add(ip);
      return Promise.resolve([{ ip_address: ip }]);
    }
    return Promise.resolve([]);
  };
  fakeSql.end = () => Promise.resolve();

  const tracker = createVisitorTracker({
    url: 'postgres://localhost/test',
    connect: () => fakeSql,
  });

  const reqA = { headers: { 'x-real-ip': '203.0.113.10' }, socket: {} };
  const reqB = { headers: { 'x-real-ip': '203.0.113.11' }, socket: {} };
  const reqLoopback = { headers: { 'x-real-ip': '127.0.0.1' }, socket: {} };

  assert.equal(await tracker.track(reqA), true);
  assert.equal(await tracker.track(reqA), false);
  assert.equal(await tracker.track(reqB), true);
  assert.equal(await tracker.track(reqLoopback), false);

  const inserts = queries.filter((q) =>
    q.text.startsWith('INSERT INTO arena_unique_visitors'),
  );
  assert.equal(inserts.length, 2);
  assert.deepEqual([...stored], ['203.0.113.10', '203.0.113.11']);
  await tracker.close();
});
