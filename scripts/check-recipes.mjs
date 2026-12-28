// Use VitePress's parser so fenced examples in demo slots are checked too.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createMarkdownRenderer } from 'vitepress';

const md = await createMarkdownRenderer(resolve('docs'));
const recipes = [
  'auth-barrier',
  'circuit-breaker',
  'groups-and-cache',
  'optimistic',
  'list-updates',
  'infinite-query',
  'offset-pagination',
  'graphql',
  'dependent-queries',
  'cancellation',
  'auto-refetch',
  'error-handling',
  'defaults',
  'shared-factory',
  'select',
  'inspector',
  'file-uploads',
  'streaming',
  'ssr-and-testing',
  'router',
  'vite',
  'vike',
  'interop',
  'openapi',
];
const dir = mkdtempSync('.recipe-check-');
const files = new Set([resolve('scripts/recipe-context.d.ts')]);

// The generated SDK and Apollo's dependencies use extensionless imports.
const bundled = new Set(['src/api/refetch.gen.ts']);
const generator = 'openapi-ts.config.ts';

function extract(recipe, language) {
  const sources = ['interop', 'openapi'].includes(recipe) ? bundled : files;
  const path = resolve(language === 'en' ? 'docs' : 'docs/ru', 'recipes', recipe + '.md');
  const tokens = md.parse(readFileSync(path, 'utf8'), { path });
  const blocks = tokens.filter((token) => token.type === 'fence' && /^tsx?\b/.test(token.info));
  assert.ok(blocks.length, `No TypeScript examples in ${path}`);
  for (const block of blocks) {
    if (recipe === 'vike') {
      // The standalone app has its own Vite version. Its test command checks these
      // sources with both compilers and builds the actual server and client.
      assert.ok(block.src, 'Include the tested Vike app source in ' + path);
      assert.match(block.src[0], /\/examples\/vike\/(?:pages\/.*|src\/.*|vite\.config)\.tsx?$/);
      continue;
    }
    if (block.src) {
      // A VitePress <<< include is already a source file, shared with the runtime test.
      if (block.src[0] === resolve('examples/openapi-pagination', generator)) continue;
      sources.add(block.src[0]);
      continue;
    }
    const line = block.map[0] + 1;
    const ext = block.info.startsWith('tsx') ? 'tsx' : 'mts';
    const file = `${language}-${recipe}.md-${line}.${ext}`;
    writeFileSync(join(dir, file), block.content);
    sources.add(file);
  }
  return blocks.length;
}

try {
  for (const recipe of recipes) {
    const count = extract(recipe, 'en');
    assert.equal(extract(recipe, 'ru'), count, `Example count differs for ${recipe}`);
    console.log(`${recipe}: ${count} examples per language`);
  }
  // Run the documented CLI twice in a disposable copy. The second pass
  // cleans src/api and must leave the hand-written pagination rules intact.
  mkdirSync(join(dir, 'src'));
  for (const file of [generator, 'openapi.json', 'src/pagination.ts']) {
    copyFileSync(join('examples/openapi-pagination', file), join(dir, file));
  }
  for (let run = 0; run < 2; run++) {
    execFileSync(process.execPath, [resolve('node_modules/@hey-api/openapi-ts/bin/index.cjs')], {
      cwd: dir,
      stdio: 'inherit',
    });
  }
  assert.equal(
    readFileSync(join(dir, 'src/pagination.ts'), 'utf8'),
    readFileSync('examples/openapi-pagination/src/pagination.ts', 'utf8'),
  );

  // Start without the workspace path aliases so imports resolve through package.json to dist.
  const config = {
    extends: '../test/consumer/tsconfig.json',
    // Resolve sibling imports as if the Markdown snippets were saved next to the included files.
    compilerOptions: { jsx: 'react-jsx', rootDirs: ['.', '../examples'] },
    include: [],
    files: [...files],
  };
  const bundler = {
    ...config,
    compilerOptions: { ...config.compilerOptions, module: 'ESNext', moduleResolution: 'Bundler' },
    files: [...bundled],
  };
  // Only the CLI config imports hey-api's plugin types, which reference optional
  // Angular and Nuxt packages. The SDK and client examples get full checks.
  const cli = {
    ...bundler,
    compilerOptions: { ...bundler.compilerOptions, skipLibCheck: true },
    files: [generator],
  };
  const projects = { recipes: config, clients: bundler, generator: cli };
  for (const [name, project] of Object.entries(projects)) {
    writeFileSync(join(dir, name + '.json'), JSON.stringify(project));
  }
  for (const compiler of ['typescript', 'typescript7']) {
    for (const name of Object.keys(projects)) {
      execFileSync(process.execPath, [`node_modules/${compiler}/bin/tsc`, '-p', join(dir, name + '.json')], {
        stdio: 'inherit',
      });
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
