// Use VitePress's parser so fenced examples in demo slots are checked too.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createMarkdownRenderer } from 'vitepress';

const md = await createMarkdownRenderer(resolve('docs'));
function recipeNames(path) {
  return readdirSync(path)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => name.slice(0, -3));
}

const recipes = recipeNames('docs/recipes');
assert.deepEqual(recipeNames('docs/ru/recipes'), recipes, 'Missing recipe translation');
const standalone = {
  vike: /^(pages\/.*|src\/.*|vite\.config)\.tsx?$/,
  nextjs: /^(app|src)\/.*\.tsx?$/,
  'tanstack-start': /^(src\/.*|vite\.config)\.tsx?$/,
};
const dir = mkdtempSync('.recipe-check-');
const files = new Set([resolve('scripts/recipe-context.d.ts')]);

// The generated SDK and Apollo's dependencies use extensionless imports.
const bundled = new Set(['src/api/refetch.gen.ts']);
const generator = 'openapi-ts.config.ts';

function extract(recipe, language, section = 'recipes') {
  const sources = ['interop', 'openapi'].includes(recipe) ? bundled : files;
  const path = resolve(language === 'en' ? 'docs' : 'docs/ru', section, recipe + '.md');
  const tokens = md.parse(readFileSync(path, 'utf8'), { path });
  const blocks = tokens.filter((token) => token.type === 'fence' && /^tsx?\b/.test(token.info));
  assert.ok(blocks.length, `No TypeScript examples in ${path}`);
  for (const block of blocks) {
    if (Object.hasOwn(standalone, recipe)) {
      // Each app's test command checks these files with both compilers and
      // builds the actual server and client using its own framework versions.
      assert.ok(block.src, 'Include the tested ' + recipe + ' source in ' + path);
      assert.ok(existsSync(block.src[0]), 'Missing example ' + block.src[0]);
      const file = relative(resolve('examples', recipe), block.src[0]).split(sep).join('/');
      assert.match(file, standalone[recipe]);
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
  return blocks.map((block) => block.src?.[0] ?? block.info);
}

try {
  const migration = extract('migration', 'en', 'guide');
  assert.deepEqual(extract('migration', 'ru', 'guide'), migration, 'Migration examples differ');
  console.log(`guide/migration: ${migration.length} examples per language`);
  for (const recipe of recipes) {
    const examples = extract(recipe, 'en');
    assert.deepEqual(extract(recipe, 'ru'), examples, `Example sources differ for ${recipe}`);
    console.log(`${recipe}: ${examples.length} examples per language`);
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
