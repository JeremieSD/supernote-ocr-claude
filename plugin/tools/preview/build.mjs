// Bundles the screens for a browser, with react-native-web standing in for React Native.
import {build} from 'esbuild';
import {copyFile, mkdir} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const dist = join(here, 'dist');

export async function buildPreview() {
  await mkdir(dist, {recursive: true});
  await build({
    entryPoints: [join(here, 'entry.tsx')],
    outfile: join(dist, 'bundle.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    sourcemap: 'inline',
    jsx: 'automatic',
    alias: {'react-native': 'react-native-web'},
    resolveExtensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.js', '.json'],
    define: {
      __DEV__: 'true',
      'process.env.NODE_ENV': '"development"',
      global: 'globalThis',
    },
    logLevel: 'warning',
  });
  await copyFile(join(here, 'index.html'), join(dist, 'index.html'));
  return dist;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildPreview();
  console.log('Preview built in ' + dist);
}
