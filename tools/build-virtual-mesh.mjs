import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const packageRoot = resolve(root, 'node_modules/webgpu-virtual-mesh');
const outputDirectory = resolve(root, 'public/vendor/virtual-mesh');

export async function buildVirtualMeshRuntime() {
  const { build } = await import('vite');
  await build({
    configFile: false,
    root: packageRoot,
    base: '/vendor/virtual-mesh/',
    publicDir: false,
    build: {
      target: 'es2022',
      outDir: outputDirectory,
      emptyOutDir: true,
      lib: {
        entry: resolve(packageRoot, 'src/engine/index.ts'),
        formats: ['es'],
        fileName: () => 'engine.js',
      },
    },
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildVirtualMeshRuntime();
}
