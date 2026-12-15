import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const files = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  'vision_wasm_nosimd_internal.js',
  'vision_wasm_nosimd_internal.wasm',
];
const directory = new URL(
  '../node_modules/@mediapipe/tasks-vision/wasm/',
  import.meta.url,
);
export function arenaHandsPlugin() {
  return {
    name: 'arena-hand-runtime',
    configureServer(server) {
      server.middlewares.use('/arena-hands', async (req, res, next) => {
        const file = req.url.split('?')[0].slice(1);
        if (!files.includes(file)) return next();
        try {
          res.setHeader(
            'Content-Type',
            file.endsWith('.js')
              ? 'application/javascript'
              : 'application/wasm',
          );
          res.end(await readFile(fileURLToPath(new URL(file, directory))));
        } catch (e) {
          next(e);
        }
      });
    },
    async generateBundle() {
      for (const file of files)
        this.emitFile({
          type: 'asset',
          fileName: 'arena-hands/' + file,
          source: await readFile(new URL(file, directory)),
        });
    },
  };
}
