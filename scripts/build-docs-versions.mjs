import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pins = JSON.parse(readFileSync('scripts/docs-versions.json', 'utf8'));
const tags = Object.keys(pins);
const root = process.env.DOCS_BASE || '/effector-refetch/';
const renderer = 'scripts/render-docs-version.mjs';
const dist = 'docs/.vitepress/dist';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

assert.ok(tags.length, 'Expected a pinned docs release');
for (const tag of tags) {
  assert.match(tag, /^v\d+\.\d+\.\d+$/);
  const ref = `refs/tags/${tag}^{commit}`;
  const sha = git('rev-parse', '--verify', ref);
  assert.equal(sha, pins[tag], `Unexpected commit for ${tag}`);
  const pkg = JSON.parse(git('show', sha + ':package.json'));
  assert.equal(pkg.name, 'effector-refetch');
  assert.equal('v' + pkg.version, tag, `Package version mismatch at ${tag}`);
}

function pinLinks(dir, current) {
  const docs = join(dir, 'docs');
  const repo = 'https://github.com/Olovyannikov/effector-refetch';
  const siteUrl = 'https://olovyannikov.github.io/effector-refetch/';
  // Tagged generators predate versioning and hardcode main and the Pages root.
  const files = readdirSync(docs, { recursive: true }).filter(
    (path) => !path.startsWith('.vitepress') && path.endsWith('.md'),
  );
  for (const file of [...files, 'public/llms.txt', 'public/llms-full.txt']) {
    const path = join(docs, file);
    const text = readFileSync(path, 'utf8');
    const pinned = text
      .replaceAll(repo + '/blob/main/', repo + '/blob/' + current + '/')
      .replaceAll(repo + '/tree/main/', repo + '/tree/' + current + '/')
      .replaceAll(siteUrl, siteUrl + current + '/');
    if (pinned !== text) writeFileSync(path, pinned);
  }
}

function render(cwd, tag, base) {
  const options = { cwd, stdio: 'inherit', env: { ...process.env, DOCS_BASE: base } };
  execFileSync('pnpm', ['docs:gen'], options);
  if (tag !== 'main') pinLinks(cwd, tag);
  // A fresh process resolves VitePress, source aliases and the local search index
  // from that checkout. Do not mix the module graphs of two versions.
  execFileSync(process.execPath, [renderer, tag, ...tags], options);
}

render('.', 'main', root);
for (const tag of tags) {
  const dir = mkdtempSync(join(tmpdir(), 'refetch-docs-'));
  try {
    const tar = join(dir, 'source.tar');
    git('archive', '--format=tar', '--output', tar, pins[tag]);
    execFileSync('tar', ['-xf', tar, '-C', dir]);
    execFileSync('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], {
      cwd: dir,
      stdio: 'inherit',
    });
    copyFileSync(renderer, join(dir, renderer));
    render(dir, tag, root + tag + '/');
    cpSync(join(dir, dist), join(dist, tag), { recursive: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
