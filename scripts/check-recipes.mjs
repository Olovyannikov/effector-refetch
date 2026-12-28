// Use VitePress's parser so fenced examples in demo slots are checked too.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
];
const dir = mkdtempSync('.recipe-check-');
const files = new Set([resolve('scripts/recipe-context.d.ts')]);

function extract(recipe, language) {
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
      files.add(block.src[0]);
      continue;
    }
    const line = block.map[0] + 1;
    const ext = block.info.startsWith('tsx') ? 'tsx' : 'mts';
    const file = `${language}-${recipe}.md-${line}.${ext}`;
    writeFileSync(join(dir, file), block.content);
    files.add(file);
  }
  return blocks.length;
}

try {
  for (const recipe of recipes) {
    const count = extract(recipe, 'en');
    assert.equal(extract(recipe, 'ru'), count, `Example count differs for ${recipe}`);
    console.log(`${recipe}: ${count} examples per language`);
  }
  // Start without the workspace path aliases so imports resolve through package.json to dist.
  const config = {
    extends: '../test/consumer/tsconfig.json',
    // Resolve sibling imports as if the Markdown snippets were saved next to the included files.
    compilerOptions: { jsx: 'react-jsx', rootDirs: ['.', '../examples'] },
    include: [],
    files: [...files],
  };
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(config));
  for (const compiler of ['typescript', 'typescript7']) {
    execFileSync(process.execPath, [`node_modules/${compiler}/bin/tsc`, '-p', dir], { stdio: 'inherit' });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
