// Create a standalone consumer of the built tarball. The CI runners only need Node and npm.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const dir = process.argv[2];
if (!dir) throw new Error('Usage: node scripts/prepare-packed.mjs <empty directory>');
mkdirSync(dir, { recursive: true });
if (readdirSync(dir).length) throw new Error(`Expected an empty directory: ${dir}`);

execFileSync('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', dir], {
  stdio: 'inherit',
});
const [archive] = readdirSync(dir).filter((file) => file.endsWith('.tgz'));
if (!archive) throw new Error('npm pack did not produce a tarball');

// The core consumer runs without optional framework peers.
const frameworkFixtures = new Set([
  'infinite-async.ts',
  'infinite-items.ts',
  'map-error.ts',
  'operation-types.ts',
  'operators.ts',
]);
for (const file of readdirSync('test/consumer')) {
  if (!file.endsWith('.ts') || frameworkFixtures.has(file)) continue;
  for (const ext of ['.mts', '.cts']) {
    copyFileSync(join('test/consumer', file), join(dir, file.replace(/\.ts$/, ext)));
  }
}
for (const file of readdirSync('test/packed')) {
  if (file.endsWith('.mjs')) copyFileSync(join('test/packed', file), join(dir, file));
}

const config = require('../test/consumer/tsconfig.json');
writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ ...config, include: ['*.mts', '*.cts'] }));
const manifest = {
  private: true,
  dependencies: {
    'effector-refetch': `file:./${archive}`,
    effector: require('effector/package.json').version,
  },
  devDependencies: {
    typescript: require('typescript/package.json').version,
    typescript7: `npm:typescript@${require('typescript7/package.json').version}`,
  },
  scripts: {
    test: 'node --test *.mjs && node node_modules/typescript/bin/tsc -p . && node node_modules/typescript7/bin/tsc -p .',
  },
};
writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2));

const reactDir = join(dir, 'react');
mkdirSync(reactDir);
copyFileSync('test/packed/react/devtools.mjs', join(reactDir, 'devtools.mjs'));
const reactManifest = {
  private: true,
  dependencies: {
    'effector-refetch': `file:../${archive}`,
    effector: manifest.dependencies.effector,
    'effector-react': require('effector-react/package.json').version,
    react: require('react/package.json').version,
    'react-dom': require('react-dom/package.json').version,
  },
  scripts: { test: 'node --test devtools.mjs' },
};
writeFileSync(join(reactDir, 'package.json'), JSON.stringify(reactManifest, null, 2));

// Exercise the installed bindings with the same peer versions as the workspace.
const bindingsDir = join(dir, 'bindings');
mkdirSync(bindingsDir);
copyFileSync('test/packed/bindings/scope.mjs', join(bindingsDir, 'scope.mjs'));
const bindings = {
  private: true,
  dependencies: {
    ...reactManifest.dependencies,
    'solid-js': require('solid-js/package.json').version,
    'effector-solid': require('effector-solid/package.json').version,
    vue: require('vue/package.json').version,
    // effector-vue does not export its package.json subpath.
    'effector-vue': require('../node_modules/effector-vue/package.json').version,
    'happy-dom': require('happy-dom/package.json').version,
  },
  scripts: { test: 'node --conditions=browser --test scope.mjs' },
};
writeFileSync(join(bindingsDir, 'package.json'), JSON.stringify(bindings, null, 2));
