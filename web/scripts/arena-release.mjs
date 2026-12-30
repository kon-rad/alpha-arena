import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER_HEADERS } from '../build/vite.js';

const web = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(web, 'output/alphaarena-release');
await mkdir(output, { recursive: true });
const stage = await mkdtemp(path.join(tmpdir(), 'alphaarena-release-'));
try {
  await cp(path.join(web, 'dist'), path.join(stage, 'site'), {
    recursive: true,
  });
  for (const name of [
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'PROVIDER-COMPUTE.md',
  ])
    await cp(path.join(web, name), path.join(stage, name));
  await cp(
    path.join(web, 'node_modules/ws'),
    path.join(stage, 'node_modules/ws'),
    { recursive: true },
  );
  for (const name of ['src', 'test', 'bin', 'foundry.toml', 'README.md']) {
    await cp(
      path.join(web, '../contracts', name),
      path.join(stage, 'contracts', name),
      {
        recursive: true,
      },
    );
  }
  await cp(
    path.join(web, 'node_modules/@noble/hashes'),
    path.join(stage, 'node_modules/@noble/hashes'),
    {
      recursive: true,
    },
  );
  await build({
    entryPoints: {
      api: path.join(web, 'server/arena/api.js'),
      'reconcile-deposits': path.join(web, 'server/arena/reconcileDeposits.js'),
      compute: path.join(web, 'server/arena/compute.js'),
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outdir: stage,
    outExtension: { '.js': '.mjs' },
    banner: {
      js: "import { createRequire as releaseRequire } from 'node:module';import { fileURLToPath as releaseFileURLToPath } from 'node:url';import { dirname as releaseDirname } from 'node:path';const require=releaseRequire(import.meta.url);const __filename=releaseFileURLToPath(import.meta.url);const __dirname=releaseDirname(__filename);",
    },
  });
  await build({
    entryPoints: {
      'decode-worker': path.join(web, 'server/providers/wind/decode-worker.js'),
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outdir: stage,
    outExtension: { '.js': '.js' },
  });
  await cp(path.join(web, '../deploy/argo-prod'), path.join(stage, 'deploy'), {
    recursive: true,
  });
  const headers = {
    ...BROWSER_HEADERS,
    'Permissions-Policy':
      'camera=(self), microphone=(self), geolocation=(self)',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
  await writeFile(
    path.join(stage, 'browser-headers.conf'),
    Object.entries(headers)
      .map(([key, value]) => 'add_header ' + key + ' "' + value + '" always;')
      .join('\n') + '\n',
  );
  execFileSync(
    process.execPath,
    [
      path.join(web, 'scripts/arena-release-smoke.mjs'),
      path.join(stage, 'api.mjs'),
    ],
    { stdio: 'inherit', timeout: 30000 },
  );
  const archive = path.join(output, 'alphaarena.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', stage, '.'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  await writeFile(
    archive + '.sha256',
    hash.digest('hex') + '  alphaarena.tar.gz\n',
  );
  console.log(archive);
} finally {
  await rm(stage, { recursive: true, force: true });
}
