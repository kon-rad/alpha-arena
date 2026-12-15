import { Server } from 'node:http';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
let server;
Server.prototype.listen = function () {
  server = this;
  return this;
};
process.env.ARENA_ORIGIN = 'https://alphaarena.store';
await import(process.argv[2]);
const hasDb = Boolean(process.env.DATABASE_URL);
for (const [url, expected] of [
  ['/api/v1/health/live', 200],
  ['/api/v1/health/ready', hasDb ? 200 : 503],
  ['/api/v1/agents', hasDb ? 200 : 503],
  ['/api/v1/datasets', hasDb ? 200 : 503],
  ['/api/v1/me/calls', hasDb ? 401 : 503],
  ['/api/weather/unknown', 400],
  ['/api/setup', 404],
]) {
  const req = Object.assign(Readable.from([]), {
    method: 'GET',
    url,
    headers: { host: 'alphaarena.store' },
    socket: {},
  });
  const res = new EventEmitter();
  const result = await new Promise((resolve) => {
    Object.assign(res, {
      setHeader() {},
      writeHead(n) {
        this.statusCode = n;
      },
      end(body) {
        resolve([this.statusCode, body]);
      },
    });
    server.emit('request', req, res);
  });
  if (url === '/api/weather/unknown') assert.ok([400, 404].includes(result[0]));
  else assert.equal(result[0], expected);
  console.log(url, result[0]);
}
server.emit('close');

const cli = spawnSync(
  process.execPath,
  [join(dirname(process.argv[2]), 'compute.mjs')],
  {
    encoding: 'utf8',
    timeout: 5000,
  },
);
assert.equal(cli.status, 1);
assert.match(
  cli.stderr,
  /Usage: compute.js status openrouter\|morpheus\|venice/,
);
console.log('Provider funding CLI loaded');
process.exit(0);
